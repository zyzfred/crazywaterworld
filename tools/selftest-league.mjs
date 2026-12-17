import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { defaultSettings, createUsageLedger, validateSettings } from '../src/automation-settings.mjs';
import { automationWireId } from '../src/automation-policy.mjs';
import { buyLeagueTicket, editLeagueFormation, leagueFightOnce, pendingLeagueFight, pendingLeagueTicket, reconcileLeagueFight } from '../src/league-operations.mjs';
import { leagueId, leagueTicketPrice, leagueVersion, planLeagueMatch, previewLeagueFight, readLeagueInfo, readLeagueLast, readLeagueOwnPower } from '../src/league-state.mjs';
import { leagueSundayWindow, nextLeagueRankCheck, readLeagueHistory, runLeagueRankAutomation } from '../src/league-sunday.mjs';
import { PAGE } from '../src/page.mjs';

const directory = mkdtempSync(path.join(tmpdir(), 'cw-league-'));
const file = path.join(directory, 'usage.json');
const data = rows => ({ data: rows });
const config = { tables: {
  LeagueDanCfg: data([{ dan: 1, name: '咸鱼', teamCount: 2 }, { dan: 6, name: '克拉肯', teamCount: 3 }]),
  ModuleOpenCfg: data([{ moduleId: '跨服积分赛', playerLevel: 25 }]), GameplayOpenCfg: data([{ gameplay: '跨服积分赛', openDays: [8, 1] }]),
  FormationTypePositionCfg: data([{ id: 1, position: [1, 1] }, { id: 1, position: [1, 2] }, { id: 2, position: [4, 1] }]),
  FormationTypeUnlockCfg: data([{ id: 2, name: '已解锁阵法' }]), FormationHeroNumCfg: data([{ heroNum: 5, mainlineStage: 0 }]),
  PetBreedCfg: data([{ petId: '蓝宠物1', spId: 1, quality: 'BLUE' }]), PetSpeciesCfg: data([{ spId: 1, name: '声波海豚' }]),
  LeagueBuyPointCfg: data([{ times: 1, price: 50 }, { times: 11, price: 100 }, { times: 20, price: 100 }]),
} };
const sunday = Date.parse('2026-12-13T22:00:00+08:00');
const checkpoint = Date.parse('2026-12-13T23:40:00+08:00');
const end = Date.parse('2026-12-13T23:59:30+08:00');
const period = end / 1000;
const player = { playerId: '42', worldId: 2001001, level: 35, mainlineStage: 100, worldOpenTime: 1700000000 };
const enemyId = '9007199254740998';
const lastId = '9007199254740999';
const petId = '9007199254741000';
const worldId = '2001002';
const slot = (heroId, y = 1) => ({ heroId, pos: { x: 1, y } });
const form = (index, heroPositions) => ({ index, presetId: 1, petUid: null, heroPositions });
const rank = (id, place, power = 200) => ({ playerId: automationWireId(id), rank: place, power, worldId: automationWireId(worldId), nickname: '玩家' + id, score: 2000 - place });
const display = (power, ids) => ({ power, hero: ids.map(heroId => ({ heroId })) });
let testCount = 0;
async function test(name, fn) { await fn(); testCount++; console.log('通过：' + name); }

