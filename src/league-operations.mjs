import { toNumber } from './client.mjs';
import { automationWireId } from './automation-policy.mjs';
import { beijingDay } from './usage-ledger.mjs';
import { formationBody, formationRecord, leagueBalances, leagueBattleReason, leagueId, leagueNow, leagueOrder,
  leagueRequest, leagueTicketPrice, leagueVersion, previewLeagueFight, readLeagueEditor, readLeagueInfo,
  readLeagueLast, readLeagueReports, readLeagueRivals, rosterSignature, sameLeagueValue, validInt } from './league-state.mjs';

const BUY = 'LeagueBuyPoint';
const FIGHT = 'LeagueFight';
const BUY_KEY = 'leagueTicket:';
const FIGHT_KEY = 'leagueFight:';
export const LEAGUE_RESTORE_KEY = 'leagueSunday:formation';
const wait = message => ({ ok: false, skipped: true, message });
const pending = message => ({ ok: false, pending: true, status: 'pending', message });
const rejected = (error, name) => error.notSent || error.prompt && error.request === name + 'Request';

async function ready(client, enabled) {
  while (client.heldByRead?.()) await client.readGate;
  if (!enabled()) throw Object.assign(Error('账号连接或积分赛授权已变化'), { notSent: true });
}

const pendingOperation = (ledger, prefix) => Object.entries(ledger.keyRecords()).find(([key, r]) => key.startsWith(prefix) && !r.confirmed);
export const pendingLeagueTicket = ledger => pendingOperation(ledger, BUY_KEY);
export const pendingLeagueFight = ledger => pendingOperation(ledger, FIGHT_KEY);

async function settleTicket(client, config, ledger, key, details) {
  const after = await readLeagueInfo(client, config);
  if (after.mine?.id !== details.self) return pending('角色或分组已变化，等待核对原角色的购券记录');
  const balance = await leagueBalances(client, { requireDiamonds: true });
  const sameDay = beijingDay(leagueNow(client)) === details.day;
  if ((sameDay && after.buys === details.buys + 1 || details.acknowledged) && balance.tickets >= details.tickets + 1
    && balance.diamonds === details.diamonds - details.price) {
    const result = { ok: true, ...balance, message: '已购买 1 张积分赛挑战券（' + details.price + ' 钻石）' };
    ledger.resolveKey(key, true, { ...details, result });
    return result;
  }
  return { ...pending('上次购买结果待确认'), ...balance };
}

export async function buyLeagueTicket(client, config, { ledger, token, price, enabled, getSettings, getConfig = () => config }) {
  await ready(client, enabled);
  const key = BUY_KEY + token;
  const saved = ledger.keyRecords()[key];
  if (saved?.confirmed) return saved.details.result;
  const unresolved = pendingLeagueTicket(ledger);
  if (unresolved) return settleTicket(client, config, ledger, unresolved[0], unresolved[1].details);
  const before = await leagueBalances(client, { requireDiamonds: true });
  const info = await readLeagueInfo(client, config);
  const day = beijingDay(leagueNow(client));
  await ready(client, enabled);
  if (!validInt(price, 1) || leagueTicketPrice(getConfig(), info.buys) !== price || info.period <= 0 || !info.mine?.id) throw Error('当前购券价格已变化或无法报价，请刷新积分赛');
  const budget = getSettings().resources;
  if (before.diamonds - price < budget.diamondThreshold) throw Error('钻石不足或会低于保留数量');
  let details = { ...before, day, self: info.mine.id, buys: info.buys, price };
  const ticket = ledger.reserve({ diamonds: price }, { diamonds: budget.diamondDailyLimit }, {}, { uniqueKey: key, details });
  try {
    await ready(client, enabled);
    if (beijingDay(leagueNow(client)) !== day) throw Object.assign(Error('购券已跨日，请刷新价格'), { notSent: true });
    const reply = await leagueRequest(client, BUY, { count: 1 });
    if (reply?.dailyPointTimes === info.buys + 1) {
      details = { ...details, acknowledged: true };
      ledger.updateKeyDetails(key, details);
    }
    return await settleTicket(client, config, ledger, key, details);
  } catch (error) {
    if (!details.acknowledged && rejected(error, BUY)) {
      ledger.cancel(ticket);
      throw error;
    }
    return pending('上次购券结果待确认，未发送第二笔购买');
  }
}

export async function writeLeagueFormation(client, config, formation, enabled) {
  await ready(client, enabled);
  let error;
  try { await leagueRequest(client, 'LeagueSaveFormation', { formation: formationBody(formation) }, 'LeagueFormationResponse'); }
  catch (cause) { if (rejected(cause, 'LeagueSaveFormation')) throw cause; error = cause; }
  const state = await readLeagueInfo(client, config);
  if (!sameLeagueValue(state.teams.find(t => t.index === formation.index), formation)) throw error ?? Error('服务端尚未确认本次阵容修改');
  return state;
}

