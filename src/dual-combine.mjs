const LOCKED = 0;
const HALF_LOCKED = 1;
const OPEN = 2;
const rows = (config, name) => config?.tables?.[name]?.data ?? [];
const nonnegative = n => Number.isSafeInteger(n) && n >= 0;
const rewardGroups = new Set(['体力', '金币']);

function groupBy(values, keyOf) {
  const groups = new Map();
  for (const value of values) {
    const key = keyOf(value);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(value);
  }
  return groups;
}

export function workshopRecipes(config) {
  const pieces = new Map(rows(config, 'DualCombinePieceCfg').map(piece => [piece.pieceId, piece]));
  const previous = new Map([...pieces.values()].filter(piece => piece.nextId)
    .map(piece => [piece.nextId, piece.pieceId]));
  const libraries = groupBy(rows(config, 'DualCombineProduceLibCfg'), drop => drop.libId);
  const producers = rows(config, 'DualCombineProduceCfg').flatMap(producer => {
    const drops = libraries.get(producer.libId);
    if (pieces.get(producer.produceid)?.type !== '生产器' || !nonnegative(producer.cost)
      || !nonnegative(producer.count) || !drops?.length
      || drops.some(drop => !pieces.has(drop.pieceId) || !Number.isFinite(drop.weight) || drop.weight <= 0)) return [];
    return [{ ...producer, drops, totalWeight: drops.reduce((sum, drop) => sum + drop.weight, 0) }];
  });
  const rewardBoxes = new Map(producers.filter(producer => producer.cost === 0 && producer.count > 0
    && producer.drops.every(drop => rewardGroups.has(pieces.get(drop.pieceId).pieceGroup)))
    .map(producer => [producer.produceid, producer]));
  return { pieces, previous, producers, rewardBoxes };
}

function requirements(order) {
  const counts = new Map();
  for (const { pieceCfgId, count } of order.reqs ?? []) {
    if (typeof pieceCfgId !== 'string' || !pieceCfgId || !nonnegative(count) || count === 0) return null;
    const next = (counts.get(pieceCfgId) ?? 0) + count;
    if (!nonnegative(next)) return null;
    counts.set(pieceCfgId, next);
  }
  return counts.size ? counts : null;
}

export function workshopBoardCounts(cells) {
  const counts = new Map();
  for (const { state, piece } of cells) {
    if (state === OPEN && piece?.pieceCfgId) counts.set(piece.pieceCfgId, (counts.get(piece.pieceCfgId) ?? 0) + 1);
  }
  return counts;
}

// Each step down the recipe chain doubles the number of pieces needed.
function ancestorAmounts(id, recipes) {
  const amounts = new Map();
  for (let current = id, count = 1; current && !amounts.has(current); current = recipes.previous.get(current), count *= 2) {
    amounts.set(current, count);
  }
  return amounts;
}

function reachableProducers(id, recipes) {
  const amounts = ancestorAmounts(id, recipes);
  return recipes.producers.flatMap(producer => {
    const yieldPerUse = producer.drops.reduce((sum, drop) =>
      sum + (amounts.has(drop.pieceId) ? drop.weight / amounts.get(drop.pieceId) : 0), 0) / producer.totalWeight;
    return yieldPerUse > 0 ? [{ ...producer, yieldPerUse }] : [];
  }).sort((a, b) => a.cost / a.yieldPerUse - b.cost / b.yieldPerUse
    || b.yieldPerUse - a.yieldPerUse || recipes.pieces.get(a.produceid).level - recipes.pieces.get(b.produceid).level);
}

const pieceId = cell => cell.piece?.pieceCfgId;
const occupied = cell => Boolean(pieceId(cell));
const isOrderReady = (needs, counts) => [...needs].every(([id, count]) => (counts.get(id) ?? 0) >= count);

