import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { exactAutomationId } from '../src/automation-policy.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-expedition-test-'));
process.env.CW_DATA_DIR = dir;
process.env.CW_CONFIG_PACK = path.join(dir, 'config.json');
const heroIds = Array.from({ length: 12 }, (_, i) => 'hero-' + (i + 1));
const config = {
  ModuleOpenCfg: [
    { moduleId: '远征', playerLevel: 30 }, { moduleId: '英雄装备', playerLevel: 16 }, { moduleId: '英雄徽章', playerLevel: 12 },
  ],
  GameplayOpenCfg: [{ gameplay: '远征', openDays: [15, 1, 1] }, { gameplay: '芯片', openDays: [0, 0, 1] }],
  HeroCfg: heroIds.map((id, i) => ({ id, name: '英雄 ' + (i + 1), qualityIndex: 3, career: i === 0 ? '坦克' : i === 1 ? '法师' : '射手',
    featureDesc: i === 1 ? '群体治疗' : '' })),
  ExpeditionRaidCfg: [{ raidId: 1001, unlockLv: 30, dungeonName: '远征·副本{0}', dungeonParam: '1', heroCount: 10, oraRequir: [4, 10] }],
  ExpeditionStageCfg: [100101, 100102, 100103].map(stageId => ({ raidId: 1001, stageId, difficulty: 1 })),
  ExpeditionDefendHeroCfg: [{ defendHeroId: 10101, defendHeroList: ['hero-12'], defendHeroPosList: ['10,3'] }],
  ExpeditionBuffsCfg: [
    { buffId: 1001, buffName: '恢复生命', type: '单次' },
    { buffId: 1002, buffName: '复活英雄', type: '单次' },
  ],
  FormationHeroNumCfg: [{ heroNum: 5, mainlineStage: 0 }],
  FormationTypePositionCfg: [5, 4, 3, 2, 1].map(x => ({ id: 1, position: [x, 3] })),
  EquipCfg: [{ id: '大炮', name: '大炮', type: '武器', qualityIndex: 5 }, { id: '小枪', name: '小枪', type: '武器', qualityIndex: 2 }],
  HeroBadgeUnlockCfg: [{ pos: 1, level: 1 }],
  HeroBadgeCfg: [{ id: '射手徽章', name: '射手徽章', career: '射手', qualityIndex: 5 }],
  ChipUnlockCfg: [{ pos: 1, unlockLv: 50 }],
  SmallChipCfg: [{ id: '暴击芯片', showName: '暴击芯片', type: '暴击', level: 5, baseAttrs: [['暴击', 0.1]] }],
};
fs.writeFileSync(process.env.CW_CONFIG_PACK, JSON.stringify(Object.entries(config).map(([name, data]) => [0, name, { data }])));
const { createConsole } = await import('../src/server.mjs');
const { saveStore } = await import('../src/accounts.mjs');
const { createUsageLedger } = await import('../src/usage-ledger.mjs');
saveStore({ activeId: 'test', accounts: [{ id: 'test', label: '远征测试', url: 'ws://invalid.invalid', login: {}, automation: { enabled: false } }] });
const app = createConsole({ port: 0, protocol: { BattleAttr: { attri_healthPoint: 1 } } });
const base = await app.listen();
const equip = { uid: 25, equipId: '大炮', level: 7, star: 0 };
const oldEquip = { uid: 26, equipId: '小枪', level: 1, star: 0 };
const badge = { uid: 35, badgeId: '射手徽章', level: 9, star: 0 };
const heroes = heroIds.map((heroId, i) => ({ heroId, level: 100, power: 4000 - i * 150, star: 18,
  attributes: [{ attr: 1, value: 1000 }], equips: [], badges: [], chips: [], exclusive: { level: i === 0 ? 50 : 49 } }));
