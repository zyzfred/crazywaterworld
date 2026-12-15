import { exactAutomationId } from './automation-policy.mjs';
import { toNumber } from './client.mjs';
import { dispatchReservationReason, fleetRecordReason } from './fleet-availability.mjs';
import { registerFleetReservations } from './fleet-reservations.mjs';
import { fleetAtHome } from './fleet-settlement.mjs';
import { runSiliconMining } from './silicon-mining.mjs';
import { readWorldBoss, runWorldBoss, worldBossDailyCount } from './world-boss.mjs';
import { driveFormationChanges, planBossLoadout, readBossLoadout, refreshBossCores } from './world-boss-loadout.mjs';

const owner = 'boss-loadout';
const dayMs = 86400000;
const offset = 8 * 3600000;
const clock = client => (client.serverClockOffsetMs || 0) + Date.now();
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const ask = (client, name, body = {}) => client.request(name + 'Request', body, name + 'Response');
const minute = text => /^([01]\d|2[0-3]):[0-5]\d$/.test(text) ? Number(text.slice(0, 2)) * 60 + Number(text.slice(3)) : NaN;
const terminal = phase => !phase || phase === 'done';
const changed = phase => ['apply', 'challenge', 'battle', 'restore'].includes(phase);
const storageKey = world => 'world-boss-loadout:' + world;

export function bossPresetWindow(now, policy) {
  const startMinute = minute(policy?.presetStart), endMinute = minute(policy?.presetEnd);
  if (!Number.isFinite(startMinute) || !Number.isFinite(endMinute) || startMinute === endMinute) return { active: false, next: Infinity };
  const midnight = Math.floor((now + offset) / dayMs) * dayMs - offset;
  const span = ((endMinute - startMinute + 1440) % 1440) * 60000;
  const today = midnight + startMinute * 60000;
  const start = now < today ? today - dayMs : today;
  const end = start + span;
  return { active: now < end, start, end, next: start + dayMs };
}

const dayOf = ms => Math.floor((ms + offset) / dayMs);
const completedToday = (run, now) => run?.completedDay === dayOf(now)
  || Boolean(run?.battleEnded && run.sentAt && dayOf(run.sentAt * 1000) === dayOf(now));

export function bossDispatchWindow(now, policy) {
  const base = bossPresetWindow(now, policy);
  const midnight = dayOf(now) * dayMs - offset;
  if (base.active || !(base.start >= midnight)) return base;
  return { ...base, active: true, catchUp: true, start: base.end, end: midnight + dayMs,
    standby: now >= midnight + 19 * 3600000 && Boolean(policy.fleetIds?.length) };
}

function worldKey(player) {
  return exactAutomationId(player?.worldId);
}

function getRun(ledger, world) {
  return world && ledger?.keyRecords?.()[storageKey(world)]?.details;
}

function storeRun(ledger, world, run) {
  const key = storageKey(world);
  if (ledger.hasKey(key)) ledger.resolveKey(key, true, run);
  else ledger.confirm(ledger.reserve({}, {}, {}, { uniqueKey: key, details: run }));
}

export function bindBossPresetFleets(client, ledger, player) {
  const world = worldKey(player);
  const held = () => {
    const run = getRun(ledger, world);
    return terminal(run?.phase) ? [] : run.held ?? [];
  };
  registerFleetReservations(client, owner, id => held().includes(id), () => held().length > 0);
}

function currentRun(ledger, player) {
  const world = worldKey(player);
  if (world) return getRun(ledger, world);
  return Object.entries(ledger?.keyRecords?.() ?? {}).filter(([key, record]) =>
    key.startsWith('world-boss-loadout:') && !terminal(record.details?.phase))
    .sort((a, b) => (b[1].details.updatedAt ?? 0) - (a[1].details.updatedAt ?? 0))[0]?.[1].details;
}

export function bossPresetStatus(ledger, player) {
  const run = currentRun(ledger, player);
  return run ? {
    phase: run.phase, text: run.text, buildingId: run.fleet ?? null, damage: run.damage ?? null,
    checkedAt: run.updatedAt ?? null, waiting: run.waiting ?? [], end: run.end, recovered: run.recovered ?? false,
  } : null;
}

export function bossPresetPending(ledger, player) {
  return !terminal(currentRun(ledger, player)?.phase);
}

export function formationWearProtected(ledger, player, { heroId, fleetId, equipmentUid } = {}) {
  const run = currentRun(ledger, player);
  if (!changed(run?.phase)) return false;
  if (heroId) return run.heroIds?.includes(heroId) ?? false;
  if (fleetId) return run.held.includes(fleetId);
  if (equipmentUid) return run.steps.some(step => step.type === 'equipment' && step.key === exactAutomationId(equipmentUid));
  return true;
}

