import { emitDiagnostic } from './trace-log.mjs';

// 本地保护按账号保留。它不代表官方处罚范围，也不推算解禁时间。
export const contestHoldKey = 'safety:contest';
const requests = new Set(['TreasureLootSendFleetsRequest', 'ChipMineSendFleetRequest']);
const stopped = new WeakSet();
export const contestHoldReason = '抢占保护已暂停本账号货轮和硅矿新派遣，请核实游戏内通知';
// 运维可在启动前主动停派，不需要修改各账号的原始配置。
export const contestPaused = () => process.env.CW_PAUSE_CONTEST_DISPATCH === '1';

export function contestHeld(client, ledger) {
  return contestPaused() || stopped.has(client) || !!ledger?.hasKey?.(contestHoldKey);
}

export function reportContestBlock(client, feature) {
  emitDiagnostic(client, 'contestBlocked', { feature, proactive: contestPaused() });
}

// Prompt 没有请求 ID。仅处理归属于原派遣的明确限制提示，普通次数上限、
// 空位变化、网络异常和含义未核验的数字码都不能据此判断为处罚。
export function holdOnContestRestriction(client, ledger, request, error) {
  if (!requests.has(request) || error?.request !== request || !error.prompt) return false;
  emitDiagnostic(client, 'contestRejected', { request, code: Number.isSafeInteger(error.prompt.prompt) ? error.prompt.prompt : null });
  if (!Array.isArray(error.prompt.args)) return false;
  const text = error.prompt.args.filter(arg => typeof arg === 'string').join(' ');
  if (/解封|解除|未被封禁|未封禁|封禁已结束|封禁已到期|可能|将被|对方/.test(text)) return false;
  const ban = /(?:已被|被|已|处于)封禁|封禁中|封禁至/.test(text);
  const restriction = /禁止(?:您|你)?参与(?:搁浅的货轮|货轮|硅矿|抢占)|禁止(?:您|你)?抢占(?:货轮|硅矿)/.test(text);
  if (!ban && (!restriction || /次数|上限|已满|不足|未开放/.test(text))) return false;
  stopped.add(client);
  const details = { kind: 'contestHold', request, recordedAt: Date.now() };
  emitDiagnostic(client, details.kind, details);
  if (ledger && !ledger.hasKey(contestHoldKey)) {
    const ticket = ledger.reserve({}, {}, {}, { uniqueKey: contestHoldKey, details });
    ledger.confirm(ticket);
  }
  return true;
}
