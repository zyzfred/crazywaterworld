import { factoryRecipeAvailability } from './world.mjs';
import { exactAutomationId } from './automation-policy.mjs';

const rows = (config, name) => config?.tables?.[name]?.data ?? [];
const valid = (n) => Number.isSafeInteger(n) && n >= 0;
const sum = (stock, id, qty) => stock.set(id, (stock.get(id) ?? 0) + qty);
const scale = (trip, factor) => trip.costs.map(({ id, num }) => ({ id, num: num * factor }));

export function museumWaitKey(player) {
  const world = exactAutomationId(player?.worldId),
    role = exactAutomationId(player?.playerId);
  return world && role ? 'museumWait:' + world + ':' + role : null;
}

// The clocks live in the account ledger, separate from material reservations.
// A preview can read them but must never create or advance a deadline.
export function saveMuseumClock(ledger, player, plan) {
  const key = museumWaitKey(player);
  if (!ledger || !key || !plan?.synchronized) return;
  const previous = ledger.keyRecords()[key];
  const deadlines = plan.waits.map((w) => w.deadline);
  if (JSON.stringify(previous?.details?.deadlines ?? []) === JSON.stringify(deadlines)) return;
  const details = { kind: 'museumWait', deadlines };
  if (previous) ledger.updateKeyDetails(key, details);
  else if (deadlines.length) ledger.confirm(ledger.reserve({}, {}, {}, { uniqueKey: key, details }));
}

function rewardsAt(stage, config, red) {
  if (!valid(stage.progress)) return false;
  const star = Math.max(
    0,
    ...rows(config, 'MuseumStageStarCfg')
      .filter((r) => r.exploreValue <= stage.progress)
      .map((r) => r.star),
  );
  const pool = rows(config, 'MuseumExpeditionRewardCfg').find((r) => r.stageId === stage.stageId && r.star === star);
  return !!pool?.randomRewards?.some(([id, n], i) => red.has(id) && n > 0 && pool.randomRewardWeights?.[i] > 0);
}

// Match heroes to slots across all maps, so a flexible slot cannot take the
// only hero satisfying a later faction / career requirement.
function assign(trips) {
  const slots = trips.flatMap((t) => Array(t.count).fill(t)).sort((a, b) => a.heroes.length - b.heroes.length);
  const owner = new Map();
  function fill(index, seen) {
    for (const id of slots[index].heroes) {
      if (seen.has(id)) continue;
      seen.add(id);
      if (!owner.has(id) || fill(owner.get(id), seen)) {
        owner.set(id, index);
        return true;
      }
    }
    return false;
  }
  for (let i = 0; i < slots.length; i++) if (!fill(i, new Set())) return null;
  const groups = new Map(trips.map((t) => [t, []]));
  for (const [id, index] of owner) groups.get(slots[index]).push(id);
  return groups;
}

function candidates(snapshot, config, pref, stages) {
  const busy = new Set(stages.filter((s) => s.expedition?.endTime > 0).flatMap((s) => s.expedition.heroIds ?? []));
  const heroCfg = new Map(rows(config, 'HeroCfg').map((r) => [r.id, r]));
  const red = new Set(
    rows(config, 'ItemCfg')
      .filter((r) => r.type === '藏品碎片' && r.quality === 'RED')
      .map((r) => r.id),
  );
  const result = [];
  for (const stage of stages) {
    const e = stage.expedition;
    if (!e || e.endTime > 0 || !e.cost?.asset?.length) continue;
    const map = rows(config, 'MuseumExpeditionStageCfg').find((r) => r.stageId === stage.stageId);
    if (
      !map ||
      (map.areaLevelReq?.length &&
        !snapshot.museum.exhibitions?.some(
          (x) => x.exhibitionId === map.areaLevelReq[0] && x.level >= map.areaLevelReq[1],
        ))
    )
      continue;
    const primary = !pref.maps.length || pref.maps.includes(String(stage.stageId));
    const shard = rewardsAt(stage, config, red);
    if (!primary && !shard) continue;
    const condition = rows(config, 'MuseumExpeditionConditionCfg').find((r) => r.conditionId === e.conditionId);
    if (
      !condition ||
      !valid(condition.heroCount) ||
      !condition.heroCount ||
      condition.heroCount > snapshot.heroes.length
    )
      continue;
    const heroes = snapshot.heroes
      .filter((h) => {
        const cfg = heroCfg.get(h.heroId);
        return (
          cfg &&
          !busy.has(h.heroId) &&
          cfg.qualityIndex >= condition.heroQualityIndex &&
          (h.star ?? 0) + (h.exclusive?.star ?? 0) >= condition.heroStar &&
          (!condition.careerLimit || condition.careerLimit === cfg.career) &&
          (!condition.factionLimit || condition.factionLimit === cfg.faction)
        );
      })
      .sort((a, b) => (b.power ?? 0) - (a.power ?? 0))
      .map((h) => h.heroId);
    if (heroes.length < condition.heroCount) continue;
    const cost = new Map();
    if (!e.cost.asset.every((r) => r.id && valid(r.num) && r.num > 0 && (r.type ?? 0) === 0)) continue;
    for (const r of e.cost.asset) sum(cost, r.id, r.num);
    result.push({
      stage,
      primary,
      shard,
      heroes,
      count: condition.heroCount,
      costs: [...cost].map(([id, num]) => ({ id, num })),
    });
  }
  return result;
}

