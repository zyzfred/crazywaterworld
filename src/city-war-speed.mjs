import { militaryHold } from './military-reservations.mjs';
import { exactAutomationId } from './automation-policy.mjs';
import { cityWarFleetPreference } from './city-war-policy.mjs';
import { toNumber } from './client.mjs';
import { settleFleetSnapshot } from './fleet-settlement.mjs';
import { siliconRepairDiamondCost, watchSiliconMining } from './silicon-mining.mjs';

const rejected = new WeakMap();
const nowOf = client => Math.floor((Date.now() + (client.serverClockOffsetMs || 0)) / 1000);

export async function speedUpCityWarFleet(client, protocol, config, player, snapshot, { getSettings, ledger, enabled, buildingId }) {
  const settings = getSettings(), preferences = settings?.cityWar, resources = settings?.resources;
  if (snapshot.reason || !snapshot.inWindow || !enabled() || !preferences?.enabled || !resources?.allowDiamonds ||
    !(preferences.dailyDiamondLimit > 0) || !(resources.diamondDailyLimit > 0)) return null;
  const valid = () => {
    const time = nowOf(client);
    return enabled() && client.connected && getSettings() === settings && snapshot.startTime <= time && time < snapshot.endTime &&
      exactAutomationId(player.worldId) === snapshot.worldId && exactAutomationId(player.playerId) === snapshot.playerId &&
      exactAutomationId(player.guildId) === snapshot.guildId;
  };
  const records = ledger.keyRecords();
  const failures = rejected.get(client) ?? new Map();
  rejected.set(client, failures);
  for (const id of preferences.fleetIds) {
    if (buildingId && id !== buildingId) continue;
    const policy = cityWarFleetPreference(preferences, id), number = /^([1-9]\d*)远征船$/.exec(id)?.[1];
    if (!number || (!policy.repairSpeedUp && !policy.marchSpeedUp)) continue;
    const parentKey = `cityWar:${snapshot.worldId}:${number}`, record = records[parentKey];
    if (!record?.confirmed || record.expired) continue;
    const fleet = snapshot.fleets.find(row => row.buildingId === id);
    const repair = policy.repairSpeedUp && record.details.kind === 'cityRepair' && fleet?.state === 4;
    const march = policy.marchSpeedUp && record.details.kind === 'cityDispatch' && fleet?.state === 2 && fleet.targetCityId === record.details.cityId;
    if (!repair && !march) continue;
    if (militaryHold(client, repair ? 'SpeedUpRepairRequest' : 'SpeedUpFleetRequest')) continue;
    const jobStart = repair ? fleet.repairing?.startTs : fleet.moveStartTs;
    const beforeEnd = repair ? fleet.repairing?.endTs : fleet.moveEndTs;
    const target = march ? policy.marchTargetSeconds ?? 0 : 0;
    const left = beforeEnd - nowOf(client);
    if (!Number.isSafeInteger(jobStart) || jobStart <= 0 || !Number.isSafeInteger(beforeEnd) || !(left > target)) continue;
    const jobKey = `cityWarSpeed:${snapshot.worldId}:${number}:${record.id}`;
    // 同一行军只有上一笔已确认且结束时间已缩短，才可以继续按目标档位加速。
    if (Object.entries(records).some(([key, prior]) => (key === jobKey || key.startsWith(jobKey + ':')) &&
      (!target || !prior.confirmed || !(beforeEnd < prior.details?.beforeEnd)))) continue;
    const uniqueKey = target ? jobKey + ':' + beforeEnd : jobKey;
    if ((failures.get(uniqueKey) ?? 0) > Date.now()) continue;
    const request = repair ? 'SpeedUpRepairRequest' : 'SpeedUpFleetRequest';
    if (!protocol?.[request] || (repair && !Number.isInteger(protocol.SpeedUpCost?.SPEED_UP_RUBY))) continue;
    const cost = repair ? siliconRepairDiamondCost(config, Math.ceil(left / 60), watchSiliconMining(client).repairMinutes())
      : config?.tables?.WorldParamCfg?.data?.find(row => row.paramName === '行军加速消耗')?.paramValue;
    if (!Number.isSafeInteger(cost) || cost <= 0) continue;
    const spent = ledger.snapshot().counters;
    if ((spent.diamonds ?? 0) + cost > resources.diamondDailyLimit || (spent.cityWarDiamonds ?? 0) + cost > preferences.dailyDiamondLimit) continue;
    const step = { kind: 'cityWarSpeed', buildingId: id, request, uniqueKey, role: record.details.role,
      cost, costs: [{ id: 'RUBY', num: cost }], label: `${id}城战${repair ? '维修' : '行军'}加速${target ? '（目标 ' + target + ' 秒以内）' : ''}` };
    let ticket;
    try {
      const balance = await client.request('AllResourceRequest', {}, 'AllResourceResponse', 8000);
      const ruby = balance?.list?.filter(row => row.res === 4), diamonds = ruby?.length === 1 ? toNumber(ruby[0].amount) : null;
      if (!Number.isSafeInteger(diamonds) || diamonds - cost - (ledger.pendingCounters().diamonds ?? 0) < resources.diamondThreshold) continue;
      const own = await client.request('MyFleetsRequest', {}, 'MyFleetsResponse', 8000);
      const current = own?.fleets?.find(row => row.buildingId === id);
      const unchanged = repair ? current?.state === 4 && current.repairing?.startTs === jobStart && current.repairing?.endTs === beforeEnd
        : current?.state === 2 && current.targetCityId === record.details.cityId && current.moveStartTs === jobStart && current.moveEndTs === beforeEnd;
      const ownerMatches = !current?.owner || exactAutomationId(current.owner.playerId) === snapshot.playerId;
      if (!unchanged || !ownerMatches || !valid() || beforeEnd - nowOf(client) <= target || ledger.keyRecords()[parentKey]?.id !== record.id) continue;
      ticket = ledger.reserve({ diamonds: cost, cityWarDiamonds: cost }, { diamonds: resources.diamondDailyLimit, cityWarDiamonds: preferences.dailyDiamondLimit }, {}, {
        uniqueKey, details: { kind: step.kind, buildingId: id, cityId: record.details.cityId, repair, jobStart, beforeEnd, targetSeconds: target, targetDurability: fleet.maxDura },
      });
      if (!valid() || beforeEnd - nowOf(client) <= target) { ledger.cancel(ticket); return null; }
      const body = { buildingId: id, ...(repair ? { speedUp: { type: protocol.SpeedUpCost.SPEED_UP_RUBY, useNum: 0 } } : {}) };
      await client.sendWatch(request, body, { window: 600 });
      const baseline = ledger.keyRecords(), after = await client.request('MyFleetsRequest', {}, 'MyFleetsResponse', 8000);
      if (exactAutomationId(player.worldId) === snapshot.worldId && exactAutomationId(player.playerId) === snapshot.playerId) {
        settleFleetSnapshot(ledger, { worldId: snapshot.worldId, fleets: after.fleets, now: nowOf(client), kinds: ['cityWarSpeed'], baseline });
      }
      const confirmed = ledger.keyRecords()[uniqueKey]?.confirmed !== false;
      const updated = confirmed && after.fleets?.find(row => row.buildingId === id);
      const remaining = updated?.state === 2 ? Math.max(0, updated.moveEndTs - nowOf(client)) : null;
      const note = confirmed ? '服务器已确认加速' + (march && Number.isSafeInteger(remaining) ? '，行军还剩 ' + remaining + ' 秒' : '')
        : '加速结果待确认，保留钻石预算';
      return { entry: { step, ok: confirmed, status: confirmed ? 'confirmed' : 'unknown', note }, fleets: after.fleets };
    } catch (error) {
      const rejected = ticket && error.request === request && (error.prompt || error.notSent);
      if (rejected) { ledger.cancel(ticket); failures.set(uniqueKey, Date.now() + 300000); }
      return { entry: { step, ok: false, status: rejected ? 'rejected' : ticket ? 'unknown' : 'skipped', skipped: !ticket,
        reason: error.message, error: error.message } };
    }
  }
  return null;
}
