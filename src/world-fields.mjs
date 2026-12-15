// 世界资源按账号串行处理。一次只允许一笔未结的占地或弃地。
import { exactAutomationId } from './automation-policy.mjs';
import { toNumber } from './client.mjs';
import { pendingPetrol } from './dispatch-preview.mjs';
import { dispatchReservationReason, fleetRecordReason } from './fleet-availability.mjs';
import { fleetAtHome } from './fleet-settlement.mjs';
import { loadMapAsset, planFieldGiveUp, planFieldOccupy } from './world.mjs';

const types = { 1: '工厂', 2: '农田', 3: '油桶' };
const rows = (config, name) => config?.tables?.[name]?.data ?? [];
const valid = (n, min = 0) => Number.isSafeInteger(n) && n >= min;
const clock = client => Math.floor((Date.now() + (client.serverClockOffsetMs ?? 0)) / 1000);
const dayStart = t => Math.floor((t + 28800) / 86400) * 86400 - 28800;
const describe = f => f.city + ' ' + f.level + '级' + f.kind + ' #' + f.gridIdx;
const keyOf = s => 'worldField:' + s.worldId + ':' + s.playerId;
const identity = player => ({
  worldId: exactAutomationId(player?.worldId), playerId: exactAutomationId(player?.playerId),
  guildId: exactAutomationId(player?.guildId), scenarioId: player?.scenarioId || 1,
});
const matches = (a, b) => a.worldId === b.worldId && a.playerId === b.playerId &&
  a.guildId === b.guildId && a.scenarioId === b.scenarioId;
const compare = priority => (a, b) => Number(b.home) - Number(a.home) ||
  priority.indexOf(a.kind) - priority.indexOf(b.kind) || b.level - a.level;

function warPhase(war, now) {
  const midnight = dayStart(now);
  const inWar = (now >= war.startTime && now < war.endTime) ||
    (now >= midnight + 20 * 3600 && now < midnight + 21 * 3600);
  const updateAt = Math.max(midnight + 21 * 3600, dayStart(war.startTime) === midnight ? war.endTime : 0);
  return { inWar, updateAt, replace: !inWar && now >= updateAt };
}

