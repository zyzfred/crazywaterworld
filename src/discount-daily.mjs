import { beijingDay } from './usage-ledger.mjs';
import { createActionGuard, discountPurchaseKey } from './automation-policy.mjs';
import { dailyEnabled, goalRemaining } from './daily-goals.mjs';
import { normalize } from './worlds.mjs';

const valid = (n) => Number.isSafeInteger(n) && n >= 0;
const read = async (client, name) => normalize(await client.request(name + 'Request', {}, name + 'Response'));
const now = (c) => Math.floor((Date.now() + (c.serverClockOffsetMs || 0)) / 1000);
const sameBatch = (a, b) => a.refreshCount === b.refreshCount && a.refreshTime === b.refreshTime;
const request = 'DiscountShopBuyRequest';

export function lowestItem(shop) {
  const items = shop?.shopItem;
  if (!Array.isArray(items) || new Set(items.map((i) => i.id)).size !== items.length) return null;
  const offers = items.filter((i) => !i.isBuy);
  if (
    offers.some(
      (i) =>
        !valid(i.id) ||
        !i.id ||
        !valid(i.price) ||
        !i.price ||
        !Number.isFinite(i.discount) ||
        i.discount <= 0 ||
        i.discount > 1,
    )
  )
    return null;
  return (
    offers
      .map((i) => ({ id: i.id, price: Math.floor(i.price * i.discount) }))
      .sort((a, b) => a.price - b.price || a.id - b.id)[0] ?? null
  );
}

// Never derive a free action from a missing cost, a VIP label or the user's preferred price.
export function discountDecision(shop, config, preferredPrice) {
  const item = lowestItem(shop);
  if (!item || !valid(item.price) || !item.price) return { reason: '没有可确认价格的未购商品' };
  if (item.price <= preferredPrice) return { item };
  if (!valid(shop.refreshCount)) return { reason: '免费刷新次数未确认' };
  const index = shop.refreshCount + 1;
  const rows = config?.tables?.ShopRefreshCfg?.data?.filter((row) => row.times === index);
  if (rows?.length !== 1 || !Array.isArray(rows[0].cost)) return { reason: '当前刷新费用未确认' };
  if (!rows[0].cost.length) return { refresh: true, index };
  const [currency, value] = rows[0].cost;
  return currency === 'RUBY' && valid(value) && value > 0 ? { item } : { reason: '刷新计费方式未确认' };
}

