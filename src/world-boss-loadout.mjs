import { formationEditorCatalog } from './formation-editor.mjs';
import { automationWireId, exactAutomationId } from './automation-policy.mjs';
import { readExpeditionLoadout } from './expedition-loadout.mjs';
import { fleetAtHome } from './fleet-settlement.mjs';

const rows = (config, table) => config?.tables?.[table]?.data ?? [];
const types = ['武器', '防具', '饰品'];
const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const validText = value => typeof value === 'string' && value.length > 0 && value.length <= 120 && value.trim() === value && !/[\x00-\x1f]/.test(value);
const uid = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= 9223372036854775807n;
const position = value => Number.isSafeInteger(value) && value >= 0 && value <= 100;
const unique = values => new Set(values).size === values.length;
const fleetId = value => typeof value === 'string' && /^[1-9]\d*远征船$/.test(value);

export function normalizeBossPreset(value) {
  if (value === null) return null;
  const invalid = () => { throw Error('Boss 阵容的英雄、站位或穿戴选项无效或重复'); };
  if (!Number.isSafeInteger(value?.presetId) || value.presetId < 1 || value.presetId > 1000000
      || !Array.isArray(value.heroes) || !value.heroes.length || value.heroes.length > 12) invalid();
  const assignedItems = [];
  const heroes = value.heroes.map(hero => {
    if (!validText(hero?.heroId) || !position(hero.x) || !position(hero.y)) invalid();
    const clean = (items, max, key, check, copy) => {
      if (!Array.isArray(items) || items.length > max || !items.every(item => item && check(item))
          || !unique(items.map(item => item[key]))) invalid();
      return items.map(copy).sort((a, b) => String(a[key]).localeCompare(String(b[key]), 'zh-CN', { numeric: true }));
    };
    const equipment = clean(hero.equipment, 3, 'type', item => types.includes(item.type) && uid(item.uid), item => ({ type: item.type, uid: item.uid }));
    const badges = clean(hero.badges, 12, 'pos', item => position(item.pos) && uid(item.uid), item => ({ pos: item.pos, uid: item.uid }));
    const chips = clean(hero.chips, 12, 'pos', item => position(item.pos) && validText(item.id), item => ({ pos: item.pos, id: item.id }));
    assignedItems.push(...equipment.map(item => 'equip:' + item.uid), ...badges.map(item => 'badge:' + item.uid));
    return { heroId: hero.heroId, x: hero.x, y: hero.y, equipment, badges, chips };
  }).sort((a, b) => a.x - b.x || a.y - b.y);
  if (!unique(assignedItems) || !unique(heroes.map(hero => hero.heroId)) || !unique(heroes.map(hero => hero.x + ':' + hero.y))) invalid();
  return { presetId: value.presetId, heroes };
}

function formation(value) {
  if (!value) return { presetId: 1, heroPositions: [], petUid: '0' };
  const presetId = value.presetId ?? 1;
  const heroPositions = (value.heroPositions ?? []).map(slot => {
    if (!validText(slot.heroId) || !position(slot.pos?.x ?? 0) || !position(slot.pos?.y ?? 0)) throw Error('舰队原有站位未同步');
    return { heroId: slot.heroId, pos: { x: slot.pos?.x ?? 0, y: slot.pos?.y ?? 0 } };
  }).sort((a, b) => a.pos.x - b.pos.x || a.pos.y - b.pos.y);
  const petUid = exactAutomationId(value.petUid) ?? '0';
  return { presetId, heroPositions, petUid };
}

export async function readBossRoster(client) {
  const ask = name => client.request(name + 'Request', {}, name + 'Response');
  const [water, world, info] = await Promise.all(['OnWater', 'MyFleets', 'AllHero'].map(ask));
  if (![water?.building, world?.fleets, info?.heroes].every(Array.isArray)) throw Error('舰队、编队或英雄未同步');
  const fleets = new Map(world.fleets.filter(fleet => fleetId(fleet.buildingId)).map(fleet => [fleet.buildingId, fleet]));
  const docks = new Map(water.building.filter(dock => fleetId(dock.buildingId) && dock.level > 0)
    .map(dock => [dock.buildingId, formation(dock.fleet?.formation)]));
  const heroes = new Map(info.heroes.map(hero => [hero.heroId, hero]));
  const located = new Map();
  for (const [id, current] of docks) for (const slot of current?.heroPositions ?? []) {
    if (located.has(slot.heroId)) throw Error('英雄所在舰队的回读有冲突');
    located.set(slot.heroId, id);
  }
  return { fleets, docks, heroes, located };
}

