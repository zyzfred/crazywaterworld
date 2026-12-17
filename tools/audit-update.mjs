// 本地只读。业务控制台没有日期，时间筛选仅使用带绝对时间的协议日志。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { loadConfig } from '../src/config.mjs';
import { dataDirectory, beijingDay } from '../src/usage-ledger.mjs';
import { contestHoldKey } from '../src/contest-safety.mjs';
import { gameplayEvidence } from '../src/gameplay-evidence.mjs';
import { workshopDaily } from '../src/workshop-daily.mjs';

const stamp = ms => new Date(ms + 28800_000).toISOString().slice(0, 19).replace('T', ' ');
const count = n => Number.isSafeInteger(n) && n >= 0;
function scan(files, since) {
  const accounts = new Map();
  for (const { file, text } of files) {
    let line = 0;
    for (const record of text.split('\n')) {
      line++;
      const match = /^(\S+Z) \[([a-z0-9_-]{8})\] (.*)$/i.exec(record);
      if (!match) continue;
      const [, time, account, body] = match, at = Date.parse(time);
      if (!Number.isFinite(at) || at < since) continue;
      if (!accounts.has(account)) accounts.set(account, { first: at, last: at, events: [], partial: 0 });
      const group = accounts.get(account);
      group.first = Math.min(at, group.first);
      group.last = Math.max(at, group.last);
      const location = file + '#L' + line;
      try {
        const event = body.startsWith('evidence ') ? JSON.parse(body.slice(9)) : gameplayEvidence(body);
        if (event) group.events.push({ ...event, at, location });
      } catch { group.partial++; }
    }
  }
  return accounts;
}

export function auditUpdate(files, usage, config, since = 0) {
  const groups = scan(files, since);
  const rows = [];
  for (const [account, group] of groups) {
    const entries = Object.entries(usage?.accounts ?? {}).filter(([id]) => id.slice(0, 8) === account);
    if (entries.length > 1) throw Error('账号日志前缀重复，不能可靠归属记录');
    const ledger = entries[0]?.[1];
    const events = group.events.sort((a,b) => a.at - b.at);
    const hold = ledger?.keys?.[contestHoldKey]?.details?.recordedAt;
    const observed = events.find(event => event.kind === 'contestHold');
    const blocked = events.filter(event => event.kind === 'contestBlocked');
    const cargoBlocks = blocked.filter(e => ['treasure', 'legacyTreasure'].includes(e.feature)).length;
    const mineBlocks = blocked.filter(e => e.feature === 'silicon').length;
    const stopAt = Math.min(...[hold, observed?.at, blocked[0]?.at].filter(at => count(at) && at > 0));
    const sends = events.filter(event => event.kind === 'send');
    const after = sends.filter(event => event.at >= stopAt);
    const records = Object.values(ledger?.keys ?? {});
    const gifts = records.filter(row => row.confirmed && row.details?.kind === 'guildAidGift' && row.details.day === ledger.day);
    const merits = gifts.map(row => row.details.merit).filter(count);
    const row = {
      account, first: group.first, last: group.last, partial: group.partial,
      dispatches: { treasure: sends.filter(event => event.name === 'TreasureLootSendFleetsRequest').length,
        silicon: sends.filter(event => event.name === 'ChipMineSendFleetRequest').length },
      rejected: events.filter(e => e.kind === 'contestRejected').length,
      hold: Number.isFinite(stopAt) ? stopAt : null, blocked: blocked.length, cargoBlocks, mineBlocks, after: after.length,
      proactive: blocked.filter(e => e.proactive).length, restriction: !!observed || count(hold),
      conflict: after[0]?.location, lastBlock: blocked.at(-1)?.location,
      ledgerDay: ledger?.day, confirmed: ledger?.confirmed,
      pending: records.filter(r => !r.confirmed && r.details?.kind === 'homelandAction' && r.details.proof?.kind === 'merge').length,
      merits, gifts: gifts.length, afterFull: 0, fleetOne: null, fullDay: null,
      occupiedVacant: 0, occupiedContest: 0, invalidContest: 0,
    };
    const rewardLimit = config?.tables?.TreasureLootParamCfg?.data?.find(r => r.paramName === '每日宝藏奖励次数')?.paramValue;
    for (const event of events) {
      const { kind, data, at, location } = event;
      const ref = { at, location };
      if (kind === 'TreasureLootStatsResponse' && count(data?.todayRewardTimes)) {
        row.treasure = { ...ref, value: data.todayRewardTimes };
        if (count(rewardLimit) && rewardLimit > 0 && data.todayRewardTimes >= rewardLimit) row.fullDay = beijingDay(at);
      }
      if (kind === 'send' && event.name === 'TreasureLootSendFleetsRequest' && row.fullDay === beijingDay(at)) row.afterFull++;
      if (kind === 'siliconCheck' && event.fleet === 1) {
        row.fleetOne = event;
        if (event.mode === 'normal' && event.plan === 'contest' &&
          (event.mining || event.emptyOnly || event.free !== 0 || ![event.ownPower,event.targetPower,event.ratio].every(n=>count(n) && n>0)
            || BigInt(event.targetPower) * 100n > BigInt(event.ownPower) * BigInt(event.ratio))) row.invalidContest++;
      }
      if (kind === 'siliconOccupied' && event.fleet === 1) {
        if (event.contested) row.occupiedContest++;
        else row.occupiedVacant++;
      }
      if (kind === 'ChipMineRewardResponse' && count(data?.rewardInfo?.myRewardTimes)) row.silicon = { ...ref, value: data.rewardInfo.myRewardTimes };
      if (kind === 'DailyTaskInfoResponse') {
        const task = workshopDaily(data, config);
        // 不跨换日沿用前一次的已领状态，缺失或截断不能补成成功。
        row.workshop = task && Number.isSafeInteger(data.dailyResetTime) &&
          data.dailyResetTime * 1000 > at && data.dailyResetTime * 1000 <= at + 86400_000
          ? { ...ref, ...task } : null;
      }
    }
    if (row.workshop && (row.partial || beijingDay(row.workshop.at) !== beijingDay(row.last))) row.workshop = null;
    rows.push(row);
  }
  return rows;
}

