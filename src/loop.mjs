import { militaryHold, withAutomaticTasks } from './military-reservations.mjs';
import {checkFleetSettlement} from './fleet-settlement.mjs';
import { runMilitaryRace } from './military-race.mjs';
import { militaryRewards, riverActivity, edictPassActivity, compassActivity, beautyActivity } from './seasonal-activities.mjs';
import { claimComicDrama, claimTournamentDaily, openSeasonChests } from './side-rewards.mjs';
import { merchantActivity } from './merchant-activity.mjs';
import { runAllianceAutomation } from './alliance-automation.mjs';
import { serviceGuildShips, watchGuildShipPushes } from './guild-ships.mjs';
import { serviceGuildForts } from './guild-forts.mjs';
import { runSiliconMining, watchSiliconMining, siliconInterval } from './silicon-mining.mjs';
import { runHeroRaidAutomation } from './hero-raid-automation.mjs';
import { homelandEnabled, runHomelandAutomation } from './homeland.mjs';
import { merchantMonitorSeconds, watchMerchant } from './merchant-monitor.mjs';
import {runPirateSweeps} from './pirate-sweeps.mjs';
import {claimGuildTitleReward} from './guild-title-rewards.mjs';
import {runWorldBoss,claimWorldBossDamage} from './world-boss.mjs';
import { bindBossPresetFleets, bossPresetPending, bossPresetStatus, nextBossPresetCheck, tickBossPreset } from './world-boss-preset.mjs';
import { claimOpenRank, claimFestivalActive, claimReportRewards, claimLeagueCollect, claimLeaguePass, claimWeekSupply } from './missing-rewards.mjs';
import { dispatchOrder, reserveDispatch, dispatchReservationReason, bridgeFleetReservations, legacyFleetReservationReason } from './fleet-availability.mjs';
import { runAllianceRadar } from './alliance-radar.mjs';
import { claimVipDaily, claimLimitedFree, claimWeekHeroStar, claimLinkageFree, recruitWithSkipAds } from './extra-free-rewards.mjs';
import { collectAntiqueFloaters } from './antique-floaters.mjs';
// 自动循环：每轮依次跑 任务领取 → 日常（含任务奖励与活跃度宝箱） → 海面（收成品/竣工/建造/交单/排产/升级）。
//
// 循环是显式开的：必须同时给 --loop 与 --yes，且每轮都是「先只读探测，再算计划，再执行」，
// 所以第二轮起没有可做的事时计划自然为空，不会重复发同样的请求。
// 被服务端拒过的具体动作记在 rejected 里跨轮传递（runTasks / runWorld 各自维护）。

import { claimCollection, collectFloaters } from './collections.mjs';
import { serviceCargo } from './cargo.mjs';
import { serviceBoats } from './boats.mjs';
import { sweepTrials } from './trials.mjs';
import { claimGuildWelfare } from './guild.mjs';
import { claimWorldOnlineReward } from './world-online-rewards.mjs';
import { runWorldOnlineDoubleReward } from './world-online-double-rewards.mjs';
import { runExtraTrialSweeps } from './trial-sweeps.mjs';
import { fishOnce } from './fishing.mjs';
import { upgradeFishingOnce } from './fishing-upgrade.mjs';
import { serviceHeroRecruitRewards } from './hero-recruit-rewards.mjs';
import { serviceAntiqueRecruit } from './antique-recruit.mjs';
import { claimAdShop, beginAdRound } from './ad-shop.mjs';
import { claimAfkAd, claimAdSpeedUps } from './ad-rewards.mjs';
import { rewardSchedule } from './reward-schedule.mjs';
import { claimOnlineWelfare, scheduleOnlineWelfare } from './online-welfare.mjs';
import { normalize } from './worlds.mjs';
import { surveyTasks, runTasks } from './tasks.mjs';
import { surveyDailies, runDailies } from './dailies.mjs';
import { surveyWorld, planWorld, runWorldRound, displayBuilding, watchResidentRefreshes } from './world.mjs';
import { createFactorySchedule } from './factory-schedule.mjs';
import { createLoopScheduler } from './loop-scheduler.mjs';
import { leagueOpenReason, leagueNow } from './league-state.mjs';
import { nextLeagueRankCheck, runLeagueRankAutomation } from './league-sunday.mjs';
import { arenaRushWindow, arenaStrategy, closeArenaRush, runArenaRush } from './arena-rush.mjs';
import { createActionGuard, nativePreferenceEnabled, needsCargoDemand, exactAutomationId } from './automation-policy.mjs';
import { surveyBaseAutomation, planBaseAutomation, observeBaseAutomationPlan, runBaseAutomation, baseDemands } from './base-automation.mjs';
import { hasBaseWork } from './automation-settings.mjs';
import { treasureAutomationEnabled, runTreasureLoot } from './treasure-loot.mjs';
import { nextTreasureRefreshAt } from './treasure-refresh.mjs';
import {watchTreasureTravel,matchesFollowDeparture} from './treasure-follow.mjs';
import {watchFleetMaintenance,fleetMaintenanceEnabled,fleetMaintenanceInterval,runFleetMaintenance} from './fleet-maintenance.mjs';
import { cityWarEnabled, cityWarReservedFleets, refreshCityWarReservations, runCityWar } from './city-war.mjs';
import { fleetStationEnabled, runFleetStations } from './fleet-station.mjs';
import { runWorldFields, worldFieldsPending } from './world-fields.mjs';
import { forgeEnabled, runEquipmentForge } from './equipment-forge.mjs';
import { antiqueEnabled, runAntiqueUpgrade } from './antique-upgrade.mjs';
import { planHeroes, runHeroPlan } from './heroes.mjs';
import { serviceGuildOrders } from './guild-orders.mjs';
import { serviceRadar } from './radar.mjs';
import { serviceEquipmentCrafting } from './equipment-automation.mjs';
import { serviceMuseum } from './museum.mjs';
import { servicePetBreeding } from './pet-breeding.mjs';
import { serviceGuildAid } from './guild-aid.mjs';
import { serviceHeroGrowth, serviceStageAuto } from './progress-automation.mjs';
import { createChallengeRun, runChallengeRound } from './challenge-automation.mjs';
import { serviceTreasureLoot } from './treasure-loot.mjs';
import { claimFestivalRewards, claimWeeklyRewards, claimVipDaily as claimLegacyVipDaily, festivalRewardKeys, weeklyRewardKeys } from './free-rewards.mjs';
import { claimOpenRanks } from './pirate-board.mjs';
import { claimExtraRewards, extraRewardKeys } from './extra-rewards.mjs';

import { setTimeout as pause } from 'node:timers/promises';
import { runDailyMode } from './daily-mode.mjs';
import { withSmartMuseum } from './daily-goals.mjs';
import { claimRewards, claimOrderProgress } from './claim-rewards.mjs';
import { claimWeekly, runLinkage, weekSchedule, readWeekOrder, runAutomaticWeekOrder } from './activities.mjs';
import { automationTasks, dailyTaskKey, defaultFishingGoldReserve, defaultCompassSpinCount, worldTaskKey } from './automation.mjs';
import { activityTimeTasks, isActivityTaskAvailable, nextActivityBoundary } from './activity-availability.mjs';

const defaultSleep = (ms, signal) => pause(ms, undefined, { signal });
const dailyActionKeys = {
  1002: ['freeRecruit', 'ticketRecruit'], 1005: ['arena'], 1006: ['freeGold', 'paidGold'],
  1007: ['shop'], 1010: ['pirate'],
};
const LEAGUE_RETRY_MS = 15_000;
const LEAGUE_ERROR_BACKOFF_CAP_MS = 300_000;
const LEAGUE_ERROR_LOG_THROTTLE_MS = 600_000;
export function leagueRankErrorBackoffMs(failCount, error) {
  const step = Math.max(1, failCount + (error?.prompt ? 1 : 0));
  return Math.min(LEAGUE_ERROR_BACKOFF_CAP_MS, LEAGUE_RETRY_MS * 2 ** Math.min(step, 5));
}

