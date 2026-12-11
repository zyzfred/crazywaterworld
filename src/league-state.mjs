import { formationEditorCatalog } from './formation-editor.mjs';
import { createHash } from 'node:crypto';
import { toNumber } from './client.mjs';
import { exactAutomationId, automationWireId } from './automation-policy.mjs';
import { gameplayOpenDay, worldOpenDays } from './extra-rewards.mjs';

const LEAGUE_TIMEOUT = 6500;
export const leagueRows = (config, key) => config?.tables?.[key]?.data ?? [];
export const leagueNow = client => Date.now() + (client.serverClockOffsetMs ?? 0);
export const leagueRequest = (client, name, body = {}, reply = name + 'Response') => client.request(name + 'Request', body, reply, LEAGUE_TIMEOUT);
export const leagueHash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const validInt = (value, min = 0) => Number.isSafeInteger(value) && value >= min;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const powerOf = value => {
  const power = value == null ? NaN : toNumber(value);
  return validInt(power) ? power : null;
};
const emptyPet = value => value == null || toNumber(value) === 0;
export const leagueId = exactAutomationId;

export function leagueOpenReason(config, player, now) {
  const level = leagueRows(config, 'ModuleOpenCfg').find(row => row.moduleId === '跨服积分赛')?.playerLevel;
  if (!validInt(level, 1) || !validInt(player?.level, level)) return level ? '角色达到 ' + level + ' 级后开放' : '积分赛开放配置尚未同步';
  const openDay = gameplayOpenDay(config, player, '跨服积分赛');
  const day = worldOpenDays(player, Math.floor(now / 1000));
  if (openDay > 1 && day === null) return '开服天数尚未同步';
  return openDay > 1 && day < openDay ? '本赛季开服第 ' + openDay + ' 天开放' : '';
}

export function formationRecord(formation) {
  const { index, presetId } = formation ?? {};
  if (!validInt(index, 1) || !validInt(presetId, 1) || !Array.isArray(formation.heroPositions)) throw Error('积分赛队伍未完整同步');
  const heroPositions = formation.heroPositions.map(({ heroId, pos }) => {
    if (typeof heroId !== 'string' || !heroId || !Number.isSafeInteger(pos?.x) || !Number.isSafeInteger(pos.y)) throw Error('积分赛英雄站位未完整同步');
    return { heroId, pos: { x: pos.x, y: pos.y } };
  }).sort((a, b) => a.heroId.localeCompare(b.heroId));
  const petUid = emptyPet(formation.petUid) ? null : leagueId(formation.petUid);
  if (!petUid && !emptyPet(formation.petUid)) throw Error('积分赛海兽编号未同步');
  return { index, presetId, heroPositions, petUid };
}

export function formationBody(formation) {
  return { ...formation, petUid: formation.petUid ? automationWireId(formation.petUid) : 0 };
}

export const rosterSignature = teams => leagueHash([...teams].sort((a, b) => a.index - b.index));
export const leagueOrder = state => state.teams.map(t => t.index);
export const leagueVersion = state => leagueHash([state.period, state.roomDan, state.teams]);
export const sameLeagueValue = same;

function rankRow(row) {
  return row ? { id: leagueId(row.playerId), rank: validInt(row.rank, 1) ? row.rank : null,
    name: row.nickname || '', worldId: leagueId(row.worldId), score: validInt(row.score) ? row.score : null, power: powerOf(row.power) } : null;
}

export async function readLeagueInfo(client, config) {
  const info = await leagueRequest(client, 'LeagueInfo');
  if (!validInt(info?.settleTime) || !validInt(info.roomDan) || !validInt(info.dan) || !Array.isArray(info.ownFormations)) throw Error('未取得完整的积分赛赛况');
  const dan = leagueRows(config, 'LeagueDanCfg').find(r => r.dan === (info.roomDan || info.dan));
  const teams = info.ownFormations.map(formationRecord);
  if (new Set(teams.map(t => t.index)).size !== teams.length) throw Error('积分赛队伍编号重复');
  return { period: info.settleTime, roomDan: info.roomDan, dan: info.dan, danName: dan?.name ?? '', teamCount: dan?.teamCount ?? 0,
    mine: rankRow(info.mine), teams, maxPage: info.maxPage, bonus: info.bonusItemNum,
    nextPointTime: info.nextPointTime, buys: validInt(info.dailyPointTimes) ? info.dailyPointTimes : null };
}

export function leagueBattleReason(state, player, now) {
  const clock = new Date(now + 8 * 3600_000);
  const seconds = clock.getUTCHours() * 3600 + clock.getUTCMinutes() * 60 + clock.getUTCSeconds();
  if (seconds < 21600 || seconds >= 86370) return '积分赛休赛中，可挑战时间为每天 06:00–23:59:30';
  if (!(state.roomDan > 0 && state.period * 1000 > now && state.mine?.rank && state.mine.id === leagueId(player.playerId))) return '本周分组或本人排名尚未确认';
  if (leagueTeamReason(state)) return leagueTeamReason(state);
  return '';
}

