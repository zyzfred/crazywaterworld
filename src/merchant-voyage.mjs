// All times are server seconds. A trip counts only if unloading fits before closing.
export const MERCHANT_TARGET = 50_000_000;
export const DEFAULT_DAILY_POINTER_LIMIT = 200;
export const merchantTarget = policy => policy?.profitLimit > 0
  ? Math.min(policy.profitLimit, MERCHANT_TARGET) : MERCHANT_TARGET;
const valid = n => Number.isSafeInteger(n) && n >= 0;
const day = t => Math.floor((t + 28800) / 86400);
const midnight = d => d * 86400 - 28800;
const param = (config, key) => config?.tables?.ActivityTradeCfg?.data?.find(row => row.key === key)?.value;
export function finalTradeDay(config, event) {
  const hour = Number(String(param(config, '海商王贸易时间')).split('-')[0]);
  return day(event.endTime - 1 - hour * 3600);
}
export const scheduledSpeed = mode => ['single', 'sprint'].includes(mode);

export function pointerUsage(ledger, event, cargo, time) {
  let today = 0, period = 0, leg = 0, pending = false, legProfit = null;
  const scope = 'merchant:' + event.startTime + ':' + event.period;
  for (const record of Object.values(ledger?.keyRecords?.() ?? {})) {
    const detail = record.details, e = detail?.expected;
    if (detail?.scope === scope && record.confirmed && e?.request === 'TradeMoveRequest' &&
        e.city === cargo.cityId && e.destination === cargo.moveToCityId && Math.abs(e.start - cargo.moveStartTime) <= 2 &&
        valid(e.estimatedProfit)) legProfit = e.estimatedProfit;
    if (e?.request !== 'TradeSpeedRequest' || !valid(e.useNum)) continue;
    if (record.confirmed && day(detail.attemptedAt) === day(time)) today += e.useNum;
    if (detail.scope !== scope) continue;
    if (!record.confirmed) pending = true;
    else period += e.useNum;
    if (e.moveStartTime === cargo.moveStartTime && e.city === cargo.cityId && e.destination === cargo.moveToCityId)
      leg += e.useNum;
  }
  return { today, period, leg, pending, legProfit };
}

export function pointerCount(items) {
  if (!Array.isArray(items)) return null;
  const seen = new Set();
  let count = 0;
  for (const row of items) {
    if (!row?.itemId || typeof row.itemId !== 'string' || !valid(row.num) || seen.has(row.itemId)) return null;
    seen.add(row.itemId);
    if (row.itemId === '海商王加速') count = row.num;
  }
  return count;
}

