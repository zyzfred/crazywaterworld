import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createUsageLedger } from '../src/usage-ledger.mjs';
import { arenaRushWindow, closeArenaRush, readArenaRushView, runArenaRush } from '../src/arena-rush.mjs';
import { runLoop } from '../src/loop.mjs';
import { defaultSettings, importAutomationSettings, SETTINGS_FORMAT } from '../src/automation-settings.mjs';

const root = mkdtempSync(path.join(os.tmpdir(), 'arena-rush-'));
const start = Date.parse('2026-12-10T23:40:00+08:00');
const protocol = { ArenaChallengeResponse: true, ArenaSweepRequest: true, ArenaReportResponse: true };
const player = (rankNo, id, power) => ({ rankNo, id, power });
let instance = 0;

function fixture(gameProtocol = protocol) {
  const settings = defaultSettings();
  settings.arena.rush = true;
  let time = start;
  const getNow = () => time;
  const file = path.join(root, 'usage-' + ++instance + '.json');
  const ledger = () => createUsageLedger('arena-selftest', { file, now: getNow });
  const client = {
    tickets: 10, times: 0, rank: 12, writes: [], reports: [], result: 'loss',
    async request(name, body) {
      if (name === 'ArenaInfoRequest') return {
        nextPointTime: this.nextPointTime, dailyChallengeTimes: this.times, myself: player(this.rank, 123, 100),
        top3: [player(1, 1, 30), player(2, 2, 90), player(3, 3, 50)],
        challenges: [player(5, 55, 101), player(9, 99, 95), player(11, 111, 60), player(25, 225, 30)],
      };
      if (name === 'AllResourceRequest') return { list: [{ res: 5, amount: this.tickets }] };
      if (name === 'ArenaReportRequest') return { reports: this.reports };
      assert.equal(name, 'ArenaChallengeRequest');
      this.writes.push(body.rank);
      if (this.result === 'changed') return { isChange: true };
      if (this.result === 'timeout') throw Error('timeout');
      this.tickets--;
      this.times++;
      const reportId = 200 + this.times;
      if (this.result === 'pending') return { reportId };
      if (this.result === 'rankOnly') return { reportId, oldRankNo: this.rank, rankNo: this.rank };
      const isWin = this.result === 'win';
      if (isWin) this.rank = body.rank;
      return { reportId, isWin };
    },
    async sendWatch(name, body) {
      assert.equal(name, 'ArenaSweepRequest');
      assert.ok(body.rank > this.rank && body.challengeId.low > 0);
      this.writes.push('sweep');
      this.tickets--;
      this.times++;
    },
  };
  return { client, settings, setTime: value => { time = value; }, ledger, run: (replacement = client) =>
    runArenaRush(replacement, gameProtocol, { ledger: ledger(), getSettings: () => settings, enabled: () => true, now: getNow }) };
}

