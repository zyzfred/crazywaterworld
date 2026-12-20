import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planWorkshop, workshopRecipes } from '../src/dual-combine.mjs';
import { planHomeland, runHomelandAutomation } from '../src/homeland.mjs';
import { createUsageLedger } from '../src/usage-ledger.mjs';

const now = 1796270400;
const chain = (group, prefix, max, type = '普通') => Array.from({ length: max }, (_, i) => ({
  pieceId: prefix + (i + 1), name: prefix + (i + 1), pieceGroup: group, level: i + 1, type,
  nextId: i + 1 < max ? prefix + (i + 2) : '',
}));
const glass = chain('玻璃', '玻璃', 5);
glass.at(-1).type = '生产器';
const tables = {
  DualCombinePieceCfg: [
    ...glass, ...chain('水', '水', 5), ...chain('纸', '纸', 5), ...chain('鱼皮', '鱼皮', 5),
    ...chain('体力', '体力瓶', 5, '可使用'), ...chain('金币', '金币', 5, '可使用'),
    { pieceId: '宝箱1', name: '宝箱', pieceGroup: '宝箱', level: 1, type: '生产器' },
    { pieceId: '塑料5', name: '打捞网', pieceGroup: '塑料', level: 5, type: '生产器' },
    { pieceId: '针4', name: '手轮', pieceGroup: '针', level: 4, type: '生产器', nextId: '针5' },
    { pieceId: '针5', name: '线团', pieceGroup: '针', level: 5, type: '生产器', nextId: '' },
  ],
  DualCombineProduceCfg: [
    { produceid: '玻璃5', libId: 'water', cost: 1, count: 12 },
    { produceid: '塑料5', libId: 'glass', cost: 1, count: 0 },
    { produceid: '宝箱1', libId: 'box', cost: 0, count: 5 },
  ],
  DualCombineProduceLibCfg: [
    { libId: 'water', pieceId: '水1', weight: 100 }, { libId: 'glass', pieceId: '玻璃1', weight: 100 },
    ...['金币1', '金币2', '体力瓶1', '体力瓶2'].map(pieceId => ({ libId: 'box', pieceId, weight: 20 })),
  ],
  ModuleOpenCfg: [{ moduleId: '家园', playerLevel: 20 }],
  HomelandLevelCfg: [
    { level: 1, capacity: 400, cost: 0, playerLevel: 20 },
    { level: 2, capacity: 500, cost: 100, playerLevel: 21, desc1: '闯关', levelProgress: 300 },
  ],
  HomelandFloorCfg: [{ floor: 1, unlockLevel: 1, taskIds: [1] }, { floor: 2, unlockLevel: 2, taskIds: [4, 5] }],
  HomelandCleanTaskCfg: [
    { id: 1, cost: ['家园币', 3] }, { id: 4, cost: ['家园币', 30] }, { id: 5, cost: ['家园币', 30] },
  ],
  HomelandTechCfg: [{ level: 1, name: '生命', unlockCost: ['家园币', 50], homelandLevel: 1 }],
  HomelandFurnitureCfg: [
    { id: 101, furnitureId: '椅子', name: '椅子', type: '地面摆件' },
    { id: 102, furnitureId: '挂画', name: '挂画', type: '墙饰' },
  ],
  HomelandShopCfg: [
    { id: 1, furnitureId: '椅子', unlockLevel: 1, limitCount: 1, price: ['家园币', 50], sortId: 1 },
    { id: 2, furnitureId: '挂画', unlockLevel: 1, limitCount: 1, price: ['家园币', 20], sortId: 2 },
  ],
};
const config = { tables: Object.fromEntries(Object.entries(tables).map(([name, data]) => [name, { data }])) };
const recipes = workshopRecipes(config);
let uid = 0;
const piece = (pieceCfgId, produceLeft = 0) => ({ pieceCfgId, uid: ++uid, produceLeft, produceCdTs: 0 });
const cell = (id, idOfPiece, state = 2) => ({ cellId: id, state, ...(idOfPiece ? { piece: piece(idOfPiece) } : {}) });
const order = (pieceCfgId, count = 1) => ({ slot: 0, orderId: 3, expireTs: 0, reqs: [{ pieceCfgId, count }] });
const board = (cells, orders = []) => ({ cells, orders, chestCount: 0, warehouse: { pieces: [], warehouseCap: 4 } });

{
  const costly = { ...order('纸5'), slot: 1, expireTs: now + 30 };
  const mixed = { ...order('水1'), slot: 0, reqs: [...order('水1').reqs, ...order('纸5').reqs] };
  const easy = { ...order('水2'), slot: 4 };
  const snapshot = board([cell(1, '纸5'), cell(2, '水1'), cell(3, '水1'), cell(4)], [mixed, costly, easy]);
  const plan = () => planWorkshop(snapshot, recipes, { stamina: 0, now });
  assert.equal(plan().resultId, '水2'); // Both higher-level orders could already be submitted.
  snapshot.cells[1].piece = piece('水2');
  delete snapshot.cells[2].piece;
  assert.equal(plan().order.slot, easy.slot);

  const two = { ...order('水2', 2), slot: 0, expireTs: now + 20 };
  const timed = { ...easy, slot: 6, expireTs: now + 90 };
  snapshot.orders = [two, easy, timed];
  snapshot.cells[2].piece = piece('水2');
  assert.equal(plan().order.slot, timed.slot);
  timed.expireTs = now;
  assert.equal(plan().order.slot, easy.slot);
  snapshot.orders = [costly, { ...order('鱼皮2'), slot: 2 }];
  assert.equal(plan().order.slot, costly.slot); // The lower-level order has no actionable supply.
  console.log('通过：交付和生产按订单最高需求等级、等价一级件数和到期时间排序，低级订单暂时做不了时继续处理可行订单');
}