export async function runDailyDiscount(client, protocol, config, player, { getSettings, ledger, enabled, report }) {
  const settings = getSettings(),
    key = discountPurchaseKey(player, ledger);
  const allowed = () =>
    enabled() &&
    settings === getSettings() &&
    dailyEnabled(settings) &&
    settings.dailyMode.shop &&
    key === discountPurchaseKey(player, ledger, beijingDay(now(client) * 1000)) &&
    client.connected !== false;
  const note = (reason, pending = false) =>
    report({ skipped: true, reason, status: pending ? 'pending' : 'waiting' });
  if (!key || !ledger || !protocol.DiscountShopRequest || !protocol[request] || !allowed())
    return note('折扣购买条件未确认');
  const daily = await read(client, 'DailyTaskInfo');
  const reset = daily.dailyResetTime;
  const live = () => allowed() && valid(reset) && reset > now(client);
  const records = ledger.keyRecords();
  const pending = records[key];
  if (pending?.confirmed) return;
  if (
    Object.entries(records).some(
      ([k, r]) =>
        k !== key &&
        k.startsWith(key.split(':').slice(0, 3).join(':') + ':') &&
        r.details?.kind === 'discountPurchase' &&
        !r.confirmed &&
        !r.expired,
    )
  )
    return note('上个游戏日的折扣购买结果待核对，保留记录', true);
  if (!pending && goalRemaining(daily, 1007) === 0) return;
  if (pending) {
    const info = await read(client, 'DiscountShop');
    if (
      live() &&
      goalRemaining(daily, 1007) === 0 &&
      info.shopItem?.some((i) => i.id === pending.details?.id && i.isBuy)
    ) {
      ledger.resolveKey(key, true);
      return note('上次折扣购买已核实');
    }
    return note('上次折扣购买待确认，未重复购买', true);
  }
  if (!live() || !(goalRemaining(daily, 1007) > 0)) return note('折扣任务已完成或进度待确认');
  const stepReady = async () => {
    const fresh = await read(client, 'DailyTaskInfo');
    return live() && fresh.dailyResetTime === reset && goalRemaining(fresh, 1007) > 0;
  };
  let shop = await read(client, 'DiscountShop');
  for (const [operation, record] of Object.entries(records)) {
    if (
      operation.startsWith(key + ':refresh:') &&
      !record.confirmed &&
      valid(shop?.refreshCount) &&
      shop.refreshCount > record.details?.before
    )
      ledger.resolveKey(operation, true);
  }
  const preferred = settings.dailyMode.preferredPrice;
  const maxSteps = config?.tables?.ShopRefreshCfg?.data?.length ?? 0;
  for (let n = 0; live() && n <= maxSteps; n++) {
    if (
      !settings.resources.diamondDailyLimit ||
      (ledger.snapshot().counters.diamonds ?? 0) >= settings.resources.diamondDailyLimit
    )
      return note('已达到每日钻石预算');
    const decision = discountDecision(shop, config, preferred);
    if (decision.reason) return note(decision.reason);
    if (decision.refresh) {
      if (!protocol.DiscountShopRefreshRequest || !(await stepReady())) return note('刷新前状态变化或刷新接口不可用');
      const fresh = await read(client, 'DiscountShop');
      if (!live() || !sameBatch(shop, fresh) || discountDecision(fresh, config, preferred).index !== decision.index)
        return note('折扣商品已变化，稍后核对');
      const refreshKey = key + ':refresh:' + decision.index;
      if (ledger.hasKey(refreshKey)) return note('前次刷新待确认，未重复刷新', true);
      const ticket = ledger.reserve(
        {},
        {},
        {},
        { uniqueKey: refreshKey, details: { kind: 'discountRefresh', before: fresh.refreshCount } },
      );
      let sent = false;
      try {
        if (!live()) {
          ledger.cancel(ticket);
          return;
        }
        await client.sendWatch('DiscountShopRefreshRequest', {}, { window: 600, beforeSend: live });
        sent = true;
        shop = await read(client, 'DiscountShop');
        if (!live() || shop.refreshCount !== decision.index || !shop.shopItem?.length)
          return note('免费刷新次数未确认，暂停购买', true);
        ledger.confirm(ticket);
        report({ ok: true, label: '折扣店免费刷新第 ' + decision.index + ' 次，重新比价' });
      } catch (error) {
        if (!sent && (error.notSent || (error.prompt && error.request === 'DiscountShopRefreshRequest')))
          ledger.cancel(ticket);
        return note('免费刷新未完成 · ' + error.message, true);
      }
      continue;
    }
    const { id, price } = decision.item;
    const label = '折扣商品 ' + id + ' · ' + price + ' 钻';
    // Only this guard sees the independent permission. Never persist it or pass it to other drivers.
    const scoped = { ...settings, resources: { ...settings.resources, allowDiamonds: true } };
    const guard = createActionGuard(client, () => scoped, ledger, { player, enabled: live });
    const action = {
      kind: 'dailyDiscount',
      request,
      body: { id },
      setting: 'dailyMode.shop',
      label,
      costs: [{ id: 'RUBY', num: price }],
    };
    let ticket,
      started = false,
      sent = false;
    try {
      ticket = await guard.before(action);
      const fresh = await read(client, 'DiscountShop');
      const offer = discountDecision(fresh, config, preferred).item;
      if (!sameBatch(shop, fresh) || offer?.id !== id || offer.price !== price || !(await stepReady()) || !live()) {
        await guard.cancel(action, ticket, { notSent: true });
        return note('购买前报价或任务已变化');
      }
      started = true;
      await client.sendWatch(request, { id }, { window: 600, beforeSend: live });
      sent = true;
      const after = await read(client, 'DiscountShop');
      const progress = await read(client, 'DailyTaskInfo');
      if (
        !live() ||
        !sameBatch(fresh, after) ||
        !after.shopItem?.some((row) => row.id === id && row.isBuy) ||
        progress.dailyResetTime !== reset ||
        goalRemaining(progress, 1007) !== 0
      )
        throw Error('商品或任务进度未确认');
      await guard.after(action, ticket, { ok: true });
      report({ ok: true, label: '已购买' + label + ' · 今日 1/1' });
    } catch (error) {
      const refused = !sent && (error.notSent || (error.prompt && error.request === request));
      if (ticket)
        await guard.cancel(action, ticket, {
          notSent: !started || refused,
          error: sent ? { message: error.message } : error,
        });
      return note(label + ' · ' + error.message, started && !refused);
    }
    return;
  }
}
