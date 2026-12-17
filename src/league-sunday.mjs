import { randomUUID } from 'node:crypto';
import { higherLeagueRival, leagueBalances, leagueBattleReason, leagueId, leagueNow, leagueOrder, previewLeagueFight, readLeagueEditor, readLeagueInfo, readLeagueLast,
  readLeagueOwnPower, readLeagueRivals, rosterSignature, sameLeagueValue } from './league-state.mjs';
import { LEAGUE_RESTORE_KEY, leagueFightOnce, pendingLeagueFight, reconcileLeagueFight, writeLeagueFormation } from './league-operations.mjs';

const DAY = 86_400_000;
const UTC8 = 28_800_000;
const OPEN = 21_600_000;
const CHECKPOINT = (23 * 60 + 40) * 60_000;
const CLOSE = 86_370_000;
const SETTLEMENT = DAY;
const weekKey = sunday => 'leagueSunday:' + sunday;

export function leagueSundayWindow(now, startTime) {
  const local = now + UTC8;
  const day = Math.floor(local / DAY);
  const weekday = new Date(local).getUTCDay();
  const sunday = (day - weekday) * DAY - UTC8;
  const [hour, minute] = (startTime || '22:00').split(':').map(Number);
  const startOffset = Math.max(OPEN, (hour * 60 + minute) * 60_000);
  return { sunday, start: sunday + startOffset, checkpoint: sunday + CHECKPOINT, cutoff: sunday + CLOSE,
    settle: sunday + SETTLEMENT, next: sunday + 7 * DAY + Math.min(startOffset, CHECKPOINT), isSunday: weekday === 0 };
}

function regularClimbAt(now, options) {
  if (options?.autoClimb !== true) return Infinity;
  const local = now + UTC8;
  const day = Math.floor(local / DAY) * DAY - UTC8;
  const weekday = new Date(local).getUTCDay();
  if (weekday === 0 && options.mode !== 'off' || now >= day + CLOSE) return day + DAY + OPEN;
  return Math.max(now, day + OPEN);
}

export function nextLeagueRankCheck(client, settings, ledger) {
  const now = leagueNow(client);
  const offset = client.serverClockOffsetMs ?? 0;
  const records = ledger.keyRecords();
  const dailyAt = regularClimbAt(now, settings);
  const restore = records[LEAGUE_RESTORE_KEY];
  const active = settings?.autoClimb || settings?.mode && settings.mode !== 'off' || restore && !restore.confirmed;
  if (active && pendingLeagueFight(ledger)) return now - offset;
  if (restore && !restore.confirmed && (settings?.mode !== 'drop' || now >= restore.details.restoreAfter)) return now - offset;
  if (!settings || settings.mode === 'off') return dailyAt - offset;
  const clock = leagueSundayWindow(now, settings.startTime);
  const weekly = records[weekKey(clock.sunday)]?.details;
  if (now >= clock.cutoff) return Math.min(dailyAt, weekly && !weekly.final ? Math.max(now, clock.settle) : clock.next) - offset;
  if (now >= clock.start || settings.mode === 'drop' && now >= clock.checkpoint && !weekly?.checkpoint) return now - offset;
  return Math.min(dailyAt, clock.start, settings.mode === 'drop' && !weekly?.checkpoint ? clock.checkpoint : Infinity) - offset;
}

function saveWeek(ledger, clock, patch) {
  const key = weekKey(clock.sunday);
  const saved = ledger.keyRecords()[key]?.details;
  const details = { ...saved, ...patch, sunday: clock.sunday };
  if (saved) ledger.updateKeyDetails(key, details);
  else ledger.confirm(ledger.reserve({}, {}, {}, { uniqueKey: key, details }));
  return details;
}

function latestFight(rows) {
  return rows.filter(([key, r]) => key.startsWith('leagueFight:') && r.confirmed && r.details?.result?.ok)
    .map(([, r]) => r.details).sort((a, b) => b.finishedAt - a.finishedAt)[0];
}

export function readLeagueHistory(ledger) {
  const rows = Object.entries(ledger.keyRecords());
  const weekly = rows.filter(([key]) => /^leagueSunday:\d+$/.test(key)).map(([, r]) => r.details).sort((a, b) => b.sunday - a.sunday)[0] ?? null;
  const fight = latestFight(rows)?.result ?? null;
  return { weekly, fight };
}

function decision(state, mode) {
  if (!state.mine?.rank) return 'waiting';
  const rank = state.mine.rank;
  if (mode === 'promote') return state.roomDan >= 7 ? 'special' : rank === 1 ? 'in-range' : 'fight';
  if (state.roomDan >= 7) return 'special';
  if (mode === 'hold') return rank > 60 ? 'fight' : rank < 21 ? 'above' : 'in-range';
  return rank < 61 ? 'fight' : rank <= 100 ? 'in-range' : 'special';
}

