import { beijingDay } from './usage-ledger.mjs';
import { dailyEnabled, goalRemaining, goalView } from './daily-goals.mjs';
import { runDailyDiscount } from './discount-daily.mjs';
import { runChallengeRound } from './challenge-automation.mjs';
import { runPirateSweeps } from './pirate-sweeps.mjs';
import { runAllianceRadar } from './alliance-radar.mjs';
import { runMutual } from './alliance-automation.mjs';
import { claimDailies } from './dailies.mjs';
import { workshopDaily } from './workshop-daily.mjs';
import { radarKey, recordsInWorld } from './fleet-settlement.mjs';
import { exactAutomationId } from './automation-policy.mjs';

export function remainingRadar(snapshot, daily, ledger) {
  const pending = new Set(snapshot.events.filter((e) => [2, 3, 4].includes(e.state)).map(radarKey));
  for (const record of Object.values(recordsInWorld(ledger.keyRecords(), snapshot.world))) {
    const d = record.details;
    if (d?.kind === 'radarSend' && !record.confirmed && !record.expired && d.active !== false)
      pending.add(d.eventKey);
  }
  return { pending: pending.size, left: Math.max(0, (goalRemaining(daily, 1011) ?? 0) - pending.size) };
}

// One pass in the normal account queue. Continuous drivers run first and own
// their respective tasks. The temporary views are never written to settings.
export async function runDailyMode(
  client,
  protocol,
  config,
  player,
  { getSettings, enabled, ledger, scheduler, challengeOptions, report, canUseFleet, canDispatch, mutualBusy },
) {
  const s = getSettings();
  if (!dailyEnabled(s) || !enabled() || !ledger || !protocol?.DailyTaskInfoRequest) return;
  const initialDay = ledger.snapshot().day;
  const live = () =>
    enabled() &&
    getSettings() === s &&
    client.connected !== false &&
    beijingDay(scheduler.now() * 1000) === initialDay;
  const read = () => client.request('DailyTaskInfoRequest', {}, 'DailyTaskInfoResponse');
  let daily = await read();
  const reset = daily.dailyResetTime;
  const active = () =>
    live() && Number.isSafeInteger(reset) && scheduler.now() < reset && daily.dailyResetTime === reset;
  const note = (key, entry) =>
    report({
      ...entry,
      key: 'dailyMode.' + key,
      taskKey: 'dailyMode.' + key,
      label: entry.label || entry.title || '每日任务',
      status: entry.pending ? 'pending' : entry.status,
    });
  const check = async (key, run) => {
    if (!active()) return;
    try {
      await run((entry) => note(key, entry));
    } catch (error) {
      note(key, { label: '每日任务 · ' + key, ok: false, error: error.message });
    }
  };
  if (!active()) return note('enabled', { skipped: true, reason: '每日任务日期尚未确认' });
  const refresh = async (id) => {
    daily = await read();
    return active() ? goalRemaining(daily, id) : null;
  };
  const task = (id) => goalView(s, daily).find((t) => t.id === id);
  const initial = goalView(s, daily);
  if (s.dailyMode.shop)
    await check('shop', async (emit) => {
      if (goalRemaining(daily, 1007) === null) return;
      await runDailyDiscount(client, protocol, config, player, {
        getSettings,
        ledger,
        enabled: active,
        report: emit,
      });
    });
  if (task(1003).run)
    await check('battle', async (emit) => {
      if (!((await refresh(1003)) > 0)) return;
      const one = { ...s, progression: { ...s.progression, mainline: true, trials: false } };
      await runChallengeRound(client, config, {
        ...challengeOptions,
        mode: 'progression',
        enabled: active,
        getSettings: () => one,
        report: emit,
      });
    });
  if (task(1010).run)
    await check('pirate', async (emit) => {
      const remaining = await refresh(1010);
      if (remaining > 0)
        await runPirateSweeps(client, config, player, {
          getSettings,
          ledger,
          enabled: active,
          scheduler,
          report: emit,
          maxSweeps: remaining,
          remaining: () => refresh(1010),
        });
    });
  const inGuild = !!exactAutomationId(player?.guildId);
  if (task(1011).mode === '仅做日常')
    await check('radar', async (emit) => {
      if (!inGuild || !canDispatch())
        return emit({ skipped: true, reason: !inGuild ? '尚未加入联盟' : '城战时段暂停派舰' });
      const auto = { ...s, radar: { ...s.radar, enabled: true } };
      await runAllianceRadar(client, config, player, {
        getSettings: () => auto,
        ledger,
        enabled: () => active() && canDispatch(),
        report: emit,
        canUseFleet,
        dailyRemaining: async (snapshot) => {
          await refresh(1011);
          const { pending, left } = remainingRadar(snapshot, daily, ledger);
          scheduler.observe('dailyMode.radar', task(1011).text + ' · 在途 ' + pending + ' · 可新增 ' + left);
          return active() ? left : 0;
        },
      });
    });
  if (task(1013).run || task(1014).run)
    await check('mutual', async (emit) => {
      if (!inGuild || mutualBusy?.())
        return emit({ skipped: true, reason: inGuild ? '手动互助进行中' : '尚未加入联盟' });
      await refresh(1014);
      const help = task(1013),
        ask = task(1014);
      if (!active() || (!help.run && !ask.run)) return;
      const p = s.alliance;
      const useExchange = !p.requestMaterials.length && !p.allowedMaterials.length;
      const limited = {
        ...s,
        alliance: {
          ...p,
          enabled: true,
          mutual: true,
          recruit: false,
          autoAsk: ask.run,
          autoHelp: help.run,
          mutualMode: useExchange ? 'exchange' : p.mutualMode,
        },
      };
      await runMutual(client, protocol, config, player, {
        getSettings: () => limited,
        ledger,
        enabled: active,
        report: emit,
        daily: {
          ask: ask.remaining,
          help: help.remaining,
          target: daily.dailyTask.find((t) => t.id === 1014)?.targetProgress ?? 0,
        },
      });
    });
  if (!active()) return;
  daily = await read();
  if (!active()) return;
  if (daily.dailyTask?.some((t) => t.targetProgress > 0 && t.progress >= t.targetProgress && !t.rewardClaimed)) {
    scheduler.clear('dailyRewards');
    scheduler.clear('chests');
    await claimDailies(client, protocol, {
      config,
      settings: s,
      scheduler,
      enabled: (key) => active() && key !== 'gift' && s.schedule[key],
      onStep: (e) => report({ ...e, taskKey: 'dailyRewards', label: e.note || e.title }),
    });
    daily = await read();
  }
  if (!active()) return;
  const rows = goalView(s, daily);
  for (const key of new Set(rows.map((t) => t.key))) {
    const related = rows.filter((t) => t.key === key);
    const prior = scheduler.status('dailyMode.' + key);
    scheduler.expect('dailyMode.' + key, Math.min(reset, scheduler.now() + s.loop.everySeconds));
    const detail =
      prior?.text &&
      !prior.text.includes(' · 仅做日常') &&
      !prior.text.includes(' · 持续运行') &&
      related.some((t) => t.run)
        ? ' · ' + prior.text
        : '';
    scheduler.observe(
      'dailyMode.' + key,
      related.map((t) => t.text).join('，') + detail,
      detail ? prior.state : 'waiting',
    );
  }
  const workshop = workshopDaily(daily, config);
  const line = rows.map((t) => t.title + t.progress).join('，')
    + (workshop ? '，庇护所工坊体力 ' + workshop.progress + '/20' + (workshop.claimed ? ' 已领奖' : '') : '');
  const changed = rows.some((t, i) => t.progress !== initial[i].progress);
  scheduler.observe('dailyMode.enabled', line, changed ? 'ok' : 'waiting');
  if (changed) report({ taskKey: 'dailyMode.enabled', label: '每日目标核对 · ' + line, reason: line, ok: true });
}
