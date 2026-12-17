// 独立轮转，避免高频大回包挤掉派遣与领奖记录。只写固定字段和计数。
import { createTraceLog } from './trace-log.mjs';

const outgoing = /^-> \[(TreasureLootSendFleetsRequest|ChipMineSendFleetRequest)\] seq=\d+ /;
const incoming = /^\[(DailyTaskInfoResponse|TreasureLootStatsResponse|ChipMineRewardResponse)\] seq=\d+ /;
const diagnostics = new Set(['contestHold', 'contestBlocked', 'contestRejected']);
const number = value => Number.isSafeInteger(value) ? value : null;

export function gameplayEvidence(line, detail) {
  const sent = outgoing.exec(line);
  if (sent) return { kind: 'send', name: sent[1] };
  if (line === 'diagnostic' || line.startsWith('diagnostic ') && /"event":"(?:contest|silicon)/.test(line)) {
    const data = line === 'diagnostic' ? detail : JSON.parse(line.slice(11));
    if (['siliconCheck', 'siliconOccupied'].includes(data?.event) && /^[123]$/.test(data.fleet)) {
      const base = { kind: data.event, fleet: Number(data.fleet) };
      if (data.event === 'siliconOccupied') return { ...base, contested: data.contested === true, sentAt: number(data.sentAt) };
      return { ...base, free: number(data.free), mining: data.mining === true, emptyOnly: data.emptyOnly === true,
        mode: data.mode === 'normal' ? 'normal' : 'special', plan: ['contest','vacant'].includes(data.plan) ? data.plan : 'wait',
        ownPower: number(data.ownPower), targetPower: number(data.targetPower), ratio: number(data.ratio),
        fights: number(data.fights), limit: number(data.limit) };
    }
    if (diagnostics.has(data?.event)) return { kind: data.event, code: number(data.code), proactive: data.proactive === true,
      feature: ['treasure', 'legacyTreasure', 'silicon'].includes(data.feature) ? data.feature
        : data.request === 'TreasureLootSendFleetsRequest' ? 'treasure' : data.request === 'ChipMineSendFleetRequest' ? 'silicon' : null };
  }
  const received = incoming.exec(line);
  if (!received) return null;
  const kind = received[1], data = JSON.parse(line.slice(received[0].length));
  if (kind === 'DailyTaskInfoResponse') {
    if (!Array.isArray(data.dailyTask)) return null;
    return { kind, data: { dailyResetTime: number(data.dailyResetTime),
      dailyTask: data.dailyTask.map(t => ({ id: number(t.id), progress: number(t.progress),
        targetProgress: number(t.targetProgress), rewardClaimed: t.rewardClaimed === true })) } };
  }
  if (kind === 'TreasureLootStatsResponse') return { kind, data: { todayRewardTimes: number(data.todayRewardTimes) } };
  return { kind, data: { rewardInfo: { myRewardTimes: number(data.rewardInfo?.myRewardTimes) } } };
}

export function createGameplayEvidence(file) {
  const log = createTraceLog(file);
  const last = new Map();
  return {
    close: log.close,
    record(time, account, line, detail) {
      const event = gameplayEvidence(line, detail);
      if (!event || !/^[a-z0-9_-]{8}$/i.test(account)) return;
      const text = JSON.stringify(event);
      const key = [account, event.kind, event.feature, event.fleet].join('/');
      const previous = last.get(key);
      const at = Date.parse(time);
      if ((event.data || event.kind === 'contestBlocked' || event.kind === 'siliconCheck') && previous?.text === text &&
        at >= previous.at && at - previous.at < 300_000) return;
      log.write(time + ' [' + account + '] evidence ' + text + '\n');
      last.set(key, { text, at });
    },
  };
}