export function bossFleetEditable(fleet) {
  return fleetAtHome(fleet) && !fleet.autoFight?.isOn;
}

export async function readBossLoadout(client, config, player, enhanceAttr) {
  const roster = await readBossRoster(client);
  const [formReply, items] = await Promise.all([
    client.request('MyFormationPresetRequest', {}, 'MyFormationPresetResponse'),
    readExpeditionLoadout(client, config, [...roster.heroes.values()], player, true, enhanceAttr),
  ]);
  if (!Array.isArray(formReply?.ids)) throw Error('阵法解锁状态未同步');
  const { presets, maxHeroes: capacity, board } = formationEditorCatalog(config, player, formReply.ids);
  const heroConfig = new Map(rows(config, 'HeroCfg').map(hero => [hero.id, hero]));
  const heroNames = Object.fromEntries([...roster.heroes].map(([id, hero]) => [id, hero.showName || heroConfig.get(id)?.name || id]));
  return { ...roster, items, presets, capacity, board, heroNames, heroConfig };
}

function heroOutfit(context, heroId, x, y) {
  const worn = context.items.filter(item => item.owner === heroId);
  const hero = context.heroes.get(heroId);
  if (!hero || worn.filter(item => item.kind === 'equipment').length !== (hero.equips ?? []).length
      || worn.filter(item => item.kind === 'badge').length !== (hero.badges ?? []).length
      || worn.filter(item => item.kind === 'chip').length !== (hero.chips ?? []).length) throw Error('未能精确读取英雄穿戴：' + (context.heroNames[heroId] || heroId));
  return {
    heroId, x, y,
    equipment: worn.filter(item => item.kind === 'equipment').map(item => ({ type: item.type, uid: item.uid })),
    badges: worn.filter(item => item.kind === 'badge').map(item => ({ pos: item.pos, uid: item.uid })),
    chips: worn.filter(item => item.kind === 'chip').map(item => ({ pos: item.pos, id: item.id })),
  };
}

export function bossEditorView(context, config) {
  const heroes = [...context.heroes].map(([id, hero]) => ({
    id, name: context.heroNames[id], fleet: context.located.get(id) ?? null, career: context.heroConfig.get(id)?.career ?? '',
    outfit: heroOutfit(context, id, 0, 0),
    equipmentSlots: types,
    badgeSlots: rows(config, 'HeroBadgeUnlockCfg').filter(row => hero.level >= row.level).map(row => row.pos),
    lockedBadgeSlots: rows(config, 'HeroBadgeUnlockCfg').filter(row => hero.level < row.level)
      .map(row => ({ pos: row.pos, level: row.level })),
    chipSlots: rows(config, 'ChipUnlockCfg').filter(row => (hero.exclusive?.level ?? 0) >= row.unlockLv).map(row => row.pos),
  }));
  const sources = [...context.docks].filter(([, current]) => current?.heroPositions.length).map(([id, current]) => ({
    id, preset: normalizeBossPreset({ presetId: current.presetId, heroes: current.heroPositions.map(slot => heroOutfit(context, slot.heroId, slot.pos.x, slot.pos.y)) }),
  }));
  return { heroes, sources, presets: context.presets, items: context.items, capacity: context.capacity, board: context.board };
}

