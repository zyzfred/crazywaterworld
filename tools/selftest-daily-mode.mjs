// Offline behavioral contracts. No login, no writes to live account storage.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  defaultSettings,
  validateSettings,
  createUsageLedger,
  importAutomationSettings,
  exportAutomationSettings,
  nativeTaskValues,
  hasExtraWork,
} from '../src/automation-settings.mjs';
import { surveyDailyOrders, runTasks } from '../src/tasks.mjs';
import { claimAdShop } from '../src/ad-shop.mjs';
import { discountDecision, runDailyDiscount } from '../src/discount-daily.mjs';
import { goalView, goalRemaining, withSmartMuseum } from '../src/daily-goals.mjs';
import { remainingRadar } from '../src/daily-mode.mjs';
import { createActionGuard, discountPurchaseKey } from '../src/automation-policy.mjs';
import { rewardSchedule } from '../src/reward-schedule.mjs';
import { planMuseumTrips, saveMuseumClock, museumWaitKey } from '../src/museum-planner.mjs';
import { baseDemands, planBaseAutomation } from '../src/base-automation.mjs';
import { settingDemands } from '../src/world.mjs';
import { runLoop } from '../src/loop.mjs';

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cw-daily-'));
const file = path.join(tmp, 'ledger.json');
const ledger = (name) => createUsageLedger(name, { file });
let passed = 0;
async function test(title, body) {
  await body();
  passed++;
  console.log('通过：' + title);
}
const player = { level: 42, playerId: 42, worldId: 5000001, worldOpenTime: 1, vip: { vipLevel: 1 } };
const target = (id, progress, targetProgress = 1) => ({ id, progress, targetProgress, rewardClaimed: false });
const daily = (...items) => ({ dailyTask: items, dailyResetTime: Math.floor(Date.now() / 1000) + 3600 });
const protocol = {
  DailyTaskInfoRequest: {},
  DailyTaskInfoResponse: {},
  DiscountShopRequest: {},
  DiscountShopRefreshRequest: {},
  DiscountShopBuyRequest: {},
};
const config = {
  tables: {
    ShopRefreshCfg: {
      data: [
        { times: 1, cost: [] },
        { times: 2, cost: [] },
        { times: 3, cost: ['RUBY', 50] },
      ],
    },
  },
};
const item = (id, price, isBuy = false) => ({ id, price, discount: 1, isBuy });
function fixture(name, prices = [65, 60, 78]) {
  const s = validateSettings(defaultSettings()),
    usage = ledger(name);
  const task = daily(target(1007, 0)),
    writes = [],
    results = [];
  const shop = { refreshCount: 0, refreshTime: 999, shopItem: [item(2, 100), item(1, prices[0])] };
  const client = {
    connected: true,
    async request(name) {
      if (name === 'DailyTaskInfoRequest') return structuredClone(task);
      if (name === 'DiscountShopRequest') return structuredClone(shop);
      if (name === 'AllResourceRequest') return { list: [{ res: 4, amount: 1000 }] };
      throw Error('意外读取 ' + name);
    },
    async sendWatch(name, body, opts) {
      assert(opts.beforeSend());
      if (name === 'DiscountShopRefreshRequest') {
        assert(shop.refreshCount < 2);
        writes.push('refresh');
        shop.refreshCount++;
        shop.shopItem[1].price = prices[shop.refreshCount];
        return;
      }
      assert.equal(name, 'DiscountShopBuyRequest');
      const offer = shop.shopItem.find((i) => i.id === body.id);
      writes.push(offer.price);
      if (client.unknown) throw Error('网络超时');
      offer.isBuy = true;
      task.dailyTask[0].progress = 1;
    },
  };
  const options = { getSettings: () => s, ledger: usage, enabled: () => true, report: (e) => results.push(e) };
  const run = () => runDailyDiscount(client, protocol, config, player, options);
  return { client, s, task, shop, writes, results, options, usage, run };
}
try {
  await test('旧账号只补缺失字段，明确关闭在导入、迁移及原生映射后保留', () => {
    const old = exportAutomationSettings(defaultSettings());
    delete old.settings.dailyMode;
    delete old.settings.schedule.dailyMode;
    const s = importAutomationSettings(old);
    assert.equal(s.dailyMode.enabled, true);
    assert.equal(s.dailyMode.preferredPrice, 50);
    assert.equal(hasExtraWork(s), true);
    s.dailyMode.enabled = false;
    s.dailyMode.shop = false;
    s.dailyMode.preferredPrice = 0;
    const after = importAutomationSettings(exportAutomationSettings(s));
    assert.deepEqual(after.dailyMode, s.dailyMode);
    assert.equal(nativeTaskValues(after, {}).dailyMode, false);
    assert.equal(after.progression.mainline, false);
    assert.equal(after.resources.allowDiamonds, false);
    assert.equal(withSmartMuseum(after), after);
    const blocked = defaultSettings();
    blocked.museum.runEnabled = false;
    assert.equal(withSmartMuseum(blocked), blocked);
    const original = defaultSettings();
    original.resources.diamondThreshold = 257;
    original.museum.maps = ['10', '8', '9'];
    const doc = exportAutomationSettings(original);
    delete doc.settings.dailyMode;
    const next = importAutomationSettings(doc);
    assert.equal(next.dailyMode.enabled, true);
    assert.deepEqual(next.museum.maps, ['10', '8', '9']);
    assert.equal(next.resources.diamondThreshold, 257);
  });
  await test('第 5 与第 9 赛季，107 单逐档回读，已领不追加，回读不变停止', async () => {
    const cfg = {
      tables: {
        OrderDailyRewardCfg: {
          data: [
            ...[6, 12, 18, 24, 30, 40, 45].map((reqNum) => ({ season: 4, worldOpenDays: 1, reqNum })),
            { season: 10, worldOpenDays: 1, reqNum: 80 },
          ],
        },
      },
    };
    for (const season of [5, 9]) {
      const queue = [6, 12, 18, 24, 30, 40, 45],
        order = { orderNum: 107, rewardedNum: 0 };
      const client = {
        request: async () => ({ orderOfTheDay: { ...order } }),
        sendWatch: async () => {
          order.rewardedNum = queue.shift();
        },
      };
      const read = () => surveyDailyOrders(client, { config: cfg, player: { ...player, worldId: season * 1e6 + 1 } });
      const run = async () =>
        runTasks(client, { GetNextOrderOTDRewardRequest: {} }, await read(), { allowMutate: true });
      const results = await run();
      assert.deepEqual(
        results.map((r) => r.rewardedNum),
        [6, 12, 18, 24, 30, 40, 45],
      );
      assert.deepEqual(await run(), []);
      order.rewardedNum = 12;
      client.sendWatch = async () => {};
      const stuck = await run();
      assert.equal(stuck.length, 1);
      assert.equal(stuck[0].ok, false);
    }
  });
  await test('独立日常和持续模式不重复，缺失进度不能当零次', () => {
    const s = defaultSettings(),
      d = daily(target(1003, 0), target(1010, 3, 5), target(1013, 1), target(1014, 3, 5));
    assert.deepEqual(
      goalView(s, d)
        .filter((t) => t.run)
        .map((t) => t.id),
      [1003, 1010, 1014],
    );
    s.schedule.pirate = true;
    s.progression.mainline = true;
    assert.deepEqual(
      goalView(s, d)
        .filter((t) => t.run)
        .map((t) => t.id),
      [1014],
    );
    assert.equal(goalRemaining(d, 1010), 2);
    assert.equal(goalRemaining(d, 1011), null);
    s.dailyMode.enabled = false;
    assert(!goalView(s, d).some((t) => t.run));
  });
  await test('联盟情报在途与账本重叠只扣一次', () => {
    const state = { world: '5000001', events: [{ state: 2, uid: '123' }] };
    const l = {
      keyRecords: () => ({
        'radar-send:5000001:123': { confirmed: false, details: { kind: 'radarSend', eventKey: '123', active: true } },
      }),
    };
    assert.deepEqual(remainingRadar(state, daily(target(1011, 3, 5)), l), { pending: 1, left: 1 });
  });
  for (const [key, prices, wanted] of [
    ['direct', [50], [50]],
    ['below', [35], [35]],
    ['retry', [65, 48], ['refresh', 48]],
    ['exhausted', [65, 60, 78], ['refresh', 'refresh', 78]],
  ]) {
    await test('独立购买 ' + key + '，全局关闭，次日之前不买第二件', async () => {
      const f = fixture(key, prices);
      await f.run();
      await f.run();
      assert.deepEqual(f.writes, wanted);
      assert.equal(f.usage.snapshot().counters.diamonds, wanted.at(-1));
      assert.equal(f.usage.snapshot().uncertain, 0);
      assert.equal(f.s.resources.allowDiamonds, false);
    });
  }
  await test('刷新费用未知、付费、无效或售罄不误刷', () => {
    assert(discountDecision({ shopItem: [item(1, 72)] }, config, 50).reason);
    assert.equal(discountDecision({ shopItem: [item(1, 72)], refreshCount: 2 }, config, 50).item.price, 72);
    assert(discountDecision({ shopItem: [item(1, 55, true)] }, config, 50).reason);
    assert(discountDecision({ shopItem: [item(1, NaN)] }, config, 50).reason);
  });
  await test('手动达标、独立授权关闭、日限为 0、余额保留均不购买', async () => {
    for (const [i, change] of [
      (f) => (f.task.dailyTask[0].progress = 1),
      (f) => (f.s.dailyMode.shop = false),
      (f) => (f.s.resources.diamondDailyLimit = 0),
      (f) => (f.s.resources.diamondThreshold = 980),
    ].entries()) {
      const f = fixture('blocked' + i, [45]);
      change(f);
      await f.run();
      assert.deepEqual(f.writes, []);
    }
  });
  await test('超时跨重启不改买另一件，手动入口也不能重复购买', async () => {
    const f = fixture('lost', [45]);
    f.client.unknown = true;
    await f.run();
    f.options.ledger = ledger('lost');
    f.shop.shopItem[1] = item(3, 3);
    await f.run();
    assert.deepEqual(f.writes, [45]);
    f.s.resources.allowDiamonds = true;
    const guard = createActionGuard(f.client, () => f.s, f.usage, { player });
    await assert.rejects(
      guard.before({
        request: 'DiscountShopBuyRequest',
        kind: 'manualDaily',
        body: { id: 3 },
        costs: [{ id: 'RUBY', num: 3 }],
      }),
      /已购买|待确认/,
    );
    assert.equal(f.usage.snapshot().uncertain, 1);
  });
  await test('旧日未决保留原账，服务端确认新周期后只买一次', async () => {
    const f = fixture('new-day', [28]);
    const midnight = Date.parse(f.usage.snapshot().day + 'T00:00:00+08:00');
    const old = createUsageLedger('new-day', { file, now: () => midnight - 3600_000 });
    const key = discountPurchaseKey(player, old);
    old.reserve({ diamonds: 28 }, {}, {}, {
      uniqueKey: key, details: { kind: 'discountPurchase', id: 1, price: 28 },
    });
    const record = old.keyRecords()[key];
    f.task.dailyResetTime = midnight / 1000 + 2 * 86400;
    await f.run();
    assert.deepEqual(f.writes, [], '未来周期与本地账本不一致');
    f.task.dailyResetTime -= 86400;
    await f.run();
    await f.run();
    assert.deepEqual(f.writes, [28]);
    assert.deepEqual(f.usage.keyRecords()[key], record);
    assert.equal(f.usage.snapshot().uncertain, 1);
    assert.equal(f.usage.confirmedCounters().diamonds, 28);
  });
  await test('商品列表已刷新时按购买回执和同周期任务核实，进度延迟不补发', async () => {
    for (const delay of [false, true]) {
      const f = fixture('receipt-' + delay, [28]);
      const read = f.client.request;
      f.client.request = async (name, body, response, timeout, options) => {
        if (name !== 'DiscountShopBuyRequest') return read(name);
        assert.equal(response, 'DiscountShopBuyResponse');
        assert(options.beforeSend());
        f.writes.push(body.id);
        f.shop.shopItem = [item(7, 25)];
        f.shop.refreshTime++;
        if (!delay) f.task.dailyTask[0].progress = 1;
        return { shopItem: item(body.id, 28, true) };
      };
      const run = () => runDailyDiscount(f.client, { ...protocol, DiscountShopBuyResponse: {} }, config, player, f.options);
      await run();
      assert.equal(f.usage.snapshot().uncertain, delay ? 1 : 0);
      f.task.dailyTask[0].progress = 1;
      await run();
      assert.deepEqual(f.writes, [1]);
      assert.equal(f.usage.confirmedCounters().diamonds, 28);
    }
  });
  await test('购买后同格立即补货，只认原商品实际到账和同周期进度', async () => {
    for (const match of [true, false]) {
      const f = fixture('refill-' + match, [25]);
      const reward = (id) => ({ asset: [{ type: 0, id, num: { low: 1, high: 0, unsigned: false } }] });
      Object.assign(f.shop.shopItem[1], { discount: 0.1, reward: reward('玉米') });
      const read = f.client.request;
      f.client.request = async (name, body) => {
        if (name !== 'DiscountShopBuyRequest') return read(name);
        f.writes.push(body.id);
        f.task.dailyTask[0].progress = 1;
        const next = { ...item(1, 145), discount: 0.7, reward: reward('辣椒') };
        f.shop.shopItem[1] = next;
        return { shopItem: next, reward: reward(match ? '玉米' : '辣椒') };
      };
      const run = () => runDailyDiscount(f.client, { ...protocol, DiscountShopBuyResponse: {} }, config, player, f.options);
      await run();
      await run();
      assert.deepEqual(f.writes, [1]);
      assert.equal(f.usage.snapshot().counters.diamonds, 2);
      assert.equal(f.usage.snapshot().uncertain, match ? 0 : 1);
    }
  });
  await test('仅开每日模式的挂机循环，原折扣关闭仍执行，次轮不重购', async () => {
    const f = fixture('loop', [36]);
    f.s.loop.world = false;
    f.s.loop.tasks = false;
    f.s.league.autoClimb = false;
    f.s.dailies.claimTasks = f.s.dailies.claimDailyChest = f.s.dailies.claimWeeklyChest = false;
    f.s.dailyMode.adShop = false;
    f.s.dailyMode.radar = false;
    const result = await runLoop(f.client, protocol, {
      player,
      config,
      getSettings: () => f.s,
      usageLedger: f.usage,
      isEnabled: (k) => k === 'dailyMode',
      allowMutate: true,
      rounds: 2,
      everyMs: 0,
    });
    assert.deepEqual(f.writes, [36], JSON.stringify(result).slice(0, 1400));
  });
  await test('手机渠道核对安装包版本、权益和逐商品次数', async () => {
    const clientInfo = { channelId: '17001784', appId: '14021102', originVersion: '1.9.4.434' };
    const cfg = {
      tables: {
        AdvChannelCfg: { data: [{ key: '17001784', isOpen: true, minAppVersion: '1.11.6' }] },
        ModuleOpenCfg: { data: [{ moduleId: '广告', playerLevel: 9 }] },
        VipLevelCfg: { data: [{ level: 1, effects: [['免广告', 1]] }] },
      },
    };
    const items = [
        { id: 1, gotTimes: 1, max: 1 },
        { id: 2, gotTimes: 0, max: 2 },
      ],
      log = [];
    const client = {
      connected: true,
      request: async (n) => (n === 'AdvShopInfoRequest' ? { product: items } : {}),
      sendWatch: async (n, b) => {
        items.find((i) => i.id === b.id).gotTimes++;
      },
    };
    const schedule = rewardSchedule(client);
    const go = () =>
      claimAdShop(client, cfg, {
        player,
        clientInfo,
        language: 'zh_CN',
        enabled: () => true,
        ledger: ledger('ads'),
        schedule,
        report: (e) => log.push(e),
      });
    await go();
    assert.match(log[0].reason, /版本/);
    assert.equal(items[1].gotTimes, 0);
    schedule.clear('adShop');
    clientInfo.originVersion = '1.11.6';
    await go();
    assert.deepEqual(
      items.map((i) => i.gotTimes),
      [1, 2],
    );
    schedule.clear('adShop');
    items[1].gotTimes = 1;
    client.sendWatch = async () => {
      items[1].gotTimes++;
      throw Error('最后一件已领取但断线');
    };
    await go();
    assert.equal(ledger('ads').snapshot().uncertain, 1);
    schedule.clear('adShop');
    await go();
    assert.equal(ledger('ads').snapshot().uncertain, 0);
    assert.equal(items[1].gotTimes, 2);
  });
  function museum(n, stock = 8) {
    const settings = withSmartMuseum(defaultSettings());
    const stages = Array.from({ length: n }, (_, i) => ({
      stageId: i + 1,
      progress: 5000,
      expedition: { conditionId: 1, endTime: 0, cost: { asset: [{ type: 0, id: '木', num: 2 }] } },
    }));
    const heroes = stages.map((s) => ({ heroId: '英雄' + s.stageId, star: 2, power: s.stageId }));
    const tables = Object.fromEntries(
      Object.entries({
        MuseumExpeditionTeamCfg: [{ playerLevel: 28, teamCount: n }],
        MuseumStageStarCfg: [{ star: 4, exploreValue: 5000 }],
        MuseumExploreTimeFactorCfg: [1, 2, 3].map((factor) => ({ playerLevel: 1, factor })),
        MuseumExpeditionStageCfg: stages.map((s) => ({ stageId: s.stageId, areaLevelReq: [] })),
        MuseumExpeditionConditionCfg: [{ conditionId: 1, heroCount: 1, heroStar: 1, heroQualityIndex: 1 }],
        HeroCfg: heroes.map((h) => ({ id: h.heroId, qualityIndex: 2 })),
        ItemCfg: [{ id: '红片', type: '藏品碎片', quality: 'RED' }],
        MuseumExpeditionRewardCfg: [{ stageId: 2, star: 4, randomRewards: [['红片', 1]], randomRewardWeights: [1] }],
        BuildingProduceCfg: [{ itemId: '木', buildType: '工厂', unlockLevel: 1, costItem: [] }],
      }).map(([key, data]) => [key, { data }]),
    );
    const world = {
      stock: new Map([['木', stock]]),
      have: () => stock,
      factories: [{ type: '工厂', level: 1, factory: {} }],
      buildings: [],
    };
    const snap = { now: 1000, world, player, heroes, museum: { exploreStages: stages }, notes: [] };
    return { settings, snap, world, tables, stages, plan: () => planMuseumTrips(snap, { tables }, settings) };
  }
  await test('多队先分配 4 小时，扣订单预留后为 8＋4＋4，英雄不重复', () => {
    const f = museum(3, 10);
    f.snap.museumAvailable = new Map([['木', 8]]);
    const actions = planBaseAutomation(f.snap, { tables: f.tables }, f.settings).actions.filter(
      (a) => a.kind === 'museumStart',
    );
    assert.deepEqual(actions.map((a) => a.body.factor).sort(), [1, 1, 2]);
    assert.equal(new Set(actions.flatMap((a) => a.body.heroIds)).size, 3);
    for (const n of [2, 3])
      assert.deepEqual(
        museum(n, n * 2)
          .plan()
          .starts.map((a) => a.body.factor),
        Array(n).fill(1),
      );
  });
  await test('备料只补净缺口，等待 15 分钟、重连、红色碎片兜底与经验排除', () => {
    const f = museum(2, 0);
    f.settings.museum.maps = ['1'];
    f.tables.MuseumExpeditionTeamCfg.data[0].teamCount = 1;
    f.stages[1].expedition.cost.asset[0].id = '纸';
    f.world.stock.set('纸', 5);
    const first = f.plan();
    f.world.stock.set('木', 2);
    f.snap.now = 1360;
    assert.equal(f.plan().starts[0].body.stageId, 1);
    f.world.stock.set('木', 0);
    f.snap.now = 1000;
    assert.equal(first.waits[0].deadline, 1900);
    assert.equal(first.starts.length, 0);
    const l = ledger('clock');
    saveMuseumClock(l, player, first);
    f.snap.museumDeadlines = ledger('clock').keyRecords()[museumWaitKey(player)].details.deadlines;
    f.snap.now = 1720;
    assert.equal(f.plan().nextAt, 1900);
    f.snap.now = 1900;
    assert.equal(f.plan().starts[0].body.stageId, 2);
    f.tables.MuseumExpeditionRewardCfg.data[0].randomRewardWeights[0] = 0;
    assert.equal(f.plan().starts.length, 0);
    f.tables.MuseumExpeditionRewardCfg.data[0].randomRewardWeights[0] = 1;
    f.stages[1].progress = 4900;
    assert.equal(f.plan().starts.length, 0);
    f.stages[1].progress = 5000;
    f.tables.ItemCfg.data[0].type = '经验';
    assert.equal(f.plan().starts.length, 0);
    f.tables.ItemCfg.data[0].type = '藏品碎片';
    f.settings.factory.enabled = false;
    f.snap.now = 1010;
    assert.equal(f.plan().starts[0].body.stageId, 2);
    f.settings.factory.enabled = true;
    f.stages[0].expedition.cost.asset[0].num = 8;
    f.world.have = () => 3;
    f.world.stock.set('木', 3);
    f.world.factories[0].factory = {
      factoryQ: [{ productId: '木' }, { productId: '木' }],
      finishedProducts: [{ id: '木', num: 1 }],
    };
    const records = baseDemands(f.snap, { tables: f.tables }, f.settings);
    assert.equal(settingDemands(f.world, { tables: f.tables }, records, ['museum']).get('木').num, 2);
  });
  await test('首选补不齐时直接用空闲英雄去红碎片图，材料够几档就派几档',()=>{
    for(const factor of [1,2,3]){
      const f=museum(2,0);
      f.settings.museum.maps=['1'];
      f.tables.MuseumExpeditionTeamCfg.data[0].teamCount=1;
      f.tables.MuseumExpeditionConditionCfg.data[0].heroStar=45;
      f.stages[0].expedition.cost.asset[0].id='无法制造';
      f.world.stock.set('木',factor*2);
      const plan=f.plan();
      assert.equal(plan.starts[0]?.body.stageId,2);
      assert.equal(plan.starts[0]?.body.factor,factor);
      assert.equal(plan.waits.length,0);
    }
  });
  await test('首选缺不可制造的物品且红图也缺料时，仍生产可补齐的红图原料',()=>{
    const f=museum(2,0);
    f.settings.museum.maps=['1'];
    f.tables.MuseumExpeditionTeamCfg.data[0].teamCount=1;
    f.stages[0].expedition.cost.asset[0].id='仅掉落';
    const plan=f.plan();
    assert.equal(plan.starts.length,0);
    assert.deepEqual(plan.demands,[[{id:'木',num:2}]]);
    f.world.stock.set('木',4);
    assert.equal(f.plan().starts[0].body.factor,2);
  });
  function preferenceFixture() {
    const f=museum(2,12);
    f.snap.heroes=Array.from({length:6},(_,i)=>({heroId:'h'+i,star:i<4?40:5,power:100-i}));
    f.tables.HeroCfg.data=f.snap.heroes.map((h,i)=>({id:h.heroId,qualityIndex:4,career:i<2?'法师':'射手'}));
    f.tables.MuseumExpeditionConditionCfg.data=[
      {conditionId:1,heroCount:3,heroQualityIndex:1,heroStar:40},
      {conditionId:2,heroCount:3,heroQualityIndex:1,heroStar:0,careerLimit:'法师'},
    ];
    f.stages[1].expedition.conditionId=2;
    return f;
  }
  await test('预读未勾选红图的推荐条件，一队最多两名推荐英雄，跨图保留稀缺英雄',()=>{
    const f=preferenceFixture();
    f.settings.museum.maps=['1'];
    f.tables.MuseumExpeditionTeamCfg.data[0].teamCount=1;
    f.stages[1].expedition.cost.asset[0].num=99;
    const a=f.plan().starts[0];
    assert.deepEqual(a.body.heroIds.slice().sort(),['h2','h3','h4']);
    assert.match(a.label,/推荐 2\/3/);
    f.stages[1].expedition.cost.asset[0].num=2;
    f.tables.MuseumExpeditionTeamCfg.data[0].teamCount=2;
    const teams=f.plan().starts;
    assert.equal(teams.length,2);
    assert.equal(new Set(teams.flatMap(t=>t.body.heroIds)).size,6);
    assert(teams.find(t=>t.body.stageId===2).body.heroIds.includes('h0'));
    assert(teams.find(t=>t.body.stageId===2).body.heroIds.includes('h1'));
    assert(teams.every(t=>/推荐 2\/3/.test(t.label)));
  });
  await test('三名全为首选图推荐时改派其他红图，不可行时无重复队员或违规派遣',()=>{
    const f=preferenceFixture();f.settings.museum.maps=['1'];
    f.snap.heroes=f.snap.heroes.slice(0,3);
    const plan=f.plan();
    assert.deepEqual(plan.starts.map(a=>a.body.stageId),[2]);
    f.stages[1].progress=0;
    assert.equal(f.plan().starts.length,0);
    assert.match(f.plan().notes.join(''),/非推荐/);
  });
  await test('不同职业英雄按全队匹配，未解锁倍数不派，领完后才重排', () => {
    const f = museum(2, 12);
    f.tables.HeroCfg.data[0].career = '战士';
    f.tables.MuseumExpeditionConditionCfg.data.push({
      conditionId: 3,
      heroCount: 1,
      heroStar: 1,
      heroQualityIndex: 1,
      careerLimit: '战士',
    });
    f.stages[1].expedition.conditionId = 3;
    f.tables.MuseumExploreTimeFactorCfg.data[2].playerLevel = 50;
    const plan = f.plan();
    assert.equal(plan.starts.length, 2);
    assert.equal(plan.starts.find((t) => t.body.stageId === 2).body.heroIds[0], '英雄1');
    assert.deepEqual(
      plan.starts.map((t) => t.body.factor),
      [2, 2],
    );
    f.stages[0].expedition.endTime = 999;
    assert.equal(f.plan().starts.length, 0);
  });
  await test('免费刷新用完立即买，价格变化先停，拒绝后释放额度', async () => {
    const closed = fixture('disabled-shop');
    closed.s.resources.allowDiamonds = true;
    closed.s.dailyMode.shop = false;
    await closed.run();
    assert.deepEqual(closed.writes, []);
    const spent = fixture('spent', [40]);
    spent.s.resources.diamondDailyLimit = 100;
    spent.usage.reserve({ diamonds: 70 });
    await spent.run();
    assert.deepEqual(spent.writes, []);
    const rollover = fixture('rollover', [77, 30]);
    const send = rollover.client.sendWatch;
    rollover.client.sendWatch = async (...args) => {
      await send(...args);
      rollover.task.dailyResetTime += 86400;
    };
    await rollover.run();
    assert.deepEqual(rollover.writes, ['refresh']);
    const missing = fixture('empty');
    missing.shop.shopItem = [];
    await missing.run();
    assert.deepEqual(missing.writes, []);
    const race = fixture('race', [30]);
    await Promise.all([race.run(), race.run()]);
    assert.deepEqual(race.writes, [30]);
    const cancelled = fixture('paused', [35]);
    const original = cancelled.client.request;
    let active = true;
    cancelled.options.enabled = () => active;
    cancelled.client.request = async (name) => {
      if (name === 'AllResourceRequest') active = false;
      return original(name);
    };
    await cancelled.run();
    assert.deepEqual(cancelled.writes, []);
    const f = fixture('pay-no-refresh', [78]);
    f.shop.refreshCount = 2;
    await f.run();
    assert.deepEqual(f.writes, [78]);
    const changed = fixture('changed', [40]);
    const request = changed.client.request;
    changed.client.request = async (name) => {
      if (name === 'AllResourceRequest') changed.shop.shopItem[1].price = 41;
      return request(name);
    };
    await changed.run();
    assert.equal(changed.usage.snapshot().uncertain, 0);
    assert.deepEqual(changed.writes, []);
    const refused = fixture('refused', [49]);
    refused.client.sendWatch = async (name) => {
      throw Object.assign(Error('拒绝'), { request: name, prompt: {} });
    };
    await refused.run();
    assert.equal(refused.usage.snapshot().uncertain, 0);
    assert.equal(refused.usage.snapshot().counters.diamonds, 0);
  });
  console.log('每日模式专项 ' + passed + ' 组通过');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