{
  const snapshot = board([cell(1, '玻璃4'), cell(2, '玻璃4', 1), cell(3, '塑料5'),
    ...Array.from({ length: 12 }, (_, i) => cell(i + 4))], [order('水5')]);
  let stamina = 50, waterProduced = 0, glassProduced = 0, filtersBuilt = 0, result;
  for (let step = 0; step < 100; step++) {
    result = planWorkshop(snapshot, recipes, { stamina, now });
    assert(result, '存在生成器和足够体力时应可继续规划');
    if (result.kind === 'submit') break;
    if (result.kind === 'merge') {
      if (result.resultId === '玻璃5') filtersBuilt++;
      delete result.from.piece;
      result.to.state = 2;
      result.to.piece = piece(result.resultId, result.resultId === '玻璃5' ? 12 : 0);
    } else {
      assert.equal(result.kind, 'produce');
      const product = result.supplier.drops[0].pieceId;
      const slot = snapshot.cells.find(cell => cell.state === 2 && !cell.piece);
      assert(slot);
      stamina -= result.supplier.cost;
      slot.piece = piece(product);
      if (product === '水1') {
        waterProduced++;
        if (--result.cell.piece.produceLeft === 0) delete result.cell.piece;
      } else glassProduced++;
    }
  }
  assert.equal(result?.kind, 'submit');
  assert.equal(waterProduced, 16);
  assert.equal(glassProduced, 16);
  assert.equal(filtersBuilt, 2);
  assert.equal(stamina, 18);
  console.log('通过：16 个一级水合成五级水，过滤器耗尽后消耗 16 个一级玻璃补做');
}

{
  const first = cell(1, '体力瓶4'), second = cell(2, '体力瓶4');
  const snapshot = board([first, second, cell(3, '金币4'), cell(4, '金币5')]);
  const start = planWorkshop(snapshot, recipes, { stamina: 0, now, doOrders: false });
  assert.equal(start.kind, 'use');
  assert.equal(start.cell.piece.pieceCfgId, '金币5');
  delete start.cell.piece;
  const merge = planWorkshop(snapshot, recipes, { stamina: 0, now, doOrders: false });
  assert.equal(merge.resultId, '体力瓶5');
  assert.equal(merge.reward, true);
  delete first.piece;
  second.piece = piece('体力瓶5');
  assert.equal(planWorkshop(snapshot, recipes, { stamina: 0, now, doOrders: false }).cell.piece.pieceCfgId, '体力瓶5');
  delete second.piece;
  assert.equal(planWorkshop(snapshot, recipes, { stamina: 0, now, doOrders: false }), null);
  console.log('通过：家园币与体力药水仅领取最高等级，低级棋子继续合成');
}

{
  const snapshot = board([cell(1, '纸1'), cell(2, '纸1'), cell(3)]);
  snapshot.warehouse.pieces = [piece('宝箱1', 5)];
  const plan = () => planWorkshop(snapshot, recipes, { stamina: 0, now, doOrders: false });
  assert.equal(plan().resultId, '纸2');
  assert.equal(plan().reward, true);
  snapshot.cells[0].piece = piece('纸2');
  delete snapshot.cells[1].piece;
  const retrieve = plan();
  assert.equal(retrieve.kind, 'retrieve');
  snapshot.cells[1].piece = snapshot.warehouse.pieces.pop();
  assert.equal(plan().kind, 'produce'); // One free square is enough to open a box.
  delete snapshot.cells[1].piece;
  snapshot.chestCount = 1;
  assert.equal(plan().kind, 'chest');
  assert.equal(planWorkshop(snapshot, recipes, { stamina: 0, now, doOrders: false, collectRewards: false }), null);
  const tight = board([cell(1, '金币1'), cell(2, '体力瓶1'), cell(3)]);
  tight.warehouse = { pieces: [piece('宝箱1', 5)], warehouseCap: 1 };
  const tightPlan = () => planWorkshop(tight, recipes, { stamina: 0, now, doOrders: false });
  assert.equal(tightPlan().kind, 'retrieve');
  tight.cells[2].piece = tight.warehouse.pieces.pop();
  const store = tightPlan();
  assert.equal(store.kind, 'store');
  tight.warehouse.pieces.push(store.cell.piece);
  delete store.cell.piece;
  assert.equal(tightPlan().kind, 'produce');
  console.log('通过：单开领奖可为仓库宝箱腾位、取奖励区棋子并使用最后一个空格开箱');
}

