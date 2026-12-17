import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createUsageLedger } from '../src/usage-ledger.mjs';
import { contestHoldKey, contestHeld, holdOnContestRestriction } from '../src/contest-safety.mjs';
import { runTreasureLoot, serviceTreasureLoot } from '../src/treasure-loot.mjs';
import { treasureFixture, treasureSettings } from './fixtures/treasure-loot.mjs';
import { workshopDaily } from '../src/workshop-daily.mjs';
import { claimDailies } from '../src/dailies.mjs';
import { aidMerit } from '../src/guild-mutual.mjs';
import { createGameplayEvidence } from '../src/gameplay-evidence.mjs';
import { auditUpdate, auditStatus, formatAudit } from './audit-update.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-update-'));
const file = path.join(dir, 'usage.json');
const ledger = (id = 'offline1') => createUsageLedger(id, { file });
const request = 'TreasureLootSendFleetsRequest';
const prompt = message => Object.assign(Error('离线测试'), { request, prompt: { args: [message] } });
const run = (f, usage, s = treasureSettings()) => runTreasureLoot(f.client, f.protocol, f.config, f.player, { getSettings: () => s, ledger: usage });
const config = { tables: { DailyTaskCfg: { data: [{ taskId: 9571, type: '工坊', desc: '消耗{0}点体力' }] } } };
const date = Date.parse('2026-12-18T01:00:00+08:00');
const daily = (rewardClaimed, offset = 0) => ({ dailyTask: [{ id: 9571, targetProgress: 20, progress: 20, rewardClaimed }],
  dailyResetTime: date / 1000 + 82800 + offset });
