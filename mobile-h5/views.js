(function harborViews() {
  'use strict';
  const S = window.HarborState,
    C = window.HarborCatalog;
  const entries = new Map(C.entries.map((e) => [e.id, e]));
  const esc = (value) =>
    String(value ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  const num = (n) => Number(n || 0).toLocaleString('zh-CN');
  const clockTime = (sec) =>
    new Date(sec * 1000).toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'Asia/Shanghai',
    });
  const dateTime = (sec) =>
    new Date(sec * 1000).toLocaleDateString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      timeZone: 'Asia/Shanghai',
    }) +
    ' ' +
    clockTime(sec);
  const icon = (name, extra = '') =>
    (window.HarborIcons[name] || '').replace(
      '<svg ',
      `<svg ${extra ? 'class="' + extra + '" ' : ''}`,
    );
  const tile = (name, tone = '') =>
    `<span class="tile ${tone}" aria-hidden="true">${icon(name)}</span>`;
  const title = (id) => entries.get(id)?.title || id;
  const shownState = (a, r) =>
    r.status === 'exhausted' && a.balance > 0 ? '待手动恢复' : S.stateNames[r.status];
  const roleLabel = (r) => (r ? `${r.name} · ${r.server}` : '尚未接入角色');
  const nav = (label, path, klass = 'text-button', symbol = '') =>
    `<a href="#/${esc(path)}" data-nav="${esc(path)}" class="${klass}">${esc(label)}${symbol ? icon(symbol) : ''}</a>`;
  const button = (label, act, klass = 'secondary', symbol = '', key = '', disabled = false) =>
    `<button type="button" class="${klass}" data-act="${esc(act)}"${key ? ` data-key="${esc(key)}"` : ''}${disabled ? ' disabled' : ''}>${esc(label)}${symbol ? icon(symbol) : ''}</button>`;
  const row = (name, sub, path, symbol, suffix = '', tone = '') =>
    `<a class="row" href="#/${esc(path)}" data-nav="${esc(path)}">${tile(symbol, tone)}<span class="row-main"><strong>${esc(name)}</strong>${sub ? `<small>${esc(sub)}</small>` : ''}</span>${suffix ? `<span class="suffix">${esc(suffix)}</span>` : ''}${icon('chevron-right', 'chev')}</a>`;
  const sect = (name, trailing, inner) =>
    `<section class="section"><div class="section-head"><h2>${esc(name)}</h2>${trailing || ''}</div>${inner}</section>`;
  const count = (n) => `<span class="count">${n} 项</span>`;
  const notice = (msg, tone = '') => `<p class="notice ${tone}">${esc(msg)}</p>`;
  const fine = (msg) => `<p class="fine">${esc(msg)}</p>`;
  const dataList = (pairs) =>
    `<dl class="data-list">${pairs.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`;
  const actions = (html) => `<div class="actions">${html}</div>`;
  const empty = (name, sub, symbol = 'circle-check') =>
    `<div class="empty">${tile(symbol, 'green')}<div><strong>${esc(name)}</strong><p class="meta">${esc(sub)}</p></div></div>`;
  const roleStamp = (r) => `<div class="eyeline">${icon('flag')}${esc(roleLabel(r))}</div>`;
  const err = '<p class="error" data-error role="alert"></p>';
  const search = (mode) =>
    `<label class="searchbox">${icon('search')}<input type="search" data-search="${mode}" aria-label="查找${mode === 'manage' ? '托管任务' : '玩法和功能'}" placeholder="${mode === 'manage' ? '查找任务、设置或参数' : '查找玩法、资源或工具'}"></label><div data-results aria-live="polite"></div>`;
  const localFlag = '<span class="demo-label">离线演示</span>';

  function head(c, titleText, mode = 'sub', note = '') {
    const r = c.r;
    if (mode === 'login')
      return `<div class="topline"><span class="brand"><img src="gear.png" alt="">疯狂水世界</span>${localFlag}</div><div class="login-hero"><h1>游戏管家</h1><p>管理游戏角色，查看托管进度。</p></div>`;
    const accountBtn = `<button type="button" class="icon-button account-ico" data-nav="account" aria-label="我的账户与额度">${icon('circle-user-round')}</button>`;
    if (mode === 'root') {
      const switcher = r
        ? `<button class="role-switch" type="button" data-act="roles" aria-label="切换游戏角色，当前${esc(roleLabel(r))}"><img src="gear.png" alt=""><span class="role-text">${esc(roleLabel(r))}</span>${icon('chevron-down')}</button>`
        : `<span class="brand"><img src="gear.png" alt="">疯狂水世界</span>`;
      const time =
        r && c.page === 'home'
          ? `<span class="stamp">${icon('clock-3')}${clockTime(r.updatedAt)} 同步</span>`
          : '';
      return `<div class="topline">${switcher}${accountBtn}</div><div class="mast-body"><div class="mast-row"><h1>${esc(titleText)}</h1>${time}</div>${note ? `<p class="mast-note">${esc(note)}</p>` : ''}</div>`;
    }
    return `<div class="topline"><div class="top-left"><button type="button" data-act="back" class="back" aria-label="返回上一页">${icon('arrow-left')}</button><h1 class="top-title">${esc(titleText)}</h1></div>${r ? `<button class="text-button" data-act="roles" aria-label="切换游戏角色">${esc(r.name)}${icon('chevron-down')}</button>` : localFlag}</div>`;
  }
  function dock(tab) {
    return [
      ['home', '首页', 'house'],
      ['manage', '托管', 'list-checks'],
      ['play', '玩法', 'compass'],
    ]
      .map(
        ([path, label, symbol]) =>
          `<a href="#/${path}" data-nav="${path}" ${path === tab ? 'aria-current="page"' : ''}>${icon(symbol)}<span>${label}</span></a>`,
      )
      .join('');
  }
  function entryRow(e, sub = '') {
    return row(e.title, sub || e.blurb, 'feature/' + e.id, e.icon);
  }
  function taskState(id, r) {
    if (r.status === 'reconnecting') return '等待游戏重连';
    if (r.status === 'starting') return '等待启动确认';
    if (r.status !== 'online') return '启动后生效';
    if (id === 'arena' && r.arena.rush) return '23:40 开始冲榜';
    if (id === 'arena') return `对手上限 ${r.arena.limit}%`;
    if (id === 'factory') return '按生产队列运行';
    if (id === 'league' && r.league.last) return '上场结果已确认';
    return '按计划检查';
  }
  function issue(name, headline, description, control, symbol) {
    return `<div class="issue"><span class="eyeline">${icon(symbol)}${esc(name)}</span><h3>${esc(headline)}</h3>${description ? `<p class="sub">${esc(description)}</p>` : ''}${control}</div>`;
  }
  function login(c) {
    const l = c.ui.login;
    return `<div class="login-intro"><h2>邮箱登录</h2>${icon('mail')}</div><p class="sub">首次验证邮箱后即可创建管家账号。</p>
      <form class="form" id="login-form" novalidate>
        <label class="field" for="login-email">管家邮箱<input id="login-email" name="email" type="email" autocomplete="email" autocapitalize="none" spellcheck="false" value="${esc(l.email)}" placeholder="sailor@example.test" required></label>
        ${l.sent ? `<div class="code-info">本地演示验证码 <b>${esc(l.code)}</b><span> · 5 分钟有效</span></div><label class="field" for="login-code">邮箱验证码<input id="login-code" name="code" inputmode="numeric" type="text" maxlength="6" autocomplete="one-time-code" placeholder="输入六位验证码" required></label>` : fine('此原型在本页显示验证码，可使用示例邮箱。')}
        ${err}<button class="primary full" type="submit">${l.sent ? '进入管家' : '获取验证码'}${icon('arrow-right')}</button>
        ${l.sent ? button('重新获取验证码', 'send-code', 'text-button') : ''}
      </form>
      <div class="sample-link">${nav('快速查看示例角色', 'sample', 'text-button', 'arrow-right')}</div>`;
  }
  function home(c) {
    const { a, r } = c;
    if (!r)
      return `<div class="stack"><h2 class="page-title">添加第一个游戏账号</h2><p class="sub">先选游戏渠道，确认区服和角色后就能安排任务。</p>${nav('添加游戏账号', 'add/1', 'primary', 'plus')}${fine('首次开始托管时检查共享分钟余额。')}</div>`;
    const needs = [];
    if (r.league.pending)
      needs.push(
        issue(
          '跨服积分赛',
          r.league.checks ? '上场战报仍待同步' : '上场结果待核对',
          '',
          button('核对赛果', 'read-league', 'primary', 'arrow-right'),
          'swords',
        ),
      );
    if (r.status === 'exhausted')
      needs.push(
        issue(
          '共享额度',
          a.balance ? '余额已到账，可恢复托管' : '托管已因额度耗尽暂停',
          a.balance ? '邮箱已有可用分钟。请明确选择要恢复的角色。' : '已保存此角色的任务和设置。',
          button(
            a.balance ? '恢复此角色' : '充值并恢复此角色',
            'start',
            needs.length ? 'secondary' : 'primary',
            'play',
          ),
          'wallet',
        ),
      );
    if (!r.tasks.length)
      needs.push(
        issue(
          '首次安排',
          '选择要托管的任务',
          '保存配置后即可准备启动。',
          nav('配置托管任务', 'plan', 'primary', 'arrow-right'),
          'list-checks',
        ),
      );
    if (r.tasks.length && r.status === 'ready' && !needs.length)
      needs.push(
        issue(
          '托管安排',
          '任务已准备好',
          '已保存 ' + r.tasks.length + ' 项任务。',
          button('开始托管', 'start', 'primary', 'play'),
          'play',
        ),
      );
    const stopped = ['paused', 'offline'].includes(r.status);
    const normal = r.tasks.filter((id) => id !== 'league' || !r.league.pending);
    const nlist = normal
      .slice(0, 5)
      .map((id) =>
        row(title(id), '', 'feature/' + id, entries.get(id)?.icon || 'check', taskState(id, r)),
      )
      .join('');
    const pendingSection = needs.length
      ? needs.join('')
      : empty(
          r.status === 'starting'
            ? '正在确认启动'
            : r.status === 'reconnecting'
              ? '管家正在等待重连'
              : '暂无需要处理的事项',
          r.status === 'reconnecting'
            ? '游戏连接恢复后继续累计在线时间。'
            : r.status === 'starting'
              ? '运行回执到达后更新托管状态。'
              : stopped
                ? '当前角色已停止计时，保存的任务可继续使用。'
                : '当前角色按已保存的安排运行。',
        );
    const logs = r.events.slice(0, 2).map(record).join('') || fine('此角色尚无运行记录。');
    return (
      sect(
        '需要你处理',
        count(needs.length),
        pendingSection +
          (stopped && r.tasks.length
            ? button('恢复此角色托管', 'start', 'text-button', 'play')
            : ''),
      ) +
      sect(
        r.status === 'online' ? '正常托管' : '托管任务',
        normal.length > 5
          ? nav(`全部 ${normal.length} 项`, 'manage', 'text-button', 'chevron-right')
          : count(normal.length),
        nlist || fine(r.tasks.length ? '当前任务见上方待处理事项。' : '选好的任务会出现在这里。'),
      ) +
      sect('最近记录', nav('全部记录', 'records', 'text-button', 'chevron-right'), logs)
    );
  }
  function record(event) {
    return `<div class="record"><time>${clockTime(event.at)}</time><span>${esc(event.text)}</span></div>`;
  }
  function library(c, managed = false) {
    const groups = Object.entries(C.groups)
      .map(([id, g]) => [id, g, C.entries.filter((e) => e.group === id && (!managed || e.managed))])
      .filter(([, g, items]) => items.length);
    return `<div class="stack">${search(managed ? 'manage' : 'play')}<div data-browse>
      ${!managed ? sect('挑战与赛况', '', entryRow(entries.get('arena'), '日常挑战与结算冲榜') + entryRow(entries.get('league'), '对位、赛果与周日排名目标')) : ''}
      ${sect(managed ? '全部托管设置' : '全部玩法入口', '', `<div class="group-grid">${groups.map(([id, g, items]) => `<a class="group-link" data-nav="${managed ? 'tasks' : 'group'}/${id}" href="#/${managed ? 'tasks' : 'group'}/${id}">${tile(g.icon)}<span><strong>${esc(g.title)}</strong><small>${items.length} 个入口</small></span></a>`).join('')}</div>`)}
      </div></div>`;
  }
  function searchResults(query, mode) {
    const term = query.trim().toLowerCase();
    if (!term) return '';
    const rows = C.entries
      .filter((e) => mode !== 'manage' || e.managed)
      .map((e) => {
        const sources = [e.title, ...e.aliases, ...e.actions, ...e.fields, ...e.origins, e.blurb];
        return { e, match: sources.find((s) => s.toLowerCase().includes(term)) };
      })
      .filter((x) => x.match);
    return `<p class="fine">找到 ${rows.length} 个入口</p>${rows.map(({ e, match }) => entryRow(e, match === e.title ? e.blurb : match)).join('') || empty('没有匹配的入口', '可以搜索玩法名，也可以输入设置名，例如「战力上限」。', 'search')}`;
  }
  function manage(c) {
    const { r } = c;
    if (!r) return home(c);
    return (
      sect(
        '当前安排',
        count(r.tasks.length),
        `<p class="meta">${r.tasks.length ? esc(r.tasks.map(title).join('、')) : '先选择希望管家执行的任务。'}</p>
      ${actions(nav('修改托管安排', 'plan', 'secondary', 'square-pen') + (['online', 'reconnecting', 'starting'].includes(r.status) ? button('暂停托管', 'pause', 'text-button') : r.tasks.length ? button('开始托管', 'start', 'primary', 'play') : ''))}
      ${r.tasks.includes('arena') ? row('竞技场设置', '查看已保存的对手战力上限', 'feature/arena', 'trophy', `${r.arena.limit}%`) : ''}`,
      ) +
      sect('查找设置', '', library(c, true)) +
      sect(
        '配置工具',
        '',
        row('运行概览', '查找进度与受限条件', 'feature/status', 'radio') +
          row('执行预览', '', 'feature/preview', 'list-checks') +
          row('配置导入与导出', '', 'feature/imports', 'archive') +
          row('运行安排', '', 'feature/runtime', 'timer'),
      )
    );
  }
  function statusRows(c, query, mode) {
    const r = c.r;
    return (
      C.entries
        .filter((e) => (e.managed || e.id === 'league') && e.id !== 'runtime')
        .filter((e) => {
          const pending = e.id === 'league' && r.league.pending;
          const selected = r.tasks.includes(e.id);
          return (
            (mode === 'all' ||
              (mode === 'issues' ? pending || (selected && r.status === 'exhausted') : selected)) &&
            [e.title, ...e.aliases, ...e.fields].join(' ').includes(query)
          );
        })
        .map((e) => {
          const value =
            e.id === 'league' && r.league.pending
              ? '上场待核对'
              : r.tasks.includes(e.id)
                ? r.status === 'exhausted'
                  ? shownState(c.a, r)
                  : taskState(e.id, r)
                : '未加入托管';
          return row(e.title, '', 'feature/' + e.id, e.icon, value);
        })
        .join('') || empty('没有符合条件的项目', '尝试其他名称或显示范围。', 'search')
    );
  }
  function overview(c) {
    return (
      sect(
        '功能状态',
        roleStamp(c.r),
        `<div class="stack"><label class="field">显示范围<select data-status-mode><option value="enabled">已开启</option><option value="issues">异常或受限</option><option value="all">全部项目</option></select></label><label class="field">查找任务<input type="search" data-status-search placeholder="输入功能名称"></label></div><div data-status-rows>${statusRows(c, '', 'enabled')}</div>`,
      ) + otherFunctions(entries.get('status'), true)
    );
  }
  function groupPage(c, managed) {
    const items = C.entries.filter((e) => e.group === c.arg && (!managed || e.managed));
    return `<p class="fine">${items.length} 个${managed ? '托管设置' : '功能入口'}</p>${items.map((e) => entryRow(e)).join('')}`;
  }
  function plan(c) {
    const selected = new Set(c.ui.plan?.values ?? c.r.tasks);
    const arr = C.entries.filter((e) => e.selectable);
    function option(e) {
      return `<label class="choice"><input type="checkbox" name="task" value="${esc(e.id)}" ${selected.has(e.id) ? 'checked' : ''}><span class="row-main"><strong>${esc(e.title)}</strong><small>${esc(e.blurb)}</small></span>${icon(e.icon)}</label>`;
    }
    const common = ['arena', 'factory', 'league'];
    return `${roleStamp(c.r)}<h2 class="page-title">安排托管任务</h2><p class="sub">选好任务并保存，准备就绪后再启动。</p>
      <form id="plan-form" class="form"><section><h3>常用任务</h3><div class="stack tight" style="margin-top:10px">${common.map((id) => option(entries.get(id))).join('')}</div></section>
      <div><h3>更多任务</h3>${Object.entries(C.groups)
        .map(([key, g]) => {
          const rest = arr.filter((e) => e.group === key && !common.includes(e.id));
          return rest.length
            ? `<details class="details-row"><summary>${esc(g.title)}<span class="fine">${rest.length} 项</span></summary>${rest.map(option).join('')}</details>`
            : '';
        })
        .join('')}</div>
      <p class="meta" id="plan-count" role="status">已选 ${selected.size} 项</p>${err}<button class="primary full" type="submit">保存托管安排${icon('check')}</button></form>`;
  }
  function bind(c) {
    const step = Number(c.arg) || 1,
      d = c.ui.bind;
    const steps = `<ol class="steps" aria-label="接入进度">${['选渠道', '登录游戏', '确认角色'].map((s, i) => `<li ${step === i + 1 ? 'aria-current="step"' : ''}><b>${i + 1}</b>${s}</li>`).join('')}</ol>`;
    if (step === 1)
      return `${steps}<h2 class="page-title">选择游戏渠道</h2><p class="sub">请选择游戏角色实际所在的渠道。</p><form class="form" id="channel-form"><div>${S.channels.map((ch) => `<label class="choice"><input type="radio" name="channel" value="${ch.id}" ${d.channel === ch.id ? 'checked' : ''}>${tile(ch.icon)}<span class="row-main"><strong>${ch.name}</strong><small>${ch.hint}</small></span></label>`).join('')}</div>${err}<button class="primary full">下一步${icon('arrow-right')}</button></form>`;
    const channel = S.channel(d.channel);
    if (step === 2)
      return `${steps}<h2 class="page-title">${esc(channel.name)}接入</h2><p class="sub">${d.channel === 'app' ? '使用本地示例游戏身份，读取其区服与角色。' : '此渠道在 v0.0.3 需要电脑完成接入。这里可演示接入完成后的角色选择。'}</p><div class="stack" style="margin-top:20px">${notice(d.channel === 'app' ? '此原型使用示例游戏账号，不需要输入游戏密码。' : '在电脑端完成该渠道的游戏账号接入后，回手机确认区服和角色。')}${button(d.channel === 'app' ? '使用演示账号读取角色' : '模拟电脑接入已完成', 'verify-channel', 'primary full', 'arrow-right')}${nav('重新选择渠道', 'add/1', 'text-button')}</div>`;
    return `${steps}<h2 class="page-title">确认区服和角色</h2><p class="sub">${esc(channel.name)} · 演示角色列表</p><form id="bind-form" class="form"><div>${S.candidates[
      d.channel
    ]
      .map(([id, name, server]) => {
        const exists = !!S.gameRole(c.a, id);
        return `<label class="choice"><input type="radio" name="candidate" value="${id}" ${exists ? 'disabled' : ''} ${d.candidate === id && !exists ? 'checked' : ''}><span class="row-main"><strong>${name}</strong><small>${server} · ${channel.name}${exists ? ' · 已接入' : ''}</small></span></label>`;
      })
      .join(
        '',
      )}</div>${err}<button class="primary full">确认接入角色${icon('check')}</button>${nav('更换游戏渠道', 'add/1', 'text-button')}</form>`;
  }
  function arena(c) {
    const { r } = c,
      d = c.ui.arena;
    const prefs = d || {
      limit: r.arena.limit,
      daily: r.tasks.includes('arena') && r.arena.daily,
      rush: r.tasks.includes('arena') && r.arena.rush,
    };
    return (
      sect(
        '对手选择',
        roleStamp(r),
        `<p class="sub">按自身竞技场战力设置对手上限。100% 表示只选战力不高于自己的对手。</p>
      <form id="arena-form" class="form" novalidate>
      <label class="field" for="arena-limit">对手战力上限（%）</label>
      <div class="pct"><button type="button" data-act="pct-minus" aria-label="减少一个百分点">−</button><input id="arena-limit" name="limit" type="number" step="1" min="1" max="300" inputmode="numeric" value="${esc(prefs.limit)}"><button type="button" data-act="pct-plus" aria-label="增加一个百分点">+</button></div>
      <p id="arena-example" class="meta">${arenaExample(prefs.limit)}</p>
      <div><label class="inline-setting"><span>日常挑战</span><input type="checkbox" name="daily" ${prefs.daily ? 'checked' : ''}></label><label class="inline-setting"><span>23:40 结算冲榜</span><input type="checkbox" name="rush" ${prefs.rush ? 'checked' : ''}></label></div>
      ${err}<button class="primary full">保存竞技场设置${icon('check')}</button></form>`,
      ) +
      sect(
        '已保存的策略',
        '',
        dataList([
          ['当前战力上限', r.arena.limit + '%'],
          ['日常挑战', r.tasks.includes('arena') && r.arena.daily ? '已开启' : '已关闭'],
          ['结算冲榜', r.tasks.includes('arena') && r.arena.rush ? '23:40 开始' : '已关闭'],
        ]) +
          fine(
            r.status === 'online'
              ? '当前角色托管中，新设置在下次检查时采用。'
              : '托管启动后采用已保存的设置。',
          ),
      ) +
      otherFunctions(entries.get('arena'), true)
    );
  }
  function arenaExample(n) {
    n = Number(n);
    if (!Number.isInteger(n) || n < 1 || n > 300) return '请输入 1–300 之间的整数。';
    return `以自身战力 120 万为例，对手上限为 ${Number(((120 * n) / 100).toFixed(1))} 万。`;
  }
  function league(c) {
    const { r, ui } = c,
      g = r.league;
    const checking = ui.reading?.email === c.email && ui.reading?.role === r.id;
    let panel;
    if (g.pending) {
      const heading = checking ? '正在查询上场战报' : g.checks ? '战报尚未返回' : '上场结果待核对';
      panel = `<div class="issue"><div class="eyeline">${icon('swords')}上一次挑战</div><h3>${heading}</h3><p class="sub">${g.checks ? '已查询旧战报，可稍后再核对。' : '核对只查询已经提交的上一场挑战。'}</p>${button(checking ? '正在核对…' : g.checks ? '再次核对赛果' : '核对赛果', 'read-league', 'primary', 'refresh-ccw', '', checking)}</div>
        ${dataList([
          ['本次核对用券', '0 张'],
          ['当前挑战券', g.coupons + ' 张'],
        ])}`;
    } else if (g.last) {
      panel =
        notice('上场胜利已核对，待处理事项已更新。', 'ok') +
        dataList([
          ['上场赛果', g.last.outcome],
          ['积分变化', g.last.scoreBefore + ' → ' + g.last.scoreAfter],
          ['本次核对用券', '0 张'],
          ['核对时间', clockTime(g.last.at)],
        ]);
    } else {
      panel =
        empty('当前没有待核对赛果', '出现结果待确认的比赛时，首页会给出核对入口。') +
        button('载入待核对示例', 'seed-battle', 'text-button', 'arrow-right');
    }
    return (
      sect(
        '上场赛果',
        roleStamp(r),
        panel + actions(nav('返回托管清单', 'home', 'secondary', 'arrow-right')),
      ) +
      sect(
        '赛况',
        '',
        dataList([
          ['当前积分', num(g.points)],
          ['挑战券', g.coupons + ' 张'],
          ['常规冲榜', r.tasks.includes('league') ? '已加入托管安排' : '未加入托管安排'],
        ]),
      ) +
      otherFunctions(entries.get('league'), true)
    );
  }
  function otherFunctions(e, special = false) {
    const parts = e.actions.filter(
      (s) =>
        !special ||
        (!(e.id === 'arena' && ['日常挑战', '结算冲榜', '对手战力上限'].includes(s)) &&
          !(e.id === 'league' && ['核对上一场', '比赛状态与挑战券'].includes(s))),
    );
    if (!parts.length) return '';
    const hasLeafPreview = special && ['arena', 'league', 'status'].includes(e.id);
    if (!hasLeafPreview)
      return sect(
        '操作范围',
        count(parts.length),
        `<ul class="subset">${parts.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>`,
      );
    const links = parts
      .map((s) => row(s, '', `part/${e.id}/${e.actions.indexOf(s)}`, e.icon))
      .join('');
    return sect(
      '其他功能入口',
      '',
      `<details class="details-row"><summary>查看 ${parts.length} 项入口预览</summary>${links}</details>`,
    );
  }
  function generic(c) {
    const e = entries.get(c.arg);
    if (!e) return empty('未找到这个入口', '可返回玩法目录重新选择。', 'search');
    const labels = [...new Set(e.fields)];
    return (
      sect(
        e.title,
        '<span class="demo-label">入口预览</span>',
        `<p class="sub">${esc(e.blurb)}</p>${e.id === 'access' ? actions(nav('添加游戏账号', 'add/1', 'secondary', 'plus')) : e.id === 'worldBoss' ? actions(nav('查看专用阵容', 'feature/boss-preset', 'secondary', 'ship-wheel')) : e.selectable && c.r ? actions(nav(c.r.tasks.includes(e.id) ? '修改托管安排' : '加入托管安排', 'plan', 'secondary', 'list-checks')) : ''}`,
      ) +
      otherFunctions(e) +
      (labels.length
        ? sect(
            '设置与任务',
            count(labels.length),
            `<details class="details-row" ${labels.length < 8 ? 'open' : ''}><summary>查看设置项目</summary><ul class="subset">${labels.map((v) => `<li>${esc(v)}</li>`).join('')}</ul></details>`,
          )
        : '')
    );
  }
  function part(c) {
    const e = entries.get(c.arg),
      label = e?.actions[Number(c.sub)];
    if (!label) return empty('未找到这个入口', '请返回玩法详情。');
    const explanation = {
      冲榜前名次与耗券: '对照本轮冲榜前的排名和已使用的竞技场挑战券。',
      购买一张挑战券:
        '一次只购买一张游戏内挑战券。购买前应展示游戏资源价格，购后以回读结果更新券数。',
      核对购券结果: '采购回执待确认时查询上一笔购券结果，核对完成后再决定下一步。',
      阵容与出战顺序:
        '查看每支队伍的英雄和海兽。保存阵容或调整顺序后，根据回读的队伍状态确认生效。',
      'SVG 站位与移位换位': '选择英雄站位，再点目标格进行移位或换位。',
      海兽跨队转移: '按海兽中文名选择目标，保存后同时核对原队与新队的海兽归属。',
      读取对手与对位预览: '选定一个对手，逐队比较战力和出战顺序。预览本身消耗 0 张挑战券。',
      消耗一张券挑战: '发起一场新挑战会消耗一张游戏内挑战券。上场结果未确认时先核对已提交的比赛。',
      单张购券与购券核对:
        '手动单张购券使用游戏内资源，引用当次报价。购券结果未知时进入原订单核对。',
      常规冲榜与周日升保降: '可设置常规自动冲榜、周日升段／保段／降段目标与开始时间。',
      挑战战报: '按比赛查看对手、积分变化及每一队的交锋结果。',
      查找运行状态: '在运行概览输入功能名称，查看当前角色的进度与限制原因。',
      '已开启、异常与全部项目': '切换显示范围，可以查看已启用任务、受限项目或完整目录。',
      当前进度与条件: '任务行显示该角色的执行进度或阻塞条件，点击进入对应详情。',
      战后舰队维修: '汇总战争后舰队的维修状态、观测来源与当前限制。',
      问题反馈: '发布版可从运行日志进入问题反馈，并附上发生时间、操作步骤和实际结果。',
    };
    return `<div class="stack"><span class="eyeline">${icon(e.icon)}${esc(e.title)} · 入口预览</span><h2 class="page-title">${esc(label)}</h2><p class="sub">${esc(explanation[label] || e.blurb)}</p>${nav('返回' + e.title, 'feature/' + e.id, 'secondary', 'arrow-left')}</div>`;
  }
  function account(c) {
    const { a, r } = c;
    return (
      sect(
        '管家账户',
        '',
        `<div class="eyeline">${icon('mail')}${esc(c.email)}</div>${row('我的额度', '邮箱下的游戏账号共用分钟', 'wallet', 'wallet', num(a.balance) + ' 分钟')}`,
      ) +
      sect(
        '游戏角色',
        r ? roleStamp(r) : '',
        `${button('切换或管理角色', 'roles', 'secondary', 'chevrons-up-down')}${row('添加游戏账号', '选择游戏渠道，再确认区服', 'add/1', 'plus')}${r ? row('运行记录', '', 'records', 'scroll-text') + row('游戏连接与托管交接', '', 'connection', 'plug') : ''}${row('自动重连设置', '', 'feature/reconnect', 'rotate-cw')}${row('账号备份与资料', '', 'feature/backup', 'archive')}${row('渠道接入工具', '', 'feature/access', 'smartphone')}`,
      ) +
      sect(
        '原型演示',
        '',
        `${fine('数据保存在当前浏览器。验证码、支付和游戏回执均为本地演示。')}${S.isVolatile() ? notice('当前浏览器使用临时存储，关闭页面后演示记录可能丢失。', 'warn') : ''}${c.email === S.SAMPLE ? row('演示场景', '核对赛果、重连或余额耗尽', 'scenes', 'sliders-horizontal') : nav('查看独立示例角色', 'sample', 'text-button', 'arrow-right')}${actions(button('退出此邮箱', 'logout', 'secondary', 'log-out'))}`,
      )
    );
  }
  function wallet(c) {
    const { a } = c,
      paid = a.orders
        .filter((o) => o.paidAt !== null)
        .slice()
        .sort((x, y) => y.paidAt - x.paidAt);
    const usage = a.roles
      .map(
        (r) =>
          `<div class="row">${tile('timer')}<span class="row-main"><strong>${esc(roleLabel(r))}</strong><small>${esc(shownState(c.a, r))} · 已累计 <span data-tail="${esc(r.id)}">${r.tail}</span> 秒待结算</small></span><span class="suffix">${num(r.used)} 分钟</span></div>`,
      )
      .join('');
    return (
      `<section class="section bill-top"><span class="eyeline">${icon('wallet')}邮箱共享余额</span><p class="numeric"><span data-balance>${num(a.balance)}</span><small>分钟</small></p><p class="fine">${esc(c.email)} · 余额保留至用完</p>${actions(button('充值分钟', 'topup', 'primary', 'plus'))}</section>` +
      sect('分账号用量', '', usage || fine('接入游戏账号后在这里核对各号用量。')) +
      sect(
        '计时规则',
        '',
        `<details class="details-row"><summary>在线托管满 60 秒扣 1 分钟</summary><p class="sub">每个游戏账号分别累计秒数，手动暂停和游戏掉线时停表。后台在线托管期间，即使关闭手机网页也继续计时。</p>${dataList(
          [
            ['第一次在线托管', '40 秒'],
            ['断线等待重连', '2 分钟 · 暂停计费'],
            ['恢复后在线托管', '20 秒'],
            ['计入共享余额', '1 分钟'],
          ],
        )}</details>`,
      ) +
      sect(
        '充值记录',
        '',
        paid.length
          ? paid
              .map(
                (o) =>
                  `<div class="row">${tile('receipt', 'sun')}<span class="row-main"><strong>模拟充值 30 元</strong><small>${dateTime(o.paidAt)} · 已到账</small></span><b>+43,200</b></div>`,
              )
              .join('')
          : fine('暂无充值记录。'),
      )
    );
  }
  function checkout(c) {
    const { a } = c,
      o = a.orders.find((x) => x.id === c.arg);
    if (!o) return empty('找不到这笔订单', '请从当前邮箱的「我的额度」重新进入。', 'wallet');
    if (o.paidAt !== null) return paid(c, o);
    const eligible = a.roles.filter(S.eligible);
    const list = eligible
      .map(
        (r) =>
          `<label class="choice"><input type="checkbox" data-order-target="${esc(r.id)}" ${o.targets.includes(r.id) ? 'checked' : ''}><span class="row-main"><strong>${esc(roleLabel(r))}</strong><small>${esc(shownState(c.a, r))} · ${r.tasks.length} 项任务已保存</small></span></label>`,
      )
      .join('');
    return (
      `<div class="section bill-top"><span class="eyeline">${icon('ticket')}挂机分钟包</span><p class="numeric">43,200<small>分钟</small></p><p class="meta">30 元一份 · 邮箱共享 · 余额保留至用完</p></div>` +
      sect(
        '到账账户',
        '',
        dataList([
          ['管家邮箱', c.email],
          ['当前共享余额', num(a.balance) + ' 分钟'],
        ]),
      ) +
      sect(
        '到账后启动或恢复',
        count(o.targets.length),
        `${eligible.length ? fine('勾选本次要启动的游戏账号。留空即仅充值。') + `<div style="margin-top:8px">${list}</div>` : fine('本次仅向邮箱共享余额充值。')}`,
      ) +
      sect(
        '模拟支付',
        '',
        fine('本地演示订单，模拟金额为 30 元。') +
          actions(button(payLabel(a, o), 'pay', 'primary full', 'check')),
      )
    );
  }
  function payLabel(a, o) {
    if (!o.targets.length) return '模拟支付 30 元 · 仅充值';
    if (o.targets.length === 1) {
      const role = S.gameRole(a, o.targets[0]);
      const action = role?.status === 'ready' ? '启动' : '恢复';
      return '模拟支付并' + action + ' ' + (role?.name || '所选角色');
    }
    return '模拟支付 · 运行所选 ' + o.targets.length + ' 个账号';
  }
  function paid(c, o) {
    const targets = o.targets.map((id) => S.gameRole(c.a, id)).filter(Boolean);
    return (
      `<div class="section bill-top"><span class="eyeline">${icon('badge-check')}模拟支付已确认</span><h2>43,200 分钟已到账</h2><p class="meta">邮箱共享余额 <b data-balance>${num(c.a.balance)}</b> 分钟</p></div>` +
      sect(
        '本次启动结果',
        '',
        targets.length
          ? targets
              .map(
                (r) =>
                  `<div class="row">${tile(r.status === 'online' ? 'circle-check' : 'clock-3', r.status === 'online' ? 'green' : '')}<span class="row-main"><strong>${esc(roleLabel(r))}</strong><small>${r.status === 'starting' ? '已到账，正在等候启动确认' : esc(shownState(c.a, r))}</small></span></div>`,
              )
              .join('')
          : fine('本次仅充值，共享余额已更新。'),
      ) +
      actions(
        o.originRole
          ? button(
              '返回' + (S.gameRole(c.a, o.originRole)?.name || '角色') + '托管清单',
              'return-order',
              'primary full',
              'arrow-right',
            )
          : nav('查看我的额度', 'wallet', 'primary full', 'arrow-right'),
      )
    );
  }
  function connection(c) {
    const r = c.r,
      active = ['online', 'reconnecting', 'starting'].includes(r.status);
    const controls = active
      ? button('暂停托管', 'pause', 'secondary', 'pause')
      : r.tasks.length
        ? button('启动此角色', 'start', 'primary', 'play')
        : nav('先配置任务', 'plan', 'primary', 'list-checks');
    return (
      sect(
        '当前连接',
        roleStamp(r),
        dataList([
          ['游戏渠道', S.channel(r.channel).name],
          ['托管状态', shownState(c.a, r)],
          ['分钟计费', r.status === 'online' ? '正在计时' : '暂停计费'],
        ]) +
          actions(
            controls +
              button(
                r.status === 'offline' ? '连接游戏（演示）' : '断开游戏连接',
                'connect-toggle',
                'text-button',
              ),
          ),
      ) +
      sect(
        '连接设置',
        '',
        row('自动重连', '等待间隔、深夜时段与重试限制', 'feature/reconnect', 'rotate-cw') +
          row('账号备份与资料', '', 'feature/backup', 'archive'),
      )
    );
  }
  function logGroup(event) {
    if (event.text.includes('跨服') || event.text.includes('战报') || event.text.includes('上场'))
      return '跨服积分赛';
    if (event.text.includes('竞技场')) return '竞技场';
    if (event.text.includes('工厂')) return '工厂生产';
    if (event.text.includes('接入')) return '账号接入';
    return '托管与连接';
  }
  function logRows(c) {
    const { ui, r } = c;
    const list = r.events.filter(
      (e) =>
        (ui.logType !== 'issues' || e.kind === 'attention') &&
        (!ui.logGroup || ui.logGroup === logGroup(e)) &&
        (!ui.logQuery || e.text.includes(ui.logQuery)),
    );
    return list.map(record).join('') || fine('没有符合条件的记录。');
  }
  function records(c) {
    const { ui, r } = c;
    const filters = [
      ['all', '全部'],
      ['issues', '需要留意'],
    ]
      .map(
        ([key, label]) =>
          `<button class="chip" type="button" data-act="log-type" data-key="${key}" aria-pressed="${(ui.logType || 'all') === key}">${label}</button>`,
      )
      .join('');
    const options = ['托管与连接', '账号接入', '工厂生产', '竞技场', '跨服积分赛']
      .map((g) => `<option ${ui.logGroup === g ? 'selected' : ''}>${g}</option>`)
      .join('');
    return `${roleStamp(r)}<div class="stack" style="margin-top:12px"><div class="chips">${filters}</div><label class="field">功能分类<select data-log-group><option value="">全部功能</option>${options}</select></label><label class="field">查找记录<input type="search" data-log-search placeholder="任务或关键词" value="${esc(ui.logQuery || '')}"></label></div>
   <div data-log-rows style="margin-top:12px">${logRows(c)}</div>${actions(button('清空本角色的演示记录', 'clear-records', 'text-button') + nav('问题反馈入口', 'part/journal/4', 'text-button', 'chevron-right'))}`;
  }
  function scenes(c) {
    const r = c.r;
    if (!r || c.email !== S.SAMPLE) return empty('仅示例角色提供场景切换', '可返回账户查看示例。');
    return `<div class="stack">${roleStamp(r)}${notice('场景操作只改变这个本地示例邮箱的数据。')}${button('载入上场赛果待核对', 'seed-battle', 'secondary', 'swords')}
      ${r.status === 'online' ? button('模拟游戏连接中断', 'disconnect-demo', 'secondary', 'wifi-off') : r.status === 'reconnecting' ? button('模拟游戏连接恢复', 'reconnect-demo', 'secondary', 'rotate-cw') : fine('角色在线托管时，可演示断线与重连计费。')}
      ${button('演示共享余额用尽', 'empty-wallet', 'secondary', 'wallet')}${button('还原示例邮箱初始场景', 'reset-sample', 'text-button', 'refresh-ccw')}</div>`;
  }
  function rolesSheet(c) {
    return `${c.a.roles.map((r) => `<button class="row" type="button" data-act="switch-role" data-key="${esc(r.id)}">${tile(r.id === c.a.currentId ? 'circle-check' : 'flag', r.id === c.a.currentId ? 'green' : '')}<span class="row-main"><strong>${esc(roleLabel(r))}</strong><small>${S.channel(r.channel).name} · ${shownState(c.a, r)}</small></span>${r.id === c.a.currentId ? '<span class="suffix">当前角色</span>' : ''}</button>`).join('') || fine('尚未接入游戏角色。')}${actions(nav('添加游戏账号', 'add/1', 'primary', 'plus'))}`;
  }
  function page(c) {
    const e = entries.get(c.arg),
      group = C.groups[c.arg];
    let titleText,
      body,
      mode = 'sub',
      note = '',
      withNav = true;
    switch (c.page) {
      case 'login':
        titleText = '进入管家';
        body = login(c);
        mode = 'login';
        withNav = false;
        break;
      case 'home':
        titleText = c.r ? shownState(c.a, c.r) : '尚未接入';
        mode = 'root';
        note = c.r
          ? c.r.status === 'reconnecting'
            ? '游戏连接中断 · 暂停计费'
            : c.r.status === 'online'
              ? `${c.r.tasks.length} 项任务已安排 · 在线计时`
              : `${c.r.tasks.length} 项任务已安排 · 暂停计费`
          : '先添加一个游戏角色';
        body = home(c);
        break;
      case 'manage':
        mode = 'root';
        titleText = '托管任务';
        body = manage(c);
        break;
      case 'play':
        mode = 'root';
        titleText = '玩法目录';
        body = library(c);
        break;
      case 'group':
      case 'tasks':
        titleText = group?.title || '功能目录';
        body = groupPage(c, c.page === 'tasks');
        break;
      case 'plan':
        titleText = '配置任务';
        body = plan(c);
        withNav = false;
        break;
      case 'feature':
        titleText = e?.title || '功能详情';
        body =
          c.arg === 'arena'
            ? arena(c)
            : c.arg === 'league'
              ? league(c)
              : c.arg === 'journal'
                ? records(c)
                : c.arg === 'connection'
                  ? connection(c)
                  : c.arg === 'status'
                    ? overview(c)
                    : generic(c);
        break;
      case 'part':
        titleText = e?.title || '功能入口';
        body = part(c);
        break;
      case 'add':
        titleText = '添加游戏账号';
        body = bind(c);
        withNav = false;
        break;
      case 'account':
        titleText = '我的账户';
        body = account(c);
        break;
      case 'wallet':
        titleText = '我的额度';
        body = wallet(c);
        break;
      case 'pay':
        titleText = '充值分钟';
        body = checkout(c);
        withNav = false;
        break;
      case 'connection':
        titleText = '连接与托管';
        body = connection(c);
        break;
      case 'records':
        titleText = '运行记录';
        body = records(c);
        break;
      case 'scenes':
        titleText = '演示场景';
        body = scenes(c);
        break;
      default:
        titleText = '入口未找到';
        body =
          empty('入口未找到', '返回首页后可重新查找。', 'search') +
          nav('返回首页', 'home', 'secondary');
        break;
    }
    return {
      title: titleText,
      head: head(
        c,
        c.page === 'feature' &&
          e &&
          !['arena', 'league', 'connection', 'journal', 'status'].includes(e.id)
          ? C.groups[e.group].title
          : titleText,
        mode,
        note,
      ),
      body,
      mode,
      withNav,
      dock: withNav ? dock(c.tab) : '',
    };
  }
  window.HarborViews = {
    page,
    entryRow,
    entries,
    button,
    nav,
    icon,
    esc,
    num,
    title,
    notice,
    roleLabel,
    rolesSheet,
    record,
    statusRows,
    logRows,
    searchResults,
    arenaExample,
    payLabel,
  };
})();
