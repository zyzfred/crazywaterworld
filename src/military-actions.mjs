import { natural, positive, table } from './activity-actions.mjs';
import { exactAutomationId } from './automation-policy.mjs';
import { petBreedGoldReserve } from './pet-breeding.mjs';
import { planHeroes } from './heroes.mjs';
import { planAntiqueUpgrade } from './antique-upgrade.mjs';
import { siliconRepairDiamondCost } from './silicon-mining.mjs';

const colors = ['BLUE', 'PURPLE', 'ORANGE', 'RED'];
const descriptions = {
  宠物经验消耗: /^每消耗(\d+)海兽经验$/,
  居民订单: /^完成居民订单或货轮贸易每获取(\d+)金币$/,
  订单功勋: /^联盟城市募兵每获得(\d+)功勋$/,
  英雄招募: /^每消耗(\d+)张英雄招募卡$/,
  宠物培育: /^每次开始培育1只海兽（蓝x(\d+)\/紫x(\d+)\/橙x(\d+)\/红x(\d+)）$/,
  制造装备: /^每次开始锻造1件装备（蓝x(\d+)\/紫x(\d+)\/橙x(\d+)\/红x(\d+)）$/,
  英雄升星: /^每消耗1英雄碎片（蓝x(\d+)\/紫x(\d+)\/橙x(\d+)\/红x(\d+)）$/,
  藏品升星: /^每消耗1藏品碎片（蓝x(\d+)\/紫x(\d+)\/橙x(\d+)\/红x(\d+)）$/,
  藏品升级: /^每消耗(\d+)\/(\d+)\/(\d+)\/(\d+)点\s*蓝\/紫\/橙\/红藏品经验$/,
  种田加速: /^农田种植时每消耗1个加速器或1钻石$/,
  生产加速: /^工厂生产时每消耗1个加速器或1钻石$/,
  装备加速: /^制造装备时每消耗1个加速器或1钻石$/,
  国战加速: /^世界行军或维修舰船时使用1钻石加速$/
};
export function militaryScore(rules, id, amount = 1, color) {
  const rule = rules.find((r) => r.accessId === id);
  const match = descriptions[id]?.exec(rule?.desc ?? '');
  if (!match || !positive(rule.score) || !positive(amount)) return 0;
  const number = Number(match[color ? colors.indexOf(color) + 1 : 1] ?? 1);
  if (!positive(number) || (color && !colors.includes(color))) return 0;
  const units = color && id !== '藏品升级' ? amount * number : Math.floor(amount / number);
  return natural(units * rule.score) ? units * rule.score : 0;
}