function planForOrder({ needs }, snapshot, recipes, context) {
  const { cells, warehouse } = snapshot;
  const { stamina, now, empty, boardCounts } = context;
  const bag = warehouse?.pieces ?? [];
  const orderStock = new Set();
  let exactInBag = null;
  for (const [id, count] of needs) {
    const onBoard = cells.filter(cell => cell.state === OPEN && pieceId(cell) === id);
    onBoard.slice(0, count).forEach(cell => orderStock.add(cell.piece.uid));
    const stored = bag.filter(piece => piece.pieceCfgId === id).slice(0, Math.max(0, count - onBoard.length));
    stored.forEach(piece => orderStock.add(piece.uid));
    exactInBag ??= stored[0];
  }
  if (empty && exactInBag) return { kind: 'retrieve', piece: exactInBag };

  const sources = cells.filter(cell => cell.state !== LOCKED && occupied(cell) && !orderStock.has(cell.piece.uid));
  const onBoard = groupBy(sources, pieceId);
  const inBag = groupBy(bag.filter(piece => !orderStock.has(piece.uid)), piece => piece.pieceCfgId);
  const visiting = new Set();
  const searched = new Set();

  function advance(id, allowTake = true) {
    const searchKey = id + ':' + allowTake;
    if (visiting.has(id) || searched.has(searchKey)) return null;
    visiting.add(id);
    const action = nextFor(id, allowTake);
    visiting.delete(id);
    if (!action) searched.add(searchKey);
    return action;
  }

  function nextFor(id, allowTake) {
    if (empty && allowTake && inBag.get(id)?.length) return { kind: 'retrieve', piece: inBag.get(id)[0] };
    const lower = recipes.previous.get(id);
    for (const resultId of ancestorAmounts(id, recipes).keys()) {
      const matching = onBoard.get(recipes.previous.get(resultId)) ?? [];
      const from = matching.find(cell => cell.state === OPEN);
      const to = matching.find(cell => cell !== from && cell.state === HALF_LOCKED)
        ?? matching.find(cell => cell !== from && cell.state === OPEN);
      if (from && to) return { kind: 'merge', from, to, resultId };
    }

    const suppliers = reachableProducers(id, recipes);
    for (const supplier of suppliers) {
      if (!empty || supplier.cost > stamina) continue;
      const available = (onBoard.get(supplier.produceid) ?? []).find(cell => cell.state === OPEN
        && (supplier.count === 0 || cell.piece.produceLeft > 0) && (cell.piece.produceCdTs ?? 0) <= now);
      if (available) return { kind: 'produce', cell: available, supplier };
      const stored = (inBag.get(supplier.produceid) ?? []).find(piece =>
        (supplier.count === 0 || piece.produceLeft > 0) && (piece.produceCdTs ?? 0) <= now);
      if (stored && empty > 1) return { kind: 'retrieve', piece: stored };
    }

    // Build intermediate pieces or a replacement generator using the configured chains.
    const workOnLower = lower && advance(lower);
    if (workOnLower) return workOnLower;
    for (const supplier of suppliers) {
      if (supplier.cost > stamina || supplier.produceid === id) continue;
      const existing = onBoard.get(supplier.produceid) ?? [];
      if (existing.some(cell => cell.state === OPEN && (supplier.count === 0 || cell.piece.produceLeft > 0))) continue;
      const replacement = advance(supplier.produceid, empty > 1);
      if (replacement) return replacement;
    }
    return null;
  }

  const missing = [...needs].filter(([id, count]) => (boardCounts.get(id) ?? 0) < count)
    .sort(([a], [b]) => (recipes.pieces.get(a)?.level ?? 0) - (recipes.pieces.get(b)?.level ?? 0));
  for (const [id] of missing) {
    // An exact piece reserved in the warehouse needs space, not extra production.
    if ((boardCounts.get(id) ?? 0) + bag.filter(piece => piece.pieceCfgId === id).length >= needs.get(id)) continue;
    const action = advance(id, false);
    if (action) return action;
  }
  return null;
}

