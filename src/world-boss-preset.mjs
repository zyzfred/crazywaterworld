import { exactAutomationId } from './automation-policy.mjs';
import { toNumber } from './client.mjs';
import { dispatchReservationReason, fleetRecordReason } from './fleet-availability.mjs';
import { registerFleetReservations } from './fleet-reservations.mjs';
import { fleetAtHome } from './fleet-settlement.mjs';
import { runSiliconMining } from './silicon-mining.mjs';
import { readWorldBoss, runWorldBoss } from './world-boss.mjs';
import { driveFormationChanges, planBossLoadout, readBossLoadout } from './world-boss-loadout.mjs';

const owner = 'boss-loadout';
const dayMs = 86400000;
const offset = 8 * 3600000;
const clock = client => Date.now() + (client.serverClockOffsetMs || 0);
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
  const window = bossPresetWindow(now, policy);
  return Math.min(damageCheck, window.active && run?.start !== window.start
    ? Math.min(nextPoll, window.end - (client.serverClockOffsetMs || 0)) : window.next - (client.serverClockOffsetMs || 0));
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
  const plan = planBossLoadout(context, config, settings.worldBoss.preset, state.fleets.filter(fleet => !fleet.reason),
    id => options.cityReservedFleetIds?.includes(id) ? '城战时段预留' : blockingReservation(client, settings, ledger, world, id));
  return { summary: [], ...plan, state };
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

export async function tickBossPreset(client, protocol, config, player, { getSettings, ledger, enabled, report = () => {} }) {
  const world = worldKey(player);
  if (!world || !ledger || !enabled()) return;
  const settings = getSettings(), policy = settings?.worldBoss;
  const now = clock(client), window = bossPresetWindow(now, policy);
  const stored = getRun(ledger, world);
  if (stored?.phase === 'done' && stored.awaitingDamageUntil > now) {
    const battle = matchedReport(await recentReports(client).catch(() => []), stored);
    if (battle && enabled()) storeRun(ledger, world, { ...stored, damage: toNumber(battle.worldBoss.damage),
      awaitingDamageUntil: 0, updatedAt: Math.floor(clock(client) / 1000) });
  }
  if (terminal(stored?.phase) && (!policy?.enabled || !policy.usePreset || !policy.preset || !window.active || stored?.start === window.start)) return;
  const run = (!terminal(stored?.phase) ? stored : null) ?? {
    start: window.start, end: window.end, phase: 'waiting', held: [], recalled: [], cursor: 0,
  };
  const save = patch => {
    Object.assign(run, patch, { updatedAt: Math.floor(clock(client) / 1000) });
    storeRun(ledger, world, run);
  };
  const operating = () => enabled() && world === worldKey(player);
  const applyAllowed = () => {
    const latest = getSettings()?.worldBoss;
    return operating() && latest?.enabled && latest.usePreset && clock(client) < run.end;
  };
  const finish = (text, recovered = false) => save({
    phase: 'done', text, recovered, waiting: [], held: [], heroIds: [], steps: [], pending: null,
    awaitingDamageUntil: run.battleEnded && run.damage == null ? clock(client) + 10 * 60000 : 0,
  });
  try {
    if (run.phase === 'waiting') {
      if (!applyAllowed()) { finish('备战时段已结束，未出征'); return; }
      const planned = await previewBossPreset(client, config, player, settings, ledger);
      if (!applyAllowed() || settings !== getSettings()) return;
      if (planned.reason) {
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
        waiting: [], cursor: 0, preset: policy.preset, text: '已保存原配置，开始应用 Boss 阵容' });
    }
    if ((run.phase === 'apply' || run.phase === 'challenge') && !applyAllowed()) {
      save({ phase: 'restore', text: '本次未出征，正在还原' });
    }
    if (run.phase === 'apply') {
      const completed = await driveFormationChanges(client, config, run, save, operating, applyAllowed);
      if (completed) save({ phase: 'challenge', text: '阵容已应用，正在复核出征条件' });
    }
    if (run.phase === 'challenge' && applyAllowed()) {
      const beforeReports = (await recentReports(client)).map(row => exactAutomationId(row.uid)).filter(Boolean);
      const live = await readBossLoadout(client, config, player);
      const prepared = live.docks.get(run.fleet);
      const matches = prepared?.presetId === run.preset.presetId
        && live.fleets.has(run.fleet)
        && equal(prepared.heroPositions.map(slot => [slot.heroId, slot.pos.x, slot.pos.y]),
          run.preset.heroes.map(hero => [hero.heroId, hero.x, hero.y]));
      if (!matches) { save({ phase: 'restore', text: '出征前阵容已变化，正在还原' }); return; }
      const check = planBossLoadout(live, config, run.preset, [{ buildingId: run.fleet }], () => '');
      if (check.reason || check.steps.length) { save({ phase: 'restore', text: '出征前穿戴已变化，正在还原' }); return; }
      let outcome;
      await runWorldBoss(client, config, player, {
        getSettings, ledger, enabled: operating, onlyFleet: run.fleet, maySend: applyAllowed,
        beforeChallenge({ key, boss, sentAt }) {
          save({ phase: 'battle', key, sentAt, bossId: boss.bossId, grid: boss.gridIdx, beforeReports, text: run.fleet + ' · 正在核对派遣' });
        },
        report(entry) { outcome = entry; report(entry); },
      });
      if (run.phase === 'challenge' || run.phase === 'battle' && !ledger.hasKey(run.key)) {
        save({ phase: 'restore', text: (outcome?.reason || outcome?.error || '未出征') + '，正在还原' });
      }
    }
    if (run.phase === 'battle') {
      const own = (await ask(client, 'MyFleets')).fleets;
      if (!Array.isArray(own)) throw Error('世界 Boss 舰队状态未同步');
      const fleet = own.find(item => item.buildingId === run.fleet);
      const record = ledger.keyRecords()[run.key];
      const atTarget = fleet && (fleet.state === 2 && fleet.targetGridIdx === run.grid || [3, 5].includes(fleet.state) && fleet.curGridIdx === run.grid);
      const report = matchedReport(await recentReports(client).catch(() => []), run);
      if (report || atTarget) ledger.resolveKey(run.key, true, { ...(record?.details ?? {}), observed: true });
      if (atTarget) save({ seenOnCourse: true, text: run.fleet + ' · 挑战中，等待返航' });
      const damage = report ? toNumber(report.worldBoss.damage) : run.damage ?? null;
      if (fleetAtHome(fleet) && (report || run.seenOnCourse || record?.details?.observed || record?.confirmed && record?.details?.active === false)) {
        save({ phase: 'restore', damage, battleEnded: true, text: '已归队，正在还原原配置' });
      } else save({ damage, text: run.fleet + ' · 等待首战或返航确认' });
    }
    if (run.phase === 'restore') {
      const completed = await driveFormationChanges(client, config, run, save, operating, applyAllowed);
      if (completed) finish(run.key ? 'Boss 舰队已归队，原配置已还原' : '本次备战已结束，原配置已还原', true);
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
