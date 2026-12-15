import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createUsageLedger, defaultSettings, exportAutomationSettings, importAutomationSettings, validateSettings } from '../src/automation-settings.mjs';
import { exactAutomationId } from '../src/automation-policy.mjs';
import { cityDistance, cityWarReservedFleets, readCityWar, planCityWar, runCityWar } from '../src/city-war.mjs';
import { fleetRecordReason, reserveDispatch } from '../src/fleet-availability.mjs';
import { readFleetStations, planFleetStations, runFleetStations } from '../src/fleet-station.mjs';
import { planSiliconMining, runSiliconMining } from '../src/silicon-mining.mjs';
import { maintenancePolicies } from '../src/fleet-maintenance.mjs';
import { runLoop } from '../src/loop.mjs';
import { warForgeFixture, warForgeSettings } from './fixtures/war-forge.mjs';

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-city-routing-'));
const usage = () => createUsageLedger('isolated', { file: path.join(fs.mkdtempSync(path.join(temporary, 'account-')), 'usage.json') });
const one = '1远征船', two = '2远征船';
const preference = (id, values = {}) => ({ id, role: 'attack', autoRepair: true, repairSpeedUp: false, marchSpeedUp: false, ...values });
const read = (f, settings) => readCityWar(f.client, f.protocol, f.config, f.player, settings.cityWar, { mapLoader: f.mapLoader });
const run = (f, settings, ledger = usage()) => runCityWar(f.client, f.protocol, f.config, f.player, { getSettings: () => settings, ledger, mapLoader: f.mapLoader });
const fight = (left, right) => [{ index: 0, leftFighter: { name: '甲', isNpc: false, guildIdx: left }, rightFighter: { name: '乙', isNpc: false, guildIdx: right } }];
function centerFixture() {
  const f = warForgeFixture();
  f.config.tables['1_CityCfg'].data.push({ id: 101, name: '山景城', level: 15 }, { id: 102, name: '近城', level: 10 }, { id: 103, name: '侧城', level: 11 });
  Object.assign(f.map.cityInfo, { 101: { gridIdx: 55 }, 102: { gridIdx: 54 }, 103: { gridIdx: 56 } });
  f.state.cities.push({ id: 101, guildIdx: 7 }, { id: 102, guildIdx: 7 }, { id: 103, guildIdx: 8 });
  return f;
}
const check = async (name, test) => { await test(); console.log('通过：' + name); };