function planRewards(cells, snapshot, recipes, needed, empty, now) {
  const eligible = cells.filter(cell => cell.state !== LOCKED && !needed.has(pieceId(cell))
    && rewardGroups.has(recipes.pieces.get(pieceId(cell))?.pieceGroup));
  const maxReward = id => recipes.pieces.get(id)?.type === '可使用' && !recipes.pieces.get(id).nextId
    && recipes.previous.has(id);
  const ready = eligible.find(cell => cell.state === OPEN && maxReward(pieceId(cell)));
  if (ready) return { kind: 'use', cell: ready };
  for (const [id, matching] of groupBy(eligible, pieceId)) {
    const resultId = recipes.pieces.get(id).nextId;
    if (!resultId || !recipes.pieces.has(resultId)) continue;
    const from = matching.find(cell => cell.state === OPEN);
    const to = matching.find(cell => cell !== from && cell.state === HALF_LOCKED)
      ?? matching.find(cell => cell !== from);
    if (from && to) return { kind: 'merge', from, to, resultId };
  }
  const stored = snapshot.warehouse?.pieces ?? [];
  const bag = stored.filter(piece => !needed.has(piece.pieceCfgId)
    && rewardGroups.has(recipes.pieces.get(piece.pieceCfgId)?.pieceGroup));
  const pull = bag.find(piece => maxReward(piece.pieceCfgId) || eligible.some(cell => pieceId(cell) === piece.pieceCfgId));
  if (empty && pull) return { kind: 'retrieve', piece: pull };
  const pair = bag.find(piece => bag.some(other => other !== piece && other.pieceCfgId === piece.pieceCfgId));
  if (empty >= 2 && pair) return { kind: 'retrieve', piece: pair };
  const usableBox = piece => recipes.rewardBoxes.has(piece?.pieceCfgId)
    && piece.produceLeft > 0 && (piece.produceCdTs ?? 0) <= now;
  const box = cells.find(cell => cell.state === OPEN && usableBox(cell.piece));
  if (empty && box) return { kind: 'produce', cell: box, supplier: recipes.rewardBoxes.get(pieceId(box)) };
  const storedBox = stored.find(usableBox);
  if (empty >= 2 && storedBox) return { kind: 'retrieve', piece: storedBox };
  if (empty && snapshot.chestCount > 0) return { kind: 'chest' };
  // Pulling into the last cell frees a slot in a full warehouse for the next swap.
  if (empty && (pair || storedBox) && stored.length >= snapshot.warehouse?.warehouseCap) {
    return { kind: 'retrieve', piece: pair ?? storedBox };
  }
  if (pull || pair || box || storedBox || snapshot.chestCount > 0) return { kind: 'needsSpace' };
  return null;
}

function exactReservedUids(cells, orders) {
  const required = new Map();
  for (const { needs } of orders) {
    for (const [id, count] of needs) required.set(id, (required.get(id) ?? 0) + count);
  }
  const reserved = new Set();
  for (const [id, count] of required) {
    cells.filter(cell => cell.state === OPEN && pieceId(cell) === id)
      .slice(0, count)
      .forEach(cell => reserved.add(cell.piece.uid));
  }
  return reserved;
}

function findSpaceMerge(cells, recipes, { excludedUids = new Set(), excludedIds = new Set(), allowGenerators = false } = {}) {
  const candidates = [];
  const available = cells.filter(cell => cell.state !== LOCKED && occupied(cell) && !excludedUids.has(cell.piece.uid));
  for (const [id, matching] of groupBy(available, pieceId)) {
    const meta = recipes.pieces.get(id);
    const resultId = meta?.nextId;
    if (!resultId || !recipes.pieces.has(resultId) || excludedIds.has(id)
      || rewardGroups.has(meta.pieceGroup) || (!allowGenerators && meta.type === '生产器')) continue;
    const from = matching.find(cell => cell.state === OPEN);
    if (!from) continue;
    const to = matching.find(cell => cell !== from && cell.state === HALF_LOCKED)
      ?? matching.find(cell => cell !== from && cell.state === OPEN);
    if (!to) continue;
    candidates.push({
      kind: 'merge', from, to, resultId, freeSpace: true,
      unlocks: to.state === HALF_LOCKED ? 0 : 1,
      generator: meta.type === '生产器' ? 1 : 0,
      level: meta.level ?? 0,
    });
  }
  candidates.sort((a, b) => a.generator - b.generator || a.unlocks - b.unlocks
    || a.level - b.level || a.from.cellId - b.from.cellId || a.to.cellId - b.to.cellId);
  if (!candidates.length) return null;
  const { kind, from, to, resultId, freeSpace } = candidates[0];
  return { kind, from, to, resultId, freeSpace };
}

