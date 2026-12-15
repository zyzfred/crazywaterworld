import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultSettings, validateSettings } from '../src/automation-settings.mjs';
import { exactAutomationId } from '../src/automation-policy.mjs';
import { bridgeFleetReservations } from '../src/fleet-availability.mjs';
import { isFleetReserved } from '../src/fleet-reservations.mjs';
import { createUsageLedger } from '../src/usage-ledger.mjs';
import { bossEditorView, readBossLoadout, refreshBossCores } from '../src/world-boss-loadout.mjs';
import { bindBossPresetFleets, bossPresetStatus, bossPresetWindow, previewBossPreset, tickBossPreset } from '../src/world-boss-preset.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'boss-preset-'));
const now = Date.parse('2026-12-11T13:10:00Z');
const player = { worldId: 123, playerId: 456, level: 100, mainlineStage: 100 };
const A = '9007199254740993', B = '9007199254740994';
const config = { tables: Object.fromEntries(Object.entries({
  ModuleOpenCfg: ['世界', '英雄装备', '英雄徽章'].map(moduleId => ({ moduleId, playerLevel: 1 })),
  WorldParamCfg: [{ paramName: '进攻首领消耗汽油', paramValue: 300 }],
  FormationHeroNumCfg: [{ mainlineStage: 1, heroNum: 5 }],
  FormationTypePositionCfg: [0, 1, 2].map(x => ({ id: 1, position: [x, 0] })),
  HeroCfg: ['主力', '备用', '巨轮队员', '原队员'].map(id => ({ id, career: '法师' })),
  EquipCfg: [{ id: '法杖', type: '武器' }],
  EquipAttrCfg: [{ id: '法杖', star: '0', baseAttrs: [['基础法强', 125]], growAttrs: [['基础法强', 2.4]] }],
  HeroBadgeCfg: [{ id: '徽牌', career: '法师' }],
  HeroBadgeAttrCfg: [{ id: '徽牌', star: 0, baseAttrs: [['基础法强', 11]], growAttrs: [['基础法强', 0.9]] }],
  AdditionAttrOverviewCfg: [{ id: '基础法强', name: '技能强度', type: '数值' },
    { id: '法强百分比', name: '技能强度', type: '百分比', enhanceAttr: 'attriGain_abilityPower_ratio' }],
  HeroBadgeUnlockCfg: [{ pos: 1, level: 1 }, { pos: 2, level: 70 }, { pos: 3, level: 90 }],
  SmallChipCfg: [{ id: '输出芯片', showName: '输出芯片', type: '攻击' }],
  BigChipCfg: [{ id: '1级咸鱼核芯', level: 1, type: '咸鱼核芯' }, { id: '2级咸鱼核芯', showName: '咸鱼核芯', level: 2, type: '咸鱼核芯' }],
  ItemCfg: [{ id: '2级咸鱼核芯', show_name: '渔获核芯·传说1阶' }],
  ChipUnlockCfg: [{ pos: 1, unlockLv: 50 }, { pos: 5, unlockLv: 50 }],
}).map(([key, data]) => [key, { data }])) };
const slot = (heroId, x = 0) => ({ heroId, pos: { x, y: 0 } });
const clone = value => structuredClone(value);
let serial = 0;