// 有些回读保留队号，有些把换位后的队伍按位置重新编号。只接受这两种精确排列。
function orderProof(state, order) {
  const moved = order.map(index => state.teams.find(team => team.index === index));
  const positions = moved.map((team, i) => ({ ...team, index: i + 1 }));
  return { roster: rosterSignature(state.teams), originalOrder: leagueOrder(state), temporaryOrder: order,
    positionalRoster: rosterSignature(positions), roomDan: state.roomDan };
}

function matchesOrder(state, proof) {
  const roster = rosterSignature(state.teams), order = leagueOrder(state);
  return (roster === proof.roster && sameLeagueValue(order, proof.temporaryOrder))
    || (roster === proof.positionalRoster && order.every((id, i) => id === i + 1));
}

export async function writeLeagueOrder(client, config, order, expected, enabled) {
  if (sameLeagueValue(leagueOrder(expected), order)) return expected;
  const proof = orderProof(expected, order);
  await ready(client, enabled);
  let error;
  try { await leagueRequest(client, 'LeagueFormationSequence', { index: order }, 'LeagueFormationResponse'); }
  catch (cause) { if (rejected(cause, 'LeagueFormationSequence')) throw cause; error = cause; }
  const state = await readLeagueInfo(client, config);
  if (state.period !== expected.period || state.roomDan !== expected.roomDan || state.mine?.id !== expected.mine?.id
    || !matchesOrder(state, proof)) throw error ?? Error('服务端尚未确认本次出战顺序');
  return state;
}

export async function editLeagueFormation(client, config, player, { ledger, enabled, version, formation, order, releasePetFrom }) {
  if (pendingLeagueFight(ledger)) throw Error('有挑战待核对，请先在积分赛核对该场');
  const state = await readLeagueInfo(client, config);
  if (leagueVersion(state) !== version || ![2, 3].includes(state.teamCount)) throw Error('积分赛阵容已变化，请刷新后重试');
  if (order !== undefined) {
    if (releasePetFrom !== undefined) throw Error('调整出战顺序不能卸下海兽');
    const existing = leagueOrder(state);
    if (!Array.isArray(order) || order.length !== state.teamCount || new Set(order).size !== order.length || !order.every(i => existing.includes(i))) {
      throw Error('请先配齐队伍，再设置出战顺序');
    }
    await writeLeagueOrder(client, config, order, state, enabled);
    return { ok: true, message: '出战顺序已保存' };
  }
  if (!formation || !validInt(formation.index, 1) || formation.index > state.teamCount
    || !Array.isArray(formation.heroPositions) || formation.heroPositions.length > 5
    || formation.petUid !== null && !leagueId(formation.petUid)) throw Error('积分赛阵容参数无效');
  const draft = formationRecord(formation);
  const editor = await readLeagueEditor(client, config, player);
  const preset = editor.presets.find(p => p.id === draft.presetId);
  const existing = state.teams.filter(t => t.index !== draft.index);
  const source = releasePetFrom === undefined ? null : existing.find(team => team.index === releasePetFrom);
  if (releasePetFrom !== undefined && (!source || !draft.petUid || source.petUid !== draft.petUid)) throw Error('海兽占用状态已变化，请刷新后重试');
  const currentPet = state.teams.find(team => team.index === draft.index)?.petUid;
  const owned = new Set(editor.heroes.map(h => h.id));
  const occupied = new Set(existing.flatMap(t => t.heroPositions.map(h => h.heroId)));
  const heroes = draft.heroPositions.map(h => h.heroId);
  const spaces = draft.heroPositions.map(h => JSON.stringify(h.pos));
  if (!preset || heroes.length > editor.maxHeroes || new Set(heroes).size !== heroes.length || new Set(spaces).size !== spaces.length
    || !heroes.every(id => owned.has(id) && !occupied.has(id))
    || !spaces.every(pos => preset.seats.some(seat => JSON.stringify(seat) === pos))
    || draft.petUid && ((!source && currentPet !== draft.petUid && !editor.pets.some(p => p.id === draft.petUid))
      || existing.some(t => t.index !== source?.index && t.petUid === draft.petUid))) {
    throw Error('英雄、海兽、站位或已解锁阵法不符合当前队伍配置');
  }
  const current = await readLeagueInfo(client, config);
  if (leagueVersion(current) !== version) throw Error('积分赛阵容已变化，请刷新后重试');
  if (source) {
    const released = { ...source, petUid: null };
    const afterRelease = await writeLeagueFormation(client, config, released, enabled);
    const expected = { ...current, teams: current.teams.map(t => t.index === source.index ? released : t) };
    if (leagueVersion(afterRelease) !== leagueVersion(expected)) throw Error('海兽已卸下，但其他队伍状态发生变化，请刷新后保存目标队');
  }
  try { await writeLeagueFormation(client, config, draft, enabled); }
  catch (error) {
    if (source) throw Error('第 ' + source.index + ' 队已卸下海兽。请核对第 ' + draft.index + ' 队的保存结果。' + error.message);
    throw error;
  }
  return { ok: true, message: '第 ' + draft.index + ' 队阵容已保存' };
}

