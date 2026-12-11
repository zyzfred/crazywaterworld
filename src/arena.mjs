import { toNumber } from './client.mjs';
import { uidText } from './hero-equipment.mjs';

const busy = new WeakSet();
const attempted = new WeakMap();
const skipped = reason => ({ skipped: true, reason });

export function arenaRoster(info) {
  const self = info?.myself;
  const selfId = uidText(self?.id);
  if (!selfId || !Number.isSafeInteger(self.rankNo) || self.rankNo < 1 || !Array.isArray(info.challenges)) return null;
  const ranks = new Map();
  const contested = new Set();
  for (const row of [...(info.top3 ?? []), ...info.challenges, self]) {
    if (ranks.has(row.rankNo) && uidText(ranks.get(row.rankNo).id) !== uidText(row.id)) contested.add(row.rankNo);
    ranks.set(row.rankNo, row);
  }
  const roster = [...ranks.values()].sort((a, b) => a.rankNo - b.rankNo);
  const selectable = roster.filter((row, index) => !contested.has(row.rankNo)
    && (self.rankNo <= 10 || (index >= 3 && row.rankNo > 3 && info.challenges.includes(row)))
    && Number.isSafeInteger(row.rankNo) && row.rankNo > 0 && uidText(row.id) && uidText(row.id) !== selfId);
  const targets = selectable.filter(row => row.rankNo < self.rankNo && toNumber(row.power) > 0 && Number.isFinite(toNumber(row.power)));
  return { self, selfId, roster, targets, sweepTarget: selectable.find(row => row.rankNo > self.rankNo) };
}

export function arenaEligible(roster, percent = 100) {
  const power = toNumber(roster.self.power);
  if (!Number.isFinite(power) || power <= 0) return [];
  return roster.targets.filter(row => toNumber(row.power) <= power * percent / 100);
}

export function arenaTickets(resources, info) {
  const rows = resources?.list?.filter(row => row.res === 5);
  const value = rows?.length === 1 ? rows[0].amount
    : rows?.length === 0 && info && Object.hasOwn(info, 'arenaPoint') ? info.arenaPoint : undefined;
  const amount = value == null ? NaN : toNumber(value);
  return Number.isSafeInteger(amount) && amount >= 0 ? amount : null;
}

function evaluateArena({ task, probe, dailyResetTime, client, now, settings }) {
  if (!task || task.progress >= task.targetProgress) return { status: 'done', reason: '今日竞技场任务已完成' };
  if (settings?.arena?.rush) return { status: 'waiting', reason: '结算冲榜已接管竞技场，挑战券留给冲榜' };
  const info = probe('ArenaInfoRequest');
  const tickets = arenaTickets(probe('AllResourceRequest'), info);
  if (!tickets) {
    return { status: 'waiting', reason: '挑战券不足或未能确认余额' };
  }
  const candidates = arenaRoster(info);
  if (!candidates) return { status: 'waiting', reason: '尚未取得竞技场排名或对手名单' };
  const { self, selfId, roster } = candidates;
  const [target] = arenaEligible(candidates, settings?.arena?.maxPowerPercent);
  if (!target) return { status: 'waiting', reason: '没有符合战力上限的更高名次对手' };
  const reset = dailyResetTime || Math.floor((now + 28800) / 86400);
  const snapshot = JSON.stringify([reset, task.progress, info.dailyChallengeTimes, selfId, self.rankNo,
    roster.map(row => [row.rankNo, uidText(row.id)])]);
  const previous = client && attempted.get(client);
  if (previous?.reset === reset && previous.snapshots.has(snapshot)) {
    return { status: 'waiting', reason: '已尝试过本轮名单，等待对手名单或挑战次数更新' };
  }
  return { status: 'ready', actions: [{ request: 'ArenaChallengeRequest', response: 'ArenaChallengeResponse',
    body: { rank: target.rankNo, challengeId: uidText(target.id) }, arenaSnapshot: snapshot, arenaReset: reset,
    cost: '挑战券 ×1', note: '挑战第 ' + target.rankNo + ' 名对手（战力 ' + toNumber(target.power) + '）' }] };
}

async function runArena({ client, protocol, action, timeout, allowAction, settings, performWrite = write => write() }) {
  if (busy.has(client)) return skipped('正在核对上一场竞技场挑战');
  busy.add(client);
  try {
    const request = name => client.request(name + 'Request', {}, name + 'Response', timeout);
    const daily = await request('DailyTaskInfo');
    const task = daily.dailyTask?.find(row => row.id === 1005);
    if (!task || task.progress >= task.targetProgress) return skipped('今日无需再挑战竞技场');
    const [info, resources] = await Promise.all([request('ArenaInfo'), request('AllResource')]);
    const fresh = evaluateArena({ task, client, settings, dailyResetTime: daily.dailyResetTime,
      now: (Date.now() + (client.serverClockOffsetMs || 0)) / 1000,
      probe: name => name === 'ArenaInfoRequest' ? info : resources });
    const current = fresh.actions?.[0];
    if (!current) return skipped(fresh.reason);
    if (current.arenaSnapshot !== action.arenaSnapshot || current.body.challengeId !== action.body.challengeId
      || current.body.rank !== action.body.rank) return skipped('竞技场排名或对手名单已更新，请按最新名单再挑战');
    if (!allowAction(1005, action)) return skipped('竞技场挑战已关闭');
    if (!protocol.ArenaChallengeResponse) throw new Error('缺少竞技场挑战回包定义');
    let previous = attempted.get(client);
    if (!previous || previous.reset !== current.arenaReset) {
      previous = { reset: current.arenaReset, snapshots: new Set() };
      attempted.set(client, previous);
    }
    previous.snapshots.add(current.arenaSnapshot);
    const id = BigInt(current.body.challengeId);
    const challengeId = { low: Number(BigInt.asIntN(32, id)), high: Number(id >> 32n), unsigned: false };
    const body = await performWrite(() => client.request('ArenaChallengeRequest', { rank: current.body.rank, challengeId }, 'ArenaChallengeResponse', timeout));
    if (body?.isChange) return skipped('对手排名已变更，本轮未挑战，等待新名单');
    if (uidText(body?.reportId)) return { body };
    const after = await request('ArenaInfo');
    if (!(after.dailyChallengeTimes > info.dailyChallengeTimes)) throw new Error('未确认竞技场战报或挑战次数变化');
    return { body };
  } finally {
    busy.delete(client);
  }
}

export const arenaDailyDriver = {
  id: 1005, title: '竞技场战斗',
  probes: [['ArenaInfoRequest', {}], ['AllResourceRequest', {}]],
  evaluate: evaluateArena, run: runArena,
};
