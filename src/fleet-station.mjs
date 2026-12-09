import { exactAutomationId } from './automation-policy.mjs';
import { cityDistance } from './city-war.mjs';
import { dispatchReservationReason, fleetRecordReason } from './fleet-availability.mjs';
import { fleetAtHome, settleFleetSnapshot } from './fleet-settlement.mjs';
import { loadMapAsset } from './world.mjs';

const rejected = new WeakMap();
export const fleetStationEnabled = settings => settings?.fleetStation?.enabled === true;

export async function readFleetStations(client, protocol, config, player, { mapLoader = loadMapAsset } = {}) {
  const worldId = exactAutomationId(player?.worldId), playerId = exactAutomationId(player?.playerId), guildId = exactAutomationId(player?.guildId);
  const guildIdx = guildId ? Number(BigInt(guildId) % 1000n) : 0;
  const scenarioId = player?.scenarioId || 1;
  const snapshot = { worldId, playerId, guildId, scenarioId, fleets: [], buildings: [], ownedGrids: {}, stations: [], inWar: false, reason: '' };
  const cities = config?.tables?.[scenarioId + '_CityCfg']?.data ?? [];
  const anchor = cities.find(city => city.name === '山景城');
  const level = config?.tables?.ModuleOpenCfg?.data?.find(row => row.moduleId === '世界')?.playerLevel;
  if (!level || !(player?.level >= level) || !worldId || !playerId || !guildIdx) return { ...snapshot, reason: '等待确认世界开放与角色联盟' };
  if (!anchor) return { ...snapshot, reason: '当前场景缺少山景城' };
  const get = name => {
    if (!protocol?.[name + 'Request'] || !protocol?.[name + 'Response']) throw Error('当前协议缺少 ' + name);
    return client.request(name + 'Request', name === 'WorldInfo' ? { screenCenter: { x: 0, y: 0 } } : {}, name + 'Response', 8000);
  };
  try {
    const [map, world, own, water, war] = await Promise.all([
      mapLoader(scenarioId, config.resources ?? null), get('WorldInfo'), get('MyFleets'), get('OnWater'), get('WarDeclaration'),
    ]);
    if (![world?.cities, own?.fleets, water?.building, war?.declarations].every(Array.isArray) ||
      (war.declarations.length > 0 && (!Number.isSafeInteger(war.startTime) || !Number.isSafeInteger(war.endTime) || war.endTime <= war.startTime))) {
      throw Error('城市归属、城战或舰队状态未确认');
    }
    const now = (Date.now() + (client.serverClockOffsetMs || 0)) / 1000;
    snapshot.inWar = war.startTime <= now && now < war.endTime;
    const citiesById = new Map(world.cities.map(city => [city.id, city]));
    const positions = cities.flatMap(city => {
      const distance = cityDistance(map, anchor.id, city.id), gridIdx = map?.cityInfo?.[city.id]?.gridIdx;
      return distance != null && Number.isSafeInteger(gridIdx) && gridIdx >= 0 ? [{ city, distance, gridIdx }] : [];
    });
    const radius = Math.min(...positions.filter(row => row.distance > 0).map(row => row.distance));
    const openSieges = new Set(snapshot.inWar ? war.declarations.map(row => row.cityId) : []);
    const owned = positions.filter(({ city }) => citiesById.get(city.id)?.guildIdx === guildIdx);
    snapshot.ownedGrids = Object.fromEntries(owned.map(({ city, gridIdx }) => [city.id, gridIdx]));
    snapshot.stations = owned.filter(({ city, distance }) => Number.isSafeInteger(city.level) && city.level > 0 &&
      distance <= radius + 0.001 && !openSieges.has(city.id) && !citiesById.get(city.id).battlePoints?.some(point => point.leftFighter && point.rightFighter))
      .sort((a, b) => b.city.level - a.city.level || a.distance - b.distance || a.city.id - b.city.id).slice(0, 3)
      .map(({ city, gridIdx, distance }) => ({ id: city.id, name: city.name, level: city.level, gridIdx, distance }));
    snapshot.fleets = own.fleets;
    snapshot.buildings = water.building;
  } catch (error) { snapshot.reason = '驻扎状态未确认：' + error.message; }
  return snapshot;
}