heroes[0].equips.push(oldEquip);
heroes[10].equips.push(equip);
const writes = [];
const now = Math.floor(Date.now() / 1000);
const info = { raidId: 0, passedStage: 0, stageFormId: 0, stagePower: 0, formation: null, hero: [], buff: [], stageBuff: [], passedRaid: [], endTime: 0 };
let battleOutcome = 'won';
let blockEquip = false;
const client = new EventEmitter();
client.connected = true;
client.stop = () => { client.connected = false; };
client.snapshot = () => ({ state: 'READY' });
client.request = async (name, body, response) => {
  if (name === 'ExpeditionInfoRequest') return structuredClone(info);
  if (name === 'AllHeroRequest') return { heroes: structuredClone(heroes) };
  if (name === 'EquipsRequest') return { equip: structuredClone([equip, oldEquip]) };
  if (name === 'BadgesRequest') return { badge: structuredClone([badge]) };
  if (name === 'AllItemRequest') return { items: [{ itemId: '暴击芯片', num: 1 }] };
  writes.push([name, structuredClone(body)]);
  if (name === 'ExpeditionChooseRaidRequest') {
    assert.equal(response, 'ExpeditionInfoResponse');
    Object.assign(info, { raidId: body.raidId, stageFormId: 10101, stagePower: 400, endTime: now + 3000,
      hero: body.heroId.map(id => ({ heroId: id, hp: 1000 })) });
    return structuredClone(info);
  }
  if (name === 'ExpeditionSaveFormationRequest') {
    info.formation = structuredClone(body.formation);
    return { formation: info.formation };
  }
  if (name === 'ExpeditionChallengeRequest') {
    if (battleOutcome === 'timeout') throw Error('timeout waiting for ExpeditionChallengeResponse');
    if (battleOutcome === 'won') {
      info.passedStage = body.stageId;
      for (const hero of info.hero) hero.hp = 475;
      info.stageBuff = body.stageId === 100103 ? [] : [1001, 1002];
    }
    return { raidId: body.raidId, stageId: info.passedStage };
  }
  if (name === 'ExpeditionChooseBuffRequest') {
    assert.equal(body.buffId, 1001);
    info.stageBuff = [];
    for (const hero of info.hero) hero.hp += 300;
    return { hero: structuredClone(info.hero), buff: [] };
  }
  assert.fail('未声明的请求 ' + name);
};
client.sendWatch = async (name, body, { beforeSend }) => {
  assert(beforeSend());
  writes.push([name, structuredClone(body)]);
  const hero = heroes.find(h => h.heroId === body.heroId);
  const uid = exactAutomationId(body.uid);
  if (name === 'TakeOffEquipRequest') hero.equips = hero.equips.filter(item => exactAutomationId(item.uid) !== uid);
  else if (name === 'PutOnEquipRequest') {
    if (blockEquip && uid === '25' && body.heroId === 'hero-1') throw Object.assign(Error('测试：装备拒绝'), { prompt: true });
    hero.equips.push(uid === '25' ? equip : oldEquip);
  } else if (name === 'PutOnBadgeRequest') hero.badges.push({ ...badge, pos: body.pos });
  else if (name === 'PutOnChipRequest') hero.chips.push({ chipId: body.chipId, pos: body.pos });
  else assert.fail('未声明的换装请求 ' + name);
};

