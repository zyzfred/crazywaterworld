import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { activityView, runActivity } from '../src/activities.mjs';
import { claimOnlineWelfare, onlineWelfareState } from '../src/online-welfare.mjs';
import { createUsageLedger, defaultSettings, validateSettings } from '../src/automation-settings.mjs';
import { nativePreferenceEnabled } from '../src/automation-policy.mjs';
import { runLoop } from '../src/loop.mjs';
import { rewardSchedule } from '../src/reward-schedule.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-online-'));
const realNow = Date.now;
let ms = Date.parse('2026-12-17T12:00:00+08:00');
Date.now = () => ms;
const now = () => Math.floor(ms / 1000);
const advance = seconds => { ms += seconds * 1000; };
const rows = [1, 120, 180, 300, 600, 1800, 7200].map((time, i) => ({ id: '全渠道在线奖励' + (i + 1), time }));
const config = { tables: { AliPayOnlineRewardCfg: { data: rows },
  FreeRewardCfg: { data: rows.map(({ id }) => ({ id, reward: [['RUBY', 50]] })) } }, materialName: () => '钻石' };
const player = { level: 35 };
const entry = (stage, gotTs) => ({ rewardId: rows[stage - 1].id, received: true, gotTs });
const file = path.join(root, 'usage.json');
const account = id => createUsageLedger(id, { file });
function fixture(id, info = []) {
  const state = { info, writes: [], reads: 0, enabled: true };
  const client = Object.assign(new EventEmitter(), {
    readyAtMs: ms, connected: true, festivals: [], serverClockOffsetMs: 0,
    async request(name, body, response, timeout, options) {
      if (name === 'WeekInfoRequest') return { activityTime: [] };
      if (name === 'ChannelRewardInfoRequest') {
        state.reads++;
        state.onRead?.();
        return { rewardInfo: structuredClone(state.info) };
      }
      if (name === 'GotChannelRewardRequest') {
        state.onSend?.();
        if (!options.beforeSend()) throw Object.assign(Error('stopped'), { notSent: true });
        state.writes.push([body.rewardId, now()]);
        if (state.reject) throw Object.assign(Error('rejected'), { prompt: true, request: name });
        if (!state.stale) state.info.push({ ...body, received: true, gotTs: now() });
        if (state.timeout) throw Error('timeout');
        return {};
      }
      if (name === 'MyFleetsRequest') return { fleets: [] };
      if (name === 'OnWaterRequest') return { building: [] };
      throw Error('unexpected ' + name);
    }
  });
  const options = { player, ledger: account(id), enabled: () => state.enabled };
  const claim = () => claimOnlineWelfare(client, config, options);
  return { client, state, options, claim };
}
try {
  const f = fixture('full');
  const first = await onlineWelfareState(f.client, config, player, f.options.ledger);
  assert.equal(first.nextAt, now() + 1);
  assert.deepEqual(f.options.ledger.keyRecords(), {});
  for (const [i, row] of rows.entries()) {
    const start = now();
    advance(row.time - 1);
    assert.equal((await f.claim()).skipped, true);
    assert.equal(f.state.writes.length, i);
    advance(1);
    const result = await f.claim();
    assert.equal(result.ok, true);
    assert.deepEqual(f.state.writes.at(-1), [row.id, start + row.time]);
    if (i < 6) assert.equal(result.checkAt, now() + rows[i + 1].time);
  }
  advance(86400);
  assert.match((await f.claim()).reason, /全部领取/);
  assert.equal(f.state.writes.length, 7);
  assert.equal(f.options.ledger.snapshot().uncertain, 0);
  f.state.info = [];
  assert.equal((await f.claim()).skipped, true, '跨日空记录不代表已重开');
  f.state.info = rows.map(({ id }) => ({ rewardId: id, received: false, gotTs: 0 }));
  assert.equal((await f.claim()).checkAt, now() + 1);
  advance(1);
  f.state.onSend = () => { f.state.info.shift(); };
  assert.equal((await f.claim()).ok, true, '次日明确重开后可重新领取第一档');
  assert.equal((await f.claim()).checkAt, now() + 120);
  console.log('通过：首档从登录计时，七档逐次计时，跨日不凭本机时间重领');

  const pre = rows.slice(0, 5).map((r, i) => entry(i + 1, now() - 490));
  const sixth = fixture('sixth', pre);
  const view = await activityView(sixth.client, [], config, player, sixth.options.ledger);
  assert.equal(view.status.onlineWelfare.nextAt, now() + 1310);
  assert.equal(view.status.onlineWelfare.ready, false);
  assert.match(view.status.onlineWelfare.lines.join(' '), /钻石/);
  assert.deepEqual(sixth.options.ledger.keyRecords(), {});
  advance(1310);
  const manual = () => runActivity(sixth.client, config, { ...sixth.options, activityId: 'onlineWelfare', taskKey: 'onlineWelfare' });
  assert.equal((await manual()).results[0].ok, true);
  assert.equal(rewardSchedule(sixth.client).nextCheck('onlineWelfare'), now() + 7200);
  assert.equal((await sixth.claim()).checkAt, now() + 7200);
  assert.equal(sixth.state.writes.length, 1);
  console.log('通过：已领五档时接续 21 分 50 秒，手领第六档后自动任务等待两小时');

  const sparse = [entry(1, 0)];
  const a = fixture('resume', sparse);
  assert.equal((await a.claim()).checkAt, now() + 120);
  advance(80);
  const b = fixture('resume', sparse);
  assert.equal((await b.claim()).checkAt, now() + 40);
  const other = fixture('other', sparse);
  assert.equal((await other.claim()).checkAt, now() + 120);
  advance(40);
  b.state.stale = true;
  assert.equal((await b.claim()).status, 'pending');
  advance(86400);
  const again = fixture('resume', sparse);
  assert.equal((await again.claim()).status, 'pending');
  assert.equal(again.state.writes.length, 0);
  again.state.info.push(entry(2, now()));
  assert.equal((await again.claim()).checkAt, now() + 180);
  assert.equal(again.options.ledger.snapshot().uncertain, 0);
  console.log('通过：无领取时间时重连续计，账号隔离，回执不明跨日只读核销');

  const uncertain = fixture('timeout');
  advance(1);
  uncertain.state.timeout = true;
  assert.equal((await uncertain.claim()).ok, true);
  const guard = fixture('guard');
  advance(1);
  guard.state.onSend = () => { guard.state.enabled = false; };
  assert.equal((await guard.claim()).skipped, true);
  assert.equal(guard.state.writes.length, 0);
  assert.equal(guard.options.ledger.snapshot().uncertain, 0);
  guard.state.onSend = null;
  guard.state.enabled = guard.state.reject = true;
  assert.equal((await guard.claim()).skipped, true);
  assert.equal(guard.options.ledger.snapshot().uncertain, 0);
  const changed = fixture('changed');
  advance(1);
  changed.state.onRead = () => { if (changed.state.reads === 2) changed.state.info.push(entry(1, now())); };
  assert.equal((await changed.claim()).skipped, true);
  assert.equal(changed.state.writes.length, 0);
  console.log('通过：超时依据回读确认，关开关及明确拒绝释放预留，发送前进度变化不追加领取');

  for (const info of [[entry(2, now())], [entry(1, now()), entry(1, now())], [entry(1, now() + 10)], [{}]]) {
    const bad = fixture('invalid', info);
    await assert.rejects(bad.claim());
    assert.equal(bad.state.writes.length, 0);
  }
  const old = structuredClone(config.tables);
  old.AliPayOnlineRewardCfg.data[0].id = '支付宝在线奖励1';
  const invalid = fixture('old');
  assert.equal((await claimOnlineWelfare(invalid.client, { tables: old }, invalid.options)).skipped, true);
  assert.equal((await claimOnlineWelfare(invalid.client, config, { ...invalid.options, player: { level: 1 } })).skipped, true);
  assert.equal(invalid.state.reads, 0);
  console.log('通过：拒绝旧渠道配置、低等级、不连续、重复和异常时间');

  const settings = defaultSettings();
  settings.activityAutomation.onlineWelfare = false;
  assert.equal(nativePreferenceEnabled(settings, 'onlineWelfare'), false);
  delete settings.schedule.onlineWelfare;
  assert.equal(validateSettings(settings, { partial: true }).schedule.onlineWelfare, true);
  assert.equal(validateSettings(settings, { partial: true }).activityAutomation.onlineWelfare, false);
  const automatic = fixture('loop');
  const base = now(), stop = { aborted: false };
  settings.activityAutomation.onlineWelfare = true;
  settings.league.autoClimb = false;
  settings.loop = { ...settings.loop, world: false, tasks: false, dailies: false, heroes: false };
  await runLoop(automatic.client, {}, { config, player, rounds: 0, everyMs: 600000, allowMutate: true, stop,
    isEnabled: k => k === 'onlineWelfare', usageLedger: automatic.options.ledger, getSettings: () => settings,
    sleep: async delay => {
      ms += delay;
      if (now() > base + 400 || automatic.state.writes.length === 2) stop.aborted = true;
    } });
  assert.deepEqual(automatic.state.writes, [[rows[0].id, base + 1], [rows[1].id, base + 121]]);
  console.log('通过：旧账号迁移保留活动开关，挂机间隔十分钟时按第 1 秒和第 121 秒串行唤醒');
} finally {
  Date.now = realNow;
  fs.rmSync(root, { recursive: true, force: true });
}