export function planFleetStations(snapshot, settings, ledger, client) {
  const notes = [], actions = [];
  if (snapshot.reason) notes.push(snapshot.reason);
  if (!fleetStationEnabled(settings)) notes.push('舰队中心驻扎已关闭');
  if (snapshot.inWar) notes.push('城战期间由系统就近返城，暂停中心驻扎');
  if (notes.length) return { actions, notes };
  if (!snapshot.stations.length) return { actions, notes: ['山景城附近等待可驻扎的本盟城市'] };
  const counts = new Map(snapshot.stations.map(station => [station.id, snapshot.fleets.filter(fleet =>
    fleet.state === 2 ? fleet.targetCityId === station.id : fleetAtHome(fleet) && fleet.cityId === station.id).length]));
  const records = ledger.keyRecords();
  for (const fleet of snapshot.fleets) {
    const id = fleet.buildingId, number = /^([1-9]\d*)远征船$/.exec(id)?.[1];
    const building = snapshot.buildings.find(row => row.buildingId === id);
    if (!number || !(building?.level > 0) || !building.fleet?.formation?.heroPositions?.some(row => row.heroId) ||
      !fleetAtHome(fleet) || (fleet.owner && exactAutomationId(fleet.owner.playerId) !== snapshot.playerId) ||
      (fleet.cityId > 0 && !Object.hasOwn(snapshot.ownedGrids, fleet.cityId)) ||
      fleetRecordReason(records, id, snapshot.worldId) || dispatchReservationReason(client, settings, 'fleetStation', id)) continue;
    const station = [...snapshot.stations].sort((a, b) => b.level - a.level || counts.get(a.id) - counts.get(b.id) || a.distance - b.distance || a.id - b.id)[0];
    if (snapshot.stations.some(row => row.id === fleet.cityId && row.level === station.level)) continue;
    const uniqueKey = `fleetStation:${snapshot.worldId}:${number}`;
    actions.push({ kind: 'fleetStation', buildingId: id, cityId: station.id, gridIdx: station.gridIdx, uniqueKey,
      origin: fleet.cityId, originGrid: fleet.curGridIdx, label: `${id}驻扎 ${station.name}（${station.level} 级）`, costs: [] });
    counts.set(station.id, counts.get(station.id) + 1);
  }
  return { actions, notes };
}

export async function runFleetStations(client, protocol, config, player, { getSettings, ledger, enabled, onStep, mapLoader } = {}) {
  const settings = getSettings();
  if (!enabled() || !fleetStationEnabled(settings) || !ledger || !protocol?.MoveFleetsToCityRequest) return { actions: [], notes: [] };
  const read = async () => {
    const baseline = ledger.keyRecords();
    const state = await readFleetStations(client, protocol, config, player, { mapLoader });
    if (!state.reason) settleFleetSnapshot(ledger, { ...state, baseline, kinds: ['fleetStation'] });
    return state;
  };
  const state = await read(), plan = planFleetStations(state, settings, ledger, client);
  const sameSession = () => enabled() && settings === getSettings() && client.connected &&
    state.worldId === exactAutomationId(player.worldId) && state.playerId === exactAutomationId(player.playerId) &&
    state.guildId === exactAutomationId(player.guildId) && state.scenarioId === (player.scenarioId || 1);
  const failures = rejected.get(client) ?? new Map();
  rejected.set(client, failures);
  for (const proposed of plan.actions) {
    if (!sameSession()) break;
    const fresh = await read();
    const step = planFleetStations(fresh, settings, ledger, client).actions.find(row => row.buildingId === proposed.buildingId);
    if (!step || !sameSession() || (failures.get(step.uniqueKey) ?? 0) > Date.now()) continue;
    const ticket = ledger.reserve({}, {}, {}, { uniqueKey: step.uniqueKey,
      details: { kind: step.kind, buildingId: step.buildingId, cityId: step.cityId, gridIdx: step.gridIdx } });
    if (!sameSession()) { ledger.cancel(ticket); break; }
    try {
      await client.sendWatch('MoveFleetsToCityRequest', { buildingId: [step.buildingId], cityId: step.cityId }, { window: 600 });
      const baseline = ledger.keyRecords();
      const after = await client.request('MyFleetsRequest', {}, 'MyFleetsResponse', 8000);
      if (sameSession()) settleFleetSnapshot(ledger, { worldId: state.worldId, fleets: after.fleets, baseline, kinds: ['fleetStation'] });
      const confirmed = ledger.keyRecords()[step.uniqueKey]?.confirmed !== false;
      onStep?.({ step, label: step.label, ok: confirmed, status: confirmed ? 'confirmed' : 'unknown' });
      if (!confirmed) break;
    } catch (error) {
      const rejected = error.request === 'MoveFleetsToCityRequest' && (error.prompt || error.notSent);
      if (rejected) { ledger.cancel(ticket); failures.set(step.uniqueKey, Date.now() + 300000); }
      onStep?.({ step, label: step.label, ok: false, status: rejected ? 'rejected' : 'unknown', error: error.message });
      if (!rejected) break;
    }
  }
  return plan;
}