function fixture(options = {}) {
  const state = { now: sunday, period, roomDan: 1, dan: 1, maxPage: 5, rank: 45, score: 2000,
    order: [1, 2], teams: [form(1, [slot('A')]), form(2, [slot('B')])], tickets: 10, diamonds: 300, buys: 0,
    reports: [], last: lastId, rivals: [enemyId, lastId], requests: [], ...options };
  let fixtureTime = state.now, clockBase = Date.now();
  Object.defineProperty(state, 'now', { get: () => fixtureTime, set(value) { fixtureTime = value; clockBase = Date.now(); } });
  const powers = { A: 110, B: 50, C: 15, D: 25 };
  const ownTeams = () => state.order.map(i => state.teams.find(t => t.index === i)).filter(Boolean);
  const away = id => state.opponentTeams?.[id] ?? (id === lastId ? [display(130, ['E']), display(115, ['F'])]
    : state.swapEnemy ? [display(130, ['H']), display(70, ['G'])] : [display(70, ['G']), display(130, ['H'])]);
  const teamPower = team => team.heroPositions.reduce((acc, h) => acc + powers[h.heroId], 0);
  const client = {
    connected: true,
    get serverClockOffsetMs() { return fixtureTime - clockBase; },
    async request(request, body) {
      state.requests.push([request, structuredClone(body)]);
      switch (request) {
        case 'LeagueInfoRequest':
          return { settleTime: state.period, roomDan: state.roomDan, dan: state.dan, ownFormations: ownTeams().map(t => structuredClone(t)),
            mine: { ...rank('42', state.rank), score: state.score }, maxPage: state.maxPage, dailyPointTimes: state.buys };
        case 'AllResourceRequest': return { list: [{ res: 4, amount: state.diamonds }, { res: 6, amount: state.tickets }] };
        case 'AllHeroRequest': return { heroes: Object.entries(powers).map(([heroId, power]) => ({ heroId, power })) };
        case 'OnWaterRequest': return { building: [] };
        case 'MyFleetsRequest': return { fleets: [] };
        case 'AllPetRequest': return { pets: [{ uid: automationWireId(petId), petId: '蓝宠物1', level: 2, star: 1 }] };
        case 'MyFormationPresetRequest': return { ids: [2] };
        case 'LeagueRankRequest':
          assert.equal(body.page, state.maxPage);
          state.rankReads = (state.rankReads ?? 0) + 1;
          if (state.changeLastAt === state.rankReads) state.last = enemyId;
          return { items: [rank('200', 87), rank(state.last, 88)], maxPage: state.maxPage };
        case 'LeagueRefreshRivalRequest':
          assert.equal(body.isRefresh, false);
          return { rivals: state.rivals.map((id, index) => ({ ...rank(id, 87 + index), rank: undefined, score: state.scores?.[id] ?? 1900 })) };
        case 'LeagueOtherFormationRequest': {
          const id = leagueId(body.playerId);
          if (id === player.playerId) throw Object.assign(Error('server prompt: opponent not found'), { prompt: true, request });
          return { formation: away(id) };
        }
        case 'LeagueReportListRequest': return { reports: state.hideReports ? [] : structuredClone(state.reports) };
        case 'LeagueFormationSequenceRequest':
          if (state.reindex) {
            const moved = body.index.map(i => state.teams.find(team => team.index === i));
            state.teams = moved.map((team, i) => ({ ...team, index: i + 1 }));
          } else state.order = [...body.index];
          return { formations: ownTeams() };
        case 'LeagueSaveFormationRequest': {
          const saved = structuredClone(body.formation);
          saved.petUid = leagueId(saved.petUid);
          state.teams = [...state.teams.filter(t => t.index !== saved.index), saved];
          if (!state.order.includes(saved.index)) state.order.push(saved.index);
          return { formations: ownTeams() };
        }
        case 'LeagueBuyPointRequest': {
          assert.deepEqual(body, { count: 1 });
          state.diamonds -= leagueTicketPrice(config, state.buys);
          state.buys++;
          state.tickets++;
          if (state.timeoutBuy) throw Error('timeout');
          return { dailyPointTimes: state.buys };
        }
        case 'LeagueFightRequest': {
          const id = leagueId(body.playerId), enemy = away(id), before = state.score;
          state.tickets--;
          const records = ownTeams().map((team, i) => ({ reportId: 100 + state.reports.length * 3 + i,
            isLWin: teamPower(team) > enemy[i].power, lHero: { heroId: team.heroPositions[0].heroId }, rHero: { heroId: enemy[i].hero[0].heroId } }));
          const wins = records.filter(r => r.isLWin).length;
          const delta = Math.sign(wins * 2 - records.length) * 75;
          state.score += delta;
          if (state.afterRank) state.rank = state.afterRank;
          state.reports.push({ score: before, finalScore: state.score, rvName: '玩家' + id, rvWorldId: automationWireId(worldId),
            isAttack: true, fightTime: Math.floor((Date.now() + client.serverClockOffsetMs) / 1000), records });
          if (state.afterFight) state.afterFight(state);
          if (state.timeoutFight) throw Error('timeout');
          return { lPlayer: { playerId: automationWireId('42'), score: before, finalScore: state.score }, rPlayer: { playerId: body.playerId }, records };
        }
        default: throw Error('unexpected request ' + request);
      }
    },
  };
  const account = randomUUID();
  const openLedger = () => createUsageLedger(account, { file, now: () => state.now });
  const ledger = openLedger();
  const enabled = () => client.connected;
  const writes = name => state.requests.filter(([request]) => request === name + 'Request').map(([, body]) => body);
  return { state, client, ledger, enabled, writes, openLedger };
}