export function auditStatus(rows, since) {
  if (rows.some(r => r.after || r.afterFull || r.invalidContest)) return 1;
  if (!Number.isFinite(since) || since < Date.parse('2026-12-17T00:00:00+08:00') || !rows.length) return 2;
  return rows.some(r => r.partial || !r.cargoBlocks || !r.mineBlocks || !r.workshop?.claimed || r.workshop.progress < 20) ? 2 : 0;
}

export function formatAudit(rows, since = 0) {
  const lines = ['## 1. [直接执行]', '', since ? '北京时间自 ' + stamp(since) + ' 起的留存日志。' : '以下为当前留存的协议日志，时间为北京时间。'];
  if (!rows.length) lines.push('', '待验。选定时段没有可归属的协议日志。');
  const ref = e => e ? stamp(e.at) + '，' + e.location : '无回读';
  for (const r of rows) {
    const state = r.after ? '异常，保护后有派遣帧，首条见 ' + r.conflict
      : r.partial ? '存在不完整记录，待验' : !r.hold ? '待验，未见保护触发证据'
        : !r.cargoBlocks || !r.mineBlocks ? '待验，未同时观察到两项拦截' : '两项均已观察到拦截，窗口内未见保护后新派遣';
    const w = r.workshop;
    const one = r.fleetOne;
    lines.push('', '### 账号日志前缀 ' + r.account, '', stamp(r.first) + ' 至 ' + stamp(r.last),
      '', '- 货轮新派遣帧 ' + r.dispatches.treasure + '，硅矿新派遣帧 ' + r.dispatches.silicon + '，明确派遣拒绝记录 ' + r.rejected + '。',
      '- 保护判定为「' + state + '」。' + (r.hold ? '触发或最早可见拦截时间 ' + stamp(r.hold) + '。拦截检查 ' + r.blocked + ' 次，之后派遣帧 ' + r.after + '。' : '') + (r.lastBlock ? '见 ' + r.lastBlock : ''),
      '- 留存拦截记录中货轮 ' + r.cargoBlocks + ' 条、硅矿 ' + r.mineBlocks + ' 条，其中主动停派 ' + r.proactive + ' 条。' + (r.restriction ? '检测到限制提示触发的本地保护记录。' : '未见限制提示触发的保护记录。'),
      '- 货轮当日领奖 ' + (r.treasure?.value ?? '未知') + '（' + ref(r.treasure) + '），硅矿周期领奖 ' + (r.silicon?.value ?? '未知') + '（' + ref(r.silicon) + '）。',
      '- 货轮领满后同日新派遣帧 ' + (r.fullDay ? r.afterFull : '待验，未观察到领满') + '。',
      '- 硅矿一队' + (one ? '最近核对见 ' + ref(one) + '，' + (one.mode === 'special' ? '特殊策略' : one.emptyOnly ? '只占空位' : '空位优先，满矿按战力抢占')
        + '，战力上限 ' + one.ratio + '%，剩余空位 ' + (one.free ?? '未知') + '，' + (one.mining ? '已在采集' : ({contest:'计划抢占',vacant:'计划采空位',wait:'等待'})[one.plan]) : '暂无策略回读') + '。',
      '- 一队占位回读中，空位采集 ' + r.occupiedVacant + ' 次，抢占后占位 ' + r.occupiedContest + ' 次，普通模式计划冲突 ' + r.invalidContest + ' 次。未出现对应回读时仍待验。',
      '- 庇护所工坊日常' + (w ? ' ' + w.progress + '/20，' + (w.progress >= w.target && w.claimed ? '已回读达标并领奖' : '未证实达标并领奖') + '（' + ref(w) + '）。' : '待验，未取得唯一匹配的当期任务。'));
    if (r.ledgerDay) {
      const c = r.confirmed ?? {};
      lines.push('- ' + r.ledgerDay + ' 整日账本截至读取时已确认货轮派遣 ' + (c.treasureDispatches ?? 0)
        + ' 次、硅矿派遣 ' + (c.siliconDispatches ?? 0) + ' 次、工坊生产消耗 ' + (c.homelandStamina ?? 0)
        + ' 体力。含往日未决合成共 ' + r.pending + ' 笔。',
        '- 账本已确认赠送 ' + (c.guildAidGifts ?? 0) + ' 次。留存的 ' + r.gifts + ' 笔当日赠送中，'
        + r.merits.length + ' 笔有功勋明细' + (r.merits.length ? '，合计 ' + r.merits.reduce((a,b) => a+b,0) : '，实际功勋未知') + '。');
    }
    if (r.partial) lines.push('- 忽略 ' + r.partial + ' 条截断或损坏的相关记录。');
  }
  lines.push('', '## 2. [深度交互]', '',
    '优先核对专用留存日志，未启用时核对协议轮转文件。账本按整日另列。派遣不能证明占领或领奖。服务器状态可能包含手动操作，不能单凭回读归因。未见限制提示无法证明账号安全。维护完成时间以游戏内通知为准。');
  return lines.join('\n');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { values } = parseArgs({ options: { since: { type: 'string' } } });
  const since = values.since === undefined ? 0 : Date.parse(values.since);
  if (!Number.isFinite(since) || (values.since !== undefined && !/(Z|[+-]\d{2}:\d{2})$/.test(values.since))) throw Error('请指定带时区的 ISO 时间');
  const read = file => {
    const name = path.join(dataDirectory(), file);
    return fs.existsSync(name) ? fs.readFileSync(name, 'utf8') : '';
  };
  const pair = base => [base, base + '.1'].map(file => ({ file, text: read(file) }));
  const evidence = pair('gameplay-evidence.log');
  const files = evidence.some(file => file.text) ? evidence : pair('protocol.log');
  const usage = JSON.parse(read('automation-usage.json') || '{}');
  let config;
  try { config = loadConfig(); } catch { console.error('配置暂不可读，工坊任务将保留待验。'); }
  const rows = auditUpdate(files, usage, config, since);
  console.log(formatAudit(rows, since));
  process.exitCode = auditStatus(rows, since);
}