// 核芯按等级换 ID。先给原方案留足已有核芯，再处理缺口，不借用未选英雄身上的升级候选。
export function refreshBossCores(context, config, original) {
  const preset = normalizeBossPreset(original);
  const rowsById = new Map(rows(config, 'BigChipCfg').map(row => [row.id, row]));
  const cores = context.items.filter(item => item.kind === 'chip' && item.core);
  const available = new Map(), missing = [], upgrades = [];
  for (const item of cores) available.set(item.id, (available.get(item.id) ?? 0) + (item.owner ? 1 : item.count));
  const take = id => available.set(id, available.get(id) - 1);
  const choices = preset.heroes.map(hero => ({ hero, slot: hero.chips.find(item => item.pos === 5),
    worn: cores.find(item => item.owner === hero.heroId && item.pos === 5) })).filter(row => row.slot);
  choices.sort((a, b) => Number(b.worn?.id === b.slot.id) - Number(a.worn?.id === a.slot.id));
  for (const choice of choices) {
    if (available.get(choice.slot.id) > 0) take(choice.slot.id);
    else missing.push(choice);
  }
  for (const { hero, slot, worn } of missing) {
    const old = rowsById.get(slot.id);
    if (!old?.type || !Number.isSafeInteger(old.level)) continue;
    const candidates = cores.filter(item => item.type === old.type && Number.isSafeInteger(item.level)
      && item.level > old.level && available.get(item.id) > 0 && (!item.owner || item === worn));
    const next = candidates.includes(worn) ? worn : candidates.length === 1 ? candidates[0] : null;
    if (!next) continue;
    take(next.id);
    upgrades.push((context.heroNames[hero.heroId] || hero.heroId) + ' · ' + slot.id + ' → ' + next.id);
    slot.id = next.id;
  }
  return { preset, upgrades };
}

export function validateBossPresetAgainstRoster(context, config, preset) {
  if (!preset) throw Error('请先保存 Boss 专用阵容');
  const known = context.presets.find(form => form.id === preset.presetId);
  if (!known || preset.heroes.length > context.capacity) throw Error('Boss 阵法或出战人数未解锁');
  for (const choice of preset.heroes) {
    const hero = context.heroes.get(choice.heroId);
    const name = context.heroNames[choice.heroId] ?? choice.heroId;
    if (!hero || !known.seats.some(({ x, y }) => x === choice.x && y === choice.y)) throw Error(name + '未同步，或站位和所选阵法不匹配');
    heroOutfit(context, choice.heroId, choice.x, choice.y);
    for (const [field, kind] of [['equipment', 'equipment'], ['badges', 'badge'], ['chips', 'chip']]) for (const item of choice[field]) {
      const found = context.items.find(found => found.kind === kind && (item.uid ? found.uid === item.uid : found.id === item.id));
      if (!found && kind === 'chip' && item.pos === 5) throw Error(name + '的预设核芯 ' + item.id + ' 未匹配到唯一的同系列升级核芯');
      if (!found) throw Error(name + '的' + (item.uid ?? item.id) + '已不在库存');
      if (kind === 'equipment' && found.type !== item.type) throw Error(name + '的装备槽位不匹配');
      if (kind === 'badge' && (!rows(config, 'HeroBadgeUnlockCfg').some(row => row.pos === item.pos && hero.level >= row.level)
          || found.type && found.type !== context.heroConfig.get(choice.heroId)?.career)) throw Error(name + '的徽章槽位或职业不匹配');
      if (kind === 'chip' && (!rows(config, 'ChipUnlockCfg').some(row => row.pos === item.pos && (hero.exclusive?.level ?? 0) >= row.unlockLv)
          || Boolean(found.core) !== (item.pos === 5))) throw Error(name + '的芯片槽位不匹配或尚未解锁');
    }
    const types = choice.chips.filter(item => item.pos !== 5).map(item => context.items.find(found => found.kind === 'chip' && found.id === item.id)?.type);
    if (!unique(types)) throw Error(name + '的小芯片类型重复');
  }
}

const slotKey = (heroId, pos) => JSON.stringify([heroId, pos]);