try {
  await check('旧导入补齐独立驻扎和偏好，并验证双职责、修理及加速设置', () => {
    const initial = defaultSettings(), old = exportAutomationSettings(initial);
    delete old.settings.fleetStation; delete old.settings.cityWar.fleetPreferences; delete old.settings.cityWar.queueLimit; delete old.settings.cityWar.dailyDiamondLimit;
    const imported = importAutomationSettings(old);
    assert.deepEqual(imported.fleetStation, initial.fleetStation);
    assert.deepEqual(imported.cityWar, initial.cityWar);
    const s = warForgeSettings();
    s.cityWar.fleetPreferences = [preference(one, { role: 'both', autoRepair: false, marchSpeedUp: true })];
    assert.deepEqual(importAutomationSettings(exportAutomationSettings(s)).cityWar, s.cityWar);
    assert.deepEqual(maintenancePolicies(s).map(row => row.buildingId), [two]);
    s.cityWar.fleetPreferences[0].marchTargetSeconds = 20;
    assert.equal(importAutomationSettings(exportAutomationSettings(s)).cityWar.fleetPreferences[0].marchTargetSeconds, 20);
    s.cityWar.fleetPreferences[0].marchTargetSeconds = 25;
    assert.throws(() => validateSettings(s), error => !!error.fields?.['cityWar.fleetPreferences']);
    s.cityWar.fleetPreferences[0].marchTargetSeconds = 20;
    s.cityWar.fleetIds = [two];
    assert.throws(() => validateSettings(s), error => !!error.fields?.['cityWar.fleetPreferences']);
  });

  await check('中心驻扎在城战关闭时独立执行，本盟持有山景城时选择山景城，忙碌舰队等待', async () => {
    const f = centerFixture(), s = warForgeSettings(), ledger = usage();
    s.cityWar.enabled = false; s.forge.enabled = false; s.fleetStation.enabled = true;
    f.state.war.startTime -= 7200; f.state.war.endTime -= 7200;
    f.state.fleets[1].state = 3; f.state.fleets[2].state = 4;
    const state = await readFleetStations(f.client, f.protocol, f.config, f.player, { mapLoader: f.mapLoader });
    assert.deepEqual(state.stations.map(row => [row.id, row.level]), [[101, 15]]);
    assert.deepEqual(planFleetStations(state, s, ledger, f.client).actions.map(row => [row.buildingId, row.cityId]), [[one, 101]]);
    f.client.sendWatch = async (name, body) => {
      f.client.writes.push({ name, body });
      Object.assign(f.state.fleets[0], { state: 2, targetCityId: body.cityId, targetGridIdx: 55 });
    };
    const options = { getSettings: () => s, ledger, enabled: () => true, mapLoader: f.mapLoader };
    await runFleetStations(f.client, f.protocol, f.config, f.player, options);
    assert.equal(fleetRecordReason(ledger.keyRecords(), one, state.worldId), '舰队尚未到达驻点');
    await runFleetStations(f.client, f.protocol, f.config, f.player, options);
    Object.assign(f.state.fleets[0], { state: 1, cityId: 101, curGridIdx: 0, targetCityId: 0, targetGridIdx: 0 });
    await runFleetStations(f.client, f.protocol, f.config, f.player, options);
    assert.deepEqual(f.client.writes, [{ name: 'MoveFleetsToCityRequest', body: { buildingId: [one], cityId: 101 } }]);
    assert.deepEqual(ledger.keyRecords(), {});
  });

  await check('中心驻扎只看距山景城的距离，跨圈找最近己城，同距待命，新的近城可以替换高级远城', async () => {
    const f = centerFixture(), s = warForgeSettings(), ledger = usage();
    s.fleetStation.enabled = true;
    f.state.war.startTime -= 7200; f.state.war.endTime -= 7200;
    f.state.cities.find(c => c.id === 101).guildIdx = 8;
    f.state.cities.find(c => c.id === 103).guildIdx = 7;
    f.config.tables['1_CityCfg'].data.push({ id: 104, name: '远处高级城', level: 14 });
    f.map.cityInfo[104] = { gridIdx: 58 };
    const city = { id: 104, guildIdx: 7 };
    f.state.cities.push(city);
    const plan = async () => planFleetStations(
      await readFleetStations(f.client, f.protocol, f.config, f.player, { mapLoader: f.mapLoader }), s, ledger, f.client);
    f.state.fleets[0].cityId = 104;
    f.state.fleets[1].cityId = 103;
    const first = await plan();
    assert.equal(first.actions.find(a => a.buildingId === one).cityId, 102);
    assert(!first.actions.some(a => a.buildingId === two));
    f.state.cities.find(c => c.id === 102).battlePoints = fight(7, 8);
    assert.equal((await plan()).actions.find(a => a.buildingId === one).cityId, 103);
    f.state.cities.find(c => c.id === 103).guildIdx = 8;
    f.state.fleets[0].cityId = 1;
    assert.equal((await plan()).actions.find(a => a.buildingId === one).cityId, 104);
    f.state.cities.find(c => c.id === 101).guildIdx = 7;
    f.config.tables['1_CityCfg'].data.find(c => c.id === 101).level = 1;
    assert.equal((await plan()).actions.find(a => a.buildingId === one).cityId, 101);
    f.config.tables['1_CityCfg'].data.find(c => c.id === 101).name = '其他城市';
    assert.match((await plan()).notes.join(''), /缺少山景城/);
  });

  await check('中心驻点可直接按城战出征，游戏原生委任关闭时无需等待已用次数', async () => {
    const f = centerFixture(), s = warForgeSettings();
    s.cityWar.fleetIds = [one];
    Object.assign(f.state.fleets[0], { state: 1, cityId: 101, curGridIdx: 0, autoFight: { isOn: false, todayTimes: 0 } });
    const snapshot = await read(f, s);
    assert.equal(snapshot.distances[101][2], cityDistance(f.map, 101, 2));
    assert.notEqual(snapshot.distances[101][2], snapshot.targets[0].distance);
    let plan = planCityWar(snapshot, s);
    assert.equal(plan.actions[0]?.stationId, 101);
    assert.equal(plan.actions[0]?.cityId, 2);
    const ledger = usage();
    await run(f, s, ledger);
    assert.deepEqual(f.client.writes.map(row => row.name), ['MoveFleetsToCityRequest']);
    Object.assign(f.state.fleets[0], { state: 1, cityId: 101, curGridIdx: 55 });
    assert.equal(planCityWar(await read(f, s), s).actions.length, 0);
    f.state.fleets[0].curGridIdx = 0;
    f.state.cities.find(city => city.id === 101).guildIdx = 8;
    plan = planCityWar(await read(f, s), s);
    assert.equal(plan.actions.length, 0);
  });

  await check('F1 唯一目标且多盟同攻时，两支空闲队在同一轮出征；不等队列降至旧上限', async () => {
    const f = warForgeFixture(), s = warForgeSettings();
    s.cityWar.queueLimit = 10;
    f.state.cities[1].attackFleetNum = 24;
    f.state.war.declarations.push({ attackGuildIdx: 9, defenceGuildIdx: 8, cityId: 2 });
    const result = await run(f, s);
    assert.deepEqual(result.results.map(r => [r.step.buildingId, r.step.cityId, r.status]),
      [[one, 2, 'confirmed'], [two, 2, 'confirmed']]);
    assert(!f.calls.some(call => call.name === 'CampaignReportsRequest'));
  });

  await check('攻守皆可时跨两侧选最短队列，同队列由实际驻点就近', async () => {
    const f = warForgeFixture(), s = warForgeSettings();
    s.cityWar.fleetIds = [one]; s.cityWar.fleetPreferences = [preference(one, { role: 'both' })];
    f.state.cities[1].attackFleetNum = 12;
    f.state.cities.push({ id: 4, guildIdx: 7, defenceFleetNum: 0, priorityDefFleetNum: 0, battlePoints: fight(9, 7) });
    f.config.tables['1_CityCfg'].data.push({ id: 4, name: '守城', guildIndex: 0 });
    f.map.cityInfo[4] = { gridIdx: 600 };
    f.state.war.declarations.push({ attackGuildIdx: 9, defenceGuildIdx: 7, cityId: 4 }, { attackGuildIdx: 7, defenceGuildIdx: 8, cityId: 3 });
    const step = planCityWar(await read(f, s), s).actions[0];
    assert.deepEqual([step.cityId, step.role, step.queueAhead], [3, 'attack', 0]);
    f.state.cities.find(city => city.id === 3).attackFleetNum = 1;
    assert.deepEqual((await run(f, s)).results.map(r => [r.step.cityId, r.step.role]), [[4, 'defence']]);
  });

  await check('有合法防守时，唯一守城的未知队列或拥挤均不阻止出战', async () => {
    const f = warForgeFixture(), s = warForgeSettings();
    s.cityWar.fleetIds = [one]; s.cityWar.fleetPreferences = [preference(one, { role: 'both' })];
    f.state.cities[2].guildIdx = 7;
    f.state.cities[2].defenceFleetNum = 48;
    f.state.war.declarations.push({ attackGuildIdx: 9, defenceGuildIdx: 7, cityId: 3 });
    f.state.fuel = 0;
    const snapshot = await read(f, s);
    snapshot.targets.find(t => t.id === 3).queue = null;
    const plan = planCityWar(snapshot, s);
    assert.deepEqual(plan.actions.map(a => [a.role,a.cityId,a.cost,a.queueAhead]), [['defence',3,0,null]]);
    assert.match(plan.actions[0].label, /队列未同步/);
    assert.deepEqual((await run(f, s)).results.map(r => [r.step.cityId, r.status]), [[3,'confirmed']]);
  });

  await check('加速遵守逐队选项与全局预算，出征行军只按当前任务加速一次', async () => {
    const f = warForgeFixture(), s = warForgeSettings(), ledger = usage();
    s.cityWar.fleetIds = [one]; s.cityWar.fleetPreferences = [preference(one, { marchSpeedUp: true })];
    s.cityWar.dailyDiamondLimit = 90; s.resources.diamondDailyLimit = 90;
    f.config.tables.WorldParamCfg.data.push({ paramName: '行军加速消耗', paramValue: 30 });
    const stamp = Math.floor(Date.now() / 1000);
    Object.assign(f.state.fleets[0], { state: 2, targetCityId: 2, moveStartTs: stamp - 5, moveEndTs: stamp + 120 });
    ledger.confirm(ledger.reserve({}, {}, {}, { uniqueKey: `cityWar:${exactAutomationId(f.player.worldId)}:1`, details: { kind: 'cityDispatch', buildingId: one, cityId: 2 } }));
    const request = f.client.request;
    f.client.request = (name, ...args) => name === 'AllResourceRequest' ? { list: [{ res: 4, amount: 1000 }] } : request(name, ...args);
    f.client.sendWatch = async (name, body) => { assert.equal(name, 'SpeedUpFleetRequest'); f.client.writes.push({ name, body }); f.state.fleets[0].moveEndTs = stamp + 45; };
    await run(f, s, ledger); assert.equal(f.client.writes.length, 0);
    s.resources.allowDiamonds = true;
    await run(f, s, ledger); await run(f, s, ledger);
    assert.deepEqual(f.client.writes, [{ name: 'SpeedUpFleetRequest', body: { buildingId: one } }]);
    assert.equal(ledger.snapshot().counters.cityWarDiamonds, 30);
    assert.equal(ledger.snapshot().counters.diamonds, 30);
    assert.equal(ledger.pendingCounters().diamonds, undefined);
  });

  await check('新出征达到逐队行军档位前逐笔确认，20 秒以内停止购买', async () => {
    const f = warForgeFixture(), s = warForgeSettings(), ledger = usage();
    s.cityWar.fleetIds = [one];
    s.cityWar.fleetPreferences = [preference(one, { marchSpeedUp: true, marchTargetSeconds: 20 })];
    s.resources.allowDiamonds = true; s.cityWar.dailyDiamondLimit = 120; s.resources.diamondDailyLimit = 120;
    f.config.tables.WorldParamCfg.data.push({ paramName: '行军加速消耗', paramValue: 30 });
    const send = f.client.sendWatch, stamp = Math.floor(Date.now() / 1000), remaining = [55, 20];
    f.client.sendWatch = async (name, body) => {
      if (name === 'MoveFleetsToCityRequest') {
        await send(name, body);
        f.state.fleets[0].moveEndTs = stamp + 90;
        return;
      }
      assert.equal(name, 'SpeedUpFleetRequest');
      assert.equal(body.buildingId, one);
      assert(remaining.length, '达到目标后不能再加速');
      f.client.writes.push({ name, body });
      f.state.fleets[0].moveEndTs = stamp + remaining.shift();
    };
    const result = await run(f, s, ledger);
    await run(f, s, ledger);
    assert.deepEqual(f.client.writes.map(row => row.name), ['MoveFleetsToCityRequest', 'SpeedUpFleetRequest', 'SpeedUpFleetRequest']);
    assert.deepEqual(result.results.map(row => row.status), ['confirmed', 'confirmed', 'confirmed']);
    assert.equal(ledger.confirmedCounters().cityWarDiamonds, 60);
    assert.equal(ledger.pendingCounters().diamonds, undefined);
  });

  await check('行军加速未知时等待回读，确认后继续受剩余城战预算约束', async () => {
    const f = warForgeFixture(), s = warForgeSettings(), ledger = usage();
    s.cityWar.fleetIds = [one];
    s.cityWar.fleetPreferences = [preference(one, { marchSpeedUp: true, marchTargetSeconds: 10 })];
    s.resources.allowDiamonds = true; s.cityWar.dailyDiamondLimit = 30;
    f.config.tables.WorldParamCfg.data.push({ paramName: '行军加速消耗', paramValue: 30 });
    const stamp = Math.floor(Date.now() / 1000);
    Object.assign(f.state.fleets[0], { state: 2, targetCityId: 2, moveStartTs: stamp - 5, moveEndTs: stamp + 180 });
    ledger.confirm(ledger.reserve({}, {}, {}, { uniqueKey: `cityWar:${exactAutomationId(f.player.worldId)}:1`,
      details: { kind: 'cityDispatch', buildingId: one, cityId: 2 } }));
    f.client.sendWatch = async (name, body) => {
      assert.equal(name, 'SpeedUpFleetRequest');
      f.client.writes.push({ name, body });
      throw Error('模拟未知加速结果');
    };
    await run(f, s, ledger); await run(f, s, ledger);
    assert.equal(f.client.writes.length, 1);
    assert.equal(ledger.pendingCounters().diamonds, 30);
    f.state.fleets[0].moveEndTs = stamp + 70;
    await run(f, s, ledger);
    assert.equal(ledger.confirmedCounters().cityWarDiamonds, 30);
    assert.equal(ledger.pendingCounters().diamonds, undefined);
    assert.equal(f.client.writes.length, 1);
  });

  await check('维修加速未知时保留钻石，服务器确认缩短维修后解除未决', async () => {
    const f = warForgeFixture(), s = warForgeSettings(), ledger = usage();
    s.cityWar.fleetIds = [one]; s.cityWar.fleetPreferences = [preference(one, { repairSpeedUp: true })];
    s.resources.allowDiamonds = true; s.cityWar.dailyDiamondLimit = 20;
    f.config.tables.SpeedUpRubyCfg = { data: [{ minute: 0, fleet: 10 }] };
    const stamp = Math.floor(Date.now() / 1000);
    Object.assign(f.state.fleets[0], { state: 4, durability: 1200, repairing: { startTs: stamp - 1, endTs: stamp + 85 } });
    ledger.confirm(ledger.reserve({}, {}, {}, { uniqueKey: `cityWar:${exactAutomationId(f.player.worldId)}:1`, details: { kind: 'cityRepair', buildingId: one } }));
    const request = f.client.request;
    f.client.request = (name, ...args) => name === 'AllResourceRequest' ? { list: [{ res: 4, amount: 1000 }] } : request(name, ...args);
    f.client.sendWatch = async (name, body) => { f.client.writes.push({ name, body }); throw Error('连接未确认加速结果'); };
    await run(f, s, ledger); await run(f, s, ledger);
    assert.equal(f.client.writes.length, 1);
    assert.equal(f.client.writes[0].name, 'SpeedUpRepairRequest');
    assert.equal(ledger.pendingCounters().diamonds, 20);
    f.state.fleets[0].repairing.endTs = stamp + 5;
    await run(f, s, ledger);
    assert.equal(ledger.pendingCounters().diamonds, undefined);
    assert.equal(ledger.confirmedCounters().cityWarDiamonds, 20);
  });

  await check('派遣前目标归属变化时按最新己城名单重排', async () => {
    const f = centerFixture(), s = warForgeSettings(), ledger = usage();
    s.cityWar.enabled = false; s.fleetStation.enabled = true;
    f.state.war.startTime -= 7200; f.state.war.endTime -= 7200;
    f.state.fleets[0].autoFight.isOn = false;
    f.state.fleets[1].state = f.state.fleets[2].state = 3;
    let reads = 0;
    f.beforeRead = name => {
      if (name === 'WorldInfoRequest' && ++reads === 2) f.state.cities.find(city => city.id === 101).guildIdx = 8;
    };
    await runFleetStations(f.client, f.protocol, f.config, f.player, { getSettings: () => s, ledger, enabled: () => true, mapLoader: f.mapLoader });
    assert.equal(f.client.writes[0]?.body.cityId, 102);
  });

  await check('常规挂机独立核对驻扎且没有合规己城时等待', async () => {
    const f = centerFixture(), s = warForgeSettings(), ledger = usage();
    s.cityWar.enabled = s.forge.enabled = false; s.fleetStation.enabled = true;
    f.config.resources = null;
    // 真实挂机入口从本地地图加载。夹具缺少本机地图中的对应驻点时保持等待，并且不会派去其他地图中的同编号城市。
    f.state.cities = f.state.cities.filter(row => row.id < 100);
    await runLoop(f.client, f.protocol, { config: f.config, player: f.player, rounds: 1, allowMutate: true,
      getSettings: () => s, usageLedger: ledger, isEnabled: () => false });
    assert.equal(f.client.writes.length, 0);
    assert(f.calls.some(call => call.name === 'WarDeclarationRequest'));
  });

  await check('盟战独占开关在城战时段保留全部舰队、持续尝试撤回采矿船且暂停中心驻扎，不派其他任务', async () => {
    const f = centerFixture(), s = warForgeSettings(), ledger = usage();
    // 旧导出迁移默认关闭 exclusiveDuringWar
    const old = exportAutomationSettings(defaultSettings());
    delete old.settings.cityWar.exclusiveDuringWar;
    assert.equal(importAutomationSettings(old).cityWar.exclusiveDuringWar, false);

    // 城战时段即使暂时没有宣战目标，独占开关也保留全部舰队；时段外自动释放
    s.cityWar.enabled = true;
    s.cityWar.exclusiveDuringWar = true;
    s.cityWar.fleetIds = [one, two];
    const nowSec = Math.floor(Date.now() / 1000);
    const inWarSnap = { startTime: nowSec - 60, endTime: nowSec + 3600, targets: [], fleets: [{ buildingId: one }, { buildingId: two }, { buildingId: '3远征船' }], reason: '' };
    assert.deepEqual(cityWarReservedFleets(inWarSnap, s, nowSec), [one, two, '3远征船']);
    assert.deepEqual(cityWarReservedFleets(inWarSnap, s, nowSec + 4000), []);

    // 独立驻扎开关关闭或开启都不可在战时抢派
    s.fleetStation.enabled = false;
    f.state.fleets[0].autoFight.isOn = false;
    f.state.fleets[1].state = 5; f.state.fleets[1].curGridIdx = 700; f.state.fleets[1].chipWar = { rewardTs: nowSec + 600 };
    f.state.fleets[2].state = 3;
    reserveDispatch(f.client, 'cityWar', [one, two, '3远征船']);
    const stationState = await readFleetStations(f.client, f.protocol, f.config, f.player, { mapLoader: f.mapLoader });
    assert.equal(planFleetStations(stationState, s, ledger, f.client).actions.length, 0);
    s.fleetStation.enabled = true;
    assert.deepEqual(planFleetStations(stationState, s, ledger, f.client).actions, []);
    await runFleetStations(f.client, f.protocol, f.config, f.player, { getSettings: () => s, ledger, enabled: () => true, mapLoader: f.mapLoader });
    assert.deepEqual(f.client.writes, []);

    // 硅矿撤回模式：未满首次15分钟时等待重试且不新派；满足后立刻撤回，即使 silicon.enabled=false
    s.silicon.enabled = false;
    s.silicon.fleets[0].enabled = true; s.silicon.fleets[1].enabled = false;
    const mineSnap = {
      checkedAt: nowSec, worldId: exactAutomationId(f.player.worldId), playerId: exactAutomationId(f.player.playerId),
      guildIdx: 7, reason: '', notes: [], reward: { myRewardTimes: 0, rewardLimit: 10, rewardResetTime: nowSec + 86400 },
      dailyRewards: 0, fuel: 50000, petrolCost: 100, pendingFuel: 0, repairs: {}, blacklist: [], fightTimes: 0, maxFightTimes: 10,
      fleets: [
        { buildingId: one, state: 1, curGridIdx: 0, targetGridIdx: 0, treasureLootUid: 0, durability: 1000, maxDura: 1000, power: 500000, autoFight: { isOn: false } },
        { buildingId: two, state: 5, curGridIdx: 700, targetGridIdx: 0, treasureLootUid: 0, chipWar: { rewardTs: nowSec + 600 }, durability: 1000, maxDura: 1000, power: 500000, autoFight: { isOn: false } },
      ],
      buildings: [{ buildingId: one, level: 10, fleet: { formation: { heroPositions: [{ heroId: '1' }] } } }, { buildingId: two, level: 10, fleet: { formation: { heroPositions: [{ heroId: '2' }] } } }],
      mines: [{ gridId: 700, tier: 'PURPLE', color: 3, name: '中等硅矿', positionNum: 2, positions: [{ index: 0, player: { fleetId: two, rewardTimes: 0 } }] }],
    };
    const waitingPlan = planSiliconMining(mineSnap, s, ledger, f.client, { retreatOnly: true });
    assert.equal(waitingPlan.hasMiningFleets, true);
    assert.equal(waitingPlan.actions.length, 0, '未满首次15分钟不能撤回，且不能新派空闲舰队');
    assert.match(waitingPlan.rows.find(r => r.id === two).reason, /尚未完成首次15分钟采集/);

    mineSnap.mines[0].positions[0].player.rewardTimes = 1;
    const retreatPlan = planSiliconMining(mineSnap, s, ledger, f.client, { retreatOnly: true });
    assert.deepEqual(retreatPlan.actions.map(a => [a.kind, a.buildingId, a.request]), [['siliconRetreat', two, 'ChipMineRetreatRequest']]);

    // 端到端 runSiliconMining(retreatOnly: true) 真实发出撤回请求
    const siliconLedger = usage();
    f.config.tables.GameplayOpenCfg.data.push({ gameplay: '芯片', openDays: [1, 1, 1] });
    f.config.tables.ChipMineCfg = { data: [{ quality: 'PURPLE', qualityIndex: 3, name: '中等硅矿' }] };
    f.config.tables.WorldParamCfg.data.push({ paramName: '采集硅矿消耗汽油', paramValue: 100 });
    Object.assign(f.protocol, {
      ChipMineListRequest: {}, ChipMineListResponse: {}, ChipMineRewardRequest: {}, ChipMineRewardResponse: {},
      ChipMineRequest: {}, ChipMineResponse: {}, ChipMineRetreatRequest: {}, ChipMineSendFleetRequest: {},
      BlackListRequest: {}, BlackListResponse: {}, Color: { BLUE: 2, PURPLE: 3, ORANGE: 4 },
    });
    let mineOccupied = true;
    const rewardInfo = { myRewardTimes: 1, maxRewardTimes: 10, rewardResetTime: nowSec + 86400 };
    const baseReq = f.client.request;
    f.client.request = async (name, body, ...rest) => {
      if (name === 'ChipMineListRequest') return { chipMines: [{ gridId: 700, color: 3 }] };
      if (name === 'ChipMineRewardRequest') return { rewardInfo };
      if (name === 'ChipMineRequest') return {
        positionNum: 2, occupiedNum: mineOccupied ? 1 : 0, fightTimes: 0, maxFightTimes: 10, rewardInfo,
        occupiedPositions: mineOccupied ? [{ index: 0, player: { nickname: '我方', guildIdx: 7, power: 500000, rewardTimes: 1, fleetId: two } }] : [],
      };
      if (name === 'BlackListRequest') return { list: [] };
      return baseReq(name, body, ...rest);
    };
    const retreatWrites = [];
    f.client.sendWatch = async (name, body) => {
      retreatWrites.push({ name, body });
      if (name === 'ChipMineRetreatRequest') {
        mineOccupied = false;
        Object.assign(f.state.fleets[1], { state: 1, curGridIdx: 0, chipWar: { rewardTs: 0 } });
      }
    };
    await runSiliconMining(f.client, f.protocol, f.config, f.player, {
      getSettings: () => s, ledger: siliconLedger, retreatOnly: true, enabled: () => true,
    });
    assert.deepEqual(retreatWrites, [{ name: 'ChipMineRetreatRequest', body: { fleetId: two } }]);

    // 端到端 runLoop：城战时段独占开关生效，跳过巨轮/硅矿新派，撤回采矿船，空闲船就地等宣战
    const loopLedger = usage();
    s.silicon.enabled = true; s.silicon.fleets[0].enabled = true;
    s.treasure.enabled = true; s.treasure.autoJoin = true; s.treasure.fleetIds = [one, two];
    s.fleetStation.enabled = false;
    f.state.war.declarations = []; // 即使暂时没有宣战目标也必须独占不放行巨轮/硅矿
    mineOccupied = true;
    Object.assign(f.state.fleets[0], { state: 1, cityId: 1, curGridIdx: 0, targetCityId: 0, targetGridIdx: 0, autoFight: { isOn: false, todayTimes: 0 } });
    Object.assign(f.state.fleets[1], { state: 5, cityId: 1, curGridIdx: 700, targetCityId: 0, targetGridIdx: 0, chipWar: { rewardTs: nowSec + 600 }, autoFight: { isOn: false, todayTimes: 0 } });
    f.state.fleets[2].state = 3;
    f.config.resources = null;
    const loopWrites = [];
    f.client.sendWatch = async (name, body) => {
      loopWrites.push({ name, body });
      if (name === 'ChipMineRetreatRequest') {
        mineOccupied = false;
        Object.assign(f.state.fleets[1], { state: 1, curGridIdx: 0, chipWar: { rewardTs: 0 } });
      } else if (name === 'MoveFleetsToCityRequest') {
        const fl = f.state.fleets.find(row => row.buildingId === body.buildingId[0]);
        if (fl) Object.assign(fl, { state: 2, targetCityId: body.cityId, targetGridIdx: 55 });
      }
    };
    await runLoop(f.client, f.protocol, {
      config: f.config, player: f.player, rounds: 1, allowMutate: true,
      getSettings: () => s, usageLedger: loopLedger, isEnabled: () => false,
    });
    assert(loopWrites.some(w => w.name === 'ChipMineRetreatRequest' && w.body.fleetId === two), '城战独占期间应自动撤回采矿船');
    assert(!loopWrites.some(w => ['TreasureLootSendFleetsRequest', 'ChipMineSendFleetRequest','MoveFleetsToCityRequest'].includes(w.name)), '城战独占期间不得派遣巨轮或硅矿');
    assert(!f.calls.some(c => c.name === 'TreasureLootListRequest'), '城战独占期间不应再触发巨轮查询');
  });
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