// Forecast from a loaded ship or recent completed itineraries. Split sales do not count as extra trips.
export function merchantForecast(config, event, state, time, policy, inventory, usage, metrics = {}, cadence = 60) {
  const cargo = state.cargo, { profit, goods, coins } = state.player;
  const [open, close] = String(param(config, '海商王贸易时间')).split('-').map(Number);
  const travel = Number(param(config, '海商王行驶时间')) * 60;
  const unit = Number(param(config, '海商王加速时长')) * 60;
  const goal = merchantTarget(policy), gap = Math.max(0, goal - profit);
  const left = Math.max(0, cargo.moveEndTime - time);
  const base = { inventory, usage, goal, gap, left, warning: null, todayTrips: null, required: null, use: 0 };
  if (![open,close,travel,profit,coins,cargo.moveEndTime].every(valid) || close > 24 || close <= open ||
      !travel || !Array.isArray(goods) || state.period !== event.period || !valid(event.endTime)) return base;
  const seconds = Math.max(60, cadence);
  // An event can end in the morning before that day's market opens.
  const finalDay = finalTradeDay(config, event);
  const last = day(time) === finalDay;
  const deadline = Math.min(event.endTime, midnight(day(time)) + close * 3600);
  const start = Math.max(time, midnight(day(time)) + open * 3600);
  const available = Math.max(0, deadline - start - 1);
  const pendingArrival = cargo.moveToCityId && cargo.moveToCityId !== cargo.cityId;
  const underway = left > 0 || !!pendingArrival;
  const loaded = goods.length > 0;
  const localSale = !underway && goods.some(g => g.cityId !== cargo.cityId);
  const cap = valid(unit) && unit > 0 ? Math.min(Math.floor(travel / unit), policy.speedUpMaxPerLeg ?? 4) : 0;
  const firstCap = Math.min(Math.max(0, cap - (underway ? usage.leg : 0)),
    underway ? (left && cap ? Math.ceil(left / unit) : 0) : cap);
  const allowed = policy.autoSpeedUp && scheduledSpeed(policy.speedUpMode) && !usage.pending;
  const stock = valid(inventory) ? Math.max(0, inventory - (policy.keepPointers ?? 0)) : 0;
  const dailyLimit = policy.dailyPointerLimit ?? DEFAULT_DAILY_POINTER_LIMIT;
  const dailyRemaining = Math.max(0, dailyLimit - usage.today);
  const cappedByDailyLimit = Boolean(allowed && stock > dailyRemaining);
  const budget = allowed ? Math.min(stock, dailyRemaining) : 0;
  const sale = Math.max(1, goods.length) * seconds;
  const firstTravel = underway ? left : localSale ? 0 : travel;
  const firstWork = sale + (underway || localSale ? 0 : loaded ? seconds : 2 * seconds);
  const cycle = travel + 3 * seconds;
  // The first voyage may be shorter, already accelerated, or awaiting a local sale.
  function trips(limit, perLeg) {
    let remaining = available, n = 0, used = 0;
    while (remaining > 0) {
      const duration = n ? travel : firstTravel;
      const work = n ? 3 * seconds : firstWork;
      const possible = n ? cap : firstCap;
      const quota = n || perLeg > 1 || !underway ? perLeg : Math.max(0, perLeg - usage.leg);
      const count = Math.min(limit - used, possible, quota, duration && cap ? Math.ceil(duration / unit) : 0);
      remaining -= work + Math.max(0, duration - (count ? count * unit : 0));
      if (remaining < 0) break;
      used += count;
      n++;
    }
    return n;
  }
  const normal = trips(budget, 1), naturalTrips = trips(0, 0);
  let future = 0;
  const futureWindows = [];
  for (let d = day(time) + 1; d <= Math.min(finalDay, day(time) + 31); d++) {
    const length = Math.min(event.endTime, midnight(d) + close * 3600) - midnight(d) - open * 3600;
    futureWindows.push(Math.max(0, length - 1));
    future += Math.max(0, Math.floor((length - 1) / cycle));
  }
  const ship = config.tables?.TradeShipCfg?.data?.find(row => row.lv === cargo.cargoLv);
  const goodsTable = config.tables?.TradeGoodsCfg?.data ?? [];
  const scaleCeil = (value, profitMargin) => value > 0
    ? Number((BigInt(value) * BigInt(10000 + (profitMargin ?? 0)) + 9999n) / 10000n) : value;
  // 没有出航记录时，按需求港估价推演在途收益，不能当成已成交利润。
  const estimate = goods.reduce((sum,g) => {
    const def = goodsTable.find(x => x.goodsId === g.goodsId);
    return sum + Math.max(0, Math.floor((def?.unitPrice ?? 0) * 1.1) - g.buyPrice) * g.num;
  }, 0);
  const current = metrics?.legProfit ?? usage.legProfit ?? scaleCeil(estimate, ship?.profitMargin);
  const avg = metrics?.recentVoyageProfit || current || 0;
  const first = current || avg;
  const need = !gap ? 0 : first >= gap ? 1 : avg ? 1 + Math.ceil((gap - first) / avg) : null;
  // 乐观估算采用基准价八折买入、一点二倍卖出的价差，且不低于已观测的最佳航次。
  const bestDensity = Math.max(0, ...goodsTable.filter(g => g.capacity > 0).map(g => g.unitPrice / g.capacity));
  const bestShip = config.tables?.TradeShipCfg?.data?.reduce((a,b) => a.capacity >= b.capacity ? a : b, { capacity: 0 });
  const optimistic = Math.max(first, avg, metrics?.bestVoyageProfit ?? 0,
    Math.ceil((bestShip?.capacity ?? 0) * bestDensity * .4 * (1 + (bestShip?.profitMargin ?? 0) / 10000)));
  // 空船且尚无本级历史成交时，仍可用乐观单趟上限推导至少需要的航次下界，避免最后一天停港误按单趟低估省时。
  const minNeed = need ?? (gap && optimistic > 0 ? Math.ceil(gap / optimistic) : 1);
  const sprint = last && policy.speedUpMode === 'sprint' && (need != null ? need > normal : minNeed > normal || !normal);
  const maxTrips = sprint ? trips(budget, cap) : normal;
  const wanted = Math.min(minNeed, maxTrips);
  function minimum(n, perLeg) {
    if (!n) return 0;
    const duration = firstTravel + firstWork + (n - 1) * cycle;
    if (duration <= available) return 0;
    if (!cap || n > Math.floor(available / seconds) || trips(n * cap, perLeg) < n) return null;
    let lo = 0, hi = n * cap;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (trips(mid, perLeg) >= n) hi = mid; else lo = mid + 1;
    }
    return lo;
  }
  // Estimate the fewest additional pointers across independent daily windows.
  // A day cannot borrow another day's opening hours or pointer allowance.
  function remainingCost() {
    if (need == null || finalDay - day(time) > 31) return null;
    if (need <= naturalTrips + future) return 0;
    if (!cap) return null;
    const perDay = dailyLimit;
    const todayLimit = Math.max(0, perDay - usage.today);
    const todayCap = last && policy.speedUpMode === 'sprint' ? cap : 1;
    const costs = new Map();
    for (let n = 0; n <= Math.min(need, trips(todayLimit, todayCap)); n++) {
      const cost = minimum(n, todayCap);
      if (cost != null) costs.set(n, cost);
    }
    for (const [i, window] of futureWindows.entries()) {
      const legLimit = i === futureWindows.length - 1 && policy.speedUpMode === 'sprint' ? cap : 1;
      const prior = [...costs];
      for (let n = 1; n <= need && n * 3 * seconds <= window; n++) {
        const cost = Math.max(0, Math.ceil((n * cycle - window) / unit));
        if (cost > perDay || cost > legLimit * n) break;
        for (const [done, spent] of prior) {
          const count = Math.min(need, done + n);
          costs.set(count, Math.min(costs.get(count) ?? Infinity, spent + cost));
        }
      }
    }
    return costs.get(need) ?? null;
  }
  const required = remainingCost();
  const minimumToday = minimum(wanted, cap) ?? 0;
  const regular = underway && usage.leg ? 0 : 1;
  const extra = sprint && wanted > normal ? Math.max(0, minimumToday - (wanted - 1)) : 0;
  const use = gap && !localSale && maxTrips && (!underway || left > 0)
    ? Math.min(firstCap, budget, Math.max(regular, extra)) : 0;
  const projected = !maxTrips && !future ? profit : avg ? profit + first + (maxTrips + future - 1) * avg : null;
  // 下一交易日的免费指针和供需尚不可知，避免过早提示。
  const short = naturalTrips === 0 || (bestDensity > 0 && bestShip?.capacity > 0 && optimistic * naturalTrips < gap);
  const stockTrips = cappedByDailyLimit ? trips(stock, sprint ? cap : 1) : maxTrips;
  const dailyLimitWarning = cappedByDailyLimit && !usage.pending && last && gap > 0 && !localSale && !(pendingArrival && !left) && stockTrips > maxTrips
    ? '今日指针用量已达上限（' + usage.today + '/' + dailyLimit + '），背包仍有 ' + inventory + ' 根指针未用，按剩余额度预计少跑 ' + (stockTrips - maxTrips) + ' 趟。' : null;
  const warning = inventory === 0 && !usage.pending && last && gap > 0 && short && !localSale && !(pendingArrival && !left)
    ? '商会指针已用完，距目标还差 ' + gap.toLocaleString('zh-CN') + '，按剩余时间预计无法达标。' : dailyLimitWarning;
  return { ...base, last, todayTrips: Math.min(need ?? maxTrips, maxTrips), naturalTrips, required, estimatedProfit: projected,
    use, warning, warningKind: warning ? (dailyLimitWarning && warning === dailyLimitWarning ? 'daily-limit' : 'shortfall') : null,
    sprint, available: budget, dailyLimit, dailyRemaining, cappedByDailyLimit, unit: cap ? unit : null, first, normal };
}

export function forecastLines(status) {
  const { inventory, usage, gap, todayTrips, required, left, warning, dailyLimit, cappedByDailyLimit } = status;
  const lines = ['商会指针 ' + (inventory == null ? '库存未知' : inventory + ' 根') +
    ' · 今日已用 ' + usage.today + (valid(dailyLimit) ? '/' + dailyLimit : '') +
    ' · 本期已用 ' + usage.period + (cappedByDailyLimit ? '（已受日限约束）' : ''),
    '距目标还差 ' + gap.toLocaleString('zh-CN') + ' · ' + (left ? '预计 ' + Math.ceil(left / 60) + ' 分钟到港' : '已停靠')];
  if (todayTrips !== null) lines.push('今日预计还能完成 ' + todayTrips + ' 趟（含在途）' +
    (!gap ? ' · 已达标' : required !== null ? ' · 达标预计还需 ' + required + ' 根指针' :
      ' · 达标所需指针待估算'));
  if (warning) lines.push(warning);
  return lines;
}
