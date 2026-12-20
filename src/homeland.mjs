import { createHash } from 'node:crypto';
import { exactAutomationId } from './automation-policy.mjs';
import { normalize } from './worlds.mjs';
import { planWorkshop, workshopBoardCounts, workshopRecipes } from './dual-combine.mjs';

const COIN = '家园币';
const SPENT_COIN_COUNTER = 'HOMELAND_COIN';
const DAILY_CHEST = '宝箱1';
const observedChestClaims = new WeakMap();
const STAMINA = 8; // DisplayResource enum DUAL_COMBINE_STAMINA
const rows = (config, name) => config?.tables?.[name]?.data ?? [];
const validCount = n => Number.isSafeInteger(n) && n >= 0;
const day = seconds => Math.floor((seconds + 8 * 3600) / 86400);
const boardPiece = (workshop, id) => workshop.cells.find(cell => cell.cellId === id)?.piece;
const workshopHasUid = (workshop, uid) => validCount(uid)
  && (workshop.cells.some(cell => cell.piece?.uid === uid)
    || (workshop.warehouse?.pieces ?? []).some(piece => piece.uid === uid));
const isSameOrder = (a, b) => a.slot === b.slot && a.orderId === b.orderId && (a.expireTs ?? 0) === (b.expireTs ?? 0);
const ornaKey = orna => orna.floor + ':' + orna.index;
function identity(player) {
  const world = exactAutomationId(player?.worldId);
  const id = exactAutomationId(player?.playerId);
  return world && id ? world + ':' + id : null;
}

export function homelandEnabled(settings) {
  const home = settings?.homeland;
  return Boolean(home?.enabled && (home.orders || home.freeStamina || home.collectRewards
    || home.upgradeTech || home.furniture || home.upgradeHome));
}

function action(feature, request, body, label, proof, cost = 0, response = null) {
  return { feature, request, response, body, label, proof, cost };
}

// 合成只占用两个棋子。断线后若两枚原件仍在原格，保留未决票据，
// 并把这两格从规划中隔离。交单由服务器挑同类棋子，也要排除同类需求。
function isolateMerges(workshop, pending, recipes) {
  if (!pending.length) return workshop;
  const blocked = new Set(), types = new Set();
  for (const proof of pending) {
    const from = boardPiece(workshop, proof.from), to = boardPiece(workshop, proof.to);
    if (!from || !to || !validCount(proof.fromUid) || !validCount(proof.toUid)
      || from.uid !== proof.fromUid || to.uid !== proof.toUid || from.uid === to.uid
      || from.pieceCfgId !== to.pieceCfgId || !proof.resultId
      || recipes.pieces.get(from.pieceCfgId)?.nextId !== proof.resultId) return null;
    blocked.add(proof.from);
    blocked.add(proof.to);
    types.add(from.pieceCfgId);
  }
  return { ...workshop, cells: workshop.cells.map(cell => blocked.has(cell.cellId) ? { ...cell, state: 0 } : cell),
    orders: workshop.orders.filter(order => !order.reqs?.some(req => types.has(req.pieceCfgId))) };
}