export function leagueTeamReason(state) {
  return ![2, 3].includes(state.teamCount) || state.teams.length !== state.teamCount
    || !state.teams.every(t => t.index <= state.teamCount && t.heroPositions.length) ? '请先配齐本段位的出战队伍' : '';
}

export async function leagueBalances(client, { requireDiamonds = false } = {}) {
  const { list } = await leagueRequest(client, 'AllResource');
  if (!Array.isArray(list)) throw Error('积分赛资源余额未同步');
  const read = id => {
    const rows = list.filter(r => r.res === id);
    return rows.length === 1 ? powerOf(rows[0].amount) : null;
  };
  const diamonds = read(4);
  let tickets = read(6);
  // A missing zero-balance resource is resolved by the dedicated recovery snapshot.
  if (tickets === null && !list.some(r => r.res === 6)) {
    const recovery = await leagueRequest(client, 'ResourceRefreshTime', { res: 6 });
    tickets = powerOf(recovery?.resAmount);
  }
  if (tickets === null) throw Error('无法确认积分赛挑战券余额');
  if (requireDiamonds && diamonds === null) throw Error('无法确认钻石余额');
  return { tickets, diamonds };
}

export function leagueTicketPrice(config, purchased) {
  const rows = [...leagueRows(config, 'LeagueBuyPointCfg')].sort((a, b) => a.times - b.times);
  if (!validInt(purchased) || rows[0]?.times !== 1
    || rows.some((r, i) => !validInt(r.price, 1) || !validInt(r.times, 1) || i > 0 && r.times <= rows[i - 1].times)
    || purchased >= rows.at(-1).times) return null;
  return rows.findLast(r => r.times <= purchased + 1).price;
}

export async function readLeagueEditor(client, config, player) {
  const { heroes } = await leagueRequest(client, 'AllHero');
  const { pets } = await leagueRequest(client, 'AllPet');
  const { ids } = await leagueRequest(client, 'MyFormationPreset');
  if (![heroes, pets, ids].every(Array.isArray)) throw Error('英雄、海兽或阵法尚未同步');
  const aliases = new Map(leagueRows(config, 'HeroCfg').map(r => [r.id, r.showName || r.name]));
  const species = new Map(leagueRows(config, 'PetSpeciesCfg').map(row => [row.spId ?? row.id, row.name]));
  const breeds = new Map(leagueRows(config, 'PetBreedCfg').map(row => [row.petId, row]));
  const quality = { BLUE: '蓝', PURPLE: '紫', ORANGE: '橙', RED: '红' };
  return {
    heroes: heroes.map(h => ({ id: h.heroId, name: h.showName || aliases.get(h.heroId) || h.heroId, power: powerOf(h.power) })).filter(h => h.id),
    pets: pets.map((p, index) => {
      const breed = breeds.get(p.petId);
      const name = breed?.showName || breed?.name || species.get(breed?.spId) || '未识别海兽 ' + (index + 1);
      return { id: leagueId(p.uid), name, quality: quality[breed?.quality] ?? '', level: p.level, star: p.star };
    }).filter(p => p.id),
    ...formationEditorCatalog(config, player, ids),
  };
}

export async function readLeagueRivals(client) {
  const { rivals } = await leagueRequest(client, 'LeagueRefreshRival', { isRefresh: false });
  if (!Array.isArray(rivals)) throw Error('积分赛对手未同步');
  return rivals.map(rankRow).filter(r => r.id);
}

export async function readLeaguePage(client, page) {
  if (!validInt(page, 1) || page > 200) throw Error('积分赛排行榜页码无效');
  const { items, maxPage } = await leagueRequest(client, 'LeagueRank', { page });
  if (!Array.isArray(items) || !validInt(maxPage, 1)) throw Error('积分赛榜单未同步');
  return { rows: items.map(rankRow), maxPage };
}

export async function readLeagueLast(client, state) {
  if (!validInt(state.maxPage, 1)) return null;
  const { rows, maxPage } = await readLeaguePage(client, state.maxPage);
  if (maxPage !== state.maxPage || rows.some(r => !r.id || !r.rank)) return null;
  return rows.reduce((last, row) => !last || row.rank > last.rank ? row : last, null);
}

async function displayTeams(client, id, count) {
  const { formation } = await leagueRequest(client, 'LeagueOtherFormation', { playerId: automationWireId(id) });
  if (!Array.isArray(formation) || formation.length !== count) throw Error('对手出战队伍未完整同步');
  const teams = formation.map(team => ({ power: powerOf(team.power), heroes: team.hero?.map(h => h.heroId) }));
  const ids = teams.flatMap(t => t.heroes ?? []);
  if (teams.some(t => !(t.power > 0) || !t.heroes?.length || t.heroes.some(h => !h)) || new Set(ids).size !== ids.length) {
    throw Error('逐队战力或出战位置未确认');
  }
  return teams;
}

