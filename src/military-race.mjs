import { withReviewedMilitaryStep } from './military-reservations.mjs';
import { clock, dayOf, digest, natural, positive, read, table } from './activity-actions.mjs';
import { exactAutomationId, createActionGuard, resourceReserve } from './automation-policy.mjs';
import { militaryState, militaryCalendar, militaryPlan } from './military-plan.mjs';
import { militaryActions, militaryScore } from './military-actions.mjs';
import { militaryRewards, rankWindow } from './seasonal-activities.mjs';
import { farmInventory } from './farm-planting.mjs';
import { readGuildOrderView } from './guild-orders.mjs';
import { surveyWorld, planWorld } from './world.mjs';
import { rewardData } from './missing-rewards.mjs';
import { readAntiqueUpgrade } from './antique-upgrade.mjs';
import { watchSiliconMining } from './silicon-mining.mjs';

const owner = (player) => [exactAutomationId(player.worldId), exactAutomationId(player.playerId)].join('/');
const counter = (state, id) => 'arms' + digest([state.subjectId, state.settleTime, id]);
const goalPolicy = (s) =>
  JSON.stringify([
    s.military,
    s.resources,
    s.loop.dailies,
    s.dailies.enabled,
    s.forge,
    s.antique,
    s.heroes,
    s.alliance,
    s.resident,
    s.factory.disabledTypes
  ]);
const dailyCounter = id => id === '加速器' ? 'militaryAccelerators' : id === 'RUBY' ? 'militaryDiamonds' : null;
const authorized = (p, state) =>
  p.budgetSettle === state.settleTime && p.budgetSubject === state.subjectId && p.budgetDay === state.dayStamp;

function allowance(settings, state, id) {
  const p = settings.military,
    current = authorized(p, state);
  // 当期授权可单独使用或收紧长期预算，过期后恢复长期预算。种田专用策略禁用钻石。
  const limit = (daily, period) => current ? Math.min(daily || Infinity, period) : daily ?? 0;
  if (id === '加速器') {
    const daily = state.farm ? Math.min(4800, p.dailyAcceleratorLimit || 4800) : p.dailyAcceleratorLimit;
    return limit(daily, p.acceleratorLimit);
  }
  if (id === 'RUBY') return !state.farm && settings.resources.allowDiamonds
    ? limit(p.dailyDiamondLimit, p.diamondLimit) : 0;
  return current ? p.materialLimits[id] : undefined;
}

async function inventory(client) {
  const bag = farmInventory(await read(client, 'AllItem'));
  const resources = await read(client, 'AllResource');
  if (!Array.isArray(resources.list)) throw Error('军备资源余额未同步');
  for (const [res, id] of [
    [3, 'GOLD'],
    [4, 'RUBY']
  ]) {
    const entries = resources.list.filter((r) => r.res === res);
    if (entries.length !== 1 || !natural(entries[0].amount)) throw Error('军备金币或钻石余额未同步');
    bag.set(id, entries[0].amount);
  }
  return bag;
}

async function water(client) {
  const raw = await client.request('OnWaterRequest', {}, 'OnWaterResponse');
  const rows = raw?.building?.map((b) => {
    const row = rewardData(b);
    if (row.petServe) row.petServe.petUid = exactAutomationId(b.petServe.petUid);
    return row;
  });
  if (!Array.isArray(rows)) throw Error('建筑状态未同步');
  return rows;
}

const lastRooms = new WeakMap();

