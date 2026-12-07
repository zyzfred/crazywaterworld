import { exactAutomationId } from './automation-policy.mjs';
import { toNumber } from './client.mjs';

const recent = new WeakMap();
const meritKey = (buildingId, role, cityId) => `${buildingId}:${role}:${cityId}`;

export async function readCityWarMerits(client, protocol, snapshot) {
  if (!protocol?.CampaignReportsRequest || !protocol?.CampaignReportsResponse || !Number.isInteger(protocol.CampaignType?.CITY_WAR)) return {};
  const identity = `${snapshot.worldId}:${snapshot.playerId}:${snapshot.scenarioId}`;
  const previous = recent.get(client);
  if (previous?.identity === identity && Date.now() < previous.until) return previous.merits;
  const seen = new Set(), totals = new Map();
  try {
    for (let pageNo = 0; pageNo < 2; pageNo++) {
      const response = await client.request('CampaignReportsRequest', { pageNo }, 'CampaignReportsResponse', 8000);
      if (!Array.isArray(response?.reports)) break;
      for (const report of response.reports) {
        const { cityWar: record } = report, uid = exactAutomationId(report.uid), at = toNumber(report.createTime);
        if (!uid || seen.has(uid) || report.type !== protocol.CampaignType.CITY_WAR || report.scenarioId !== snapshot.scenarioId ||
          !Number.isFinite(at) || at < snapshot.now - 7 * 86400 || at > snapshot.now ||
          !record || !Object.hasOwn(record, 'feats') || !Object.hasOwn(record, 'isAttack') || !Number.isSafeInteger(record.feats) || record.feats < 0 ||
          !/^[1-9]\d*远征船$/.test(record.buildingId) || !(record.cityId > 0)) continue;
        seen.add(uid);
        const role = record.isAttack ? 'attack' : 'defence';
        for (const key of [meritKey(record.buildingId, role, record.cityId), meritKey(record.buildingId, role, 0), meritKey(record.buildingId, 'both', 0)]) {
          const value = totals.get(key) ?? { sum: 0, count: 0 };
          totals.set(key, { sum: value.sum + record.feats, count: value.count + 1 });
        }
      }
      if (!response.reports.length || (pageNo === 0 && response.total <= response.reports.length)) break;
    }
  } catch { /* 战报未同步时继续按可观察的队列和对手选城。 */ }
  const merits = Object.fromEntries([...totals].map(([key, { sum, count }]) => [key, sum / count]));
  recent.set(client, { identity, until: Date.now() + 60_000, merits });
  return merits;
}

export function chooseCityWarTarget(choices, fleet, snapshot, assigned, queueLimit) {
  const remaining = snapshot.endTime - snapshot.now;
  const available = choices.filter(target => target.id !== fleet.cityId && Number.isSafeInteger(target.queue) && Number.isSafeInteger(target.transitCount))
    .map(target => {
      const queueAhead = target.queue + target.transitCount + (assigned.get(target.id) ?? 0);
      const reportMerit = snapshot.merits?.[meritKey(fleet.buildingId, target.role, target.id)] ??
        snapshot.merits?.[meritKey(fleet.buildingId, target.role, 0)] ?? snapshot.merits?.[meritKey(fleet.buildingId, 'both', 0)];
      const distance = snapshot.distances?.[fleet.cityId]?.[target.id] ?? target.distance;
      const travel = snapshot.marchSpeed > 0 ? distance / snapshot.marchSpeed : 0;
      const score = reportMerit == null ? null : reportMerit * Math.max(0, 1 - travel / remaining) / (1 + queueAhead);
      return { target, queueAhead, reportMerit, distance, travel, score };
    }).filter(row => row.travel < remaining);
  const hasHistory = available.every(row => row.score !== null);
  available.sort((a, b) => (hasHistory ? b.score - a.score : 0) || a.queueAhead - b.queueAhead ||
    (b.target.enemyFleets ?? 0) - (a.target.enemyFleets ?? 0) || a.distance - b.distance || a.target.id - b.target.id);
  const best = available[0];
  if (!best) return null;
  if (best.queueAhead <= queueLimit) return { ...best, reason: best.score == null ? '短队列及可见敌舰' : '历史功勋及预计等待' };
  const zero = available.find(row => row.queueAhead === 0 && row.target.fighting);
  if (zero) return { ...zero, reason: '首选超限，转向零队列交战城' };
  const next = available.find(row => row.queueAhead <= queueLimit);
  return next ? { ...next, reason: '首选超限，选择另一座限内城市' } : null;
}
