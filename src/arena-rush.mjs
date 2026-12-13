import { arenaEligible, arenaRoster, arenaTickets } from './arena.mjs';
import { uidText } from './hero-equipment.mjs';
import { toNumber } from './client.mjs';

const DAY = 86_400_000;
const BEIJING_OFFSET = 28_800_000;
const START = (23 * 60 + 40) * 60_000;
const SWEEP = (23 * 60 + 55) * 60_000;
const STOP = (23 * 60 + 58) * 60_000;
const LOCK = (23 * 60 + 59) * 60_000;
const PREFIX = 'arenaRush:';
const FINAL_PREFIX = 'arenaRushFinal:';
const MAX_LOSSES = 3;
const REFILL_INTERVAL = 2 * 60 * 60_000;
const REFILL_LEAD = 2 * 60_000;
const changedTargets = new WeakMap();

export function arenaRushWindow(serverNow) {
  const day = Math.floor((serverNow + BEIJING_OFFSET) / DAY) * DAY - BEIJING_OFFSET;
  return { day, start: day + START, sweep: day + SWEEP, stop: day + STOP, lock: day + LOCK };
}

const arenaGatesOpen = settings => !settings || settings.loop.dailies && settings.dailies.enabled;
export const arenaRushEnabled = settings => settings?.arena?.rush === true && arenaGatesOpen(settings);

export function arenaStrategy(settings, serverNow, daily = settings?.schedule?.arena) {
  const { start, stop, lock } = arenaRushWindow(serverNow);
  if (arenaRushEnabled(settings)) {
    if (serverNow < start) return daily ? 'overflow' : 'reserve';
    return serverNow < stop ? 'rush' : 'closed';
  }
  if (daily && arenaGatesOpen(settings)) return serverNow < lock ? 'daily' : 'closed';
  return 'off';
}

const strategyOf = row => row.details.strategy ?? 'rush'; // 旧账本只包含晚间冲榜。
const rushRecords = records => records.filter(([, row]) => strategyOf(row) === 'rush');

const request = (client, name, timeout) => client.request(name + 'Request', {}, name + 'Response', timeout);

async function readArena(client, timeout, recoveryProtocol) {
  const info = await request(client, 'ArenaInfo', timeout);
  // 与游戏的恢复倒计时使用同一份余额、发券时刻快照。
  if (recoveryProtocol?.ResourceRefreshTimeRequest && recoveryProtocol.ResourceRefreshTimeResponse) {
    const reply = await client.request('ResourceRefreshTimeRequest', { res: 5 }, 'ResourceRefreshTimeResponse', timeout);
    if (reply && Object.hasOwn(reply, 'resAmount') && Number.isSafeInteger(reply.resAmount) && reply.resAmount >= 0) {
      return { info, tickets: reply.resAmount, nextPointTime: Object.hasOwn(reply, 'nextPointTime') ? reply.nextPointTime : info?.nextPointTime };
    }
  }
  const tickets = arenaTickets(await request(client, 'AllResource', timeout), info);
  return { info, tickets, nextPointTime: info?.nextPointTime };
}

function todayRecords(ledger, day) {
  const prefix = PREFIX + day + ':';
  return Object.entries(ledger?.keyRecords() ?? {})
    .filter(([key]) => key.startsWith(prefix))
    .sort(([, a], [, b]) => a.details.beforeTimes - b.details.beforeTimes);
}

function targetKey(info, target) {
  return JSON.stringify([info.myself.rankNo, info.dailyChallengeTimes, target.rankNo, uidText(target.id)]);
}

