export const TREASURE_REFRESH_TIMES = Object.freeze(['08:00', '09:00', '10:00']);

const daySeconds = 86400;
const beijingOffset = 8 * 3600;
const slots = TREASURE_REFRESH_TIMES.map(time => Number(time.slice(0, 2)) * 3600);
const observations = new WeakMap();
const beijingMidnight = seconds => Math.floor((seconds + beijingOffset) / daySeconds) * daySeconds - beijingOffset;

export function nextTreasureRefreshAt(seconds) {
  const midnight = beijingMidnight(seconds);
  return midnight + (slots.find(slot => midnight + slot > seconds) ?? daySeconds + slots[0]);
}

function latestTreasureRefreshAt(seconds) {
  const midnight = beijingMidnight(seconds);
  return midnight + (slots.findLast(slot => midnight + slot <= seconds) ?? slots.at(-1) - daySeconds);
}

export function treasureRefreshLabel(seconds) {
  return new Date((seconds + beijingOffset) * 1000).toISOString().slice(11, 16);
}

export function treasureRefreshReason(quality, refreshedAt, preferences) {
  if (quality !== 'ORANGE' || !preferences?.refreshWindowEnabled) return '';
  const { refreshWindowStart: start, refreshWindowEnd: end } = preferences;
  const inWindow = time => start <= time && time <= end;
  if (refreshedAt == null) {
    const count = TREASURE_REFRESH_TIMES.filter(inWindow).length;
    if (count === TREASURE_REFRESH_TIMES.length) return '';
    return count ? '万吨刷新批次尚未确认，等待整点核对' : '所选时段没有万吨刷新';
  }
  const time = treasureRefreshLabel(refreshedAt);
  return inWindow(time) ? '' : `${time} 刷新的万吨不在所选时段`;
}

// 列表未提供单船的刷新时间。只有前后两次完整读取之间恰好经过一个刷新点，
// 才将首次出现的 UID 归入该批次。保留刷新前的基线，允许整点后的列表延迟更新。
export function observeTreasureBatches(client, worldId, uids, requestedAt, receivedAt) {
  const last = observations.get(client);
  const previous = last?.worldId === worldId ? last : null;
  const batches = new Map();
  for (const uid of uids) if (previous?.batches.has(uid)) batches.set(uid, previous.batches.get(uid));

  const slot = latestTreasureRefreshAt(receivedAt);
  if (receivedAt < requestedAt || previous?.receivedAt > requestedAt || latestTreasureRefreshAt(requestedAt) !== slot) return batches;

  let beforeRefresh = null;
  if (previous?.slot === slot) beforeRefresh = previous.beforeRefresh;
  else if (previous && nextTreasureRefreshAt(previous.receivedAt) === slot) beforeRefresh = previous.uids;
  if (beforeRefresh) {
    for (const uid of uids) if (!batches.has(uid) && !beforeRefresh.has(uid)) batches.set(uid, slot);
  }
  observations.set(client, { worldId, slot, receivedAt, uids: new Set(uids), batches, beforeRefresh });
  return batches;
}