// 只读快照供配置预览和挂机共用。所属主城由场景表的 guildIndex 确定，不能用等级反推。
export async function readWorldFields(client, protocol, config, player, { mapLoader = loadMapAsset } = {}) {
  const s = { ...identity(player), owned: [], available: [], fleets: [], now: clock(client), reason: '' };
  const idx = s.guildId ? Number(BigInt(s.guildId) % 1000n) : 0;
  const required = rows(config, 'ModuleOpenCfg').find(r => r.moduleId === '世界')?.playerLevel;
  if (!idx || !s.worldId || !s.playerId || !valid(required, 1) || !(player?.level >= required))
    return { ...s, reason: '等待确认世界开放、角色与联盟' };
  const cities = rows(config, s.scenarioId + '_CityCfg');
  const home = cities.filter(c => c.guildIndex === idx);
  if (home.length !== 1) return { ...s, reason: '未能唯一确定本部，保留全部资源地' };
  const get = name => {
    if (!protocol?.[name + 'Request'] || !protocol?.[name + 'Response']) throw Error('缺少协议 ' + name);
    return client.request(name + 'Request', name === 'WorldInfo' ? { screenCenter: { x: 0, y: 0 } } : {}, name + 'Response', 8000);
  };
  const war = await get('WarDeclaration');
  if (!Array.isArray(war?.declarations) || !valid(war.startTime, 1) || !valid(war.endTime, war.startTime + 1))
    return { ...s, reason: '城战时间未确认，暂不操作' };
  s.war = war;
  if (warPhase(war, clock(client)).inWar) return { ...s, reason: '城战中，结束后重新读取领地' };
  const map = await mapLoader(s.scenarioId, config.resources ?? null);
  const guild = (await get('GuildInfo'))?.guild;
  if (exactAutomationId(guild?.guildId) !== s.guildId || !valid(guild?.level, 1))
    return { ...s, reason: '本盟身份或本部等级未确认' };
  const live = (await get('WorldInfo'))?.cities;
  const info = (await get('MyResFields'))?.info;
  if (!Array.isArray(live) || !Array.isArray(info?.fields) || !valid(info.maxNum, 1) || info.fields.length > info.maxNum)
    return { ...s, reason: '领地或占地容量未确认' };
  const owned = new Map(info.fields.map(f => [f.gridIdx, f]));
  const world = new Map(live.map(c => [c.id, c]));
  if (owned.size !== info.fields.length || world.size !== live.length || world.get(home[0].id)?.guildIdx !== idx)
    return { ...s, reason: '本部归属或地块数据异常，保留全部资源地' };
  s.allied = new Set(live.filter(c => c.guildIdx === idx).map(c => c.id));
  s.max = info.maxNum;
  s.resFields = info;
  for (const city of cities) {
    const current = world.get(city.id), base = city.id === home[0].id;
    const level = base ? guild.level : city.resLevel ?? city.level;
    const fighting = current?.battlePoints?.some(b => b.leftFighter && b.rightFighter);
    const eligible = s.allied.has(city.id) && !fighting;
    if (!base && city.guildIndex !== 0) continue;
    for (const gridIdx of map.cityInfo?.[city.id]?.res ?? []) {
      if (!eligible && !owned.has(gridIdx)) continue;
      const field = map.fieldAt(gridIdx);
      const kind = types[field?.resType];
      if (!kind || !valid(gridIdx, 1) || field.cityId !== city.id || !valid(level, 1))
        return { ...s, reason: '资源地图与城池配置不一致' };
      const entry = { gridIdx, kind, level, home: base, cityId: city.id, city: city.name };
      if (owned.has(gridIdx)) {
        const f = owned.get(gridIdx);
        if (f.type !== field.resType || f.cityId !== city.id) return { ...s, reason: '已占资源与场景地图不符' };
        // 本人田单在失城后仍会保留旧格。缺失的城池或默认解码出的 0 不能证明失城。
        if (!current || !Object.hasOwn(current, 'guildIdx') || !valid(current.guildIdx) || fighting)
          return { ...s, reason: city.name + ' 归属待确认或仍在交战，稍后复查' };
        s.owned.push({ ...entry, lost: !s.allied.has(city.id) });
      } else if (eligible) s.available.push(entry);
    }
  }
  if (s.owned.length !== owned.size || new Set(s.owned.map(f => f.gridIdx)).size !== owned.size ||
      !map.cityInfo?.[home[0].id]?.res?.length)
    return { ...s, reason: '存在无法核对的本部或已占地块，保留原有资源' };
  s.fleets = (await get('MyFleets'))?.fleets;
  s.buildings = (await get('OnWater'))?.building;
  const items = (await get('AllItem'))?.items;
  if (![s.fleets, s.buildings, items].every(Array.isArray)) return { ...s, reason: '舰队、编队或库存未确认' };
  const fuel = items.filter(r => r.itemId === '汽油');
  s.fuel = fuel.length === 1 ? toNumber(fuel[0].num) : null;
  const param = name => rows(config, 'WorldParamCfg').find(r => r.paramName === name)?.paramValue;
  s.cost = param('资源地消耗汽油');
  s.durability = param('资源地消耗耐久');
  if (!valid(s.fuel) || !valid(s.cost) || !valid(s.durability)) return { ...s, reason: '资源地消耗或汽油库存未确认' };
  s.inFlight = s.fleets.some(f => !fleetAtHome(f) && map.fieldAt(f.state === 2 ? f.targetGridIdx : f.curGridIdx));
  s.now = clock(client);
  return s;
}