async function survey(client, protocol, config, ctx, preview = false) {
  const { player, ledger } = ctx,
    settings = ctx.settings();
  let raw = {},
    estimateOnly = false;
  if (rankWindow(client, config, player)) {
    try {
      raw = await read(client, 'CrossRankInfo');
      if (!raw.grouping && positive(raw.subjectId) && positive(raw.roomLevel) && raw.settleTime > clock(client)) {
        lastRooms.set(client, {
          owner: owner(player),
          day: dayOf(clock(client)),
          subjectId: raw.subjectId,
          roomLevel: raw.roomLevel,
          settleTime: raw.settleTime
        });
      }
    } catch (error) {
      if (!preview || !ctx.enabled() || client.connected === false) throw error;
      const last = lastRooms.get(client),
        now = clock(client),
        today = dayOf(now);
      raw =
        last?.owner === owner(player) && last.day === today && last.settleTime > now
          ? last
          : {
              subjectId: table(config, 'CrossRankWeekCfg').find((row) => row.weekDay === ((today + 3) % 7) + 1)
                ?.subjectId
            };
      estimateOnly = true;
    }
  }
  const state = militaryState(config, raw, player, clock(client), settings);
  const data = {
    player,
    now: clock(client),
    facts: new Map(),
    stock: new Map(),
    records: ledger?.keyRecords() ?? {},
    usage: ledger?.snapshot().counters ?? {},
    buildings: [],
    notes: []
  };
  const pending = Object.entries(data.records).find(
    ([k, r]) =>
      k.startsWith('arms-spend:') &&
      r.details?.owner === owner(player) &&
      (!r.confirmed ||
        (r.details.settleTime === state.settleTime &&
          r.details.subjectId === state.subjectId &&
          (state.score == null || state.score < r.details.score + r.details.gain)))
  );
  const canEstimate = state.open || (estimateOnly && state.theme);
  if (estimateOnly) data.notes.push('榜单暂不可用，仅展示库存可得分。实际名次与领奖进度待同步。');
  if (canEstimate) {
    const balances = await inventory(client);
    data.balances = balances;
    for (const [id, amount] of balances) {
      const limit = allowance(settings, state, id);
      const outstanding = id === 'RUBY' ? (ledger?.pendingCounters?.().diamonds ?? 0) : 0;
      const free = amount - resourceReserve(settings, id) - outstanding;
      const dayLeft = id === 'RUBY' ? settings.resources.diamondDailyLimit - (data.usage.diamonds ?? 0) : Infinity;
      data.stock.set(
        id,
        Math.max(0, Math.min(free, dayLeft, (limit ?? Infinity) -
          Math.max(data.usage[counter(state, id)] ?? 0, data.usage[dailyCounter(id)] ?? 0)))
      );
    }
    data.buildings = await water(client);
    const uses = (id) => state.rules.some((r) => r.accessId === id);
    if (uses('宠物经验消耗')) data.pets = (await read(client, 'AllPet')).pets;
    if (uses('英雄升星')) {
      data.heroes = (await read(client, 'AllHero')).heroes;
      if (data.buildings.some((b) => b.buildingId === '1广播站' && b.level > 0))
        data.recruit = await read(client, 'RecruitInfo');
    }
    if (uses('藏品升星'))
      data.antiques = await readAntiqueUpgrade(client, protocol, config, player, { enabled: ctx.enabled });
    if (uses('国战加速')) {
      data.fleets = (await read(client, 'MyFleets')).fleets;
      data.repairMinutes = watchSiliconMining(client).repairMinutes();
      if (data.repairMinutes == null && data.fleets?.some((f) => f.state === 4))
        data.notes.push('修船累计加速分钟待同步，按最高费率保留钻石预算、最低费率估分。');
      data.notes.push('未来杀敌功勋按实际到账计分。');
    }
    if (uses('订单功勋') && exactAutomationId(player.guildId)) {
      data.guild = await readGuildOrderView(client, protocol, config, { player, enabled: ctx.enabled });
      if (Object.values(data.records).some(r => r.details?.kind === 'allianceRecruit' &&
        r.details.roleKey === data.guild.roleKey && (!r.confirmed ||
          r.details.day === data.guild.day && r.details.doneToday >= data.guild.doneToday))) {
        data.guild.canFinish = false;
        data.guild.reason = '上一笔日常募兵待核对';
      }
      if (data.guild.reason) data.notes.push(data.guild.reason);
    }
    if (uses('居民订单')) {
      const snapshot = await surveyWorld(client, protocol, {
        config,
        player,
        includeCargo: true,
        ordersOnly: true
      });
      const plan = planWorld(snapshot, {
        config,
        settings,
        usage: { counters: data.usage },
        forMilitary: true,
        enabled: (k) => k === 'finishOrder'
      });
      data.resident = {
        survey: snapshot,
        actions: snapshot.orderCheckError ? [] : plan.actions.filter((a) => a.kind === 'finishOrder')
      };
      const unlock = table(config, 'CargoUnlockCfg').find((row) => row.index === 1)?.playerLevel;
      if (positive(unlock) && player.level >= unlock && !snapshot.orderCheckError) {
        data.cargo = (await read(client, 'CargoShips')).ship;
        for (const [id, amount] of snapshot.weekOrder ?? []) {
          data.stock.set(id, Math.max(0, Math.min(data.stock.get(id) ?? 0, (balances.get(id) ?? 0) - amount)));
        }
      }
      data.notes.push('货轮按可装货格和已到港的明确金币奖励估分，在途收益待结算。');
    }
  }
  const chains = canEstimate
    ? militaryActions(config, state, data, settings)
        .map((chain) => {
          const end = chain.findIndex((s) => !protocol?.[s.request]);
          return end < 0 ? chain : chain.slice(0, end);
        })
        .filter((chain) => chain.length)
    : [];
  const plan = militaryPlan(state, chains, data.stock);
  if (state.farm) data.notes.push('种田日最多 4800 个加速器，不用钻石。本次可用 ' + (data.stock.get('加速器') ?? 0) + ' 个。');
  if (plan.chosen?.batch) data.notes.push('当前批次不能一次补齐五档，将按实际积分逐批补至末档。');
  if (ctx.enabled && !ctx.enabled()) throw Error('军备读取期间账号或设置已变化');
  return { raw, state, data, plan, pending, chains, estimateOnly };
}

