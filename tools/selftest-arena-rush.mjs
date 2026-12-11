import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createUsageLedger } from '../src/usage-ledger.mjs';
import { arenaRushWindow, closeArenaRush, runArenaRush } from '../src/arena-rush.mjs';
import { defaultSettings, importAutomationSettings, SETTINGS_FORMAT } from '../src/automation-settings.mjs';

const root = mkdtempSync(path.join(os.tmpdir(), 'arena-rush-'));
const start = Date.parse('2026-12-10T23:40:00+08:00');
const protocol = { ArenaChallengeResponse: true, ArenaSweepRequest: true, ArenaReportResponse: true };
const configuration = defaultSettings();
configuration.arena.rush = true;
const player = (rankNo, id, power) => ({ rankNo, id, power });
let instance = 0;

function fixture() {
  let time = start;
  const getNow = () => time;
  const file = path.join(root, 'usage-' + ++instance + '.json');
  const ledger = () => createUsageLedger('arena-selftest', { file, now: getNow });
  const client = {
    tickets: 10, times: 0, rank: 12, writes: [], reports: [], result: 'loss',
    async request(name, body) {
      if (name === 'ArenaInfoRequest') return {
        dailyChallengeTimes: this.times, myself: player(this.rank, 123, 100),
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
  return { client, setTime: value => { time = value; }, ledger, run: (replacement = client) =>
    runArenaRush(replacement, protocol, { ledger: ledger(), getSettings: () => configuration, enabled: () => true, now: getNow }) };
}

try {
  assert.equal(arenaRushWindow(start).start, start);
  const oldSettings = defaultSettings();
  delete oldSettings.arena;
  assert.deepEqual(importAutomationSettings({ format: SETTINGS_FORMAT, version: 1, settings: oldSettings }).arena,
    { rush: false, maxPowerPercent: 100 });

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

  console.log('arena rush ok: Beijing window, any positive ticket balance, highest eligible ranks, three verified losses, sweeps and unknown results');
} finally {
  rmSync(root, { recursive: true, force: true });
}