const buy = (f, extra = {}) => buyLeagueTicket(f.client, config, { ...f, token: randomUUID(), price: 50, getSettings: defaultSettings, ...extra });
const run = (f, mode = 'drop', startTime = '22:00') => runLeagueRankAutomation(f.client, config, player, { ledger: f.ledger, getSettings: () => ({ mode, startTime }), connected: f.enabled });
const fight = async (f, tags = {}) => {
  const preview = await previewLeagueFight(f.client, config, player, enemyId);
  assert.ok(preview.plan, preview.reason);
  return leagueFightOnce(f.client, config, player, { ...f, token: randomUUID(), target: enemyId, quote: preview.quote, ...tags });
};

try {
  await test('对位跟随对方出战位置变化，3 队枚举 6 种并验证掉分必须是整场预判负', async () => {
    const f = fixture();
    assert.deepEqual((await previewLeagueFight(f.client, config, player, enemyId)).plan.order, [1, 2]);
    f.state.swapEnemy = true;
    assert.deepEqual((await previewLeagueFight(f.client, config, player, enemyId)).plan.order, [2, 1]);
    const own = [{ index: 1, power: 60 }, { index: 2, power: 10 }, { index: 3, power: 95 }];
    assert.deepEqual(planLeagueMatch(own, [{ power: 70 }, { power: 100 }, { power: 40 }]).order, [3, 2, 1]);
    assert.equal(planLeagueMatch(own, [{ power: 2 }, { power: 2 }, { power: 2 }], 'drop'), null);
  });
  await test('编辑阵容保留精确海兽 UID，已过期预览和重复英雄被拒绝', async () => {
    const f = fixture();
    const version = leagueVersion(await readLeagueInfo(f.client, config));
    const body = { index: 1, presetId: 2, petUid: petId, heroPositions: [{ heroId: 'A', pos: { x: 4, y: 1 } }] };
    const bad = { ...body, heroPositions: [{ heroId: 'B', pos: { x: 4, y: 1 } }] };
    await assert.rejects(editLeagueFormation(f.client, config, player, { ...f, version, formation: bad }), /英雄/);
    await editLeagueFormation(f.client, config, player, { ...f, version, formation: body });
    assert.equal(leagueId(f.writes('LeagueSaveFormation')[0].formation.petUid), petId);
    await assert.rejects(editLeagueFormation(f.client, config, player, { ...f, version, order: [2, 1] }), /已变化/);
    await editLeagueFormation(f.client, config, player, { ...f, version: leagueVersion(await readLeagueInfo(f.client, config)), order: [2, 1] });
    assert.deepEqual(f.state.order, [2, 1]);
  });
  await test('跨队移入海兽必须明确释放来源，先核对卸下再保存目标队', async () => {
    const f = fixture();
    const source = f.state.teams[0];
    source.petUid = petId;
    const dest = { ...f.state.teams[1], petUid: petId };
    const version = leagueVersion(await readLeagueInfo(f.client, config));
    const move = extra => editLeagueFormation(f.client, config, player, { ...f, version, formation: dest, ...extra });
    await assert.rejects(move({}), /不符合/);
    await assert.rejects(move({ releasePetFrom: 2 }), /占用状态/);
    assert.equal(f.writes('LeagueSaveFormation').length, 0);
    await move({ releasePetFrom: 1 });
    assert.deepEqual(f.writes('LeagueSaveFormation').map(x => [x.formation.index, leagueId(x.formation.petUid)]), [[1, null], [2, petId]]);
    assert.deepEqual(f.state.teams.find(x => x.index === 1), { ...source, petUid: null });
    await assert.rejects(move({ releasePetFrom: 1 }), /已变化/);
    assert.equal(f.writes('LeagueSaveFormation').length, 2);
  });

  await test('来源队卸下后出现阵容变化时停止转移，目标队保存失败时可按新状态重试', async () => {
    for (const concurrent of [true, false]) {
      const f = fixture();
      f.state.teams[0].petUid = petId;
      const dest = { ...f.state.teams[1], petUid: petId };
      const version = leagueVersion(await readLeagueInfo(f.client, config));
      const request = f.client.request.bind(f.client);
      f.client.request = async (name, body, ...args) => {
        if (name === 'LeagueSaveFormationRequest' && body.formation.index === 2 && !concurrent) {
          throw Object.assign(Error('目标队保存被拒'), { prompt: true, request: name });
        }
        const result = await request(name, body, ...args);
        if (concurrent && name === 'LeagueSaveFormationRequest' && body.formation.index === 1) {
          f.state.teams.find(t => t.index === 2).heroPositions = [slot('D')];
        }
        return result;
      };
      await assert.rejects(editLeagueFormation(f.client, config, player, { ...f, version, formation: dest, releasePetFrom: 1 }),
        concurrent ? /其他队伍状态发生变化/ : /已卸下海兽/);
      assert.equal(f.state.teams.find(t => t.index === 2).petUid, null);
      if (!concurrent) {
        f.client.request = request;
        await editLeagueFormation(f.client, config, player, { ...f, formation: dest, version: leagueVersion(await readLeagueInfo(f.client, config)) });
        assert.equal(f.state.teams.find(t => t.index === 2).petUid, petId);
      }
    }
  });
  await test('购券一次扣钻一次发券，重复令牌和超时核对均不重发', async () => {
    const f = fixture(), token = randomUUID();
    assert.equal((await buy(f, { token })).tickets, 11);
    assert.equal((await buy(f, { token })).tickets, 11);
    assert.equal(f.writes('LeagueBuyPoint').length, 1);
    const failing = fixture({ timeoutBuy: true });
    assert.equal((await buy(failing)).pending, true);
    assert.ok(pendingLeagueTicket(failing.ledger));
    assert.equal((await buy(failing)).tickets, 11);
    assert.equal(failing.writes('LeagueBuyPoint').length, 1);
    assert.equal(leagueTicketPrice(config, 9), 50);
    assert.equal(leagueTicketPrice(config, 10), 100);
    assert.equal(leagueTicketPrice(config, 20), null);
  });
  await test('单场挑战走临时顺序，平局回读后恢复原顺序', async () => {
    const f = fixture({ swapEnemy: true });
    const result = await fight(f);
    assert.equal(result.verdict, 'draw');
    assert.equal(result.tickets, 9);
    assert.deepEqual(f.writes('LeagueFormationSequence'), [{ index: [2, 1] }, { index: [1, 2] }]);
    assert.equal(leagueId(f.writes('LeagueFight')[0].playerId), enemyId);
  });
  await test('服务端按位置重编序号时，常规冲榜当场完成并按内容还原两队', async () => {
    const f = fixture({ reindex: true, now: sunday - 86400000, rivals: [enemyId],
      opponentTeams: { [enemyId]: [display(30, ['G']), display(90, ['H'])] } });
    const before = structuredClone(f.state.teams);
    const result = await runLeagueRankAutomation(f.client, config, player, { ...f, connected: f.enabled, getSettings: () => defaultSettings().league });
    assert.equal(result.verdict, 'win');
    assert.equal(result.order, 'restored');
    assert.deepEqual(f.state.teams, before);
    assert.deepEqual(f.writes('LeagueFormationSequence').map(r => r.index), [[2, 1], [2, 1]]);
    assert.equal(f.writes('LeagueFight').length, 1);
  });
  await test('三队循环调位后断线，重建账本核对战报并用逆序恢复，保留人工修改', async () => {
    for (const changed of [false, true]) {
      const f = fixture({ roomDan: 6, reindex: true, order: [1, 2, 3], timeoutFight: true, hideReports: true,
        teams: [form(1, [slot('A')]), form(2, [slot('B')]), form(3, [slot('C')])],
        opponentTeams: { [enemyId]: [display(30, ['G']), display(10, ['H']), display(90, ['I'])] } });
      const before = structuredClone(f.state.teams);
      assert.equal((await fight(f)).pending, true);
      if (changed) f.state.teams[0].petUid = petId;
      f.state.hideReports = false;
      const result = await reconcileLeagueFight(f.client, config, { ...f, ledger: f.openLedger() });
      assert.equal(result.order, changed ? 'changed' : 'restored');
      assert.deepEqual(f.writes('LeagueFormationSequence').map(r => r.index), changed ? [[2, 3, 1]] : [[2, 3, 1], [3, 1, 2]]);
      if (!changed) assert.deepEqual(f.state.teams, before);
      assert.equal(f.writes('LeagueFight').length, 1);
    }
  });
  await test('断线战果未知不再开战，重启后用新战报确认并恢复', async () => {
    const f = fixture({ swapEnemy: true, timeoutFight: true, hideReports: true });
    assert.equal((await fight(f)).pending, true);
    const reopened = f.openLedger();
    assert.ok(pendingLeagueFight(f.ledger));
    assert.equal((await reconcileLeagueFight(f.client, config, f)).pending, true);
    assert.equal(f.writes('LeagueFight').length, 1);
    assert.ok(pendingLeagueFight(reopened));
    f.state.hideReports = false;
    assert.equal((await reconcileLeagueFight(f.client, config, { ...f, ledger: reopened })).verdict, 'draw');
    assert.deepEqual(f.state.order, [1, 2]);
  });
  await test('人工修改阵容后，挑战结束保留用户修改', async () => {
    const f = fixture({ swapEnemy: true, afterFight: s => { s.teams.find(t => t.index === 1).heroPositions = [slot('C')]; } });
    assert.equal((await fight(f)).order, 'changed');
    assert.deepEqual(f.writes('LeagueFormationSequence'), [{ index: [2, 1] }]);
  });
  await test('战报与预览对位不同会阻止周日再战', async () => {
    const f = fixture({ swapEnemy: true, afterFight: s => { s.reports[0].records[0].rHero = { heroId: '对方实际换上的英雄' }; } });
    const result = await fight(f);
    assert.equal(result.mismatch, true);
    assert.match((await run(f, 'promote')).note, /出战顺序与预览不一致/);
    assert.equal(f.writes('LeagueFight').length, 1);
  });
  await test('周日前和账号开始时间前不动，榜末出现后才挑战榜末并在 63 名及时停', async () => {
    const f = fixture({ teams: [form(1, [slot('A'), slot('C', 2)]), form(2, [slot('B'), slot('D', 2)])], rivals: [enemyId], afterRank: 63 });
    f.state.now = sunday - 86400000;
    assert.ok(Math.abs(nextLeagueRankCheck(f.client, { mode: 'drop', startTime: '22:00' }, f.ledger) + f.client.serverClockOffsetMs - sunday) < 30);
    await run(f);
    f.state.now = sunday - 1000;
    await run(f);
    assert.equal(f.writes('LeagueSaveFormation').length, 0);
    f.state.now = sunday;
    await run(f); await run(f);
    assert.deepEqual(f.writes('LeagueSaveFormation').map(x => x.formation.heroPositions.map(h => h.heroId)), [['C'], ['D']]);
    assert.match((await run(f)).note, /最后一名/);
    assert.equal(f.writes('LeagueFight').length, 0);
    f.state.rivals.push(lastId);
    assert.equal((await run(f)).verdict, 'loss');
    assert.deepEqual(f.writes('LeagueFight').map(body => leagueId(body.playerId)), [lastId]);
    assert.match((await run(f)).note, /已在排名目标区/);
    f.state.now = checkpoint;
    await run(f);
    assert.equal(readLeagueHistory(f.ledger).weekly.checkpoint.rank, 63);
    f.state.now = end + 35_000;
    f.state.period += 7 * 86400;
    await run(f); await run(f); await run(f); await run(f);
    assert.deepEqual(f.state.teams.find(t => t.index === 1).heroPositions, [slot('A'), slot('C', 2)]);
    assert.equal(readLeagueHistory(f.ledger).weekly.final.dan, 1);
    assert.equal(f.writes('LeagueBuyPoint').length, 0);
  });
  await test('榜末在操作中换人时取消，名次在区间仍可撤将，结算时间检查不假报', async () => {
    const swapped = fixture({ changeLastAt: 3 });
    await run(swapped);
    assert.equal(swapped.writes('LeagueFight').length, 0);
    const inRange = fixture({ rank: 70, teams: [form(1, [slot('A'), slot('C', 2)]), form(2, [slot('B'), slot('D', 2)])] });
    await run(inRange);
    assert.equal(inRange.writes('LeagueSaveFormation').length, 1);
    assert.equal(inRange.writes('LeagueFight').length, 0);
    const late = fixture({ now: checkpoint + 3 * 60_000 });
    await run(late);
    assert.equal(readLeagueHistory(late.ledger).weekly.checkpoint.late, true);
    assert.equal(readLeagueHistory(late.ledger).weekly.checkpoint.reached, false);
    assert.equal(leagueSundayWindow(checkpoint, '22:15').start, sunday + 15 * 60_000);
  });
  await test('保段、冲第 1 与最高段的固定区间不会触发降段挑战，旧配置可载入', async () => {
    const f = fixture({ rank: 10 });
    assert.match((await run(f, 'hold')).note, /高于保段区/);
    f.state.rank = 1;
    assert.match((await run(f, 'promote')).note, /排名目标区/);
    f.state.roomDan = 7;
    assert.match((await run(f, 'drop')).note, /不适用/);
    assert.equal(f.writes('LeagueFight').length, 0);
    const legacy = defaultSettings(); delete legacy.league;
    assert.deepEqual(validateSettings(legacy, { partial: true }).league, { autoClimb: true, mode: 'off', startTime: '22:00' });
    const last = await readLeagueLast(f.client, await readLeagueInfo(f.client, config));
    assert.equal(last.id, lastId);
  });
  await test('主挂机入口在周日执行积分赛策略，走同一挑战服务', async () => {
    const { runLoop } = await import('../src/loop.mjs');
    const f = fixture({ rank: 45, afterRank: 63 });
    const client = Object.assign(new EventEmitter(), f.client);
    const settings = defaultSettings();
    settings.league = { mode: 'drop', startTime: '22:00' };
    settings.loop = { ...settings.loop, world: false, tasks: false, dailies: false, heroes: false };
    const reports = [];
    await runLoop(client, {}, { config, player, isEnabled: () => false, allowMutate: true,
      usageLedger: f.ledger, getSettings: () => settings, onRound: report => reports.push(report) });
    assert.equal(f.writes('LeagueFight').length, 1);
    assert.equal(leagueId(f.writes('LeagueFight')[0].playerId), lastId);
    assert.ok(reports[0].dailies.results.some(result => result.title === '跨服积分赛排名策略' && result.verdict === 'loss'));
  });
  await test('己方逐队战力按 ownFormations 顺序与 AllHero 汇总，不调用 LeagueOtherFormation 查自己', async () => {
    const f = fixture({
      order: [2, 1],
      teams: [form(1, [slot('A'), slot('C', 2)]), form(2, [slot('B'), slot('D', 2)])],
    });
    const state = await readLeagueInfo(f.client, config);
    const own = await readLeagueOwnPower(f.client, state);
    assert.deepEqual(own, [
      { index: 2, power: 75, heroes: ['B', 'D'] },
      { index: 1, power: 125, heroes: ['A', 'C'] },
    ]);
    assert.equal(f.state.requests.filter(([name]) => name === 'LeagueOtherFormationRequest').length, 0);
    const preview = await previewLeagueFight(f.client, config, player, enemyId);
    assert.deepEqual(preview.own, own);
    const otherIds = f.state.requests.filter(([name]) => name === 'LeagueOtherFormationRequest').map(([, body]) => leagueId(body.playerId));
    assert.deepEqual(otherIds, [enemyId]);
    await assert.rejects(readLeagueOwnPower(f.client, { ...state, teams: [form(1, [slot('A')]), form(2, [slot('MISSING')])] }), /战力/);
    await assert.rejects(readLeagueOwnPower(f.client, { ...state, teams: [form(1, [slot('A')]), form(2, [slot('A')])] }), /英雄/);
  });
  await test('跨服积分赛轮询异常按指数退避并节流同类报错，改设置或恢复后立即重置', async () => {
    const { runLoop, leagueRankErrorBackoffMs, formatLoopStep } = await import('../src/loop.mjs');
    assert.equal(leagueRankErrorBackoffMs(1, {}), 30_000);
    assert.equal(leagueRankErrorBackoffMs(2, {}), 60_000);
    assert.equal(leagueRankErrorBackoffMs(5, {}), 300_000);
    assert.equal(leagueRankErrorBackoffMs(1, { prompt: true }), 60_000);
    assert.equal(leagueRankErrorBackoffMs(2, { prompt: true }), 120_000);
    assert.equal(leagueRankErrorBackoffMs(3, { prompt: true }), 240_000);
    assert.equal(leagueRankErrorBackoffMs(4, { prompt: true }), 300_000);
    const realNow = Date.now;
    let fakeNow = sunday - 86_400_000;
    Date.now = () => fakeNow;
    try {
      const f = fixture({ now: fakeNow });
      const callTimes = [];
      let rejectMode = 'prompt';
      const baseRequest = f.client.request.bind(f.client);
      const client = Object.assign(new EventEmitter(), f.client, {
        get serverClockOffsetMs() { return 0; },
        async request(name, body) {
          if (name === 'LeagueInfoRequest') callTimes.push(fakeNow);
          if (name === 'LeagueOtherFormationRequest' && rejectMode) {
            if (rejectMode === 'prompt') throw Object.assign(Error('server prompt: opponent not found'), { prompt: true, request: name });
            throw Error('network glitch');
          }
          return baseRequest(name, body);
        },
      });
      const settings = defaultSettings();
      settings.league = { autoClimb: true, mode: 'off', startTime: '22:00' };
      settings.loop = { ...settings.loop, world: false, tasks: false, dailies: false, heroes: false };
      const steps = [];
      const stop = { aborted: false };
      let triggeredSettings = false;
      await runLoop(client, {}, {
        config, player, rounds: 0, everyMs: 3_600_000, allowMutate: true, stop,
        isEnabled: () => false, usageLedger: f.ledger, getSettings: () => settings,
        onStep: entry => { if (entry.title === '跨服积分赛排名策略') steps.push({ t: fakeNow, ...entry }); },
        sleep: async ms => {
          fakeNow += ms;
          if (!triggeredSettings && callTimes.length === 5) {
            triggeredSettings = true;
            rejectMode = 'other';
            client.emit('automationSettingsChanged');
          } else if (callTimes.length === 6) {
            rejectMode = '';
            f.state.tickets = 0;
          } else if (callTimes.length >= 7) {
            stop.aborted = true;
          }
        },
      });
      const base = sunday - 86_400_000;
      const gaps = callTimes.slice(1).map((t, i) => t - callTimes[i]);
      assert.deepEqual(gaps.slice(0, 4), [60_000, 120_000, 240_000, 300_000]);
      // 前 4 次为同错节流（0s 记录 1 次，60s/180s/420s 抑制，720s 满 10 分钟复报 1 次）
      assert.equal(steps.filter(s => s.error === 'server prompt: opponent not found').length, 2);
      assert.equal(steps[0].t - base, 0);
      assert.equal(steps[1].t - base, 720_000);
      // 触发设置变更后立刻重置退避并上报新错误，随后恢复成功输出等待状态
      assert.ok(steps.some(s => s.error === 'network glitch'));
      const waiting = steps.find(s => s.skipped && /挑战券不足/.test(s.reason));
      assert.ok(waiting);
      assert.equal(formatLoopStep(waiting).split('挑战券不足').length, 2);
    } finally {
      Date.now = realNow;
    }
  });
  await test('常规自动冲榜优先可胜的高分对手，只有低分可胜仍能得分，预计平局保留券', async () => {
    const options = defaultSettings().league;
    const go = f => runLeagueRankAutomation(f.client, config, player, { ...f, connected: f.enabled, getSettings: () => options });
    const weak = [display(20, ['E']), display(30, ['F'])];
    const f = fixture({ now: sunday - 86400000, scores: { [lastId]: { low: 2100, high: 0, unsigned: false } }, opponentTeams: { [lastId]: weak, [enemyId]: weak } });
    assert.equal((await go(f)).verdict, 'win');
    assert.equal(leagueId(f.writes('LeagueFight')[0].playerId), lastId);
    f.state.rivals = [enemyId];
    assert.equal((await go(f)).verdict, 'win');
    delete f.state.opponentTeams[enemyId];
    assert.match((await go(f)).note, /已检查 1 名对手.*保留 8 张/);
    f.state.rank = 1;
    assert.match((await go(f)).note, /第 1 名/);
    assert.equal(f.writes('LeagueFight').length, 2);
    assert.equal(f.writes('LeagueBuyPoint').length, 0);
    options.autoClimb = false;
    assert.equal(nextLeagueRankCheck(f.client, options, f.ledger), Infinity);
  });
  await test('常规冲榜休赛等待，周日专门目标优先，新旧账号可按需关闭冲榜', async () => {
    const f = fixture({ now: sunday - 3600000 });
    const options = { autoClimb: true, mode: 'drop', startTime: '22:00' };
    assert.ok(Math.abs(nextLeagueRankCheck(f.client, options, f.ledger) + f.client.serverClockOffsetMs - sunday) < 30);
    options.mode = 'off';
    f.state.now = sunday - 22 * 3600000;
    assert.ok(Math.abs(nextLeagueRankCheck(f.client, options, f.ledger) + f.client.serverClockOffsetMs - f.state.now - 6 * 3600000) < 30);
    const existing = defaultSettings(); delete existing.league.autoClimb;
    assert.equal(validateSettings(existing, { partial: true }).league.autoClimb, true);
    existing.league.autoClimb = false;
    assert.equal(validateSettings(existing).league.autoClimb, false);
  });
  await test('挑战页发布阵容、购券、周日策略入口以及有效内联脚本', () => {
    for (const id of ['league-editor', 'league-buy', 'league-start-time', 'league-opponents', 'league-reports-section']) assert(PAGE.includes('id="' + id + '"'));
    new vm.Script(PAGE.match(/<script>([\s\S]+)<\/script>/)[1]);
  });
  await test('HTTP 流程覆盖账号隔离、设置版本、并发单张购券和临时调序挑战', async () => {
    process.env.CW_DATA_DIR = directory;
    process.env.CW_CONFIG_PACK = path.join(directory, 'config.json');
    writeFileSync(process.env.CW_CONFIG_PACK, JSON.stringify(Object.entries(config.tables).map(([name, table], i) => [i, name, table])));
    const { saveStore } = await import('../src/accounts.mjs');
    const { createConsole } = await import('../src/server.mjs');
    saveStore({ activeId: 'league-a', accounts: ['league-a', 'league-b'].map(id => ({ id, label: id, url: 'ws://invalid.invalid', login: {} })) });
    const app = createConsole({ port: 0, protocol: {}, resourceUpdates: false });
    const root = await app.listen();
    async function api(route, body, who = 'league-a') {
      const res = await fetch(root + '/api/league' + route + '?account=' + who, body ? { method: 'POST', body: JSON.stringify(body) } : {});
      return { status: res.status, value: await res.json() };
    }
    try {
      const { value } = await api('');
      assert.deepEqual(value.settings, { autoClimb: true, mode: 'off', startTime: '22:00' });
      const payload = { confirm: true, mode: 'drop', startTime: '21:50', revision: value.revision, baseRevision: value.baseRevision };
      assert.equal((await api('/settings', payload)).status, 200);
      assert.equal((await api('/settings', payload)).status, 400);
      assert.deepEqual((await api('')).value.settings, { autoClimb: true, mode: 'drop', startTime: '21:50' });
      assert.equal((await api('', null, 'league-b')).value.settings.mode, 'off');
      const updated = (await api('')).value;
      assert.equal((await api('/settings', { ...payload, autoClimb: false, revision: updated.revision })).status, 200);
      assert.equal((await api('')).value.settings.autoClimb, false);
      assert.equal((await api('', null, 'league-b')).value.settings.autoClimb, true);
      const f = fixture({ swapEnemy: true });
      const session = app.sessions.get('league-a');
      session.player = player;
      session.client = Object.assign(new EventEmitter(), f.client, { stop() {} });
      assert.equal((await api('')).value.tickets, 10);
      const editor = (await api('/editor')).value;
      assert.deepEqual(editor.pets[0], { id: petId, name: '声波海豚', quality: '蓝', level: 2, star: 1 });
      assert.deepEqual(editor.board, { minX: 1, maxX: 4, minY: 1, maxY: 2 });
      assert.equal((await api('/ticket', { confirm: true, count: 2, token: randomUUID(), price: 50 })).status, 400);
      assert.equal(f.writes('LeagueBuyPoint').length, 0);
      const buyPayload = { confirm: true, token: randomUUID(), price: 50 };
      const buys = await Promise.all([api('/ticket', buyPayload), api('/ticket', buyPayload)]);
      assert.ok(buys.every(res => res.status === 200 && res.value.tickets === 11), JSON.stringify(buys));
      assert.equal(f.writes('LeagueBuyPoint').length, 1);
      const preview = await api('/preview', { target: enemyId });
      assert.ok(preview.value.quote, JSON.stringify(preview));
      assert.equal((await api('/fight', { confirm: true, token: randomUUID(), target: enemyId, quote: preview.value.quote })).value.verdict, 'draw');
      assert.deepEqual(f.writes('LeagueFormationSequence').map(r => r.index), [[2, 1], [1, 2]]);
      assert.equal((await api('/reports')).value.length, 1);
    } finally { await app.close(); }
  });
  console.log('积分赛专项 ' + testCount + '/' + testCount + ' 通过');
} finally { rmSync(directory, { recursive: true, force: true }); }
