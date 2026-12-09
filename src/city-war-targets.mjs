// 队列只用于比较。唯一可达目标和人数未知的目标都可以出征。
export function chooseCityWarTarget(choices, fleet, snapshot, assigned) {
  const remaining = snapshot.endTime - snapshot.now;
  const candidates = [];
  for (const target of choices) {
    if (target.id === fleet.cityId) continue;
    const distance = snapshot.distances?.[fleet.cityId]?.[target.id] ?? target.distance;
    if (!Number.isFinite(distance) || (snapshot.marchSpeed > 0 && distance / snapshot.marchSpeed >= remaining)) continue;
    const added = assigned.get(target.id) ?? 0;
    const queueAhead = target.queue == null ? null : target.queue + (target.transitCount ?? 0) + added;
    candidates.push({ target, distance, added, queueAhead, complete: queueAhead != null && target.transitCount != null });
  }
  candidates.sort((a, b) => Number(b.complete) - Number(a.complete) || (a.queueAhead ?? Infinity) - (b.queueAhead ?? Infinity) ||
    (a.queueAhead === null && b.queueAhead === null ? a.added - b.added : 0) ||
    a.distance - b.distance || a.target.id - b.target.id);
  const best = candidates[0];
  if (!best) return null;
  const reason = candidates.length === 1 ? '唯一可达目标' : best.queueAhead === null ? '队列未同步，按本轮派遣数和距离选城' : '优先短队列，同队列就近';
  return { ...best, reason };
}
