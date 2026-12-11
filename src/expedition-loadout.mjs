import { automationWireId, exactAutomationId } from './automation-policy.mjs';
import { toNumber } from './client.mjs';

export const expeditionRows = (config, table) => config?.tables?.[table]?.data ?? [];
const byId = (config, table) => new Map(expeditionRows(config, table).map(row => [row.id, row]));
const protection = /生命|防御|护甲(?!穿透)|法抗(?!穿透)|抗性|减伤|伤害减免|暴抗|暴击抵抗|护盾|吸血/;
const attack = /攻击|法强|强攻|强能|暴击|穿透|伤害增加/;
const initiative = /初始法力|能量回复|能量恢复/;

export function expeditionRole(hero) {
  if (hero.career === '坦克') return 'front';
  if (/治疗|回复.*生命|恢复.*生命|群体护盾/.test(hero.feature ?? '')) return 'support';
  return 'attack';
}

function attributeNames(row, item, attributeByCode = new Map()) {
  const nameOf = attr => attr?.attrName ?? attributeByCode.get(attr?.attr) ?? attr?.attr;
  return [...(row?.baseAttrs ?? []).map(attr => attr[0]), ...[item?.attr, ...(item?.rerollAttrs ?? [])].map(nameOf)]
    .filter(name => typeof name === 'string').join(' ');
}

function wearAttributeText(starConfig, item, catalog, attributeByCode) {
  const show = (id, amount) => {
    if (typeof id !== 'string' || !id) return '';
    const meta = catalog.get(id);
    if (!Number.isFinite(amount)) return meta?.name || id;
    const ratio = meta?.type === '百分比';
    const quantity = (ratio ? amount * 100 : amount).toLocaleString('zh-CN', { maximumFractionDigits: 4 });
    return (meta?.name || id) + ' ' + (amount >= 0 ? '+' : '') + quantity + (ratio ? '%' : '');
  };
  const values = entries => (entries ?? []).map(([id, amount]) => show(id, amount)).filter(Boolean);
  const rolled = attr => show(attributeByCode.get(attr?.attr) ?? attr?.attrName
    ?? (typeof attr?.attr === 'string' ? attr.attr : null), attr?.value);
  const refined = item.refineLevel > 0;
  const refining = (base, extra) => values([...(base ?? []), ...(extra?.length ? [extra] : [])]);
  return {
    base: values(starConfig?.baseAttrs), growth: values(starConfig?.growAttrs),
    affix: rolled(item.attr), rerolls: (item.rerollAttrs ?? []).map(rolled).filter(Boolean),
    ...(refined ? {
      refinement: refining(starConfig?.refineBaseAttrs, starConfig?.refineExtraAttr),
      refinementGrowth: refining(starConfig?.refineBaseGrowAttrs, starConfig?.refineExtraGrowAttr),
    } : {}),
  };
}

function value(item, role) {
  const affinity = (role === 'front' && protection.test(item.attrs) ? 8 : 0)
    + (role === 'attack' && attack.test(item.attrs) ? 8 : 0)
    + (role === 'support' && initiative.test(item.attrs) ? 20 : 0);
  const level = item.level ?? 0;
  return (item.quality ?? 0) * 16 + (item.star ?? 0) * 12 + level * (item.kind === 'chip' ? 10 : 0.55) + affinity;
}

