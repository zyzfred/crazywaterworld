import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { GameClient } from '../src/client.mjs';
import { serviceCargo } from '../src/cargo.mjs';
import { createActionGuard } from '../src/automation-policy.mjs';
import {
  assertMilitarySpendAllowed,
  militaryHold,
  withAutomaticTasks,
  withReviewedMilitaryStep
} from '../src/military-reservations.mjs';
import { runAntiqueUpgrade } from '../src/antique-upgrade.mjs';
import { runLoop } from '../src/loop.mjs';
import {
  createUsageLedger,
  defaultSettings,
  exportAutomationSettings,
  importAutomationSettings
} from '../src/automation-settings.mjs';
import { militaryPlan, militaryState, militaryCalendar } from '../src/military-plan.mjs';
import { militaryScore, militaryActions } from '../src/military-actions.mjs';
import { readMilitaryRace, runMilitaryRace } from '../src/military-race.mjs';

const config = { tables: {} },
  subject = (id, name, ...accessArr) => ({ subjectId: id, name, accessArr: accessArr.map((k) => [k]) });
const put = (k, data) => {
  config.tables[k] = { data };
};
const subjects = [
  subject(6, '种田发育', '种田加速', '订单功勋'),
  subject(3, '海兽培养', '宠物经验消耗', '宠物培育'),
  subject(4, '藏品培养', '藏品升星'),
  subject(1, '基地订单', '生产加速', '居民订单'),
  subject(2, '装备锻造', '制造装备', '装备加速'),
  subject(7, '城战杀敌', '国战加速'),
  subject(5, '英雄培养', '英雄招募', '英雄升星')
];
put('ModuleOpenCfg', [{ moduleId: '每日跨服比拼', playerLevel: 20 }]);
put('CrossRankSubjectCfg', subjects);
put(
  'CrossRankWeekCfg',
  subjects.map((s, i) => ({ weekDay: i + 1, subjectId: s.subjectId }))
);
put(
  'CrossRankAccessCfg',
  [
    ['种田加速', '农田种植时每消耗1个加速器或1钻石', 5],
    ['订单功勋', '联盟城市募兵每获得5功勋', 1],
    ['宠物经验消耗', '每消耗60海兽经验', 1],
    ['宠物培育', '每次开始培育1只海兽（蓝x1/紫x20/橙x160/红x1000）', 100],
    ['藏品升星', '每消耗1藏品碎片（蓝x1/紫x2/橙x3/红x5）', 15],
    ['生产加速', '工厂生产时每消耗1个加速器或1钻石', 3],
    ['居民订单', '完成居民订单或货轮贸易每获取4金币', 1],
    ['制造装备', '每次开始锻造1件装备（蓝x1/紫x16/橙x160/红x1200）', 60],
    ['装备加速', '制造装备时每消耗1个加速器或1钻石', 3],
    ['国战加速', '世界行军或维修舰船时使用1钻石加速', 5],
    ['英雄招募', '每消耗1张英雄招募卡', 60],
    ['英雄升星', '每消耗1英雄碎片（蓝x1/紫x2/橙x3/红x5）', 25]
  ].map(([accessId, desc, score]) => ({ accessId, desc, score }))
);
put(
  'CrossRankDailyRwdCfg',
  subjects.flatMap((s) =>
    [100, 500, 1000, 1500, 2000].map((needScore) => ({ level: 1, subjectId: s.subjectId, needScore }))
  )
);
put('PetLevelCfg', [
  { level: 2, playerLevel: 1, cost: ['宠物经验', 180000] },
  { level: 3, playerLevel: 2, cost: ['宠物经验', 120000] }
]);
put('SpeedUpRubyCfg', [{ minute: 0, factory: 1, common: 1, equip: 2, fleet: 10 }]);
put('WorldParamCfg', [{ paramName: '行军加速消耗', paramValue: 30 }]);
put('ItemCfg', [{ id: '蓝装备材料', show_name: '蓝装备材料', quality: 'BLUE' }]);
put('BuildingEquipMakeCfg', [
  {
    makeId: 123,
    costItem: [
      ['蓝装备材料', 2],
      ['GOLD', 100]
    ],
    season: 1
  }
]);
put('AntiqueBaseCfg', [{ antiqueId: '测试藏品', color: 'BLUE', showName: '测试藏品' }]);
put('AntiqueStarCfg', [
  { star: 1, consumeBlue: 2 },
  { star: 2, consumeBlue: 2 }
]);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-arms-'));
let serial = 0;
function fixture() {
  const player = { worldId: 2002001001, playerId: 1234 + serial, level: 45 },
    settings = defaultSettings();
  const now = Math.floor(Date.now() / 1000),
    ledger = createUsageLedger('sample', { file: path.join(dir, serial++ + '.json') });
  const raw = {
    subjectId: 3,
    roomLevel: 1,
    settleTime: now + 10000,
    gotDailyRewardIdx: 5,
    rankList: [
      { rank: 1, score: 7999, playerId: 11 },
      { rank: 2, score: 2999, playerId: 12 },
      { rank: 3, score: 1999, playerId: 13 },
      { rank: 4, score: 0, playerId: player.playerId }
    ]
  };
  const mine = raw.rankList[3];
  Object.assign(settings.military, {
    enabled: true,
    overrideDay: Math.floor((now + 28800) / 86400),
    overrideSettle: raw.settleTime,
    overrideSubject: 3,
    overrideGoal: '1'
  });
  settings.schedule.armsRaceRewards = false;
  const bag = { 宠物经验: 300000, 加速器: 30 };
  const pets = [
    { uid: '9007199254740992', petId: '已满级', level: 3 },
    { uid: '9007199254740993', petId: '海豚', level: 1 }
  ];
  const buildings = pets.map((p, i) => ({ buildingId: '战备室' + i, level: 1, petServe: { petUid: p.uid } }));
  const ctx = { player, enabled: () => true, ledger, settings: () => settings, report: () => {}, label: '军备' };
  const client = new EventEmitter(),
    writes = [];
  Object.assign(client, {
    connected: true,
    connectionEpoch: 1,
    request: async (name) => {
      const handlers = {
        CrossRankInfoRequest: () => raw,
        OnWaterRequest: () => ({ building: buildings }),
        AllPetRequest: () => ({ pets }),
        AllItemRequest: () => ({ items: Object.entries(bag).map(([itemId, num]) => ({ itemId, num })) }),
        AllResourceRequest: () => ({
          list: [
            { res: 3, amount: 20000 },
            { res: 4, amount: 100 }
          ]
        }),
        GetDailyRewardRequest: () => {
          writes.push(name);
          raw.gotDailyRewardIdx = 5;
          return { reward: { asset: [{ id: '测试', num: 1 }] } };
        }
      };
      assert(handlers[name], name);
      return structuredClone(handlers[name]());
    },
    sendWatch: async (name, body) => {
      writes.push(name);
      assert.equal(name, 'PetLevelUpRequest');
      assert.equal(body.buildingId, '战备室1');
      const cost = config.tables.PetLevelCfg.data.find((r) => r.level === pets[1].level + 1).cost[1];
      bag.宠物经验 -= cost;
      pets[1].level++;
      mine.score += cost / 60;
      raw.rankList
        .sort((a, b) => b.score - a.score)
        .forEach((r, i) => {
          r.rank = i + 1;
        });
    }
  });
  const protocol = { PetLevelUpRequest: {} };
  const run = () => runMilitaryRace(client, protocol, config, ctx),
    view = () => readMilitaryRace(client, protocol, config, ctx);
  return { player, settings, raw, now, ctx, bag, pets, buildings, client, writes, mine, run, view };
}