function fixture() {
  const settings = defaultSettings();
  const preset = { presetId: 1, heroes: [
    { heroId: '主力', x: 0, y: 0, equipment: [{ type: '武器', uid: A }], badges: [{ pos: 1, uid: B }], chips: [{ pos: 1, id: '输出芯片' }] },
  ] };
  Object.assign(settings.worldBoss, { enabled: true, usePreset: true, preset, fleetIds: ['2远征船'] });
  const fleet = (n, info = {}) => ({ buildingId: n + '远征船', state: 1, maxDura: 100, durability: 100, curGridIdx: 0, ...info });
  const state = {
    fleets: [fleet(1, { durability: 10 }), fleet(2, { state: 2, treasureLootUid: 999 }), fleet(3)],
    formations: [
      { presetId: 1, petUid: 5, heroPositions: [slot('主力'), slot('备用', 1)] },
      { presetId: 1, petUid: 0, heroPositions: [slot('巨轮队员')] },
      { presetId: 1, petUid: 7, heroPositions: [slot('原队员')] },
    ],
    heroes: ['主力', '备用', '巨轮队员', '原队员'].map(heroId => ({ heroId, level: 80, exclusive: { level: 50 }, equips: [], badges: [], chips: [] })),
    count: 0, reports: [], fail: null, writes: [], time: now,
  };
  state.heroes[1].equips = [{ uid: A, equipId: '法杖' }];
  state.heroes[1].badges = [{ uid: B, pos: 1, badgeId: '徽牌' }];
  state.heroes[1].chips = [{ pos: 1, chipId: '输出芯片' }];
  const client = {
    connected: true,
    get serverClockOffsetMs() { return state.time - Date.now(); },
    async request(name, body, _reply, _timeout, { beforeSend } = {}) {
      if (name === 'OnWaterRequest') return { building: state.formations.map((formation, i) =>
        ({ buildingId: (i + 1) + '远征船', level: 1, fleet: { formation: clone(formation) } })) };
      if (name === 'MyFleetsRequest') return { fleets: clone(state.fleets) };
      if (name === 'AllHeroRequest') return { heroes: clone(state.heroes) };
      if (name === 'MyFormationPresetRequest') return { ids: [1] };
      if (name === 'AllItemRequest') return { items: [{ itemId: '汽油', num: 1000 }, { itemId: '输出芯片', num: 1 }, { itemId: '2级咸鱼核芯', num: 1 }] };
      if (name === 'EquipsRequest') return { equip: [{ uid: A, equipId: '法杖' }] };
      if (name === 'BadgesRequest') return { badge: [{ uid: B, badgeId: '徽牌' }] };
      if (name === 'WorldBossInfoRequest') return { info: { bossId: 1, gridIdx: 100, bestDamage: 999999 } };
      if (name === 'CounterInfoRequest') return { counters: [{ type: 'DAILY_WORLD_BOSS_TIMES', num: state.count, updateTime: Math.floor(state.time / 1000) }] };
      if (name === 'CampaignReportsRequest') return { reports: clone(state.reports), total: state.reports.length };
      assert.equal(name, 'ChallengeWorldBossRequest');
      assert(beforeSend());
      assert.deepEqual(body.fleetBuildingIds, ['3远征船']);
      state.writes.push(name);
      state.count++;
      Object.assign(state.fleets[2], { state: 2, targetGridIdx: 100 });
      if (state.fail === 'challenge') throw Error('派遣回执丢失');
      return {};
    },
    async sendWatch(name, body, { beforeSend }) {
      assert(beforeSend(), '发送前授权');
      state.writes.push(name + ':' + (body.buildingId ?? body.heroId));
      if (name === 'FleetSaveFormationRequest') state.formations[Number(body.buildingId[0]) - 1] = clone(body.formation);
      else {
        const hero = state.heroes.find(hero => hero.heroId === body.heroId);
        if (name.endsWith('EquipRequest')) {
          if (name.startsWith('Put')) hero.equips.push({ uid: exactAutomationId(body.uid), equipId: '法杖' });
          else hero.equips = [];
        } else if (name.endsWith('BadgeRequest')) {
          if (name.startsWith('Put')) hero.badges.push({ uid: exactAutomationId(body.uid), pos: body.pos, badgeId: '徽牌' });
          else hero.badges = [];
        } else if (name.endsWith('ChipRequest')) {
          if (name.startsWith('Put')) hero.chips.push({ pos: body.pos, chipId: body.chipId });
          else hero.chips = [];
        } else assert.fail(name);
      }
      if (state.fail === name) {
        state.fail = null;
        throw Error('换装后断线');
      }
    },
  };
  const file = path.join(dir, 'ledger-' + ++serial + '.json');
  const journal = () => createUsageLedger('模拟账号', { file, now: () => state.time });
  let ledger;
  const reload = () => {
    ledger = journal();
    bindBossPresetFleets(client, ledger, player);
    bridgeFleetReservations(client, () => settings, ledger, exactAutomationId(player.worldId));
  };
  reload();
  const tick = () => tickBossPreset(client, {}, config, player, { getSettings: () => settings, ledger, enabled: () => true,
    report: entry => { if (!state.fail && entry.error && !/断线|回执/.test(entry.error)) assert.fail(entry.error); } });
  return { state, settings, client, reload, tick, get ledger() { return ledger; }, status: () => bossPresetStatus(ledger, player) };
}

const comparable = state => ({
  heroes: clone(state.heroes),
  formations: state.formations.map(form => ({ ...form, petUid: exactAutomationId(form.petUid) ?? '0' })),
});
async function until(f, phase, limit = 18) {
  for (let i = 0; i < limit && f.status()?.phase !== phase; i++) await f.tick();
  assert.equal(f.status()?.phase, phase, JSON.stringify(f.status()));
}

