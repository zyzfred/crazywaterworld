import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { arenaTicketPrice, buyArenaTicket, pendingArenaTicket } from '../src/arena-tickets.mjs';
import { defaultSettings } from '../src/automation-settings.mjs';
import { createUsageLedger } from '../src/usage-ledger.mjs';

const root = mkdtempSync(path.join(os.tmpdir(), 'arena-tickets-'));
const protocol = { CommonBuyGoodsRequest: true, CommonBuyGoodsResponse: true };
const config = { tables: { ItemPriceCfg: { data: [{ itemId: 'ARENA_POINT', rubyPrice: 50 }] } } };
const settings = defaultSettings();
let id = 0;
const token = n => '11111111-1111-1111-1111-' + String(n).padStart(12, '0');

function fixture() {
  const ledger = createUsageLedger('arena-tickets', { file: path.join(root, String(++id) + '.json') });
  const client = {
    tickets: 7, diamonds: 200, sent: 0, result: 'normal',
    credit() { this.tickets++; this.diamonds -= 50; },
    async request(name, body) {
      if (name === 'ArenaInfoRequest') return { arenaPoint: this.tickets };
      if (name === 'AllResourceRequest') return { list: [
        { res: 4, amount: this.diamonds }, ...(this.tickets ? [{ res: 5, amount: this.tickets }] : []),
      ] };
      assert.equal(name, 'CommonBuyGoodsRequest');
      assert.deepEqual(body, { goods: [{ resource: 5, num: 1 }] });
      this.sent++;
      if (this.result === 'timeout') throw Error('timeout');
      if (this.result !== 'delayed') this.credit();
      return { reward: { asset: [{ type: 1, id: 'ARENA_POINT', num: 1 }] } };
    },
  };
  return { client, ledger, run: (n, price = 50) => buyArenaTicket(client, protocol, {
    ledger, token: token(n), price, getSettings: () => settings, getConfig: () => config, enabled: () => true,
  }) };
}

try {
  assert.equal(arenaTicketPrice(config, protocol), 50);
  assert.equal(arenaTicketPrice(config, {}), null);
  const normal = fixture();
  await assert.rejects(normal.run(1, 49), /售价已变化/);
  assert.equal(normal.client.sent, 0);
  assert.equal((await normal.run(1)).tickets, 8);
  assert.equal((await normal.run(1)).confirmed, true);
  assert.equal(normal.client.sent, 1);
  assert.equal((await normal.run(2)).tickets, 9);
  assert.equal(normal.ledger.confirmedCounters().diamonds, 100);
  assert.equal(settings.resources.allowDiamonds, false, '手动按钮不改变自动消费许可');

  const empty = fixture();
  empty.client.tickets = 0;
  assert.equal((await empty.run(1)).tickets, 1);

  const delayed = fixture();
  delayed.client.result = 'delayed';
  assert.ok((await delayed.run(1)).pending);
  assert.ok(pendingArenaTicket(delayed.ledger));
  delayed.client.credit();
  assert.equal((await delayed.run(2)).tickets, 8);
  assert.equal(delayed.client.sent, 1, '核对按钮不能提交新购买');
  assert.equal(pendingArenaTicket(delayed.ledger), null);

  const unknown = fixture();
  unknown.client.result = 'timeout';
  assert.ok((await unknown.run(1)).pending);
  unknown.client.credit();
  assert.ok((await unknown.run(2)).pending, '缺少购券回执，仅余额变化不能确认');
  assert.equal(unknown.client.sent, 1);
  assert.equal(unknown.ledger.pendingCounters().diamonds, 50);

  const budget = fixture();
  settings.resources.diamondThreshold = 160;
  await assert.rejects(budget.run(1), /低于保留量/);
  settings.resources.diamondThreshold = 0;
  settings.resources.diamondDailyLimit = 49;
  await assert.rejects(budget.run(1));
  assert.equal(budget.client.sent, 0);

  console.log('arena tickets ok: exact single purchase, confirmed inventory, duplicate clicks, pending receipts and diamond limits');
} finally {
  rmSync(root, { recursive: true, force: true });
}
