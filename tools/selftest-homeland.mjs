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
    { pieceId: '塑料5', name: '打捞网', pieceGroup: '塑料', level: 5, type: '生产器' },
    { pieceId: '针4', name: '手轮', pieceGroup: '针', level: 4, type: '生产器', nextId: '针5' },
    { pieceId: '针5', name: '线团', pieceGroup: '针', level: 5, type: '生产器', nextId: '' },
  ],
  DualCombineProduceCfg: [
    { produceid: '玻璃5', libId: 'water', cost: 1, count: 12 },
    { produceid: '塑料5', libId: 'glass', cost: 1, count: 0 },
  ],
  DualCombineProduceLibCfg: [
    { libId: 'water', pieceId: '水1', weight: 100 }, { libId: 'glass', pieceId: '玻璃1', weight: 100 },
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
  console.log('通过：棋盘占满时无论有无需求均优先合成副产物腾出空间，避免仓库占满或停机死锁');
}

const player = { playerId: 35, worldId: 2, level: 30, mainlineStage: 301 };
const home = { level: 1, techLevel: 0, floor: 1, task: [1], orna: [] };
const shop = [{ id: 1, buyTimes: 0, limitBuyTimes: 1 }, { id: 2, buyTimes: 0, limitBuyTimes: 1 }];
{
  const state = { home, shop, coins: 100, items: new Map() };
  assert.equal(planHomeland(state, config, player, { upgradeHome: true, upgradeTech: true, furniture: true }).request, 'HomelandLevelUpRequest');
  assert.equal(planHomeland(state, config, player, { upgradeTech: true }).request, 'HomelandTechUpRequest');
  assert.equal(planHomeland(state, config, player, { furniture: true }).body.id, 2);
  assert.equal(planHomeland({ ...state, home: { ...home, level: 2 } }, config, player, { upgradeHome: true }).body.floor, 2);
  state.coins = 90;
  assert.equal(planHomeland(state, config, player, { upgradeHome: true, upgradeTech: true, furniture: true }), null);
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

  const furnitureLedger = createUsageLedger('offline-furniture', { file: path.join(temporary, 'ledger.json') });
  const furnitureProtocol = Object.fromEntries(['HomelandRequest', 'HomelandResponse', 'CounterInfoRequest',
    'CounterInfoResponse', 'AllItemRequest', 'AllItemResponse', 'HomelandShopRequest', 'HomelandShopResponse',
    'HomelandFinishTaskRequest', 'HomelandShopBuyRequest', 'HomelandPutRequest', 'HomelandPutResponse'].map(name => [name, {}]));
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
        case 'CounterInfoRequest': return { counters: [{ type: 'HOMELAND_COIN', num: coins }] };
        case 'AllItemRequest': return { items: structuredClone(liveInventory) };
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