export function planBossLoadout(context, config, preset, candidates, blocked) {
  validateBossPresetAgainstRoster(context, config, preset);
  const wanted = new Set(preset.heroes.map(hero => hero.heroId));
  const home = id => !id || bossFleetEditable(context.fleets.get(id)) && !blocked(id);
  const blockers = new Map();
  for (const hero of preset.heroes) {
    const id = context.located.get(hero.heroId);
    if (id && !home(id)) {
      const fleet = context.fleets.get(id);
      const task = blocked(id) || (fleet?.treasureLootUid ? '巨轮任务'
        : fleet?.chipWar?.rewardTs ? '硅矿采集' : fleet?.autoFight?.isOn ? '原生委任' : fleet?.state === 4 ? '维修中'
        : fleet?.targetCityId ? '城战或驻扎行军' : '舰队任务进行中');
      const entry = blockers.get(id) ?? { id, names: [], task };
      entry.names.push(context.heroNames[hero.heroId]);
      blockers.set(id, entry);
    }
  }
  const choices = candidates.filter(fleet => context.docks.has(fleet.buildingId) && home(fleet.buildingId))
    .sort((a, b) => {
      const count = fleet => context.docks.get(fleet.buildingId)?.heroPositions.filter(slot => wanted.has(slot.heroId)).length ?? 0;
      return count(b) - count(a) || a.buildingId.localeCompare(b.buildingId, 'zh-CN', { numeric: true });
    });
  if (blockers.size || !choices.length) return {
    blockers: [...blockers.values()], fleet: choices[0]?.buildingId,
    reason: blockers.size ? [...blockers.values()].map(({ id, names, task }) => id + ' · ' + names.join('、') + ' · ' + task).join('；') : '等待可用远征舰队',
  };

  const fleet = choices[0].buildingId;
  const gear = planFormationGear(context, preset.heroes, id => !home(id));
  if (gear.reason) return { ...gear, fleet, blockers: [] };
  const touched = new Set([fleet, ...gear.touched]);
  const steps = [], summary = gear.summary;
  const add = (type, key, before, after) => { if (!equal(before, after)) steps.push({ type, key, before, after }); };
  for (const [id, current] of context.docks) {
    if (id === fleet || !current?.heroPositions.some(slot => wanted.has(slot.heroId))) continue;
    touched.add(id);
    add('formation', id, current, { ...current, heroPositions: current.heroPositions.filter(slot => !wanted.has(slot.heroId)) });
    summary.push(id + '借出 ' + current.heroPositions.filter(slot => wanted.has(slot.heroId)).map(slot => context.heroNames[slot.heroId]).join('、'));
  }
  const current = context.docks.get(fleet);
  add('formation', fleet, current,
    { presetId: preset.presetId, heroPositions: preset.heroes.map(hero => ({ heroId: hero.heroId, pos: { x: hero.x, y: hero.y } })), petUid: current?.petUid ?? '0' });
  return { ...gear, fleet, touched: [...touched], steps: [...steps, ...gear.steps], blockers: [] };
}