function planWorkshopAction(state, recipes, options, now, pending) {
  const { stamina } = state;
  const workshop = isolateMerges(state.workshop, pending, recipes);
  if (!workshop) return null;
  const lastFree = workshop.lastFreeStaminaTime ?? 0;
  if (options.freeStamina && validCount(lastFree) && (!lastFree || day(lastFree) < day(now))) {
    return action('freeStamina', 'DualCombineBuyStaminaRequest', { isDailyFree: true }, '领取每日免费工坊体力',
      { kind: 'free', lastFree, day: day(now) }, 0, 'DualCombineBuyStaminaResponse');
  }
  if (!options.orders && !options.collectRewards) return null;
  const next = planWorkshop(workshop, recipes, { stamina, now, doOrders: options.orders, collectRewards: options.collectRewards });
  if (!next) return null;
  const name = id => recipes.pieces.get(id)?.name ?? id;
  switch (next.kind) {
    case 'submit': {
      const counts = workshopBoardCounts(workshop.cells);
      const before = [...next.needs].map(([id, count]) => [id, counts.get(id), count]);
      const { slot, orderId, expireTs = 0 } = next.order;
      const items = [...next.needs].map(([id, count]) => name(id) + '×' + count).join('、');
      return action('orders', 'DualCombineSubmitOrderRequest', { slot }, '提交家园工坊订单（' + items + '）',
        { kind: 'submit', slot, orderId, expireTs, before });
    }
    case 'merge':
      return action(next.reward ? 'collectRewards' : 'orders', 'DualCombineMoveRequest',
        { fromCellId: next.from.cellId, toCellId: next.to.cellId },
        '合成 ' + name(next.resultId) + (next.freeSpace ? '（腾出空位）' : ''),
        { kind: 'merge', from: next.from.cellId, to: next.to.cellId, fromUid: next.from.piece.uid,
          toUid: next.to.piece.uid, resultId: next.resultId }, 0, 'DualCombineMoveResponse');
    case 'produce':
      return action(next.reward ? 'collectRewards' : 'orders', 'DualCombineProduceRequest', { cellId: next.cell.cellId },
        '用 ' + name(next.cell.piece.pieceCfgId) + ' 生产（' + next.supplier.cost + ' 体力）',
        { kind: 'produce', cellId: next.cell.cellId, uid: next.cell.piece.uid, left: next.cell.piece.produceLeft ?? 0,
          finite: next.supplier.count > 0, before: workshop.cells.flatMap(cell => cell.piece?.pieceCfgId ? [cell.piece.uid] : []),
          outputs: next.supplier.drops.map(drop => drop.pieceId) }, next.supplier.cost, 'DualCombineProduceResponse');
    case 'use':
      return action('collectRewards', 'DualCombineUsePieceRequest', { cellId: next.cell.cellId },
        '领取满级' + name(next.cell.piece.pieceCfgId),
        { kind: 'use', cellId: next.cell.cellId, uid: next.cell.piece.uid }, 0, 'DualCombineUsePieceResponse');
    case 'retrieve':
      return action(next.reward ? 'collectRewards' : 'orders', 'DualCombineTakeFromWarehouseRequest', { pieceUid: next.piece.uid },
        '从工坊仓库取出 ' + name(next.piece.pieceCfgId), { kind: 'retrieve', uid: next.piece.uid }, 0, 'DualCombineTakeFromWarehouseResponse');
    case 'store':
      return action(next.reward ? 'collectRewards' : 'orders', 'DualCombinePutToWarehouseRequest', { cellId: next.cell.cellId },
        '将 ' + name(next.cell.piece.pieceCfgId) + ' 暂存工坊仓库',
        { kind: 'store', cellId: next.cell.cellId, uid: next.cell.piece.uid }, 0, 'DualCombinePutToWarehouseResponse');
    case 'chest':
      return action(next.reward ? 'collectRewards' : 'orders', 'DualCombineTakeFromChestRequest', {}, '取出工坊奖励区棋子',
        { kind: 'chest', before: workshop.chestCount });
  }
  return null;
}

function levelPrerequisites(next, state, player) {
  if (!next || !validCount(next.cost) || !(player.level >= next.playerLevel)) return false;
  if (next.desc1 && !(player.mainlineStage - 1 >= next.levelProgress)) return false;
  if (next.desc3 && !(state.home.feat >= next.totalScore)) return false;
  if (next.desc2) {
    const [amount, minStar] = next.heroStar ?? [];
    if (!validCount(amount) || !validCount(minStar)
      || (state.heroes?.filter(hero => hero.star >= minStar).length ?? 0) < amount) return false;
  }
  return true;
}

function placementFor(furniture, floors, shapes) {
  const isSkin = ['地面', '墙面'].includes(furniture.type);
  const floor = isSkin ? floors.find(row => !row.ornaments.some(orna => shapes.get(orna.ornaId)?.type === furniture.type))
    : floors[0];
  if (!floor) return null;
  // Room-relative centers from the client, with skins using the zero position.
  // The client permits overlapping furniture of the same kind.
  const ground = ['地面摆件', '地毯'].includes(furniture.type);
  const [x, y] = isSkin ? [0, 0] : ground ? [628, 65] : [530, 345];
  return { ornaId: furniture.id, floor: floor.id, pos: (x & 65535) << 16 | (y & 65535), fromFloor: 0 };
}

