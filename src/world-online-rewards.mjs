// 城战在线奖励：只读取实际档位与服务器时段，领取结果以计数变化确认。
import { exactAutomationId } from './automation-policy.mjs';
const active = new WeakSet();
const nowOf = client => Math.floor((Date.now() + (client.serverClockOffsetMs || 0)) / 1000);
const valid = n => Number.isSafeInteger(n) && n >= 0;
export function worldOnlineRewardKey(player, state) {
  const world = exactAutomationId(player?.worldId), owner = exactAutomationId(player?.playerId);
  return world && owner && valid(state.startTime) && valid(state.stage) ? `worldOnline:${world}:${owner}:${state.startTime}:${state.stage}` : null;
}
function count(value) {
  if (valid(value)) return value;
  const text = typeof value === 'object' && value ? value.toString() : String(value);
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text); return valid(n) ? n : null;
}

export async function readWorldOnlineReward(client, config, player) {
  const state = { ready: false, claimed: null, claimedAt: null, stage: null, nextAt: null, startTime: null, endTime: null, reason: '' };
  const rows = config?.tables?.WorldOnlineRwdCfg?.data;
  const level = config?.tables?.ModuleOpenCfg?.data?.find(r => r.moduleId === '世界')?.playerLevel;
  if (!Number.isInteger(level) || !(player?.level >= level)) return { ...state, reason: '尚未满足世界玩法开放等级' };
  if (!Array.isArray(rows) || !rows.length || rows.some(r => !valid(r.stage) || r.stage < 1 || !valid(r.seconds))) return { ...state, reason: '在线奖励档位配置未确认' };
  try {
    const [war, counters] = await Promise.all([
      client.request('WarDeclarationRequest', {}, 'WarDeclarationResponse'), client.request('CounterInfoRequest', {}, 'CounterInfoResponse'),
    ]);
    state.startTime = war.startTime; state.endTime = war.endTime;
    if (!valid(war.startTime) || !valid(war.endTime) || !(war.endTime > war.startTime) || !Array.isArray(counters.counters)) throw new Error('服务器时段或在线计数不完整');
    const matches = counters.counters.filter(r => r.type === 'DAILY_WORLD_ONLINE_RWD');
    if (matches.length > 1) throw new Error('在线奖励计数重复');
    const item = matches[0], claimed = item ? count(item.num) : 0, updated = item?.updateTime ?? 0;
    if (claimed == null || !valid(updated)) throw new Error('在线奖励计数无效');
    state.claimed = claimed;
    state.claimedAt = updated;
    const now = nowOf(client);
    if (now < war.startTime || now >= war.endTime) return { ...state, reason: '当前不在服务器城战在线奖励时段' };
    if (updated > now || (claimed > 0 && updated < war.startTime)) return { ...state, reason: '在线奖励计时状态尚未刷新，等待下次核对' };
    const max = Math.max(...rows.map(r => r.stage));
    if (claimed === max) return { ...state, reason: '本次城战在线奖励已全部领取' };
    const next = rows.filter(r => r.stage === claimed + 1);
    if (next.length !== 1) throw new Error('下一档在线奖励未确认');
    state.stage = next[0].stage; state.nextAt = Math.max(war.startTime, updated) + next[0].seconds;
    state.ready = now >= state.nextAt;
    state.reason = state.ready ? '' : `第 ${state.stage} 档在线奖励还需等待 ${state.nextAt - now} 秒`;
    return state;
  } catch (error) { return { ...state, ready: false, reason: '在线奖励状态未确认：' + error.message }; }
}

export function reconcileWorldOnlineClaims(ledger, player, state, records = ledger.keyRecords()) {
  if (!valid(state.startTime) || !valid(state.claimed) || !valid(state.claimedAt) || state.claimedAt < state.startTime) return;
  const prefix = `worldOnline:${exactAutomationId(player.worldId)}:${exactAutomationId(player.playerId)}:${state.startTime}:`;
  for (const [key, record] of Object.entries(records)) {
    const details = record.details;
    if (!key.startsWith(prefix) || record.confirmed || !valid(details?.stage) || details.stage > state.claimed) continue;
    if (details.doubleReward && (!valid(details.sentAt) || state.claimedAt < details.sentAt)) continue;
    ledger.resolveKey(key, true);
  }
}

export async function claimWorldOnlineReward(client, config, player, {
  ledger, enabled = () => true, scheduler, scheduleKey = 'worldOnlineRewards', authorize, doubleReward = Boolean(authorize),
} = {}) {
  const title = '城战在线奖励';
  if (!enabled() || active.has(client)) return { title, skipped: true, reason: '领取已暂停或正在检查' };
  if (!ledger?.reserve || !ledger?.keyRecords) throw new Error('缺少在线奖励确认记录，未发送领取');
  active.add(client);
  try {
    const state = await readWorldOnlineReward(client, config, player);
    reconcileWorldOnlineClaims(ledger, player, state);
    if (!state.ready) {
      if (state.nextAt > nowOf(client)) scheduler?.defer(scheduleKey, state.nextAt);
      return { title, skipped: true, reason: state.reason };
    }
    const world = exactAutomationId(player.worldId), owner = exactAutomationId(player.playerId);
    if (!world || !owner) return { title, skipped: true, reason: '角色或区服身份未确认' };
    const key = worldOnlineRewardKey(player, state);
    if (ledger.keyRecords()[key]) return { title, skipped: true, reason: '本档已发送领取，等待服务器计数更新，不重复提交' };
    const fresh = await readWorldOnlineReward(client, config, player);
    const canSend = () => enabled() && client.connected && nowOf(client) < fresh.endTime &&
      exactAutomationId(player.worldId) === world && exactAutomationId(player.playerId) === owner;
    if (!fresh.ready || fresh.stage !== state.stage || fresh.startTime !== state.startTime || !canSend()) return { title, skipped: true, reason: '领取前状态已变化，下次重新核对' };
    if (authorize && !await authorize(fresh)) return { title, skipped: true, reason: '领取前本人职位或奖励档位已变化' };
    const ticket = ledger.reserve({}, {}, {}, { uniqueKey: key, details: { kind: 'worldOnlineReward', stage: fresh.stage, startTime: fresh.startTime,
      ...(doubleReward ? { doubleReward: true, sentAt: nowOf(client) } : {}) } });
    if (!canSend()) { ledger.cancel(ticket); return { title, skipped: true, reason: '领取已暂停或本次城战已结束' }; }
    try {
      let receipt;
      if (doubleReward) receipt = await client.request('GotWorldOnlineRwdRequest', {}, ['GotRewardResponse', 'OkResponse'], 8000, { beforeSend: canSend });
      else await client.sendWatch('GotWorldOnlineRwdRequest', {}, { window: 600, beforeSend: canSend });
      const after = await readWorldOnlineReward(client, config, player);
      if (after.startTime === fresh.startTime && after.claimed >= fresh.stage) {
        ledger.confirm(ticket);
        if (after.nextAt > nowOf(client)) scheduler?.defer(scheduleKey, after.nextAt);
        return { title: `城战在线奖励第 ${fresh.stage} 档已领取`, ok: true, ...(doubleReward ? { receipt: receipt?.reward?.asset } : {}) };
      }
      return { title, ok: false, pending: true, error: '请求已发送，档位变化尚未确认；保留记录，不重复领取' };
    } catch (error) {
      const rejected = error.request === 'GotWorldOnlineRwdRequest' && (error.prompt || error.notSent);
      if (rejected) ledger.cancel(ticket);
      return { title, ok: false, pending: !rejected, error: error.message };
    }
  } finally { active.delete(client); }
}