const url = base + '/api/expedition';
async function query(body) {
  const response = await fetch(url + (body ? '/step' : '') + '?account=test', body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true, ...body }),
  } : {});
  return { status: response.status, data: await response.json() };
}
async function ok(body) {
  const { status, data } = await query(body);
  assert.equal(status, 200, JSON.stringify(data));
  return data;
}
try {
  await fetch(base + '/api/accounts');
  const session = app.sessions.get('test');
  session.client = client;
  session.player = { level: 35, playerId: 9, worldId: 3000001, worldOpenTime: now - 20 * 86400, mainlineStage: 35 };
  const markup = await (await fetch(base)).text();
  assert.match(markup, /id="expedition-view"/);
  assert.match(markup, /function renderExpedition/);
  session.player.level = 29;
  assert.equal((await ok()).mode, 'locked');
  session.player.level = 35;
  const draft = await ok();
  assert.equal(draft.mode, 'select');
  assert.equal(draft.suggested.length, 10);
  assert.equal(writes.length, 0);
  const selected = [...heroIds.slice(0, 9), heroIds[10]];
  assert.notEqual((await query({ action: 'start', version: draft.version, heroIds: selected.slice(0, 9) })).status, 200);
  assert.equal(writes.length, 0);
  const start = await ok({ action: 'start', version: draft.version, heroIds: selected });
  const plan = start.view;
  assert.equal(plan.stage, 1);
  assert.equal(plan.mode, 'challenge');
  assert.deepEqual(plan.heroes.map(h => h.heroId).sort(), selected.sort());
  assert.deepEqual(new Set(plan.plan.moves.map(change => change.kind)), new Set(['equipment', 'badge', 'chip']));
  assert.equal(plan.plan.moves.find(change => change.kind === 'chip').hero, '英雄 1');
  assert.equal(writes.length, 1);

  blockEquip = true;
  assert.notEqual((await query({ action: 'challenge', version: plan.version })).status, 200);
  assert.equal(writes.filter(([name]) => name === 'ExpeditionChallengeRequest').length, 0);
  assert.equal(heroes[0].equips[0].uid, oldEquip.uid);
  assert.equal(heroes[10].equips[0].uid, equip.uid);
  blockEquip = false;

  const requestOne = { action: 'challenge', version: plan.version };
  const first = await ok(requestOne);
  assert.equal(first.view.passed, 1);
  assert.equal(first.view.stage, 2);
  assert.equal(first.view.heroes[0].hp, 775);
  assert.match(first.message, /已选 恢复生命/);
  assert.notEqual((await query(requestOne)).status, 200);
  assert.equal(writes.filter(([name]) => name === 'ExpeditionChallengeRequest').length, 1);
  assert.equal(heroes[0].equips[0].uid, equip.uid);
  assert.equal(heroes[10].equips.length, 0);
  assert.deepEqual(writes.filter(([name]) => name.startsWith('Expedition')).map(row => row[0]),
    ['ExpeditionChooseRaidRequest', 'ExpeditionSaveFormationRequest', 'ExpeditionChallengeRequest', 'ExpeditionChooseBuffRequest']);

  client.serverClockOffsetMs = 0;
  battleOutcome = 'lost';
  const lost = await ok({ action: 'challenge', version: first.view.version });
  assert.equal(lost.view.passed, 1);
  assert.match(lost.message, /战败/);
  assert.notEqual(lost.view.version, first.view.version);
  assert.notDeepEqual(lost.view.plan.lineup.map(hero => hero.heroId), first.view.plan.lineup.map(hero => hero.heroId));

  battleOutcome = 'timeout';
  const uncertain = await ok({ action: 'challenge', version: lost.view.version });
  assert.equal(uncertain.view.mode, 'pending');
  assert.equal((await ok({ action: 'reconcile' })).view.mode, 'pending');
  assert.equal(writes.filter(([name]) => name === 'ExpeditionChallengeRequest').length, 3);
  const ledger = createUsageLedger('test');
  assert.equal(Object.values(ledger.keyRecords()).filter(r => !r.confirmed).length, 1);
  info.passedStage = 100102;
  info.stageBuff = [1001, 1002];
  const ready = await ok({ action: 'reconcile' });
  assert.equal(ready.view.mode, 'buff');
  assert.equal(writes.filter(([name]) => name === 'ExpeditionChallengeRequest').length, 3);
  const chosen = await ok({ action: 'buff', version: ready.view.version, buffId: 1001 });
  assert.equal(chosen.view.stage, 3);
  battleOutcome = 'won';
  const completed = await ok({ action: 'challenge', version: chosen.view.version });
  assert.equal(completed.view.mode, 'complete');
  assert.equal(completed.view.passed, completed.view.total);
  assert.equal(writes.filter(([name]) => name === 'ExpeditionChooseBuffRequest').length, 2);
  console.log('expedition ok: page, player roster, equipment rollback, legal chip slot, confirmed progress and buffs, defeat, unknown-result reconciliation');
} finally {
  await app.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