export function planWorkshop(snapshot, recipes, { stamina, now, doOrders = true, collectRewards = true } = {}) {
  if (!Array.isArray(snapshot?.cells) || !Array.isArray(snapshot.orders) || !nonnegative(stamina)) {
    throw Error('工坊棋盘、订单或体力未完整同步');
  }
  const cells = [...snapshot.cells].sort((a, b) => a.cellId - b.cellId);
  if (cells.some(cell => !nonnegative(cell.cellId) || ![LOCKED, HALF_LOCKED, OPEN].includes(cell.state)
    || (occupied(cell) && !nonnegative(cell.piece.uid)))
    || new Set(cells.map(cell => cell.cellId)).size !== cells.length) throw Error('工坊棋格数据不完整');
  const allPieces = [...cells.filter(occupied).map(cell => cell.piece), ...(snapshot.warehouse?.pieces ?? [])];
  if (new Set(allPieces.map(piece => piece.uid)).size !== allPieces.length) throw Error('工坊棋子标识重复');
  const empty = cells.filter(cell => cell.state === OPEN && !occupied(cell)).length;
  const boardCounts = workshopBoardCounts(cells);
  const orders = snapshot.orders.flatMap(order => {
    const needs = requirements(order);
    if (!needs || !nonnegative(order.slot) || !nonnegative(order.orderId)
      || (order.expireTs && order.expireTs <= now + 1)) return [];
    let maxLevel = 0, basePieces = 0;
    for (const [id, count] of needs) {
      const level = recipes.pieces.get(id)?.level;
      if (!Number.isSafeInteger(level) || level < 1) return [{ order, needs, maxLevel: Infinity, basePieces: Infinity }];
      maxLevel = Math.max(maxLevel, level);
      basePieces += count * 2 ** (level - 1);
    }
    return [{ order, needs, maxLevel, basePieces }];
  }).sort((a, b) => a.maxLevel - b.maxLevel || a.basePieces - b.basePieces
    || (a.order.expireTs || Infinity) - (b.order.expireTs || Infinity) || a.order.slot - b.order.slot);

  const orderItems = new Set(orders.flatMap(({ needs }) => [...needs.keys()]));
  const reward = collectRewards && planRewards(cells, snapshot, recipes, orderItems, empty, now);
  const rewardNeedsSpace = reward?.kind === 'needsSpace';
  if (reward && !rewardNeedsSpace) return { ...reward, reward: true };
  if (doOrders) {
    for (const entry of orders) {
      if (isOrderReady(entry.needs, boardCounts)) return { kind: 'submit', order: entry.order, needs: entry.needs };
      if (!Number.isFinite(entry.maxLevel)) continue;
      const action = planForOrder(entry, { ...snapshot, cells }, recipes, { stamina, now, empty, boardCounts });
      if (action) return action;
    }
    if (orders.length && empty > 1 && snapshot.chestCount > 0) return { kind: 'chest' };
  }
  if (!doOrders && !rewardNeedsSpace) return null;

  const needed = new Set(orders.flatMap(({ needs }) => [...needs.keys()].flatMap(id => [...ancestorAmounts(id, recipes).keys()])));
  const exactReserved = exactReservedUids(cells, orders);
  const bag = snapshot.warehouse?.pieces ?? [];
  const bagFull = !(bag.length < (snapshot.warehouse?.warehouseCap ?? 0));
  const needsSecondSlot = empty === 1 && (orders.length > 0 && snapshot.chestCount > 0
    || orders.some(({ needs }) => [...needs.keys()].some(id =>
      reachableProducers(id, recipes).some(supplier => supplier.cost <= stamina
        && bag.some(piece => piece.pieceCfgId === supplier.produceid
          && (supplier.count === 0 || piece.produceLeft > 0) && (piece.produceCdTs ?? 0) <= now)))));

  if (!empty || needsSecondSlot || rewardNeedsSpace) {
    // 棋盘占满（或差一格解锁取仓/开箱）时，无论当前订单是否需要，先合成副产物/多余棋子腾出空间。
    const nonOrderMerge = findSpaceMerge(cells, recipes, { excludedIds: needed });
    if (nonOrderMerge) return { ...nonOrderMerge, reward: rewardNeedsSpace };
    const surplusMerge = findSpaceMerge(cells, recipes, { excludedUids: exactReserved });
    if (surplusMerge) return { ...surplusMerge, reward: rewardNeedsSpace };
  }

  if ((!empty || rewardNeedsSpace) && !bagFull) {
    // 棋盘占满且暂无可合成非生产器棋子时，再暂存一枚非订单、非生产器棋子到仓库腾位。
    const storable = cells.filter(cell => cell.state === OPEN && occupied(cell) && !needed.has(pieceId(cell))
      && recipes.pieces.get(pieceId(cell))?.type !== '生产器');
    let candidate = storable.find(cell => !rewardGroups.has(recipes.pieces.get(pieceId(cell))?.pieceGroup))
      ?? (rewardNeedsSpace && storable.find(cell => !bag.some(piece => piece.pieceCfgId === pieceId(cell))));
    if (!candidate && !empty) {
      // 所有非生产器棋子都落在某条订单链上时，优先暂存非首单所需（且不在精确库存中）的棋子，
      // 仅在腾位后确实能立刻开箱/领奖或推进首单生产时执行，避免存后立即取回震荡。
      const primary = orders.find(entry => Number.isFinite(entry.maxLevel) && [...entry.needs.keys()].some(id =>
        (boardCounts.get(id) ?? 0) < entry.needs.get(id) && reachableProducers(id, recipes).some(supplier =>
          supplier.cost <= stamina && cells.some(cell => cell.state === OPEN && pieceId(cell) === supplier.produceid
            && (supplier.count === 0 || cell.piece.produceLeft > 0) && (cell.piece.produceCdTs ?? 0) <= now))));
      const primaryNeeded = primary
        ? new Set([...primary.needs.keys()].flatMap(id => [...ancestorAmounts(id, recipes).keys()]))
        : new Set();
      if (rewardNeedsSpace || primary) {
        candidate = cells.filter(cell => cell.state === OPEN && occupied(cell)
          && !exactReserved.has(cell.piece.uid) && !primaryNeeded.has(pieceId(cell))
          && recipes.pieces.get(pieceId(cell))?.type !== '生产器'
          && !rewardGroups.has(recipes.pieces.get(pieceId(cell))?.pieceGroup))
          .sort((a, b) => (recipes.pieces.get(pieceId(b))?.level ?? 0) - (recipes.pieces.get(pieceId(a))?.level ?? 0)
            || a.cellId - b.cellId)[0];
      }
    }
    if (candidate) return { kind: 'store', cell: candidate, reward: rewardNeedsSpace };
  }

  if (!doOrders) return null;
  if (!empty) {
    // 棋盘和仓库都满且无常规可合成对时，依次尝试合并可升级生产器或其余可合成对打破死锁。
    const generatorMerge = findSpaceMerge(cells, recipes, { excludedUids: exactReserved, allowGenerators: true });
    if (generatorMerge) return generatorMerge;
    const deadlockMerge = findSpaceMerge(cells, recipes, { allowGenerators: true });
    if (deadlockMerge) return deadlockMerge;
  }

  if (empty === 1 && orders.length && bagFull) {
    // 仓库已满且仅余 1 空位未能推进时，取出可与棋盘合并的非生产器棋子，下一步立即合成以腾出仓库格。
    const boardCandidates = new Set(cells.filter(cell => cell.state !== LOCKED && occupied(cell)
      && !exactReserved.has(cell.piece.uid)).map(pieceId));
    const piece = bag.find(item => {
      const meta = recipes.pieces.get(item.pieceCfgId);
      return meta?.nextId && recipes.pieces.has(meta.nextId) && meta.type !== '生产器'
        && !rewardGroups.has(meta.pieceGroup) && boardCandidates.has(item.pieceCfgId);
    });
    if (piece) return { kind: 'retrieve', piece };
  }
  return null;
}