export async function readMilitaryRace(client, protocol, config, ctx) {
  const { state, data, plan, pending, chains, estimateOnly } = await survey(client, protocol, config, ctx, true);
  const compact = (p) =>
    p && {
      gain: p.gain,
      missing: p.missing,
      spent: p.spent,
      left: Object.fromEntries(Object.entries(p.spent).map(([id, n]) => [id, (data.balances.get(id) ?? 0) - n])),
      actions: p.actions.map((a) => ({
        label: a.item.label,
        count: a.count,
        costs: a.costs
      }))
    };
  const exp = data.balances?.get('宠物经验') ?? 0;
  return {
    ...state,
    estimateOnly,
    automationEnabled: !!ctx.settings().military.enabled,
    freeCapacity: data.balances ? plan.capacity : null,
    calendar: militaryCalendar(config),
    selected: plan.chosen?.goal ?? null,
    notes: data.notes,
    pending: pending?.[1]?.details?.label ?? null,
    experience:
      state.rules.some((r) => r.accessId === '宠物经验消耗') && data.balances
        ? { amount: exp, theoretical: militaryScore(state.rules, '宠物经验消耗', exp) }
        : null,
    tiers: plan.tiers.map((t) => ({
      goal: t.goal,
      need: t.need,
      free: compact(t.free),
      budget: compact(t.budget)
    })),
    materials: [...new Set(chains.flatMap((chain) => chain.flatMap((s) => s.costs.map(([id]) => id))))].filter(
      (id) => id !== 'RUBY' && id !== '加速器'
    ),
    balances: Object.fromEntries([...(data.balances ?? [])].filter(([id]) => id === 'RUBY' || id === '加速器'))
  };
}

// Read a business fact independently of the planner. Recovery can use the same identity
// and evidence after reconnection, even if the completed action is no longer an option.
async function fact(client, entry, checkingBefore = false) {
  const [kind, id, arg, product] = entry.key.split(':');
  if (kind === 'pet') {
    if (checkingBefore) {
      const station = (await water(client)).find((b) => b.buildingId === id);
      if (station?.petServe?.petUid !== arg) return null;
    }
    return (await read(client, 'AllPet')).pets?.find((p) => exactAutomationId(p.uid) === arg)?.level;
  }
  if (kind === 'hero') return (await read(client, 'AllHero')).heroes?.find((h) => h.heroId === id)?.star;
  if (kind === 'antique' || kind === 'suit') {
    const a = await read(client, 'AllAntique');
    return kind === 'suit'
      ? a.suits?.find((s) => String(s.id) === id)?.level
      : a.antiques?.find((s) => s.id === id)?.star;
  }
  if (kind === 'recruits') return (await read(client, 'RecruitInfo')).hero?.recruitTimes;
  if (kind === 'guildCount') {
    const counters = (await read(client, 'CounterInfo')).counters;
    return Array.isArray(counters)
      ? (counters.find((r) => r.type === 'DAILY_FINISH_GUILD_ORDER')?.num ?? 0)
      : null;
  }
  if (kind === 'cargo' || kind === 'ship') {
    const ships = (await read(client, 'CargoShips')).ship;
    const ship = ships?.find((s) => String(s.index) === id);
    if (!ship) return null;
    if (kind === 'ship') {
      if (checkingBefore && ship.arriveTime !== entry.shipment) return null;
      return ship.status;
    }
    if (ship.status === 1 || ship.status === 2) return 1;
    const slot = ship.orderItem?.[Number(arg)];
    if (!slot || ship.status !== 0) return null;
    if (
      checkingBefore &&
      (slot.asset?.id !== entry.costs[0].id ||
        slot.asset?.num !== entry.costs[0].num ||
        slot.reward?.asset?.filter((a) => a.id === 'GOLD').reduce((n, a) => n + a.num, 0) !== entry.rewardGold)
    )
      return null;
    return slot.filled === true ? 1 : slot.filled === false ? 0 : null;
  }
  if (kind === 'residentCount') return (await read(client, 'OnWater')).orderOfTheDay?.orderNum;
  if (kind === 'fleet') {
    const fleets = (await read(client, 'MyFleets')).fleets;
    const f = fleets?.find((r) => r.buildingId === id);
    if (!f) return null;
    if (f.state === 4 && String(f.repairing?.startTs) === arg) return f.repairing.endTs;
    if (f.state === 2 && String(f.moveStartTs) === arg) return f.moveEndTs;
    return f.state === 0 || f.state === 1 ? 0 : null;
  }
  const b = (await water(client)).find((b) => b.buildingId === id);
  if (!b) return null;
  if (kind === 'breed') return b.petBreed?.breedQ?.filter((j) => j.petId === arg).length;
  if (kind === 'forge') return b.equipMaking?.makeId ?? 0;
  if (kind === 'speed') {
    if (entry.request === 'FarmSpeedUpRequest') return b.farm?.productId === arg ? b.farm.ripeTime : null;
    if (entry.request === 'SpeedMakeEquipRequest')
      return String(b.equipMaking?.makeId) === arg ? b.equipMaking.finishTime : null;
    const jobs = b.factory?.factoryQ;
    if (!Array.isArray(jobs)) return null;
    const j = jobs.find((j) => String(j.idx) === arg);
    return !j ? 0 : j.productId === product ? j.finishTime : null;
  }
  return null;
}