export function nextBossPresetCheck(client, player, policy, ledger, nextPoll = 0) {
  const now = clock(client), run = getRun(ledger, worldKey(player));
  if (!terminal(run?.phase)) {
    const cutoff = run.phase === 'waiting' || run.phase === 'apply' || run.phase === 'challenge' ? run.end : Infinity;
    return Math.min(cutoff > now ? cutoff - (client.serverClockOffsetMs || 0) : Infinity, nextPoll);
  }
  const damageCheck = run?.awaitingDamageUntil > now ? nextPoll : Infinity;
  if (!policy?.enabled || !policy.usePreset || !policy.preset) return damageCheck;
  const window = bossDispatchWindow(now, policy);
  const midnight = (dayOf(now) + 1) * dayMs - offset;
  const delta = client.serverClockOffsetMs || 0;
  if (!window.active || completedToday(run, now)) return Math.min(damageCheck, Math.min(midnight, window.next) - delta);
  const retry = run?.start === window.start && run.retryAt > now ? run.retryAt - delta : nextPoll;
  return Math.min(damageCheck, retry, window.end - delta);
}

function blockingReservation(client, settings, ledger, world, id) {
  return fleetRecordReason(ledger.keyRecords(), id, world)
    || dispatchReservationReason(client, settings, 'worldBoss', id, { ignoreLegacyOwners: [owner] });
}

export async function previewBossPreset(client, config, player, settings, ledger, options = {}) {
  const state = await readWorldBoss(client, config, player, settings, ledger, {
    ...options, preset: true, requireFleet: false, ignorePresetLock: true,
  });
  if (state.reason) return { state, reason: state.reason, blockers: [], summary: [] };
  if (!settings.worldBoss.preset) return { state, reason: '请先保存 Boss 专用阵容', blockers: [], summary: [] };
  const context = await readBossLoadout(client, config, player);
  const world = worldKey(player);
  const { preset, upgrades } = refreshBossCores(context, config, settings.worldBoss.preset);
  const plan = planBossLoadout(context, config, preset, state.fleets.filter(fleet => !fleet.reason),
    id => options.cityReservedFleetIds?.includes(id) ? '城战时段预留' : blockingReservation(client, settings, ledger, world, id));
  return { ...plan, preset, upgrades, summary: [...upgrades, ...(plan.summary ?? [])], state };
}

async function recentReports(client) {
  const response = await ask(client, 'CampaignReports', { pageNo: 0 });
  if (!Array.isArray(response?.reports)) throw Error('世界 Boss 个人战报未同步');
  return response.reports;
}

function matchedReport(reports, run) {
  const matches = reports.filter(report => {
    const uid = exactAutomationId(report.uid);
    return uid && report.type === 5 && report.worldBoss?.bossId === run.bossId
      && toNumber(report.createTime) >= run.sentAt && !run.beforeReports.includes(uid);
  });
  return matches.length === 1 ? matches[0] : null;
}