export async function readExpeditionLoadout(client, config, roster, player, chipEnabled, enhanceAttr = {}) {
  const equipment = byId(config, 'EquipCfg');
  const badges = byId(config, 'HeroBadgeCfg');
  const chips = new Map([['SmallChipCfg', false], ['BigChipCfg', true]]
    .flatMap(([table, core]) => expeditionRows(config, table).map(row => [row.id, { ...row, core }])));
  const itemNames = new Map(expeditionRows(config, 'ItemCfg').map(row => [row.id, row.show_name || row.showName || row.name]));
  const equipAttrs = new Map(expeditionRows(config, 'EquipAttrCfg').map(row => [row.id + ':' + row.star, row]));
  const badgeAttrs = new Map(expeditionRows(config, 'HeroBadgeAttrCfg').map(row => [row.id + ':' + row.star, row]));
  const catalog = byId(config, 'AdditionAttrOverviewCfg');
  const attributeByCode = new Map([...catalog.values()].filter(attr => Number.isSafeInteger(enhanceAttr[attr.enhanceAttr]))
    .map(attr => [enhanceAttr[attr.enhanceAttr], attr.id]));
  const items = [];
  for (const [kind, definitions, attrs, openName, field, request] of [
    ['equipment', equipment, equipAttrs, '英雄装备', 'equip', 'Equips'],
    ['badge', badges, badgeAttrs, '英雄徽章', 'badge', 'Badges'],
  ]) {
    const open = expeditionRows(config, 'ModuleOpenCfg').find(row => row.moduleId === openName)?.playerLevel;
    if (!open || player.level < open || !definitions.size) continue;
    const owned = new Map(), wornItems = new Map();
    for (const hero of roster) for (const item of (kind === 'equipment' ? hero.equips : hero.badges) ?? []) {
      const uid = exactAutomationId(item.uid);
      if (!uid || owned.has(uid)) throw Error(openName + '归属未完整同步');
      owned.set(uid, { owner: hero.heroId, pos: item.pos ?? 0 });
      wornItems.set(uid, item);
    }
    const list = (await client.request(request + 'Request', {}, request + 'Response'))?.[field];
    if (!Array.isArray(list)) throw Error(openName + '库存未同步');
    const seen = new Set();
    for (const item of list) {
      const uid = exactAutomationId(item.uid);
      if (!uid || seen.has(uid)) throw Error(openName + '编号未完整同步');
      seen.add(uid);
      const id = kind === 'equipment' ? item.equipId : item.badgeId;
      const cfg = definitions.get(id);
      if (!cfg) continue;
      const starConfig = attrs.get(id + ':' + (item.star ?? 0));
      const worn = wornItems.get(uid);
      const attributes = { attr: item.attr ?? worn?.attr,
        rerollAttrs: item.rerollAttrs?.length ? item.rerollAttrs : worn?.rerollAttrs, refineLevel: item.refineLv ?? worn?.refineLv ?? 0 };
      const values = wearAttributeText(starConfig, attributes, catalog, attributeByCode);
      items.push({ kind, uid, id, name: cfg.name || id, type: cfg.type ?? cfg.career, owner: null, pos: 0,
        ...owned.get(uid), level: item.level, star: item.star, quality: cfg.qualityIndex, qualityName: cfg.qualityName,
        refineLevel: attributes.refineLevel,
        attrs: attributeNames(starConfig, attributes, attributeByCode),
        ...(kind === 'badge' ? { badgeAttributes: values } : { equipmentAttributes: values }) });
    }
    if ([...owned.keys()].some(uid => !seen.has(uid))) throw Error(openName + '归属与仓库不一致，请刷新');
  }
  if (chipEnabled && roster.some(h => h.exclusive?.level >= 50) && chips.size) {
    const worn = new Map();
    for (const hero of roster) for (const chip of hero.chips ?? []) {
      if (!chips.has(chip.chipId)) continue;
      const list = worn.get(chip.chipId) ?? [];
      list.push({ owner: hero.heroId, pos: chip.pos });
      worn.set(chip.chipId, list);
    }
    const reply = await client.request('AllItemRequest', {}, 'AllItemResponse');
    if (!Array.isArray(reply?.items)) throw Error('芯片库存未同步');
    const amounts = new Map(reply.items.map(item => [item.itemId, toNumber(item.num)]));
    for (const [id, cfg] of chips) {
      if (/万能/.test(cfg.type)) continue;
      const owners = worn.get(id) ?? [];
      const count = amounts.get(id) ?? 0;
      if (!Number.isSafeInteger(count) || count < owners.length) throw Error('芯片穿戴与仓库不一致，请刷新');
      const shortName = cfg.showName || cfg.name || cfg.type;
      const name = cfg.core ? itemNames.get(id) || (shortName && cfg.level ? shortName + ' · ' + cfg.level + ' 级' : shortName || id) : shortName || id;
      const item = { kind: 'chip', id, name, type: cfg.type, core: cfg.core, level: cfg.level, attrs: attributeNames(cfg) };
      for (const source of owners) items.push({ ...item, ...source });
      if (count > owners.length) items.push({ ...item, owner: null, pos: 0, count: count - owners.length });
    }
  }
  return items;
}