export function planWorldFields(s, settings, ledger, client) {
  const pref = settings?.worldFields, notes = [], actions = [];
  const wait = (reason, nextAt = s.now + 60) => ({ actions, notes: [...notes, reason], nextAt });
  if (s.reason) return wait(s.reason);
  if (!pref?.enabled) return wait('世界资源未开启');
  const phase = warPhase(s.war, s.now);
  if (phase.inWar) return wait('城战中，暂停占地及换地');
  const records = ledger.keyRecords();
  const invalid = s.owned.filter(f => f.lost && !f.home);
  notes.push((phase.replace ? '战后复核 · ' : '') + pref.priority.join(' > ') + '，已占 ' + s.owned.length + '/' + s.max +
    '，本部保护 ' + s.owned.filter(f => f.home).length + ' 块，失效 ' + invalid.length + ' 块' +
    (invalid.length ? '（' + [...new Set(invalid.map(f => f.city))].join('、') + '）' : ''));
  const pending = records[keyOf(s)]?.details;
  if (pending) return wait('上次' + pending.label + '，等待服务器核对', s.now + 15);
  if (s.inFlight) return wait('有舰队正在前往资源地，等待战果', s.now + 15);
  const rank = compare(pref.priority);
  const target = [...s.available].sort((a,b) => rank(a,b) || a.gridIdx - b.gridIdx)[0];
  const full = s.owned.length === s.max;
  const drop = full ? s.owned.filter(f => !f.home).sort((a,b) =>
    Number(b.lost) - Number(a.lost) || rank(b,a) || a.gridIdx - b.gridIdx)[0] : null;
  // 结算与城池归属可能不同步。结束后十分钟内每分钟复查，此后只在推送、次日城战或仍有缺口时重查。
  const settling = phase.replace && s.now < phase.updateAt + 600;
  const nextAt = !phase.replace ? phase.updateAt : settling ? s.now + 60 : dayStart(s.now) + 86400 + 21 * 3600;
  if (!target && (invalid.length || !full)) return wait('暂无可用替补地块，稍后重新核对', Math.min(nextAt, s.now + 300));
  if (!target || (full && (!drop || (!drop.lost && rank(target, drop) >= 0))))
    return wait(settling ? '等待战后归属稳定，一分钟后复查' : '当前没有更优地块，下一次城战结束后复查', nextAt);
  // 跨日恢复也应修复已确认的失城地，普通择优换地仍只在当晚进行。
  if (full && !drop.lost && !phase.replace) return wait('已满，21:00 且城战结束后重新核对再换地', phase.updateAt);
  if (s.fuel - pendingPetrol(ledger) - s.cost < pref.petrolReserve) return wait('汽油不足，保留原有地块');
  const fleet = s.fleets.filter(f => /^[1-9]\d*远征船$/.test(f.buildingId) && fleetAtHome(f) &&
    (!f.owner || exactAutomationId(f.owner.playerId) === s.playerId) && (!f.cityId || s.allied.has(f.cityId)) &&
    valid(f.durability, Math.max(1, s.durability)) &&
    s.buildings.some(b => b.buildingId === f.buildingId && b.level > 0 && b.fleet?.formation?.heroPositions?.some(p => p.heroId)) &&
    !fleetRecordReason(records, f.buildingId, s.worldId) && !dispatchReservationReason(client, settings, 'worldFields', f.buildingId))
    .sort((a,b) => (toNumber(b.power) || 0) - (toNumber(a.power) || 0))[0];
  if (!fleet) return wait('没有可用的空闲编队，保留原有地块');
  const label = (drop ? (drop.lost ? '失城换地 ' : '换地 ') + describe(drop) + ' → ' : '补位 ') + describe(target);
  actions.push({ kind: 'worldField', target, drop, buildingId: fleet.buildingId, cost: s.cost,
    label: fleet.buildingId + ' · ' + label, costs: [{ id: '汽油', num: s.cost }] });
  return { actions, notes, nextAt: s.now + 15 };
}

// 两条写协议均没有响应包。SC 战果只能证明战败，成功仍需本人田单及完整库存。
const campaigns = new WeakMap();
function watchCampaign(client) {
  if (!campaigns.has(client)) {
    const results = new Map();
    campaigns.set(client, results);
    client.on?.('message', ({ name, body }) => {
      if (name === 'SCResFieldCampaignEnd' && valid(body?.resFieldGridIdx, 1) && Object.hasOwn(body, 'isWin'))
        results.set(body.resFieldGridIdx, body.isWin);
    });
  }
  return campaigns.get(client);
}

export function worldFieldsPending(player, ledger) {
  return !!ledger?.hasKey?.(keyOf(identity(player)));
}