export function planFormationGear(context, heroes, blocked) {
  const wanted = new Set(heroes.map(hero => hero.heroId));
  const touched = new Set();
  const home = id => !id || bossFleetEditable(context.fleets.get(id)) && !blocked(id);
  for (const hero of heroes) {
    const dock = context.located.get(hero.heroId);
    if (!home(dock)) return { reason: context.heroNames[hero.heroId] + '所在舰队尚不可换装' };
    if (dock) touched.add(dock);
  }
  const gearHeroes = new Set(wanted);
  const steps = [], summary = [];
  const add = (type, key, before, after, gearType) => {
    if (!equal(before, after)) steps.push({ type, key, before, after, ...(gearType ? { gearType } : {}) });
  };
  const items = context.items;
  const desiredTags = new Map();
  for (const hero of heroes) for (const [kind, options] of [['equipment', hero.equipment], ['badge', hero.badges]]) {
    for (const item of options) desiredTags.set(kind + ':' + item.uid, { kind, item, heroId: hero.heroId });
  }
  const tagChanges = [];
  for (const item of items) {
    if (item.kind === 'chip') continue;
    const desired = desiredTags.get(item.kind + ':' + item.uid);
    const before = item.owner ? { heroId: item.owner, pos: item.kind === 'badge' ? item.pos : 0 } : null;
    const after = desired ? { heroId: desired.heroId, pos: desired.item.pos ?? 0 } : wanted.has(item.owner) ? null : before;
    if (equal(before, after)) continue;
    const dock = context.located.get(item.owner);
    if (!home(dock)) return { reason: item.name + '由执行任务的' + (context.heroNames[item.owner] ?? item.owner) + '佩戴，等待可换装' };
    if (dock) touched.add(dock);
    if (item.owner) gearHeroes.add(item.owner);
    tagChanges.push({ item, before, after });
    summary.push(item.name + ' · ' + (context.heroNames[item.owner] ?? '仓库') + ' → ' + (context.heroNames[after?.heroId] ?? '仓库'));
  }
  for (const { item, before } of tagChanges) add(item.kind, item.uid, before, null, item.type);
  for (const { item, after } of tagChanges) add(item.kind, item.uid, null, after, item.type);

  const desiredChips = new Map(heroes.flatMap(hero => hero.chips.map(chip => [slotKey(hero.heroId, chip.pos), chip.id])));
  const chipChanges = new Map();
  const available = new Map();
  for (const item of items.filter(item => item.kind === 'chip')) {
    if (!item.owner) available.set(item.id, (available.get(item.id) ?? 0) + item.count);
    else if (wanted.has(item.owner)) {
      const key = slotKey(item.owner, item.pos), after = desiredChips.get(key) ?? null;
      desiredChips.delete(key);
      if (item.id !== after) {
        chipChanges.set(key, { before: item.id, after });
        available.set(item.id, (available.get(item.id) ?? 0) + 1);
      }
    }
  }
  for (const [key, after] of desiredChips) chipChanges.set(key, { before: null, after });
  for (const { after } of [...chipChanges.values()]) {
    if (!after) continue;
    if (!(available.get(after) > 0)) {
      const donor = items.find(item => item.kind === 'chip' && item.id === after && item.owner && !wanted.has(item.owner)
          && !chipChanges.has(slotKey(item.owner, item.pos)) && home(context.located.get(item.owner)));
      if (!donor) return { reason: '等待可借用芯片：' + (items.find(item => item.kind === 'chip' && item.id === after)?.name ?? after) };
      chipChanges.set(slotKey(donor.owner, donor.pos), { before: after, after: null });
      gearHeroes.add(donor.owner);
      const dock = context.located.get(donor.owner);
      if (dock) touched.add(dock);
      available.set(after, 1);
    }
    available.set(after, available.get(after) - 1);
  }
  for (const [key, change] of chipChanges) {
    add('chip', key, change.before, null);
    const [heroId] = JSON.parse(key);
    summary.push((context.heroNames[heroId] ?? heroId) + ' · 芯片 ' + (change.before ?? '空槽') + ' → ' + (change.after ?? '空槽'));
  }
  for (const [key, change] of chipChanges) add('chip', key, null, change.after);
  return { touched: [...touched], heroIds: [...gearHeroes], steps, summary, reason: '' };
}

export function bossStepState(roster, step) {
  if (step.type === 'formation') return roster.docks.get(step.key);
  if (step.type === 'chip') {
    const [heroId, pos] = JSON.parse(step.key);
    const hero = roster.heroes.get(heroId);
    if (!hero) throw Error('英雄未同步：' + heroId);
    return hero.chips?.find(chip => chip.pos === pos)?.chipId ?? null;
  }
  const field = step.type === 'equipment' ? 'equips' : 'badges';
  let state = null;
  for (const [heroId, hero] of roster.heroes) {
    const item = hero[field]?.find(item => exactAutomationId(item.uid) === step.key);
    if (!item) continue;
    if (state) throw Error('穿戴归属回读有冲突');
    state = { heroId, pos: step.type === 'badge' ? item.pos : 0 };
  }
  return state;
}