// Keep the other starters' equipment in place. The plan can upgrade a slot
// from inventory or the selected reserves, with each owned item assigned once.
export function planExpeditionLoadout(config, items, team, heroIds) {
  const selected = new Set(heroIds), starters = new Set(team.map(hero => hero.heroId));
  const used = new Map();
  const changes = [];
  for (const hero of team) {
    const role = expeditionRole(hero);
    const equipped = items.filter(item => item.owner === hero.heroId);
    const slots = ['武器', '防具', '饰品'].map(type => ({ kind: 'equipment', type, pos: 0 }));
    for (const { pos, level } of expeditionRows(config, 'HeroBadgeUnlockCfg')) {
      if (hero.level >= level) slots.push({ kind: 'badge', type: hero.career, pos });
    }
    for (const { pos, unlockLv } of expeditionRows(config, 'ChipUnlockCfg')) {
      if (hero.exclusiveLevel >= unlockLv) slots.push({ kind: 'chip', pos, core: pos === 5 });
    }
    for (const slot of slots) {
      const match = item => item.kind === slot.kind && (slot.kind === 'chip' ? item.core === slot.core : item.type === slot.type);
      const previous = equipped.find(item => match(item) && (slot.kind === 'equipment' || item.pos === slot.pos));
      const otherTypes = new Set(equipped.filter(item => item.kind === 'chip' && item.pos !== slot.pos).map(item => item.type));
      for (const change of changes) {
        if (change.heroId === hero.heroId && change.item.kind === 'chip') otherTypes.add(change.item.type);
      }
      const candidates = items.filter(item => match(item) && (used.get(item) ?? 0) < (item.count ?? 1)
        && (!item.owner || selected.has(item.owner) && !starters.has(item.owner))
        && (item.kind !== 'chip' || slot.core || !otherTypes.has(item.type)))
        .sort((a, b) => value(b, role) - value(a, role) || Number(Boolean(a.owner)) - Number(Boolean(b.owner))
          || a.id.localeCompare(b.id));
      const item = candidates[0];
      if (!item || (previous && value(item, role) <= value(previous, role))) continue;
      used.set(item, (used.get(item) ?? 0) + 1);
      changes.push({ heroId: hero.heroId, pos: slot.pos, item, previous });
    }
  }
  return changes;
}

export async function applyExpeditionLoadout(client, changes, { ready, enabled, report }) {
  const reads = async () => {
    const heroes = (await client.request('AllHeroRequest', {}, 'AllHeroResponse'))?.heroes;
    if (!Array.isArray(heroes)) throw Error('远征换装后未读到英雄状态');
    return heroes;
  };
  const slots = { equipment: ['Equip', 'equips'], badge: ['Badge', 'badges'] };
  for (const { heroId, pos, item, previous } of changes) {
    const label = item.name + ' → ' + heroId;
    const itemName = item.kind === 'chip' ? 'Chip' : slots[item.kind][0];
    const put = body => client.sendWatch('PutOn' + itemName + 'Request', body, { beforeSend: enabled });
    if (item.kind === 'chip') {
      await ready();
      await put({ heroId, pos, chipId: item.id, downHeroId: item.owner ?? '' });
      const heroes = await reads();
      if (!heroes.find(h => h.heroId === heroId)?.chips?.some(chip => chip.pos === pos && chip.chipId === item.id)
        || item.owner && heroes.find(h => h.heroId === item.owner)?.chips?.some(chip => chip.pos === item.pos && chip.chipId === item.id)) {
        throw Error('服务端未确认芯片装配 ' + label);
      }
      report(label);
      continue;
    }
    const field = slots[item.kind][1];
    const equipped = (heroes, uid) => {
      for (const hero of heroes) {
        const worn = hero[field]?.find(e => exactAutomationId(e.uid) === uid);
        if (worn) return { heroId: hero.heroId, pos: worn.pos };
      }
      return null;
    };
    const removed = [];
    const takeOff = async (source, from) => {
      await ready();
      await client.sendWatch('TakeOff' + itemName + 'Request', { uid: automationWireId(source.uid), heroId: from }, { beforeSend: enabled });
      if (equipped(await reads(), source.uid)) throw Error('服务端未确认卸下 ' + source.name);
      removed.push({ source, from });
    };
    const place = async (source, target, position) => {
      await ready();
      await put({ uid: automationWireId(source.uid), heroId: target, ...(item.kind === 'badge' ? { pos: position } : {}) });
      const after = equipped(await reads(), source.uid);
      if (after?.heroId !== target || item.kind === 'badge' && after.pos !== position) throw Error('服务端未确认穿戴 ' + source.name);
    };
    try {
      if (previous) await takeOff(previous, heroId);
      if (item.owner) await takeOff(item, item.owner);
      await place(item, heroId, pos);
      report(label);
    } catch (error) {
      if (removed.length && (error.prompt || error.notSent || error.message.startsWith('服务端未确认'))) {
        try {
          for (const { source, from } of removed.reverse()) {
            const heroes = await reads();
            if (equipped(heroes, source.uid)) continue;
            if (source.uid !== item.uid && equipped(heroes, item.uid)?.heroId === heroId) continue;
            await place(source, from, source.pos);
          }
        } catch (restoreError) {
          throw Error(label + '中断，恢复原穿戴需核对：' + restoreError.message);
        }
      }
      throw Error(label + '中断：' + error.message);
    }
  }
}