try {
  for (const failure of [null, 'PutOnBadgeRequest', 'challenge']) {
    const f = fixture(), original = comparable(f.state);
    f.state.fail = failure;
    const read = bossEditorView(await readBossLoadout(f.client, config, player), config);
    assert.equal(read.sources.length, 3);
    assert.equal(read.sources[0].preset.heroes[1].equipment[0].uid, A);
    assert.deepEqual(validateSettings(f.settings).worldBoss.preset, f.settings.worldBoss.preset);
    const preview = await previewBossPreset(f.client, config, player, f.settings, f.ledger);
    assert.equal(preview.fleet, '3远征船');
    assert.deepEqual(f.state.writes, []);
    await f.tick();
    f.reload();
    await until(f, 'battle');
    assert(isFleetReserved(f.client, '1远征船'));
    assert(isFleetReserved(f.client, '3远征船'));
    assert(!isFleetReserved(f.client, '2远征船'));
    assert.equal(f.state.writes.filter(name => name === 'ChallengeWorldBossRequest').length, 1);
    assert.deepEqual(f.state.formations[2].heroPositions, [slot('主力')]);
    assert.equal(f.state.heroes[0].badges[0].uid, B);
    assert.equal(f.state.heroes[0].chips[0].chipId, '输出芯片');
    f.state.reports = [{ uid: 789, createTime: Math.floor(f.state.time / 1000), type: 5, worldBoss: { bossId: 1, damage: 2600 } }];
    Object.assign(f.state.fleets[2], { state: 1, targetGridIdx: 0 });
    f.state.time += 86400000;
    f.reload();
    await until(f, 'done');
    assert.equal(f.status().damage, 2600);
    assert(!isFleetReserved(f.client, '1远征船'));
    assert.deepEqual(comparable(f.state), original);
    assert(!f.state.writes.some(name => name.includes('2远征船')));
    console.log('通过：动态使用三队，保留巨轮任务，精确还原，故障=' + (failure ?? '无'));
  }

  const upgraded = fixture();
  const originalPreset = upgraded.settings.worldBoss.preset;
  originalPreset.heroes[0].chips.push({ pos: 5, id: '1级咸鱼核芯' });
  const upgradedPlan = await previewBossPreset(upgraded.client, config, player, upgraded.settings, upgraded.ledger);
  assert.equal(upgradedPlan.preset.heroes[0].chips[1].id, '2级咸鱼核芯');
  assert.equal(originalPreset.heroes[0].chips[1].id, '1级咸鱼核芯');
  const context = await readBossLoadout(upgraded.client, config, player);
  const item = context.items.find(item => item.core);
  context.items.push({ ...item, id: '3级咸鱼核芯', level: 3 });
  assert.equal(refreshBossCores(context, config, originalPreset).upgrades.length, 0);
  context.items[context.items.length - 1].type = '另一系列';
  assert.equal(refreshBossCores(context, config, originalPreset).upgrades.length, 1);
  context.items.push({ ...item, id: '1级咸鱼核芯', level: 1 });
  assert.equal(refreshBossCores(context, config, originalPreset).upgrades.length, 0);
  await tickBossPreset(upgraded.client, {}, config, player, { getSettings: () => upgraded.settings,
    ledger: upgraded.ledger, enabled: () => true, onCoreUpgrade(original, next) {
      assert.equal(original, originalPreset);
      upgraded.settings.worldBoss.preset = next;
      return true;
    } });
  assert.deepEqual(upgraded.settings.worldBoss.preset, upgradedPlan.preset);
  assert.deepEqual(upgraded.state.writes, []);
  await until(upgraded, 'battle');
  assert(upgraded.state.heroes[0].chips.some(c => c.pos === 5 && c.chipId === '2级咸鱼核芯'));
  console.log('通过：同系列唯一升级更新预设后重新核查出战，原级可用、候选冲突或异系不替换');
  const late = fixture();
  Object.assign(late.settings.worldBoss,{presetStart:'07:00',presetEnd:'07:30'});
  late.state.time=Date.parse('2026-12-11T02:00:00Z');
  await until(late,'battle');
  assert.equal(late.state.count,1);
  assert.deepEqual(late.state.formations[2].heroPositions,[slot('主力')]);
  console.log('通过：错过早间窗口，仍按保存的预设补打一次');
  const postRead = fixture();
  const read = postRead.client.request;
  let lostRead = false;
  postRead.client.request = async function(name, ...args) {
    if (name === 'CounterInfoRequest' && postRead.state.count && !lostRead) {
      lostRead = true;
      throw Object.assign(Error('计数回执未发送'), { notSent: true, request: name });
    }
    return read(name, ...args);
  };
  await until(postRead, 'battle');
  postRead.reload();
  assert(Object.keys(postRead.ledger.keyRecords()).some(k => k.startsWith('world-boss:')));
  Object.assign(postRead.state.fleets[2], { state: 1, targetGridIdx: 0 });
  await until(postRead, 'done');
  await postRead.tick();
  assert(lostRead);
  assert.equal(postRead.state.writes.filter(name => name === 'ChallengeWorldBossRequest').length, 1);
  console.log('通过：派遣后回读未发出不会撤销首战票据，重启后继续核对且不重复出战');
  const manual=fixture();manual.state.count=1;await manual.tick();
  assert.equal(manual.status().phase,'done');assert.deepEqual(manual.state.writes,[]);
  const standby=fixture();
  Object.assign(standby.settings.worldBoss,{presetStart:'07:00',presetEnd:'07:30',fleetIds:['3远征船']});
  standby.state.time=Date.parse('2026-12-11T11:10:00Z');standby.state.fleets[0].state=2;
  await standby.tick();await standby.tick();standby.reload();await standby.tick();
  assert.equal(standby.state.count,1);
  assert.deepEqual(standby.state.writes,['ChallengeWorldBossRequest']);
  const denied=fixture();
  Object.assign(denied.settings.worldBoss,{presetStart:'07:00',presetEnd:'07:30',fleetIds:['2远征船']});
  denied.state.time=standby.state.time;denied.state.fleets[0].state=2;
  await denied.tick();assert.deepEqual(denied.state.writes,[]);
  const noSelection=fixture();
  Object.assign(noSelection.settings.worldBoss,{presetStart:'07:00',presetEnd:'07:30',fleetIds:[]});
  noSelection.state.time=standby.state.time;noSelection.state.fleets[0].state=2;
  await noSelection.tick();assert.deepEqual(noSelection.state.writes,[]);
  const early=fixture();early.state.time=Date.parse('2026-12-11T00:20:00Z');await early.tick();
  assert.deepEqual(early.state.writes,[]);
  console.log('通过：备战开始前不抢跑，已有战绩不重复，晚间预设阻塞时用勾选舰队');
  const wait = fixture();
  wait.state.fleets[0].state = 2;
  await wait.tick();
  assert.match(wait.status().text, /1远征船.*主力/);
  assert.deepEqual(wait.state.writes, []);
  wait.state.time = Date.parse('2026-12-11T13:30:00Z');
  await until(wait, 'done');
  assert.deepEqual(wait.state.writes, []);
  console.log('通过：只有所需英雄在途才阻断，截止后不发挑战');

  const cutoff = fixture(), before = comparable(cutoff.state);
  await cutoff.tick();
  assert(cutoff.state.writes.length > 0);
  cutoff.state.time = Date.parse('2026-12-11T13:30:00Z');
  await until(cutoff, 'done');
  assert.deepEqual(comparable(cutoff.state), before);
  assert(!cutoff.state.writes.includes('ChallengeWorldBossRequest'));
  console.log('通过：换装途中到点，撤销已写步骤后释放舰队');

  const editor = fixture();
  editor.state.heroes[1].badges[0].attr = { attr: 6, value: 0.075 };
  editor.state.heroes[1].equips[0].rerollAttrs = [{ attr: 6, value: 0.135 }];
  const model = bossEditorView(await readBossLoadout(editor.client, config, player, { attriGain_abilityPower_ratio: 6 }), config);
  assert.deepEqual(model.items.find(item => item.kind === 'badge').badgeAttributes, {
    base: ['技能强度 +11'], growth: ['技能强度 +0.9'], affix: '技能强度 +7.5%', rerolls: [],
  });
  assert.deepEqual(model.items.find(item => item.kind === 'equipment').equipmentAttributes, {
    base: ['技能强度 +125'], growth: ['技能强度 +2.4'], affix: '', rerolls: ['技能强度 +13.5%'],
  });
  assert.equal(model.items.find(item => item.core).name, '渔获核芯·传说1阶');
  const script = readFileSync(new URL('../src/settings-ui.js', import.meta.url), 'utf8');
  const sharedBoard = readFileSync(new URL('../src/ui/league-board.js', import.meta.url), 'utf8');
  const gearEditor = readFileSync(new URL('../src/ui/formation-gear.js', import.meta.url), 'utf8');
  const nodes = (tag, textContent = '') => ({
    tag, textContent, children: [], dataset: {}, isConnected: true, classList: { toggle() {} },
    append(...children) { for (const child of children) { const index = this.children.indexOf(child); if (index >= 0) this.children.splice(index, 1); this.children.push(child); child.parent = this; } },
    remove() { this.parent.children = this.parent.children.filter(child => child !== this); },
    get firstElementChild() { return this.children[0]; },
    replaceChildren(...children) { this.children = []; this.append(...children); }, setAttribute(key, value) { this[key] = value; },
    removeAttribute(key) { delete this[key]; }, focus() {},
  });
  const tested = new Function('model', 'node', sharedBoard + '\n' + gearEditor + '\n' + script.slice(script.indexOf('function configBossPreset(')) + `
    let saved = null, posts = 0;
    const current = 'a', configEditor = { owner: current };
    const document = { createElement: node, createElementNS: (ns, name) => node(name) };
    const el = (tag, _class, text) => node(tag, text);
    const clear = parent => { parent.replaceChildren(); return parent; };
    const call = async path => { if(path !== '/api/world-boss/preset') throw Error(path); return model; };
    const configButton = (label, onclick) => Object.assign(node('button', label), { onclick });
    const configGet = () => saved;
    const configSet = (field, draft) => { if(field !== 'worldBoss.preset') throw Error(field); saved = draft; };
    const configFlush = async () => { posts++; return true; };
    return { root: configBossPreset('boss-demo'), saved: () => saved, posts: () => posts };
  `)(model, nodes);
  const walk = root => [root, ...root.children.flatMap(walk)];
  const find = (tag, selector) => walk(tested.root).find(node => node.tag === tag && selector(node));
  await find('button', node => node.textContent === '载入英雄与库存').onclick();
  find('button', node => node.textContent === '读取当前舰队').onclick();
  assert(find('svg', node => node['aria-label'] === '世界 Boss 阵法站位'));
  const gearPick = find('select', node => node.parent?.children[0]?.textContent === '配置英雄');
  gearPick.value = '备用';
  gearPick.onchange();
  assert(find('div', node => node.textContent.includes('徽章槽 3 · 英雄达到 90 级解锁')));
  find('button', node => node['aria-label'] === '更换徽章 · 徽章槽 2').onclick();
  const badgeSearch = find('input', node => node.type === 'search');
  badgeSearch.value = '技能强度 7.5%';
  badgeSearch.oninput();
  find('button', node => node['aria-label']?.startsWith('查看徽牌')).onclick();
  assert(find('span', node => node.textContent === '技能强度 +11'), walk(tested.root).map(node => node.textContent).filter(Boolean).join(' | '));
  assert(find('span', node => node.textContent === '技能强度 +7.5%'));
  find('button', node => node.textContent === '用到方案').onclick();
  assert(find('div', node => node.textContent.includes('已从「备用 徽章槽 1」移入')));
  find('button', node => node['aria-label'] === '更换装备 · 武器').onclick();
  assert(find('span', node => node.textContent === '技能强度 +125'));
  assert(find('span', node => node.textContent === '技能强度 +13.5%'));
  const core = find('select', node => node['aria-label'] === '备用 · 芯片 · 核心芯片');
  assert(core.children.some(node => node.textContent.includes('渔获核芯·传说1阶')));
  core.value = '2级咸鱼核芯';
  core.onchange();
  assert(find('span', node => node.textContent === '渔获核芯·传说1阶'));
  console.log('通过：徽章可按属性搜索、对比和移槽，装备显示基础与洗练属性，核心芯片显示完整名称');
  find('g', node => node['data-seat'] === '2,0').onclick();
  const heroChoice = find('select', node => node['aria-labelledby'] === 'boss-demo-hero');
  heroChoice.value = '原队员';
  heroChoice.onchange();
  await find('button', node => node.textContent === '保存 Boss 阵容').onclick();
  assert.equal(tested.posts(), 1);
  assert.deepEqual(tested.saved().heroes.find(hero => hero.heroId === '备用').badges, [{ pos: 2, uid: B }]);
  assert(tested.saved().heroes.some(hero => hero.heroId === '原队员' && hero.x === 2));
  console.log('通过：Boss 编辑页复用积分赛 SVG 阵图，点选英雄和站位后保存');
  assert(bossPresetWindow(Date.parse('2026-12-11T16:10:00Z'), { presetStart: '23:30', presetEnd: '00:30' }).active);
  assert(!bossPresetWindow(Date.parse('2026-12-11T16:30:00Z'), { presetStart: '23:30', presetEnd: '00:30' }).active);
  console.log('通过：北京时间跨午夜备战时段');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