function planArena(data, { serverNow, strategy, records, maxPowerPercent, sweepAvailable, changed, config }) {
  const { info, tickets } = data;
  const window = arenaRushWindow(serverNow);
  const roster = arenaRoster(info);
  if (strategy === 'off') return { reason: '竞技场自动操作已关闭' };
  if (strategy === 'reserve') return { reason: '正在留券，23:40 起使用已有挑战券冲榜' };
  if (strategy === 'closed') return { reason: '今日竞技场发起时段已结束' };
  if (!roster || !Number.isSafeInteger(info.dailyChallengeTimes) || info.dailyChallengeTimes < 0) {
    return { reason: '等待竞技场名次、挑战次数或对手名单' };
  }
  if (tickets === null) return { reason: '等待确认挑战券余额' };
  if (records.some(([, row]) => !row.confirmed)) return { reason: '上场结果待确认，暂停消耗挑战券' };
  if (records.some(([, row]) => row.details.beforeTimes >= info.dailyChallengeTimes)) {
    return { reason: '等待游戏刷新挑战次数' };
  }
  const nextPoint = data.nextPointTime * 1000;
  const nextGrant = Number.isSafeInteger(nextPoint) && nextPoint > serverNow ? nextPoint : null;
  if (tickets === 0) return { reason: '当前没有挑战券，等待恢复', checkAt: nextGrant };

  let refillAt;
  if (strategy === 'overflow') {
    const cap = config?.tables?.ResourceRecoverCfg?.data?.find(row => row.id === 'ARENA_POINT')?.recoverMax ?? 10;
    if (!Number.isSafeInteger(cap) || cap < 1) return { reason: '等待确认挑战券恢复上限' };
    if (tickets < cap) return { reason: '正在为 23:40 冲榜攒券', checkAt: nextGrant };
    // 满券时游戏可能不显示倒计时。此时只在还能恢复一整张的情况下腾位。
    refillAt = nextGrant ?? serverNow + REFILL_INTERVAL;
    if (refillAt >= window.start) return { reason: '保留满券至 23:40 冲榜', checkAt: window.start };
    if (nextGrant && serverNow < nextGrant - REFILL_LEAD) {
      return { reason: '挑战券已满，发券前打一场腾位', checkAt: nextGrant - REFILL_LEAD };
    }
    const previous = records.findLast(([, row]) => strategyOf(row) === 'overflow');
    if (previous && previous[1].details.refillAt > serverNow) {
      return { reason: '已为本次发券打过一场', checkAt: previous[1].details.refillAt };
    }
  }

  const losses = new Map();
  let retryId = null;
  for (const [, row] of records) {
    if (strategyOf(row) !== strategy) continue;
    const { details } = row;
    if (details.result === 'loss') {
      losses.set(details.targetId, (losses.get(details.targetId) ?? 0) + 1);
      retryId = details.targetId;
    } else {
      if (details.result === 'win') losses.delete(details.targetId);
      retryId = null;
    }
  }
  const candidates = arenaEligible(roster, maxPowerPercent).filter(row =>
    (losses.get(uidText(row.id)) ?? 0) < MAX_LOSSES && !changed?.has(targetKey(info, row)));
  const target = candidates.find(row => uidText(row.id) === retryId) ?? candidates[0];
  if (target) return { target, losses: losses.get(uidText(target.id)) ?? 0, refillAt };
  if ((strategy !== 'rush' || serverNow >= window.sweep) && sweepAvailable && roster.sweepTarget) {
    return { target: roster.sweepTarget, sweep: true, refillAt };
  }
  return { reason: roster.self.rankNo === 1 ? '已达第 1 名，等待后续名次变化' : '等待符合战力上限且未三败的更高名次对手' };
}

export async function readArenaRushView(client, protocol, settings, ledger, { timeout = 5000, config } = {}) {
  const data = await readArena(client, timeout, settings.arena.rush && settings.schedule?.arena ? protocol : null);
  const serverNow = Date.now() + (client.serverClockOffsetMs || 0);
  const { day } = arenaRushWindow(serverNow);
  const records = todayRecords(ledger, day);
  const strategy = arenaStrategy(settings, serverNow);
  const plan = planArena(data, { serverNow, strategy, records, config, maxPowerPercent: settings.arena.maxPowerPercent,
    sweepAvailable: Boolean(protocol.ArenaSweepRequest), changed: changedTargets.get(client)?.day === day ? changedTargets.get(client).keys : null });
  const rank = data.info?.myself?.rankNo;
  const latestFinal = Object.entries(ledger.keyRecords()).filter(([key, row]) => key.startsWith(FINAL_PREFIX) && row.confirmed)
    .map(([, row]) => row.details).sort((a, b) => b.day - a.day)[0];
  const ranked = rushRecords(records);
  const action = plan.sweep ? '扫荡一场' : plan.target ? '挑战第 ' + plan.target.rankNo + ' 名' : null;
  return {
    rank: Number.isSafeInteger(rank) && rank > 0 ? rank : null,
    tickets: data.tickets,
    beforeRank: ranked[0]?.[1].details.beforeRank ?? null,
    spent: ranked.reduce((sum, [, row]) => sum + (row.confirmed ? row.details.spent : 0), 0),
    latestFinal,
    reason: action ? (strategy === 'overflow' ? '满券腾位 · ' : '') + action
      + (plan.sweep ? '' : '（已确认战败 ' + plan.losses + '/3）') : plan.reason,
  };
}

