(function harborApp() {
  'use strict';
  const S = window.HarborState,
    V = window.HarborViews;
  const $ = (selector) => document.querySelector(selector);
  const root = $('#content'),
    mast = $('#mast'),
    dock = $('#dock'),
    sheet = $('#sheet');
  const initialLogin = () => ({ email: '', sent: false, code: '', forEmail: '', expires: 0 });
  const initialBind = () => ({ channel: '', verified: false, candidate: '' });
  const ui = {
    login: initialLogin(),
    bind: initialBind(),
    plan: null,
    arena: null,
    logType: 'all',
    logGroup: '',
    logQuery: '',
    reading: null,
  };
  const drafts = new Map(),
    busy = new Set();
  let email = S.session(),
    currentView = null,
    versionKey = '',
    toastTimer = 0;
  $('#sheet .icon-button').innerHTML = V.icon('x');
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const isGamePage = (page, arg) =>
    ['plan', 'connection', 'records', 'scenes'].includes(page) ||
    (page === 'feature' && ['arena', 'league', 'connection', 'journal', 'status'].includes(arg));
  const parse = () =>
    location.hash
      .replace(/^#\/?/, '')
      .split('/')
      .map((x) => {
        try {
          return decodeURIComponent(x);
        } catch {
          return x;
        }
      });
  function routeState(path, tab, depth) {
    return {
      harbor: true,
      path,
      tab,
      depth,
      email,
      role: email ? S.snapshot(email).currentId : null,
    };
  }
  function go(path, { replace = false, tab = null, reset = false } = {}) {
    closeSheet();
    clearTimeout(toastTimer);
    $('#toast').hidden = true;
    const [base] = path.split('/');
    const which =
      tab || (['home', 'manage', 'play'].includes(base) ? base : currentView?.tab || 'home');
    const depth = reset ? 0 : (history.state?.harbor ? history.state.depth : 0) + (replace ? 0 : 1);
    const next = routeState(path, which, depth);
    if (replace || reset || parse().join('/') === path) history.replaceState(next, '', '#/' + path);
    else history.pushState(next, '', '#/' + path);
    render(true);
  }
  function back() {
    if (history.state?.harbor && history.state.depth > 0) {
      history.back();
      return;
    }
    go(email ? 'home' : 'login', { reset: true });
  }
  function toast(text) {
    clearTimeout(toastTimer);
    const node = $('#toast');
    node.textContent = text;
    node.hidden = false;
    toastTimer = setTimeout(() => {
      node.hidden = true;
    }, 2800);
  }
  function announce(text) {
    $('#announcer').textContent = text;
  }
  function showError(message, form = null) {
    const target = (form || root).querySelector('[data-error]');
    if (target) {
      target.textContent = message;
      target.scrollIntoView({ block: 'nearest' });
    } else toast(message);
  }
  function closeSheet() {
    if (sheet.open) sheet.close();
  }
  function showSheet(title, body) {
    $('#sheet-title').textContent = title;
    $('#sheet-body').innerHTML = body;
    if (!sheet.open) sheet.showModal();
  }
  function confirmSheet(title, message, label, act) {
    showSheet(
      title,
      `<p class="sub">${V.esc(message)}</p><div class="actions">${V.button(label, act, 'primary')}${V.button('返回', 'close-sheet', 'secondary')}</div>`,
    );
  }
  function stateKey(a, r) {
    return a
      ? [
          a.email,
          a.balance,
          a.currentId,
          ...a.roles.map((x) =>
            [
              x.id,
              x.status,
              x.used,
              x.planVersion,
              x.arena.version,
              x.league.pending,
              x.league.checks,
              x.events.length,
              x.events[0]?.at,
              x.events[0]?.text,
            ].join('|'),
          ),
        ].join(';')
      : '';
  }
  function editKey(type, c) {
    return [type, c.email, c.r?.id].join('/');
  }
  function draft(type, c) {
    const key = editKey(type, c),
      old = drafts.get(key),
      r = c.r;
    if (
      old &&
      (old.dirty ||
        (old.version === (type === 'arena' ? r.arena.version : r.planVersion) &&
          old.planVersion === r.planVersion))
    )
      return old;
    const fresh =
      type === 'arena'
        ? {
            version: r.arena.version,
            planVersion: r.planVersion,
            limit: r.arena.limit,
            daily: r.tasks.includes('arena') && r.arena.daily,
            rush: r.tasks.includes('arena') && r.arena.rush,
            dirty: false,
          }
        : {
            version: r.planVersion,
            planVersion: r.planVersion,
            values: [...r.tasks],
            dirty: false,
          };
    drafts.set(key, fresh);
    return fresh;
  }
  function render(focus = false) {
    let [page, arg = '', sub = ''] = parse();
    if (page === 'sample') {
      void enterSample(parse().slice(1).join('/') || 'home');
      return;
    }
    if (!email && page !== 'login') {
      go('login', { reset: true });
      return;
    }
    if (email && (!page || page === 'login')) {
      go('home', { reset: true });
      return;
    }
    if (!page) page = 'login';
    let a, r;
    try {
      a = email ? S.snapshot(email) : null;
      r = a ? S.gameRole(a) : null;
    } catch (error) {
      email = '';
      S.setSession('');
      go('login', { reset: true });
      toast(error.message);
      return;
    }
    if (isGamePage(page, arg) && !r) {
      go('home', { replace: true });
      toast('请先添加游戏账号。');
      return;
    }
    if (page === 'add') {
      if (!['1', '2', '3'].includes(arg) || (+arg > 1 && !S.channel(ui.bind.channel))) {
        go('add/1', { replace: true });
        return;
      }
      if (arg === '3' && !ui.bind.verified) {
        go('add/2', { replace: true });
        return;
      }
    }
    const tab = ['home', 'manage', 'play'].includes(page) ? page : history.state?.tab || 'home';
    const c = { page, arg, sub, a, r, email, ui, tab };
    ui.plan = page === 'plan' ? draft('plan', c) : null;
    ui.arena = page === 'feature' && arg === 'arena' ? draft('arena', c) : null;
    currentView = c;
    const out = V.page(c);
    document.title = out.title + ' · 疯狂水世界管家';
    mast.className = out.mode === 'sub' ? 'light' : '';
    mast.innerHTML = out.head;
    root.innerHTML = out.body;
    dock.hidden = !out.withNav;
    dock.innerHTML = out.dock;
    $('.shell').classList.toggle('with-nav', out.withNav);
    versionKey = stateKey(a, r);
    if (page === 'pay' && a?.orders.find((o) => o.id === arg)?.paidAt != null)
      announce('分钟已到账，启动结果见下方。');
    if (focus) {
      window.scrollTo(0, 0);
      root.focus({ preventScroll: true });
    }
  }
  async function transaction(fn, targetEmail = email) {
    return S.transact(targetEmail, fn);
  }
  function requireRole(a, id) {
    const r = S.gameRole(a, id);
    if (!r) throw Error('角色已变化，请重新选择。');
    return r;
  }
  async function enterSample(target = 'home') {
    if (busy.has('sample')) return;
    busy.add('sample');
    try {
      await transaction(() => {}, S.SAMPLE);
      email = S.SAMPLE;
      S.setSession(email);
      ui.bind = initialBind();
      drafts.clear();
      go(target, { reset: true, tab: /^(feature|group|part|play)/.test(target) ? 'play' : 'home' });
    } catch (e) {
      showError(e.message);
    } finally {
      busy.delete('sample');
    }
  }
  function sendCode(form) {
    const input = form.elements.email,
      addr = S.normalize(input.value);
    if (!addr || !input.checkValidity()) {
      showError('请填写有效的管家邮箱。', form);
      input.focus();
      return;
    }
    const buf = new Uint32Array(1);
    globalThis.crypto.getRandomValues(buf);
    ui.login = {
      email: addr,
      forEmail: addr,
      code: String(100000 + (buf[0] % 900000)),
      expires: Date.now() + 300000,
      sent: true,
    };
    render();
    $('#login-code').focus();
    announce('演示验证码已显示在本页。');
  }
  async function login(form) {
    const l = ui.login;
    if (!l.sent) {
      sendCode(form);
      return;
    }
    const addr = S.normalize(form.elements.email.value);
    if (addr !== l.forEmail) {
      showError('邮箱已修改，请重新获取验证码。', form);
      return;
    }
    if (Date.now() > l.expires) {
      showError('验证码已过期，请重新获取。', form);
      return;
    }
    if (form.elements.code.value.trim() !== l.code) {
      showError('验证码不正确，请按上方演示码重新输入。', form);
      form.elements.code.focus();
      return;
    }
    await transaction(() => {}, addr);
    email = addr;
    S.setSession(addr);
    ui.login = initialLogin();
    ui.bind = initialBind();
    drafts.clear();
    go(S.snapshot(addr).roles.length ? 'home' : 'add/1', { reset: true });
  }
  function readArena(form, c) {
    const d = ui.arena;
    if (!d || !form) return;
    d.limit = form.elements.limit.value;
    d.daily = form.elements.daily.checked;
    d.rush = form.elements.rush.checked;
    d.dirty = true;
    const example = $('#arena-example');
    if (example) example.textContent = V.arenaExample(d.limit);
  }
  function stillOnRolePage(c) {
    return (
      email === c.email &&
      currentView?.page === c.page &&
      currentView?.arg === c.arg &&
      S.snapshot(c.email).currentId === c.r.id
    );
  }
  async function saveArena(form, c) {
    readArena(form, c);
    const d = { ...ui.arena },
      limit = Number(d.limit);
    if (!d.limit || !Number.isInteger(limit) || limit < 1 || limit > 300) {
      form.elements.limit.setAttribute('aria-invalid', 'true');
      showError('请输入 1–300 之间的整数百分比。', form);
      form.elements.limit.focus();
      return;
    }
    const roleId = c.r.id;
    await transaction((a, now) => {
      const r = requireRole(a, roleId);
      if (r.arena.version !== d.version || r.planVersion !== d.planVersion) {
        drafts.delete(editKey('arena', c));
        throw Error('此角色的配置已在其他页面更新。请重新进入竞技场核对后再保存。');
      }
      r.arena = { limit, daily: d.daily, rush: d.rush, version: r.arena.version + 1 };
      r.tasks = r.tasks.filter((k) => k !== 'arena');
      if (d.daily || d.rush) r.tasks.push('arena');
      r.planVersion++;
      r.planSaved = true;
      r.updatedAt = now;
      if (!r.tasks.length && ['online', 'starting', 'reconnecting'].includes(r.status))
        S.setStatus(r, 'paused', now);
      S.log(r, '竞技场设置已保存，对手战力上限 ' + limit + '%。', 'info', now);
    }, c.email);
    drafts.delete(editKey('arena', c));
    if (!stillOnRolePage(c)) return;
    render();
    toast('已保存 · 战力上限 ' + limit + '%');
    announce('当前角色的竞技场设置已保存。');
  }
  async function savePlan(form, c) {
    const target = c.r.id;
    const selected = new FormData(form)
      .getAll('task')
      .filter((id) => V.entries.get(id)?.selectable);
    const revision = c.ui.plan.version;
    await transaction((a, now) => {
      const r = requireRole(a, target);
      if (r.planVersion !== revision) {
        drafts.delete(editKey('plan', c));
        throw Error('任务已在其他页面更新。请重新打开托管安排。');
      }
      r.tasks = [...new Set(selected)];
      r.planSaved = true;
      r.planVersion++;
      r.updatedAt = now;
      if (selected.includes('arena') && !r.arena.daily && !r.arena.rush) {
        r.arena.daily = true;
        r.arena.version++;
      }
      if (!r.tasks.length && ['online', 'starting', 'reconnecting'].includes(r.status))
        S.setStatus(r, 'paused', now);
      S.log(r, `已保存托管安排，共 ${r.tasks.length} 项任务。`, 'info', now);
    }, c.email);
    drafts.delete(editKey('plan', c));
    if (!stillOnRolePage(c)) return;
    go('home', { reset: true });
    toast('角色的任务安排已保存');
  }
  async function begin(c) {
    if (!c.r.tasks.length || !c.r.planSaved) {
      go('plan');
      return;
    }
    const rid = c.r.id;
    const orderId = await transaction((a, now) => {
      const r = requireRole(a, rid);
      if (r.status === 'online' || r.status === 'starting') return null;
      if (a.balance <= 0) return S.order(a, rid, now);
      S.start(r, a, now);
      return null;
    }, c.email);
    if (!stillOnRolePage(c)) return;
    if (orderId) {
      go('pay/' + orderId);
      return;
    }
    go('home', { reset: true });
    announce('已提交托管启动请求。');
  }
  async function payOrder(c, trigger) {
    const owner = c.email,
      orderId = c.arg;
    const selected = [...root.querySelectorAll('[data-order-target]:checked')].map(
      (input) => input.dataset.orderTarget,
    );
    root.querySelectorAll('[data-order-target]').forEach((input) => {
      input.disabled = true;
    });
    trigger.disabled = true;
    trigger.textContent = '正在确认模拟到账…';
    await wait(240);
    await transaction((a, now) => {
      const o = a.orders.find((x) => x.id === orderId);
      if (o && o.paidAt === null) o.targets = selected.filter((id) => S.gameRole(a, id));
      S.pay(a, orderId, now);
    }, owner);
    if (email === owner && currentView?.page === 'pay' && currentView.arg === orderId) {
      render(true);
      announce('模拟充值已到账。');
    }
  }
  async function checkLeague(c) {
    const owner = c.email,
      roleId = c.r.id,
      battle = c.r.league.pending;
    if (!battle) {
      go('feature/league');
      return;
    }
    ui.reading = { email: owner, role: roleId };
    if (c.page !== 'feature' || c.arg !== 'league') go('feature/league');
    else render();
    try {
      await wait(330);
      const state = await transaction(
        (a, now) => S.reconcile(requireRole(a, roleId), battle, now),
        owner,
      );
      if (
        email === owner &&
        currentView?.r?.id === roleId &&
        currentView.page === 'feature' &&
        currentView.arg === 'league'
      )
        announce(state === 'confirmed' ? '赛果已确认。' : '战报尚未返回，本次核对用券零张。');
    } finally {
      if (ui.reading?.email === owner && ui.reading?.role === roleId) ui.reading = null;
      if (
        email === owner &&
        currentView?.r?.id === roleId &&
        (currentView.page === 'home' ||
          (currentView.page === 'feature' && currentView.arg === 'league'))
      )
        render();
    }
  }
  function openRoles(c) {
    showSheet('游戏角色', V.rolesSheet(c));
  }
  async function switchRole(c, roleId) {
    if (!c.a.roles.some((x) => x.id === roleId)) throw Error('找不到这个角色。');
    closeSheet();
    await transaction((a) => {
      a.currentId = requireRole(a, roleId).id;
    });
    ui.logQuery = '';
    ui.logGroup = '';
    ui.logType = 'all';
    ui.bind = initialBind();
    go('home', { reset: true });
    announce('已切换到' + S.gameRole(S.snapshot(email)).name);
  }
  async function signOut() {
    closeSheet();
    email = '';
    S.setSession('');
    drafts.clear();
    ui.bind = initialBind();
    ui.login = initialLogin();
    ui.logQuery = '';
    ui.logGroup = '';
    go('login', { reset: true });
  }
  async function changeStatus(c, status) {
    closeSheet();
    await transaction((a, now) => S.setStatus(requireRole(a, c.r.id), status, now));
    go('home', { reset: true });
    announce(status === 'paused' ? '已暂停托管，暂停计费。' : '游戏连接状态已更新。');
  }
  async function action(name, key, el, c) {
    switch (name) {
      case 'back':
        back();
        break;
      case 'close-sheet':
        closeSheet();
        break;
      case 'roles':
        openRoles(c);
        break;
      case 'switch-role':
        await switchRole(c, key);
        break;
      case 'send-code':
        sendCode($('#login-form'));
        break;
      case 'verify-channel':
        ui.bind.verified = true;
        ui.bind.candidate = '';
        go('add/3');
        break;
      case 'start':
        await begin(c);
        break;
      case 'pause':
        confirmSheet(
          '暂停' + c.r.name + '的托管',
          '暂停后停止累计本账号的在线时间，已保存的任务可在恢复后继续。',
          '暂停此角色',
          'confirm-pause',
        );
        break;
      case 'confirm-pause':
        await changeStatus(c, 'paused');
        break;
      case 'topup': {
        const order = await transaction((a, now) => S.order(a, null, now));
        go('pay/' + order);
        break;
      }
      case 'pay':
        await payOrder(c, el);
        break;
      case 'return-order': {
        const order = c.a.orders.find((o) => o.id === c.arg);
        if (order?.originRole) {
          await switchRole(c, order.originRole);
        } else go('wallet', { replace: true });
        break;
      }
      case 'pct-minus':
      case 'pct-plus': {
        const input = $('#arena-limit');
        input.value = String(
          Math.min(300, Math.max(1, (Number(input.value) || 100) + (name === 'pct-plus' ? 1 : -1))),
        );
        readArena($('#arena-form'), c);
        break;
      }
      case 'read-league':
        await checkLeague(c);
        break;
      case 'seed-battle':
        await transaction((a, now) => S.addPending(requireRole(a, c.r.id), now));
        go('feature/league');
        toast('已载入待核对的演示战报');
        break;
      case 'log-type':
        ui.logType = key;
        render();
        break;
      case 'clear-records':
        confirmSheet(
          '清空本角色的演示记录',
          '本次只清空当前角色的本地运行记录。额度和用量明细仍保存在邮箱账户中。',
          '清空记录',
          'confirm-clear',
        );
        break;
      case 'confirm-clear':
        await transaction((a) => {
          requireRole(a, c.r.id).events = [];
        });
        closeSheet();
        render();
        toast('已清空本角色的运行记录');
        break;
      case 'connect-toggle': {
        if (c.r.status === 'offline') await changeStatus(c, 'ready');
        else
          confirmSheet(
            '断开此角色的连接',
            '断开游戏连接后会停止此角色的本次托管和计时。',
            '断开连接',
            'confirm-offline',
          );
        break;
      }
      case 'confirm-offline':
        await changeStatus(c, 'offline');
        break;
      case 'disconnect-demo':
        if (c.email === S.SAMPLE && c.r.status === 'online') await changeStatus(c, 'reconnecting');
        break;
      case 'reconnect-demo':
        if (c.email === S.SAMPLE && c.r.status === 'reconnecting') {
          await transaction((a, now) => {
            const r = requireRole(a, c.r.id);
            if (!a.balance) {
              S.setStatus(r, 'exhausted', now);
              return;
            }
            S.start(r, a, now);
          });
          go('home', { reset: true });
        }
        break;
      case 'empty-wallet':
        if (c.email === S.SAMPLE)
          confirmSheet(
            '载入余额耗尽场景',
            '示例邮箱会切换为零余额，已配置的角色进入额度暂停状态。可从演示场景还原初始数据。',
            '载入示例场景',
            'confirm-empty',
          );
        break;
      case 'confirm-empty':
        if (c.email === S.SAMPLE) {
          await transaction((a, now) => {
            const r = requireRole(a, c.r.id);
            r.used += a.balance;
            a.balance = 0;
            for (const item of a.roles) {
              if (item.planSaved && item.tasks.length) S.setStatus(item, 'exhausted', now);
            }
            S.log(r, '已载入共享余额耗尽的示例快照。', 'attention', now);
          });
          closeSheet();
          go('home', { reset: true });
        }
        break;
      case 'reset-sample':
        if (c.email === S.SAMPLE)
          confirmSheet(
            '还原示例场景',
            '海星号、灯塔号、示例余额和战报将恢复到初始场景。',
            '还原示例邮箱',
            'confirm-reset',
          );
        break;
      case 'confirm-reset':
        if (c.email === S.SAMPLE) {
          await transaction((a, now) => Object.assign(a, S.sample(now)));
          drafts.clear();
          closeSheet();
          go('home', { reset: true });
          toast('已还原示例角色');
        }
        break;
      case 'logout':
        await signOut();
        break;
    }
  }
  function runOnce(id, fn, form = null) {
    if (busy.has(id)) return;
    busy.add(id);
    Promise.resolve()
      .then(fn)
      .catch((error) => showError(error.message || '此操作未完成，请再试一次。', form))
      .finally(() => busy.delete(id));
  }
  document.addEventListener('click', (event) => {
    if (event.target.closest('.skip')) {
      event.preventDefault();
      root.focus();
      return;
    }
    const link = event.target.closest('[data-nav]');
    if (link) {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)
        return;
      event.preventDefault();
      const target = link.dataset.nav;
      if (target === 'sample') {
        void enterSample();
        return;
      }
      if (target === 'add/1' && (currentView.page !== 'add' || currentView.arg === '3'))
        ui.bind = initialBind();
      go(target);
      return;
    }
    const trigger = event.target.closest('[data-act]');
    if (!trigger || trigger.disabled || !currentView) return;
    const c = currentView,
      act = trigger.dataset.act;
    runOnce([c.email, c.r?.id, act, c.page, c.arg, trigger.dataset.key].join('/'), () =>
      action(act, trigger.dataset.key, trigger, c),
    );
  });
  document.addEventListener('submit', (event) => {
    const form = event.target;
    if (!['login-form', 'plan-form', 'arena-form', 'channel-form', 'bind-form'].includes(form.id))
      return;
    event.preventDefault();
    const c = currentView;
    runOnce(
      [form.id, c.email, c.r?.id].join('/'),
      async () => {
        if (form.id === 'login-form') {
          await login(form);
          return;
        }
        if (form.id === 'plan-form') {
          await savePlan(form, c);
          return;
        }
        if (form.id === 'arena-form') {
          await saveArena(form, c);
          return;
        }
        if (form.id === 'channel-form') {
          const ch = new FormData(form).get('channel');
          if (!S.channel(ch)) {
            showError('先选一个游戏渠道。', form);
            return;
          }
          ui.bind = { channel: ch, verified: false, candidate: '' };
          go('add/2');
          return;
        }
        if (form.id === 'bind-form') {
          const roleId = new FormData(form).get('candidate');
          if (!roleId) {
            showError('请选择尚未接入的角色，或更换渠道。', form);
            return;
          }
          await transaction((a, now) => S.addRole(a, ui.bind.channel, roleId, now));
          ui.bind = initialBind();
          go('plan', { reset: true, tab: 'manage' });
          toast('角色已接入，请安排任务');
        }
      },
      form,
    );
  });
  document.addEventListener('input', (event) => {
    const el = event.target;
    if (el.id === 'login-email') ui.login.email = el.value;
    if (el.closest('#arena-form')) {
      readArena(el.form, currentView);
      el.removeAttribute('aria-invalid');
      const error = el.form.querySelector('[data-error]');
      if (error) error.textContent = '';
    }
    if (el.matches('[data-search]')) {
      const wrap = el.closest('.stack'),
        value = el.value.trim();
      wrap.querySelector('[data-results]').innerHTML = V.searchResults(value, el.dataset.search);
      wrap.querySelector('[data-browse]').hidden = !!value;
    }
    if (el.matches('[data-status-search],[data-status-mode]')) {
      const box = $('[data-status-rows]');
      box.innerHTML = V.statusRows(
        currentView,
        $('[data-status-search]').value,
        $('[data-status-mode]').value,
      );
    }
    if (el.matches('[data-log-search],[data-log-group]')) {
      ui.logQuery = $('[data-log-search]').value;
      ui.logGroup = $('[data-log-group]').value;
      $('[data-log-rows]').innerHTML = V.logRows(currentView);
    }
  });
  document.addEventListener('change', (event) => {
    const el = event.target,
      c = currentView;
    if (el.name === 'task' && el.form?.id === 'plan-form') {
      ui.plan.values = new FormData(el.form).getAll('task');
      ui.plan.dirty = true;
      $('#plan-count').textContent =
        `已选 ${ui.plan.values.length} 项` +
        (ui.plan.values.length ? '' : ' · 清空任务后将暂停本角色托管');
    }
    if (el.matches('[data-order-target]')) {
      const rid = el.dataset.orderTarget,
        checked = el.checked;
      runOnce('target/' + c.arg + '/' + rid, async () => {
        await transaction((a) => {
          const o = a.orders.find((x) => x.id === c.arg);
          if (!o || o.paidAt !== null) return;
          const r = S.gameRole(a, rid);
          o.targets = o.targets.filter((x) => x !== rid);
          if (checked && r && S.eligible(r)) o.targets.push(rid);
        });
        if (currentView.page === 'pay' && currentView.arg === c.arg) {
          render();
          root
            .querySelector(`[data-order-target="${CSS.escape(rid)}"]`)
            ?.focus({ preventScroll: true });
        }
      });
    }
  });
  sheet.addEventListener('click', (e) => {
    if (e.target === sheet) {
      const box = sheet.getBoundingClientRect();
      if (
        e.clientX < box.left ||
        e.clientX > box.right ||
        e.clientY < box.top ||
        e.clientY > box.bottom
      )
        closeSheet();
    }
  });
  window.addEventListener('popstate', () => {
    closeSheet();
    const saved = history.state;
    if (
      email &&
      saved?.harbor &&
      (saved.email !== email || (saved.role && saved.role !== S.snapshot(email).currentId))
    ) {
      go('home', { reset: true });
      return;
    }
    render(true);
  });
  window.addEventListener('hashchange', () => {
    const v = parse();
    if (
      currentView?.page !== v[0] ||
      currentView?.arg !== (v[1] || '') ||
      currentView?.sub !== (v[2] || '')
    )
      render(true);
  });
  window.addEventListener('storage', (e) => {
    if (!e.key?.startsWith('cw.mobile.harbor.v1.')) return;
    if (S.session() !== email) {
      email = S.session();
      drafts.clear();
      closeSheet();
      go(email ? 'home' : 'login', { reset: true });
      return;
    }
    if (email && e.key.endsWith('user.' + email)) {
      const a = S.snapshot(email);
      if (a.currentId !== currentView?.r?.id) {
        closeSheet();
        go('home', { reset: true });
        return;
      }
      refreshLive();
    }
  });
  function refreshLive() {
    if (!email || document.hidden || !currentView) return;
    const a = S.snapshot(email),
      r = S.gameRole(a);
    if (!r && currentView.r) {
      go('home', { reset: true });
      return;
    }
    const key = stateKey(a, r);
    if (key !== versionKey) {
      if (
        ['home', 'pay', 'wallet', 'manage', 'connection', 'records', 'account', 'scenes'].includes(
          currentView.page,
        ) &&
        !sheet.open &&
        !document.activeElement?.matches('input,select,textarea')
      ) {
        render();
        return;
      }
    }
    document
      .querySelectorAll('[data-balance]')
      .forEach((el) => (el.textContent = V.num(a.balance)));
    document.querySelectorAll('[data-tail]').forEach((el) => {
      const role = S.gameRole(a, el.dataset.tail);
      if (role) el.textContent = String(role.tail);
    });
    currentView.a = a;
    currentView.r = r;
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshLive();
  });
  setInterval(refreshLive, 650);
  render();
})();