function planFurniture(state, config, readyFloors, capacity, spendable) {
  const { home, items, shop } = state;
  if (home.orna.length >= capacity || !readyFloors.length) return null;
  const floors = readyFloors.map(id => ({ id, ornaments: home.orna.filter(orna => orna.floor === id) }))
    .sort((a, b) => a.ornaments.length - b.ornaments.length || a.id - b.id);
  const furniture = rows(config, 'HomelandFurnitureCfg');
  const shapes = new Map(furniture.map(cfg => [cfg.id, cfg]));
  const placed = new Map();
  for (const orna of home.orna) placed.set(orna.ornaId, (placed.get(orna.ornaId) ?? 0) + 1);
  const available = furniture.filter(cfg => (items.get(cfg.furnitureId) ?? 0) > (placed.get(cfg.id) ?? 0));
  for (const cfg of available) {
    const position = placementFor(cfg, floors, shapes);
    if (position) return action('furniture', 'HomelandPutRequest', position, '摆放 ' + cfg.name,
      { kind: 'place', ...position, before: home.orna.map(ornaKey) }, 0, 'HomelandPutResponse');
  }

  const configById = new Map(rows(config, 'HomelandShopCfg').map(row => [row.id, row]));
  const furnitureByItem = new Map(furniture.map(cfg => [cfg.furnitureId, cfg]));
  const candidates = shop.flatMap(product => {
    const offer = configById.get(product.id);
    const cfg = furnitureByItem.get(offer?.furnitureId);
    const cost = offer?.price?.[1];
    if (!cfg || !validCount(cost) || offer.price[0] !== COIN || cost > spendable
      || home.level < Math.max(offer.unlockLevel ?? 0, product.homelandLv ?? 0)
      || !validCount(product.buyTimes ?? 0)
      || (product.asset && product.asset.id !== offer.furnitureId)
      || (product.price && (product.price.id !== COIN || product.price.num !== cost))
      || (product.limitBuyTimes > 0 && (product.buyTimes ?? 0) >= product.limitBuyTimes)
      || (offer.limitCount > 0 && (product.buyTimes ?? 0) >= offer.limitCount)
      || !placementFor(cfg, floors, shapes)) return [];
    return [{ product, offer, cfg, cost }];
  }).sort((a, b) => a.cost - b.cost || a.offer.sortId - b.offer.sortId || a.product.id - b.product.id);
  const next = candidates[0];
  if (!next) return null;
  return action('furniture', 'HomelandShopBuyRequest', { id: next.product.id, num: 1 },
    '购买 ' + next.cfg.name + '（' + next.cost + ' 家园币）',
    { kind: 'buy', id: next.product.id, item: next.cfg.furnitureId, count: items.get(next.cfg.furnitureId) ?? 0,
      buyTimes: next.product.buyTimes ?? 0, balanceBefore: state.coins, cost: next.cost }, next.cost);
}