{
  // 棋盘被非需求副产物（粗纸/鱼皮）占满且仓库也满：优先合成腾位，优先解锁半锁格与低级棋子，腾位后继续推进订单。
  const fullWithOrder = {
    cells: [
      cell(1, '玻璃5'),
      cell(2, '纸3'), cell(3, '纸3'),
      cell(4, '纸1'), cell(5, '纸1'),
      cell(6, '鱼皮1'), cell(7, '鱼皮1', 1),
    ],
    orders: [order('水2')],
    chestCount: 0,
    warehouse: { pieces: [piece('纸4'), piece('纸5')], warehouseCap: 2 },
  };
  fullWithOrder.cells[0].piece.produceLeft = 5;
  const first = planWorkshop(fullWithOrder, recipes, { stamina: 10, now });
  assert.equal(first?.kind, 'merge');
  assert.equal(first.freeSpace, true);
  assert.equal(first.resultId, '鱼皮2');
  assert.equal(first.to.cellId, 7);

  // 解锁半锁格并腾出 1 空位后，再次占满（无半锁格）时优先合并低级纸1，且早于存仓。
  delete fullWithOrder.cells[5].piece;
  fullWithOrder.cells[6].state = 2;
  fullWithOrder.cells[6].piece = piece('鱼皮2');
  const produceNext = planWorkshop(fullWithOrder, recipes, { stamina: 10, now });
  assert.equal(produceNext?.kind, 'produce');

  fullWithOrder.cells[5].piece = piece('水1');
  fullWithOrder.warehouse.warehouseCap = 4; // 仓库有空位时也应先合成而不是占仓库
  const mergeBeforeStore = planWorkshop(fullWithOrder, recipes, { stamina: 10, now });
  assert.equal(mergeBeforeStore?.kind, 'merge');
  assert.equal(mergeBeforeStore.resultId, '纸2');

  // 无任何订单需求但棋盘已占满时，同样先合成副产物腾出空间；关闭订单开关则不触碰非奖励棋子。
  const noOrdersFull = board([cell(1, '纸1'), cell(2, '纸1'), cell(3, '玻璃5')]);
  const freeNoOrder = planWorkshop(noOrdersFull, recipes, { stamina: 0, now, doOrders: true });
  assert.equal(freeNoOrder?.kind, 'merge');
  assert.equal(freeNoOrder.resultId, '纸2');
  assert.equal(planWorkshop(noOrdersFull, recipes, { stamina: 0, now, doOrders: false }), null);

  // 保护当前订单精确库存：有仓库空位时先暂存无关单子而不拆掉订单所需棋子；若棋盘与仓库全满仅剩该对则打破死锁。
  const orderProtected = {
    cells: [cell(1, '水3'), cell(2, '水3'), cell(3, '纸1'), cell(4, '塑料5')],
    orders: [{ slot: 0, orderId: 9, expireTs: 0, reqs: [{ pieceCfgId: '水3', count: 1 }, { pieceCfgId: '玻璃4', count: 1 }] }],
    chestCount: 0,
    warehouse: { pieces: [], warehouseCap: 2 },
  };
  const storeFirst = planWorkshop(orderProtected, recipes, { stamina: 10, now });
  assert.equal(storeFirst?.kind, 'store');
  assert.equal(storeFirst.cell.cellId, 3);

  orderProtected.warehouse = { pieces: [piece('纸5'), piece('鱼皮5')], warehouseCap: 2 };
  const breakDeadlock = planWorkshop(orderProtected, recipes, { stamina: 10, now });
  assert.equal(breakDeadlock?.kind, 'merge');
  assert.equal(breakDeadlock.resultId, '水4');

  // 仓库已满且仅剩 1 空位无法推进时，取出可与棋盘配对的非生产器棋子并在下一步合成释放仓库格，不死循环。
  const bagMatch = {
    cells: [cell(1, '纸1'), cell(2)],
    orders: [order('水5')],
    chestCount: 0,
    warehouse: { pieces: [piece('纸1'), piece('鱼皮5')], warehouseCap: 2 },
  };
  const step1 = planWorkshop(bagMatch, recipes, { stamina: 0, now });
  assert.equal(step1?.kind, 'retrieve');
  assert.equal(step1.piece.pieceCfgId, '纸1');
  bagMatch.warehouse.pieces.shift();
  bagMatch.cells[1].piece = step1.piece;
  const step2 = planWorkshop(bagMatch, recipes, { stamina: 0, now });
  assert.equal(step2?.kind, 'merge');
  assert.equal(step2.resultId, '纸2');
  delete bagMatch.cells[0].piece;
  bagMatch.cells[1].piece = piece('纸2');
  assert.equal(planWorkshop(bagMatch, recipes, { stamina: 0, now }), null);

  // 仅剩一对可升级生产器且棋盘/仓库全满时，合并生产器打破死锁。
  const genDeadlock = {
    cells: [cell(1, '针4'), cell(2, '针4')],
    orders: [order('水5')],
    chestCount: 0,
    warehouse: { pieces: [piece('纸5')], warehouseCap: 1 },
  };
  const genMerge = planWorkshop(genDeadlock, recipes, { stamina: 0, now });
  assert.equal(genMerge?.kind, 'merge');
  assert.equal(genMerge.resultId, '针5');

  // 棋盘全满且所有非生产器棋子都属于某个订单链（无同级可合），仓库有空位时暂存次要订单链棋子以解锁首单生产。
  const multiChainFull = {
    cells: [cell(1, '玻璃5'), cell(2, '水1'), cell(3, '纸2')],
    orders: [order('水2'), { ...order('纸4'), slot: 1 }],
    chestCount: 0,
    warehouse: { pieces: [], warehouseCap: 2 },
  };
  multiChainFull.cells[0].piece.produceLeft = 5;
  const storeSecondary = planWorkshop(multiChainFull, recipes, { stamina: 10, now });
  assert.equal(storeSecondary?.kind, 'store');
  assert.equal(storeSecondary.cell.piece.pieceCfgId, '纸2');
  multiChainFull.warehouse.pieces.push(storeSecondary.cell.piece);
  delete multiChainFull.cells[2].piece;
  const producePrimary = planWorkshop(multiChainFull, recipes, { stamina: 10, now });
  assert.equal(producePrimary?.kind, 'produce');
  assert.equal(producePrimary.cell.piece.pieceCfgId, '玻璃5');
  console.log('通过：棋盘占满时无论有无需求均优先合成副产物腾出空间，避免仓库占满或停机死锁');
}

