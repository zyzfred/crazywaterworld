import { dayOf, natural, positive, table } from './activity-actions.mjs';
import { exactAutomationId } from './automation-policy.mjs';

export const militaryGoals = ['skip', 'reward', '3', '2', '1'];
export const militaryDays = ['一', '二', '三', '四', '五', '六', '日'];
export const militaryDefaults = {
  enabled: false,
  ...Object.fromEntries(militaryDays.map((_, i) => ['day' + (i + 1), 'reward'])),
  overrideSettle: 0,
  overrideSubject: 0,
  overrideDay: 0,
  overrideGoal: 'reward',
  budgetSettle: 0,
  budgetSubject: 0,
  budgetDay: 0,
  farmAccelerators: 'off',
  dailyAcceleratorLimit: 0,
  dailyDiamondLimit: 0,
  acceleratorLimit: 0,
  diamondLimit: 0,
  materialLimits: {}
};

export function militaryCalendar(config) {
  const subjects = table(config, 'CrossRankSubjectCfg');
  return militaryDays.map((day, i) => {
    const id = table(config, 'CrossRankWeekCfg').find((r) => r.weekDay === i + 1)?.subjectId;
    return { day: i + 1, name: subjects.find((r) => r.subjectId === id)?.name ?? '主题待同步' };
  });
}

export function militaryRoom(config, state, player) {
  const levels = table(config, 'CrossRankDailyRwdCfg').filter(
    (r) => r.subjectId === state.subjectId && r.level <= state.roomLevel
  );
  const level = Math.max(0, ...levels.map((r) => r.level));
  const tiers = levels.filter((r) => r.level === level).sort((a, b) => a.needScore - b.needScore);
  const rows = Array.isArray(state.rankList) ? state.rankList : [];
  const uid = exactAutomationId(player.playerId);
  const mine = uid && rows.find((r) => exactAutomationId(r.playerId) === uid);
  return { level, tiers, rows, mine };
}

export function militaryState(config, state, player, now, settings) {
  const day = ((dayOf(now) + 3) % 7) + 1;
  const policy = settings.military;
  const target =
    state.settleTime === policy.overrideSettle &&
    state.subjectId === policy.overrideSubject &&
    dayOf(now) === policy.overrideDay
      ? policy.overrideGoal
      : policy['day' + day];
  const subject = table(config, 'CrossRankSubjectCfg').find((r) => r.subjectId === state.subjectId);
  const { level, tiers, rows, mine } = militaryRoom(config, state, player);
  const ranked =
    rows.every((r) => positive(r.rank) && natural(r.score) && exactAutomationId(r.playerId)) &&
    new Set(rows.map((r) => r.rank)).size === rows.length &&
    new Set(rows.map((r) => exactAutomationId(r.playerId))).size === rows.length;
  const thresholds = [1, 2, 3].map((rank) => {
    if (!ranked || !positive(mine?.rank) || !natural(mine?.score)) return null;
    if (mine.rank <= rank) return mine.score;
    const competitor = rows.find((r) => r.rank === rank);
    return competitor && natural(competitor.score + 1) ? competitor.score + 1 : null;
  });
  const final = tiers.at(-1)?.needScore;
  const validTiers =
    tiers.length === 5 &&
    tiers.every((r, i) => positive(r.needScore) && (!i || r.needScore > tiers[i - 1].needScore));
  // 仅对实时种田计分主题生效，不沿用任何过期的当期资源授权。
  const farm = subject?.name === '种田发育' && subject.accessArr?.some(([id]) => id === '种田加速')
    && policy.farmAccelerators === 'reward';
  const progressive = target === 'reward' && (farm || policy.dailyAcceleratorLimit > 0 || policy.dailyDiamondLimit > 0);
  const open =
    !state.grouping &&
    positive(state.settleTime) &&
    now < state.settleTime &&
    !!subject &&
    positive(state.roomLevel);
  return {
    day,
    dayStamp: dayOf(now),
    target,
    subjectId: state.subjectId,
    theme: subject?.name,
    settleTime: state.settleTime,
    checkedAt: now,
    score: natural(mine?.score) ? mine.score : null,
    rank: positive(mine?.rank) ? mine.rank : null,
    farm, progressive,
    nextScore: validTiers && natural(state.gotDailyRewardIdx) ? tiers[state.gotDailyRewardIdx]?.needScore : null,
    first: validTiers ? tiers[0].needScore : null,
    final: validTiers ? final : null,
    claimed: validTiers && state.gotDailyRewardIdx === tiers.length,
    got: state.gotDailyRewardIdx,
    thresholds,
    open,
    ready:
      open &&
      validTiers &&
      natural(mine?.score) &&
      natural(state.gotDailyRewardIdx) &&
      state.gotDailyRewardIdx <= tiers.length,
    rules: (subject?.accessArr ?? []).flatMap(([id]) =>
      table(config, 'CrossRankAccessCfg').filter((r) => r.accessId === id)
    ),
    rewards: table(config, 'CrossRankRwdCfg').filter(
      (r) => r.subjectId === state.subjectId && r.level === level && r.rank <= 3
    )
  };
}

export { militaryPlan } from './military-estimate.mjs';
