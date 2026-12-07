import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createUsageLedger, defaultSettings, exportAutomationSettings, importAutomationSettings, validateSettings } from '../src/automation-settings.mjs';
import { exactAutomationId } from '../src/automation-policy.mjs';
import { cityDistance, readCityWar, planCityWar, runCityWar } from '../src/city-war.mjs';
import { fleetRecordReason } from '../src/fleet-availability.mjs';
import { readFleetStations, planFleetStations, runFleetStations } from '../src/fleet-station.mjs';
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

  await check('中心驻扎在城战关闭时独立执行，选山景城附近等级最高的己城，忙碌舰队等待', async () => {
    const f = centerFixture(), s = warForgeSettings(), ledger = usage();
    s.cityWar.enabled = false; s.forge.enabled = false; s.fleetStation.enabled = true;
    f.state.war.startTime -= 7200; f.state.war.endTime -= 7200;
    f.state.fleets[1].state = 3; f.state.fleets[2].state = 4;
    const state = await readFleetStations(f.client, f.protocol, f.config, f.player, { mapLoader: f.mapLoader });
    assert.deepEqual(state.stations.map(row => [row.id, row.level]), [[101, 15], [102, 10]]);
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

  await check('功勋首选超过上限时优先选零队列交战城，双职责可以选择本盟防守', async () => {
    const f = warForgeFixture(), s = warForgeSettings();
    s.cityWar.fleetIds = [one]; s.cityWar.fleetPreferences = [preference(one, { role: 'both' })];
    f.state.cities[1].attackFleetNum = 12;
    f.state.cities.push({ id: 4, guildIdx: 7, defenceFleetNum: 0, priorityDefFleetNum: 0, battlePoints: fight(9, 7) });
    f.config.tables['1_CityCfg'].data.push({ id: 4, name: '守城', guildIndex: 0 });
    f.map.cityInfo[4] = { gridIdx: 600 };
    f.state.war.declarations.push({ attackGuildIdx: 9, defenceGuildIdx: 7, cityId: 4 }, { attackGuildIdx: 7, defenceGuildIdx: 8, cityId: 3 });
    const request = f.client.request;
    f.client.request = async (name, ...args) => name !== 'CampaignReportsRequest' ? request(name, ...args) : { total: 3, reports: [
      { uid: '51', type: f.protocol.CampaignType.CITY_WAR, scenarioId: 1, createTime: Math.floor(Date.now() / 1000) - 120, cityWar: { buildingId: one, isAttack: true, cityId: 2, feats: 6000 } },
      { uid: '52', type: f.protocol.CampaignType.CITY_WAR, scenarioId: 1, createTime: Math.floor(Date.now() / 1000) - 120, cityWar: { buildingId: one, isAttack: false, cityId: 4, feats: 30 } },
      { uid: '53', type: f.protocol.CampaignType.CITY_WAR, scenarioId: 1, createTime: Math.floor(Date.now() / 1000) - 120, cityWar: { buildingId: one, isAttack: true, cityId: 3, feats: 90 } },
    ] };
    const state = await read(f, s), step = planCityWar(state, s).actions[0];
    assert.deepEqual([step.cityId, step.role, step.queueAhead, step.reportMerit], [4, 'defence', 0, 30]);
    assert.match(step.selectionReason, /零队列交战城/);
    f.state.cities.find(city => city.id === 4).battlePoints = [];
    assert.equal(planCityWar(await read(f, s), s).actions[0]?.cityId, 3);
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
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