const waiting = note => ({ ok: false, skipped: true, note });
const step = note => ({ ok: true, note });

async function downgradeFormation(client, config, player, ledger, state, clock, enabled) {
  let existing = ledger.keyRecords()[LEAGUE_RESTORE_KEY];
  if (existing?.confirmed && existing.details.sunday !== clock.sunday) {
    ledger.releaseCompletedKey(LEAGUE_RESTORE_KEY);
    existing = null;
  }
  if (existing?.confirmed) return { changed: false, reason: '本周已结束撤将操作，保留当前阵容' };
  let details = existing?.details;
  if (!details) {
    const editor = await readLeagueEditor(client, config, player);
    const power = new Map(editor.heroes.map(hero => [hero.id, hero.power]));
    if (state.teams.some(team => team.heroPositions.some(hero => !(power.get(hero.heroId) > 0)))) return { changed: false, reason: '无法确认英雄战力，暂缓撤将' };
    const weakened = state.teams.map(team => ({ ...team,
      heroPositions: [...team.heroPositions].sort((a, b) => power.get(a.heroId) - power.get(b.heroId)).slice(0, 1) }));
    details = { sunday: clock.sunday, restoreAfter: clock.settle, self: state.mine.id, period: state.period, original: state.teams, weakened };
    ledger.reserve({}, {}, {}, { uniqueKey: LEAGUE_RESTORE_KEY, details });
  }
  if (details.sunday !== clock.sunday || state.period !== details.period || !matchesEither(state, details)) {
    return { changed: false, reason: '阵容或本周分组已变化，保留当前阵容' };
  }
  const next = details.weakened.find(t => !sameLeagueValue(state.teams.find(s => s.index === t.index), t));
  if (!next) return { changed: false, reason: '' };
  const refreshed = await readLeagueInfo(client, config);
  if (sameLeagueValue(refreshed.teams.find(t => t.index === next.index), next)) return { changed: false, reason: '撤将状态已变化，等待重新确认' };
  if (!enabled() || !matchesEither(refreshed, details) || refreshed.period !== details.period) return { changed: false, reason: '撤将前积分赛阵容或策略已变化' };
  await writeLeagueFormation(client, config, next, enabled);
  return { changed: true, reason: '' };
}

function matchesEither(state, details) {
  return state.teamCount === details.original.length && state.teams.length === details.original.length
    && sameLeagueValue(leagueOrder(state), details.original.map(t => t.index))
    && state.teams.every(team => sameLeagueValue(team, details.original.find(t => t.index === team.index))
      || sameLeagueValue(team, details.weakened.find(t => t.index === team.index)));
}

async function restoreFormation(client, config, ledger, saved, state, enabled) {
  const details = saved.details;
  if (!matchesEither(state, details)) {
    ledger.resolveKey(LEAGUE_RESTORE_KEY, true, { ...details, restore: '阵容或队数已变化，保留当前阵容' });
    return waiting('保留当前积分赛阵容');
  }
  const next = details.original.find(t => !sameLeagueValue(t, state.teams.find(s => s.index === t.index)));
  if (next) {
    await writeLeagueFormation(client, config, next, enabled);
    return step('已恢复降段前第 ' + next.index + ' 队阵容');
  }
  ledger.resolveKey(LEAGUE_RESTORE_KEY, true, { ...details, restore: '已核对恢复' });
  return step('已核对降段前阵容');
}

async function runRankMatch(client, config, player, state, { ledger, connected, enabled, eligible, intent }) {
  const reason = leagueBattleReason(state, player, leagueNow(client));
  if (reason) return waiting(reason);
  const { tickets } = await leagueBalances(client);
  if (tickets < 1) return waiting('积分赛挑战券不足，等待恢复');
  const rivals = await readLeagueRivals(client);
  const last = intent === 'drop' ? await readLeagueLast(client, state) : null;
  const targets = intent === 'drop' ? rivals.filter(r => last?.id === r.id && r.id !== state.mine.id)
    : rivals.filter(r => r.id !== state.mine.id).sort((a, b) => Number(higherLeagueRival(state, b)) - Number(higherLeagueRival(state, a))
      || (b.score ?? -1) - (a.score ?? -1));
  if (!targets.length) return waiting(intent === 'drop' ? '本组榜单最后一名当前不在可挑战名单' : '当前没有可挑战的对手');
  const own = await readLeagueOwnPower(client, state);
  for (const target of targets) {
    if (!enabled()) return waiting('积分赛自动策略条件已变化');
    const preview = await previewLeagueFight(client, config, player, target.id, { state, rivals, own, intent });
    if (preview.plan) {
      const result = await leagueFightOnce(client, config, player, { ledger, token: randomUUID(), target: target.id, quote: preview.quote,
        enabled, connectionEnabled: connected, intent, eligible });
      return { ...result, note: result.message };
    }
  }
  return waiting(intent === 'drop' ? '当前对位无法预判输给榜末，等待候选变化'
    : `已检查 ${targets.length} 名对手，无预判可胜场次，保留 ${tickets} 张挑战券，等待候选变化`);
}

