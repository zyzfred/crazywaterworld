import { guildChatChannel } from './guild-chat-channel.mjs';
import { automationWireId, exactAutomationId } from './automation-policy.mjs';
import { toNumber } from './client.mjs';
import { claimWorldOnlineReward, readWorldOnlineReward, reconcileWorldOnlineClaims, worldOnlineRewardKey } from './world-online-rewards.mjs';

const title = '城战奖励加倍';
const resendSeconds = 120;
const safetySeconds = 90;
// 各档冷却从上一次领取起算，给后续档位留出全部计时及串行队列缓冲。
export function ordinaryRewardAt(config, state) {
  const future = config.tables.WorldOnlineRwdCfg.data.filter(r => r.stage > state.stage);
  return state.endTime - safetySeconds - future.reduce((s, r) => s + r.seconds, 0);
}
const active = new WeakSet();
const timeOf = client => Math.floor((Date.now() + (client.serverClockOffsetMs ?? 0)) / 1000);
const dayOf = seconds => Math.floor((seconds + 28800) / 86400);
const wait = (reason, status = 'waiting') => ({ title, skipped: true, reason, status });
const requestRejected = (error, request) => error.request === request && (error.prompt || error.notSent);

function rewardMultiplier(config, stage, received) {
  const base = config.tables.WorldOnlineRwdCfg.data.find(row => row.stage === stage)?.reward;
  const totals = new Map();
  for (const item of received ?? []) {
    const num = toNumber(item.num);
    if (item.id && Number.isSafeInteger(num) && num > 0) totals.set(item.id, (totals.get(item.id) ?? 0) + num);
  }
  if (!base?.length || base.some(([id]) => !totals.has(id))) return '奖励倍率待回执确认';
  return base.every(([id, count]) => totals.get(id) === count * 2) ? '回执已核对双倍奖励' : '回执与双倍基础档有差异';
}

