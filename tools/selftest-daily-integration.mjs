// Three passes on synthetic game state. The actual installed protocol is used
// for alliance item/ID decoding; no sockets, user data or real charges.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'daily-integration-'));
process.env.CW_DATA_DIR = root;
const { guildMutualFixture } = await import('./fixtures/guild-mutual.mjs');
const { runDailyMode } = await import('../src/daily-mode.mjs');
const { rewardSchedule } = await import('../src/reward-schedule.mjs');
const { createUsageLedger, defaultSettings } = await import('../src/automation-settings.mjs');
const { createChallengeRun } = await import('../src/challenge-automation.mjs');
try {
  const { client, config, protocol, state, player } = guildMutualFixture();
  state.autoReturn = true;
  state.askUsed = 3;
  player.mainlineStage = 1;
  player.vip = { vipLevel: 1 };
  const settings = defaultSettings();
  settings.dailies.claimDailyChest = settings.dailies.claimWeeklyChest = false;
  const before = structuredClone(settings);
  config.tables.ModuleOpenCfg.data.push(
    { moduleId: '世界', playerLevel: 16 },
    { moduleId: '联盟情报', playerLevel: 18 },
  );
  for (const [name, data] of Object.entries({
    StageCfg: [{ stage: 1, playerLevel: 1 }],
    WorldPirateCfg: [{ type: 1, level: 5, season: 2, showName: '先锋' }],
    PirateParamCfg: [{ paramName: '每日野怪扫荡次数', paramValue: 10 }],
    VipLevelCfg: [{ level: 1, effects: [] }],
    CargoUnlockCfg: [{ index: 1, playerLevel: 9 }],
    WorldParamCfg: [{ paramName: '情报事件消耗汽油', paramValue: 500 }],
  }))
    config.tables[name] = { data };
  const events = [2, 1, 1, 1].map((status, i) => ({
    uid: String(230 + i),
    eventId: 23,
    createTime: 50,
    state: status,
    gridIdx: 500 + i,
    pirate: { type: 1, level: 1 },
  }));
  const fleets = [1, 2, 3].map((n) => ({
    buildingId: n + '远征船',
    durability: 100,
    maxDura: 100,
    state: 1,
    curGridIdx: 0,
    treasureLootUid: 0,
  }));
  const buildings = fleets.map(({ buildingId }) => ({
    buildingId,
    level: 1,
    fleet: { formation: { heroPositions: [{ heroId: '船长' }] } },
  }));
  let challenged = 0,
    sweeps = 3,
    dispatched = 0;
  const rewardIds = new Set();
  const read = client.request,
    send = client.sendWatch;
  const dailyResetTime = Math.floor(Date.now() / 1000) + 1200;
  const response = () => ({
    dailyResetTime,
    dailyTask: [
      [1003, challenged, 1],
      [1010, sweeps, 5],
      [1011, 3, 5],
      [1013, state.writes.filter((r) => r.name === 'GuildAidHelpRequest').length, 1],
      [1014, state.askUsed, 5],
    ].map(([id, progress, targetProgress]) => ({ id, progress, targetProgress, rewardClaimed: rewardIds.has(id) })),
  });
  client.request = async (n, b, r) => {
    if (n === 'DailyTaskInfoRequest') return response();
    if (n === 'ChallengeStageRequest') {
      challenged++;
      return { initialData: { mainlineStage: 1 }, stats: { isLeftWin: false } };
    }
    if (n === 'DrawDailyTaskRewardRequest') {
      assert(!rewardIds.has(b.id));
      rewardIds.add(b.id);
      return { reward: { asset: [{ id: '木材', num: 1 }] } };
    }
    if (n === 'AllPirateRequest') return { pirates: [{ type: 1, level: 5, uid: 1, cityId: 1 }], sweepTimes: sweeps };
    if (n === 'PirateKillRecordRequest') return { records: [{ type: 1, maxKilledLevel: 5 }] };
    if (n === 'MonthCardRequest') return { cardItem: [] };
    if (n === 'PirateSweepRequest') {
      sweeps++;
      return { reward: { asset: [{ id: '木材', num: 1 }] } };
    }
    if (n === 'WeekInfoRequest') return { activityTime: [] };
    if (n === 'CargoShipsRequest') return { ship: [] };
    if (n === 'OnWaterRequest') return { workerOrder: [], building: buildings };
    if (n === 'UniteWorldsPlanRequest') return { worldIds: [] };
    if (n === 'RadarInfoRequest') return { radarInfo: { events: structuredClone(events) } };
    if (n === 'MyFleetsRequest') return { fleets: structuredClone(fleets) };
    if (n === 'AllItemRequest')
      return {
        items: [
          { itemId: '汽油', num: 5000 },
          ...Object.entries(state.stock).map(([itemId, num]) => ({ itemId, num })),
        ],
      };
    return read(n, b, r);
  };
  client.sendWatch = async (n, b) => {
    if (n === 'RadarSendFleetsRequest') {
      dispatched++;
      const e = events.find((e) => e.state === 1);
      e.state = 2;
      Object.assign(
        fleets.find((f) => f.buildingId === b.fleetBuildingIds[0]),
        { state: 2, targetGridIdx: e.gridIdx },
      );
      return;
    }
    return send(n, b);
  };
  const results = [],
    ledger = createUsageLedger('daily-check');
  const scheduler = rewardSchedule(client);
  const options = {
    getSettings: () => settings,
    enabled: () => true,
    ledger,
    scheduler,
    challengeOptions: { state: createChallengeRun(), player, wait: async () => {} },
    canUseFleet: () => true,
    canDispatch: () => true,
    report: (row) => results.push(row),
  };
  for (let pass = 0; pass < 3; pass++) await runDailyMode(client, protocol, config, player, options);
  assert.deepEqual(
    results.filter((e) => e.error),
    [],
  );
  assert.equal(challenged, 1, '战败后已计入每日进度，不再挑战');
  assert.equal(sweeps, 5, '只用两次免费扫荡');
  assert.equal(dispatched, 1, '3 件完成 + 1 在途，只派 1 队');
  assert.equal(state.askUsed, 5, '求助从 3 补到 5');
  assert.equal(state.writes.filter((r) => r.name === 'GuildAidHelpRequest').length, 1);
  assert.deepEqual([...rewardIds].sort(), [1003, 1010, 1013, 1014]);
  assert.deepEqual(settings, before);
  console.log('通过：三轮日常整合，战斗、海盗、情报在途、互刷、达标补领和无重复操作');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