export function planHomeland(state, config, player, options) {
  const { home, coins } = state;
  const levels = rows(config, 'HomelandLevelCfg');
  const current = levels.find(cfg => cfg.level === home.level);
  const floorConfigs = rows(config, 'HomelandFloorCfg');
  const completed = new Set(home.task ?? []);
  const openedFloors = floorConfigs.filter(row => row.floor <= home.floor && row.unlockLevel <= home.level)
    .map(row => ({ floor: row.floor, remaining: Array.isArray(row.taskIds) ? row.taskIds.filter(id => !completed.has(id)) : null }))
    .sort((a, b) => a.floor - b.floor);
  const unfinishedFloor = options.upgradeHome && openedFloors.find(row => row.remaining?.length > 0);
  const cleaning = unfinishedFloor && rows(config, 'HomelandCleanTaskCfg').find(row => row.id === unfinishedFloor.remaining[0]);
  const spendable = coins - (options.coinReserve ?? 0);
  const cleaningCost = cleaning?.cost?.[0] === COIN && validCount(cleaning.cost[1]) ? cleaning.cost[1] : null;
  if (cleaningCost !== null && spendable >= cleaningCost) {
    return action('upgradeHome', 'HomelandFinishTaskRequest', { taskId: cleaning.id },
      '家园第 ' + unfinishedFloor.floor + ' 层基础装修（' + cleaningCost + ' 家园币）',
      { kind: 'renovate', floor: unfinishedFloor.floor, taskId: cleaning.id }, cleaningCost);
  }
  const nextFloor = options.upgradeHome && floorConfigs.find(row => row.floor === home.floor + 1);
  if (nextFloor && home.level >= nextFloor.unlockLevel) {
    return action('upgradeHome', 'HomelandUnlockRequest', { floor: nextFloor.floor }, '开放家园第 ' + nextFloor.floor + ' 层',
      { kind: 'floor', level: nextFloor.floor });
  }
  const next = options.upgradeHome ? levels.find(cfg => cfg.level === home.level + 1) : null;
  if (levelPrerequisites(next, state, player) && state.totalCoinsSpent >= next.cost) {
    return action('upgradeHome', 'HomelandLevelUpRequest', {}, '家园升级至 ' + next.level + ' 级',
      { kind: 'level', before: home.level });
  }
  const available = spendable - (cleaningCost ?? 0);
  if (options.upgradeTech) {
    const techLevel = home.techLevel ?? 0;
    const tech = rows(config, 'HomelandTechCfg').find(cfg => cfg.level === techLevel + 1);
    const cost = tech?.unlockCost?.[1];
    if (tech && tech.homelandLevel <= home.level && tech.unlockCost?.[0] === COIN && validCount(cost) && available >= cost) {
      return action('upgradeTech', 'HomelandTechUpRequest', {}, '升级家园科技 ' + tech.name + ' 至第 ' + tech.level + ' 项',
        { kind: 'tech', before: techLevel }, cost);
    }
  }
  if (options.furniture && validCount(current?.capacity) && Array.isArray(state.shop)) {
    const readyFloors = openedFloors.filter(row => row.remaining?.length === 0).map(row => row.floor);
    return planFurniture(state, config, readyFloors, Math.floor(current.capacity / 100), available);
  }
  return null;
}

const workshopOperations = new Set(['free', 'submit', 'merge', 'produce', 'use', 'retrieve', 'store', 'chest']);

function proofConfirmed(proof, state) {
  const { home, items, shop, workshop } = state;
  switch (proof.kind) {
    case 'free': return workshop.lastFreeStaminaTime > proof.lastFree && day(workshop.lastFreeStaminaTime) >= proof.day;
    case 'submit': {
      if (workshop.orders.some(order => isSameOrder(order, proof))) return false;
      const counts = workshopBoardCounts(workshop.cells);
      return proof.before.every(([id, before, spent]) => (counts.get(id) ?? 0) <= before - spent);
    }
    case 'merge': {
      const source = workshop.cells.filter(cell => cell.cellId === proof.from);
      const target = workshop.cells.filter(cell => cell.cellId === proof.to);
      return source.length === 1 && target.length === 1 && proof.from !== proof.to
        && target[0].piece?.pieceCfgId === proof.resultId && source[0].piece?.uid !== proof.fromUid;
    }
    case 'produce': {
      const generator = boardPiece(workshop, proof.cellId);
      return (!proof.finite || generator?.uid !== proof.uid || generator.produceLeft < proof.left)
        && workshop.cells.some(cell => cell.piece && !proof.before.includes(cell.piece.uid) && proof.outputs.includes(cell.piece.pieceCfgId));
    }
    case 'use': return boardPiece(workshop, proof.cellId)?.uid !== proof.uid;
    case 'retrieve': return workshop.cells.some(cell => cell.piece?.uid === proof.uid)
      && !workshop.warehouse?.pieces?.some(piece => piece.uid === proof.uid);
    case 'store': return boardPiece(workshop, proof.cellId)?.uid !== proof.uid
      && !!workshop.warehouse?.pieces?.some(piece => piece.uid === proof.uid);
    case 'chest': return (workshop.chestCount ?? 0) < proof.before;
    case 'level': return home.level > proof.before;
    case 'floor': return home.floor >= proof.level;
    case 'renovate': return home.floor >= proof.floor && home.task.includes(proof.taskId);
    case 'tech': return home.techLevel > proof.before;
    case 'place': return home.orna.some(orna => orna.ornaId === proof.ornaId && orna.floor === proof.floor
      && orna.pos === proof.pos && !proof.before.includes(ornaKey(orna)));
    case 'buy': return (items.get(proof.item) ?? 0) > proof.count
      && (shop.some(product => product.id === proof.id && product.buyTimes > proof.buyTimes)
        || proof.cost > 0 && (validCount(proof.balanceBefore) ? state.coins <= proof.balanceBefore - proof.cost
          : validCount(proof.coins) && state.totalCoinsSpent >= proof.coins + proof.cost)); // Older tickets recorded the counter.
    default: return false;
  }
}

