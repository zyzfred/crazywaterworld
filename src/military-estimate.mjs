const positive = (n) => Number.isSafeInteger(n) && n > 0;

// A chain represents successive upgrades of one object. Other chains compete for the same
// balances and queue slots. Slots/time are consumed like inventory but never displayed as costs.
function estimate(chains, stock, need, paid, preferSmall, maxWrites) {
  const balances = new Map(stock),
    spent = {},
    actions = [],
    pos = chains.map(() => 0);
  let gain = 0,
    writesLeft = maxWrites;
  while (gain < need && writesLeft > 0) {
    let best;
    for (const [i, chain] of chains.entries()) {
      const item = chain[pos[i]];
      if (!item || (!paid && item.priority > 0)) continue;
      let units = item.remainder ? balances.get(item.slot) : 1;
      if (!positive(units)) continue;
      let count = item.limit ?? 1;
      if (!item.speedParam) count = Math.min(count, writesLeft);
      for (const [key, cost] of item.costs)
        count = Math.min(count, Math.floor((balances.get(key) ?? 0) / (cost * units)));
      if (item.slot) count = Math.min(count, Math.floor((balances.get(item.slot) ?? 0) / units));
      if (!positive(count) || !positive(item.points * units)) continue;
      const unitPoints = item.points * units;
      count = Math.min(count, Math.ceil((need - gain) / unitPoints));
      const extra = unitPoints * count - (need - gain);
      const candidate = {
        item,
        i,
        count,
        units,
        points: unitPoints * count,
        order: [
          item.priority ?? 0,
          extra === 0 ? 0 : (preferSmall ? extra < 0 : extra > 0) ? 1 : 2,
          extra >= 0 ? extra : preferSmall ? unitPoints : -unitPoints
        ]
      };
      if (!best || compare(candidate.order, best.order) < 0) best = candidate;
    }
    if (!best) break;
    const { item, count, units, points, i } = best;
    const total = count * units;
    const costs = item.costs.map(([id, n]) => [id, n * total]);
    for (const [id, n] of costs) {
      balances.set(id, balances.get(id) - n);
      spent[id] = (spent[id] ?? 0) + n;
    }
    if (item.slot) balances.set(item.slot, balances.get(item.slot) - total);
    actions.push({ item, count, units, costs });
    gain += points;
    writesLeft -= item.speedParam ? 1 : count;
    pos[i]++;
  }
  return { gain, missing: Math.max(0, need - gain), spent, actions };
}