async function confirmed(client, record) {
  const value = await fact(client, record);
  if (!natural(value)) return false;
  if (
    record.less
      ? value >= record.before || (value === 0 && clock(client) >= record.before)
      : record.request === 'RecruitStartRequest' ? value < record.after : value !== record.after
  )
    return false;
  const balances = await inventory(client);
  if (record.debits.every(([id, before, min]) => (balances.get(id) ?? 0) <= before - min)) return true;
  // Free and ad draws also increase recruitTimes. A draw count alone cannot
  // attribute a missing ticket receipt to the paid recruit after a reconnect.
  if (record.request === 'RecruitStartRequest') return false;
  // Passive income may mask a debit. The action-specific state and newly credited
  // score for this same player and period can then settle the complete inventory read.
  const cross = await read(client, 'CrossRankInfo');
  return (
    cross.settleTime === record.settleTime &&
    cross.subjectId === record.subjectId &&
    cross.rankList?.some(
      (r) =>
        exactAutomationId(r.playerId) === record.playerId &&
        natural(r.score) &&
        r.score >= record.score + record.gain
    )
  );
}

function firstStep(selected) {
  const action = selected?.budget.actions[0];
  if (!action) return null;
  const { item } = action;
  const count = item.speedParam && item.priority === 1 ? action.count : 1;
  const units = item.remainder ? action.units : count;
  const body = { ...item.body };
  if (item.speedParam)
    body[item.speedParam] = { type: item.priority === 1 ? 2 : 1, useNum: item.priority === 1 ? count : 0 };
  return {
    ...item,
    body,
    points: item.points * units,
    costs: item.costs.map(([id, n]) => ({ id, num: n * units }))
  };
}