function requireList(value, name) {
  if (!Array.isArray(value)) throw Error(name + '未完整同步');
  return value;
}

async function claimDailyChest(client, protocol, ledger, records, who, now, enabled, report) {
  const today = day(now());
  const prefix = 'homelandChest:' + who + ':';
  const key = prefix + today;
  const previous = records[key];
  if (previous?.confirmed || observedChestClaims.get(client) === key) return null;
  const type = protocol?.ShopType?.DUAL_COMBINE_SHOP;
  const label = '领取工坊商店每日免费宝箱';
  const request = 'BuyShopProductRequest';
  const canSend = () => enabled() && day(now()) === today;
  const products = async () => requireList(normalize(await client.request('ShopInfoRequest', { type }, 'ShopInfoResponse')).product, '工坊商店');
  const claimed = (offers, id) => day(now()) === today && offers.some(offer =>
    offer.id === id && offer.asset?.id === DAILY_CHEST && validCount(offer.buyTimes) && offer.buyTimes > 0);
  let ticket;
  try {
    if (!validCount(type) || !protocol.ShopInfoRequest || !protocol.ShopInfoResponse || !protocol[request]) {
      throw Error('当前客户端缺少工坊商店定义');
    }
    for (const [oldKey, entry] of Object.entries(records)) {
      if (oldKey.startsWith(prefix) && entry.confirmed && entry.details?.day < today) ledger.releaseCompletedKey(oldKey);
    }
    const offers = await products();
    if (previous) {
      if (claimed(offers, previous.details.id)) ledger.resolveKey(key, true);
      else report({ label, skipped: true, reason: '今日宝箱已发送领取，等待商店次数确认' });
      return null;
    }
    const box = offers.find(offer => offer.asset?.id === DAILY_CHEST && validCount(offer.asset.num) && offer.asset.num > 0
      && validCount(offer.id) && offer.id > 0 && (offer.price == null || offer.price.num === 0)
      && validCount(offer.buyTimes ?? 0) && validCount(offer.limitBuyTimes) && offer.limitBuyTimes > 0);
    if (!box || !canSend()) return null;
    if (box.buyTimes > 0) {
      observedChestClaims.set(client, key);
      return null;
    }
    ticket = ledger.reserve({}, {}, {}, { uniqueKey: key, details: { kind: 'homelandDailyChest', day: today, id: box.id } });
    await client.sendWatch(request, { type, id: box.id, num: 1 }, { beforeSend: canSend });
    if (!claimed(await products(), box.id)) throw Error('已发送，商店领取次数尚未确认');
    ledger.confirm(ticket);
    report({ label, ok: true });
    return { ok: true };
  } catch (error) {
    if (ticket && error.request === request && (error.notSent || error.prompt)) ledger.cancel(ticket);
    report({ label, ok: false, error: error.message });
    return ticket ? { ok: false } : null;
  }
}