function compare(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

// For small portfolios compare every affordable prefix of every object, including
// shared slots and materials. Large rosters use the two constructive estimates above.
function compareRoutes(a, b) {
  const priority = (p) => [p.missing, p.spent.RUBY ?? 0, p.spent['加速器'] ?? 0];
  const diff = compare(priority(a), priority(b));
  if (diff) return diff;
  const ids = [...new Set([...Object.keys(a.spent), ...Object.keys(b.spent)])];
  const less = ids.some((id) => (a.spent[id] ?? 0) < (b.spent[id] ?? 0));
  const more = ids.some((id) => (a.spent[id] ?? 0) > (b.spent[id] ?? 0));
  if (less !== more) return less ? -1 : 1;
  return compare([a.gain, a.actions.length], [b.gain, b.actions.length]);
}
function refineSmallPortfolio(chains, stock, need, paid, maxWrites, best) {
  if (!need) return best;
  const groups = chains
    .filter((c) => c.length && (paid || !(c[0].priority > 0)))
    .sort((a, b) => (a[0].priority ?? 0) - (b[0].priority ?? 0));
  let combinations = 1;
  for (const group of groups) {
    const options = group.reduce(
      (sum, item) =>
        sum +
        Math.min(
          item.limit ?? 1,
          ...item.costs.map(([id, n]) => Math.floor((stock.get(id) ?? 0) / n)),
          Math.ceil(need / item.points)
        ),
      0
    );
    combinations *= 1 + options;
    if (combinations > 4096 || groups.length > 32) return best;
  }
  function visit(index, balances, gain, spent, actions, writesLeft) {
    if (gain >= need || index === groups.length || writesLeft <= 0) {
      const route = { gain, missing: Math.max(0, need - gain), spent, actions };
      if (compareRoutes(route, best) < 0) best = route;
      return;
    }
    visit(index + 1, balances, gain, spent, actions, writesLeft);
    for (const item of groups[index]) {
      const units = item.remainder ? balances.get(item.slot) : 1;
      if (!positive(units)) break;
      const bound = Math.min(
        item.limit ?? 1,
        item.slot ? Math.floor((balances.get(item.slot) ?? 0) / units) : Infinity,
        ...item.costs.map(([id, n]) => Math.floor((balances.get(id) ?? 0) / (n * units))),
        Math.ceil((need - gain) / (item.points * units)),
        item.speedParam ? Infinity : writesLeft
      );
      if (!positive(bound)) break;
      const next = new Map(balances),
        nextSpent = { ...spent };
      for (let count = 1; count <= bound; count++) {
        const costs = item.costs.map(([id, n]) => [id, n * count * units]);
        for (const [id, n] of costs) {
          next.set(id, balances.get(id) - n);
          nextSpent[id] = (spent[id] ?? 0) + n;
        }
        if (item.slot) next.set(item.slot, balances.get(item.slot) - count * units);
        const added = { item, count, units, costs },
          points = item.points * count * units,
          writes = item.speedParam ? 1 : count;
        visit(index + 1, next, gain + points, { ...nextSpent }, [...actions, added], writesLeft - writes);
      }
      const total = bound * units;
      balances = next;
      spent = nextSpent;
      gain += total * item.points;
      writesLeft -= item.speedParam ? 1 : bound;
      actions = [...actions, { item, count: bound, units, costs: item.costs.map(([id, n]) => [id, n * total]) }];
      if (gain >= need || writesLeft <= 0) break;
    }
  }
  visit(0, new Map(stock), 0, {}, [], maxWrites);
  return best;
}

export function militaryPlan(state, chains, stock) {
  // The account scheduler waits at least one second between confirmed writes.
  const maxWrites = Math.max(0, (state.settleTime ?? Infinity) - (state.checkedAt ?? 0));
  function route(need, paid) {
    const candidates = [
      estimate(chains, stock, need, paid, false, maxWrites),
      estimate(chains, stock, need, paid, true, maxWrites)
    ];
    return refineSmallPortfolio(chains, stock, need, paid, maxWrites, candidates.sort(compareRoutes)[0]);
  }
  const tiers = ['1', '2', '3', 'reward'].map((goal) => {
    const line = goal === 'reward' ? 0 : state.thresholds[Number(goal) - 1];
    if (!state.ready || line == null) return { goal };
    const need = Math.max(0, line - state.score, state.claimed ? 0 : state.final - state.score);
    return { goal, need, free: route(need, false), budget: route(need, true) };
  });
  const start = tiers.findIndex((r) => r.goal === state.target);
  let chosen = start < 0 ? null : (tiers.slice(start).find((r) => r.budget?.missing === 0) ?? null);
  // 一次只看到当前种植、生产、锻造或行军队列。先补下一档，再用回读后的实际积分重算。
  if (state.ready && state.progressive && state.nextScore != null) {
    const gap = state.nextScore - state.score;
    if (gap <= 0) chosen = null; // 已达档但领奖尚未同步，暂停新增消耗。
    else if (!chosen) {
      const batch = route(gap, true);
      const remaining = (id) => Math.max(0, (stock.get(id) ?? 0) - (batch.spent[id] ?? 0));
      // 后续批次只有在剩余预算足以跨过下一档时才允许提前消耗。
      const rates = new Map();
      for (const chain of chains) for (const item of chain) {
        if (!item.priority || item.costs.length !== 1) continue;
        const [[id, amount]] = item.costs;
        if ((id === '加速器' || id === 'RUBY') && positive(amount))
          rates.set(id, Math.max(rates.get(id) ?? 0, item.points / amount));
      }
      const potential = [...rates].reduce((sum, [id, rate]) => sum + Math.floor(remaining(id) * rate), 0);
      const first = batch.actions[0]?.item;
      const resident = first?.request === 'FinishWorkerOrderRequest';
      if (batch.gain > 0 && (batch.missing <= potential || resident)) {
        chosen = { goal: 'reward', batch: true, need: gap, budget: batch };
      }
    }
  }
  const capacity = route(Number.MAX_SAFE_INTEGER, false).gain;
  return { tiers, chosen, capacity: Math.max(capacity, ...tiers.map((t) => t.free?.gain ?? 0)) };
}