export async function runMilitaryRace(client, protocol, config, ctx) {
  const settings = ctx.settings(),
    policy = goalPolicy(settings),
    epoch = client.connectionEpoch,
    actor = owner(ctx.player);
  const active = () =>
    ctx.enabled() &&
    client.connected !== false &&
    client.connectionEpoch === epoch &&
    owner(ctx.player) === actor &&
    ctx.settings()?.military?.enabled &&
    goalPolicy(ctx.settings()) === policy;
  if (!active() || !ctx.ledger || !rankWindow(client, config, ctx.player)) return;
  const raw = await read(client, 'CrossRankInfo');
  const initial = militaryState(config, raw, ctx.player, clock(client), settings);
  if (!initial.open || initial.target === 'skip') return;
  const summary = s => s.theme + ' · 本人 ' + (s.score ?? '待同步') + ' 分 · 首档 ' + (s.first ?? '待同步') +
    ' 分 · 末档 ' + (s.final ?? '待同步') + ' 分 · 已领 ' + (s.got ?? '?') + '/5 档';
  const alive = () =>
    active() && dayOf(clock(client)) === dayOf(initial.checkedAt) && clock(client) < initial.settleTime;
  await militaryRewards(client, config, {
    ...ctx,
    enabled: alive,
    crossState: raw,
    scoresOnly: !settings.schedule.armsRaceRewards
  });
  if (
    !alive() ||
    (initial.claimed && (initial.target === 'reward' || (initial.rank && initial.rank <= Number(initial.target))))
  ) {
    if (alive()) ctx.report({ skipped: true, label: '军备追分', reason: summary(initial) + '，已达目标' });
    return;
  }
  const { state, data, plan, pending } = await survey(client, protocol, config, { ...ctx, enabled: alive });
  if (!alive() || state.subjectId !== initial.subjectId || state.settleTime !== initial.settleTime) return;
  if (pending) {
    if (!pending[1].confirmed && (await confirmed(client, pending[1].details)))
      ctx.ledger.resolveKey(pending[0], true);
    ctx.report({ skipped: true, label: '军备追分', reason: '等待前次动作、库存及军备积分同步，保留预算' });
    return;
  }
  for (const [key, r] of Object.entries(data.records)) {
    if (
      key.startsWith('arms-spend:') &&
      r.confirmed &&
      r.details?.owner === actor &&
      (r.details.settleTime !== state.settleTime || state.score >= r.details.score + r.details.gain)
    )
      ctx.ledger.releaseCompletedKey(key);
  }
  const step = firstStep(plan.chosen);
  if (!alive()) return;
  if (!step) {
    const budget = state.rules.some(r => r.accessId.endsWith('加速'))
      ? ' · 可用加速器 ' + (data.stock.get('加速器') ?? 0) + ' 个 · 可用钻石 ' + (data.stock.get('RUBY') ?? 0) : '';
    ctx.report({ skipped: true, label: '军备追分', reason: summary(state) + budget +
      (plan.chosen || state.nextScore <= state.score ? '，等待核对领奖' : '，当前库存、预算或队列无法达标') });
    return;
  }
  if (step.costs.some(c => dailyCounter(c.id))) {
    const cost = step.costs[0];
    step.label += ' · ' + cost.id + ' ×' + cost.num + ' · 原积分 ' + state.score + ' · 预计增加 ' + step.points;
  }
  const before = data.facts.get(step.key);
  if (!natural(before)) return;
  const record = {
    owner: actor,
    playerId: exactAutomationId(ctx.player.playerId),
    kind: 'militarySpend',
    label: step.label,
    request: step.request,
    key: step.key,
    after: step.after,
    before,
    less: !!step.less,
    settleTime: state.settleTime,
    subjectId: state.subjectId,
    score: state.score,
    gain: step.points,
    debits: step.costs.map((c) => [
      c.id,
      data.balances.get(c.id),
      c.id === 'RUBY' && step.request === 'SpeedUpRepairRequest' ? 1 : c.num
    ])
  };
  const uniqueKey = 'arms-spend:' + digest(actor);
  if (ctx.ledger.hasKey(uniqueKey)) return;
  const limits = {},
    counters = { militaryActions: 1 };
  for (const c of step.costs) {
    const name = counter(state, c.id);
    counters[name] = c.num;
    const limit = allowance(settings, state, c.id);
    if (limit != null) limits[name] = limit;
    const daily = dailyCounter(c.id);
    if (daily) {
      counters[daily] = c.num;
      limits[daily] = limit;
    }
  }
  if (step.request === 'FillCargoShipRequest') counters.cargoLoads = 1;
  if (step.request === 'MakeEquipRequest') {
    counters.forgeStarts = 1;
    counters.forgeGold = step.costs.find((c) => c.id === 'GOLD')?.num ?? 0;
    limits.forgeStarts = settings.forge.dailyLimit;
    limits.forgeGold = settings.forge.dailyGoldLimit;
  }
  if (step.request === 'AntiqueSuitLevelUpRequest') {
    counters.antiqueGold = step.costs.find((c) => c.id === 'GOLD')?.num ?? 0;
    if (settings.antique.dailyGoldLimit > 0) limits.antiqueGold = settings.antique.dailyGoldLimit;
  }
  if (step.request === 'FinishWorkerOrderRequest') counters.residentOrders = 1;
  if (step.request === 'FinishGuildOrderRequest') counters.guildRecruit = 1;
  const guarded = { ...step, kind: 'military', counters };
  if (step.request === 'FinishWorkerOrderRequest') guarded.counterMinimums = { residentOrders: before };
  if (step.request === 'FinishGuildOrderRequest') {
    guarded.counterMinimums = { guildRecruit: before };
    if (settings.alliance?.recruitDailyLimit > 0) limits.guildRecruit = settings.alliance.recruitDailyLimit;
  }
  const guard = createActionGuard(client, ctx.settings, ctx.ledger, { enabled: alive, player: ctx.player });
  // Recheck the selected object's costs as well as its identity. A refreshed order
  // can occupy the same slot without changing the player's completed-order count.
  if (step.orderKey) {
    if (step.request === 'FinishGuildOrderRequest') {
      const g = await readGuildOrderView(client, protocol, config, { player: ctx.player, enabled: alive });
      if (!g.canFinish || g.orderKey !== step.orderKey || g.cityId !== step.body.cityId) return;
    } else {
      const world = await surveyWorld(client, protocol, {
        config,
        player: ctx.player,
        includeCargo: true,
        ordersOnly: true
      });
      if (
        world.orderCheckError ||
        world.orders.find((o) => o.index === step.body.index)?.orderKey !== step.orderKey
      )
        return;
      const fresh = planWorld(world, {
        config,
        settings,
        usage: { counters: data.usage },
        forMilitary: true,
        enabled: (k) => k === 'finishOrder'
      });
      if (!fresh.actions.some((a) => a.orderKey === step.orderKey)) return;
    }
  }
  const ticket = await withReviewedMilitaryStep(client, step, () => guard.before(guarded, {
    reservation: { limits, record: { uniqueKey, details: record } },
    verifySpend: (c) => confirmed(c, record)
  }));
  let sent = false;
  try {
    if ((await fact(client, step, true)) !== before || !alive() || (step.until && clock(client) >= step.until))
      return;
    if (step.costs.length) {
      const latest = await inventory(client);
      if (step.costs.some((c) => (latest.get(c.id) ?? 0) !== data.balances.get(c.id))) return;
      if (step.body.universal && ['HeroStarUpRequest', 'AntiqueStarUpRequest'].includes(step.request)) {
        const specific = (step.body.heroId ?? step.body.id) + '碎片';
        if ((latest.get(specific) ?? 0) !== (data.balances.get(specific) ?? 0)) return;
      }
    }
    const live = militaryState(config, await read(client, 'CrossRankInfo'), ctx.player, clock(client), settings);
    if (
      !alive() ||
      !live.ready ||
      live.subjectId !== state.subjectId ||
      live.settleTime !== state.settleTime ||
      live.nextScore !== state.nextScore || live.first !== state.first || live.final !== state.final || live.farm !== state.farm ||
      live.score !== state.score ||
      live.got !== state.got ||
      JSON.stringify(live.thresholds) !== JSON.stringify(state.thresholds)
    )
      return;
    if (
      step.speedParam &&
      step.priority === 1 &&
      step.body[step.speedParam].useNum > Math.ceil((step.until - clock(client)) / 60)
    )
      return;
    if (
      step.speedParam &&
      step.priority === 2 &&
      step.costs[0].num !==
        Math.ceil((step.until - clock(client)) / 60) * plan.chosen.budget.actions[0].item.costs[0][1]
    )
      return;
    sent = true;
    const response = step.request.replace(/Request$/, 'Response');
    await withReviewedMilitaryStep(client, step, () => protocol[response]
      ? client.request(step.request, step.body, response, 15000, {beforeSend:alive})
      : client.sendWatch(step.request, step.body, {window:400, beforeSend:alive}));
    const ok = await confirmed(client, record);
    await guard.after(guarded, ticket, ok ? { ok: true } : { ok: false, sent: true });
    ctx.report({
      label: step.label,
      ok,
      status: ok ? 'confirmed' : 'unknown',
      reason: ok ? '已核对动作和资源消耗' : '消费待核对，保留预算'
    });
    if (ok && alive()) await militaryRewards(client, config, { ...ctx, enabled: alive, scoresOnly: true });
    return ok;
  } catch (error) {
    if (sent)
      await guard.cancel(guarded, ticket, {
        notSent: error.notSent === true && error.request === step.request,
        error
      });
    throw error;
  } finally {
    if (!sent) await guard.cancel(guarded, ticket, { notSent: true });
  }
}