export async function runWorldFields(client, protocol, config, player, {
  getSettings, ledger, enabled, onStep, mapLoader,
} = {}) {
  const settings = getSettings(), id = identity(player), key = keyOf(id);
  const results = watchCampaign(client);
  const live = () => enabled() && client.connected && matches(id, identity(player));
  const allowed = () => live() && settings === getSettings() && settings?.worldFields?.enabled;
  const read = () => readWorldFields(client, protocol, config, player, { mapLoader });
  const pause = (reason, seconds = 60) => ({ actions: [], notes: [reason], nextAt: clock(client) + seconds });
  const report = (label, status, extra = {}) => onStep?.({ label, ok: status === 'confirmed', status, ...extra });
  const settle = (s, record) => {
    if (!record || !live() || s.reason || !matches(id, s) || ledger.keyRecords()[key]?.id !== record.id) return false;
    const d = record.details;
    if (!d || d.guildId !== s.guildId || d.scenarioId !== s.scenarioId) return false;
    const owned = s.owned.some(f => f.gridIdx === d.gridIdx);
    const lost = !d.release && !owned && results.get(d.gridIdx) === false;
    if (d.release ? owned : !owned && !lost) return false;
    ledger.resolveKey(key, true);
    ledger.releaseCompletedKey(key);
    results.delete(d.gridIdx);
    report(d.label, lost ? 'failed' : 'confirmed', lost ? { error: '战败，暂停本轮换地' } :
      { note: '已占 ' + s.owned.length + '/' + s.max + '，本部保留 ' + s.owned.filter(f => f.home).length + ' 块' });
    return lost ? 'lost' : 'done';
  };
  if (!ledger || !live()) return pause('等待账号与账本就绪');
  const previous = ledger.keyRecords()[key];
  if (!previous && !allowed()) return pause('世界资源已关闭');
  let state = await read();
  if (state.reason) {
    const phase = state.war && warPhase(state.war, state.now);
    return pause(state.reason, phase?.inWar ? Math.max(1, Math.min(60, phase.updateAt - state.now)) : 60);
  }
  if (previous) {
    const result = settle(state, previous);
    if (result === 'lost') return pause('占地战败，等待舰队状态更新', 1800);
    if (!result) return pause('前次' + previous.details?.label + '尚未确认，不重复发送或继续弃地', 15);
  }
  if (!allowed()) return pause('配置或账号已变化，重新核对');
  let plan = planWorldFields(state, settings, ledger, client);
  const proposed = plan.actions[0];
  const initialMax = state.max;
  if (!proposed) return plan;
  if (!protocol?.ChallengeResFieldRequest || (proposed.drop && !protocol.GiveUpResFieldRequest))
    return pause('当前协议不支持所需的资源地操作');
  // 占地和放弃分开核对。放弃后必须是同一个目标、同一编队且确有空位。
  for (const release of proposed.drop ? [true, false] : [false]) {
    if (!allowed()) return pause('配置或账号已变化');
    state = await read();
    if (!allowed() || state.reason || !matches(id, state)) return pause(state.reason || '执行条件已变化');
    if (state.max !== initialMax) return pause('占地容量已变化');
    if (!release && proposed.drop) {
      const prior = ledger.keyRecords()[key];
      if (!prior?.details?.release || prior.details.gridIdx !== proposed.drop.gridIdx || !settle(state, prior))
        return pause('等待确认原地块已释放，暂不继续', 15);
    }
    plan = planWorldFields(state, settings, ledger, client);
    const step = plan.actions[0];
    if (!step || step.target.gridIdx !== proposed.target.gridIdx || step.drop?.gridIdx !== (release ? proposed.drop.gridIdx : undefined) ||
        (release && step.drop.lost !== proposed.drop.lost) || step.buildingId !== proposed.buildingId || step.cost !== proposed.cost) return pause('领地、舰队或目标变化，保留当前地块');
    const gridIdx = (release ? step.drop : step.target).gridIdx;
    const command = release ? planFieldGiveUp(state, gridIdx) :
      planFieldOccupy(state, gridIdx, { fleetBuildingIds: [step.buildingId] });
    if (!command.action) return pause(command.error);
    const { request, body } = command.action;
    const label = release ? (step.drop.lost ? '释放失效地块 ' : '释放 ') + describe(step.drop) + '，准备占领 ' + describe(step.target) :
      step.buildingId + ' 占领 ' + describe(step.target) + ' · 汽油 ' + step.cost;
    const beforeSend = () => {
      const now = clock(client), phase = warPhase(state.war, now);
      return allowed() && dayStart(now) === dayStart(state.now) && !phase.inWar && (!release || step.drop.lost || phase.replace) &&
        !dispatchReservationReason(client, settings, 'worldFields', step.buildingId);
    };
    if (!beforeSend()) return pause('发送前条件变化');
    const ticket = ledger.reserve(release ? {} : { worldFieldPetrol: step.cost }, {}, {}, {
      uniqueKey: key, details: { kind: 'worldField', guildId: id.guildId, scenarioId: id.scenarioId, gridIdx, label,
        release, ...(release ? {} : { buildingId: step.buildingId }) },
    });
    results.delete(gridIdx);
    try {
      if (!beforeSend()) { ledger.cancel(ticket); return pause('发送前条件变化'); }
      await client.sendWatch(request, body, { window: 600, beforeSend });
    } catch (error) {
      const rejected = error.request === request && (error.notSent || error.prompt);
      if (rejected) ledger.cancel(ticket);
      report(label, rejected ? 'rejected' : 'unknown', { error: error.message, reason: error.message });
      return pause(rejected ? '资源地操作未执行，稍后重新核对' : '前次资源地操作待确认', rejected ? 300 : 15);
    }
    if (release) continue;
    if (!live()) return pause('等待恢复后核对占地');
    const record = ledger.keyRecords()[key];
    const after = await read();
    const done = settle(after, record);
    if (done === 'lost') return pause('占地战败，等待舰队状态更新', 1800);
    if (!done) report(label, 'pending', { reason: '等待本人资源地列表确认，期间不再弃地' });
    return { ...plan, notes: [done ? '已确认占地' : '已派遣，等待核对占地'], nextAt: clock(client) + (done ? 5 : 15) };
  }
}