function battleResult(before, after, rounds, teamCount) {
  if (!validInt(before) || !validInt(after) || rounds.length < 1 || rounds.length > teamCount) return null;
  const won = rounds.filter(r => r.leftWon === true).length;
  const lost = rounds.filter(r => r.leftWon === false).length;
  const verdict = after < before ? 'loss' : after > before ? 'win' : lost > teamCount / 2 ? 'loss' : won > teamCount / 2 ? 'win'
    : rounds.length === teamCount && won === lost ? 'draw' : null;
  return verdict && { before, after, verdict, rounds };
}

function receiptResult(reply, details) {
  if (leagueId(reply?.lPlayer?.playerId) !== details.self || leagueId(reply?.rPlayer?.playerId) !== details.target
    || !Array.isArray(reply.records)) return null;
  return battleResult(toNumber(reply.lPlayer.score), toNumber(reply.lPlayer.finalScore), reply.records.map(row => ({
    id: leagueId(row.reportId), leftWon: row.isLWin, left: row.lHero?.heroId, right: row.rHero?.heroId,
  })), details.teamCount);
}

function reportResult(reports, details) {
  const matches = reports.filter(r => r.key && !details.previousReports.includes(r.key) && r.attack
    && r.fightTime >= details.startedAt && r.fightTime < details.period && r.worldId === details.worldId && r.name === details.name);
  if (matches.length !== 1) return null;
  const report = matches[0];
  return battleResult(report.before, report.after, report.rounds, details.teamCount);
}

async function healOrder(client, config, details, enabled) {
  if (sameLeagueValue(details.originalOrder, details.temporaryOrder)) return 'unchanged';
  const current = await readLeagueInfo(client, config);
  if (current.mine?.id !== details.self || current.period !== details.period
    || details.roomDan != null && current.roomDan !== details.roomDan) return 'changed';
  const order = leagueOrder(current);
  if (rosterSignature(current.teams) === details.roster && sameLeagueValue(order, details.originalOrder)) return 'restored';
  if (!matchesOrder(current, details)) return 'changed';
  const restore = details.originalOrder.map(id => order[details.temporaryOrder.indexOf(id)]);
  await writeLeagueOrder(client, config, restore, current, enabled);
  return 'restored';
}

async function finishFight(client, config, ledger, key, details, enabled) {
  let order;
  try { order = await healOrder(client, config, details, enabled); }
  catch { return pending('出战顺序待核对，已暂停后续挑战'); }
  if (!details.battle) {
    const result = wait(details.rejection || '挑战未发出，已核对出战顺序');
    ledger.resolveKey(key, true, { ...details, order, result });
    return result;
  }
  const battle = details.battle;
  const label = { win: '胜利', loss: '战败', draw: '平局' }[battle.verdict];
  const mismatch = battle.rounds.length === details.lanes?.length && battle.rounds.some((round, i) => {
    const lane = details.lanes[i];
    return round.left && !lane.ownHeroes.includes(round.left) || round.right && !lane.enemyHeroes.includes(round.right);
  });
  const balance = await leagueBalances(client).catch(() => ({}));
  const result = { ok: true, ...battle, ...balance, mismatch, order, target: details.name || details.target, reportKey: battle.rounds.find(r => r.id)?.id ?? null,
    message: label + ' · ' + battle.before + ' → ' + battle.after + ' 分' + (order === 'changed' ? ' · 保留当前阵容' : '') + (mismatch ? ' · 实际出战顺序与预览不同' : '') };
  ledger.resolveKey(key, true, { ...details, finishedAt: leagueNow(client), result });
  return result;
}

export async function reconcileLeagueFight(client, config, { ledger, enabled }) {
  const record = pendingLeagueFight(ledger);
  if (!record) return wait('当前没有待核对的挑战');
  const [key, row] = record;
  let details = row.details;
  if (details.phase === 'submitted') {
    const state = await readLeagueInfo(client, config);
    if (state.mine?.id !== details.self) return pending('角色或分组已变化，等待核对原角色的战果');
    const battle = reportResult(await readLeagueReports(client), details);
    if (!battle) return pending('挑战战果待核对，未重发');
    details = { ...details, phase: 'confirmed', battle };
    ledger.updateKeyDetails(key, details);
  }
  return finishFight(client, config, ledger, key, details, enabled);
}