export async function closeArenaRush(client, protocol, { ledger, day, timeout = 5000,
  now = () => Date.now() + (client.serverClockOffsetMs || 0) }) {
  const key = FINAL_PREFIX + day;
  const saved = ledger.keyRecords()[key];
  if (saved) {
    if (!saved.confirmed) ledger.resolveKey(key, true);
    return null;
  }
  const records = rushRecords(todayRecords(ledger, day));
  if (!records.length) return null;
  const data = await readArena(client, timeout);
  const serverNow = now();
  const window = arenaRushWindow(serverNow);
  if (window.day !== day || serverNow < window.lock) return null;
  const rank = data.info?.myself?.rankNo;
  if (!Number.isSafeInteger(rank) || rank < 1) throw new Error('尚未取得竞技场锁榜名次');
  await recoverPending(client, protocol, ledger, records, data, timeout, serverNow);
  const settled = rushRecords(todayRecords(ledger, day));
  const spent = settled.reduce((sum, [, row]) => sum + (row.confirmed ? row.details.spent : 0), 0);
  const pending = settled.some(([, row]) => !row.confirmed);
  const final = { day, rank, beforeRank: records[0][1].details.beforeRank, spent, pending };
  const snapshot = ledger.reserve({}, {}, {}, { uniqueKey: key, details: final });
  ledger.confirm(snapshot);
  for (const [oldKey, record] of Object.entries(ledger.keyRecords())) {
    if (oldKey.startsWith(FINAL_PREFIX) && record.confirmed && record.details.day < day) ledger.releaseCompletedKey(oldKey);
  }
  return final;
}

function settleSweep(ledger, key, details, data, now) {
  const spent = data.info?.dailyChallengeTimes - details.beforeTimes;
  const debited = details.beforeTickets - data.tickets;
  // 单场扫荡与发券同时结算时，次数加一，券余额可能持平。
  const refilled = spent === 1 && debited === 0 && details.nextGrant > 0 && now >= details.nextGrant;
  if (data.tickets === null || !(spent > 0) || !(spent === debited || refilled)) return false;
  ledger.resolveKey(key, true, { ...details, result: 'sweep', spent });
  return true;
}

async function recoverPending(client, protocol, ledger, records, data, timeout, serverNow) {
  for (const [key, record] of records) {
    if (record.confirmed) continue;
    const details = record.details;
    if (details.mode === 'sweep') {
      settleSweep(ledger, key, details, data, serverNow);
    } else if (details.reportId && protocol.ArenaReportResponse) {
      const reply = await request(client, 'ArenaReport', timeout).catch(() => null);
      const report = reply?.reports?.find(row => uidText(row.reportId) === details.reportId);
      if (report && Object.hasOwn(report, 'isWin') && typeof report.isWin === 'boolean') {
        ledger.resolveKey(key, true, { ...details, result: report.isWin ? 'win' : 'loss', spent: 1 });
      }
    }
  }
}