const player = { playerId: 35, worldId: 2, level: 30, mainlineStage: 301 };
const home = { level: 1, techLevel: 0, floor: 1, task: [1], orna: [] };
const shop = [{ id: 1, buyTimes: 0, limitBuyTimes: 1 }, { id: 2, buyTimes: 0, limitBuyTimes: 1 }];
{
  const state = { home, shop, coins: 100, totalCoinsSpent: 100, items: new Map() };
  const options = { upgradeHome: true, upgradeTech: true, furniture: true };
  const level = planHomeland({ ...state, coins: 0 }, config, player, { ...options, coinReserve: 100 });
  assert.equal(level.request, 'HomelandLevelUpRequest');
  assert.equal(level.cost, 0);
  assert.equal(planHomeland(state, config, player, { upgradeTech: true }).request, 'HomelandTechUpRequest');
  assert.equal(planHomeland(state, config, player, { furniture: true }).body.id, 2);
  assert.equal(planHomeland({ ...state, home: { ...home, level: 2 } }, config, player, { upgradeHome: true }).body.floor, 2);
  state.coins = 603;
  state.totalCoinsSpent = 0;
  assert.equal(planHomeland(state, config, player, options).request, 'HomelandTechUpRequest');
  assert.equal(planHomeland(state, config, player, { ...options, coinReserve: 600 }), null);
  assert.equal(planHomeland(state, config, { ...player, mainlineStage: 300 }, { upgradeHome: true, upgradeTech: true }).request, 'HomelandTechUpRequest');
  state.items.set('挂画', 1);
  const placement = planHomeland(state, config, player, { furniture: true });
  assert.deepEqual(placement.body, { ornaId: 102, floor: 1, fromFloor: 0, pos: (530 << 16) | 345 });
  console.log('通过：家园等级与科技顺序、下一层开放、家具限购和低价优先');
}
{
  const twoFloors = { ...home, level: 2, floor: 2, task: [1, 4], orna: [{ ornaId: 101, floor: 1, index: 1 }] };
  const state = { home: twoFloors, shop, coins: 35, items: new Map([['椅子', 1], ['挂画', 1]]) };
  assert.equal(planHomeland(state, config, player, { furniture: true }).body.floor, 1);
  assert.deepEqual(planHomeland(state, config, player, { upgradeHome: true }).body, { taskId: 5 });
  state.items.delete('挂画');
  assert.equal(planHomeland(state, config, player, { upgradeHome: true, furniture: true, coinReserve: 10 }), null);
  twoFloors.task = [4];
  assert.equal(planHomeland(state, config, player, { furniture: true }), null);
  state.items.set('挂画', 1);
  assert.equal(planHomeland(state, config, player, { furniture: true }), null);
  twoFloors.task = [1, 4, 5];
  assert.equal(planHomeland(state, config, player, { furniture: true }).body.floor, 2);
  console.log('通过：楼层须完成全部基础装修才可摆设，装修费用遵守家园币保留量');
}

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-homeland-'));
try {
  {
    const ledger = createUsageLedger('pending-merge', { file: path.join(temporary, 'pending.json') });
    const view = board([cell(204, '水1'), cell(206, '水1'), cell(305, '纸1'), cell(306, '纸1'), cell(307)],
      [order('水2'), { ...order('纸2'), slot: 2 }]);
    const proof = { kind: 'merge', from: 204, to: 206, fromUid: view.cells[0].piece.uid,
      toUid: view.cells[1].piece.uid, resultId: '水2' };
    ledger.reserve({}, {}, {}, { uniqueKey: 'old', details: { kind: 'homelandAction', identity: '2:35', label: '旧合成', proof } });
    const events = [], writes = [];
    const client = { connected: true, async request(name, body) {
      if (name === 'DualCombineInfoRequest') return structuredClone(view);
      if (name === 'AllResourceRequest') return { list: [] };
      writes.push(body);
      assert.equal(name, 'DualCombineMoveRequest');
      assert.deepEqual(body, { fromCellId: 305, toCellId: 306 });
      delete view.cells[2].piece;
      view.cells[3].piece = piece('纸2');
      return {};
    } };
    const protocol = Object.fromEntries(['DualCombineInfo', 'DualCombineMove', 'AllResource']
      .flatMap(stem => ['Request', 'Response'].map(end => [stem + end, {}])));
    const updated = structuredClone(config);
    updated.tables.ModuleOpenCfg.data[0].moduleId = '庇护所';
    const run = () => runHomelandAutomation(client, protocol, updated, player, {
      ledger, maxSteps: 1, report: e => events.push(e), getSettings: () => ({ homeland: { enabled: true, orders: true } }),
    });
    await run();
    assert.equal(writes.length, 1);
    assert.equal(ledger.snapshot().uncertain, 1);
    assert.match(events[0].reason, /隔离原格/);
    view.orders = [order('水1')];
    await run();
    assert.equal(writes.length, 1);
    view.cells[0].piece = piece('纸1');
    view.orders = [order('纸2')];
    await run();
    assert.match(events.at(-1).reason, /暂停工坊/);
    assert.equal(ledger.snapshot().uncertain, 1);
    view.orders = [];
    delete view.cells[0].piece;
    view.cells[1].piece = piece('水2');
    await run();
    assert.equal(ledger.snapshot().uncertain, 0);
    assert(events.some(row => row.ok && /回读确认/.test(row.label)));

    // 两枚原件均已离场（例如人工合成并消耗了目标产物），无成本合成不再永久锁死工坊。
    const staleView = board([cell(204, '纸1'), cell(206, '纸1'), cell(207)], [order('纸2')]);
    const staleProof = { kind: 'merge', from: 204, to: 206, fromUid: 99001, toUid: 99002, resultId: '水2' };
    ledger.reserve({}, {}, {}, { uniqueKey: 'stale-merge', details: { kind: 'homelandAction', identity: '2:35', label: '旧长绳合成', proof: staleProof } });
    const staleEvents = [], staleWrites = [];
    const staleClient = { connected: true, async request(name, body) {
      if (name === 'DualCombineInfoRequest') return structuredClone(staleView);
      if (name === 'AllResourceRequest') return { list: [] };
      staleWrites.push(body);
      delete staleView.cells[0].piece;
      staleView.cells[1].piece = piece('纸2');
      return {};
    } };
    await runHomelandAutomation(staleClient, protocol, updated, player, {
      ledger, maxSteps: 1, report: e => staleEvents.push(e), getSettings: () => ({ homeland: { enabled: true, orders: true } }),
    });
    assert.equal(ledger.snapshot().uncertain, 0);
    assert(staleEvents.some(row => row.ok && /两枚原件均已离场/.test(row.label)));
    assert.equal(staleWrites.length, 1);
    console.log('通过：未决合成隔离原棋子与同类交单，其他合成可继续，原格变化不盲目恢复；两枚原件均离场时自动解除阻塞');
  }
  const ledger = createUsageLedger('offline-home', { file: path.join(temporary, 'ledger.json') });
  const snapshot = board([cell(1)]);
  snapshot.lastFreeStaminaTime = 0;
  const protocol = Object.fromEntries(['DualCombineInfoRequest', 'DualCombineInfoResponse',
    'DualCombineBuyStaminaRequest', 'DualCombineBuyStaminaResponse'].map(name => [name, {}]));
  let sent = 0;
  const client = { connected: true, async request(name, body) {
    if (name === 'DualCombineInfoRequest') return structuredClone(snapshot);
    assert.equal(name, 'DualCombineBuyStaminaRequest');
    assert.deepEqual(body, { isDailyFree: true });
    sent++;
    throw Error('网络超时，服务器可能已经收到');
  } };
  const options = { getSettings: () => ({ homeland: { enabled: true, freeStamina: true } }), ledger };
  await runHomelandAutomation(client, protocol, config, player, options);
  await runHomelandAutomation(client, protocol, config, player, options);
  assert.equal(sent, 1);
  assert.equal(ledger.snapshot().uncertain, 1);
  snapshot.lastFreeStaminaTime = Math.floor(Date.now() / 1000);
  await runHomelandAutomation(client, protocol, config, player, options);
  assert.equal(sent, 1);
  assert.equal(ledger.snapshot().uncertain, 0);
  console.log('通过：每日免费体力回执超时后等待读回确认，避免重复领取');

  const chestLedger = createUsageLedger('offline-daily-box', { file: path.join(temporary, 'ledger.json') });
  const chestProtocol = { ShopType: { DUAL_COMBINE_SHOP: 15 }, ...Object.fromEntries([
    'DualCombineInfoRequest', 'DualCombineInfoResponse', 'ShopInfoRequest', 'ShopInfoResponse', 'BuyShopProductRequest',
    'DualCombineTakeFromChestRequest', 'DualCombineMoveRequest', 'DualCombineMoveResponse',
    'DualCombineProduceRequest', 'DualCombineProduceResponse', 'DualCombineUsePieceRequest', 'DualCombineUsePieceResponse',
    'HomelandRequest', 'HomelandResponse', 'AllItemRequest', 'AllItemResponse', 'HomelandTechUpRequest',
  ].map(name => [name, {}])) };
  const freeBox = { id: 3, asset: { id: '宝箱1', num: 1 }, limitBuyTimes: 1, buyTimes: 0 };
  const offers = [
    { ...freeBox, id: 1, asset: { id: '存钱罐1', num: 1 }, price: { id: 'RUBY', num: 50 } },
    { ...freeBox, id: 2, price: { id: 'RUBY', num: 1 } },
    { ...freeBox, id: 4, price: { id: 'RUBY' } },
    freeBox,
  ];
  const drops = ['金币1', '体力瓶2', '金币2', '体力瓶1', '金币1'];
  const chestBoard = board(['金币1', '金币2', '金币3', '金币4', '体力瓶2', '体力瓶3', '体力瓶4',
    null, null, null, null, null].map((id, i) => cell(i + 1, id)));
  const emptyCell = () => chestBoard.cells.find(c => !c.piece);
  const used = [], chestWrites = [];
  let cash = 0, energy = 0, techLevel = 0, shopReads = 0;
  const chestClient = {
    connected: true,
    async request(name, body) {
      switch (name) {
        case 'ShopInfoRequest':
          assert.deepEqual(body, { type: 15 });
          shopReads++;
          return { product: structuredClone(offers) };
        case 'DualCombineInfoRequest': return structuredClone(chestBoard);
        case 'HomelandRequest': return { ...structuredClone(home), techLevel };
        case 'AllItemRequest': return { items: [{ itemId: '家园币', num: cash }] };
        case 'DualCombineProduceRequest': {
          const box = chestBoard.cells.find(c => c.cellId === body.cellId);
          assert.equal(box.piece.pieceCfgId, '宝箱1');
          emptyCell().piece = piece(drops.shift());
          if (--box.piece.produceLeft === 0) delete box.piece;
          return {};
        }
        case 'DualCombineMoveRequest': {
          const from = chestBoard.cells.find(c => c.cellId === body.fromCellId);
          const to = chestBoard.cells.find(c => c.cellId === body.toCellId);
          assert.equal(from.piece.pieceCfgId, to.piece.pieceCfgId);
          to.piece = piece(recipes.pieces.get(to.piece.pieceCfgId).nextId);
          delete from.piece;
          return {};
        }
        case 'DualCombineUsePieceRequest': {
          const c = chestBoard.cells.find(c => c.cellId === body.cellId);
          used.push(c.piece.pieceCfgId);
          if (c.piece.pieceCfgId === '金币5') cash += 62;
          else if (c.piece.pieceCfgId === '体力瓶5') energy += 100;
          else assert.fail('提前使用了低级奖励');
          delete c.piece;
          return {};
        }
        default: assert.fail(name);
      }
    },
    async sendWatch(name, body, guard) {
      assert(guard.beforeSend());
      chestWrites.push(name);
      switch (name) {
        case 'BuyShopProductRequest':
          assert.deepEqual(body, { type: 15, id: freeBox.id, num: 1 });
          assert.equal(freeBox.buyTimes++, 0);
          chestBoard.chestCount = 1;
          break;
        case 'DualCombineTakeFromChestRequest':
          assert.equal(chestBoard.chestCount, 1);
          delete chestBoard.chestCount; // A zero count may be omitted by protobuf.
          emptyCell().piece = piece('宝箱1', 5);
          break;
        case 'HomelandTechUpRequest':
          assert.equal(cash, 62);
          cash -= 50;
          techLevel++;
          break;
        default: assert.fail(name);
      }
    },
  };
  const chestOptions = { getSettings: () => ({ homeland: { enabled: true, collectRewards: true, upgradeTech: true } }),
    ledger: chestLedger };
  for (let batch = 0; batch < 6; batch++) {
    if (!await runHomelandAutomation(chestClient, chestProtocol, config, player, chestOptions)) break;
  }
  assert.deepEqual(used.sort(), ['体力瓶5', '金币5'].sort());
  assert.deepEqual(chestWrites, ['BuyShopProductRequest', 'DualCombineTakeFromChestRequest', 'HomelandTechUpRequest']);
  assert.equal(cash, 12);
  assert.equal(energy, 100);
  assert.equal(drops.length, 0);
  assert.equal(shopReads, 2);
  assert.equal(chestLedger.confirmedCounters().homelandCoins, 50);
  assert.equal(chestLedger.snapshot().uncertain, 0);
  console.log('通过：关闭订单仍可领每日免费箱、取箱、开尽五次，合到满级后获得 62 币和 100 体力，新入账的币可用于科技');

  const retryLedger = createUsageLedger('offline-box-recovery', { file: path.join(temporary, 'ledger.json') });
  let attempts = 0, claimedTimes = 0, price = 3, collect = true, pauseOnRead = false;
  const retryOptions = { getSettings: () => ({ homeland: { enabled: true, collectRewards: collect, freeStamina: false } }),
    ledger: retryLedger };
  const retryClient = {
    connected: true,
    async request(name) {
      if (name === 'DualCombineInfoRequest') return board([]);
      assert.equal(name, 'ShopInfoRequest');
      if (pauseOnRead) collect = false;
      return { product: [{ ...freeBox, price: { id: 'RUBY', num: price }, buyTimes: claimedTimes }] };
    },
    async sendWatch(name, body, guard) {
      assert.equal(name, 'BuyShopProductRequest');
      assert(guard.beforeSend());
      assert.equal(price, 0);
      if (++attempts === 1) throw Error('领取回执超时');
      claimedTimes++;
    },
  };
  const retry = () => runHomelandAutomation(retryClient, chestProtocol, config, player, retryOptions);
  await retry(); // Only a paid box is shown.
  price = 0;
  pauseOnRead = true;
  await retry();
  assert.equal(attempts, 0);
  pauseOnRead = false;
  collect = true;
  await retry();
  await retry();
  assert.equal(attempts, 1);
  assert.equal(retryLedger.snapshot().uncertain, 1);
  claimedTimes = 1;
  await retry();
  assert.equal(retryLedger.snapshot().uncertain, 0);
  retryClient.serverClockOffsetMs = 86400_000;
  await retry(); // Already collected manually on the new day.
  assert.equal(attempts, 1);
  retryClient.serverClockOffsetMs += 86400_000;
  claimedTimes = 0;
  await retry();
  assert.equal(attempts, 2);
  assert.equal(retryLedger.snapshot().uncertain, 0);
  console.log('通过：付费、已领或关闭开关时跳过；超时按商店次数核实，服务端换日后领取新一天的免费箱');

  const furnitureLedger = createUsageLedger('offline-furniture', { file: path.join(temporary, 'ledger.json') });
  const furnitureProtocol = Object.fromEntries(['HomelandRequest', 'HomelandResponse', 'CounterInfoRequest',
    'CounterInfoResponse', 'AllItemRequest', 'AllItemResponse', 'HomelandShopRequest', 'HomelandShopResponse',
    'HomelandFinishTaskRequest', 'HomelandShopBuyRequest', 'HomelandPutRequest', 'HomelandPutResponse'].map(name => [name, {}]));
  const levelLedger = createUsageLedger('offline-home-level', { file: path.join(temporary, 'ledger.json') });
  const levelHome = structuredClone(home);
  let balance = 603, totalSpent = 50;
  const levelActions = [];
  const levelClient = { connected: true,
    async request(name) {
      switch (name) {
        case 'HomelandRequest': return structuredClone(levelHome);
        case 'CounterInfoRequest': return { counters: [{ type: 'HOMELAND_COIN', num: totalSpent }] };
        case 'AllItemRequest': return { items: [{ itemId: '家园币', num: { low: balance, high: 0, unsigned: false } }] };
        default: assert.fail(name);
      }
    },
    async sendWatch(name) {
      levelActions.push(name);
      if (name === 'HomelandTechUpRequest') {
        balance -= 50;
        totalSpent += 50;
        levelHome.techLevel++;
      } else {
        assert.equal(name, 'HomelandLevelUpRequest');
        assert.equal(totalSpent, 100);
        levelHome.level++;
      }
    },
  };
  await runHomelandAutomation(levelClient, { ...furnitureProtocol, HomelandTechUpRequest: {}, HomelandLevelUpRequest: {} }, config, player, {
    getSettings: () => ({ homeland: { enabled: true, upgradeHome: true, upgradeTech: true, coinReserve: 553 } }),
    ledger: levelLedger, maxSteps: 2,
  });
  assert.deepEqual(levelActions, ['HomelandTechUpRequest', 'HomelandLevelUpRequest']);
  assert.equal(balance, 553);
  assert.equal(levelLedger.confirmedCounters().homelandCoins, 50);
  console.log('通过：背包 603 币时先在保留量内消费，累计花费达标后免费升级，账本只记录实际消费');

  const liveHome = { ...structuredClone(home), level: 2, floor: 2,
    orna: [{ ornaId: 101, floor: 1, pos: 0, index: 1 }] };
  const liveShop = structuredClone(shop);
  const liveInventory = [{ itemId: '椅子', num: 1 }];
  const operations = [];
  let coins = 135;
  const furnitureClient = {
    connected: true,
    async request(name, body) {
      switch (name) {
        case 'HomelandRequest': return structuredClone(liveHome);
        case 'CounterInfoRequest': return { counters: [{ type: 'HOMELAND_COIN', num: 1500 }] };
        case 'AllItemRequest': return { items: [...structuredClone(liveInventory), { itemId: '家园币', num: coins }] };
        case 'HomelandShopRequest': return { product: structuredClone(liveShop) };
        case 'HomelandPutRequest': {
          assert.equal(body.ornaId, 102);
          assert.equal(body.floor, 2);
          assert.deepEqual(liveHome.task, [1, 4, 5]);
          operations.push(name);
          const orna = { ornaId: body.ornaId, floor: body.floor, pos: body.pos, index: 1 };
          liveHome.orna.push(orna);
          return { orna };
        }
        default: throw Error('意外请求 ' + name);
      }
    },
    async sendWatch(name, body) {
      if (name === 'HomelandFinishTaskRequest') {
        operations.push(name);
        if (body.taskId === 4) throw Error('装修回执超时');
        assert.deepEqual(body, { taskId: 5 });
        assert.deepEqual(liveHome.task, [1, 4]);
        liveHome.task.push(5);
        coins -= 30;
        return;
      }
      assert.equal(name, 'HomelandShopBuyRequest');
      assert.deepEqual(body, { id: 2, num: 1 });
      assert.deepEqual(liveHome.task, [1, 4, 5]);
      operations.push(name);
      liveShop[1].buyTimes++;
      coins -= 20;
      liveInventory.push({ itemId: '挂画', num: 1 });
    },
  };
  const furnitureOptions = {
    getSettings: () => ({ homeland: { enabled: true, upgradeHome: true, furniture: true, coinReserve: 10 } }),
    ledger: furnitureLedger,
  };
  assert.equal(await runHomelandAutomation(furnitureClient, furnitureProtocol, config, player, furnitureOptions), false);
  assert.equal(await runHomelandAutomation(furnitureClient, furnitureProtocol, config, player, furnitureOptions), false);
  assert.deepEqual(operations, ['HomelandFinishTaskRequest']);
  assert.equal(furnitureLedger.snapshot().uncertain, 1);
  liveHome.task.push(4);
  coins -= 30;
  const result = await runHomelandAutomation(furnitureClient, furnitureProtocol, config, player, furnitureOptions);
  assert.equal(result, true);
  assert.deepEqual(operations, ['HomelandFinishTaskRequest', 'HomelandFinishTaskRequest', 'HomelandShopBuyRequest', 'HomelandPutRequest']);
  assert.equal(furnitureLedger.confirmedCounters().homelandCoins, 80);
  assert.equal(furnitureLedger.snapshot().uncertain, 0);
  console.log('通过：装修超时后回读防止重复扣费，楼层确认完工后再购买和摆放家具');

  const fullLedger = createUsageLedger('offline-full-board', { file: path.join(temporary, 'ledger.json') });
  const fullProtocol = Object.fromEntries(['DualCombineInfoRequest', 'DualCombineInfoResponse',
    'AllResourceRequest', 'AllResourceResponse', 'DualCombineMoveRequest', 'DualCombineMoveResponse',
    'DualCombineProduceRequest', 'DualCombineProduceResponse'].map(name => [name, {}]));
  const liveWorkshop = {
    cells: [cell(1, '玻璃5'), cell(2, '纸1'), cell(3, '纸1')],
    orders: [order('水2')],
    chestCount: 0,
    warehouse: { pieces: [piece('纸5')], warehouseCap: 1 },
  };
  liveWorkshop.cells[0].piece.produceLeft = 5;
  let fullStamina = 10;
  const fullLogs = [];
  const fullClient = {
    connected: true,
    async request(name, body) {
      if (name === 'DualCombineInfoRequest') return structuredClone(liveWorkshop);
      if (name === 'AllResourceRequest') return { list: [{ res: 8, amount: fullStamina }] };
      if (name === 'DualCombineMoveRequest') {
        const from = liveWorkshop.cells.find(c => c.cellId === body.fromCellId);
        const to = liveWorkshop.cells.find(c => c.cellId === body.toCellId);
        assert.equal(from.piece.pieceCfgId, '纸1');
        assert.equal(to.piece.pieceCfgId, '纸1');
        delete from.piece;
        to.piece = piece('纸2');
        return {};
      }
      if (name === 'DualCombineProduceRequest') {
        const gen = liveWorkshop.cells.find(c => c.cellId === body.cellId);
        const emptySlot = liveWorkshop.cells.find(c => c.state === 2 && !c.piece);
        assert(emptySlot, '合成腾位后应存在空位可继续生产');
        fullStamina -= 1;
        gen.piece.produceLeft -= 1;
        emptySlot.piece = piece('水1');
        return {};
      }
      throw Error('意外请求 ' + name);
    },
  };
  const ranFull = await runHomelandAutomation(fullClient, fullProtocol, config, player, {
    getSettings: () => ({ homeland: { enabled: true, orders: true, collectRewards: true } }),
    ledger: fullLedger,
    report: entry => fullLogs.push(entry),
  });
  assert.equal(ranFull, true);
  assert.deepEqual(fullLogs.filter(e => e.ok).map(e => e.label), ['合成 纸2（腾出空位）', '用 玻璃5 生产（1 体力）']);
  assert.equal(fullLedger.snapshot().uncertain, 0);
  console.log('通过：端到端满盘自动合成副产物腾位并接续生产');
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