export async function leagueFightOnce(client, config, player, options) {
  const { ledger, token, target, quote, enabled, connectionEnabled = enabled, intent = 'normal', eligible = () => true } = options;
  const key = FIGHT_KEY + token;
  const saved = ledger.keyRecords()[key];
  if (saved?.confirmed) return saved.details.result;
  if (pendingLeagueFight(ledger)) return reconcileLeagueFight(client, config, { ledger, enabled: connectionEnabled });
  const state = await readLeagueInfo(client, config);
  const reason = leagueBattleReason(state, player, leagueNow(client));
  if (reason || !eligible(state)) return wait(reason || '排名或周日策略条件已变化');
  const initial = await previewLeagueFight(client, config, player, target, { state, intent });
  if (!initial.plan || !initial.quote || quote && quote !== initial.quote) return wait(initial.reason || '对位已变化，请重新预览');
  if (!initial.rival.worldId || !initial.rival.name) return wait('对手身份未完整确认');
  if (intent === 'drop' && (await readLeagueLast(client, state))?.id !== target) return wait('本组榜末已变化，等待重新确认');
  const previousReports = (await readLeagueReports(client)).map(r => r.key).filter(Boolean);
  await ready(client, enabled);
  let details = { phase: 'preparing', self: state.mine.id, name: initial.rival.name, worldId: initial.rival.worldId, target,
    teamCount: state.teamCount, ...orderProof(state, initial.plan.order), period: state.period, intent, previousReports };
  ledger.reserve({}, {}, {}, { uniqueKey: key, details });
  try {
    const beforeOrder = await readLeagueInfo(client, config);
    if (leagueVersion(beforeOrder) !== leagueVersion(state)) throw Object.assign(Error('阵容已变化，请重新预览'), { notSent: true });
    await writeLeagueOrder(client, config, details.temporaryOrder, beforeOrder, enabled);
    const fresh = await readLeagueInfo(client, config);
    if (!eligible(fresh) || fresh.period !== details.period || fresh.mine?.id !== details.self || fresh.roomDan !== details.roomDan
      || !matchesOrder(fresh, details)) return await finishFight(client, config, ledger, key, details, connectionEnabled);
    const rivals = await readLeagueRivals(client);
    if (intent === 'drop' && (await readLeagueLast(client, fresh))?.id !== target) {
      details.rejection = '榜末玩家已变化，等待重新确认';
      return await finishFight(client, config, ledger, key, details, connectionEnabled);
    }
    const checked = await previewLeagueFight(client, config, player, target, { state: fresh, rivals, intent });
    if (!checked.plan || !sameLeagueValue(checked.plan.order, leagueOrder(fresh)) || !sameLeagueValue(initial.enemy, checked.enemy)) {
      details.rejection = checked.reason || '对手出战阵容已变化，等待重新对位';
      return await finishFight(client, config, ledger, key, details, connectionEnabled);
    }
    const balance = await leagueBalances(client);
    const lastRead = await readLeagueInfo(client, config);
    if (!eligible(lastRead) || leagueVersion(lastRead) !== leagueVersion(fresh) || leagueBattleReason(lastRead, player, leagueNow(client))
      || balance.tickets < 1) {
      details.rejection = balance.tickets < 1 ? '挑战券不足，等待恢复' : '发送前积分赛条件已变化';
      return await finishFight(client, config, ledger, key, details, connectionEnabled);
    }
    if (intent === 'drop' && (await readLeagueLast(client, lastRead))?.id !== target) {
      details.rejection = '发送前榜末已变化，等待重新确认';
      return await finishFight(client, config, ledger, key, details, connectionEnabled);
    }
    await ready(client, enabled);
    if (leagueBattleReason(lastRead, player, leagueNow(client))) throw Object.assign(Error('积分赛已进入结算窗口'), { notSent: true });
    details = { ...details, phase: 'submitted', startedAt: Math.floor(leagueNow(client) / 1000), tickets: balance.tickets,
      lanes: checked.plan.lanes.map(({ ownHeroes, enemyHeroes }) => ({ ownHeroes, enemyHeroes })) };
    ledger.updateKeyDetails(key, details);
    const reply = await leagueRequest(client, FIGHT, { playerId: automationWireId(target) });
    const battle = receiptResult(reply, details);
    if (!battle) return pending('已发送挑战，等待战果核对');
    details = { ...details, phase: 'confirmed', battle };
    ledger.updateKeyDetails(key, details);
    return await finishFight(client, config, ledger, key, details, connectionEnabled);
  } catch (error) {
    if (details.phase === 'confirmed') return pending('已取得战果，仍在核对出战顺序');
    if (details.phase === 'submitted' && !rejected(error, FIGHT)) return pending('挑战战果待核对，未重发');
    details = { ...details, phase: 'preparing', rejection: error.message };
    ledger.updateKeyDetails(key, details);
    return finishFight(client, config, ledger, key, details, connectionEnabled);
  }
}