export async function runHomelandAutomation(client, protocol, config, player, {
  getSettings, ledger, enabled = () => true, report = () => {}, maxSteps = 6,
} = {}) {
  if (!homelandEnabled(getSettings())) return false;
  const who = identity(player);
  if (!ledger || !who) throw Error('家园账号身份或消费账本未就绪');
  const canRun = () => enabled() && client.connected !== false && who === identity(player) && homelandEnabled(getSettings());
  const settings = () => getSettings().homeland;
  const now = () => Math.floor((Date.now() + (client.serverClockOffsetMs ?? 0)) / 1000);
  const modules = rows(config, 'ModuleOpenCfg');
  const openLevel = (modules.find(row => row.moduleId === '庇护所') ?? modules.find(row => row.moduleId === '家园'))?.playerLevel;
  if (!validCount(openLevel) || !validCount(player.level) || player.level < openLevel) {
    report({ label: '家园', skipped: true, reason: '家园尚未解锁或配置未同步' });
    return false;
  }

  const state = {};
  const read = async stem => {
    if (!protocol?.[stem + 'Request'] || !protocol?.[stem + 'Response']) throw Error('当前客户端缺少 ' + stem + ' 定义');
    return normalize(await client.request(stem + 'Request', {}, stem + 'Response'));
  };
  async function readWorkshop() {
    state.workshop = await read('DualCombineInfo');
    requireList(state.workshop.cells, '工坊棋盘');
    requireList(state.workshop.orders, '工坊订单');
    if (settings().orders) {
      const resources = requireList((await read('AllResource')).list, '资源余额');
      const value = resources.find(resource => resource.res === STAMINA)?.amount ?? 0;
      if (!validCount(value)) throw Error('工坊体力余额无效');
      state.stamina = value;
    } else state.stamina = 0;
  }
  async function readWallet() {
    const bag = requireList((await read('AllItem')).items, '道具库存');
    state.items = new Map();
    for (const { itemId, num } of bag) {
      const total = (state.items.get(itemId) ?? 0) + num;
      if (!validCount(num) || !validCount(total)) throw Error('道具库存数量无效');
      state.items.set(itemId, total);
    }
    state.coins = state.items.get(COIN) ?? 0;
  }
  async function readHome(needsShop) {
    state.home = await read('Homeland');
    requireList(state.home.orna, '家具放置清单');
    requireList(state.home.task, '楼层装修进度');
    if (!validCount(state.home.level) || !validCount(state.home.floor)) throw Error('家园等级或楼层无效');
    await readWallet();
    if (settings().upgradeHome || homePending.some(([, entry]) => entry.details.proof.kind === 'buy' && 'coins' in entry.details.proof)) {
      const counters = requireList((await read('CounterInfo')).counters, '家园累计消费');
      state.totalCoinsSpent = counters.find(counter => counter.type === SPENT_COIN_COUNTER)?.num ?? 0;
      if (!validCount(state.totalCoinsSpent)) throw Error('家园累计消费无效');
      if (settings().upgradeHome && !state.heroes && rows(config, 'HomelandLevelCfg').find(row => row.level === state.home.level + 1)?.desc2) {
        state.heroes = requireList((await read('AllHero')).heroes, '英雄星级');
      }
    }
    if (needsShop) {
      state.shop = requireList((await read('HomelandShop')).product, '家园商城');
    }
  }
  const records = ledger.keyRecords();
  const pending = Object.entries(records).filter(([, entry]) =>
    !entry.confirmed && entry.details?.kind === 'homelandAction' && entry.details.identity === who);
  const workshopEnabled = current => current.orders || current.freeStamina || current.collectRewards;
  const homeEnabled = current => current.upgradeTech || current.furniture || current.upgradeHome;
  const workshopPending = pending.filter(([, entry]) => workshopOperations.has(entry.details.proof.kind));
  const homePending = pending.filter(([, entry]) => !workshopOperations.has(entry.details.proof.kind));
  let workshopAvailable = workshopEnabled(settings()) || workshopPending.length > 0;
  let homeAvailable = homeEnabled(settings()) || homePending.length > 0;
  const needsShop = () => settings().furniture || homePending.some(([, entry]) => entry.details.proof.kind === 'buy');
  const canCollect = () => canRun() && settings().collectRewards;
  const dailyChest = maxSteps > 0 && canCollect()
    ? await claimDailyChest(client, protocol, ledger, records, who, now, canCollect, report) : null;
  if (workshopAvailable) {
    try { await readWorkshop(); }
    catch (error) { workshopAvailable = false; report({ label: '家园工坊读取', ok: false, error: error.message }); }
  }
  if (homeAvailable && canRun()) {
    try { await readHome(needsShop()); }
    catch (error) { homeAvailable = false; report({ label: '家园状态读取', ok: false, error: error.message }); }
  }
  const recipes = workshopAvailable ? workshopRecipes(config) : null;
  const isolated = [];
  for (const [key, entry] of pending) {
    const { proof, label } = entry.details;
    const available = workshopOperations.has(proof.kind) ? workshopAvailable : homeAvailable;
    if (available && proofConfirmed(proof, state)) {
      ledger.resolveKey(key, true);
      ledger.releaseCompletedKey(key);
      report({ label: label + ' · 上次操作已由状态回读确认', ok: true });
    } else if (available) {
      if (proof.kind === 'merge') {
        if (validCount(proof.fromUid) && validCount(proof.toUid)
          && !workshopHasUid(state.workshop, proof.fromUid)
          && !workshopHasUid(state.workshop, proof.toUid)) {
          ledger.resolveKey(key, true);
          ledger.releaseCompletedKey(key);
          report({ label: label + ' · 两枚原件均已离场，解除工坊阻塞', ok: true });
          continue;
        }
        isolated.push(proof);
        const safe = isolateMerges(state.workshop, isolated, recipes);
        if (!safe) workshopAvailable = false;
        report({ label, skipped: true, reason: '上次合成未确认，格 ' + proof.from + '→' + proof.to
          + (safe ? ' 两枚原件仍在，隔离原格，不重发' : ' 棋盘或配方不符，暂停工坊，不重发') });
        continue;
      }
      if (workshopOperations.has(proof.kind)) workshopAvailable = false;
      else homeAvailable = false;
      report({ label: entry.details.label, skipped: true, reason: '上一笔操作等待游戏状态确认' });
    }
  }

  let worked = dailyChest?.ok === true;
  let prioritizeHome = false;
  let walletChanged = false;
  for (let index = dailyChest ? 1 : 0; index < maxSteps && canRun(); index++) {
    if (walletChanged && homeAvailable) {
      try { await readWallet(); }
      catch (error) { homeAvailable = false; report({ label: '家园余额读取', ok: false, error: error.message }); }
      walletChanged = false;
    }
    const options = settings();
    const workshop = () => workshopAvailable && workshopEnabled(options) ? planWorkshopAction(state, recipes, options, now(), isolated) : null;
    const home = () => homeAvailable && homeEnabled(options) ? planHomeland(state, config, player, options) : null;
    const step = prioritizeHome ? home() ?? workshop() : workshop() ?? home();
    if (!step) break;
    const fromWorkshop = workshopOperations.has(step.proof.kind);
    prioritizeHome = fromWorkshop;
    if (!protocol?.[step.request] || step.response && !protocol[step.response]) throw Error('当前客户端缺少 ' + step.request + ' 定义');
    const key = 'homeland:' + createHash('sha256').update(JSON.stringify([who, step.proof])).digest('hex');
    const budget = step.cost ? { [fromWorkshop ? 'homelandStamina' : 'homelandCoins']: step.cost } : {};
    const canSend = () => canRun() && settings()[step.feature]
      && (fromWorkshop || !step.cost || state.coins - (settings().coinReserve ?? 0) >= step.cost)
      && (step.proof.kind !== 'submit' || !step.proof.expireTs || step.proof.expireTs > now() + 1);
    if (!canSend()) break;
    const ticket = ledger.reserve(budget, {}, {}, { uniqueKey: key,
      details: { kind: 'homelandAction', identity: who, proof: step.proof, label: step.label } });
    try {
      if (step.response) await client.request(step.request, step.body, step.response, undefined, { beforeSend: canSend });
      else await client.sendWatch(step.request, step.body, { beforeSend: canSend });
      if (fromWorkshop) await readWorkshop();
      else await readHome(needsShop() || step.proof.kind === 'buy');
      if (!proofConfirmed(step.proof, state)) throw Error('已发送，游戏状态暂未确认');
      ledger.confirm(ticket);
      ledger.releaseCompletedKey(key);
      worked = true;
      walletChanged = ['submit', 'use'].includes(step.proof.kind);
      report({ label: step.label, ok: true });
    } catch (error) {
      if (error.request === step.request && (error.notSent === true || error.prompt)) ledger.cancel(ticket);
      report({ label: step.label, ok: false, error: error.message });
      if (fromWorkshop) workshopAvailable = false;
      else homeAvailable = false;
    }
  }
  if (!worked && (homeAvailable || workshopAvailable)) {
    const nextLevel = rows(config, 'HomelandLevelCfg').find(row => row.level === state.home?.level + 1);
    const wallet = homeAvailable ? '，背包 ' + state.coins + ' 家园币，保留 ' + (settings().coinReserve ?? 0) : '';
    const progress = homeAvailable && settings().upgradeHome && nextLevel && validCount(state.totalCoinsSpent)
      ? '，下一级累计消费 ' + state.totalCoinsSpent + '/' + nextLevel.cost : '';
    report({ label: '家园', skipped: true, reason: '暂无满足条件的家园操作' + wallet + progress });
  }
  return worked;
}