export async function runLeagueRankAutomation(client, config, player, { ledger, getSettings, connected }) {
  const now = leagueNow(client);
  const options = getSettings();
  const clock = leagueSundayWindow(now, options?.startTime);
  const saved = ledger.keyRecords()[LEAGUE_RESTORE_KEY];
  const restore = saved && !saved.confirmed && (now >= saved.details.restoreAfter || options?.mode !== 'drop');
  const weekly = ledger.keyRecords()[weekKey(clock.sunday)]?.details;
  const enabled = () => {
    const current = getSettings();
    const currentTime = leagueNow(client);
    const currentWindow = leagueSundayWindow(currentTime, current?.startTime);
    return connected() && current?.mode === options?.mode && currentWindow.sunday === clock.sunday && currentWindow.isSunday
      && currentTime >= currentWindow.start && currentTime < clock.cutoff;
  };
  if (pendingLeagueFight(ledger)) {
    const repaired = await reconcileLeagueFight(client, config, { ledger, enabled: connected });
    return { ...repaired, note: repaired.message };
  }
  const state = await readLeagueInfo(client, config);
  if (now >= clock.settle && weekly && !weekly.final && state.period !== weekly.period && state.dan > 0) {
    saveWeek(ledger, clock, { final: { dan: state.dan, observedAt: now } });
    return step('积分赛已结算，服务端段位 ' + state.dan);
  }
  if (restore) {
    if (saved.details.self !== leagueId(player.playerId)) return waiting('等待原角色连接后，再恢复积分赛阵容');
    return restoreFormation(client, config, ledger, saved, state, connected);
  }
  const prior = latestFight(Object.entries(ledger.keyRecords()));
  if (prior?.period === state.period && prior.self === state.mine?.id && prior.result.mismatch) {
    return waiting('上一场战报的出战顺序与预览不一致，等待手动核对');
  }
  if (regularClimbAt(now, options) === now) {
    if (state.mine?.rank === 1) return waiting('已到本组第 1 名，继续观察榜单');
    const climbEnabled = () => {
      const freshNow = leagueNow(client);
      return connected() && regularClimbAt(freshNow, getSettings()) === freshNow;
    };
    return runRankMatch(client, config, player, state, { ledger, connected, enabled: climbEnabled,
      eligible: info => info.mine?.rank > 1, intent: 'climb' });
  }
  if (!options || options.mode === 'off' || !clock.isSunday || now >= clock.cutoff) return waiting('等待积分赛结算或下次开放');
  const status = decision(state, options.mode);
  const checkpoint = options.mode === 'drop' && !weekly?.checkpoint && now >= clock.checkpoint;
  if (checkpoint || now >= clock.start && !weekly) {
    const patch = { period: weekly?.period ?? state.period, mode: options.mode, beforeRank: weekly?.beforeRank ?? state.mine?.rank ?? null };
    if (checkpoint) patch.checkpoint = { rank: state.mine?.rank ?? null, reached: status === 'in-range', observedAt: now, late: now - clock.checkpoint >= 60_000 };
    saveWeek(ledger, clock, patch);
    if (checkpoint) return step((patch.checkpoint.late ? '补录降段检查 · ' : '23:40 降段检查 · ') + (state.mine?.rank ? '第 ' + state.mine.rank + ' 名' : '排名未同步') + (status === 'in-range' ? '，已在降段区' : '，尚未确认达标'));
  }
  if (!enabled()) return waiting('等待周日排名策略开始');
  if (status === 'special') return waiting('本段位不适用当前固定名次目标');
  if (status === 'in-range' && options.mode !== 'drop') return waiting('已在排名目标区，继续观察');
  if (status === 'above') return waiting('当前名次高于保段区，等待榜单自然变化');
  const reason = leagueBattleReason(state, player, now);
  if (reason) return waiting(reason);
  if (options.mode === 'drop') {
    if (prior?.period === state.period && prior.self === state.mine.id && prior.intent === 'drop' && prior.result.verdict !== 'loss') {
      return waiting('上一场向榜末挑战未战败，等待重新核对实际对位');
    }
    const weak = await downgradeFormation(client, config, player, ledger, state, clock, enabled);
    if (weak.changed) return step('已撤下部分积分赛英雄，重新检查排名');
    if (weak.reason) return waiting(weak.reason);
    if (status === 'in-range') return waiting('已在排名目标区，继续观察');
  }
  return runRankMatch(client, config, player, state, { ledger, connected, enabled,
    eligible: snapshot => decision(snapshot, options.mode) === 'fight', intent: options.mode === 'drop' ? 'drop' : 'climb' });
}