export async function runLoop(client, protocol, {
  config = null,
  refreshConfig = null,
  player = null,
  adChannel = {},
  rounds = 1,
  everyMs = 60_000,
  allowMutate = false,
  allowPaid = false,
  allowSpeedUp = false,
  allowReroll = false,
  sleep = defaultSleep,
  stop = { aborted: false },
  isEnabled,
  getFishingGoldReserve = () => defaultFishingGoldReserve,
  getCompassSpinCount = () => defaultCompassSpinCount,
  isStageBusy = () => false,
  isTrialBusy = () => false, isPirateBusy = () => false,
  challengeRun = createChallengeRun(),
  getSettings: readSettings = () => null, getMilitarySettings = readSettings, getLeagueSettings = () => readSettings()?.league, onFishBookComplete, onBossCoreUpgrade,
  usageLedger = null,
  getEveryMs = () => everyMs,
  schedule = work => work(),
  onRound,
  onStep,
  onMaintenance, onGuildLeaderCheckpoint, mutualBusy,
} = {}) {
  if (!allowMutate) throw new Error('循环会持续改变账号状态，需要 --yes');
  const getSettings = () => isEnabled?.('dailyMode') ? withSmartMuseum(readSettings()) : readSettings();
  const rejected = { tasks: new Set(), world: new Set() };
  const history = [];
  const rewards = isEnabled ? rewardSchedule(client) : null;
  bindBossPresetFleets(client, usageLedger, player);
  bridgeFleetReservations(client, getSettings, usageLedger, exactAutomationId(player?.worldId));
  let bossPresetAt = 0;
  const bossPresetNext = () => usageLedger ? nextBossPresetCheck(client, player, getSettings()?.worldBoss, usageLedger, bossPresetAt) : Infinity;
  if (usageLedger) watchResidentRefreshes(client, usageLedger, player);
  let lastRecruitWait;
  const dailyWaitReasons = new Map();
  const serviceWait = new Map();
  let lastFishWait;
  let lastFishUpgradeWait;
  let lastGuildWait;
  let merchantRoundSeconds = 0;
  const antiqueWait = new Map();
  let residentWait = new Map();
  let treasureAt = 0, treasureRefreshAt = 0, treasureVersion = 0;
  const treasureNext = () => {
    const settings = getSettings();
    const detailed = treasureAutomationEnabled(settings);
    const timed = settings?.treasure?.refreshWindowEnabled && (detailed || !settings.treasure.enabled && isEnabled?.('treasureLoot'));
    const refresh = timed ? treasureRefreshAt * 1000 - (client.serverClockOffsetMs || 0) : Infinity;
    return Math.min(detailed ? treasureAt : Infinity, refresh);
  };
  const scheduleTreasureRefresh = () => {
    treasureRefreshAt = nextTreasureRefreshAt((Date.now() + (client.serverClockOffsetMs || 0)) / 1000);
  };
  let lastTreasureNotes = '';
  let radarAt=0;
  let siliconAt = 0, siliconPreference = null, siliconExclusive = false, extendedAt = 0, extendedPreference = null;
  let cityWarState = null, cityWarPreference = null, forgePreference = null, antiquePreference = null, cityFuelCeiling = null;
  const warExclusiveActive = () => {
    const p = getSettings()?.cityWar;
    if (!p?.enabled || !p.exclusiveDuringWar) return false;
    const now = (Date.now() + (client.serverClockOffsetMs || 0)) / 1000;
    return Boolean(cityWarState && !cityWarState.reason && cityWarState.startTime <= now && now < cityWarState.endTime);
  };
  const siliconNext = () => {
    const exclusive = warExclusiveActive();
    if (!exclusive && !getSettings()?.silicon?.enabled) return Infinity;
    return siliconPreference === getSettings()?.silicon && siliconExclusive === exclusive ? siliconAt : 0;
  };
  const extendedEnabled = () => getSettings()?.alliance?.enabled || getSettings()?.heroRaid?.enabled;
  const extendedNext = () => extendedEnabled() ? (extendedPreference === getSettings() ? extendedAt : 0) : Infinity;
  let homelandAt = 0, homelandPreference = null;
  const homelandNext = () => homelandEnabled(getSettings())
    ? (homelandPreference === getSettings().homeland ? homelandAt : 0) : Infinity;
  let cityWarAt = 0, forgeAt = 0, antiqueAt = 0, lastCityWarNotes = '', lastForgeNotes = '', lastAntiqueNotes = '';
  let doubleRewardAt = 0, doubleRewardVersion = 0;
  const doubleRewardActive = () => Boolean(isEnabled && !stop.aborted && client.connected && getSettings()?.cityWar?.rewardDouble);
  const doubleRewardNext = () => doubleRewardActive() ? doubleRewardAt : Infinity;
  let fleetStationAt = 0, stationPreference = null;
  let fieldsAt = 0, fieldPreference = null, lastFields = '', lastStation = '';
  let fieldPending = worldFieldsPending(player, usageLedger);
  const fieldsNext = () => (!getSettings()?.worldFields?.enabled && !fieldPending) || warExclusiveActive()
    ? Infinity : fieldPreference === getSettings()?.worldFields ? fieldsAt - (client.serverClockOffsetMs || 0) : 0;
  const stationNext = () => !fleetStationEnabled(getSettings()) || warExclusiveActive() ? Infinity
    : stationPreference === getSettings()?.fleetStation ? fleetStationAt : 0;
  // rounds <= 0 表示一直跑，靠 stop.aborted（Ctrl-C 或网页停止按钮）退出。
  const total = rounds > 0 ? rounds : Infinity;
  const travel=watchTreasureTravel(client);
  const merchantMonitor = watchMerchant(client);
  const merchantIdentity = JSON.stringify([player?.playerId, player?.worldId, player?.guildId]);
  const merchantActive = () => Boolean(isEnabled && !stop.aborted && client.connected !== false
    && JSON.stringify([player?.playerId, player?.worldId, player?.guildId]) === merchantIdentity
    && isActivityTaskAvailable('merchantTrade', client) && nativePreferenceEnabled(getSettings(), 'merchantTrade')
    && isEnabled('merchantTrade'));
  const merchantNow = () => Math.floor((Date.now() + (client.serverClockOffsetMs || 0)) / 1000);
  let merchantRunAfter = 0;
  const merchantNext = () => merchantActive()
    ? Math.max(merchantRunAfter, merchantMonitor.nextCheckAt * 1000 - (client.serverClockOffsetMs || 0)) : Infinity;
  const scheduler = createLoopScheduler({ client, stop, sleep,
    schedule: work => schedule(() => withAutomaticTasks(client, getMilitarySettings, work)) });
  let militaryAt=0;
  const militaryActive=()=>Boolean(isEnabled && allowMutate && usageLedger && scheduler.active()
    && getSettings()?.military?.enabled && getSettings().loop.dailies && getSettings().dailies.enabled);
  const militaryNext=()=>militaryActive()?militaryAt:Infinity;
  let arenaRushAt = 0, arenaClosedDay = null;
  let leagueAt = 0, leagueVersion = 0, leagueLastNote;
  let leagueFailCount = 0, leagueLastError = null, leagueLastErrorAt = 0;
  const resetLeagueBackoff = () => {
    leagueAt = 0; leagueVersion++; leagueFailCount = 0; leagueLastError = null; leagueLastErrorAt = 0;
  };
  const leagueConnected = () => Boolean(allowMutate && isEnabled && usageLedger && scheduler.active());
  const welfareActive = () => Boolean(usageLedger && scheduler.active() && isEnabled?.('onlineWelfare')
    && nativePreferenceEnabled(getSettings(), 'onlineWelfare'));
  const welfareNext = () => {
    if (!welfareActive()) return Infinity;
    const due = rewards.nextCheck('onlineWelfare');
    return due ? due * 1000 - (client.serverClockOffsetMs ?? 0) : 0;
  };
  scheduler.listen(client, 'onlineWelfareChanged', scheduler.wake);
  const leagueNext = () => {
    if (!leagueConnected() || leagueOpenReason(config, player, leagueNow(client))) return Infinity;
    return leagueAt > Date.now() ? leagueAt : nextLeagueRankCheck(client, getLeagueSettings(), usageLedger);
  };
  const dailyArenaEnabled = () => isEnabled?.('arena') === true;
  const arenaMode = serverNow => arenaStrategy(getSettings(), serverNow, dailyArenaEnabled());
  const arenaActive = () => Boolean(isEnabled && allowMutate && usageLedger && scheduler.active()
    && arenaMode(Date.now() + (client.serverClockOffsetMs || 0)) !== 'off');
  const arenaNext = () => {
    if (!arenaActive()) return Infinity;
    const offset = client.serverClockOffsetMs || 0;
    const serverNow = Date.now() + offset;
    const { day, start, lock } = arenaRushWindow(serverNow);
    const mode = arenaMode(serverNow);
    if (mode === 'reserve') return start - offset;
    if (mode === 'closed') return getSettings()?.arena?.rush && arenaClosedDay !== day
      ? Math.max(arenaRushAt, lock - offset) : day + 86_400_000 - offset;
    return arenaRushAt;
  };
  const wakeTreasure = () => {
    treasureAt = 0; treasureRefreshAt = 0; treasureVersion++;
    scheduler.wake();
  };
  let activityVersion = 0;
  // 海商王走商已有独立时钟，由 merchantNext 接续，不重复提前消耗主轮。
  const activityConfigured = key => key !== 'merchantTrade' && nativePreferenceEnabled(getSettings(), key) && (!isEnabled || isEnabled(key));
  const wakeActivities = () => {
    if (!activityTimeTasks.some(activityConfigured)) return;
    activityVersion++;
    scheduler.wake();
  };
  scheduler.listen(client, 'message', ({ name, body }) => {
    if (name === 'SCAllActivity' || name === 'SCServerTimeChanged') wakeActivities();
    if ((name === 'SCServerTimeChanged' || name === 'SCDailyTaskReset') && welfareActive()) scheduler.wake();
    const arenaTicketsChanged = name === 'SCUpdateResource' && body?.list?.some(row => row.res === 5)
      || name === 'SCResourceRecovery' && body?.res?.some(row => row.res === 5);
    if (arenaTicketsChanged && arenaActive() && ['daily', 'overflow'].includes(arenaMode(Date.now() + (client.serverClockOffsetMs || 0)))) {
      arenaRushAt = 0;
      scheduler.wake();
    }
    if (name === 'SCServerTimeChanged') {
      if (arenaActive()) { arenaRushAt = 0; scheduler.wake(); }
      const league = getLeagueSettings();
      if (leagueConnected() && league && (league.autoClimb || league.mode !== 'off')) { resetLeagueBackoff(); scheduler.wake(); }
    }
    if ((name === 'SCTreasureLootRefresh' || name === 'SCServerTimeChanged') && getSettings()?.treasure?.refreshWindowEnabled) wakeTreasure();
    if (doubleRewardActive() && ['SCGuildMemberTitleChange', 'SCServerTimeChanged', 'SCLeaveGuild', 'SCJoinGuild'].includes(name)) {
      doubleRewardAt = 0; doubleRewardVersion++; scheduler.wake();
    }
  });
  const factorySchedule = createFactorySchedule(client, {
    getSettings, getConfig: () => config,
    isEnabled: key => !stop.aborted && client.connected !== false && nativePreferenceEnabled(getSettings(), key) && (!isEnabled || isEnabled(key)),
    onWake: scheduler.wake,
  });
  scheduler.addCleanup(() => factorySchedule.dispose());
  let maintenanceAt=0,maintenanceVersion=0;
  let siliconVersion = 0, dispatchSettingsPending = false;
  scheduler.addCleanup(watchSiliconMining(client).subscribe(() => {
    if (stop.aborted || (!getSettings()?.silicon?.enabled && !warExclusiveActive() && !bossPresetPending(usageLedger, player))) return;
    if (bossPresetPending(usageLedger, player)) bossPresetAt = 0;
    siliconAt = 0; siliconVersion++; scheduler.wake();
  }));
  const settingsWake = () => { militaryAt=0; if(militaryActive()) scheduler.wake(); bossPresetAt = 0; siliconAt = 0; extendedAt = 0; homelandAt = 0; arenaRushAt = 0; resetLeagueBackoff(); if (arenaActive() || leagueConnected()) scheduler.wake(); siliconVersion++; dispatchSettingsPending = true;
    doubleRewardAt = 0; doubleRewardVersion++;
    rewards?.clearTask('guildShip'); rewards?.clearTask('guildFort'); wakeActivities(); wakeTreasure(); };
  const extendedPush = ({ name }) => {
    if (['SCResFieldCampaignEnd','SCResFieldInfo','SCCityWarTime','SCWarDeclaration','SCJoinGuild','SCLeaveGuild','SCServerTimeChanged'].includes(name) &&
        (getSettings()?.worldFields?.enabled || fieldPending)) { fieldsAt = 0; scheduler.wake(); }
    if (/^SCGuildShip|^SCFort|^SCHeroRaid/.test(name) || ['SCAllActivity','SCGuildOrder','SCNewGuildAidAsk','SCGuildAidHelp','SCGuildAidRemove','SCNewGuildWelfarePack'].includes(name)) {
      extendedAt = 0; scheduler.wake();
    }
  };
  scheduler.listen(client, 'automationSettingsChanged', settingsWake);
  scheduler.listen(client, 'message', extendedPush);
  watchGuildShipPushes(client, rewards);
  scheduler.addCleanup(travel.subscribe(fleet=>{
    const preferences=getSettings()?.treasure;
    if(stop.aborted||!client.connected||!treasureAutomationEnabled(getSettings())||!matchesFollowDeparture(fleet,preferences,exactAutomationId(player?.playerId),travel.current()))return;
    wakeTreasure();
  }));
  scheduler.addCleanup(watchFleetMaintenance(client).subscribe(()=>{
    if(stop.aborted||!client.connected||!fleetMaintenanceEnabled(getSettings()))return;
    maintenanceAt=0;maintenanceVersion++;scheduler.wake();
  }));
  scheduler.addCleanup(merchantMonitor.subscribe(() => {
    if (!merchantActive()) return;
    scheduler.wake();
  }));
  scheduler.addCleanup(() => watchFleetMaintenance(client).hold([]));
  try{
  for (let round = 1; round <= total; round += 1) {
    if (!scheduler.active()) break;
    // 配置对象和配套地图均为不可变版本快照；只在下一轮开始时采用新发布。
    if (refreshConfig) config = refreshConfig();
    const roundStartedMs = Date.now();
    const roundActivityVersion = activityVersion;
    let mainRoundFinished = false;
    const empty = () => ({ planned: 0, results: [] });
    const summary = { round, startedAt: Math.floor(Date.now() / 1000), tasks: empty(), dailies: empty(), world: empty() };
    const settings = getSettings();
    const enabled = key => !stop.aborted && isActivityTaskAvailable(key, client) && nativePreferenceEnabled(getSettings(), key) && (!isEnabled || (isEnabled(key) && rewards.due(key)));
    const daily = () => !!isEnabled && enabled('dailyMode') && getSettings()?.dailyMode?.enabled;
    const dailyAd = key => daily() && getSettings().dailyMode[key] === true && rewards.due(key);
    const adEnabled = key => enabled(key) || dailyAd(key);
    const adKey = key => daily() && getSettings().dailyMode[key] ? 'dailyMode.' + key : key;
    const afkEnabled = () => enabled('afk') || dailyAd('afkAd');
    const guard = createActionGuard(client, getSettings, usageLedger, { player, enabled: () => !stop.aborted && client.connected });
    const usage = () => usageLedger?.snapshot() ?? { counters: {} };
    let museumAt = Infinity, museumWaiting = false;
    let extraDemand = [];
    let diveCompleted = false;
    const groupEnabled = group => automationTasks.some(task => task.group === group && enabled(task.key));
    const stepLog = phase => entry => {
      const key=entry.taskKey||entry.key||entry.step?.setting||(entry.step?.kind?worldTaskKey(entry.step.kind):null);
      if (entry.skipped && entry.reason) {
        const waitKey = phase + ':' + (key || entry.id || entry.title || entry.label || 'unknown');
        if (dailyWaitReasons.get(waitKey) === entry.reason) return;
        dailyWaitReasons.set(waitKey, entry.reason);
      } else if (key) {
        dailyWaitReasons.delete(phase + ':' + key);
      }
      if(key){rewards?.observe(key,entry.reason||entry.error||entry.note||(entry.ok?'执行成功 · '+(entry.title||entry.label||'本次动作'):entry.title||entry.label||'已检查'),entry.status==='unknown'||entry.status==='pending'?'pending':entry.skipped?'waiting':entry.ok?'ok':'error');rewards?.expect(key,rewards.now()+Math.ceil(getEveryMs()/1000));}
      onStep?.({ round, phase, ...entry,taskKey:key||entry.taskKey });
    };
    async function observed(keys,work){
      const active=keys.filter(enabled),before=new Map(active.map(k=>[k,rewards?.status(k)]));
      try {const value=await work();for(const key of active){if(rewards?.status(key)===before.get(key))rewards?.observe(key,'已检查，当前没有新增可执行动作');rewards?.expect(key,rewards.now()+Math.ceil(getEveryMs()/1000));}return value;}
      catch(error){for(const key of active)rewards?.observe(key,error.message,'error');throw error;}
    }
    let afkDeadline;
    const rememberDeadline = time => { afkDeadline = time; };
    const logReward = (entry, category = '领奖') => stepLog('tasks')({ title: entry.label, ...entry, taskKey:entry.taskKey||entry.key, category });
    async function checkOnlineWelfare() {
      if (welfareNext() > Date.now()) return;
      const taskKey = 'onlineWelfare';
      let entry;
      try {
        entry = await claimOnlineWelfare(client, config, { player, ledger: usageLedger, enabled: welfareActive });
      } catch (error) {
        entry = { label: '在线福利', ok: false, error: error.message, checkAt: rewards.now() + 60 };
      }
      summary.tasks.results.push({ ...entry, taskKey });
      if (entry.ok) summary.tasks.planned++;
      logReward({ ...entry, taskKey }, '活动');
      scheduleOnlineWelfare(rewards, entry);
    }
    async function checkDoubleReward() {
      if (!doubleRewardActive() || doubleRewardNext() > Date.now()) return;
      const taskKey = 'cityWar.rewardDouble', code = getSettings().cityWar.rewardCode, version = doubleRewardVersion;
      let next = Date.now() + 15_000;
      try {
        rewards?.clear(taskKey);
        const entry = await runWorldOnlineDoubleReward(client, protocol, config, player, { ledger: usageLedger, code, scheduler: rewards,
          enabled: () => version === doubleRewardVersion && doubleRewardActive() && getSettings()?.cityWar?.rewardCode === code });
        const deadline = rewards?.nextCheck(taskKey);
        next = typeof deadline === 'number' ? deadline * 1000 - (client.serverClockOffsetMs || 0) : Date.now() + 15_000;
        summary.tasks.results.push(entry);
        if (!entry.skipped) summary.tasks.planned++;
        logReward({ ...entry, taskKey }, '联盟/城战');
      } catch (error) { phaseFailure('tasks', '城战奖励加倍', error); }
      finally { doubleRewardAt = version === doubleRewardVersion ? Math.max(Date.now() + 1000, next) : 0; }
    }
    const arenaManaged = () => arenaActive() || getSettings()?.arena?.rush;
    const allowDaily = (id, action) => !militaryHold(client, action.request, action.body) && !(id === 1005 && arenaManaged())
      && !(getSettings() && action.request === 'ClickGoldRequest' && !action.body.free) && enabled(dailyTaskKey(id, action));
    async function checkMilitary() {
      if (militaryNext()>Date.now()) return;
      let delay = 30000;
      try {
        const advanced = await runMilitaryRace(client,protocol,config,{player,settings:getSettings,enabled:militaryActive,
          ledger:usageLedger,label:'军备追分',report:serviceReport('dailies','军备竞赛')});
        if (advanced) delay=1000;
      } catch(error) { phaseFailure('dailies','军备竞赛',error); }
      militaryAt=Date.now()+delay;
    }
    async function checkArenaRush() {
      if (arenaNext() > Date.now()) return;
      const offset = client.serverClockOffsetMs || 0;
      const serverNow = Date.now() + offset;
      const mode = arenaMode(serverNow);
      const window = arenaRushWindow(serverNow);
      const title = mode === 'overflow' ? '竞技场满券腾位' : mode === 'daily' ? '竞技场日常挑战' : '竞技场结算冲榜';
      let interval = mode === 'daily' || mode === 'overflow' ? 60_000 : 20_000;
      try {
        const { day, lock } = window;
        if (serverNow >= lock) {
          const final = await closeArenaRush(client, protocol, { ledger: usageLedger, day });
          arenaClosedDay = day;
          if (final) stepLog('dailies')({ title: '竞技场锁榜', taskKey: 'arena.rush', ok: true,
            note: '锁榜读取第 ' + final.rank + ' 名，起始第 ' + final.beforeRank + ' 名，已确认用券 ' + final.spent + ' 张' + (final.pending ? '，仍有场次待确认' : '') });
          return;
        }
        const result = await runArenaRush(client, protocol, { ledger: usageLedger, getSettings, dailyEnabled: dailyArenaEnabled,
          config, enabled: arenaActive });
        const entry = { id: 1005, title, taskKey: mode === 'daily' ? 'arena' : 'arena.rush', ...result };
        summary.dailies.results.push(entry);
        if (result.ok) { summary.dailies.planned++; interval = 5000; }
        else if (result.checkAt && mode !== 'rush') interval = Math.min(300_000, Math.max(1000, result.checkAt - offset - Date.now()));
        stepLog('dailies')(entry);
      } catch (error) {
        phaseFailure('dailies', title, error);
      } finally {
        const offset = client.serverClockOffsetMs || 0;
        const now = Date.now();
        const boundary = [window.start, window.sweep, window.lock, window.day + 86_400_000].find(time => time > serverNow);
        arenaRushAt = Math.min(now + interval, boundary - offset);
      }
    }
    async function checkLeagueRank() {
      if (leagueNext() > Date.now()) return;
      const version = leagueVersion;
      let interval = LEAGUE_RETRY_MS;
      try {
        const result = await runLeagueRankAutomation(client, config, player, { ledger: usageLedger, getSettings: getLeagueSettings, connected: leagueConnected });
        leagueFailCount = 0; leagueLastError = null; leagueLastErrorAt = 0;
        if (result.ok || result.note !== leagueLastNote) {
          const entry = { ...result, title: '跨服积分赛排名策略' };
          if (result.skipped || result.pending) {
            entry.reason = result.note;
            delete entry.note;
          }
          summary.dailies.results.push(entry);
          if (result.ok) { summary.dailies.planned++; interval = 5000; }
          stepLog('dailies')(entry);
          leagueLastNote = result.note;
        }
      } catch (error) {
        if (!client.connected) throw error;
        leagueFailCount++;
        interval = leagueRankErrorBackoffMs(leagueFailCount, error);
        const now = Date.now();
        const key = (error?.prompt ? 'prompt:' : '') + (error?.message || String(error));
        if (key !== leagueLastError || now - leagueLastErrorAt >= LEAGUE_ERROR_LOG_THROTTLE_MS) {
          leagueLastError = key; leagueLastErrorAt = now; leagueLastNote = undefined;
          phaseFailure('dailies', '跨服积分赛排名策略', error);
        }
      } finally { leagueAt = version === leagueVersion ? Date.now() + interval : 0; }
    }
    const allowWorld = kind => enabled(worldTaskKey(kind));
    const active = key => !stop.aborted && isActivityTaskAvailable(key, client) && nativePreferenceEnabled(getSettings(), key) && Boolean(isEnabled?.(key));
    const aliases = { vipDailyGift:['vipDaily'], worldOnlineRewards:['worldOnline'],
      festivalActiveRewards:['festivalActive'], battleReportRewards:['campaignReports'],
      weekSupplyFree:['weekChipFree','weekUniqueFree'], worldBossRewards:['worldBossDamage'],
      merchantRewards:['tradeTasks'], festivalFreeGift:['festivalGifts'],
      riverScore:['snowballFree'], riverHelp:['snowballFree'],
      pirateRankRewards:['openRankRewards'], warRankRewards:['openRankRewards'] };
    // 战报旧开关在未保存详细设置时也走统一账本，与手动和推送领奖共享未知结果保护。
    const serviceEnabled = key => isActivityTaskAvailable(key, client) && nativePreferenceEnabled(getSettings(), key)
      && (enabled(key) || Boolean((getSettings() || key === 'battleReportRewards') && aliases[key]?.some(enabled)));
    const serviceActive = key => isActivityTaskAvailable(key, client) && nativePreferenceEnabled(getSettings(), key)
      && (active(key) || Boolean((getSettings() || key === 'battleReportRewards') && aliases[key]?.some(active)));
    const takeoverReason = key => {
      const s = getSettings();
      if (s?.military?.enabled && ['equipmentCraft','petBreed'].includes(key)) return '军备周计划';
      if (s?.radar?.runEnabled !== false && s?.radar?.enabled && ['radarAuto','radarRepair'].includes(key)) return '联盟情报';
      if (s?.forge?.enabled && ['equipmentCollect','equipmentCraft'].includes(key)) return '装备锻造';
      if (s?.loop?.world && s.museum?.runEnabled !== false && s.museum?.enabled && ['museumCollect','museumExplore','museumAchievements'].includes(key)) return '博物馆';
      if (s?.loop?.world && s.pet?.enabled && ['petCollect','petBreed'].includes(key)) return '海兽';
      if (s?.treasure?.enabled && key === 'treasureLoot') return '巨轮';
      if (s?.loop?.heroes && s.heroes?.enabled && key === 'heroGrowth') return '英雄成长';
      return null;
    };
    const legacyActive = key => active(key) && !takeoverReason(key);
    const legacyEnabled = key => enabled(key) && !takeoverReason(key);
    const attemptedOrders = new Set();
    const harvestOptions = { config, player, attemptedOrders, cargoEnabled: () => (!!isEnabled && enabled('cargo')) || needsCargoDemand(getSettings()),
      finishEnabled: () => allowWorld('finishOrder'), getSettings, getUsage: usage, ledger: usageLedger,
      beforeStep: guard.before, afterStep: guard.after, cancelStep: guard.cancel };
    function phaseFailure(phase, title, error) {
      if (!client.connected) throw error;
      const entry = { title,taskKey:({'万吨巨轮检查':'万吨巨轮','城战接续检查':'城战接续','装备锻造检查':'装备锻造','联盟情报':'联盟情报','世界Boss首战':'worldBoss','钓具养成':'fishEnhance','自动钓鱼':'autoFish','贸易港':'cargo'})[title], ok: false, ...(error.code === 'AUTOMATION_SKIP' ? { skipped: true, reason: error.message } : {}), error: error.message };
      summary[phase].results.push(entry);
      stepLog(phase)(entry);
    }
    const factoryProgress = results => results.some(entry => entry.ok && !['pending', 'unknown'].includes(entry.status)
      && ['gainFactory', 'startProduce', 'nativeProduce'].includes(entry.step?.kind));
    function publishFactoryDeadline() {
      const next = factorySchedule.nextAt();
      if (!Number.isFinite(next)) return;
      for (const key of ['startProduce', 'nativeProduce', 'collect'])
        rewards?.expect(key, (next + (client.serverClockOffsetMs || 0)) / 1000);
    }
    // 主轮内已持有账号队列，直接调用；轮间由 schedule 调用。推送回调不执行协议。
    async function checkFactoryDue({ checkUpgrade = false, checkpoint = false } = {}) {
      if (checkpoint && !stop.aborted && client.connected !== false) {
        await onGuildLeaderCheckpoint?.();
        if (doubleRewardNext() <= Date.now()) await checkDoubleReward();
      }
      if (stop.aborted || client.connected === false || checkpoint && !factorySchedule.hasChecked()) return;
      const factoryDue = factorySchedule.due();
      if (!factoryDue && !checkUpgrade) return;
      try {
        const currentSettings = getSettings();
        const current = () => !stop.aborted && client.connected !== false && currentSettings === getSettings();
        const canFactory = key => current() && factoryDue && factorySchedule.active() && enabled(key);
        const holdForOrders = canFactory('startProduce') || enabled('finishOrder') || checkUpgrade;
        let version = factorySchedule.version();
        const survey = await surveyWorld(client, protocol, { config, player,
          includeWeekOrder: holdForOrders || needsCargoDemand(currentSettings),
          includeCargo: (enabled('cargo') && holdForOrders) || needsCargoDemand(currentSettings) });
        // 募兵、上船和订单可能已改变需求，不能沿用主轮的备料快照。
        let demand = [];
        if (currentSettings && canFactory('startProduce')) {
          const extra = await surveyBaseAutomation(client, protocol, config, player, currentSettings, survey,
            { ledger: usageLedger, enabled: current });
          if (current()) demand = baseDemands(extra, config, currentSettings);
        }
        const orderRead = !survey.notes.some(note => note.startsWith('本轮未能读取商人订单'));
        const allow = kind => {
          if (!current()) return false;
          if (kind === 'gainFactory') return canFactory('collect');
          if (kind === 'finishUpgrade') return checkUpgrade && enabled('finishUpgrade');
          if (kind === 'upgrade') return checkUpgrade && enabled('upgrade') && orderRead;
          return ['startProduce', 'nativeProduce'].includes(kind) && canFactory('startProduce') && orderRead;
        };
        const plan = planWorld(survey, { config, enabled: allow, settings: currentSettings, usage: usage(), extraDemand: demand });
        const freshGuard = createActionGuard(client, getSettings, usageLedger, { player, enabled: current });
        const result = await runWorldRound(client, protocol, plan, { ...harvestOptions, allowMutate, enabled: allow, onStep: stepLog('world'),
          beforeStep: freshGuard.before, afterStep: freshGuard.after, cancelStep: freshGuard.cancel });
        summary.world.planned += result.results.length;
        summary.world.results.push(...result.results);
        let state = survey.factories;
        if (current() && plan.actions.some(action => allow(action.kind))) {
          version = factorySchedule.version();
          state = normalize(await client.request('OnWaterRequest', {}, 'OnWaterResponse')).building;
        }
        // 升级检查不能把尚未到期的工厂兜底时钟一再向后推迟。
        if (current() && factoryDue) factorySchedule.checked(state, { version, slots: survey.factorySlots,
          progressed: factoryProgress(result.results) });
        if (museumWaiting && result.results.some(row=>row.ok && row.step?.kind==='gainFactory')) museumAt = Date.now();
        publishFactoryDeadline();
      } catch (error) {
        if (stop.aborted) return;
        if (factoryDue) factorySchedule.failed();
        publishFactoryDeadline();
        phaseFailure('world', '定时收货与补产', error);
      }
    }
    async function checkMerchant() {
      if (!merchantActive() || !merchantMonitor.due() || Date.now() < merchantRunAfter) return;
      // 先推进下次检查，读取失败也不能在同一毫秒不断重新排队。
      merchantMonitor.defer(merchantNow() + merchantMonitorSeconds(getSettings()));
      const label = automationTasks.find(task => task.key === 'merchantTrade').label;
      const workSeconds = Math.max(merchantRoundSeconds,
        mainRoundFinished ? 0 : Math.ceil((Date.now() - roundStartedMs) / 1000));
      let reported = false;
      const report = entry => {
        reported = true;
        const result = { ...entry, taskKey: 'merchantTrade' };
        summary.tasks.results.push(result);
        if (!entry.skipped) summary.tasks.planned++;
        logReward(result, '活动');
      };
      try {
        await merchantActivity(client, config, { ...adChannel, player, key: 'merchantTrade', label,
          ledger: usageLedger, scheduler: rewards, settings: getSettings,
          get everyMs() { return getEveryMs() + workSeconds * 1000; },
          get merchantCadenceSeconds() {
            return Math.min(Math.ceil(getEveryMs() / 1000), merchantMonitorSeconds(getSettings())) + workSeconds;
          },
          enabled: merchantActive, report });
        if (!reported) report({ label, skipped: true, reason: '已检查，等待下一次海商王状态变化' });
      } catch (error) { report({ label, ok: false, error: error.message }); }
      finally {
        merchantRunAfter = Date.now() + 10_000;
        if (merchantMonitor.nextCheckAt <= merchantNow()) merchantMonitor.defer(merchantNow() + 10);
        rewards?.expect('merchantTrade', merchantMonitor.nextCheckAt);
      }
    }
    const serviceReport = (phase, category) => entry => {
      summary[phase].results.push(entry);
      if (!entry.skipped) summary[phase].planned++;
      const key = entry.key || entry.taskKey || category;
      if (!entry.skipped || serviceWait.get(key) !== entry.reason) stepLog(phase)({ ...entry, category, taskKey: key });
      if (entry.skipped) serviceWait.set(key, entry.reason); else serviceWait.delete(key);
    };
    let pirateChecked = false;
    const challengeOptions = { player, getSettings, state: challengeRun, ledger: usageLedger,
      enabled: () => !stop.aborted && client.connected !== false, isStageBusy, isTrialBusy, isPirateBusy,
      prepareDispatch: () => refreshCityWarReservations(client, protocol, config, player, getSettings),
      wait: (ms, _value, { signal } = {}) => sleep(ms, signal),
      signal: typeof stop.throwIfAborted === 'function' ? stop : undefined };
    async function checkDispatch() {
      if(stop.aborted)return;
      if(usageLedger)await checkFleetSettlement(client,player,usageLedger);
      await checkMaintenance();
      // 城战时间窗先核实；其余任务按配置检查，空闲且无预留的舰队可共享。
      if(getSettings()?.cityWar.reserveDuringWar||getSettings()?.cityWar.exclusiveDuringWar)await checkCityWar();
      const exclusive = warExclusiveActive();
      await checkBossPreset();
      if (exclusive) {
        await checkSilicon({ retreatOnly: true });
      } else {
        for (const task of dispatchOrder(getSettings())) {
          if (task === 'pirateHunt' && !pirateChecked) {
            pirateChecked = true;
            await runChallengeRound(client, config, { ...challengeOptions, mode: 'pirate', report: serviceReport('world', '海盗讨伐') });
          }
          if (task === 'cityWar') await checkCityWar();
          if (task === 'radar') await checkRadar();
          if (task === (getSettings()?.treasure.follow?'follow':'treasure')) {
            if (treasureAutomationEnabled(getSettings())) await checkTreasure();
            else if (treasureNext() <= Date.now()) await checkLegacyTreasure();
          }
          if (task === 'worldBoss' && getSettings()?.worldBoss.enabled && !getSettings().worldBoss.usePreset && !bossPresetPending(usageLedger, player)) await checkBoss();
          if (task === 'silicon') await checkSilicon();
        }
      }
      if (!stop.aborted && fieldsNext() <= Date.now()) {
        fieldPreference = getSettings()?.worldFields;
        const taskKey = 'worldFields.enabled', category = '世界资源';
        fieldsAt = Date.now() + (client.serverClockOffsetMs || 0) + 60000;
        try {
          const plan = await runWorldFields(client, protocol, config, player, {
            getSettings, ledger: usageLedger, enabled: () => !stop.aborted && client.connected && !warExclusiveActive(),
            onStep(entry) {
              summary.world.planned++; summary.world.results.push(entry);
              stepLog('world')({ ...entry, title: entry.label, category, taskKey });
            },
          });
          const info = plan.notes.join('，');
          if (info && info !== lastFields && !plan.actions.length) {
            const pending = worldFieldsPending(player, usageLedger);
            stepLog('world')({ title: info, note: info, category, taskKey, ok: !pending,
              ...(pending ? { status: 'pending', reason: '保留原记录' } : {}) });
          }
          lastFields = info;
          fieldsAt = plan.nextAt * 1000;
          rewards?.expect(taskKey, plan.nextAt);
        } catch (error) { phaseFailure('world', '世界资源检查', error); }
        finally { fieldPending = worldFieldsPending(player, usageLedger); }
      }
      if (!stop.aborted && stationNext() <= Date.now()) {
        stationPreference = getSettings().fleetStation;
        try {
          const plan = await runFleetStations(client, protocol, config, player, { getSettings, ledger: usageLedger,
            enabled: () => !stop.aborted && client.connected && fleetStationEnabled(getSettings()) && !warExclusiveActive(),
            onStep(entry) { summary.world.planned++; summary.world.results.push(entry); stepLog('world')({ ...entry, title: entry.label, note: entry.label, category: '舰队中心驻扎', taskKey: 'fleetStation.enabled' }); },
          });
          const info = plan.notes.join('，');
          if (info && info !== lastStation) stepLog('world')({ title: info, note: info, ok: true, category: '舰队中心驻扎', taskKey: 'fleetStation.enabled' });
          lastStation = info;
        } catch (error) { phaseFailure('world', '舰队中心驻扎检查', error); }
        finally { fleetStationAt = Date.now() + 60_000; }
      }
    }
    async function checkSilicon({ retreatOnly = false } = {}) {
      if (stop.aborted || siliconNext() > Date.now()) return;
      siliconPreference = getSettings()?.silicon; siliconExclusive = retreatOnly; const version = siliconVersion;
      let plan = null;
      try { plan = await runSiliconMining(client, protocol, config, player, { getSettings, ledger: usageLedger, guard,
        retreatOnly, retreatReason: '盟战期间独占调度，撤回采矿舰队',
        enabled: () => !stop.aborted && client.connected !== false && (retreatOnly ? warExclusiveActive() : getSettings()?.silicon?.enabled),
        report: entry => serviceReport('world', '硅矿')({ ...entry, taskKey: 'silicon.enabled' }) }); }
      catch (error) { phaseFailure('world', '硅矿检查', error); }
      finally {
        const retryMs = retreatOnly
          ? (plan?.hasMiningFleets ? Math.max(15_000, (getSettings()?.cityWar?.checkEverySeconds ?? 15) * 1000) : 60_000)
          : siliconInterval(getSettings());
        siliconAt = version === siliconVersion ? Date.now() + retryMs : 0;
      }
    }
    async function checkExtended() {
      if (stop.aborted || extendedNext() > Date.now()) return;
      extendedPreference = getSettings();
      const active = () => !stop.aborted && client.connected !== false;
      const report = key => entry => serviceReport('world', key)({ ...entry, taskKey: key });
      try {
        if (getSettings()?.alliance?.enabled) {
          await runAllianceAutomation(client, protocol, config, player, { getSettings, ledger: usageLedger, enabled: active, report: report('alliance.enabled') });
          const options = { player, getSettings, ledger: usageLedger, scheduler: rewards,
            enabled: () => active() && getSettings()?.alliance?.enabled };
          if (getSettings()?.guildShip?.enabled) await serviceGuildShips(client, protocol, config, { ...options, report: report('guildShip.enabled') });
          if (getSettings()?.guildFort?.enabled) await serviceGuildForts(client, protocol, config, { ...options, report: report('guildFort.enabled') });
        }
        if (getSettings()?.heroRaid?.enabled) await runHeroRaidAutomation(client, protocol, config, player,
          { getSettings, ledger: usageLedger, enabled: active, report: report('heroRaid.enabled') });
      } catch (error) { phaseFailure('world', '联盟与活动自动化', error); }
      finally { extendedAt = Date.now() + 60000; }
    }
    async function checkHomeland() {
      if (stop.aborted || homelandNext() > Date.now()) return;
      homelandPreference = getSettings()?.homeland;
      let worked = false;
      try {
        worked = await runHomelandAutomation(client, protocol, config, player, {
          getSettings, ledger: usageLedger, enabled: () => !stop.aborted && client.connected !== false,
          report: entry => serviceReport('world', '家园')({ ...entry, taskKey: 'homeland.enabled' }),
        });
      } catch (error) { phaseFailure('world', '家园挂机', error); }
      finally { homelandAt = Date.now() + (worked ? 5000 : 60000); }
    }
    async function checkMaintenance(){
      if(stop.aborted||!fleetMaintenanceEnabled(getSettings())){watchFleetMaintenance(client).hold([]);onMaintenance?.({enabled:false,rows:[],reason:'现有自动维修未开启'});return;}
      if(Date.now()<maintenanceAt)return;
      const version=maintenanceVersion;
      try{await runFleetMaintenance(client,player,{getSettings,ledger:usageLedger,enabled:()=>!stop.aborted&&client.connected&&fleetMaintenanceEnabled(getSettings()),
        onView:onMaintenance,onStep:entry=>{summary.world.planned++;summary.world.results.push(entry);stepLog('world')({...entry,category:'战后维修',taskKey:'舰队战后维修'});}});}
      catch(error){onMaintenance?.({enabled:true,rows:[],reason:error.message});phaseFailure('world','战后维修',error);}
      finally{maintenanceAt=version!==maintenanceVersion?0:Date.now()+fleetMaintenanceInterval(getSettings());}
    }
    async function checkBossPreset() {
      if (stop.aborted || bossPresetNext() > Date.now()) return;
      try {
        await tickBossPreset(client, protocol, config, player, { getSettings, ledger: usageLedger,
          mayDispatch: () => !warExclusiveActive(), onCoreUpgrade: onBossCoreUpgrade,
          enabled: () => !stop.aborted && client.connected,
          report: entry => { summary.world.results.push(entry); stepLog('world')({ ...entry, title: entry.label, taskKey: 'worldBoss' }); } });
      } catch (error) { phaseFailure('world', '世界Boss专用阵容', error); }
      finally {
        const state = bossPresetStatus(usageLedger, player);
        bossPresetAt = Date.now() + (['apply', 'challenge', 'restore'].includes(state?.phase) ? 3000 : 12000);
        const next = bossPresetNext();
        if (Number.isFinite(next)) rewards?.expect('worldBoss', Math.ceil((next + (client.serverClockOffsetMs || 0)) / 1000));
      }
    }
    async function checkBoss(){
      if(stop.aborted||!getSettings()?.worldBoss.enabled||!rewards?.due('worldBoss'))return;
      try{await runWorldBoss(client,config,player,{getSettings,ledger:usageLedger,enabled:()=>!stop.aborted&&client.connected&&getSettings().worldBoss.enabled,report:entry=>{summary.world.results.push(entry);stepLog('world')({...entry,title:entry.label,taskKey:'worldBoss'});}});}
      catch(error){phaseFailure('world','世界Boss首战',error);}
      finally{rewards?.defer('worldBoss',rewards.now()+Math.ceil(getEveryMs()/1000));}
    }
    async function checkTreasure() {
      if (stop.aborted || !treasureAutomationEnabled(getSettings()) || Date.now() < treasureNext()) return;
      const version = treasureVersion;
      scheduleTreasureRefresh();
      if(getSettings()?.cityWar.reserveDuringWar||getSettings()?.cityWar.exclusiveDuringWar)await checkCityWar();
      if(warExclusiveActive())return;
      try {
        await runTreasureLoot(client, protocol, config, player, { getSettings, ledger: usageLedger,
          reservedFleetIds: cityWarReservedFleets(cityWarState,getSettings(),(Date.now()+(client.serverClockOffsetMs||0))/1000), petrolCeiling: cityFuelCeiling,
          canUseFleet: id => {
            if (dispatchReservationReason(client,getSettings(),getSettings()?.treasure.follow?'follow':'treasure',id)) return false;
            const current = getSettings(), pref = current?.cityWar;
            if (pref?.enabled && (pref.reserveDuringWar || pref.exclusiveDuringWar) && pref.fleetIds.includes(id) && cityWarPreference !== pref) return false;
            return !cityWarReservedFleets(cityWarState, current, (Date.now() + (client.serverClockOffsetMs || 0)) / 1000).includes(id);
          },
          enabled: () => !stop.aborted && client.connected && treasureAutomationEnabled(getSettings()),
          onStep(entry) { summary.world.planned++; summary.world.results.push(entry); stepLog('world')({ ...entry, category: '万吨巨轮',taskKey:'万吨巨轮' }); },
          onNotes(notes) {
            const text = notes.join('；');rewards?.observe('万吨巨轮',text||'本次已核对，没有待执行的巨轮动作');
            if (text && text !== lastTreasureNotes) stepLog('world')({ title: '巨轮检查', category: '万吨巨轮', skipped: true, reason: text });
            lastTreasureNotes = text;
          },
        });
      } catch (error) { phaseFailure('world', '万吨巨轮检查', error); }
      finally {
        treasureAt = treasureVersion !== version ? 0 : Date.now() + (getSettings()?.treasure?.checkEverySeconds ?? 15) * 1000;
        rewards?.expect('万吨巨轮', (treasureNext() + (client.serverClockOffsetMs || 0)) / 1000);
        cityFuelCeiling = null;
      }
    }

    async function checkLegacyTreasure() {
      if (!isEnabled || takeoverReason('treasureLoot') || warExclusiveActive()) return;
      if (treasureNext() <= Date.now()) {
        scheduleTreasureRefresh();
        rewards.clearTask('treasureLoot');
      }
      if (!legacyEnabled('treasureLoot')) return;
      try { await serviceTreasureLoot(client, config, { player, protocol, ledger: usageLedger, getSettings, enabled: () => legacyActive('treasureLoot'), scheduler: rewards, report: serviceReport('dailies', '世界宝藏') }); }
      catch (error) { phaseFailure('dailies', '世界宝藏检查', error); }
    }

    async function checkCityWar() {
      if (stop.aborted || !cityWarEnabled(getSettings())) { cityWarState = null; reserveDispatch(client,'cityWar',[]); return; }
      if (Date.now() < cityWarAt && cityWarPreference === getSettings().cityWar) return;
      cityWarPreference = getSettings().cityWar;
      try {
        cityWarState = await runCityWar(client, protocol, config, player, { getSettings, ledger: usageLedger,canUseFleet:id=>!watchFleetMaintenance(client).held().includes(id)&&!legacyFleetReservationReason(client,id)&&(getSettings().cityWar.reserveDuringWar||getSettings().cityWar.exclusiveDuringWar||!dispatchReservationReason(client,getSettings(),'cityWar',id)),
          enabled: () => !stop.aborted && client.connected && cityWarEnabled(getSettings()),
          onStep(entry) { summary.world.planned++; summary.world.results.push(entry); stepLog('world')({ ...entry, category: '城战接续' }); },
        });
        cityFuelCeiling = cityWarState.remainingFuel;
        reserveDispatch(client,'cityWar',cityWarState.reason ? getSettings().cityWar.fleetIds : cityWarState.reservedFleetIds ?? [], Date.now()+Math.max(60000,getSettings().cityWar.checkEverySeconds*2000));
        const text = (cityWarState.notes ?? []).join('；');rewards?.observe('城战接续',text||'本次已核对，城战动作结果见日志');
        if (text && text !== lastCityWarNotes) stepLog('world')({ title: '城战接续检查', category: '城战接续', skipped: true, reason: text });
        lastCityWarNotes = text;
      } catch (error) { phaseFailure('world', '城战接续检查', error); cityWarState = { reservedFleetIds: [...getSettings().cityWar.fleetIds] }; reserveDispatch(client,'cityWar',getSettings().cityWar.fleetIds); }
      finally {
        rewards?.expect('城战接续',rewards.now()+(getSettings()?.cityWar?.checkEverySeconds??15));
        cityWarAt = Date.now() + (getSettings()?.cityWar?.checkEverySeconds ?? 15) * 1000;
        const opening = (cityWarState?.startTime ?? 0) * 1000 - (client.serverClockOffsetMs || 0);
        if (opening > Date.now()) cityWarAt = Math.min(cityWarAt, opening);
      }
    }

    async function checkRadar(){
      if(stop.aborted || getSettings()?.radar.runEnabled === false || !getSettings()?.radar.enabled || Date.now()<radarAt)return;
      try{await runAllianceRadar(client,config,player,{getSettings,ledger:usageLedger,canUseFleet:id=>!dispatchReservationReason(client,getSettings(),'radar',id),enabled:()=>!stop.aborted&&client.connected,report(entry){summary.world.results.push(entry);if(!entry.skipped)summary.world.planned++;stepLog('world')({...entry,title:entry.label,category:'联盟情报'});}});}
      catch(error){phaseFailure('world','联盟情报',error);}
      finally{rewards?.expect('联盟情报',rewards.now()+(getSettings()?.radar.checkEverySeconds??30));radarAt=Date.now()+(getSettings()?.radar.checkEverySeconds??30)*1000;}
    }
    async function checkForge() {
      if (stop.aborted || !forgeEnabled(getSettings()) || (Date.now() < forgeAt && forgePreference === getSettings().forge)) return;
      forgePreference = getSettings().forge;
      try {
        const result = await runEquipmentForge(client, protocol, config, player, { getSettings, ledger: usageLedger,
          enabled: () => !stop.aborted && client.connected && forgeEnabled(getSettings()),
          onStep(entry) { summary.world.planned++; summary.world.results.push(entry); stepLog('world')({ ...entry, category: '装备锻造' }); },
        });
        const text = (result.notes ?? []).join('；');rewards?.observe('装备锻造',text||'本次已核对，锻造动作结果见日志');
        if (text && text !== lastForgeNotes) stepLog('world')({ title: '装备锻造检查', category: '装备锻造', skipped: true, reason: text });
        lastForgeNotes = text;
      } catch (error) { phaseFailure('world', '装备锻造检查', error); }
      finally { rewards?.expect('装备锻造',rewards.now()+(getSettings()?.forge?.checkEverySeconds??30));forgeAt = Date.now() + (getSettings()?.forge?.checkEverySeconds ?? 30) * 1000; }
    }
    async function checkAntique() {
      if (stop.aborted || !antiqueEnabled(getSettings()) || (Date.now() < antiqueAt && antiquePreference === getSettings().antique)) return;
      antiquePreference = getSettings().antique;
      try {
        const result = await runAntiqueUpgrade(client, protocol, config, player, { getSettings, ledger: usageLedger,
          enabled: () => !stop.aborted && client.connected && antiqueEnabled(getSettings()),
          onStep(entry) { summary.world.planned++; summary.world.results.push(entry); stepLog('world')({ ...entry, category: '藏品养成', title: entry.step?.label ?? '藏品养成' }); },
        });
        const text = (result.notes ?? []).join('；');rewards?.observe('藏品养成',text||'本次已核对，藏品养成动作结果见日志');
        if (text && text !== lastAntiqueNotes) stepLog('world')({ title: '藏品养成检查', category: '藏品养成', skipped: true, reason: text });
        lastAntiqueNotes = text;
      } catch (error) { phaseFailure('world', '藏品养成检查', error); }
      finally { rewards?.expect('藏品养成',rewards.now()+(getSettings()?.antique?.checkEverySeconds??60));antiqueAt = Date.now() + (getSettings()?.antique?.checkEverySeconds ?? 60) * 1000; }
    }

    const adContext = { ...adChannel, player, getSettings, enabled, ledger: usageLedger, scheduler: rewards };
    const claimAfkAdNow = () => isEnabled && adEnabled('afkAd') && observed(['afkAd'], () => claimAfkAd(client, config, {
      ...adContext, daily: dailyAd('afkAd'), enabled: adEnabled, privilegeOnly: !enabled('afkAd'), report(entry) {
      summary.tasks.results.push(entry);
      if (!entry.skipped) summary.tasks.planned++;
      logReward({ ...entry, taskKey: adKey('afkAd') }, '领奖');
    } }));
    await scheduler.run(async () => {
      if (stop.aborted) return;
      await checkArenaRush();
      await checkLeagueRank();
      await checkOnlineWelfare();
      beginAdRound(client);
      await checkFactoryDue({ checkpoint: true });
      if (!isEnabled && enabled('tasks')) {
        try {
          const survey = await surveyTasks(client, protocol, { config, player });
          summary.tasks.planned = survey.plan.length;
          summary.tasks.results = await runTasks(client, protocol, survey, {
            allowMutate, enabled: () => enabled('tasks'), onStep: stepLog('tasks'), settings,
          });
        } catch (error) { phaseFailure('tasks', '任务检查', error); }
      }
      await checkFactoryDue({ checkpoint: true });
      if (groupEnabled('日常')) {
        try {
           const includeTask = id => (id === 1007 && daily() || id === 1010 && settings || id === 1005 && arenaManaged())
             ? false : !isEnabled || dailyActionKeys[id]?.some(enabled);
          const survey = await surveyDailies(client, protocol, { config, player, includeTask, probeGift: !isEnabled, idle: !!isEnabled, settings });
          for (const entry of survey.tasks) for (const key of dailyActionKeys[entry.task.id]??[]) rewards?.observe(key, entry.reason || (Number.isFinite(entry.task.progress)&&Number.isFinite(entry.task.targetProgress)?entry.task.progress+'/'+entry.task.targetProgress+(entry.task.progress>=entry.task.targetProgress?' · 今日目标已完成':' · 等待执行'):'已读取任务状态'));
           const recruit = survey.tasks.find(entry => entry.task.id === 1002 && entry.status === 'waiting');
           if (recruit && recruit.reason !== lastRecruitWait) stepLog('dailies')({ title: recruit.task.title, skipped: true, reason: recruit.reason, taskKey: 'freeRecruit' });
           lastRecruitWait = recruit?.reason;
           for (const entry of survey.tasks) {
             const keys = dailyActionKeys[entry.task.id] ?? [];
             if (['waiting', 'blocked'].includes(entry.status) && entry.reason && keys.some(enabled)) {
               stepLog('dailies')({ title: entry.task.title, skipped: true, reason: entry.reason, taskKey: keys[0] });
             }
           }
          let planned = survey.tasks.reduce((n, entry) =>
            n + (entry.actions ?? []).filter(action => allowDaily(entry.task.id, action)).length, 0);
          if (!isEnabled) planned += (survey.chests?.actions.length ?? 0) + (survey.gift?.actions.length ?? 0);
          summary.dailies.planned += planned;
          if (planned) {
            summary.dailies.results.push(...await runDailies(client, protocol, survey, {
              allowMutate, allowPaid: isEnabled ? true : allowPaid, claimRewards: !isEnabled, config,
              allowAction: allowDaily, onStep: stepLog('dailies'),
              settings, beforeAction: guard.before, afterAction: guard.after, cancelAction: guard.cancel,
            }));
          }
          if (recruit) summary.dailies.results.push({ id: 1002, skipped: true, reason: recruit.reason });
          if (rewards) {
            for (const { task } of survey.tasks) {
              if (!(task.targetProgress > 0 && task.progress >= task.targetProgress)) continue;
              for (const key of dailyActionKeys[task.id] ?? []) rewards.defer(key, survey.daily.dailyResetTime);
            }
            rewards.defer('freeRecruit', survey.freeRecruitAt);
            rewards.defer('freeGold', survey.freeGoldAt);
            for (const entry of summary.dailies.results) {
              if (entry.ok && entry.request === 'RecruitStartRequest') {
                rewards.clear('heroRecruitRewards');
                rewards.defer('freeRecruit', entry.body?.recruitData?.freeEndTimeSeconds);
              }
            }
          }
        } catch (error) { phaseFailure('dailies', '日常检查', error); }
      }
      await checkFactoryDue({ checkpoint: true });
      if(isEnabled&&settings&&enabled('pirate')){
        try{await runPirateSweeps(client,config,player,{getSettings,ledger:usageLedger,enabled:()=>enabled('pirate'),scheduler:rewards,report:entry=>{summary.dailies.results.push(entry);if(!entry.skipped)summary.dailies.planned++;stepLog('dailies')({...entry,title:entry.label,taskKey:'pirate'});}});}
        catch(error){const entry={title:'海盗日常扫荡',taskKey:'pirate',ok:false,error:error.message};summary.dailies.results.push(entry);stepLog('dailies')(entry);}
      }
      if (isEnabled && (groupEnabled('领奖') || dailyAd('afkAd'))) {
        const results = await observed(['tasks','dailyRewards','chests','gift','mail','afk'],()=>claimRewards(client, protocol, config, logReward,
          key => key === 'afk' ? afkEnabled() : enabled(key), rememberDeadline, rewards, player, { settings, getSettings }));
        summary.tasks = { planned: results.length, results };
        try { await claimAfkAdNow(); } catch (error) { phaseFailure('tasks', '闯关挂机广告收益', error); }
      }
      await checkFactoryDue({ checkpoint: true });
      const adShopEnabled = () => enabled('adShop') || (daily() && getSettings().dailyMode.adShop && rewards.due('adShop'));
      if (isEnabled && adShopEnabled()) {
        await observed(['adShop'],()=>claimAdShop(client, config, { ...adChannel, player, getSettings, enabled: adShopEnabled, ledger: usageLedger, dailyOnly: !enabled('adShop'),
          schedule: rewards, report(entry) {
            summary.tasks.results.push(entry);
            if (!entry.skipped) summary.tasks.planned++;
            logReward({...entry,taskKey:daily() && getSettings().dailyMode.adShop ? 'dailyMode.adShop' : 'adShop'}, '领奖');
          } }));
      }
      if (isEnabled && (enabled('trialSweep') || dailyAd('trialAdSweep'))) {
        const legacyFree = enabled('trialSweep');
        await sweepTrials(client, config, player?.level ?? 0, () => legacyFree ? enabled('trialSweep') :
          dailyAd('trialAdSweep') && getSettings() === settings, entry => {
          summary.dailies.planned++;
          summary.dailies.results.push(entry);
          stepLog('dailies')({ ...entry, taskKey:'trialSweep', category: '试炼' });
        }, rewards, legacyFree ? null : settings.trials.raidIds);
      }
      if (isEnabled && enabled('guildWelfare')) {
        // 联盟福利仍按原设置独立检查。
        try {
          const entry = await claimGuildWelfare(client, config, { player, enabled: () => enabled('guildWelfare'), scheduler: rewards });
          summary.tasks.results.push(entry);
          if (!entry.skipped) summary.tasks.planned++;
          if (!entry.skipped || lastGuildWait !== entry.reason) logReward({...entry,taskKey:'guildWelfare'}, '联盟');
          rewards?.observe('guildWelfare',entry.reason||entry.error||entry.label||'已检查',entry.ok?'ok':entry.skipped?'waiting':'error');rewards?.expect('guildWelfare',rewards.now()+Math.ceil(getEveryMs()/1000));
          lastGuildWait = entry.reason;
        } catch (error) { phaseFailure('tasks', '联盟福利礼包', error); }
      } else if (!isEnabled?.('guildWelfare')) lastGuildWait = undefined;
      if (isEnabled && (enabled('trialPaidSweep') || adEnabled('trialAdSweep'))) {
        await runExtraTrialSweeps(client, protocol, config, player, { getSettings, ledger: usageLedger, channel: adChannel,
          daily: !enabled('trialAdSweep') && dailyAd('trialAdSweep'), scheduler: rewards,
          enabled: mode => mode === 'paid' ? enabled('trialPaidSweep') : adEnabled('trialAdSweep'), report(entry) {
            summary.dailies.results.push(entry); if (!entry.skipped) summary.dailies.planned++;
            stepLog('dailies')({ ...entry, taskKey: adKey(entry.taskKey), category: '试炼' });
          } });
      }
      await checkFactoryDue({ checkpoint: true });
      if (doubleRewardActive()) await checkDoubleReward();
      else if (isEnabled && serviceEnabled('worldOnlineRewards')) {
        try {
          const entry = await claimWorldOnlineReward(client, config, player, { ledger: usageLedger,
            enabled: () => !doubleRewardActive() && serviceActive('worldOnlineRewards'), scheduler: rewards });
          summary.tasks.results.push(entry);
          if (!entry.skipped) summary.tasks.planned++;
          logReward({ ...entry, taskKey: 'worldOnlineRewards' }, '联盟/城战');
        } catch (error) { phaseFailure('tasks', '城战在线奖励', error); }
      }
      if (isEnabled) {
        await checkOnlineWelfare();
        const extraReport=entry=>{summary.tasks.results.push(entry);if(!entry.skipped)summary.tasks.planned++;logReward(entry,'免费领奖');};
        for(const [key,service] of [['vipDailyGift',claimVipDaily],['guildTitleReward',claimGuildTitleReward],['limitedFreeGifts',claimLimitedFree],['weekHeroStar',claimWeekHeroStar],['pirateRankRewards',(c,f,o)=>claimOpenRank(c,f,o,3)],['warRankRewards',(c,f,o)=>claimOpenRank(c,f,o,4)],['festivalActiveRewards',claimFestivalActive],['battleReportRewards',claimReportRewards],['leagueCollect',claimLeagueCollect],['leaguePassRewards',claimLeaguePass],['weekSupplyFree',claimWeekSupply],['worldBossRewards',claimWorldBossDamage],['comicDrama',claimComicDrama],['tournamentDailyGift',claimTournamentDaily]]) {
          await checkFactoryDue({ checkpoint: true });
          if (!settings && key === 'weekHeroStar') continue;
          if(serviceEnabled(key))try{let reports=0;await service(client,config,{player,getSettings,allLevels:active('vipDaily'),enabled:()=>serviceActive(key),ledger:usageLedger,scheduler:rewards,report:entry=>{reports++;extraReport({...entry,taskKey:key});}});if(!reports)extraReport({taskKey:key,label:automationTasks.find(t=>t.key===key).label,skipped:true,reason:'已检查，当前没有新增可执行的领取动作'});}catch(error){extraReport({taskKey:key,label:automationTasks.find(t=>t.key===key).label,ok:false,error:error.message});}
        }
        await checkMilitary();
        const activityServices = { armsRaceRewards:militaryRewards, riverScore:riverActivity, riverPass:riverActivity, edictPass:edictPassActivity, seasonChest:openSeasonChests,
          riverHelp:riverActivity, compassDaily:compassActivity, compassAdGift:compassActivity, compassSpin:compassActivity, compassReward:compassActivity,
          merchantTrade:merchantActivity, merchantRewards:merchantActivity, beautyVotes:beautyActivity, beautyGift:beautyActivity };
        for (const [key,service] of Object.entries(activityServices)) {
          await checkFactoryDue({ checkpoint: true });
          if (key === 'armsRaceRewards' && getSettings()?.military?.enabled) continue;
          if (!settings && (key === 'compassSpin' || key === 'seasonChest')) continue;
          if (key === 'merchantTrade') { await checkMerchant(); continue; }
          if (!serviceEnabled(key)) continue;
          const label=automationTasks.find(task=>task.key===key).label;
          let reported=false;
          const report=entry=>{
            reported=true;
            const result={...entry,taskKey:key};
            summary.tasks.results.push(result);
            if (!entry.skipped) summary.tasks.planned++;
            logReward(result,'活动');
          };
          try {
            // 海商王每轮仅一步，截止余量计入轮间等待和已观察的整轮耗时。
            const workSeconds = Math.max(merchantRoundSeconds, Math.ceil((Date.now() - roundStartedMs) / 1000));
            await service(client,config,{...adChannel,player,key,label,ledger:usageLedger,scheduler:rewards,settings:getSettings,
              get everyMs() { return getEveryMs() + workSeconds * 1000; },
              freeOnly:key==='riverHelp'&&!active(key),enabled:()=>serviceActive(key),report});
            if (!reported) report({label,skipped:true,reason:'已检查，当前没有可领取的新增奖励'});
          } catch(error) {report({label,ok:false,error:error.message});}
        }
        if(enabled('festivalSign')||serviceEnabled('festivalFreeGift'))try{await observed(['festivalSign','festivalFreeGift'],()=>claimLinkageFree(client,config,{player,enabled:serviceActive,ledger:usageLedger,report:extraReport}));}catch(error){phaseFailure('tasks','酆都免费奖励',error);}
        if (adEnabled('heroAdRecruit') || adEnabled('antiqueAdRecruit')) {
          try {
            await observed(['heroAdRecruit','antiqueAdRecruit'], () => recruitWithSkipAds(client, config, {
              ...adChannel, player, getSettings, enabled: adEnabled, dailyOnly: key => !enabled(key), ledger: usageLedger,
              report: entry => extraReport({ ...entry, taskKey: adKey(entry.taskKey) }), scheduler: rewards,
            }));
          } catch (error) { phaseFailure('tasks','免广告招募',error); }
        }
      }
      await checkFactoryDue({ checkpoint: true });
      if (isEnabled && enabled('heroRecruitRewards')) {
        await serviceHeroRecruitRewards(client, config, { player, enabled, scheduler: rewards, report(entry) {
          summary.tasks.results.push(entry);
          if (!entry.skipped) summary.tasks.planned++;
          logReward({...entry,taskKey:'heroRecruitRewards'}, '英雄招募');
        } });
      }
      if (isEnabled) {
        // 保存的旧开关仍可用；有详细配置时，重叠协议统一走新账本，防止跨入口重发。
        const report = serviceReport('tasks', '兼容领奖');
        const mapped = new Set(['worldOnline','tradeTasks','worldBossDamage','vipDaily','campaignReports','weekChipFree','weekUniqueFree','festivalActive','snowballFree']);
        const rewardActive = key => legacyActive(key) &&
          !['guildTitleReward','heroRecruitRewards'].includes(key) &&
          !(getSettings() && (mapped.has(key) || ['festivalSign','compassSpin','weekHeroStar','weekOrderSubmit'].includes(key)));
        const rewardEnabled = key => rewardActive(key) && rewards.due(key);
        const festivalDue = new Set(festivalRewardKeys.filter(rewardEnabled));
        const weeklyDue = new Set(weeklyRewardKeys.filter(rewardEnabled));
        if (festivalDue.size) {
          try { await claimFestivalRewards(client, config, key=>festivalDue.has(key)&&rewardActive(key), report, rewards,
            (row, type) => !getSettings() || type !== 6, {spinCount:getCompassSpinCount()}); }
          catch(error) { phaseFailure('tasks','活动免费奖励',error); }
        }
        if (weeklyDue.size) {
          try { await claimWeeklyRewards(client, config, await weekSchedule(client), key=>weeklyDue.has(key)&&rewardActive(key), report, {scheduler:rewards,readOrder:readWeekOrder,player}); }
          catch(error) { phaseFailure('tasks','周活动免费奖励',error); }
        }
        if (!settings && rewardEnabled('vipDaily')) {
          try { await claimLegacyVipDaily(client,config,player,rewardActive,report,rewards); }
          catch(error) { phaseFailure('tasks','VIP免费奖励',error); }
        }
        if (enabled('openRankRewards')) {
          try {
            if (!settings) await claimOpenRanks(client,config,player,active,report,rewards);
            else for (const type of [1,2]) await claimOpenRank(client,config,{player,enabled:()=>active('openRankRewards'),ledger:usageLedger,report:entry=>report({...entry,key:'openRankRewards'})},type);
          } catch(error) { phaseFailure('tasks','开服冲榜奖励',error); }
        }
        if (extraRewardKeys.some(rewardEnabled)) await claimExtraRewards(client,config,player,rewardEnabled,report,rewards,rewardActive);
        if (settings && enabled('weekOrderSubmit')) {
          try {
            await runAutomaticWeekOrder(client,config,{player,getSettings,ledger:usageLedger,
              enabled:()=>active('weekOrderSubmit'),report});
          } catch(error) { report({key:'weekOrderSubmit',label:'不差钱商人订单',ok:false,
            ...(error.code==='AUTOMATION_SKIP'?{skipped:true,reason:error.message}:{}),error:error.message}); }
        }
      }
      for (const key of ['radarAuto','radarRepair','equipmentCollect','equipmentCraft','museumCollect','museumExplore','museumAchievements','petCollect','petBreed','treasureLoot','heroGrowth']) {
        const reason = takeoverReason(key);
        if (enabled(key) && reason) serviceReport('dailies', reason)({key, skipped:true, reason:'由游戏配置中的' + reason + '接管'});
      }
      // 兼容主分支原有的联盟、装备、博物馆、海兽、成长和巨轮服务。
      // 新版调度服务与这些入口共享同一个账号队列；只有显式开启旧开关时才执行，避免重复请求。
      await checkFactoryDue({ checkpoint: true });
      if (isEnabled && legacyEnabled('guildOrders')) {
        try { await serviceGuildOrders(client, protocol, config, { player, ledger:usageLedger, enabled: () => legacyActive('guildOrders'), scheduler: rewards, report: serviceReport('dailies', '联盟订单') }); }
        catch (error) { phaseFailure('dailies', '联盟订单检查', error); }
      }
      if (isEnabled && legacyEnabled('guildAidHelp')) {
        try { await serviceGuildAid(client, protocol, config, { player, enabled: () => legacyActive('guildAidHelp'), scheduler: rewards, report: serviceReport('dailies', '联盟互助') }); }
        catch (error) { phaseFailure('dailies', '联盟互助检查', error); }
      }
      if (isEnabled && ['equipmentCollect', 'equipmentCraft'].some(legacyEnabled)) {
        try { await serviceEquipmentCrafting(client, config, { player, enabled: legacyActive, scheduler: rewards, report: serviceReport('world', '装备制造') }); }
        catch (error) { phaseFailure('world', '装备厂检查', error); }
      }
      await checkFactoryDue({ checkpoint: true });
      if (isEnabled && ['radarAuto', 'radarRepair'].some(legacyEnabled)) {
        try {
          if (getSettings()?.cityWar.reserveDuringWar || getSettings()?.cityWar.exclusiveDuringWar) await checkCityWar();
          if (!warExclusiveActive()) await serviceRadar(client, protocol, config, { player, enabled: legacyActive, scheduler: rewards, report: serviceReport('dailies', '联盟情报') });
        }
        catch (error) { phaseFailure('dailies', '联盟情报检查', error); }
      }
      if (getSettings()?.cityWar.exclusiveDuringWar) await checkCityWar();
      await checkLegacyTreasure();
      if (isEnabled && ['museumCollect', 'museumExplore'].some(legacyEnabled)) {
        try { await serviceMuseum(client, protocol, config, { player, enabled: legacyActive, scheduler: rewards, report: serviceReport('dailies', '博物馆') }); }
        catch (error) { phaseFailure('dailies', '博物馆探险检查', error); }
      }
      if (isEnabled && ['petCollect', 'petBreed'].some(legacyEnabled)) {
        try { await servicePetBreeding(client, protocol, config, { player, enabled: legacyActive, scheduler: rewards, report: serviceReport('world', '海兽培育') }); }
        catch (error) { phaseFailure('world', '海兽培育检查', error); }
      }
      if (isEnabled && legacyEnabled('heroGrowth')) {
        try { await serviceHeroGrowth(client, protocol, config, { player, enabled: () => legacyActive('heroGrowth'), scheduler: rewards, report: serviceReport('dailies', '成长') }); }
        catch (error) { phaseFailure('dailies', '英雄成长检查', error); }
      }
      await checkFactoryDue({ checkpoint: true });
      await runChallengeRound(client, config, { ...challengeOptions, mode: 'progression', report: serviceReport('dailies', '推关与试炼') });
      await checkFactoryDue({ checkpoint: true });
      if (!getSettings()?.progression && isEnabled && legacyEnabled('stageAuto')) {
        try { await serviceStageAuto(client, config, { player, enabled: () => legacyActive('stageAuto'), scheduler: rewards, isBusy: isStageBusy, report: serviceReport('dailies', '成长') }); }
        catch (error) { phaseFailure('dailies', '主线推关检查', error); }
      }
      if (isEnabled && groupEnabled('藏品')) {
        try {
          await observed(['freeAntiqueRecruit','antiqueRecruitRewards'],()=>serviceAntiqueRecruit(client, config, { player, enabled, scheduler: rewards, report(entry) {
            summary.tasks.results.push(entry);
            if (!entry.skipped) summary.tasks.planned++;
            if (!entry.skipped || antiqueWait.get(entry.key) !== entry.reason) logReward(entry, '藏品');
            if (entry.skipped) antiqueWait.set(entry.key, entry.reason);
            else antiqueWait.delete(entry.key);
          } }));
        } catch (error) { phaseFailure('tasks', '藏品招募检查', error); }
      }
      for (const key of antiqueWait.keys()) if (!isEnabled(key)) antiqueWait.delete(key);
      if (isEnabled && enabled('fishEnhance')) {
        try {
          const reserve = getFishingGoldReserve();
          const entry = await upgradeFishingOnce(client, config, {
            playerLevel: player?.level, reserveGold: reserve,
            enabled: () => enabled('fishEnhance') && reserve === getFishingGoldReserve(),
            targetLevel: settings?.gather.targetLevel ?? Infinity,
            beforeAction: guard.before, afterAction: guard.after, cancelAction: guard.cancel,
          });
          summary.tasks.results.push(entry);
          if (!entry.skipped) summary.tasks.planned++;
          if (!entry.skipped || entry.reason !== lastFishUpgradeWait) logReward({...entry,taskKey:'fishEnhance'}, '钓鱼');
          rewards?.observe('fishEnhance',entry.reason||entry.error||entry.label||'已检查',entry.ok?'ok':entry.skipped?'waiting':'error');rewards?.expect('fishEnhance',rewards.now()+Math.ceil(getEveryMs()/1000));
          lastFishUpgradeWait = entry.reason;
        } catch (error) { phaseFailure('tasks', '钓具养成', error); }
      } else lastFishUpgradeWait = undefined;
      if (isEnabled && enabled('autoFish')) {
        try {
          const bookMode = !!getSettings()?.gather.fishBook;
          const entry = await fishOnce(client, config, () => enabled('autoFish') && (!bookMode || getSettings()?.gather.fishBook), {fishBook:bookMode,onBookComplete:onFishBookComplete});
          summary.tasks.results.push(entry);
          if (!entry.skipped) summary.tasks.planned++;
          if (!entry.skipped || entry.reason !== lastFishWait) logReward({...entry,taskKey:'autoFish'}, '钓鱼');
          rewards?.observe('autoFish',entry.reason||entry.error||entry.label||'已检查',entry.ok?'ok':entry.skipped?'waiting':'error');rewards?.expect('autoFish',rewards.now()+Math.ceil(getEveryMs()/1000));
          lastFishWait = entry.reason;
        } catch (error) { phaseFailure('tasks', '自动钓鱼', error); }
      } else lastFishWait = undefined;
      for (const [key, label] of [['fishBook', '钓鱼图鉴'], ['newbieLogin', '新手七日登录']]) {
        if (!isEnabled || !enabled(key)) continue;
        try {
          await observed([key],()=>claimCollection(client, config, key, enabled, entry => {
            summary.tasks.planned++;
            summary.tasks.results.push(entry);
            logReward({...entry,taskKey:key}, key === 'newbieLogin' ? '活动' : '领奖');
          }, rewards));
        } catch (error) { phaseFailure('tasks', label, error); }
      }
      if (isEnabled && ['evilExpel', 'edict'].some(enabled)) {
        await observed(['evilExpel','edict'],()=>runLinkage(client, config, key=>key!=='compassReward'&&enabled(key), entry => {
          if (!entry.skipped) summary.tasks.planned++;
          summary.tasks.results.push(entry);
          logReward(entry, '活动');
        }));
      }
      if (isEnabled && groupEnabled('船只')) {
        try {
          await observed(['autoDive','diveEnhance','autoSalvage','salvageEnhance'],()=>serviceBoats(client, config, enabled, entry => {
            if (entry.key === 'autoDive' && entry.ok) diveCompleted = true;
            if (!entry.skipped) summary.tasks.planned++;
            summary.tasks.results.push(entry);
            logReward(entry, '船只');
          }, { settings, beforeAction: guard.before, afterAction: guard.after, cancelAction: guard.cancel }));
        } catch (error) { phaseFailure('tasks', '船只检查', error); }
      }
      if (isEnabled && ['weekPass', 'weekGift', 'weekTimes'].some(enabled)) {
        try {
          await observed(['weekPass','weekGift','weekTimes'],()=>claimWeekly(client, config, enabled, entry => {
            if (!entry.skipped) summary.tasks.planned++;
            summary.tasks.results.push(entry);
            logReward(entry, '周期活动');
          }, player?.level, rewards));
        } catch (error) { phaseFailure('tasks', '周活动检查', error); }
      }
      await checkFactoryDue({ checkpoint: true });
      if (groupEnabled('海面')) {
        const adSpeedUpResults = [];
        const adSpeedUpKeys = ['adSpeedUpProduce', 'adSpeedUpBuilding', 'adSpeedUpMuseum'];
        if (isEnabled && adSpeedUpKeys.some(enabled)) {
          try {
            await observed(adSpeedUpKeys, () => claimAdSpeedUps(client, config, { ...adContext, report(entry) {
              adSpeedUpResults.push(entry);
              stepLog('world')({ ...entry, title: entry.label });
            } }));
          } catch (error) { phaseFailure('world', '广告加速', error); }
        }
        const usesOrders = allowWorld('finishOrder') || allowWorld('denyOrder');
        const factoryReadVersion = factorySchedule.version();
        const survey = await surveyWorld(client, protocol, { config, player,
          residentSettings: usesOrders ? settings : null,
          includeCargo: needsCargoDemand(settings) || (!!isEnabled && enabled('cargo') && (allowWorld('startProduce') || usesOrders)),
          includeWeekOrder: needsCargoDemand(settings) || usesOrders || allowWorld('startProduce') || allowWorld('weekFactory') || allowWorld('farm') || allowWorld('upgrade') });
        if (settings && (allowWorld('startProduce') || allowWorld('farm') || settings.factory.speedUpSources.length > 0)) {
          const extra = await surveyBaseAutomation(client, protocol, config, player, settings, survey, { ledger: usageLedger, enabled: () => !stop.aborted && client.connected !== false });
          extraDemand = baseDemands(extra, config, settings);
        }
        if (factorySchedule.active())
          factorySchedule.checked(survey.factories, { version: factoryReadVersion, slots: survey.factorySlots, progressed: true });
        const plan = planWorld(survey, { config, enabled: allowWorld,
          settings, usage: usage(), extraDemand,
          allowSpeedUp: isEnabled ? enabled('speedUp') : allowSpeedUp,
          allowReroll: isEnabled ? enabled('denyOrder') : allowReroll,
          minOrderExp: settings ? settings.resident.minExp : isEnabled && enabled('denyOrder') ? null : 0,
        });
        for(const key of ['collect','finishUpgrade','build','buildSupply','upgrade','finishOrder','startProduce','weekFactory','farm','speedUp','denyOrder'])if(enabled(key)){
          const actions=plan.actions.filter(a=>worldTaskKey(a.kind)===key);
          rewards?.observe(key,actions.length?'本次计划 '+actions.length+' 项，执行结果见日志':'已读取基地状态，当前无符合设置的可执行动作');
          rewards?.expect(key,rewards.now()+Math.ceil(getEveryMs()/1000));
        }
        summary.world = { ...summary.world, planned: summary.world.planned + plan.actions.length + adSpeedUpResults.filter(entry => !entry.skipped).length, population: survey.population + '/' + survey.maxPopulation,
          notes: [...(summary.world.notes ?? []), ...survey.notes, ...plan.notes], results: [...summary.world.results, ...adSpeedUpResults] };
        const nextWait = new Map();
        if (isEnabled && allowWorld('finishOrder')) {
          for (const decision of plan.orderDecisions) {
            if (!['reserved', 'unknown', 'refreshing', 'military', 'missing', 'filtered'].includes(decision.status)) continue;
            const order = survey.orders.find(o => o.index === decision.index);
            const title = (order?.workerName || '未知居民') + '的订单 #' + decision.index;
            const message = title + ' · ' + decision.reason;
            nextWait.set(decision.index, message);
            if (residentWait.get(decision.index) !== message) stepLog('world')({ title, skipped: true, reason: decision.reason });
          }
        }
        residentWait = nextWait;
        if (isEnabled && enabled('upgrade') && plan.upgradeReasons.length)
          stepLog('world')({ taskKey:'upgrade',title:'建筑升级检查',reason:plan.upgradeReasons.join('；'),skipped:true });
        if (isEnabled && enabled('antiqueFloaters')) {
          try {
            await collectAntiqueFloaters(client,config,{enabled:()=>enabled('antiqueFloaters'),ledger:usageLedger,report(entry){
              summary.world.results.push(entry);if(!entry.skipped)summary.world.planned++;stepLog('world')({...entry,title:entry.label});
            }});
          } catch(error){phaseFailure('world','海面藏品宝箱打捞',error);}
        }
        if (isEnabled && enabled('floaters')) {
          try {
            await observed(['floaters'],()=>collectFloaters(client, config, survey.floaters, enabled, entry => {
              summary.world.planned++;
              summary.world.results.push(entry);
              stepLog('world')({ ...entry,taskKey:'floaters', title: entry.label });
            }, { settings }));
          } catch (error) { phaseFailure('world', '漂浮物拾取', error); }
        }
        if (plan.actions.length) {
          const result = await runWorldRound(client, protocol, plan, { ...harvestOptions,
            allowMutate, enabled: allowWorld, rejected: rejected.world, onStep: stepLog('world'),
          });
          summary.world.planned += result.followupCount;
          summary.world.results.push(...result.results);
          if (isEnabled && result.results.some(e => e.ok && ['finishOrder','negotiateOrder'].includes(e.step?.kind))) {
            rewards.clear('orderDaily');
            await claimOrderProgress(client, protocol, { config, player, scheduler: rewards,
              enabled: () => active('tasks') && getSettings()?.loop.world && getSettings().resident.rewards, report: logReward });
          }
        }
        if (factorySchedule.active() || isEnabled && (enabled('upgrade') || enabled('weekFactory'))) {
          try {
            const factoryVersion = factorySchedule.version();
            const after = normalize(await client.request('OnWaterRequest', {}));
            if (factorySchedule.active()) factorySchedule.checked(after.building, { version: factoryVersion,
              slots: survey.factorySlots, progressed: factoryProgress(summary.world.results) });
            if (enabled('upgrade') || enabled('weekFactory')) {
              summary.world.upgrades = [];
              for (const entry of summary.world.results) {
                if (!['finishUpgrade', 'upgrade', 'weekFactory'].includes(entry.step?.kind)) continue;
                const id = entry.step.body.buildingId;
                const before = survey.buildings.find(b => b.buildingId === id);
                const current = after.building?.find(b => b.buildingId === id);
                const detail = !entry.ok ? entry.error : !current ? '未返回建筑状态' :
                  current.level > before.level ? '已升至 ' + current.level + ' 级' :
                  current.buildStartTime || current.buildFinishTime ? '已开工，当前 ' + before.level + ' 级' :
                  '服务器未确认升级，当前 ' + current.level + ' 级';
                const title = displayBuilding(config, before) + '：' + detail;
                summary.world.upgrades.push(title);
                if (entry.ok) stepLog('world')({ title, ok: true });
              }
            }
            if (allowWorld('startProduce')) {
              summary.world.factories = [];
              for (const b of survey.factories) {
                const factory = after.building?.find(row => row.buildingId === b.buildingId)?.factory;
                const before = b.factory.factoryQ?.length ?? 0;
                const count = factory ? factory.factoryQ?.length ?? 0 : null;
                const reasons = [];
                if (count !== survey.factorySlots) {
                  for (const entry of summary.world.results) {
                    if (!entry.ok && entry.step?.kind === 'startProduce' && entry.step.body.buildingId === b.buildingId)
                      reasons.push(entry.error);
                  }
                  if (plan.factoryReasons.has(b.buildingId)) reasons.push(plan.factoryReasons.get(b.buildingId));
                  const collected = summary.world.results.some(e => e.ok && e.step?.kind === 'gainFactory' && e.step.body.buildingId === b.buildingId);
                  const finished = f => (f?.finishedProducts ?? []).reduce((n, item) => n + Number(item.num), 0);
                  const newlyFinished = finished(factory) - (collected ? 0 : finished(b.factory));
                  if (newlyFinished > 0) reasons.push('核对时已有 ' + newlyFinished + ' 件在本轮完工，腾出了生产格');
                  if (!reasons.length) reasons.push(factory ? '排产后队列数量与计划不一致，下轮重新核对' : '服务端未返回工厂状态');
                }
                const queue = count === null ? '未能核对生产格' : count === survey.factorySlots
                  ? '已排满 ' + count + ' 个生产格'
                  : '正在生产 ' + count + ' 格，空闲 ' + Math.max(0, survey.factorySlots - count) + ' 格';
                const title = displayBuilding(config, b) + '：' + queue + (reasons.length ? '。' + [...new Set(reasons)].join('；') : '');
                summary.world.factories.push(title);
                if (count !== before || count !== survey.factorySlots) stepLog('world')({ title,taskKey:'startProduce',skipped:true,reason:title });
              }
            }
            publishFactoryDeadline();
          } catch (error) { factorySchedule.failed(); publishFactoryDeadline(); phaseFailure('world', '核对海面建筑状态', error); }
        }
        if (isEnabled && enabled('cargo') && player?.level >= (config?.tables?.CargoUnlockCfg?.data[0]?.playerLevel ?? 9)) {
          try {
            await serviceCargo(client, config, { player, enabled: () => enabled('cargo'), getSettings, ledger: usageLedger,
              beforeAction: guard.before, afterAction: guard.after, cancelAction: guard.cancel, log(title, details) {
              const entry = { title, taskKey: 'cargo', ok: !details?.skipped, ...details };
              summary.world.planned++;
              summary.world.results.push(entry);
              stepLog('world')(entry);
            } });
          } catch (error) { phaseFailure('world', '贸易港', error); }
        }
      }
      await checkFactoryDue({ checkpoint: true });
      await checkBase();
      async function checkBase() {
        const latest = getSettings();
        if (hasBaseWork(latest)) {
          try {
            const survey = await surveyWorld(client, protocol, { config, player, includeWeekOrder: false });
            const extra = await surveyBaseAutomation(client, protocol, config, player, latest, survey, { ledger: usageLedger, enabled: () => !stop.aborted && client.connected !== false });
            if (latest !== getSettings()) return;
            const plan = planBaseAutomation(extra, config, latest, usage(), { diveCompleted });
            if (plan.trips) {
              museumWaiting = plan.trips.supplying || plan.trips.waits.length > 0;
              museumAt = plan.trips.nextAt * 1000 - (client.serverClockOffsetMs || 0);
              const info = [...plan.trips.starts.map(t=>t.label),...plan.trips.notes].join('，');
              const reason = info || plan.notesBySetting['museum.enabled']?.join('，') || '等待下一次探宝状态同步';
              if (!plan.trips.starts.length && !plan.actions.some(a=>a.kind==='museumComplete'))
                stepLog('world')({ taskKey:'dailyMode.museum',title:'博物馆探险',skipped:true,reason });
              rewards?.observe('dailyMode.museum',reason);
              rewards?.expect('dailyMode.museum',Math.min(plan.trips.nextAt,rewards.now()+Math.ceil(getEveryMs()/1000)));
            }
            observeBaseAutomationPlan(rewards, plan, latest, getEveryMs());
            const results = await runBaseAutomation(client, protocol, config, plan, { player, getSettings, ledger: usageLedger,
              enabled: () => !stop.aborted && client.connected, onStep: stepLog('world') });
            if (plan.trips && results.some(r=>r.step?.kind==='museumComplete' && r.ok)) museumAt=Date.now();
            summary.world.planned += plan.actions.length;
            summary.world.results.push(...results);
            summary.world.notes = [...(summary.world.notes ?? []), ...plan.notes];
          } catch (error) { phaseFailure('world', '基地设置执行', error); }
        }
      }
      await checkFactoryDue({ checkpoint: true });
      if (getSettings()?.loop.heroes && getSettings().heroes.enabled && !stop.aborted) {
        try {
          const list = normalize(await client.request('AllHeroRequest', {}, 'AllHeroResponse'));
          const bag = normalize(await client.request('AllItemRequest', {}, 'AllItemResponse'));
          const inventory = new Map((bag.items ?? []).map(item => [item.itemId, Number(item.num)]));
          rewards?.observe('loop.heroes','已读取英雄与库存，检查养成条件');rewards?.expect('loop.heroes',rewards.now()+Math.ceil(getEveryMs()/1000));
          const plan = planHeroes({ config, heroes: list.heroes ?? [], itemNum: id => inventory.get(id) ?? 0, playerLevel: player?.level ?? 1, settings: getSettings(),
            allowStars: !militaryHold(client, 'HeroStarUpRequest') });
          const results = await runHeroPlan(client, protocol, plan, { allowMutate, getSettings, beforeAction: guard.before, afterAction: guard.after, cancelAction: guard.cancel,
            enabled: () => !stop.aborted && client.connected && getSettings()?.loop.heroes,
            onStep: entry => stepLog('tasks')({ ...entry, category: '英雄', title: `${entry.step.heroId} ${entry.step.kind === 'level' ? '升级' : entry.step.kind === 'star' ? '升星' : '技能升级'}` }) });
          summary.tasks.planned += results.length;
          summary.tasks.results.push(...results);
        } catch (error) { phaseFailure('tasks', '自动英雄养成', error); }
      }
      await checkForge();
      await checkFactoryDue({ checkpoint: true });
      await checkAntique();
      await checkExtended();
      await checkHomeland();
      await checkDispatch();
      if (daily()) {
        try {
          await runDailyMode(client,protocol,config,player,{getSettings,enabled:daily,ledger:usageLedger,scheduler:rewards,
            challengeOptions,mutualBusy,canDispatch:()=>!warExclusiveActive(),
            canUseFleet:id=>!dispatchReservationReason(client,getSettings(),'radar',id),
            report:serviceReport('dailies','每日任务模式')});
        } catch (error) { phaseFailure('dailies','每日任务模式',error); }
      }
      await checkFactoryDue({ checkpoint: true });
    });
    mainRoundFinished = true;
    if (!scheduler.active()) break;

    merchantRoundSeconds = Math.max(merchantRoundSeconds, Math.ceil((Date.now() - roundStartedMs) / 1000));
    history.push(summary);
    if (!Number.isFinite(total) && history.length > 50) history.shift();
    onRound?.(summary);
    if (round >= total) {
      while (scheduler.active() && bossPresetPending(usageLedger, player)) {
        const due = bossPresetNext();
        if (!Number.isFinite(due)) break;
        await scheduler.waitUntil(Math.max(Date.now() + 100, due));
        await scheduler.runDue('bossPresetFinish', bossPresetNext, checkBossPreset);
      }
    }
    if (round < total && !stop.aborted) {
      try {
        const nextRound = Date.now() + getEveryMs();
        let upgradeAt = Date.now() + 30_000;
        while (scheduler.active() && Date.now() < nextRound) {
          const activityAt = activityVersion !== roundActivityVersion ? 0
            : nextActivityBoundary(client, activityConfigured, roundStartedMs);
          const afkAt = isEnabled && afkEnabled() ? (afkDeadline ?? Date.now() + 60_000) : Infinity;
          const wakeAt = Math.min(nextRound, activityAt, museumAt, factorySchedule.nextAt(), siliconNext(), extendedNext(), homelandNext(), merchantNext(), fieldsNext(), stationNext(), doubleRewardNext(), militaryNext(), arenaNext(), leagueNext(), bossPresetNext(), dispatchSettingsPending ? 0 : Infinity,
            fleetMaintenanceEnabled(getSettings()) ? maintenanceAt : Infinity,
            getSettings()?.radar.runEnabled !== false && getSettings()?.radar.enabled ? radarAt : Infinity,
            isEnabled && enabled('upgrade') ? upgradeAt : Infinity,
            treasureNext(), welfareNext(),
            cityWarEnabled(getSettings()) ? cityWarAt : Infinity,
            forgeEnabled(getSettings()) ? forgeAt : Infinity,
            antiqueEnabled(getSettings()) ? antiqueAt : Infinity, afkAt);
          if (wakeAt > Date.now()) await scheduler.waitUntil(wakeAt);
          if (!scheduler.active() || Date.now() >= nextRound) break;
          if (museumAt <= Date.now()) break; // Material ready, trip released, or waiting limit reached.
          if (activityVersion !== roundActivityVersion || activityAt <= Date.now()) {
            for (const key of activityTimeTasks) rewards?.clearTask(key);
            break;
          }
          // 推送或保存设置可能早于原定时间唤醒；必须重读当前到期时间与开关。
          await scheduler.runDue('arenaRush', arenaNext, checkArenaRush);
          await scheduler.runDue('military', militaryNext, checkMilitary);
          await scheduler.runDue('leagueRank', leagueNext, checkLeagueRank);
          await scheduler.runDue('onlineWelfare', welfareNext, checkOnlineWelfare);
          const checkUpgrade = !!isEnabled && enabled('upgrade') && upgradeAt <= Date.now();
          if (factorySchedule.due() || checkUpgrade) {
            await scheduler.runDue('factory', () => Math.min(factorySchedule.nextAt(),
              isEnabled && enabled('upgrade') ? upgradeAt : Infinity), () => checkFactoryDue({ checkUpgrade }));
            if (checkUpgrade) upgradeAt = Date.now() + 30_000;
          }
          await scheduler.runDue('merchant', merchantNext, checkMerchant);
          await scheduler.runDue('worldOnlineDouble', doubleRewardNext, checkDoubleReward);
          await scheduler.runDue('extended', extendedNext, checkExtended);
          await scheduler.runDue('homeland', homelandNext, checkHomeland);
          const dispatchNext = () => Math.min(siliconNext(), fieldsNext(), stationNext(), bossPresetNext(),
            fleetMaintenanceEnabled(getSettings()) ? maintenanceAt : Infinity,
            getSettings()?.radar.runEnabled !== false && getSettings()?.radar.enabled ? radarAt : Infinity,
            cityWarEnabled(getSettings()) ? cityWarAt : Infinity,
            treasureNext());
          await scheduler.runDue('dispatch', () => dispatchSettingsPending ? 0 : dispatchNext(), async () => {
            dispatchSettingsPending = false;
            await checkDispatch();
          });
          await scheduler.runDue('forge', () => forgeEnabled(getSettings()) ? forgeAt : Infinity, checkForge);
          await scheduler.runDue('antique', () => antiqueEnabled(getSettings()) ? antiqueAt : Infinity, checkAntique);
          if (afkAt <= Date.now() && afkEnabled()) {
            afkDeadline = undefined;
            await scheduler.runDue('afk', () => afkEnabled() ? afkAt : Infinity, async () => {
              if (!afkEnabled()) return;
              await claimRewards(client, protocol, config, logReward, key => key === 'afk' && afkEnabled(), rememberDeadline, rewards, player, { settings: getSettings() });
              try { await claimAfkAdNow(); } catch (error) { phaseFailure('tasks', '闯关挂机广告收益', error); }
            });
            if (!afkDeadline || afkDeadline <= Date.now()) afkDeadline = Date.now() + 60_000;
          }
        }
      }
      catch (error) { if (!stop.aborted) throw error; }
    }
  }
  } finally {
    scheduler.dispose();
  }

  return { history, rejected };
}