export function militaryActions(config, state, data, settings) {
  const { stock, player, buildings, facts, usage, records, now } = data;
  const chains = [];
  const score = (...args) => militaryScore(state.rules, ...args);
  const observe = (key, value) => {
    if (value != null) facts.set(key, value);
    return key;
  };
  const add = (...items) => {
    const chain = [];
    for (const item of items) {
      if (
        !positive(item.points) ||
        (!item.costs?.length && item.request !== 'DrawShipRewardRequest') ||
        !item.costs.every(([id, n]) => typeof id === 'string' && positive(n))
      )
        break;
      chain.push(item);
    }
    if (chain.length) chains.push(chain);
  };
  const uses = (id) => state.rules.some((r) => r.accessId === id);
  const season = Number((BigInt(exactAutomationId(player.worldId) ?? 0) / 1000000n) % 1000n);
  const items = table(config, 'ItemCfg');
  const spend = (key) => stock.get(key) ?? 0;
  const step = (label, request, body, costs, points, key, after, extra = {}) => ({
    label,
    request,
    body,
    costs,
    points,
    key,
    after,
    ...extra
  });

  const rawBalance = (id) => data.balances?.get(id) ?? spend(id);
  function limitStock(id, reserve, remaining = Infinity) {
    stock.set(id, Math.max(0, Math.min(spend(id), rawBalance(id) - reserve, remaining)));
  }
  if (uses('宠物经验消耗')) {
    limitStock('GOLD', petBreedGoldReserve);
    const levels = table(config, 'PetLevelCfg');
    for (const b of buildings) {
      const pet = data.pets?.find(
        (p) => exactAutomationId(p.uid) && exactAutomationId(p.uid) === b.petServe?.petUid
      );
      if (!pet || !positive(pet.level)) continue;
      const key = observe('pet:' + b.buildingId + ':' + pet.uid, pet.level);
      const chain = [];
      for (const row of levels.filter((r) => r.level > pet.level).sort((a, b) => a.level - b.level)) {
        if (
          row.level !== pet.level + chain.length + 1 ||
          row.playerLevel > player.level ||
          row.cost?.[0] !== '宠物经验'
        )
          break;
        chain.push(
          step(
            b.buildingId + ' · ' + pet.petId + ' 升至' + row.level + '级',
            'PetLevelUpRequest',
            { buildingId: b.buildingId },
            [row.cost],
            score('宠物经验消耗', row.cost[1]),
            key,
            row.level
          )
        );
      }
      add(...chain);
    }
    for (const b of buildings.filter((b) => b.petBreed && b.level > 0 && !b.auto && !b.buildFinishTime)) {
      const q = b.petBreed,
        jobs = q.breedQ;
      if (!Array.isArray(jobs) || !Array.isArray(q.maturePets) || q.maturePets.length) continue;
      const configured = table(config, 'BuildingUpgradeCfg')
        .find((r) => r.buildingType === '宠物培育室' && r.level === b.level)
        ?.effect?.find((r) => r[0] === '培育队列')?.[1];
      const slots = Math.min(b.level, q.maxQLength, configured ?? b.level) - jobs.length;
      const slot = 'slots:' + b.buildingId;
      stock.set(slot, Math.max(0, slots));
      for (const recipe of table(config, 'PetBreedCfg').filter((r) => r.season <= season)) {
        const key = observe(
          'breed:' + b.buildingId + ':' + recipe.petId,
          jobs.filter((j) => j.petId === recipe.petId).length
        );
        if (!positive(slots) || jobs.some((j) => j.finishTime <= now)) continue;
        add(
          step(
            '开始培育' + recipe.petId,
            'PetBreedRequest',
            { petId: recipe.petId, universal: false },
            recipe.cost,
            score('宠物培育', 1, recipe.quality),
            key,
            facts.get(key) + 1,
            { slot, limit: slots }
          )
        );
      }
    }
  }
  if (uses('英雄升星')) {
    for (const hero of data.heroes ?? []) {
      const key = observe('hero:' + hero.heroId, hero.star);
      const cfg = table(config, 'HeroCfg').find((r) => r.id === hero.heroId);
      if (!cfg || !natural(hero.star)) continue;
      const preferences = {
        heroes: { ...settings.heroes, enabled: true, star: true, level: false, skill: false, heroIds: [] }
      };
      const plan = planHeroes({
        config,
        heroes: [hero],
        itemNum: (id) => data.balances?.get(id) ?? spend(id),
        playerLevel: player.level,
        settings: preferences
      });
      add(
        ...plan.steps.map((s) =>
          step(
            (cfg.name || hero.heroId) + ' 升至' + s.to + '星',
            'HeroStarUpRequest',
            { heroId: hero.heroId, universal: s.universal },
            s.costs.map((c) => [c.id, c.num]),
            score('英雄升星', s.fragments, cfg.quality),
            key,
            s.to
          )
        )
      );
    }
    const key = observe('recruits', data.recruit?.hero?.recruitTimes);
    if (natural(facts.get(key)) && buildings.some((b) => b.buildingId === '1广播站' && b.level > 0)) {
      add(
        step(
          '英雄招募',
          'RecruitStartRequest',
          { way: 2 },
          [['抽卡券', 1]],
          score('英雄招募'),
          key,
          facts.get(key) + 1,
          { limit: spend('抽卡券') }
        )
      );
    }
  }
  if (uses('藏品升星') && data.antiques) {
    limitStock(
      'GOLD',
      settings.antique.goldReserve,
      settings.antique.dailyGoldLimit > 0 ? settings.antique.dailyGoldLimit - (usage.antiqueGold ?? 0) : Infinity
    );
    const a = data.antiques;
    for (const r of a.antiques) observe('antique:' + r.id, r.star);
    for (const r of a.suits) observe('suit:' + r.id, r.level);
    const pref = {
      ...settings.antique,
      enabled: true,
      activate: false,
      master: false,
      star: true,
      suit: true,
      starQualities: colors,
      suitQualities: colors,
      maxActions: 1000
    };
    const plan = planAntiqueUpgrade(
      { ...a, items: data.balances ?? stock, gold: spend('GOLD'), worldId: exactAutomationId(player.worldId) },
      config,
      { antique: pref },
      { usage: { counters: usage }, keys: records, allStarLevels: true }
    );
    const groups = new Map();
    for (const s of plan.actions) {
      const star = s.kind === 'antiqueStar';
      const suit = s.kind === 'antiqueSuit' && s.targetLevel > 1;
      if (!star && !suit) continue;
      const key = star ? 'antique:' + s.antiqueId : 'suit:' + s.suitId;
      const row = star
        ? table(config, 'AntiqueBaseCfg').find((r) => r.antiqueId === s.antiqueId)
        : table(config, 'AntiqueSuitCfg').find((r) => r.suitId === s.suitId);
      const after = star ? s.targetStar : s.targetLevel;
      const chain = groups.get(key) ?? [];
      if (!row || after !== facts.get(key) + chain.length + 1) continue;
      const amount = s.costs.filter((c) => c.id !== 'GOLD').reduce((sum, c) => sum + c.num, 0);
      chain.push(
        step(
          s.label,
          s.request,
          s.body,
          s.costs.map((c) => [c.id, c.num]),
          score(star ? '藏品升星' : '藏品升级', amount, row.color),
          key,
          after
        )
      );
      groups.set(key, chain);
    }
    for (const chain of groups.values()) add(...chain);
  }
  if (data.guild?.canFinish) {
    const g = data.guild;
    const merit = g.requirements.reduce((sum, r) => {
      const reward = table(config, 'GuildOrderCfg').find((row) => row.itemId === r.id)?.reward;
      return sum + (reward?.[0] === '功勋' ? reward[1] * r.need : NaN);
    }, 0);
    add(
      step(
        '联盟城市募兵',
        'FinishGuildOrderRequest',
        { cityId: g.cityId },
        g.requirements.map((r) => [r.id, r.need]),
        score('订单功勋', merit),
        'guildCount',
        g.doneToday + 1,
        { orderKey: g.orderKey }
      )
    );
  }
  observe('guildCount', data.guild?.doneToday);
  if (data.cargo) {
    const cargoSlot = 'cargo:loads';
    stock.set(
      cargoSlot,
      settings.cargo.dailyLoadLimit > 0
        ? Math.max(0, settings.cargo.dailyLoadLimit - (usage.cargoLoads ?? 0))
        : Number.MAX_SAFE_INTEGER
    );
    const gold = (assets) =>
      Array.isArray(assets)
        ? assets.filter((a) => a.id === 'GOLD').reduce((n, a) => n + (natural(a.num) ? a.num : NaN), 0)
        : 0;
    for (const ship of data.cargo) {
      if (!positive(ship.index) || !natural(ship.status)) continue;
      const key = observe('ship:' + ship.index, ship.status);
      if (ship.status === 2) {
        add(
          step(
            ship.index + '号货轮领取到港收益',
            'DrawShipRewardRequest',
            { index: ship.index },
            [],
            score('居民订单', gold(ship.reward)),
            key,
            0,
            { priority: -1, shipment: ship.arriveTime }
          )
        );
      }
      if (ship.status !== 0) continue;
      for (const [i, slot] of (ship.orderItem ?? []).entries()) {
        const asset = slot.asset,
          reward = gold(slot.reward?.asset);
        if (slot.filled !== false || asset?.type !== 0 || !positive(asset.num) || !positive(reward)) continue;
        const filled = observe('cargo:' + ship.index + ':' + i, 0);
        add(
          step(
            ship.index + '号货轮装货 · ' + asset.id,
            'FillCargoShipRequest',
            { shipIndex: ship.index, cargoIndex: [i + 1] },
            [[asset.id, asset.num]],
            score('居民订单', reward),
            filled,
            1,
            { slot: cargoSlot, rewardGold: reward }
          )
        );
      }
    }
  }
  if (data.resident) {
    observe('residentCount', data.resident.survey.orderOfTheDay?.orderNum);
    for (const s of data.resident.actions) {
      const order = data.resident.survey.orders.find((o) => o.index === s.body.index);
      if (!order || !natural(facts.get('residentCount'))) continue;
      add(
        step(
          s.label,
          s.request,
          s.body,
          s.costs.map((c) => [c.id, c.num]),
          score('居民订单', order.rewardGold),
          'residentCount',
          facts.get('residentCount') + 1,
          { orderKey: order.orderKey }
        )
      );
    }
  }
  function speed(b, slotId, end, rule, request, body, param, priceKey) {
    if (!positive(end)) return;
    const key = observe('speed:' + slotId, end);
    const minutes = Math.ceil((end - now) / 60);
    if (!positive(minutes)) return;
    const slot = 'minutes:' + slotId;
    stock.set(slot, minutes);
    const label = b.buildingId + ' ' + rule;
    const points = score(rule);
    const extra = { slot, until: end, speedParam: param, less: true };
    add(step(label, request, body, [['加速器', 1]], points, key, end, { ...extra, priority: 1, limit: minutes }));
    const prices = table(config, 'SpeedUpRubyCfg').map((r) => r[priceKey]);
    if (prices.length && prices.every((n) => positive(n) && n === prices[0])) {
      add(
        step(label, request, body, [['RUBY', prices[0]]], points * prices[0], key, end, {
          ...extra,
          priority: 2,
          remainder: true
        })
      );
    }
  }
  if (uses('制造装备')) {
    limitStock('GOLD', settings.forge.goldReserve, settings.forge.dailyGoldLimit - (usage.forgeGold ?? 0));
    for (const id of new Set(
      table(config, 'BuildingEquipMakeCfg')
        .flatMap((r) => (r.costItem ?? []).map(([id]) => id))
        .filter((id) => id !== 'GOLD')
    )) {
      limitStock(id, settings.forge.materialReserve);
    }
  }
  for (const b of buildings) {
    if (!positive(b.level) || b.buildFinishTime > 0) continue;
    const id = b.buildingId;
    if (uses('种田加速') && b.farm?.productId)
      speed(
        b,
        id + ':' + b.farm.productId,
        b.farm.ripeTime,
        '种田加速',
        'FarmSpeedUpRequest',
        { buildingId: id },
        'param',
        'common'
      );
    if (
      uses('生产加速') &&
      !settings.factory.disabledTypes.some((t) => t === id || id.replace(/^\d+/, '') === t)
    ) {
      for (const job of b.factory?.factoryQ ?? [])
        speed(
          b,
          id + ':' + job.idx + ':' + job.productId,
          job.finishTime,
          '生产加速',
          'SpeedUpFactoryProduceRequest',
          { buildingId: id, index: job.idx },
          'speedUp',
          'factory'
        );
    }
    if (uses('制造装备') && /^\d+装备厂$/.test(id) && !b.auto) {
      const making = b.equipMaking,
        slot = 'forge:' + id;
      observe(slot, making?.makeId ?? 0);
      if (positive(making?.finishTime))
        speed(
          b,
          id + ':' + making.makeId,
          making.finishTime,
          '装备加速',
          'SpeedMakeEquipRequest',
          { buildingId: id },
          'speedUp',
          'equip'
        );
      if (
        !making?.finishTime &&
        !making?.makeId &&
        (usage.forgeStarts ?? 0) < settings.forge.dailyLimit &&
        !Object.values(records).some(
          (r) => !r.confirmed && r.details?.buildingId === id && r.details?.kind === 'forgeStart'
        )
      ) {
        stock.set(slot, 1);
        for (const row of table(config, 'BuildingEquipMakeCfg').filter(
          (r) => positive(r.season) && r.season <= season
        )) {
          const material = items.find((it) => it.id === row.costItem?.find(([k]) => k !== 'GOLD')?.[0]);
          if (material)
            add(
              step(
                id + ' 开锻' + (material.show_name || material.id).replace(/材料$/, ''),
                'MakeEquipRequest',
                { buildingId: id, makeId: row.makeId, universal: false },
                row.costItem,
                score('制造装备', 1, material.quality),
                slot,
                row.makeId,
                { slot }
              )
            );
        }
      }
    }
  }
  for (const fleet of data.fleets ?? []) {
    if (fleet.owner && exactAutomationId(fleet.owner.playerId) !== exactAutomationId(player.playerId)) continue;
    const repair = fleet.state === 4,
      march = fleet.state === 2;
    if (!repair && !march) continue;
    const end = repair ? fleet.repairing?.endTs : fleet.moveEndTs;
    const start = repair ? fleet.repairing?.startTs : fleet.moveStartTs;
    if (!positive(end) || !positive(start)) continue;
    const key = observe('fleet:' + fleet.buildingId + ':' + start, end);
    const minutes = Math.ceil((end - now) / 60);
    const price = repair
      ? siliconRepairDiamondCost(config, minutes, data.repairMinutes)
      : table(config, 'WorldParamCfg').find((r) => r.paramName === '行军加速消耗')?.paramValue;
    if (!positive(minutes) || !positive(price)) continue;
    const minPrice =
      repair && data.repairMinutes == null
        ? Math.floor(minutes * Math.min(...table(config, 'SpeedUpRubyCfg').map((r) => r.fleet)))
        : price;
    add(
      step(
        fleet.buildingId + (repair ? ' 维修加速' : ' 行军加速'),
        repair ? 'SpeedUpRepairRequest' : 'SpeedUpFleetRequest',
        { buildingId: fleet.buildingId, ...(repair ? { speedUp: { type: 1, useNum: 0 } } : {}) },
        [['RUBY', price]],
        score('国战加速', minPrice),
        key,
        end,
        { priority: 2, until: end, less: true }
      )
    );
  }
  return chains;
}
