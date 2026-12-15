import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-military-http-'));
process.env.CW_DATA_DIR = directory;
process.env.CW_CONFIG_PACK = path.join(directory, 'config.json');
process.env.CW_RESOURCE_DIR = path.join(directory, 'resources');
const config = {
  ModuleOpenCfg: [{ moduleId: '每日跨服比拼', playerLevel: 1 }],
  CrossRankSubjectCfg: [{ subjectId: 3, name: '海兽培养', accessArr: [['宠物经验消耗']] }],
  CrossRankWeekCfg: [{ subjectId: 3, weekDay: 2 }],
  CrossRankAccessCfg: [{ accessId: '宠物经验消耗', desc: '每消耗60海兽经验', score: 1 }],
  CrossRankDailyRwdCfg: [1, 2, 3, 4, 5].map((n) => ({ subjectId: 3, level: 1, needScore: n * 100 })),
  PetLevelCfg: [{ level: 2, playerLevel: 1, cost: ['宠物经验', 60000] }]
};
fs.writeFileSync(
  process.env.CW_CONFIG_PACK,
  JSON.stringify(Object.entries(config).map(([k, data], i) => [i, k, { data }]))
);
const { saveStore } = await import('../src/accounts.mjs');
const { createConsole } = await import('../src/server.mjs');
const ids = ['arms-a', 'arms-b'];
saveStore({
  activeId: ids[0],
  accounts: ids.map((id) => ({
    id,
    label: id,
    url: 'ws://invalid.invalid',
    login: {},
    automation: { enabled: false }
  }))
});
const app = createConsole({ port: 0, protocol: { PetLevelUpRequest: {} } });
const base = await app.listen();
const api = async (route, account, body) => {
  const response = await fetch(
    base + route + '?account=' + account,
    body ? { method: 'POST', body: JSON.stringify(body) } : {}
  );
  return [response.status, await response.json()];
};
try {
  const [status, a] = await api('/api/military/settings', ids[0]);
  assert.equal(status, 200);
  assert.equal(a.military.enabled, false);
  assert.equal(a.calendar[1].name, '海兽培养');
  const body = {
    revision: a.revision,
    baseRevision: a.baseRevision,
    military: { enabled: true, day2: '1', farmAccelerators: 'reward', dailyAcceleratorLimit: 5000, dailyDiamondLimit: 2000 },
    resources: { keepAccelerators: 15, diamondThreshold: 1600 }
  };
  assert.equal((await api('/api/military/settings', ids[0], body))[0], 200);
  assert.notEqual((await api('/api/military/settings', ids[0], body))[0], 200);
  const [, saved] = await api('/api/settings', ids[0]);
  assert.equal(saved.settings.military.day2, '1');
  assert.equal(saved.settings.military.dailyAcceleratorLimit, 5000);
  assert.equal(saved.settings.military.dailyDiamondLimit, 2000);
  assert.equal(saved.settings.military.farmAccelerators, 'reward');
  assert.equal(saved.settings.resources.diamondThreshold, 1600);
  const [, other] = await api('/api/military/settings', ids[1]);
  assert.equal(other.military.enabled, false);
  assert.equal(other.military.dailyAcceleratorLimit, 0);
  assert.equal(other.military.dailyDiamondLimit, 0);
  assert.equal(other.military.farmAccelerators, 'off');
  assert.equal(other.resources.keepAccelerators, 0);
  const session = app.sessions.get(ids[0]);
  assert.equal(session.client, null);
  const actor = 1234,
    settleTime = Math.floor(Date.now() / 1000) + 3600;
  const client = new EventEmitter();
  const replies = {
    CrossRankInfo: {
      subjectId: 3,
      roomLevel: 1,
      settleTime,
      gotDailyRewardIdx: 0,
      rankList: [
        { playerId: 201, rank: 1, score: 2000 },
        { playerId: 202, rank: 2, score: 900 },
        { playerId: actor, rank: 3, score: 0 }
      ]
    },
    AllItem: { items: [{ itemId: '宠物经验', num: 3000000000 }] },
    AllResource: {
      list: [
        { res: 3, amount: 1000 },
        { res: 4, amount: 5000 }
      ]
    },
    OnWater: { building: [{ buildingId: '战备室', level: 1, petServe: { petUid: '321' } }] },
    AllPet: { pets: [{ uid: '321', petId: '海豚', level: 1 }] }
  };
  const reqs = [];
  Object.assign(client, {
    connected: true,
    stop() {},
    async request(name) {
      const k = name.replace(/Request$/, '');
      assert(Object.hasOwn(replies, k), name);
      reqs.push(k);
      return structuredClone(replies[k]);
    }
  });
  session.client = client;
  session.player = { worldId: 2002001001, playerId: actor, level: 30 };
  const [code, view] = await api('/api/military', ids[0]);
  assert.equal(code, 200, JSON.stringify(view));
  assert.equal(view.freeCapacity, 1000);
  assert.equal(view.experience.theoretical, 50000000);
  assert.equal(view.tiers[1].free.left.宠物经验, 2999940000);
  assert(reqs.includes('AllPet'));
  assert.equal(
    (
      await api('/api/military/settings', ids[0], { revision: saved.revision, military: { acceleratorLimit: -1 } })
    )[0] === 200,
    false
  );
  console.log('通过：军备 HTTP 周计划持久化、共享保留量、版本冲突、账号隔离、只读三档预估及输入校验');
} finally {
  await app.close();
  fs.rmSync(directory, { recursive: true, force: true });
}