export function formatLoopStep(entry) {
  const category = entry.category ?? ({ tasks: '任务', dailies: '日常', world: '海面' })[entry.phase] ?? '挂机';
  const title = entry.step?.label || entry.title || entry.label;
  const action = [title, entry.note && entry.note !== title ? entry.note : null].filter(Boolean).join(' · ') || '检查任务';
  const message = category + ' · ' + action;
  if (entry.status==='pending'||entry.status==='unknown') return message+' · 等待确认：'+(entry.reason||'保留记录，不重复提交');
  if (entry.skipped) {
    const reason = entry.reason || entry.error;
    if(reason===title)return category+' · '+reason+'（等待）';
    return message + '已跳过' + (reason ? '：' + reason : '');
  }
  if (entry.ok === false) return message + '失败：' + (entry.error || '未返回原因');
  if(entry.status==='confirmed')return message+'（已确认）';
  if ('sent' in entry) return message + '（已发送）';
  return message;
}

export function formatLoopRound(summary) {
  const results = [...summary.tasks.results, ...summary.dailies.results, ...summary.world.results];
  const skipped = results.filter(entry => entry.skipped).length;
  const failed = results.filter(entry => !entry.skipped && entry.ok === false && !['unknown','pending'].includes(entry.status)).length;
  const sent = results.filter(entry => !entry.skipped && entry.ok && 'sent' in entry).length;
  const done = results.filter(entry => !entry.skipped && entry.ok && !('sent' in entry)).length;
  const pending=results.filter(entry=>['pending','unknown'].includes(entry.status)).length;
  const counts = [];
  if(pending)counts.push('待确认 '+pending+' 项');
  if (done) counts.push('完成 ' + done + ' 项');
  if (sent) counts.push('已发送 ' + sent + ' 项');
  if (skipped) counts.push('跳过 ' + skipped + ' 项');
  if (failed) counts.push('失败 ' + failed + ' 项');
  return '挂机第 ' + summary.round + ' 轮结束 · ' + (counts.join('，') || '本轮没有可执行的操作')
    + (summary.world.population ? ' · 人口 ' + summary.world.population : '');
}
