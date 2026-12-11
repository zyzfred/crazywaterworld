import { arenaTickets } from './arena.mjs';
import { toNumber } from './client.mjs';

const PURCHASE = 'CommonBuyGoodsRequest';
const RESPONSE = 'CommonBuyGoodsResponse';
const PREFIX = 'arenaTicket:';

export function arenaTicketPrice(config, protocol) {
  if (!protocol[PURCHASE] || !protocol[RESPONSE]) return null;
  const rows = config?.tables?.ItemPriceCfg?.data?.filter(row => row.itemId === 'ARENA_POINT');
  const price = rows?.length === 1 ? rows[0].rubyPrice : null;
  return Number.isSafeInteger(price) && price > 0 ? price : null;
}

export function pendingArenaTicket(ledger) {
  return Object.entries(ledger.keyRecords()).find(([key, row]) => key.startsWith(PREFIX) && !row.confirmed) ?? null;
}

async function balances(client, timeout) {
  const response = await client.request('AllResourceRequest', {}, 'AllResourceResponse', timeout);
  let tickets = arenaTickets(response);
  if (tickets === null && Array.isArray(response?.list) && !response.list.some(row => row.res === 5)) {
    const info = await client.request('ArenaInfoRequest', {}, 'ArenaInfoResponse', timeout);
    tickets = arenaTickets(response, info);
  }
  const entries = response?.list?.filter(row => row.res === 4);
  const diamonds = entries?.length === 1 && entries[0].amount != null ? toNumber(entries[0].amount) : NaN;
  if (tickets === null || !Number.isSafeInteger(diamonds) || diamonds < 0) throw new Error('无法确认钻石和挑战券余额');
  return { tickets, diamonds };
}

export async function buyArenaTicket(client, protocol, { ledger, token, price, getSettings, getConfig, enabled, timeout = 8000 }) {
  const key = PREFIX + token;
  const saved = ledger.keyRecords()[key];
  if (saved?.confirmed) return { confirmed: true, message: '本次购买已确认，挑战券 ×1' };
  const pending = pendingArenaTicket(ledger);
  const check = () => {
    if (!enabled()) throw Object.assign(new Error('账号连接已变化或已暂停'), { notSent: true });
  };
  check();
  const settle = async (pendingKey, details) => {
    const after = await balances(client, timeout);
    check();
    if (details.acknowledged && after.tickets >= details.tickets + 1 && after.diamonds <= details.diamonds - details.price) {
      ledger.resolveKey(pendingKey, true, details);
      return { confirmed: true, tickets: after.tickets, message: '已花 ' + details.price + ' 钻石购买 1 张挑战券' };
    }
    return { pending: true, tickets: after.tickets, message: '上次购券结果待确认，未再次购买' };
  };
  if (pending) return settle(pending[0], pending[1].details);

  if (arenaTicketPrice(getConfig(), protocol) !== price || price === null) throw new Error('挑战券售价已变化，请刷新');
  const before = await balances(client, timeout);
  while (client.heldByRead?.()) await client.readGate;
  check();
  const currentPrice = arenaTicketPrice(getConfig(), protocol);
  if (currentPrice !== price) throw new Error('挑战券售价已变化，请刷新');
  const budget = getSettings().resources;
  if (before.diamonds - price < budget.diamondThreshold) throw new Error('钻石不足或会低于保留量');
  const reservation = ledger.reserve({ diamonds: price }, { diamonds: budget.diamondDailyLimit }, {},
    { uniqueKey: key, details: { ...before, price } });
  let acknowledged = false;
  try {
    check();
    if (ledger.snapshot().day !== reservation.day) throw Object.assign(new Error('已跨日，请刷新重试'), { notSent: true });
    const response = await client.request(PURCHASE, { goods: [{ resource: 5, num: 1 }] }, RESPONSE, timeout);
    if (!response?.reward?.asset?.some(row => row.type === 1 && row.id === 'ARENA_POINT' && toNumber(row.num) === 1)) {
      return { pending: true, message: '购券已提交，等待发券回执' };
    }
    acknowledged = true;
    const details = { ...before, price, acknowledged };
    ledger.updateKeyDetails(key, details);
    return await settle(key, details);
  } catch (error) {
    if (!acknowledged && (error.notSent || error.prompt && error.request === PURCHASE)) {
      ledger.cancel(reservation);
      throw error;
    }
    return { pending: true, message: '上次购券结果待确认，请刷新余额' };
  }
}
