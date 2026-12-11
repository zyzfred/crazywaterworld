const leaguePanel = (() => {
  let owner = null, state = null, editor = null, requestVersion = 0, refreshing = false, settingsDirty = false;
  const busy = new Set();
  const drafts = new Map();
  const status = message => { $('league-status').textContent = message; };
  const node = (tag, text, className) => {
    const element = document.createElement(tag);
    if (text != null) element.textContent = text;
    if (className) element.className = className;
    return element;
  };
  const button = (text, handler) => {
    const element = node('button', text, 'config-small-button');
    element.type = 'button'; element.onclick = handler; return element;
  };
  const option = (value, text) => {
    const element = node('option', text);
    element.value = String(value); return element;
  };
  const format = value => Number.isSafeInteger(value) ? value.toLocaleString('zh-CN') : '—';
  const rank = value => Number.isSafeInteger(value) ? '第 ' + value + ' 名' : '—';
  const timeFormat = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const date = seconds => seconds > 0 ? timeFormat.format(seconds * 1000) : '';
  const token = () => globalThis.crypto.randomUUID();
  const post = (path, body = {}) => call('/api/league/' + path, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ confirm: true, ...body }) });
  const visible = () => !$('tab-stages').classList.contains('hidden') && !document.hidden;

  function controls() {
    const blocked = busy.has(owner);
    const connected = Boolean(state?.version);
    $('league-buy').disabled = blocked || !connected || !state.buyPrice || state.diamonds == null && !state.purchasePending;
    $('league-opponents').disabled = blocked || !connected || Boolean(state.battleReason || state.fightPending);
    $('league-reports-refresh').disabled = blocked || !connected;
    $('league-reconcile').hidden = !state?.fightPending;
    $('league-reconcile').disabled = blocked || !connected;
    for (const id of ['league-auto-climb', 'league-mode', 'league-start-time', 'league-settings-save']) $(id).disabled = blocked || state?.revision == null;
    for (const field of $('league-editor-body').querySelectorAll('button, select')) field.disabled = blocked || !connected || Boolean(state.fightPending) || field.dataset.conflict === 'true';
    for (const field of $('league-targets').querySelectorAll('button')) field.disabled = blocked || !connected || Boolean(state.fightPending) || field.dataset.conflict === 'true';
    const fight = $('league-fight-button');
    if (fight) fight.disabled = blocked || !connected || state.tickets < 1 || Boolean(state.fightPending || state.battleReason);
  }

  function render(value) {
    const old = state;
    state = value;
    $('league-dan').textContent = state.danName || '—';
    $('league-rank').textContent = rank(state.mine?.rank);
    $('league-score').textContent = format(state.mine?.score);
    $('league-tickets').textContent = state.tickets == null ? '—' : format(state.tickets) + ' 张';
    $('league-buy').textContent = state.purchasePending ? '核对上次购券' : '购买 1 张挑战券' + (state.buyPrice ? ' · ' + state.buyPrice + ' 钻石' : '');
    const season = [];
    if (state.period) season.push('结算 ' + date(state.period));
    if (state.nextPointTime > state.now / 1000 && state.tickets < 10) season.push('下张券 ' + date(state.nextPointTime));
    if (state.version && !state.buyPrice) season.push('当前无法报价或已达购券上限');
    $('league-season').textContent = season.join(' · ');
    $('league-auto-status').textContent = state.settings ? (state.settings.autoClimb ? (state.running ? '常规冲榜已开启 · 挂机中' : '常规冲榜已开启 · 待挂机') : '常规冲榜已关闭') : '';
    if (!settingsDirty && state.settings) {
      $('league-auto-climb').checked = Boolean(state.settings.autoClimb);
      $('league-mode').value = state.settings.mode;
      $('league-start-time').value = state.settings.startTime;
    }
    const history = state.weekly, checkpoint = history?.checkpoint, final = history?.final;
    const texts = [];
    if (checkpoint) texts.push((checkpoint.late ? '23:40 未实时读取，补录 ' : '23:40 检查 ') + rank(checkpoint.rank)
      + (checkpoint.reached ? ' · 在降段区' : ' · 未确认达标'));
    if (final) texts.push('结算后段位 ' + (['', '咸鱼', '对虾', '青蟹', '龙虾', '白鲨', '克拉肯', '利维坦'][final.dan] || final.dan));
    if (state.settings?.mode !== 'off' && state.version && !state.running) texts.push('开始挂机后执行周日策略');
    $('league-week-result').textContent = texts.join(' · ');
    if (!old || old.version !== state.version) {
      $('league-preview').replaceChildren();
      if (editor && $('league-editor').open) renderEditor();
    }
    controls();
  }

  function reset(account) {
    drafts.clear(); owner = account; state = null; editor = null; settingsDirty = false; refreshing = false; requestVersion++;
    for (const id of ['league-editor-body', 'league-targets', 'league-preview', 'league-reports']) $(id).replaceChildren();
    render({});
  }

  async function refresh({ quiet = false, force = false } = {}) {
    const account = current;
    if (owner !== account) reset(account);
    if (!account) { status('请先选择账号'); return; }
    if (refreshing && !force) return;
    const version = ++requestVersion;
    refreshing = true;
    $('league-refresh').disabled = true;
    if (!quiet) status('正在读取积分赛');
    try {
      const value = await call('/api/league');
      if (owner !== account || version !== requestVersion) return;
      render(value);
      if (!quiet || value.reason) status(value.reason || value.battleReason || value.fight?.message || '积分赛已同步');
      if (!editor && $('league-editor').open && value.version) void loadEditor();
    } catch (error) {
      if (owner === account && version === requestVersion) {
        if (!quiet) render(state?.settings ? { settings: state.settings, revision: state.revision, baseRevision: state.baseRevision } : {});
        status(error.message);
      }
    } finally {
      if (version === requestVersion) { refreshing = false; $('league-refresh').disabled = false; }
    }
  }

  async function action(work, { update = true, updateEditor = false } = {}) {
    const account = owner;
    if (!account || current !== account || busy.has(account)) return;
    busy.add(account); controls();
    let note = '';
    try { note = await work(account); }
    catch (error) { note = error.message; }
    finally {
      if (owner === account && current === account && update) await refresh({ quiet: true, force: true });
      if (updateEditor && owner === account && current === account && $('league-editor').open) await loadEditor();
      busy.delete(account);
      if (owner === account && current === account) {
        controls();
        if (note) status(note);
      }
    }
  }

  function renderEditor() {
    const container = $('league-editor-body');
    container.replaceChildren();
    if (!state?.version || !editor) return;
    const count = state.teamCount;
    if (![2, 3].includes(count)) { container.append(node('p', '本组所需队伍数尚未同步', 'dim')); return; }
    const data = state;
    const expand = Array.from({ length: count }, (_, i) => i + 1);
    const currentOrder = data.teams.map(t => t.index);
    if (currentOrder.length === count) {
      const orderBar = node('div', null, 'bar');
      const order = node('select'); order.id = 'league-order';
      const label = node('label', '出战顺序'); label.htmlFor = order.id;
      function choices(values, start = []) {
        if (!values.length) return [start];
        return values.flatMap(v => choices(values.filter(n => n !== v), [...start, v]));
      }
      for (const row of choices(expand)) order.append(option(row.join(','), row.map(i => i + ' 队').join(' → ')));
      order.value = currentOrder.join(',');
      orderBar.append(label, order, button('保存顺序', () => action(async () => {
        const result = await post('formation', { version: data.version, order: order.value.split(',').map(Number) });
        return result.message;
      })));
      container.append(orderBar);
    }
    const grid = node('div', null, 'league-teams');
    const petFields = new Map();
    const names = new Map(), counts = new Map();
    for (const pet of editor.pets) {
      const label = [pet.name, pet.quality && pet.quality + '色', pet.star != null && pet.star + '星', pet.level && 'Lv.' + pet.level].filter(Boolean).join(' · ');
      const number = (counts.get(label) ?? 0) + 1;
      counts.set(label, number);
      names.set(pet.id, number === 1 ? label : label + '（' + number + '）');
    }
    for (const t of data.teams) {
      if (t.petUid && !names.has(t.petUid)) names.set(t.petUid, '第 ' + t.index + ' 队已装备海兽（资料未同步）');
    }
    function intendedPet(index) {
      const saved = data.teams.find(t => t.index === index);
      const draft = drafts.get(index);
      return draft && draft.basis === JSON.stringify(saved ?? null) ? draft.formation.petUid : saved?.petUid;
    }
    function refreshPetChoices() {
      for (const [index, { pet, save }] of petFields) {
        const selected = drafts.has(index) ? drafts.get(index).formation.petUid : data.teams.find(t => t.index === index)?.petUid;
        pet.replaceChildren(option('', '不配置海兽'));
        for (const [id, label] of names) {
          const other = expand.find(i => i !== index && intendedPet(i) === id);
          const row = option(id, label + (other ? ' · 第 ' + other + ' 队占用' : ''));
          row.disabled = Boolean(other && selected !== id);
          pet.append(row);
        }
        pet.value = selected || '';
        const source = selected && data.teams.find(t => t.index !== index && t.petUid === selected);
        save.textContent = source ? '从第 ' + source.index + ' 队移入海兽并保存第 ' + index + ' 队' : '保存第 ' + index + ' 队';
      }
    }
    for (const index of expand) {
      const stored = data.teams.find(t => t.index === index);
      const basis = JSON.stringify(stored ?? null);
      const draft = drafts.get(index);
      const conflict = draft && draft.basis !== basis;
      const initial = draft?.formation ?? stored;
      const occupied = new Set(data.teams.filter(t => t.index !== index).flatMap(t => t.heroPositions.map(h => h.heroId)));
      const team = node('fieldset', null, 'league-team');
      team.append(node('legend', '第 ' + index + ' 队'));
      const label = (text, control) => {
        const row = node('label', null, 'league-field');
        control.setAttribute('aria-label', text);
        row.append(node('span', text), control);
        return row;
      };
      const preset = node('select'), pet = node('select');
      for (const p of editor.presets) preset.append(option(p.id, p.name));
      preset.value = String(initial?.presetId ?? 1);
      const formation = () => ({ index, presetId: Number(preset.value), petUid: pet.value || null, heroPositions: board.chosen() });
      const remember = () => drafts.set(index, { basis: draft?.basis ?? basis, formation: formation() });
      const canEdit = () => Boolean(current && current === owner && state?.version && !state.fightPending && !busy.has(owner));
      const board = leagueFormationBoard({ editor, initial: initial?.heroPositions ?? [], preset, occupied, teamIndex: index, canEdit, onChange: remember });
      pet.onchange = () => { remember(); refreshPetChoices(); };
      const save = button('保存第 ' + index + ' 队', () => action(async account => {
        const next = formation();
        const source = next.petUid && data.teams.find(t => t.index !== index && t.petUid === next.petUid);
        if (source && intendedPet(source.index) === next.petUid) return '请先在第 ' + source.index + ' 队卸下这只海兽';
        const result = await post('formation', { version: data.version, formation: next, ...(source ? { releasePetFrom: source.index } : {}) });
        if (result.ok && account === owner) {
          drafts.delete(index);
          const sourceDraft = source && drafts.get(source.index);
          if (sourceDraft && sourceDraft.basis === JSON.stringify(source)) {
            sourceDraft.basis = JSON.stringify({ ...source, petUid: null });
            if (sourceDraft.basis === JSON.stringify(sourceDraft.formation)) drafts.delete(source.index);
          }
        }
        return result.message;
      }, { updateEditor: true }));
      petFields.set(index, { pet, save });
      save.dataset.conflict = String(Boolean(conflict));
      team.append(label('阵法', preset), board.root, label('海兽', pet), save);
      if (conflict) {
        team.append(node('p', '服务器上的队伍已变化，当前保留了你的草稿。', 'dim'),
          button('载入最新队伍', () => { drafts.delete(index); renderEditor(); }));
      }
      grid.append(team);
    }
    refreshPetChoices();
    container.append(grid);
    controls();
  }

  async function loadEditor() {
    const account = owner;
    if (!state?.version || !account) return;
    try {
      const data = await call('/api/league/editor');
      if (owner !== account || current !== account) return;
      editor = data; renderEditor();
    } catch (error) { if (owner === account) status(error.message); }
  }

  $('league-editor').ontoggle = () => { if ($('league-editor').open) void loadEditor(); };
  $('league-refresh').onclick = async () => {
    const reloadEditor = Boolean(editor);
    await refresh();
    if (reloadEditor && $('league-editor').open) await loadEditor();
  };
  $('league-buy').onclick = () => action(async () => {
    const result = await post('ticket', { token: token(), price: state.buyPrice });
    return result.message;
  });
  $('league-reconcile').onclick = () => action(async () => (await post('reconcile')).message);
  $('league-auto-climb').onchange = $('league-mode').onchange = $('league-start-time').oninput = () => { settingsDirty = true; };
  $('league-settings-form').onsubmit = event => {
    event.preventDefault();
    return action(async account => {
      const response = await post('settings', { autoClimb: $('league-auto-climb').checked, mode: $('league-mode').value, startTime: $('league-start-time').value,
        revision: state.revision, baseRevision: state.baseRevision });
      if (owner === account && current === account) settingsDirty = false;
      return response.message;
    });
  };

  function renderPreview(data, rival) {
    const target = $('league-preview'); target.replaceChildren();
    if (!data.quote) { target.append(node('p', data.reason || '未能确认出战条件', 'dim')); return; }
    const estimate = data.plan ? ' · 预判 ' + data.plan.wins + ' 胜 / ' + data.plan.losses + ' 负' : '';
    target.append(node('p', rival.name + estimate, 'league-preview-title'));
    const list = node('ol', null, 'league-lanes');
    for (const lane of data.plan?.lanes ?? []) {
      const row = node('li');
      row.append(node('span', '第 ' + lane.position + ' 位 · 我方 ' + lane.index + ' 队'),
        node('strong', format(lane.own) + ' 对 ' + format(lane.enemy)), node('span', lane.verdict > 0 ? '预计胜' : lane.verdict < 0 ? '预计负' : '待判断', 'dim'));
      list.append(row);
    }
    const start = button('消耗 1 张券挑战', () => action(async account => {
      const result = await post('fight', { token: token(), target: rival.id, quote: data.quote });
      if (owner === account && current === account) target.replaceChildren(node('p', result.message));
      return result.message;
    }));
    start.id = 'league-fight-button';
    target.append(list, start);
    controls();
  }

  $('league-opponents').onclick = () => action(async account => {
    const data = await post('opponents');
    if (owner !== account || current !== account) return;
    const targets = $('league-targets'); targets.replaceChildren(); $('league-preview').replaceChildren();
    if (!data.rivals?.length) { targets.append(node('p', data.reason || '当前没有对手', 'dim')); return; }
    for (const rival of data.rivals) {
      const row = node('div', null, 'league-rival');
      row.append(node('span', rival.name + ' · ' + format(rival.score) + ' 分 · 战力 ' + format(rival.power)),
        button('查看对位', () => action(async selected => {
          const preview = await post('preview', { target: rival.id });
          if (owner === selected && current === selected) renderPreview(preview, rival);
        }, { update: false })));
      targets.append(row);
    }
  }, { update: false });

  $('league-reports-refresh').onclick = () => action(async account => {
    const data = await call('/api/league/reports');
    if (owner !== account || current !== account) return;
    const reports = $('league-reports'); reports.replaceChildren();
    if (!data.length) { reports.append(node('p', '暂无战报', 'dim')); return; }
    for (const report of [...data].sort((a, b) => b.fightTime - a.fightTime).slice(0, 20)) {
      const detail = node('details', null, 'league-report');
      const result = report.after > report.before ? '胜利' : report.after < report.before ? '战败' : '积分未变化';
      detail.append(node('summary', [date(report.fightTime), report.attack ? '进攻' : '防守', report.name, result, format(report.before) + ' → ' + format(report.after)].join(' · ')));
      const list = node('ol', null, 'league-lanes');
      for (const round of report.rounds) list.append(node('li', [round.left, '对', round.right, round.leftWon ? '左方胜' : '右方胜', round.id ? '战报 ' + round.id : ''].filter(Boolean).join(' · ')));
      detail.append(list); reports.append(detail);
    }
  }, { update: false });

  setInterval(() => { if (visible() && current && !busy.has(current)) void refresh({ quiet: true }); }, 20000);
  return {
    open() { void refresh(); },
    accountChanged() { if (current !== owner) reset(current); if (visible()) void refresh(); },
  };
})();