export function bossStepRequest(step, before, after) {
  if (step.type === 'formation') {
    const form = after ?? { presetId: 1, heroPositions: [], petUid: '0' };
    return ['FleetSaveFormationRequest', { buildingId: step.key, formation: { ...form, petUid: form.petUid === '0' ? 0 : automationWireId(form.petUid) } }];
  }
  if (step.type === 'chip') {
    const [heroId, pos] = JSON.parse(step.key);
    return after ? ['PutOnChipRequest', { heroId, pos, chipId: after, downHeroId: '' }] : ['TakeOffChipRequest', { heroId, pos }];
  }
  const item = step.type === 'equipment' ? 'Equip' : 'Badge';
  const wireId = automationWireId(step.key);
  return after ? ['PutOn' + item + 'Request', { uid: wireId, heroId: after.heroId, ...(item === 'Badge' ? { pos: after.pos } : {}) }]
    : ['TakeOff' + item + 'Request', { uid: wireId, heroId: before.heroId }];
}

// Each operation records both states before sending. On retry or reconnect the
// journal moves only when the corresponding game field is observed.
export async function driveFormationChanges(client, config, run, save, enabled, applyAllowed, limit = 4) {
  let remaining = limit;
  const apply = run.phase === 'apply';
  while (remaining-- > 0) {
    if (!enabled()) return;
    if (run.pending) {
      const { index, restoring } = run.pending;
      const step = run.steps[index];
      const live = await readBossRoster(client);
      const expected = restoring ? step.before : step.after;
      if (!equal(bossStepState(live, step), expected)) {
        save({ text: '等待读回' + (restoring ? '还原' : '换阵') + '结果 · ' + step.key });
        return;
      }
      save({ cursor: restoring ? index : index + 1, pending: null });
    }
    const index = apply ? run.cursor : run.cursor - 1;
    if (apply && !applyAllowed()) { save({ phase: 'restore', text: '备战已截止，正在还原' }); return; }
    if (index < 0 || index >= run.steps.length) return true;
    const step = run.steps[index];
    const before = apply ? step.before : step.after, after = apply ? step.after : step.before;
    const live = await readBossRoster(client);
    const free = run.held.every(id => {
      if (bossFleetEditable(live.fleets.get(id))) return true;
      if (live.fleets.has(id) || live.docks.get(id)?.heroPositions.length !== 0) return false;
      const index = run.steps.findIndex(step => step.type === 'formation' && step.key === id);
      const form = run.steps[index];
      return form && equal(live.docks.get(id), index < run.cursor ? form.after : form.before);
    });
    if (!free) { save({ text: '等待受影响舰队归队后' + (apply ? '换阵' : '还原') }); return; }
    const actual = bossStepState(live, step);
    if (equal(actual, after) && !apply) { save({ cursor: index }); continue; }
    if (!equal(actual, before)) {
      if (apply) save({ phase: 'restore', text: '换阵期间配置已变化，正在还原已改动项目' });
      else save({ text: '还原有冲突，请核对原配置 · ' + step.key });
      return;
    }
    const [request, body] = bossStepRequest(step, before, after);
    // Refuse to overwrite a slot filled after the most recent snapshot.
    const target = after?.heroId ? live.heroes.get(after.heroId) : null;
    const wearSlotOccupied = step.type === 'badge' && after && target?.badges?.some(item => item.pos === after.pos)
      || step.type === 'equipment' && after && target?.equips?.some(item => {
        const type = config.tables?.EquipCfg?.data?.find(row => row.id === item.equipId)?.type;
        return !type || type === step.gearType;
      });
    if (after?.heroId && !target || wearSlotOccupied) {
      save({ ...(apply ? { phase: 'restore' } : {}), text: '英雄未同步或穿戴槽位发生变化 · ' + after.heroId });
      return;
    }
    if (!enabled() || apply && !applyAllowed()) return;
    save({ pending: { index, restoring: !apply }, text: (apply ? '应用阵容' : '正在还原') + ' · ' + (apply ? index + 1 : run.steps.length - index) + '/' + run.steps.length });
    try {
      await client.sendWatch(request, body, { beforeSend: () => enabled() && (!apply || applyAllowed()) });
    } catch (error) {
      if (error.notSent || error.prompt && error.request === request) {
        save({ pending: null, ...(apply ? { phase: 'restore' } : {}), text: '服务端未接受' + (apply ? '换阵' : '还原') + '：' + error.message });
      } else save({ text: '操作结果待核对 · ' + step.key });
      return;
    }
  }
}