export async function tickBossPreset(client, protocol, config, player, { getSettings, ledger, enabled, mayDispatch = () => true, onCoreUpgrade, report = () => {} }) {
  const world = worldKey(player);
  if (!world || !ledger || !enabled()) return;
  const settings = getSettings(), policy = settings?.worldBoss;
  const now = clock(client), window = bossDispatchWindow(now, policy);
  const stored = getRun(ledger, world);
  if (stored?.phase === 'done' && stored.awaitingDamageUntil > now) {
    const battle = matchedReport(await recentReports(client).catch(() => []), stored);
    if (battle && enabled()) {
      const damage = toNumber(battle.worldBoss.damage);
      storeRun(ledger, world, { ...stored, damage, awaitingDamageUntil: 0, updatedAt: Math.floor(clock(client) / 1000) });
      report({ label: '世界 Boss 个人战报 · 伤害 ' + damage, ok: true });
    }
  }
  if (terminal(stored?.phase) && (!policy?.enabled || !policy.usePreset || !policy.preset || !window.active ||
      completedToday(stored, now) || !mayDispatch() || stored?.start === window.start && stored.retryAt > now)) return;
  const run = (!terminal(stored?.phase) ? stored : null) ?? {
    start: window.start, end: window.end, catchUp: Boolean(window.catchUp), phase: 'waiting', held: [], recalled: [], cursor: 0,
  };
  const save = patch => {
    Object.assign(run, patch, { updatedAt: Math.floor(clock(client) / 1000) });
    storeRun(ledger, world, run);
  };
  const operating = () => enabled() && world === worldKey(player);
  const applyAllowed = () => {
    const latest = getSettings()?.worldBoss;
    return operating() && mayDispatch() && latest?.enabled && latest.usePreset && latest.preset
      && clock(client) < run.end && clock(client) >= run.start
      && bossDispatchWindow(clock(client), latest).start === run.start
      && (!run.originalPreset || equal(run.originalPreset, latest.preset));
  };
  const finish = (text, recovered = false) => save({
    phase: 'done', text, recovered, retryAt: clock(client) + 60000, waiting: [], held: [], heroIds: [], steps: [], pending: null,
    awaitingDamageUntil: run.battleEnded && run.damage == null ? clock(client) + 10 * 60000 : 0,
  });
  const dispatch = async standby => {
    const beforeReports = (await recentReports(client)).map(row => exactAutomationId(row.uid)).filter(Boolean);
    const mode = standby ? '晚间勾选舰队兜底' : (run.catchUp ? '专用阵容补打' : '按时使用专用阵容')
      + ' · 阵法 ' + run.preset.presetId + ' · ' + run.preset.heroes.map(h => h.heroId).join('、');
    let outcome;
    await runWorldBoss(client, config, player, {
      getSettings, ledger, enabled: operating, onlyFleet: standby ? null : run.fleet, standby,
      maySend: () => applyAllowed() && settings === getSettings()
        && (!standby || bossDispatchWindow(clock(client), policy).standby),
      beforeChallenge({ key, boss, sentAt, buildingId }) {
        save({ phase: 'battle', key, sentAt, fleet: buildingId, held: standby ? [buildingId] : run.held,
          bossId: boss.bossId, grid: boss.gridIdx, beforeReports, mode, standby, text: buildingId + ' · 正在核对派遣' });
      },
      report(entry) { outcome = entry; report({ ...entry, label: entry.label + ' · ' + mode }); },
    });
    if (run.phase !== 'battle' || !ledger.hasKey(run.key)) {
      const reason = outcome?.reason || outcome?.error || '未出征';
      if (standby) finish(reason);
      else save({ phase: 'restore', text: reason + '，正在还原' });
    }
  };
  try {
    if (run.phase === 'waiting') {
      if (!applyAllowed()) { finish('备战时段已结束，未出征'); return; }
      let planned;
      try {
        planned = await previewBossPreset(client, config, player, settings, ledger);
      } catch (error) {
        planned = { reason: error.message, blockers: [] };
      }
      if (!applyAllowed() || settings !== getSettings()) return;
      if (planned.state?.count > 0) {
        run.completedDay = dayOf(planned.state.checkedAt * 1000);
        finish('服务器今日挑战 ' + planned.state.count + ' 次，无需再次出征');
        report({ label: '世界 Boss · ' + run.text, ok: true });
        return;
      }
      if (planned.upgrades?.length && onCoreUpgrade) {
        if (onCoreUpgrade(policy.preset, planned.preset)) {
          report({ label: '世界 Boss 核芯预设已更新 · ' + planned.upgrades.join('、'), ok: true });
        }
        return;
      }
      if (planned.reason) {
        if (run.text !== planned.reason) report({ label: '世界 Boss 专用阵容', skipped: true, reason: planned.reason });
        if (window.standby && !planned.state?.reason) {
          save({ held: [], waiting: [], heroIds: [], steps: [], text: '专用阵容暂不可用，复核已勾选舰队' });
          await dispatch(true);
          return;
        }
        if (run.catchUp && !planned.blockers.length) { finish(planned.reason); return; }
        const active = planned.blockers.filter(row => planned.state.fleets.find(fleet => fleet.buildingId === row.id)?.state === 5);
        const ids = active.map(row => row.id).filter(id => !run.recalled.includes(id));
        save({ held: planned.blockers.map(row => row.id), waiting: planned.blockers, text: planned.reason });
        const reconciling = Object.values(ledger.keyRecords()).some(record => record.details?.kind === 'siliconRetreat'
          && record.details.worldId === world && run.recalled.includes(record.details.buildingId));
        if ((ids.length || reconciling) && applyAllowed()) await runSiliconMining(client, protocol, config, player, {
          getSettings, ledger,
          enabled: () => applyAllowed() && settings === getSettings(),
          retreatOnly: true, retreatFleetIds: ids, retreatReason: '占用世界 Boss 阵容英雄',
          authorizeRetreat(step) {
            if (!ids.includes(step.buildingId) || run.recalled.includes(step.buildingId)) return false;
            save({ recalled: [...run.recalled, step.buildingId], text: step.buildingId + '撤回中' });
            return true;
          },
          report,
        });
        return;
      }
      save({ phase: 'apply', held: planned.touched, fleet: planned.fleet, steps: planned.steps, heroIds: planned.heroIds,
        waiting: [], cursor: 0, preset: planned.preset, originalPreset: policy.preset, text: '已保存原配置，开始应用 Boss 阵容' });
    }
    if ((run.phase === 'apply' || run.phase === 'challenge') && !applyAllowed()) {
      save({ phase: 'restore', text: '本次未出征，正在还原' });
    }
    if (run.phase === 'apply') {
      const completed = await driveFormationChanges(client, config, run, save, operating, applyAllowed);
      if (completed) save({ phase: 'challenge', text: '阵容已应用，正在复核出征条件' });
    }
    if (run.phase === 'challenge' && applyAllowed()) {
      const live = await readBossLoadout(client, config, player);
      const prepared = live.docks.get(run.fleet);
      const matches = prepared?.presetId === run.preset.presetId
        && live.fleets.has(run.fleet)
        && equal(prepared.heroPositions.map(slot => [slot.heroId, slot.pos.x, slot.pos.y]),
          run.preset.heroes.map(hero => [hero.heroId, hero.x, hero.y]));
      if (!matches) { save({ phase: 'restore', text: '出征前阵容已变化，正在还原' }); return; }
      const check = planBossLoadout(live, config, run.preset, [{ buildingId: run.fleet }], () => '');
      if (check.reason || check.steps.length) { save({ phase: 'restore', text: '出征前穿戴已变化，正在还原' }); return; }
      await dispatch(false);
    }
    if (run.phase === 'battle') {
      const own = (await ask(client, 'MyFleets')).fleets;
      if (!Array.isArray(own)) throw Error('世界 Boss 舰队状态未同步');
      const fleet = own.find(item => item.buildingId === run.fleet);
      const record = ledger.keyRecords()[run.key];
      const atTarget = fleet && (fleet.state === 2 && fleet.targetGridIdx === run.grid || [3, 5].includes(fleet.state) && fleet.curGridIdx === run.grid);
      const battle = matchedReport(await recentReports(client).catch(() => []), run);
      const home = fleetAtHome(fleet);
      let counted = false;
      if (home && !battle && !run.seenOnCourse && !record?.details?.observed && dayOf(run.sentAt * 1000) === dayOf(clock(client))) {
        const counter = await ask(client, 'CounterInfo');
        const checked = clock(client);
        counted = dayOf(run.sentAt * 1000) === dayOf(checked) && worldBossDailyCount(counter.counters, Math.floor(checked / 1000)) > 0;
      }
      const observed = battle || atTarget || counted || run.seenOnCourse || record?.details?.observed;
      if (observed && (!record?.details?.observed || home && record?.details?.active)) {
        ledger.resolveKey(run.key, true, { ...(record?.details ?? {}), observed: true, active: !home });
      }
      const damage = battle ? toNumber(battle.worldBoss.damage) : run.damage ?? null;
      if (battle && run.damage == null) report({ label: '世界 Boss 个人战报 · ' + run.fleet + ' · 伤害 ' + damage, ok: true });
      if (home && (observed || record?.confirmed && record?.details?.active === false)) {
        save({ phase: 'restore', damage, battleEnded: true, text: '已归队，正在还原原配置' });
      } else save({ damage, seenOnCourse: Boolean(run.seenOnCourse || atTarget),
        text: run.fleet + (atTarget ? ' · 挑战中，等待返航' : ' · 等待首战或返航确认') });
    }
    if (run.phase === 'restore') {
      const completed = await driveFormationChanges(client, config, run, save, operating, applyAllowed);
      if (completed) {
        finish(run.standby ? '兜底舰队已归队，未改动阵容' : run.battleEnded ? 'Boss 舰队已归队，原配置已还原' : '本次未出征，原配置已还原', true);
        report({ label: '世界 Boss · ' + run.text, ok: true });
      }
    }
  } catch (error) {
    if (operating()) {
      if (changed(run.phase) && !run.pending && run.phase !== 'battle') {
        save({ phase: 'restore', text: error.message + '，等待还原' });
      } else save({ text: error.message });
    }
    report({ label: '世界 Boss 专用阵容', ok: false, error: error.message });
  }
}