export async function runWorldOnlineDoubleReward(client, protocol, config, player, { ledger, enabled, code = '1', scheduler }) {
  const world = exactAutomationId(player?.worldId), owner = exactAutomationId(player?.playerId), guild = exactAutomationId(player?.guildId);
  const roles = protocol?.GuildMemberTitle;
  const channel = guildChatChannel(protocol), textType = protocol?.ChatContentType?.TEXT;
  if (!enabled() || active.has(client)) return wait('城战奖励加倍已暂停或正在检查');
  if (!world || !owner || !guild || BigInt(guild) % 1000n === 0n) return wait('当前联盟或角色未确认');
  if (!ledger || !roles || !protocol?.GotWorldOnlineRwdRequest) return wait('城战在线领奖协议或任务账本未确认');
  const stillEnabled = () => enabled() && client.connected && exactAutomationId(player.worldId) === world &&
    exactAutomationId(player.playerId) === owner && exactAutomationId(player.guildId) === guild;
  const key = `worldOnlineDouble:${world}:${owner}:${guild}`;
  const request = (name, body = {}) => client.request(name + 'Request', body, name + 'Response', 8000);
  const readRole = async () => {
    const result = await request('GuildInfo');
    return exactAutomationId(result?.guild?.guildId) === guild && Object.values(roles).includes(result.myTitle) ? result.myTitle : null;
  };
  const defer = at => { if (at > timeOf(client)) scheduler?.defer('cityWar.rewardDouble', at); };
  const save = details => {
    if (ledger.hasKey(key)) ledger.resolveKey(key, true, details);
    else ledger.confirm(ledger.reserve({}, {}, {}, { uniqueKey: key, details }));
  };
  const finish = () => ledger.releaseCompletedKey(key);

  async function demote(job, role, rewardNote) {
    if (role === roles.PRESIDENT || role === roles.ELITE || role === roles.MEMBER) {
      finish();
      return { title: `${rewardNote}，已确认本人处于 R${role}`, ok: true };
    }
    if (role !== roles.VICE_PRESIDENT) return wait('领取后等待本人职位确认，当前未确认是副盟主', 'pending');
    if (job.demotion) return wait(`已提交本人自降 R${job.demotion}，等待职位回读`, 'pending');
    const capacity = config.tables.GuildTitleCfg?.data?.find(row => row.title === roles.ELITE)?.maxNum;
    const members = await request('GuildMember');
    const titles = members?.titleList;
    if (!Array.isArray(titles) || !titles.some(group => group.guildTitle === roles.VICE_PRESIDENT &&
        group.members?.some(member => exactAutomationId(member.playerId) === owner))) return wait('成员名单尚未确认本人副盟主职位');
    const groups = titles.filter(group => group.guildTitle === roles.ELITE);
    if (!Number.isSafeInteger(capacity) || capacity < 1 || groups.length > 1 ||
        (groups.length && !Array.isArray(groups[0].members))) return wait('R3 名额未同步，等待重新核对');
    const target = (groups[0]?.members.length ?? 0) >= capacity ? roles.MEMBER : roles.ELITE;
    const before = await readRole();
    if (!stillEnabled() || before !== roles.VICE_PRESIDENT) return wait('降职前联盟或本人职位已变化');
    const operation = 'ChangeGuildMemberTitleRequest';
    save({ ...job, demotion: target });
    if (!stillEnabled()) { save(job); return wait('降职前城战奖励加倍已暂停'); }
    try {
      await client.sendWatch(operation, { memberId: automationWireId(owner), title: target }, { window: 600, beforeSend: stillEnabled });
      if (await readRole() === target) {
        finish();
        return { title: `${rewardNote}，已确认自降 R${target}`, ok: true };
      }
      return { title: `${rewardNote}，自降 R${target} 结果待确认`, ok: false, status: 'pending' };
    } catch (error) {
      const rejected = requestRejected(error, operation);
      if (rejected) save(job);
      return { title: `${rewardNote}，自降 R${target}`, ok: false, status: rejected ? 'rejected' : 'pending',
        error: rejected ? error.message : '自降已提交或结果未知，等待职位回读' };
    }
  }

  active.add(client);
  try {
    const state = await readWorldOnlineReward(client, config, player);
    const records = ledger.keyRecords();
    reconcileWorldOnlineClaims(ledger, player, state, records);
    const marker = records[key];
    let job = marker?.details;
    if (job && !marker.confirmed) ledger.resolveKey(key, true);
    if (job && dayOf(job.startTime) < dayOf(timeOf(client))) {
      finish();
      job = null;
    }
    if (!state.ready && !job) {
      const now = timeOf(client);
      defer(state.nextAt ?? (state.startTime > now ? state.startTime : now + 60));
      return wait(state.reason);
    }
    const role = await readRole();
    if (!stillEnabled() || role == null) return wait('本人联盟职级未确认');
    const isLeader = role === roles.PRESIDENT;
    if (isLeader && job) {
      // The deputy assignment belongs to the old role. The stage's claim ticket stays in the ledger.
      finish();
      job = null;
    }
    const canAsk = channel && textType && protocol.SendChatRequest && protocol.GuildMemberRequest &&
      protocol.ChangeGuildMemberTitleRequest;
    if (job) {
      const rewardKey = worldOnlineRewardKey(player, job);
      const claim = ledger.keyRecords()[rewardKey];
      if (claim?.details?.doubleReward && claim.confirmed) {
        if (job.chatMayHaveSent) return await demote(job, role, job.rewardNote ?? `第 ${job.stage} 档已确认领取，奖励倍率待回执确认`);
        finish();
        return { title: `第 ${job.stage} 档已确认领取`, ok: true };
      }
      if (claim?.details?.doubleReward) return wait('前档已提交领取，等待服务器计数确认', 'pending');
      if (Number.isSafeInteger(state.startTime) && state.startTime > 0 &&
          (state.startTime !== job.startTime || (state.claimedAt >= job.startTime && state.claimed >= job.stage))) {
        finish();
        job = null;
      }
    }
    if (!state.ready) { defer(state.nextAt); return wait(state.reason); }
    if (isLeader || role === roles.VICE_PRESIDENT) {
      const result = await claimWorldOnlineReward(client, config, player, { ledger, enabled: stillEnabled, scheduler,
        doubleReward: !isLeader, scheduleKey: isLeader ? 'cityWar.rewardDouble' : 'worldOnlineRewards',
        authorize: async fresh => fresh.startTime === state.startTime && fresh.stage === state.stage && await readRole() === role });
      if (!result.ok) return { ...result, status: result.pending ? 'pending' : result.status };
      if (isLeader) return { ...result, title: `${result.title}（盟主普通领取）` };
      const rewardNote = `第 ${state.stage} 档已确认领取，${rewardMultiplier(config, state.stage, result.receipt)}`;
      if (!job?.chatMayHaveSent) {
        if (job) finish();
        return { title: rewardNote, ok: true };
      }
      job = { ...job, rewardNote };
      save(job);
      return await demote(job, await readRole(), rewardNote);
    }
    const fallbackAt = ordinaryRewardAt(config, state);
    if (timeOf(client) >= fallbackAt && [roles.MEMBER, roles.ELITE].includes(role)) {
      const result = await claimWorldOnlineReward(client, config, player, {
        ledger, enabled: stillEnabled, scheduler, doubleReward: false, scheduleKey: 'cityWar.rewardDouble',
        authorize: async fresh => fresh.startTime === state.startTime && fresh.endTime === state.endTime &&
          fresh.stage === state.stage && timeOf(client) >= ordinaryRewardAt(config, fresh) &&
          await readRole() === role,
      });
      if (!result.ok) return { ...result, status: result.pending ? 'pending' : result.status };
      if (job) finish();
      return { ...result, title: result.title + '（剩余时间不足，普通领取）' };
    }
    if (!canAsk) return wait('奖励加倍所需协议未确认');
    if (job && timeOf(client) < job.lastChatAt + resendSeconds) {
      defer(Math.min(fallbackAt, job.lastChatAt + resendSeconds));
      return wait('等待盟主任命副盟主，暗号重发间隔两分钟');
    }
    const fresh = await readWorldOnlineReward(client, config, player);
    const before = await readRole();
    if (!stillEnabled() || !fresh.ready || fresh.startTime !== state.startTime || fresh.stage !== state.stage ||
        before == null || before >= roles.VICE_PRESIDENT || timeOf(client) >= fresh.endTime) return wait('发暗号前奖励资格或职位已变化');
    const previous = job;
    job = { startTime: fresh.startTime, stage: fresh.stage, lastChatAt: timeOf(client), chatMayHaveSent: true };
    save(job);
    if (!stillEnabled() || timeOf(client) >= fresh.endTime) {
      if (previous) save(previous); else finish();
      return wait('发暗号前城战奖励加倍已暂停或城战已结束');
    }
    defer(Math.min(fallbackAt, job.lastChatAt + resendSeconds));
    try {
      await client.sendWatch('SendChatRequest', { channel, content: { type: textType, text: code, attachment: {} } },
        { window: 600, beforeSend: () => stillEnabled() && timeOf(client) < fresh.endTime });
      return { title: `第 ${job.stage} 档可领，已提交联盟暗号并等待副盟主`, ok: true };
    } catch (error) {
      const rejected = requestRejected(error, 'SendChatRequest');
      if (rejected && !previous?.chatMayHaveSent) save({ ...job, chatMayHaveSent: false });
      return { title: rejected ? '联盟暗号被拒绝' : '联盟暗号发送未确认', ok: false, status: rejected ? 'rejected' : 'pending', error: error.message };
    }
  } finally {
    active.delete(client);
  }
}