// LeagueOtherFormation 仅支持查询对手；己方出战顺序以 ownFormations 配列为准。
// DispPet 协议不含海兽战力字段，按 AllHero 上阵英雄战力汇总各队战力。
export async function readLeagueOwnPower(client, state) {
  const teamReason = leagueTeamReason(state);
  if (teamReason) throw Error(teamReason);
  const indices = state.teams.map(team => team.index);
  if (indices.some(index => !validInt(index, 1)) || new Set(indices).size !== indices.length) throw Error('积分赛队伍编号无效');
  const ids = state.teams.flatMap(team => team.heroPositions.map(hero => hero.heroId));
  if (ids.some(id => typeof id !== 'string' || !id) || new Set(ids).size !== ids.length) throw Error('己方出战英雄未完整确认');
  const { heroes } = await leagueRequest(client, 'AllHero');
  if (!Array.isArray(heroes)) throw Error('英雄战力尚未同步');
  const heroPower = new Map();
  for (const hero of heroes) {
    if (typeof hero?.heroId !== 'string' || !hero.heroId) continue;
    if (heroPower.has(hero.heroId)) throw Error('己方英雄战力数据重复');
    heroPower.set(hero.heroId, powerOf(hero.power));
  }
  return state.teams.map(team => {
    const teamHeroes = team.heroPositions.map(hero => hero.heroId);
    let power = 0;
    for (const heroId of teamHeroes) {
      const value = heroPower.get(heroId);
      if (!(value > 0)) throw Error('己方逐队战力未完整同步');
      power += value;
    }
    if (!validInt(power, 1)) throw Error('己方逐队战力超出有效范围');
    return { index: team.index, power, heroes: teamHeroes };
  });
}

function permutations(values) {
  return values.length <= 1 ? [values] : values.flatMap((value, i) => permutations(values.filter((_, index) => index !== i)).map(tail => [value, ...tail]));
}

export function planLeagueMatch(own, enemy, intent = 'normal') {
  if (![2, 3].includes(own.length) || own.length !== enemy.length || [...own, ...enemy].some(t => !(t.power > 0))) return null;
  let best = null;
  for (const teamOrder of permutations(own)) {
    const lanes = teamOrder.map((team, position) => ({ index: team.index, position: position + 1, own: team.power, enemy: enemy[position].power,
      ownHeroes: team.heroes, enemyHeroes: enemy[position].heroes, verdict: Math.sign(team.power - enemy[position].power) }));
    const wins = lanes.filter(lane => lane.verdict > 0).length;
    const losses = lanes.filter(lane => lane.verdict < 0).length;
    const eligible = intent === 'drop' ? losses > own.length / 2
      : intent === 'climb' ? wins > own.length / 2 : wins >= Math.ceil(own.length / 2);
    const merit = intent === 'drop' ? losses : wins;
    if (eligible && (!best || merit > best.merit)) best = { order: teamOrder.map(t => t.index), lanes, wins, losses, merit };
  }
  return best;
}

export function higherLeagueRival(state, rival) {
  if (!validInt(state.mine?.rank, 2) || !rival?.id || rival.id === state.mine.id) return false;
  return validInt(rival.rank, 1) ? rival.rank < state.mine.rank
    : validInt(rival.score) && validInt(state.mine.score) && rival.score > state.mine.score;
}

export async function previewLeagueFight(client, config, player, target, { state, rivals, own, intent = 'normal' } = {}) {
  state ??= await readLeagueInfo(client, config);
  const reason = leagueBattleReason(state, player, leagueNow(client));
  if (reason) return { reason };
  rivals ??= await readLeagueRivals(client);
  const rival = rivals.find(row => row.id === target);
  if (!rival || rival.id === state.mine.id) return { reason: '目标当前不在可挑战名单' };
  own ??= await readLeagueOwnPower(client, state);
  const enemy = await displayTeams(client, target, state.teamCount);
  const plan = planLeagueMatch(own, enemy, intent);
  return { rival, own, enemy, plan, period: state.period, version: leagueVersion(state),
    quote: plan ? leagueHash([leagueVersion(state), intent, rival.id, own, enemy, plan.order]) : null,
    reason: plan ? '' : intent === 'drop' ? '当前对位无法预判输给榜末'
      : intent === 'climb' ? '当前对位未能预判胜利' : '当前对位无法预判至少打平' };
}

const reportId = row => leagueId(row?.reportId);
const leagueReportKey = records => records?.map(reportId).find(Boolean) ?? null;
export async function readLeagueReports(client) {
  const { reports } = await leagueRequest(client, 'LeagueReportList');
  if (!Array.isArray(reports)) throw Error('积分赛战报未同步');
  return reports.map(r => ({ key: leagueReportKey(r.records), fightTime: r.fightTime, attack: r.isAttack === true,
    name: r.rvName || '', worldId: leagueId(r.rvWorldId), before: r.score, after: r.finalScore, outcome: r.win,
    rounds: (r.records ?? []).map(row => ({ id: reportId(row), leftWon: row.isLWin, left: row.lHero?.heroId, right: row.rHero?.heroId })) }));
}