try {
  assert.equal(arenaRushWindow(start).start, start);
  const oldSettings = defaultSettings();
  delete oldSettings.arena;
  assert.deepEqual(importAutomationSettings({ format: SETTINGS_FORMAT, version: 1, settings: oldSettings }).arena,
    { rush: false, maxPowerPercent: 100 });

  const noon = Date.parse('2026-12-10T12:00:00+08:00');
  for (const [daily, rush, daytime, evening] of [
    [false, false, 0, 0], [true, false, 1, 1], [false, true, 0, 1], [true, true, 1, 1],
  ]) {
    const f = fixture();
    f.settings.schedule.arena = daily;
    f.settings.arena.rush = rush;
    f.client.nextPointTime = (noon + 60_000) / 1000;
    f.setTime(noon);
    await f.run();
    assert.equal(f.client.writes.length, daytime);
    f.setTime(start);
    await f.run();
    assert.equal(f.client.writes.length, daytime + evening);
  }

  const overflow = fixture();
  overflow.settings.schedule.arena = true;
  overflow.setTime(noon);
  overflow.client.nextPointTime = (noon + 600_000) / 1000;
  const waiting = await overflow.run();
  assert.ok(waiting.skipped && waiting.checkAt > noon && waiting.checkAt < overflow.client.nextPointTime * 1000);
  overflow.setTime(waiting.checkAt);
  overflow.client.tickets = 9;
  assert.ok((await overflow.run()).skipped, '9 张可以正常接收下一张');
  overflow.client.tickets = 10;
  assert.ok((await overflow.run()).ok);
  assert.equal(overflow.client.tickets, 9);
  overflow.client.tickets = 10; // 手动购券或延迟的库存快照
  assert.ok((await overflow.run({ ...overflow.client })).skipped, '重连后同一次发券只腾一个位置');
  const followingGrant = overflow.client.nextPointTime * 1000 + 2 * 3600_000;
  overflow.client.nextPointTime = followingGrant / 1000;
  overflow.setTime(followingGrant - 60_000);
  assert.ok((await overflow.run()).ok, '下一次独立发券前可以再次腾位');
  overflow.client.tickets = 10;
  overflow.setTime(start - 60_000);
  for (const next of [start, start + 60_000, 0]) {
    overflow.client.nextPointTime = next / 1000;
    assert.ok((await overflow.run()).skipped, '冲榜前不能确认补回的券须保留');
  }
  overflow.client.rank = 8;
  overflow.setTime(start);
  assert.ok((await overflow.run()).ok);
  overflow.client.serverClockOffsetMs = start - Date.now();
  const view = await readArenaRushView(overflow.client, protocol, overflow.settings, overflow.ledger());
  assert.deepEqual([view.beforeRank, view.spent], [8, 1], '晚间冲榜统计不包含白天腾位场次');

  const fallback = fixture();
  fallback.settings.schedule.arena = true;
  fallback.setTime(noon);
  fallback.client.rank = 1;
  assert.ok((await fallback.run()).ok, '满券无倒计时但有完整恢复周期，第一名也能扫荡一场腾位');
  assert.ok((await fallback.run()).skipped);
  assert.deepEqual(fallback.client.writes, ['sweep']);

  const timed = fixture({ ...protocol, ResourceRefreshTimeRequest: true, ResourceRefreshTimeResponse: true });
  timed.settings.schedule.arena = true;
  timed.setTime(start - 90_000);
  const read = timed.client.request.bind(timed.client);
  timed.client.request = (name, body, ...args) => {
    if (name === 'ResourceRefreshTimeRequest') {
      assert.deepEqual(body, { res: 5 });
      return { resAmount: timed.client.tickets, nextPointTime: (start - 30_000) / 1000 };
    }
    return read(name, body, ...args);
  };
  timed.client.rank = 1;
  const sweepOnce = timed.client.sendWatch.bind(timed.client);
  timed.client.sendWatch = async (...args) => {
    await sweepOnce(...args);
    timed.setTime(start - 30_000);
    timed.client.tickets++; // 同时发券，库存仍为 10，实际挑战次数已增加。
  };
  assert.ok((await timed.run()).ok);
  assert.equal(timed.client.tickets, 10);
  assert.equal(Object.values(timed.ledger().keyRecords())[0].confirmed, true);
  assert.ok((await timed.run()).skipped);
  assert.deepEqual(timed.client.writes, ['sweep']);

  const toggle = fixture();
  toggle.settings.schedule.arena = true;
  toggle.setTime(noon);
  const request = toggle.client.request.bind(toggle.client);
  toggle.client.request = async (name, ...args) => {
    if (name === 'AllResourceRequest') toggle.settings.schedule.arena = false;
    return request(name, ...args);
  };
  assert.ok((await toggle.run()).skipped);
  assert.deepEqual(toggle.client.writes, [], '读取期间关掉每日挑战后，即使满券也要留券');

  const cutoff = fixture();
  cutoff.settings.schedule.arena = true;
  cutoff.setTime(start - 60_000);
  cutoff.client.nextPointTime = (start - 30_000) / 1000;
  const readCutoff = cutoff.client.request.bind(cutoff.client);
  cutoff.client.request = (name, body, response, timeout, options) => {
    if (name === 'ArenaChallengeRequest') {
      cutoff.setTime(start);
      assert.equal(options.beforeSend(), false);
      throw Object.assign(new Error('发起时段已变化'), { notSent: true });
    }
    return readCutoff(name, body, response, timeout);
  };
  await assert.rejects(cutoff.run(), /时段/);
  assert.deepEqual(cutoff.ledger().keyRecords(), {});

  const daily = fixture();
  daily.settings.schedule.arena = true;
  daily.settings.arena.rush = false;
  daily.client.tickets = 2;
  daily.client.times = 12;
  daily.setTime(noon);
  assert.ok((await daily.run()).ok);
  assert.ok((await daily.run()).ok);
  assert.ok((await daily.run()).skipped);
  daily.client.tickets = 1;
  assert.ok((await daily.run()).ok);
  assert.equal(daily.client.tickets, 0);

  // 走真实主轮入口：每日任务已领完、新恢复的一张券仍然会用，旧日常驱动不重复发送。
  for (const [rush, tickets, progress, expected] of [[false, 1, 2, 1], [true, 9, 0, 0], [true, 10, 0, 1]]) {
    const integrated = fixture();
    integrated.settings.arena.rush = rush;
    integrated.settings.schedule.arena = true;
    integrated.client.tickets = tickets;
    integrated.setTime(noon);
    integrated.client.serverClockOffsetMs = noon - Date.now();
    const original = integrated.client.request.bind(integrated.client);
    integrated.client.request = (name, ...args) => name === 'DailyTaskInfoRequest'
      ? { dailyTask: [{ id: 1005, progress, targetProgress: 2, rewardClaimed: progress === 2 }] }
      : original(name, ...args);
    const { history } = await runLoop(integrated.client, protocol, { config: { tables: {} }, player: {}, rounds: 1,
      allowMutate: true, getSettings: () => integrated.settings, usageLedger: integrated.ledger(), isEnabled: key => key === 'arena' });
    assert.equal(integrated.client.writes.length, expected);
    assert.equal(history[0].dailies.results.filter(r => r.id === 1005 && r.ok).length, expected);
  }

  const first = fixture();
  first.client.tickets = 4;
  first.setTime(start - 1);
  assert.ok((await first.run()).skipped);
  assert.deepEqual(first.client.writes, []);
  first.setTime(start);
  assert.ok((await first.run()).ok);
  const reconnected = { ...first.client };
  assert.ok((await first.run(reconnected)).ok);
  assert.ok((await first.run(reconnected)).ok);
  assert.ok((await first.run(reconnected)).ok);
  assert.deepEqual(reconnected.writes, [9, 9, 9, 11]);
  assert.equal(reconnected.tickets, 0);
  assert.match((await first.run(reconnected)).reason, /没有挑战券/);
  assert.deepEqual(reconnected.writes, [9, 9, 9, 11]);

  const refill = fixture();
  refill.client.tickets = 0;
  assert.match((await refill.run()).reason, /没有挑战券/);
  assert.deepEqual(refill.client.writes, []);
  refill.setTime(start + 60_000);
  refill.client.tickets = 1;
  assert.ok((await refill.run()).ok);
  assert.equal(refill.client.tickets, 0);
  assert.deepEqual(refill.client.writes, [9]);

  const sweep = fixture();
  sweep.client.rank = 1;
  assert.ok((await sweep.run()).skipped);
  sweep.setTime(arenaRushWindow(start).sweep);
  for (let remaining = 10; remaining > 0; remaining--) assert.ok((await sweep.run()).ok);
  assert.equal(sweep.client.tickets, 0);
  assert.equal(sweep.client.writes.length, 10);
  const { day, lock } = arenaRushWindow(start);
  const closing = { ledger: sweep.ledger(), day, now: () => lock };
  const final = await closeArenaRush(sweep.client, protocol, closing);
  assert.deepEqual(final, { day, beforeRank: 1, rank: 1, spent: 10, pending: false });
  assert.equal(await closeArenaRush(sweep.client, protocol, closing), null);
  assert.ok((await sweep.run()).skipped);
  sweep.setTime(arenaRushWindow(start).stop);
  sweep.client.tickets = 10;
  assert.ok((await sweep.run()).skipped);
  assert.equal(sweep.client.writes.length, 10);

  const unknown = fixture();
  unknown.client.result = 'timeout';
  await assert.rejects(unknown.run(), /timeout/);
  assert.match((await unknown.run()).reason, /待确认/);
  assert.deepEqual(unknown.client.writes, [9]);

  const pending = fixture();
  pending.client.result = 'pending';
  assert.match((await pending.run()).reason, /等待确认战报/);
  pending.client.reports.push({ reportId: 201, isWin: false });
  pending.client.result = 'loss';
  assert.match((await pending.run()).note, /2\/3/);
  assert.deepEqual(pending.client.writes, [9, 9]);

  const changed = fixture();
  changed.client.result = 'changed';
  assert.match((await changed.run()).reason, /名次已变更/);
  changed.client.result = 'rankOnly';
  assert.match((await changed.run()).note, /第 11 名战败（1\/3）/);
  assert.deepEqual(changed.client.writes, [9, 11]);

  console.log('arena ok: four switch combinations, refill and rush boundaries, daily loop, settlement and pending results');
} finally {
  rmSync(root, { recursive: true, force: true });
}