function canSupply(snapshot, config, settings, id, need, seen = new Set()) {
  const f = settings.factory,
    world = snapshot.world;
  if (!f.enabled || seen.has(id)) return false;
  const factories = world.factories ?? [];
  const coming = factories.reduce(
    (n, b) =>
      n +
      (b.factory?.factoryQ ?? []).filter((j) => j.productId === id).length +
      (b.factory?.finishedProducts ?? []).filter((i) => i.id === id).reduce((s, i) => s + i.num, 0),
    0,
  );
  if (coming >= need && f.gain) return true;
  if (!f.gain || !(f.produce || f.cooperateNative) || !f.demandFirst || !f.demandPriority.includes('museum'))
    return false;
  return rows(config, 'BuildingProduceCfg').some(
    (r) =>
      r.itemId === id &&
      !f.disabledTypes.includes(r.buildType) &&
      factories.some((b) => b.type === r.buildType && b.level >= r.unlockLevel) &&
      factoryRecipeAvailability(r, world.festivals, snapshot.now).allowed &&
      (r.costItem ?? []).every(
        ([item, n]) =>
          world.have(item) >= n || canSupply(snapshot, config, settings, item, n, new Set([...seen, id])),
      ),
  );
}

export function planMuseumTrips(snapshot, config, settings, { random = Math.random } = {}) {
  const { museum, player, world, now } = snapshot;
  const empty = { starts: [], waits: [], demands: [], notes: [], synchronized: false, nextAt: Infinity };
  if (
    !settings.museum.smart ||
    !Array.isArray(museum?.exploreStages) ||
    !snapshot.heroes?.length ||
    snapshot.museumBlocked
  )
    return empty;
  const stages = museum.exploreStages;
  if (new Set(stages.map((s) => s.stageId)).size !== stages.length) return empty;
  const active = stages.filter((s) => s.expedition?.endTime > 0);
  const nextAt = Math.min(Infinity, ...active.map((s) => s.expedition.endTime).filter((t) => t > now));
  // Re-read after claiming: the next recipe and newly available heroes are not yet known.
  if (active.some((s) => s.expedition.endTime <= now)) return { ...empty, nextAt: now + 30 };
  const count =
    Math.max(
      0,
      ...rows(config, 'MuseumExpeditionTeamCfg')
        .filter((r) => r.playerLevel <= player.level)
        .map((r) => r.teamCount),
    ) - active.length;
  if (count <= 0) return { ...empty, nextAt, synchronized: true, notes: ['探险队已满或尚未解锁'] };
  const factors = rows(config, 'MuseumExploreTimeFactorCfg')
    .filter((r) => r.playerLevel <= player.level && [1, 2, 3].includes(r.factor))
    .map((r) => r.factor);
  if (!factors.includes(1)) return empty;
  const options = candidates(snapshot, config, settings.museum, stages);
  const available = new Map(snapshot.museumAvailable ?? world.stock);
  const fits = (t, stock) => t.costs.every((c) => (stock.get(c.id) ?? 0) >= c.num);
  const take = (t, stock) => {
    for (const c of t.costs) sum(stock, c.id, -c.num);
  };
  const pref = options
    .filter((t) => t.primary)
    .sort((a, b) => Number(b.shard) - Number(a.shard) || b.stage.stageId - a.stage.stageId);
  const fallback = options.filter((t) => !t.primary);
  for (let i = fallback.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [fallback[i], fallback[j]] = [fallback[j], fallback[i]];
  }
  // Enumerate only combinations of distinct maps (currently <=10 maps, <=3 parties).
  // Count wins before duration. A separate matching check is needed for shared heroes.
  function choose(pool, capacity, prior, stock) {
    let best = [],
      score = -1;
    function visit(from, selected, left) {
      const value = selected.length * (pool.length + 1) + selected.filter((t) => t.shard).length;
      if (value > score) {
        best = selected;
        score = value;
      }
      if (selected.length >= capacity) return;
      for (let i = from; i < pool.length; i++) {
        const t = pool[i];
        if (!fits(t, left) || !assign([...prior, ...selected, t])) continue;
        const rest = new Map(left);
        take(t, rest);
        visit(i + 1, [...selected, t], rest);
      }
    }
    visit(0, [], stock);
    return best;
  }
  const chosen = choose(pref, count, [], available);
  for (const t of chosen) take(t, available);
  const waits = [],
    deadlines = [...(snapshot.museumDeadlines ?? [])].filter(valid).sort((a, b) => a - b);
  const reserved = new Map(available);
  for (const t of pref) {
    if (chosen.length + waits.length >= count) break;
    if (chosen.includes(t) || !assign([...chosen, ...waits.map((w) => w.trip), t])) continue;
    const missing = t.costs
      .map((c) => ({ id: c.id, num: c.num - (reserved.get(c.id) ?? 0) }))
      .filter((c) => c.num > 0);
    if (!missing.length || !missing.every((c) => canSupply(snapshot, config, settings, c.id, c.num))) continue;
    const deadline = deadlines.shift() ?? now + 900;
    waits.push({ trip: t, deadline, missing });
    take(t, reserved);
  }
  const waiting = waits.filter((w) => w.deadline > now);
  const backupStock = new Map(available);
  for (const w of waiting) take(w.trip, backupStock);
  const backup = choose(
    fallback,
    count - chosen.length - waiting.length,
    [...chosen, ...waiting.map((w) => w.trip)],
    backupStock,
  );
  for (const t of backup) take(t, available);
  chosen.push(...backup);
  // A backup replaces the expired wait, not another team's newer deadline.
  while (waits.length + chosen.length > count)
    waits.splice(
      waits.findIndex((w) => w.deadline <= now),
      1,
    );
  const assignments = assign(chosen);
  const budget = new Map(available);
  for (const w of waits) take(w.trip, budget);
  // Explore all duration choices for the selected teams, with shorter teams
  // extended first on a tie. Different stages can use different materials.
  let lengths = chosen.map(() => 1),
    top = -1;
  function extend(i, left, values) {
    if (i === chosen.length) {
      const score = values.reduce((a, v) => a + 10 * v - v * v, 0);
      if (score > top) {
        top = score;
        lengths = values;
      }
      return;
    }
    const t = chosen[i];
    for (const factor of factors) {
      const extra = { costs: scale(t, factor - 1).filter((c) => c.num) };
      if (!fits(extra, left)) continue;
      const next = new Map(left);
      take(extra, next);
      extend(i + 1, next, [...values, factor]);
    }
  }
  extend(0, budget, []);
  const starts = chosen.map((t, i) => ({
    kind: 'museumStart',
    setting: 'museum.enabled',
    request: 'MuseumStartExploreRequest',
    response: 'MuseumStartExploreResponse',
    body: { stageId: t.stage.stageId, heroIds: assignments.get(t), factor: lengths[i] },
    costs: scale(t, lengths[i]),
    verify: { progress: t.stage.progress, conditionId: t.stage.expedition.conditionId },
    label: (t.primary ? '首选' : '红色碎片备选') + '地图 ' + t.stage.stageId + ' · ' + lengths[i] * 4 + ' 小时',
  }));
  const notes = waits.map(
    (w) =>
      '地图 ' +
      w.trip.stage.stageId +
      ' 缺 ' +
      w.missing.map((c) => c.id + ' ×' + c.num).join('、') +
      (w.deadline > now
        ? ' · 优先补产，剩余 ' + Math.ceil((w.deadline - now) / 60) + ' 分钟'
        : ' · 已超时，暂无可派的红碎片地图'),
  );
  if (!starts.length && !notes.length) notes.push('尚无材料、空闲英雄和奖励均符合条件的地图');
  const demands = [
    ...starts.filter((_, i) => chosen[i].primary).map((s) => s.costs),
    ...waits.map((w) => w.trip.costs),
  ];
  return {
    starts,
    waits,
    demands,
    notes,
    synchronized: true,
    nextAt: Math.min(nextAt, ...waiting.map((w) => w.deadline)),
  };
}
