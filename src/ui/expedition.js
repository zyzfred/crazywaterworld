const expeditionDrafts = new Map();
const expeditionResults = new Map();
const expeditionRunning = new Set();

function expeditionButton(label, account, action, data, extra, group) {
  const button = smallButton(label);
  button.disabled = expeditionRunning.has(account);
  button.onclick = async () => {
    if (current !== account || snapshot.paused || disconnected.has(account) || button.disabled || expeditionRunning.has(account)) return;
    expeditionRunning.add(account);
    if (group) for (const control of group.querySelectorAll('button, input')) control.disabled = true;
    button.disabled = true;
    button.textContent = '正在执行…';
    try {
      const result = await call('/api/expedition/step', { method: 'POST',
        body: JSON.stringify({ confirm: true, action, version: data.version, ...extra() }) });
      expeditionResults.set(account, { message: result.message });
      if (action === 'start' && result.view.mode !== 'select') expeditionDrafts.delete(account);
      if (current === account) {
        const box = $('expedition-view');
        viewVersions.set('expedition', (viewVersions.get('expedition') || 0) + 1);
        box.removeAttribute('aria-busy');
        box.progressSnapshot = JSON.stringify(result.view);
        expeditionRunning.delete(account);
        renderExpedition(clear(box), result.view, account);
      }
    } catch (error) {
      expeditionResults.set(account, { message: error.message, error: true });
      if (current === account) reportError(error);
    } finally {
      expeditionRunning.delete(account);
      if (current === account && button.isConnected) {
        delete $('expedition-view').progressSnapshot;
        await refreshProgression('expedition');
      }
    }
  };
  return button;
}

function expeditionRoster(box, data, account, status) {
  const roster = new Set(data.candidates.map(hero => hero.heroId));
  const draft = expeditionDrafts.get(account);
  const selected = new Set(draft?.version === data.version ? draft.ids.filter(id => roster.has(id)) : data.suggested);
  const field = el('fieldset', 'expedition-roster');
  field.append(el('legend', '', '选择出征英雄'));
  const list = el('div', 'expedition-roster-list');
  const controls = el('div', 'bar');
  const baseline = smallButton('恢复战力前 ' + data.heroCount);
  const start = expeditionButton('确认名单并开始', account, 'start', data, () => ({ heroIds: [...selected] }), field);
  const update = () => {
    const count = selected.size;
    status.textContent = '已选 ' + count + ' / ' + data.heroCount;
    start.disabled = expeditionRunning.has(account) || count !== data.heroCount;
    baseline.disabled = expeditionRunning.has(account);
    for (const input of list.querySelectorAll('input')) {
      input.checked = selected.has(input.value);
      input.disabled = expeditionRunning.has(account) || !input.checked && count >= data.heroCount;
    }
    expeditionDrafts.set(account, { version: data.version, ids: [...selected] });
  };
  for (const hero of data.candidates) {
    const item = el('label', 'expedition-pick');
    const input = el('input');
    input.type = 'checkbox';
    input.value = hero.heroId;
    input.onchange = () => {
      if (input.checked) selected.add(hero.heroId);
      else selected.delete(hero.heroId);
      update();
    };
    item.append(input, el('span', '', hero.name), el('span', 'dim', hero.career + ' · ' + fmt(hero.power)));
    list.append(item);
  }
  baseline.onclick = () => { selected.clear(); for (const id of data.suggested) selected.add(id); update(); };
  controls.append(status, baseline, start);
  field.append(controls, list);
  box.append(field);
  update();
}

function renderExpedition(box, data, account) {
  const result = expeditionResults.get(account);
  if (result) {
    const status = el('p', result.error ? 'warn' : 'ok', result.message);
    status.setAttribute('role', 'status');
    box.append(status);
  }
  if (data.mode === 'locked') { box.append(el('p', 'dim', data.reason)); return; }
  const header = el('div', 'expedition-status');
  header.append(el('strong', '', data.raidName || '远征进度'), el('span', '', '已通过 ' + data.passed + ' / ' + (data.total || '—')));
  if (data.endTime) {
    const text = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
      hour12: false, timeZone: 'Asia/Shanghai' }).format(data.endTime * 1000);
    header.append(el('span', 'dim', '本期截至 ' + text + '（北京时间）'));
  }
  box.append(header);
  if (data.reason) box.append(el('p', 'dim', data.reason));
  if (data.mode === 'pending') {
    box.append(expeditionButton('核对上次结果', account, 'reconcile', data, () => ({}), box));
    return;
  }
  if (data.mode === 'select') {
    const status = el('span', 'dim');
    status.setAttribute('role', 'status');
    expeditionRoster(box, data, account, status);
    return;
  }
  if (data.heroes?.length) {
    const details = el('details', 'expedition-details');
    details.append(el('summary', '', '出征名单与血量（' + data.heroes.filter(hero => hero.hp > 0).length + ' 人存活）'),
      table(['英雄', '职业', '状态', '专武等级'], data.heroes.map(hero => [
        hero.name, hero.career || '—', hero.hp === 0 ? '阵亡' : hero.hpRatio == null ? fmt(hero.hp) : Math.round(hero.hpRatio * 100) + '%',
        hero.exclusiveLevel || '—',
      ])));
    box.append(details);
  }
  if (data.mode === 'buff') {
    const controls = el('div', 'bar');
    controls.append(el('strong', '', '待选增益'));
    for (const buff of data.buffs) controls.append(expeditionButton(buff.name + (buff.id === data.suggestedBuff ? '（建议）' : ''),
      account, 'buff', data, () => ({ buffId: buff.id }), controls));
    box.append(controls);
    return;
  }
  if (data.mode !== 'challenge' || !data.plan) return;
  const plan = data.plan;
  const tips = el('div', 'expedition-plan');
  const title = el('div', 'bar');
  title.append(el('strong', '', '第 ' + data.stage + ' 关 · 上阵预案'),
    expeditionButton('执行本关', account, 'challenge', data, () => ({}), box));
  tips.append(title);
  if (data.enemy.length) tips.append(el('p', 'dim', '敌方 ' + data.enemy.join('、') + (data.enemyPower ? ' · 战力 ' + fmt(data.enemyPower) : '')));
  if (plan.reasons.length) tips.append(el('p', 'dim', plan.reasons.join(' · ')));
  tips.append(table(['上阵英雄', '站位'], plan.lineup.map(hero => [hero.name, hero.x + ', ' + hero.y])));
  if (plan.moves.length) {
    const details = el('details', 'expedition-details');
    details.open = true;
    const labels = { equipment: '装备', badge: '徽章', chip: '芯片' };
    details.append(el('summary', '', '换装预案（' + plan.moves.length + ' 项）'),
      table(['类别', '调整', '来源', '给谁'], plan.moves.map(move => [
        labels[move.kind] || move.kind, move.previous ? move.previous + ' → ' + move.name : move.name, move.from, move.hero,
      ])));
    tips.append(details);
  }
  if (plan.loadoutNote) tips.append(el('p', 'warn', plan.loadoutNote));
  box.append(tips);
}
