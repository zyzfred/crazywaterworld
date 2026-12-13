// 只描述本轮的所有权，不改动账号的原生开关。预览和实际执行共用。
export const dailyGoals = [
  [1003, 'battle', '探险战斗'],
  [1007, 'shop', '折扣购买'],
  [1010, 'pirate', '海盗扫荡'],
  [1011, 'radar', '联盟情报'],
  [1013, 'mutual', '帮助盟友'],
  [1014, 'mutual', '请求帮助'],
];
export const dailyEnabled = (s) => !!(s?.loop?.dailies && s.dailies?.enabled && s.dailyMode?.enabled);
export function goalRemaining(daily, id) {
  const matches = daily?.dailyTask?.filter((t) => t.id === id);
  if (matches?.length !== 1) return null;
  const t = matches[0];
  if (
    !Number.isSafeInteger(t.targetProgress) ||
    t.targetProgress <= 0 ||
    !Number.isSafeInteger(t.progress) ||
    t.progress < 0
  )
    return null;
  return t.rewardClaimed ? 0 : Math.max(0, t.targetProgress - t.progress);
}
export function goalView(s, daily) {
  const p = s.alliance;
  const continuous = {
    1003: s.progression.mainline,
    1010: s.schedule.pirate,
    1011: s.radar.enabled || s.schedule.radarAuto,
    1013: p.enabled ? p.mutual && p.autoHelp : s.schedule.guildAidHelp,
    1014: p.enabled && p.mutual && p.autoAsk,
  };
  return dailyGoals.map(([id, key, title]) => {
    const row = daily?.dailyTask?.find((t) => t.id === id);
    const remaining = goalRemaining(daily, id);
    const blocked = (id === 1003 && !s.progression.enabled) || (id === 1011 && !s.radar.runEnabled);
    const mode = blocked
      ? '总开关关闭'
      : continuous[id]
        ? '持续运行'
        : dailyEnabled(s) && s.dailyMode[key]
          ? '仅做日常'
          : '未开启';
    const progress = remaining == null ? '进度待确认' : row.progress + '/' + row.targetProgress;
    return {
      id,
      key,
      title,
      mode,
      remaining,
      progress,
      run: mode === '仅做日常' && remaining > 0,
      text:
        title +
        ' ' +
        progress +
        ' · ' +
        mode +
        (remaining === 0 ? (row.rewardClaimed ? ' · 已领奖' : ' · 已达标') : ''),
    };
  });
}

export function smartMuseum(s) {
  return !!(dailyEnabled(s) && s.dailyMode.museum && s.loop.world && s.museum.runEnabled);
}
const projected = new WeakMap();
export function withSmartMuseum(s) {
  if (!smartMuseum(s) || s.museum.smart) return s;
  if (!projected.has(s)) projected.set(s, { ...s, museum: { ...s.museum, enabled: true, smart: true } });
  return projected.get(s);
}