try {
  {
    const f = treasureFixture(), usage = ledger('lastSlot');
    f.state.stats.todayRewardTimes = 2;
    await run(f,usage);
    assert.equal(f.client.writes.length,1);
    await run(f,usage);
    assert.equal(f.client.writes.length,1);
    f.state.fleets[0].treasureLootUid = 0; f.state.fleets[0].state = 1;
    f.state.stats.todayRewardTimes = 3;
    await run(f,usage);
    assert.equal(f.client.writes.length,1);
    const g = treasureFixture(), pending=ledger('uncertainSlot');
    g.state.stats.todayRewardTimes = 2;
    g.client.onSend = () => ({});
    await run(g,pending);
    await run(g,pending);
    assert.equal(g.client.writes.length,1);
    const changing=treasureFixture(), race=ledger('lateReward');
    let reads = 0;
    changing.client.onRequest = name => {
      if (name==='TreasureLootStatsRequest') return { todayRewardTimes: ++reads >= 3 ? 3 : 2 };
    };
    await run(changing,race);
    assert(reads>=3);
    assert.equal(changing.client.writes.length,0);
    assert.equal(race.snapshot().uncertain,0);
    console.log('通过：货轮最后一档只派一队，在途或未决不追加，发船前补到第三奖则停止');
  }
  const original = process.env.CW_PAUSE_CONTEST_DISPATCH;
  try {
    process.env.CW_PAUSE_CONTEST_DISPATCH = '1';
    const paused = treasureFixture(), usage = ledger('proactive');
    await run(paused, usage);
    assert.equal(paused.client.writes.length, 0);
    assert(!usage.hasKey(contestHoldKey));
  } finally {
    if (original === undefined) delete process.env.CW_PAUSE_CONTEST_DISPATCH;
    else process.env.CW_PAUSE_CONTEST_DISPATCH = original;
  }
  const f = treasureFixture(), l = ledger();
  for (const text of ['对方已被封禁', '抢占次数已达上限，禁止抢占硅矿', '封禁已解除', '违规可能被封禁', '服务器繁忙', '没有空位']) {
    assert.equal(holdOnContestRestriction(f.client, l, request, prompt(text)), false);
  }
  assert.equal(holdOnContestRestriction(f.client, l, request, { request, prompt: { prompt: 9999 } }), false);
  assert.equal(holdOnContestRestriction(f.client, l, request, Error('已被封禁')), false);
  assert.equal(holdOnContestRestriction(f.client, l, 'OtherRequest', prompt('玩法已封禁')), false);
  assert(!contestHeld(f.client, l));
  const evidence = [];
  f.client.on('diagnostic', e => evidence.push(e.event));
  f.client.onSend = () => { throw prompt('您的货轮抢占玩法已被封禁'); };
  const rejected = await run(f, l);
  assert.equal(rejected.results[0].status, 'rejected');
  assert.match(rejected.results[0].error, /抢占保护/);
  assert.equal(f.client.writes.length, 1);
  assert.equal(l.snapshot().uncertain, 0);
  assert.equal(l.snapshot().counters.treasurePetrol, 0);
  assert(evidence.includes('contestHold'));
  assert(ledger().keyRecords()[contestHoldKey].confirmed);
  const reboot = treasureFixture(), reopened = createUsageLedger('offline1', { file, now: () => Date.now() + 86400_000 });
  assert.match((await run(reboot, reopened)).notes.join(''), /抢占保护/);
  const legacy = [];
  await serviceTreasureLoot(reboot.client, reboot.config, { player: reboot.player, protocol: reboot.protocol,
    ledger: reopened, enabled: () => true, report: item => legacy.push(item) });
  assert.match(legacy[0].reason, /抢占保护/);
  assert.equal(reboot.client.writes.length, 0);
  const other = treasureFixture();
  await run(other, ledger('offline2'));
  assert(other.client.writes.length > 0);
  const waiting = treasureFixture(), before = ledger('offline3');
  waiting.client.sendWatch = async (name, body, { beforeSend }) => {
    holdOnContestRestriction(waiting.client, before, name, prompt('该玩法已封禁'));
    assert.equal(beforeSend(), false);
    throw Object.assign(Error('取消'), { request: name, notSent: true });
  };
  const aborted = await run(waiting, before);
  assert.equal(aborted.results[0].status, 'cancelled');
  assert.equal(before.snapshot().uncertain, 0);
  assert.equal(before.snapshot().counters.treasureDispatches, 0);
  console.log('通过：双入口、发送前保护、重建账本、跨日、账号隔离和普通拒绝不误判');

  assert.equal(workshopDaily(daily(false), config).id, 9571);
  assert.equal(workshopDaily(daily(true), {}), null);
  assert.equal(workshopDaily({ dailyTask: [...daily(false).dailyTask, ...daily(true).dailyTask] }, config), null);
  const wrong = daily(true);
  wrong.dailyTask[0].targetProgress = 10;
  assert.equal(workshopDaily(wrong, config), null);
  for (const [after, expected] of [[daily(true),true],[daily(false),false],[daily(true,86400),false],[null,false]]) {
    let reads = 0, claims = 0;
    const api = { async request(name, body) {
      if (name === 'DailyTaskInfoRequest') return ++reads === 1 ? daily(false) : after;
      assert.equal(name, 'DrawDailyTaskRewardRequest');
      assert.equal(body.id, 9571);
      claims++;
      return {};
    } };
    const result = await claimDailies(api, { DailyTaskInfoRequest: {}, DailyTaskInfoResponse: {}, DrawDailyTaskRewardResponse: {} },
      { config, enabled: key => key === 'dailyRewards' });
    assert.equal(claims, 1);
    assert.equal(result.find(e => e.id === 9571).ok, expected);
  }
  assert.equal(aidMerit({reward:{asset:[{id:'经验',num:5}]}}), null);
  assert.equal(aidMerit({reward:{asset:[{id:'功勋',num:0}]}}), 0);
  assert.equal(aidMerit({reward:{asset:[{id:'功勋',num:{low:5,high:0}},{id:'功勋',num:1}]}}), 6);
  console.log('通过：动态日常任务 ID、回读未领与跨日不计成功、功勋缺失与零分开');

  const target = path.join(dir, 'evidence.log'), log = createGameplayEvidence(target);
  const iso = seconds => new Date(date + seconds * 1000).toISOString();
  const write = (s, line, detail) => log.record(iso(s), 'offline1', line, detail);
  write(0, '-> [LoginRequest] seq=1 30B', { token: 'private' });
  write(1, '-> [TreasureLootSendFleetsRequest] seq=2 20B', { uid: 'private' });
  write(2, 'diagnostic', { event:'contestHold', request, private:'private' });
  write(3, 'diagnostic', { event:'contestBlocked', feature:'silicon' });
  write(4, 'diagnostic', { event:'contestBlocked', feature:'silicon' });
  write(5, '[TreasureLootStatsResponse] seq=3 {"todayRewardTimes":1,"secret":"private"}');
  write(6, '[ChipMineRewardResponse] seq=4 {"rewardInfo":{"myRewardTimes":8}}');
  write(7, '[DailyTaskInfoResponse] seq=5 ' + JSON.stringify(daily(true)));
  await log.close();
  const primary = { file:'evidence.log', text:fs.readFileSync(target,'utf8') };
  assert(!primary.text.includes('private'));
  const [result] = auditUpdate([primary], {}, config);
  assert.equal(result.dispatches.treasure, 1);
  assert.equal(result.treasure.value, 1);
  assert.equal(result.silicon.value, 8);
  assert.equal(result.blocked, 1);
  assert.equal(result.after, 0);
  assert.equal(result.workshop.claimed, true);
  assert.equal(auditStatus([result], date), 2);
  const both = { file:'protocol.log', text: iso(8) + ' [offline1] diagnostic {"event":"contestBlocked","feature":"treasure"}' };
  const ok = auditUpdate([primary,both], {}, config);
  assert.equal(auditStatus(ok, date), 0);
  assert.equal(auditStatus(ok, 0), 2);
  const conflict = { file:'protocol.log.1', text: iso(10) + ' [offline1] -> [ChipMineSendFleetRequest] seq=6 20B {}' };
  assert.equal(auditUpdate([conflict,primary], {}, config)[0].after, 1);
  assert.equal(auditStatus(auditUpdate([primary,both,conflict], {}, config), date), 1);
  const quotaConfig = structuredClone(config);
  quotaConfig.tables.TreasureLootParamCfg = { data: [{paramName:'每日宝藏奖励次数',paramValue:3}] };
  const checked = { file:'protocol.log', text:[
    iso(1)+' [offline1] diagnostic {"event":"siliconCheck","fleet":"1","free":0,"mining":true,"emptyOnly":false,"mode":"normal","plan":"wait","ownPower":1000,"ratio":120}',
    iso(2)+' [offline1] diagnostic {"event":"siliconCheck","fleet":"1","free":0,"mining":false,"emptyOnly":false,"mode":"normal","plan":"contest","ownPower":1000,"targetPower":1200,"ratio":120}',
    iso(3)+' [offline1] diagnostic {"event":"siliconOccupied","fleet":"1","contested":true}',
    iso(4)+' [offline1] [TreasureLootStatsResponse] seq=10 {"todayRewardTimes":3}',
  ].join('\n') };
  const [pass] = auditUpdate([checked],{},quotaConfig);
  assert.equal(pass.invalidContest,0);
  assert.equal(pass.occupiedContest,1);
  assert.equal(pass.afterFull,0);
  assert.equal(auditUpdate([{...checked,text:checked.text.replace('1200,','1201,')}],{},quotaConfig)[0].invalidContest,1);
  const late = { file:'protocol.log.1', text:iso(6)+' [offline1] -> [TreasureLootSendFleetsRequest] seq=11 20B {}' };
  assert.equal(auditStatus(auditUpdate([checked,late],{},quotaConfig),date),1);
  assert.equal(auditUpdate([checked,{...late,text:late.text.replace(iso(6),iso(86406))}],{},quotaConfig)[0].afterFull,0);
  assert.equal(auditUpdate([primary], {}, config, date + 9000).length, 0);
  const bad = { file:'protocol.log', text: iso(13) + ' [offline1] [DailyTaskInfoResponse] seq=7 {截断' };
  assert.match(formatAudit(auditUpdate([primary,bad], {}, config)), /存在不完整记录/);
  console.log('通过：日志轮转顺序、脱敏、去重、时间筛选、截断、保护后派遣冲突与领奖回读');
} finally {
  fs.rmSync(dir, { recursive:true, force:true });
}