try {
  const f = fixture(),
    rules = config.tables.CrossRankAccessCfg.data;
  assert.deepEqual(
    militaryCalendar(config).map((r) => r.name),
    subjects.map((s) => s.name)
  );
  assert.equal(militaryScore(rules, '宠物经验消耗', 3000000000), 50000000);
  assert.equal(militaryScore(rules, '宠物经验消耗', 59), 0);
  assert.equal(militaryScore([{ accessId: '宠物经验消耗', score: 1, desc: '未知' }], '宠物经验消耗', 60), 0);
  assert.equal(militaryScore(rules, '宠物培育', 1, 'RED'), 100000);
  assert.equal(militaryScore(rules, '制造装备', 1, 'ORANGE'), 9600);
  const old = exportAutomationSettings(defaultSettings());
  delete old.settings.military;
  assert.equal(importAutomationSettings(old).military.enabled, false);
  const view = await f.view();
  assert.equal(view.selected, '2');
  assert.equal(view.freeCapacity, 5000);
  assert.equal(view.tiers[1].free.spent.宠物经验, 180000);
  assert.deepEqual(f.writes, []);
  await f.run();
  assert.equal(f.pets[1].level, 2);
  assert.equal(f.mine.rank, 2);
  await f.run();
  assert.deepEqual(f.writes, ['PetLevelUpRequest']);
  assert.equal(f.bag.宠物经验, 120000);
  assert.equal(f.settings.military.overrideGoal, '1');
  console.log('通过：七日日程、海兽大额换分、旧配置、自动换对象与预算内降档停手');

  const claim = fixture();
  claim.settings.military.overrideGoal = 'reward';
  claim.raw.gotDailyRewardIdx = 0;
  await claim.run();
  assert.equal(claim.raw.gotDailyRewardIdx, 5);
  assert.deepEqual(claim.writes, ['PetLevelUpRequest', 'GetDailyRewardRequest']);
  await claim.run();
  assert.equal(claim.writes.length, 2);
  const skip = fixture();
  skip.settings.military.overrideGoal = 'skip';
  await skip.run();
  assert.deepEqual(skip.writes, []);
  const limit = fixture();
  Object.assign(limit.settings.military, {
    budgetSettle: limit.raw.settleTime,
    budgetSubject: 3,
    budgetDay: limit.settings.military.overrideDay,
    materialLimits: { 宠物经验: 100 }
  });
  assert.equal((await limit.view()).selected, 'reward');
  await limit.run();
  assert.equal(limit.writes.length, 0);
  const unknown = fixture();
  unknown.client.sendWatch = async () => {
    unknown.writes.push('attempt');
    throw Error('超时');
  };
  await assert.rejects(unknown.run(), /超时/);
  await unknown.run();
  assert.equal(unknown.writes.length, 1);
  assert.equal(unknown.ctx.ledger.snapshot().uncertain, 1);
  const lag = fixture();
  lag.client.sendWatch = async () => {
    lag.writes.push('level');
    lag.pets[1].level++;
    lag.bag.宠物经验 -= 180000;
  };
  await lag.run();
  await lag.run();
  assert.equal(lag.writes.length, 1);
  assert((await lag.view()).pending);
  const partial = fixture();
  partial.raw.rankList = [];
  const pv = await partial.view();
  assert.equal(pv.rank, null);
  assert.equal(pv.freeCapacity, 5000);
  assert.equal(pv.selected, null);
  const savedRead = partial.client.request;
  partial.client.request = (name, ...args) =>
    name === 'CrossRankInfoRequest' ? Promise.reject(Error('榜单暂缺')) : savedRead(name, ...args);
  const cached = await partial.view();
  assert.equal(cached.estimateOnly, true);
  assert.equal(cached.freeCapacity, 5000);
  assert.equal(cached.selected, null);
  const changed = fixture();
  const readPrior = changed.client.request;
  let rankReads = 0;
  changed.client.request = async (name, ...args) => {
    if (name === 'CrossRankInfoRequest' && ++rankReads === 3) changed.raw.rankList[1].score += 3000;
    return readPrior(name, ...args);
  };
  await changed.run();
  assert.equal(changed.writes.length, 0);
  assert.equal(changed.ctx.ledger.snapshot().uncertain, 0);
  console.log('通过：领取末档、跳过日、普通材料上限、结果未知与延迟加分防重、缺榜估库存和发送前榜单变化');

  for (const subject of subjects) {
    const state = militaryState(config, { ...f.raw, subjectId: subject.subjectId }, f.player, f.now, f.settings);
    const end = f.now + 600;
    const data = {
      now: f.now,
      player: f.player,
      facts: new Map(),
      usage: {},
      records: {},
      stock: new Map([
        ['GOLD', 500],
        ['RUBY', 40],
        ['加速器', 2],
        ['蓝装备材料', 2],
        ['抽卡券', 3],
        ['测试藏品碎片', 2],
        ['宠物经验', 180000]
      ]),
      buildings: [
        { level: 1, buildingId: '农田', farm: { productId: '麦', ripeTime: end } },
        { level: 1, buildingId: '工厂', factory: { factoryQ: [{ idx: 0, productId: '面粉', finishTime: end }] } },
        { level: 1, buildingId: '1装备厂' },
        { level: 1, buildingId: '1广播站' },
        ...f.buildings
      ],
      pets: f.pets,
      antiques: { antiques: [{ id: '测试藏品', star: 0 }], suits: [], masterLv: 1 },
      heroes: [],
      recruit: { hero: { recruitTimes: 0 } }
    };
    if (subject.subjectId === 7)
      data.fleets = [{ buildingId: '1远征船', state: 2, moveStartTs: f.now - 60, moveEndTs: end }];
    const chains = militaryActions(config, state, data, f.settings);
    assert(chains.length > 0, subject.name);
    withAutomaticTasks(f.client, f.ctx.settings, () => {
      for (const chain of chains)
        for (const step of chain) {
          assert(militaryHold(f.client, step.request, step.body), '计分动作必须由军备接管：' + step.request);
        }
    });
    if (subject.subjectId === 6 || subject.subjectId === 1) {
      const points = subject.subjectId === 6 ? 5 : 3;
      const simulate = {
        ...state,
        score: 0,
        claimed: true,
        ready: true,
        thresholds: [10 * points, 2 * points, points],
        target: '1'
      };
      const out = militaryPlan(simulate, chains, data.stock);
      assert.equal(out.tiers[0].free.missing, 10 * points);
      assert.equal(out.chosen.goal, '1');
      assert.deepEqual(out.chosen.budget.spent, { 加速器: 2, RUBY: 8 });
      assert.equal(out.tiers[1].budget.spent.RUBY, undefined);
    }
  }
  console.log('通过：七种当日动作、加速器优先、同一队列时间不能重复计分');
  const shipData = {
    player: f.player,
    now: f.now,
    facts: new Map(),
    stock: new Map([['麦', 3]]),
    usage: {},
    records: {},
    buildings: [],
    cargo: [
      { index: 1, status: 2, arriveTime: f.now - 10, reward: [{ id: 'GOLD', num: 400 }] },
      {
        index: 2,
        status: 0,
        orderItem: [
          { filled: false, asset: { id: '麦', num: 3, type: 0 }, reward: { asset: [{ id: 'GOLD', num: 400 }] } }
        ]
      }
    ]
  };
  const orderState = militaryState(config, { ...f.raw, subjectId: 1 }, f.player, f.now, f.settings);
  const shipChains = militaryActions(config, orderState, shipData, f.settings);
  const cheap = militaryPlan(
    { ...orderState, ready: true, claimed: true, score: 0, target: '1', thresholds: [100, 90, 80] },
    shipChains,
    shipData.stock
  );
  assert.equal(cheap.chosen.budget.actions[0].item.request, 'DrawShipRewardRequest');
  assert.deepEqual(cheap.chosen.budget.spent, {});
  // A normal daily would eagerly spend tickets on every pass. Drive both paths
  // on the same client and ledger, across a skipped day and the real Sunday goal.
  const hero = fixture();
  Object.assign(hero.settings.loop, { world: false, heroes: false, tasks: false });
  hero.settings.league.autoClimb = false;
  Object.assign(hero.settings.military, { overrideSettle: 0, day3: 'skip', day7: 'reward' });
  hero.bag.抽卡券 = 100;
  hero.buildings.push({ buildingId: '1广播站', level: 1 });
  let recruitTimes = 0,
    free = true;
  const heroRead = hero.client.request;
  hero.client.request = async (name, body, ...args) => {
    assertMilitarySpendAllowed(hero.client, name, body);
    if (name === 'DailyTaskInfoRequest') return { dailyTask: [{ id: 1002, progress: 0, targetProgress: 3 }] };
    if (name === 'AllHeroRequest') return { heroes: [] };
    if (name === 'RecruitInfoRequest')
      return { hero: { recruitTimes, freeEndTimeSeconds: free ? 0 : 2100000000 } };
    if (name === 'RecruitStartRequest') {
      recruitTimes++;
      hero.writes.push(body.way);
      if (body.way === 1) free = false;
      else {
        assert.equal(body.way, 2);
        hero.bag.抽卡券--;
        hero.mine.score += 60;
      }
      return { recruitData: { recruitTimes, freeEndTimeSeconds: 2100000000 } };
    }
    return heroRead(name, body, ...args);
  };
  const roundHero = () =>
    runLoop(
      hero.client,
      { RecruitStartRequest: {}, RecruitStartResponse: {} },
      {
        config,
        player: hero.player,
        rounds: 1,
        allowMutate: true,
        isEnabled: (k) => ['ticketRecruit', 'freeRecruit'].includes(k),
        getSettings: hero.ctx.settings,
        usageLedger: hero.ctx.ledger,
        sleep: async () => {}
      }
    );
  function setDay(f, isoDate, subjectId) {
    const serverTime = Date.parse(isoDate + 'T12:00:00+08:00');
    f.client.serverClockOffsetMs = serverTime - Date.now();
    Object.assign(f.raw, { subjectId, settleTime: serverTime / 1000 + 40000, gotDailyRewardIdx: 4 });
  }
  setDay(hero, '2026-12-09', 4);
  await roundHero();
  assert.equal(hero.bag.抽卡券, 100);
  assert.deepEqual(hero.writes, [1]);
  setDay(hero, '2026-12-13', 5);
  hero.mine.score = 1880;
  await roundHero();
  assert.equal(hero.bag.抽卡券, 99);
  assert.equal(hero.mine.score, 1940);
  await roundHero();
  await roundHero();
  assert.equal(hero.raw.gotDailyRewardIdx, 5);
  assert.equal(hero.bag.抽卡券, 98);
  assert.deepEqual(hero.writes, [1, 2, 2, 'GetDailyRewardRequest']);
  hero.settings.military.enabled = false;
  await roundHero();
  assert.equal(hero.bag.抽卡券, 95);
  console.log('通过：周三免费招募，周日差120分只用2张留98张，关闭军备后恢复原日常招募');

  const antique = fixture();
  config.tables.ModuleOpenCfg.data.push({ moduleId: '藏品', playerLevel: 1 });
  setDay(antique, '2026-12-09', 4);
  antique.mine.score = 1970;
  Object.assign(antique.settings.military, { overrideSettle: 0, day3: 'reward' });
  Object.assign(antique.settings.antique, { enabled: true, star: true, starQualities: ['BLUE'] });
  antique.bag.测试藏品碎片 = 10;
  let star = 0;
  const readAntique = antique.client.request;
  const ap = Object.fromEntries(
    [
      'AllAntiqueRequest',
      'AllAntiqueResponse',
      'AllItemRequest',
      'AllItemResponse',
      'AllResourceRequest',
      'AllResourceResponse',
      'AntiqueStarUpRequest'
    ].map((k) => [k, {}])
  );
  antique.client.request = (name, ...args) =>
    name === 'AllAntiqueRequest'
      ? Promise.resolve({ antiques: [{ id: '测试藏品', star }], suits: [], masterLv: 1 })
      : readAntique(name, ...args);
  antique.client.sendWatch = async (name, body) => {
    assertMilitarySpendAllowed(antique.client, name, body);
    assert.equal(name, 'AntiqueStarUpRequest');
    star++;
    antique.bag.测试藏品碎片 -= 2;
    antique.mine.score += 30;
    antique.writes.push(name);
  };
  const ordinaryAntique = () =>
    runAntiqueUpgrade(antique.client, ap, config, antique.player, {
      getSettings: antique.ctx.settings,
      ledger: antique.ctx.ledger
    });
  await withAutomaticTasks(antique.client, antique.ctx.settings, async () => {
    await ordinaryAntique();
    assert.equal(star, 0);
    await runMilitaryRace(antique.client, ap, config, antique.ctx);
    await ordinaryAntique();
    await runMilitaryRace(antique.client, ap, config, antique.ctx);
  });
  assert.equal(star, 1);
  assert.equal(antique.bag.测试藏品碎片, 8);
  assert.equal(antique.raw.gotDailyRewardIdx, 5);
  assert.deepEqual(antique.writes, ['AntiqueStarUpRequest', 'GetDailyRewardRequest']);
  console.log('通过：周三藏品养成开启，军备补到末档后其他自动入口保留碎片');

  const transport = new GameClient({ protocol: {} }),
    live = { military: { enabled: false } },
    frames = [];
  transport.codec.encode = (name, seq, body) => ({ name, body });
  transport.socket = { readyState: 1, send: (x) => frames.push(x.name) };
  let release;
  transport.readGate = new Promise((resolve) => {
    release = resolve;
  });
  const queued = withAutomaticTasks(
    transport,
    () => live,
    () => transport.sendWatch('HeroStarUpRequest', {}, { window: 0 })
  );
  live.military.enabled = true;
  transport.readGate = null;
  release();
  await assert.rejects(queued, (e) => e.notSent && e.code === 'AUTOMATION_SKIP');
  assert.deepEqual(frames, []);
  await withAutomaticTasks(
    transport,
    () => live,
    async () => {
      for (const req of [
        'AntiqueStarUpRequest',
        'FinishWorkerOrderRequest',
        'MakeEquipRequest',
        'PetBreedRequest',
        'SpeedUpFleetRequest'
      ])
        assert.throws(
          () => transport.send(req, {}),
          (e) => e.request === req && e.notSent
        );
      transport.send('RecruitStartRequest', { way: 5 });
      transport.send('SpeedUpFactoryProduceRequest', { speedUp: { type: 3 } });
      assert.equal(militaryHold(hero.client, 'HeroStarUpRequest'), null);
      const step = { request: 'HeroStarUpRequest', body: { heroId: 'A' } };
      withReviewedMilitaryStep(transport, step, () => {
        assert.equal(militaryHold(transport, step.request, step.body), null);
        assert(militaryHold(transport, step.request, { heroId: 'B' }));
        assert(militaryHold(transport, 'PetBreedRequest', step.body));
      });
      live.military.enabled = false;
      transport.send('HeroStarUpRequest', {});
    }
  );
  live.military.enabled = true;
  transport.send('HeroStarUpRequest', {});
  assert.deepEqual(frames, [
    'RecruitStartRequest',
    'SpeedUpFactoryProduceRequest',
    'HeroStarUpRequest',
    'HeroStarUpRequest'
  ]);
  console.log('通过：排队后开启军备会在发送前拦截；免费广告、其他账号、手动单项与关闭后恢复均正确');

  const weekly = fixture();
  const growing = { level: 1, buildingId: '1农田', farm: { productId: '麦', ripeTime: weekly.now + 600 } };
  weekly.buildings.splice(0, weekly.buildings.length, growing);
  Object.assign(weekly.raw, { subjectId: 6, gotDailyRewardIdx: 0 });
  Object.assign(weekly.settings.military, { overrideSubject: 6, overrideGoal: 'reward',
    budgetDay: 1, budgetSettle: 123, budgetSubject: 7, acceleratorLimit: 5000, diamondLimit: 3000 });
  weekly.mine.score = 89;
  weekly.client.sendWatch = async (name, body) => {
    assert.equal(name, 'FarmSpeedUpRequest');
    assert.equal(body.param.type, 2);
    const count = body.param.useNum;
    weekly.bag.加速器 -= count;
    growing.farm.ripeTime -= count * 60;
    weekly.mine.score += count * 5;
    weekly.writes.push(count);
  };
  const weeklyRead = weekly.client.request;
  weekly.client.request = async (name, ...args) => {
    const response = await weeklyRead(name, ...args);
    if (name === 'GetDailyRewardRequest') weekly.raw.gotDailyRewardIdx = [100,500,1000,1500,2000].filter(n=>weekly.mine.score>=n).length;
    return response;
  };
  const runWeekly = () => runMilitaryRace(weekly.client, { FarmSpeedUpRequest: {} }, config, weekly.ctx);
  await runWeekly();
  assert.deepEqual(weekly.writes, []);
  Object.assign(weekly.settings.military,{ farmAccelerators:'reward', dailyAcceleratorLimit:5000, dailyDiamondLimit:2000 });
  Object.assign(weekly.settings.resources,{allowDiamonds:true,diamondDailyLimit:2000});
  weekly.settings.resources.keepAccelerators = 28;
  await runWeekly();
  assert.deepEqual(weekly.writes, []);
  weekly.settings.resources.keepAccelerators = 0;
  weekly.bag.加速器 = 5000;
  for (let i=0;i<7 && weekly.raw.gotDailyRewardIdx<5;i++) {
    await runWeekly();
    if (growing.farm.ripeTime <= weekly.now) growing.farm.ripeTime = weekly.now + 60000;
  }
  await runWeekly();
  assert.equal(weekly.bag.加速器, 5000 - Math.ceil((2000-89)/5));
  assert.equal(weekly.raw.gotDailyRewardIdx, 5);
  assert.equal(weekly.ctx.ledger.snapshot().counters.diamonds, undefined);
  assert(weekly.writes.filter(n=>typeof n==='number').length >= 2);
  console.log('通过：种田日过期预算不会复用，跨批次补齐五档，不花钻石，不突破保留量，领第五档后停止');

  // 使用高房间门槛，全日只差 5 分。验证第 4800 个可以用，第 4801 个不能借用常规额度或钻石。
  for (const used of [4799,4800]) {
    const cap = fixture();
    Object.assign(cap.raw, {subjectId:6,gotDailyRewardIdx:4});
    Object.assign(cap.settings.military,{overrideSubject:6, overrideGoal:'reward',
      dailyAcceleratorLimit:5000, dailyDiamondLimit:2000, farmAccelerators:'reward'});
    Object.assign(cap.settings.resources,{allowDiamonds:true,diamondDailyLimit:2000});
    cap.ctx.ledger.confirm(cap.ctx.ledger.reserve({militaryAccelerators:used}));
    const high = structuredClone(config);
    high.tables.CrossRankDailyRwdCfg.data.filter(r=>r.subjectId===6).forEach((r,i)=>r.needScore=[1500,6000,12000,18000,24000][i]);
    cap.mine.score=23995;
    const plot={level:1,buildingId:'1农田',farm:{productId:'麦',ripeTime:cap.now+60}};
    cap.buildings.splice(0,cap.buildings.length,plot);
    cap.client.sendWatch=async (name,body)=>{
      assert.equal(name,'FarmSpeedUpRequest');
      assert.deepEqual(body.param,{type:2,useNum:1});
      cap.writes.push(name);
      cap.mine.score+=5;
      cap.bag.加速器--;
      plot.farm.ripeTime-=60;
    };
    await runMilitaryRace(cap.client,{FarmSpeedUpRequest:{}},high,cap.ctx);
    assert.deepEqual(cap.writes,used===4799?['FarmSpeedUpRequest','GetDailyRewardRequest']:[]);
    assert.equal(cap.ctx.ledger.snapshot().counters.militaryAccelerators,4800);
    assert.equal(cap.ctx.ledger.snapshot().counters.diamonds,undefined);
  }
  console.log('通过：种田专用上限严格为 4800 个，禁止借用常规额度或钻石');
  // 其它军备日复用每日额度。只剩 2 个加速器和 8 颗全局可用钻石时，按实际余额补最后 30 分。
  const daily = fixture();
  Object.assign(daily.raw, { subjectId: 2, gotDailyRewardIdx: 4 });
  Object.assign(daily.settings.military, { overrideSubject: 2, overrideGoal: 'reward',
    farmAccelerators:'reward', dailyAcceleratorLimit:5000, dailyDiamondLimit:2000 });
  Object.assign(daily.settings.resources,{allowDiamonds:true,diamondDailyLimit:2000});
  const ledger = daily.ctx.ledger;
  ledger.confirm(ledger.reserve({militaryAccelerators:4998,diamonds:1992}));
  daily.mine.score = 1970;
  const forging = { level: 1, buildingId: '1装备厂', equipMaking: { makeId: 123, finishTime: daily.now + 360 } };
  daily.buildings.splice(0,daily.buildings.length,forging);
  const baseRead = daily.client.request;
  let rubies = 100;
  daily.client.request = async (name,...args) => {
    const reply = await baseRead(name,...args);
    if(name==='AllResourceRequest')reply.list[1].amount = rubies;
    return reply;
  };
  daily.client.sendWatch = async (name, body) => {
    assert.equal(name,'SpeedMakeEquipRequest');
    const item = body.speedUp.type === 2;
    const minutes = item ? body.speedUp.useNum : Math.ceil((forging.equipMaking.finishTime - daily.now)/60);
    const n = item ? minutes : minutes * 2;
    if(item)daily.bag.加速器 -= n;
    else rubies -= n;
    daily.mine.score += n*3;
    forging.equipMaking.finishTime -= minutes*60;
    daily.writes.push([body.speedUp.type,n]);
  };
  const runDaily = () => runMilitaryRace(daily.client, {SpeedMakeEquipRequest:{}},config,daily.ctx);
  await runDaily(); await runDaily(); await runDaily();
  assert.deepEqual(daily.writes, [[2,2],[1,8],'GetDailyRewardRequest']);
  assert.equal(ledger.snapshot().counters.militaryAccelerators,5000);
  assert.equal(ledger.snapshot().counters.diamonds,2000);
  assert.equal(ledger.snapshot().counters.militaryDiamonds,8);
  assert.equal(daily.raw.gotDailyRewardIdx,5);
  console.log('通过：非种田日跨批次复核加速器和全局钻石已用额度，补到第五档停止');

  const farm = fixture(),
    day = farm.settings.military.overrideDay;
  farm.raw.subjectId = 6;
  Object.assign(farm.settings.military, {
    overrideSubject: 6,
    budgetSettle: farm.raw.settleTime,
    budgetSubject: 6,
    budgetDay: day,
    acceleratorLimit: 8,
    diamondLimit: 8
  });
  Object.assign(farm.settings.resources, {
    allowDiamonds: true,
    diamondDailyLimit: 8,
    diamondThreshold: 92,
    keepAccelerators: 28
  });
  farm.raw.rankList.slice(0, 3).forEach((r, i) => (r.score = [49, 39, 9][i]));
  const crop = { level: 1, buildingId: '1农田', farm: { productId: '麦', ripeTime: farm.now + 600 } };
  farm.buildings.splice(0, farm.buildings.length, crop);
  const readFarm = farm.client.request;
  let diamonds = 100;
  farm.client.request = (name, ...args) =>
    name === 'AllResourceRequest'
      ? {
          list: [
            { res: 3, amount: 20000 },
            { res: 4, amount: diamonds }
          ]
        }
      : readFarm(name, ...args);
  farm.client.sendWatch = async (name, body) => {
    assert.equal(name, 'FarmSpeedUpRequest');
    const n = body.param.type === 2 ? body.param.useNum : Math.ceil((crop.farm.ripeTime - farm.now) / 60);
    if (body.param.type === 2) farm.bag.加速器 -= n;
    else diamonds -= n;
    crop.farm.ripeTime -= 60 * n;
    farm.mine.score += n * 5;
    farm.writes.push(body.param.type);
    farm.raw.rankList.sort((a, b) => b.score - a.score).forEach((r, i) => (r.rank = i + 1));
  };
  const runFarm = () => runMilitaryRace(farm.client, { FarmSpeedUpRequest: {} }, config, farm.ctx);
  await runFarm();
  await runFarm();
  await runFarm();
  assert.deepEqual(farm.writes, [2, 1]);
  assert.equal(farm.bag.加速器, 28);
  assert.equal(diamonds, 92);
  assert.equal(farm.ctx.ledger.snapshot().counters.diamonds, 8);
  const freshDay = militaryState(config, farm.raw, farm.player, farm.now + 86400, farm.settings);
  assert.equal(freshDay.target, 'reward');
  console.log('通过：真实执行路径先用加速器，再花授权钻石，达到全局保留线与目标即停，本期目标跨日失效');
  for (const scenario of ['海兽培养', '追分中', '已达标', '跳过', '分组中', '读取失败', '关闭', '换日', '军备未决', '缺料']) {
    const { client, settings, raw, player, ctx, writes, bag } = fixture();
    settings.cargo.enabled = true;
    raw.subjectId = ['追分中', '已达标', '跳过', '分组中'].includes(scenario) ? 1 : 3;
    raw.grouping = scenario === '分组中';
    raw.gotDailyRewardIdx = scenario === '已达标' ? 5 : 0;
    settings.military.overrideSubject = raw.subjectId;
    settings.military.overrideGoal = scenario === '跳过' ? 'skip' : 'reward';
    if (scenario === '军备未决') ctx.ledger.reserve({ cargoLoads: 1 }, {}, {}, {
      uniqueKey: 'arms-spend:sample', details: { owner: player.worldId + '/' + player.playerId,
        kind: 'militarySpend', request: 'FillCargoShipRequest', key: 'cargo:1:0' }
    });
    bag.煎锅 = scenario === '缺料' ? 3 : 4;
    const gold = [{ id: 'GOLD', num: 3404 }];
    const ship = { index: 1, status: 0, orderItem: [
      { asset: { id: '煎锅', num: 4 }, filled: false, reward: { asset: gold } }
    ] };
    const arrived = { index: 2, status: 2, reward: gold };
    const sailing = { index: 3, status: 1, arriveTime: raw.settleTime + 3600 };
    const read = client.request, logs = [];
    client.request = async (name, body, response, timeout, opts) => {
      if (name === 'CrossRankInfoRequest' && scenario === '读取失败') throw Error('榜单不可用');
      if (name === 'WeekInfoRequest') return { activityTime: [] };
      if (name === 'CargoShipsRequest') return structuredClone({ ship: [ship, arrived, sailing] });
      if (['FillCargoShipRequest', 'DrawShipRewardRequest'].includes(name)) {
        assertMilitarySpendAllowed(client, name, body);
        assert(opts.beforeSend());
        writes.push(name);
        if (name === 'FillCargoShipRequest') {
          assert.deepEqual(body, { shipIndex: 1, cargoIndex: [1] });
          bag.煎锅 -= 4;
          ship.orderItem[0].filled = true;
          ship.status = 1;
        } else arrived.status = 0;
        return { reward: { asset: gold } };
      }
      return read(name);
    };
    const guard = createActionGuard(client, ctx.settings, ctx.ledger, { player });
    await withAutomaticTasks(client, ctx.settings, () => serviceCargo(client, { ...config, materialName: id => id }, {
      enabled: () => true, getSettings: ctx.settings, ledger: ctx.ledger, player,
      beforeAction: async (action) => {
        const ticket = await guard.before(action);
        if (scenario === '关闭') settings.cargo.enabled = false;
        if (scenario === '换日') client.serverClockOffsetMs = 86400_000;
        return ticket;
      },
      afterAction: guard.after, cancelAction: guard.cancel,
      log: (label, entry) => logs.push(entry?.reason || label)
    }));
    if (['海兽培养', '已达标', '跳过', '分组中'].includes(scenario)) {
      assert.deepEqual(writes, ['FillCargoShipRequest', 'DrawShipRewardRequest'], scenario);
      assert.equal(ctx.ledger.confirmedCounters().cargoLoads, 1);
      assert.match(logs.join(' '), /出发/);
      assert.match(logs.join(' '), /运输中.*北京时间/);
    } else if (['军备未决', '缺料'].includes(scenario)) {
      assert.deepEqual(writes, ['DrawShipRewardRequest'], scenario);
      assert.match(logs.join(' '), scenario === '缺料' ? /煎锅/ : /待确认/);
    } else {
      assert.deepEqual(writes, [], scenario);
      assert.equal(ctx.ledger.snapshot().counters.cargoLoads ?? 0, 0);
      if (scenario === '读取失败' || scenario === '追分中') assert.match(logs.join(' '), /军备/);
    }
  }
  console.log('通过：贸易港仅在当期军备需贸易积分时让出金币动作，缺料和未决分船处理，换日及关闭撤销预留');
  const loop = fixture();
  Object.assign(loop.settings.loop, { world: false, heroes: false, tasks: false });
  loop.settings.league.autoClimb = false;
  await runLoop(
    loop.client,
    { PetLevelUpRequest: {} },
    {
      config,
      player: loop.player,
      rounds: 1,
      allowMutate: true,
      isEnabled: () => false,
      getSettings: loop.ctx.settings,
      usageLedger: loop.ctx.ledger,
      sleep: async () => {}
    }
  );
  assert.deepEqual(loop.writes, ['PetLevelUpRequest']);
  console.log('通过：保存的军备周计划从正常挂机主轮执行，旧领奖开关关闭也能追分');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
