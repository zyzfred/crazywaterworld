import { militaryHold, withReviewedMilitaryStep } from './military-reservations.mjs';
import { clock, dayOf } from './activity-actions.mjs';
import { exactAutomationId } from './automation-policy.mjs';
import { readWeekOrder } from './activities.mjs';
import { displayMaterial } from './config.mjs';
import { normalize } from './worlds.mjs';
import { reviewOrderRace, SPEED_UP_ITEM, SPEED_UP_ITEM_TYPE } from './world.mjs';

const noGoldReward = assets => Array.isArray(assets) && assets.length > 0 && assets.every(a => a?.id && a.id !== 'GOLD');
const arrival = ship => Number.isSafeInteger(ship.arriveTime) && ship.arriveTime > 0
  ? '，预计北京时间 ' + new Date((ship.arriveTime + 28800) * 1000).toISOString().slice(11, 19) + ' 到港' : '';

export async function serviceCargo(client, config, { player, enabled, log, testSpeedUp = false, getSettings, ledger, beforeAction, afterAction, cancelAction, dryRun = false }) {
  const settings = getSettings?.(), day = dayOf(clock(client)), epoch = client.connectionEpoch;
  const owner = player && [exactAutomationId(player.worldId), exactAutomationId(player.playerId)].join('/');
  let review;
  const active = () => {
    const current = getSettings?.();
    return enabled() && client.connected !== false && epoch === client.connectionEpoch &&
      dayOf(clock(client)) === day && (!review?.until || clock(client) < review.until) &&
      settings === current && (!current || (current.loop.world && current.cargo.enabled));
  };
  const goldHold = async (request, assets) => {
    if (noGoldReward(assets) || !(dryRun ? settings?.military?.enabled : militaryHold(client, request))) return null;
    if (!player || !settings?.military?.enabled) return '军备设置或角色待确认';
    review ??= await reviewOrderRace(client, config, player, settings, '货轮贸易');
    return review.reason;
  };
  const send = action => client.request(action.request, action.body, undefined, 15000, { beforeSend: active });
  const perform = async (action, send, verify) => {
    let ticket = null, prepared = false, dispatched = false, writePending = false;
    try {
      ticket = await beforeAction?.(action); prepared = true;
      if (!active()) {
        await cancelAction?.(action, ticket, { notSent: true });
        return null;
      }
      dispatched = writePending = true;
      const reply = await send();
      writePending = false;
      const outcome = await verify(reply);
      await afterAction?.(action, ticket, outcome);
      return outcome;
    } catch (error) {
      const notSent = !dispatched || (writePending && error.notSent === true);
      if (prepared) {
        await cancelAction?.(action, ticket, { notSent, error });
      }
      throw error;
    }
  };
  const ships = async () => normalize(await client.request('CargoShipsRequest', {})).ship ?? [];
  const initial = await ships();
  const pending = owner && Object.values(ledger?.keyRecords?.() ?? {}).find(r => !r.confirmed &&
    r.details?.kind === 'militarySpend' && r.details.owner === owner &&
    ['FillCargoShipRequest', 'DrawShipRewardRequest'].includes(r.details.request))?.details;
  let available;
  let speedUsed = false;
  let plannedLoads = 0;
  for (const ship of initial) {
    if (!active()) break;
    const index = ship.index;
    const label = '贸易港 ' + index + ' 号船';
    if (ship.status === 1 && !testSpeedUp) {
      log(label, { skipped: true, reason: '运输中' + arrival(ship) });
      continue;
    }
    if (pending && (!pending.key || pending.key.split(':')[1] === String(index))) {
      log(label, { skipped: true, reason: '上次军备货轮操作待确认，未重复发送' });
      continue;
    }
    let state = ship;
    if ((state.status ?? 0) === 0) {
      const pref = getSettings?.();
      const used = (ledger?.snapshot().counters?.cargoLoads ?? 0) + plannedLoads;
      if (pref?.cargo.dailyLoadLimit > 0 && used >= pref.cargo.dailyLoadLimit) {
        log(label + '今日装货已达上限 ' + pref.cargo.dailyLoadLimit, { skipped: true, reason: '达到每日装货上限' });
        continue;
      }
      if (!available) {
        const [inventory, order] = await Promise.all([
          client.request('AllItemRequest', {}).then(normalize), readWeekOrder(client, undefined, config),
        ]);
        available = new Map((inventory.items ?? []).map(item => [item.itemId, Number(item.num)]));
        if (!order.finished) for (const [id, num] of order.needed) available.set(id, (available.get(id) ?? 0) - num);
      }
      const slots = [], labels = [], missing = [];
      let held;
      for (const [i, slot] of (state.orderItem ?? []).entries()) {
        const { id, num } = slot.asset ?? {};
        if (slot.filled || !(num > 0)) continue;
        const have = Math.max(0, available.get(id) ?? 0);
        if (have < num) {
          missing.push(displayMaterial(config, id) + ' 可用 ' + have + '/' + num);
          continue;
        }
        const reason = await goldHold('FillCargoShipRequest', slot.reward?.asset);
        if (reason) { held = reason; continue; }
        slots.push(i + 1);
        labels.push(displayMaterial(config, id) + ' ×' + num);
        available.set(id, available.get(id) - num);
      }
      const waiting = [held, missing.length ? '扣除预留后缺料，' + missing.join('、') : ''].filter(Boolean).join('，');
      if (!slots.length && waiting) log(label + '装货', { skipped: true, reason: waiting });
      if (slots.length && active()) {
        const action = { kind: 'cargoLoad', scope: 'base', setting: 'cargo.enabled', request: 'FillCargoShipRequest', body: { shipIndex: index, cargoIndex: slots },
          costs: slots.map(slot => ({ id: state.orderItem[slot - 1].asset.id, num: Number(state.orderItem[slot - 1].asset.num) })), counters: { cargoLoads: 1 }, label: label + '装货' };
        if (dryRun) { plannedLoads++; log(action.label + '：' + labels.join('、'), { planned: true, action: { ...action, label: action.label + '：' + labels.join('、') } }); continue; }
        const load = () => perform(action, () => send(action), async reply => {
          state = (await ships()).find(s => s.index === index);
          if (pref && (!state || ![1, 2].includes(state.status) &&
              ((state.status ?? 0) !== 0 || slots.some(slot => !state.orderItem?.[slot - 1]?.filled))))
            throw new Error('服务器尚未确认本批装货，额度暂时保留');
          return { ok: true, body: reply };
        });
        const outcome = await withReviewedMilitaryStep(client, action, load);
        if (!outcome) break;
        const status = state?.status === 1 ? '已出发' + arrival(state) : state?.status === 2 ? '已到港' : waiting || '等待装满';
        log(label + '交货：' + labels.join('、') + ' · ' + status);
      }
    }
    if (state?.status === 1 && testSpeedUp && !speedUsed && active()) {
      const stock = normalize(await client.request('AllItemRequest', {})).items ?? [];
      if (stock.some(item => item.itemId === SPEED_UP_ITEM && item.num > 0) &&
          state.arriveTime > (Date.now() + (client.serverClockOffsetMs || 0)) / 1000 && active()) {
        speedUsed = true;
        const action = { kind: 'cargoSpeed', scope: 'base', setting: 'cargo.enabled', request: 'SpeedUpShipRequest',
          body: { index, speedUp: { type: SPEED_UP_ITEM_TYPE, useNum: 1 } }, costs: [{ id: SPEED_UP_ITEM, num: 1 }], label: label + '加速' };
        if (dryRun) { log(action.label, { planned: true, action }); continue; }
        const outcome = await perform(action, () => client.sendWatch(action.request, action.body), async () => {
          state = (await ships()).find(s => s.index === index);
          return { ok: true, sent: true };
        });
        if (!outcome) break;
        log(label + '测试加速 1 次，' + (state?.status === 2 ? '已到港' : '当前仍在运输'));
      }
    }
    if (state?.status === 2 && active()) {
      const action = { request: 'DrawShipRewardRequest', body: { index } };
      const reason = await goldHold(action.request, state.reward);
      if (reason) { log(label + '收货', { skipped: true, reason }); continue; }
      if (!active()) break;
      if (dryRun) { log(label + '收货', { planned: true, action: { kind: 'cargoReward', label: label + '领取到港货物', costs: [] } }); continue; }
      const result = normalize(await withReviewedMilitaryStep(client, action, () => send(action)));
      const rewards = (result.reward?.asset ?? []).map(a => displayMaterial(config, a.id) + ' ×' + a.num);
      log(label + '已收货' + (rewards.length ? '：' + rewards.join('、') : ''));
    }
  }
}