export async function runArenaRush(client, protocol, { ledger, getSettings, enabled, dailyEnabled, config, timeout = 5000,
  now = () => Date.now() + (client.serverClockOffsetMs || 0) } = {}) {
  const before = now();
  const window = arenaRushWindow(before);
  const modeAt = time => arenaStrategy(getSettings(), time, dailyEnabled?.());
  const strategy = modeAt(before);
  const skip = (reason, checkAt) => ({ skipped: true, reason, checkAt });
  const stillActive = () => {
    const time = now();
    return enabled() && arenaRushWindow(time).day === window.day && modeAt(time) === strategy;
  };
  if (!enabled() || !['daily', 'overflow', 'rush'].includes(strategy)) return skip('当前策略不在挑战时段');
  if (!ledger || !protocol.ArenaChallengeResponse) return skip('竞技场协议或消费账本暂不可用');

  const data = await readArena(client, timeout, strategy === 'overflow' ? protocol : null);
  let records = todayRecords(ledger, window.day);
  if (records.some(([, row]) => !row.confirmed)) {
    await recoverPending(client, protocol, ledger, records, data, timeout, now());
    records = todayRecords(ledger, window.day);
  }
  // A read inserted by the UI can defer the next socket send. Check the
  // settings and cutoff once that read is out of the way.
  while (client.heldByRead?.()) await client.readGate;
  if (!stillActive()) return skip('设置或竞技场时段已变化');
  const advertisedGrant = data.nextPointTime * 1000;
  if (strategy === 'overflow' && advertisedGrant > before && advertisedGrant <= now()) {
    return skip('发券时间已到，重新核对余额');
  }
  let changed = changedTargets.get(client);
  if (changed?.day !== window.day) {
    changed = { day: window.day, keys: new Set() };
    changedTargets.set(client, changed);
  }
  const plan = planArena(data, { serverNow: now(), strategy, records, config, maxPowerPercent: getSettings()?.arena?.maxPowerPercent ?? 100,
    sweepAvailable: Boolean(protocol.ArenaSweepRequest && client.sendWatch), changed: changed.keys });
  if (plan.reason) return skip(plan.reason, plan.checkAt);

  for (const [key, record] of Object.entries(ledger.keyRecords())) {
    if (key.startsWith(PREFIX) && record.confirmed && record.details.day < window.day) ledger.releaseCompletedKey(key);
  }
  const { info, tickets } = data;
  const targetId = uidText(plan.target?.id);
  const details = { day: window.day, strategy, mode: plan.sweep ? 'sweep' : 'challenge', targetId,
    refillAt: plan.refillAt, nextGrant: advertisedGrant > before ? advertisedGrant : undefined,
    beforeTimes: info.dailyChallengeTimes, beforeRank: info.myself.rankNo, beforeTickets: tickets };
  const key = PREFIX + window.day + ':' + details.beforeTimes;
  const ticket = ledger.reserve({}, {}, {}, { uniqueKey: key, details });
  const name = plan.sweep ? 'ArenaSweepRequest' : 'ArenaChallengeRequest';
  const beforeSend = () => stillActive() && (strategy !== 'overflow'
    || (advertisedGrant > before ? now() < advertisedGrant : now() + REFILL_INTERVAL < window.start));
  let sent = false;
  try {
    if (!beforeSend()) {
      ledger.cancel(ticket);
      return skip('发起前设置或冲榜时段已变化');
    }
    const id = BigInt(targetId);
    const challengeId = { low: Number(BigInt.asIntN(32, id)), high: Number(id >> 32n), unsigned: false };
    const payload = { rank: plan.target.rankNo, challengeId };
    if (plan.sweep) {
      await client.sendWatch(name, payload, { beforeSend });
      sent = true;
      if (!settleSweep(ledger, key, details, await readArena(client, timeout), now())) return skip('扫荡已发送，等待确认券余额和场次');
      return { ok: true, note: '已扫荡竞技场一场' };
    }
    const body = await client.request(name, payload, 'ArenaChallengeResponse', timeout, { beforeSend });
    sent = true;
    if (body?.isChange) {
      ledger.cancel(ticket);
      changed.keys.add(targetKey(info, plan.target));
      return skip('对手名次已变更，刷新后重选');
    }
    const reportId = uidText(body?.reportId);
    let win = reportId && Object.hasOwn(body, 'isWin') && typeof body.isWin === 'boolean' ? body.isWin : null;
    if (win === null && reportId && body.oldRankNo === details.beforeRank) {
      if (body.rankNo === plan.target.rankNo) win = true;
      else if (body.rankNo === details.beforeRank) win = false;
    }
    if (win === null) {
      if (reportId) ledger.updateKeyDetails(key, { ...details, reportId });
      return skip('挑战已发送，等待确认战报');
    }
    ledger.resolveKey(key, true, { ...details, reportId, result: win ? 'win' : 'loss', spent: 1 });
    return { ok: true, note: win ? '战胜第 ' + plan.target.rankNo + ' 名（战力 ' + toNumber(plan.target.power) + '）'
      : '挑战第 ' + plan.target.rankNo + ' 名战败（' + (plan.losses + 1) + '/3）' };
  } catch (error) {
    if (!sent && (error.notSent || (error.prompt && error.request === name))) ledger.cancel(ticket);
    throw error;
  }
}
