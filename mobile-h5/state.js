(function harborState() {
  'use strict';
  const PREFIX = 'cw.mobile.harbor.v1.';
  const SAMPLE = 'captain@example.test';
  const PACK = 43200;
  const memory = new Map();
  let volatile = false;
  const clock = () => Math.floor(Date.now() / 1000);
  const channels = [
    { id: 'app', name: '益世界 APP', hint: 'APP 游戏账号', icon: 'smartphone' },
    { id: 'wechat', name: '微信小游戏', hint: '需在电脑端完成接入', icon: 'message-circle' },
    { id: 'douyin', name: '抖音小游戏', hint: '需在电脑端完成接入', icon: 'music-2' },
  ];
  const candidates = {
    app: [
      ['a27', '海星号', '27 服'],
      ['a35', '白鲸号', '35 服'],
    ],
    wechat: [
      ['w53', '灯塔号', '53 服'],
      ['w62', '海盐号', '62 服'],
    ],
    douyin: [
      ['d18', '潮汐号', '18 服'],
      ['d79', '飞鱼号', '79 服'],
    ],
  };
  const stateNames = {
    ready: '准备就绪',
    online: '托管中',
    starting: '启动中',
    paused: '已暂停',
    reconnecting: '正在重连',
    exhausted: '配额已用完',
    offline: '已断开',
  };
  function rawGet(key) {
    if (!volatile) {
      try {
        return localStorage.getItem(PREFIX + key);
      } catch {
        volatile = true;
      }
    }
    return memory.get(key) ?? null;
  }
  function rawSet(key, value) {
    memory.set(key, value);
    if (!volatile) {
      try {
        localStorage.setItem(PREFIX + key, value);
      } catch {
        volatile = true;
      }
    }
  }
  const normalize = (email) =>
    String(email || '')
      .trim()
      .toLowerCase();
  function keyFor(email) {
    return 'user.' + normalize(email);
  }
  function entryId() {
    return (
      globalThis.crypto?.randomUUID?.() ||
      clock().toString(36) + Math.random().toString(36).slice(2)
    );
  }
  function channel(id) {
    return channels.find((item) => item.id === id);
  }
  function gameRole(a, id = a.currentId) {
    return a.roles.find((role) => role.id === id);
  }
  function log(r, text, kind = 'info', at = clock()) {
    r.events.unshift({ id: entryId(), at, kind, text });
    if (r.events.length > 100) r.events.length = 100;
  }
  function buildRole(ch, tuple, now) {
    return {
      id: tuple[0],
      name: tuple[1],
      server: tuple[2],
      channel: ch,
      status: 'ready',
      startAt: null,
      tasks: [],
      planSaved: false,
      arena: { limit: 100, daily: true, rush: false, version: 0 },
      planVersion: 0,
      used: 0,
      tail: 0,
      updatedAt: now,
      events: [],
      league: { pending: null, checks: 0, last: null, coupons: 3, points: 1420 },
    };
  }
  function createAccount(email, now = clock()) {
    return {
      v: 1,
      email: normalize(email),
      balance: 0,
      currentId: null,
      roles: [],
      orders: [],
      lastTick: now,
    };
  }
  function addRole(a, ch, id, now) {
    const tuple = candidates[ch]?.find((x) => x[0] === id);
    if (!tuple) throw Error('请选择一个可接入的演示角色。');
    if (gameRole(a, id)) throw Error('这个角色已经接入，可以在角色列表中选择。');
    const r = buildRole(ch, tuple, now);
    log(r, '已接入' + channel(ch).name + '角色。', 'info', now);
    a.roles.push(r);
    a.currentId = id;
    return r;
  }
  function addPending(r, now) {
    if (r.league.pending) return;
    r.league.pending = entryId();
    r.league.checks = 0;
    log(r, '跨服积分赛上场结果待核对。', 'attention', now);
  }
  function sample(now = clock()) {
    const a = createAccount(SAMPLE, now);
    const primary = addRole(a, 'app', 'a27', now - 3600),
      other = addRole(a, 'wechat', 'w53', now - 4000);
    primary.tasks = ['arena', 'factory', 'league'];
    primary.planSaved = true;
    primary.arena.rush = true;
    primary.status = 'online';
    primary.used = 1320;
    primary.updatedAt = now;
    other.tasks = ['farm', 'arena'];
    other.planSaved = true;
    other.used = 240;
    other.status = 'paused';
    log(primary, '工厂成品已收取，继续下一批生产。', 'info', now - 240);
    addPending(primary, now - 60);
    log(other, '玩家暂停了本账号托管。', 'info', now - 600);
    a.currentId = primary.id;
    a.balance = PACK - primary.used - other.used;
    a.orders.push({
      id: 'seed',
      created: now - 86400,
      paidAt: now - 86400,
      targets: [],
      originRole: null,
      source: 'wallet',
    });
    return a;
  }
  function load(email, now) {
    const saved = rawGet(keyFor(email));
    if (saved) {
      let a;
      try {
        a = JSON.parse(saved);
      } catch {
        throw Error('本机演示记录无法读取，请使用其他演示邮箱。');
      }
      if (a.v !== 1 || a.email !== normalize(email) || !Array.isArray(a.roles))
        throw Error('本机演示记录版本不兼容。');
      return a;
    }
    return email === SAMPLE ? sample(now) : createAccount(email, now);
  }
  function haltForBalance(a, at) {
    for (const r of a.roles) {
      if (!['online', 'starting', 'reconnecting'].includes(r.status)) continue;
      r.status = 'exhausted';
      r.startAt = null;
      r.updatedAt = at;
      log(r, '共享分钟已用完，托管暂停。', 'attention', at);
    }
  }
  function accrue(a, end) {
    const from = a.lastTick;
    if (end <= from) return;
    a.lastTick = end;
    const active = a.roles
      .filter((r) => r.status === 'online')
      .sort((x, y) => x.id.localeCompare(y.id));
    if (!active.length) return;
    if (a.balance <= 0) {
      haltForBalance(a, from);
      return;
    }
    let seconds = end - from;
    const due = (t) => active.reduce((total, r) => total + Math.floor((r.tail + t) / 60), 0);
    const depletes = due(seconds) >= a.balance;
    if (depletes) {
      let low = 0,
        high = seconds;
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (due(mid) >= a.balance) high = mid;
        else low = mid + 1;
      }
      seconds = low;
    }
    // Settle earlier minute boundaries before any simultaneous final boundaries.
    for (const r of active) {
      const total = r.tail + seconds;
      const earlier = Math.min(a.balance, Math.floor(Math.max(0, total - (depletes ? 1 : 0)) / 60));
      r.used += earlier;
      a.balance -= earlier;
      r.tail = total - earlier * 60;
    }
    for (const r of active) {
      const minutes = Math.min(a.balance, Math.floor(r.tail / 60));
      r.used += minutes;
      a.balance -= minutes;
      r.tail -= minutes * 60;
    }
    if (depletes) haltForBalance(a, from + seconds);
  }
  function advance(a, now = clock()) {
    now = Math.max(now, a.lastTick);
    const starts = [
      ...new Set(
        a.roles
          .filter((r) => r.status === 'starting' && r.startAt <= now)
          .map((r) => Math.max(r.startAt, a.lastTick)),
      ),
    ].sort((x, y) => x - y);
    for (const at of starts) {
      accrue(a, at);
      for (const r of a.roles.filter((r) => r.status === 'starting' && r.startAt <= at)) {
        r.startAt = null;
        r.status =
          a.balance > 0 && r.tasks.length ? 'online' : a.balance > 0 ? 'ready' : 'exhausted';
        r.updatedAt = at;
        log(
          r,
          r.status === 'online' ? '已确认托管启动，开始累计在线时间。' : '启动条件尚未满足。',
          r.status === 'online' ? 'info' : 'attention',
          at,
        );
      }
    }
    accrue(a, now);
    return a;
  }
  function snapshot(email) {
    const now = clock();
    return advance(load(normalize(email), now), now);
  }
  async function transact(email, edit) {
    email = normalize(email);
    if (!email) throw Error('请先进入管家。');
    const work = () => {
      const now = clock(),
        a = advance(load(email, now), now);
      const result = edit(a, now);
      rawSet(keyFor(email), JSON.stringify(a));
      return result;
    };
    if (navigator.locks?.request) return navigator.locks.request(PREFIX + keyFor(email), work);
    return work();
  }
  function start(r, a, now) {
    if (r.status === 'online' || r.status === 'starting') return;
    if (!r.planSaved || !r.tasks.length) throw Error('请先保存至少一项托管任务。');
    if (a.balance <= 0) throw Error('邮箱共享余额已用完。');
    r.status = 'starting';
    r.startAt = now + 1;
    r.updatedAt = now;
    log(r, '已提交启动请求，等待运行确认。', 'info', now);
  }
  function setStatus(r, status, now) {
    r.status = status;
    r.startAt = null;
    r.updatedAt = now;
    const words = {
      paused: '已暂停托管，停止计时。',
      reconnecting: '游戏连接中断，重连等待暂停计费。',
      offline: '游戏连接已断开，停止计时。',
      ready: '游戏连接就绪，等待手动启动。',
    };
    log(
      r,
      words[status] || stateNames[status],
      status === 'reconnecting' ? 'attention' : 'info',
      now,
    );
  }
  function eligible(r) {
    return r.planSaved && r.tasks.length > 0 && !['online', 'starting'].includes(r.status);
  }
  function order(a, originRole, now) {
    const r = gameRole(a, originRole);
    const o = {
      id: entryId(),
      source: originRole ? 'start' : 'wallet',
      originRole: originRole || null,
      targets: r && eligible(r) ? [r.id] : [],
      created: now,
      paidAt: null,
    };
    a.orders = a.orders.filter((x) => x.paidAt !== null || x.created >= now - 86400);
    a.orders.push(o);
    return o.id;
  }
  function pay(a, id, now) {
    const o = a.orders.find((x) => x.id === id);
    if (!o) throw Error('这笔演示订单已失效，请重新进入充值。');
    if (o.paidAt !== null) return o;
    o.paidAt = now;
    a.balance += PACK;
    for (const rid of new Set(o.targets)) {
      const r = gameRole(a, rid);
      if (r && eligible(r)) start(r, a, now);
    }
    return o;
  }
  function reconcile(r, battleId, now) {
    const game = r.league;
    if (!battleId || game.pending !== battleId) return game.pending ? 'changed' : 'confirmed';
    game.checks++;
    r.updatedAt = now;
    if (game.checks === 1) {
      log(r, '已核对上一场，战报仍待同步。本次用券 0 张。', 'attention', now);
      return 'waiting';
    }
    game.last = {
      id: battleId,
      at: now,
      scoreBefore: game.points,
      scoreAfter: game.points + 18,
      outcome: '胜利',
    };
    game.points += 18;
    game.pending = null;
    log(r, '上场胜利已核对，积分 +18。本次用券 0 张。', 'info', now);
    return 'confirmed';
  }
  window.HarborState = {
    SAMPLE,
    PACK,
    clock,
    normalize,
    channel,
    channels,
    candidates,
    stateNames,
    gameRole,
    log,
    addRole,
    addPending,
    createAccount,
    sample,
    advance,
    snapshot,
    transact,
    start,
    setStatus,
    eligible,
    order,
    pay,
    reconcile,
    entryId,
    session: () => rawGet('session') || '',
    setSession: (email) => rawSet('session', normalize(email)),
    isVolatile: () => volatile,
  };
})();
