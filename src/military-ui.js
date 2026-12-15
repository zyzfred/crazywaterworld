let militaryOwner = null,
  militarySerial = 0;
const militaryGoalLabels = { skip: '跳过', reward: '仅领末档', 3: '前3', 2: '前2', 1: '第1' };
const militaryNum = (n) => (Number.isSafeInteger(n) ? n.toLocaleString('zh-CN') : '待同步');
const militaryCosts = (values) =>
  Object.entries(values)
    .map(([id, n]) => (id === 'RUBY' ? '钻石' : id === 'GOLD' ? '金币' : id) + ' ×' + militaryNum(n))
    .join('、') || '无需消耗';

function resetMilitary() {
  militaryOwner = null;
  militarySerial++;
  clear($('military-today'));
  clear($('military-policy'));
  $('military-status').textContent = '';
  $('military-refresh').disabled = false;
}
function militarySelect(value) {
  const select = el('select');
  for (const key of ['skip', 'reward', '3', '2', '1']) select.add(new Option(militaryGoalLabels[key], key));
  select.value = value;
  return select;
}
function militaryInput(type, value) {
  const input = el('input');
  input.type = type;
  if (type === 'checkbox') input.checked = value;
  else {
    input.min = '0';
    input.step = '1';
    input.value = value ?? '';
  }
  return input;
}
function militaryField(label, input) {
  const row = el('label', 'config-option');
  row.append(el('span', '', label + ' '), input);
  return row;
}
function militaryToday(view) {
  const root = clear($('military-today'));
  if (!view) return;
  if (!view.open && !view.estimateOnly) {
    root.append(el('p', 'dim', '等待游戏开放、分组或下一场军备竞赛。'));
    return;
  }
  root.append(el('h3', '', view.theme + ' · 玩家目标 ' + militaryGoalLabels[view.target]));
  const rank = view.rank ? '第' + view.rank + '名' : '待同步',
    selected = militaryGoalLabels[view.selected] || (view.ready ? '暂无可达档' : '待同步');
  const stamp = new Date(view.checkedAt * 1000).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai' });
  root.append(
    el(
      'p',
      '',
      stamp +
        (view.estimateOnly ? ' 库存快照 · 排名 ' : ' 榜单 · 实际 ') +
        rank +
        ' · ' +
        militaryNum(view.score) +
        (view.automationEnabled ? '分 · 本轮追赶 ' : '分 · 计划预估（自动追分已关闭） ') +
        (view.target === 'skip' ? '跳过' : selected)
    )
  );
  root.append(
    el(
      'p',
      '',
      view.claimed
        ? '末档已领取'
        : (view.score != null && view.final != null && view.score >= view.final
            ? '末档待领取'
            : '末档 ' + militaryNum(view.final) + ' 分') +
            ' · 已领 ' +
            militaryNum(view.got) +
            '/5 档'
    )
  );
  const freeBest = view.tiers.find((t) => t.goal !== 'reward' && t.free?.missing === 0);
  if (freeBest)
    root.append(el('p', '', '不用加速器和钻石，按当前榜单可暂列' + militaryGoalLabels[freeBest.goal] + '。'));
  if (view.freeCapacity != null)
    root.append(
      el('p', '', '本组当前库存与队列可确认的普通资源方案合计 ' + militaryNum(view.freeCapacity) + ' 分。')
    );
  if (view.experience)
    root.append(
      el(
        'p',
        'dim',
        '海兽经验 ' +
          militaryNum(view.experience.amount) +
          '，按库存折算 ' +
          militaryNum(view.experience.theoretical) +
          ' 分。下表按可升级对象和可用队列计算。'
      )
    );
  if (view.pending) root.append(el('p', 'warn', '等待核对前次消费 · ' + view.pending));
  const describe = (p) =>
    !p ? '待同步' : (p.missing ? '还差 ' + militaryNum(p.missing) + ' 分 · ' : '') + militaryCosts(p.spent);
  root.append(
    table(
      ['目标', '还需积分', '只用普通资源', '计入已授权预算'],
      [...view.tiers].reverse().map((t) => {
        const choose = el('button', 'inline-link', militaryGoalLabels[t.goal]);
        choose.type = 'button';
        choose.title = '预选为本期目标，保存后生效';
        choose.onclick = () => {
          const input = $('military-target');
          if (input) {
            input.value = t.goal;
            input.focus();
          }
        };
        return [choose, militaryNum(t.need), describe(t.free), describe(t.budget)];
      })
    )
  );
  if (view.rewards?.length) {
    const reward = el('details');
    reward.append(el('summary', '', '查看本组排名奖励'));
    for (const row of view.rewards)
      reward.append(
        el('div', '', '第' + row.rank + '名 · ' + militaryCosts(Object.fromEntries(row.reward ?? [])))
      );
    root.append(reward);
  }
  for (const t of view.tiers.filter((t) => t.budget?.actions.length)) {
    const details = el('details'),
      summary = el('summary', '', militaryGoalLabels[t.goal] + ' · 对象、动作和剩余库存');
    details.append(summary);
    const plan = t.budget;
    for (const a of plan.actions)
      details.append(
        el(
          'div',
          'dim',
          a.label +
            (a.count > 1 ? ' ×' + militaryNum(a.count) : '') +
            ' · ' +
            militaryCosts(Object.fromEntries(a.costs))
        )
      );
    details.append(el('p', '', '投入后剩余 ' + militaryCosts(plan.left)));
    root.append(details);
  }
  for (const note of view.notes) root.append(el('p', 'dim', note));
}
function militaryPolicy(saved, view, serial) {
  const root = clear($('military-policy')),
    p = saved.military,
    r = saved.resources;
  const form = el('form', 'grid gap-3'),
    active = militaryInput('checkbox', p.enabled);
  form.append(militaryField('按周计划自动追分', active),
    el('p', 'dim', '开启后，挂机和一键执行会把计分动作留给对应军备日。仅领末档时，达标即停止消耗，剩余资源留到下次。免费招募照常进行。'));
  const week = el('details'),
    weekRows = [];
  week.open = !p.enabled;
  week.append(el('summary', '', '每周参与日与目标'));
  for (const row of saved.calendar) {
    const select = militarySelect(p['day' + row.day]);
    weekRows.push(select);
    week.append(militaryField('周' + '一二三四五六日'[row.day - 1] + ' · ' + row.name, select));
  }
  const farm = el('select');
  farm.add(new Option('按常规军备预算', 'off'));
  farm.add(new Option('最多 4800 个加速器，不用钻石', 'reward'));
  farm.value = p.farmAccelerators ?? 'off';
  const dailySpeed = militaryInput('number', p.dailyAcceleratorLimit ?? 0);
  const dailyRuby = militaryInput('number', p.dailyDiamondLimit ?? 0);
  form.append(week, militaryField('每天最多使用加速器（个）', dailySpeed),
    militaryField('每天最多使用钻石（与其他任务共享全局上限）', dailyRuby),
    militaryField('种田日专用策略', farm),
    el('p', 'dim', '长期预算为 0 时仅用当期授权或种田日专用额度。同时设置时取较低上限。仅领末档会逐批补到第五档，达标后停止。'));
  const floor = el('details'),
    keep = militaryInput('number', r.keepAccelerators),
    ruby = militaryInput('number', r.diamondThreshold);
  const allow = militaryInput('checkbox', r.allowDiamonds),
    globalLimit = militaryInput('number', r.diamondDailyLimit);
  floor.append(
    el('summary', '', '全局保留 · 加速器 ' + r.keepAccelerators + ' 个 · 钻石 ' + r.diamondThreshold),
    militaryField('至少保留加速器（个）', keep),
    militaryField('至少保留钻石', ruby),
    militaryField('允许自动消耗钻石', allow),
    militaryField('全局每日钻石上限', globalLimit)
  );
  form.append(floor);
  let target, accelerators, diamonds;
  const caps = [];
  if (view?.open && !view.estimateOnly) {
    const today = el('fieldset', 'grid gap-2');
    today.append(el('legend', '', '仅本期生效'));
    target = militarySelect(view.target);
    target.id = 'military-target';
    target.insertBefore(new Option('跟随周计划', 'weekly'), target.firstChild);
    if (
      p.overrideSettle !== view.settleTime ||
      p.overrideSubject !== view.subjectId ||
      p.overrideDay !== view.dayStamp
    )
      target.value = 'weekly';
    const budget =
      p.budgetSettle === view.settleTime && p.budgetSubject === view.subjectId && p.budgetDay === view.dayStamp;
    accelerators = militaryInput('number', budget ? p.acceleratorLimit : null);
    diamonds = militaryInput('number', budget ? p.diamondLimit : null);
    today.append(
      el('p', 'dim', '本期预算全部留空时只用长期策略，填写 0 可本期停用对应资源。'),
      militaryField('今日目标', target),
      militaryField('本期最多使用加速器（个）', accelerators),
      militaryField('本期最多使用钻石', diamonds)
    );
    const materials = el('details');
    materials.append(el('summary', '', '普通资源预算（留空可用现有库存）'));
    for (const id of new Set([...view.materials, ...Object.keys(budget ? p.materialLimits : {})])) {
      const input = militaryInput('number', budget ? p.materialLimits[id] : null);
      materials.append(militaryField(id === 'GOLD' ? '金币' : id, input));
      caps.push([id, input]);
    }
    today.append(materials);
    form.append(today);
  }
  const save = el('button', '', '保存军备计划');
  save.type = 'submit';
  form.append(save);
  root.append(form);
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (serial !== militarySerial || militaryOwner !== current || !form.reportValidity()) return;
    const military = { enabled: active.checked, farmAccelerators: farm.value,
      dailyAcceleratorLimit: Number(dailySpeed.value), dailyDiamondLimit: Number(dailyRuby.value) };
    const custom = target && (accelerators.value !== '' || diamonds.value !== '' || caps.some(([, i]) => i.value !== ''));
    weekRows.forEach((s, i) => (military['day' + (i + 1)] = s.value));
    if (target)
      Object.assign(military, {
        overrideSettle: target.value === 'weekly' ? 0 : view.settleTime,
        overrideSubject: target.value === 'weekly' ? 0 : view.subjectId,
        overrideGoal: target.value === 'weekly' ? 'reward' : target.value,
        overrideDay: target.value === 'weekly' ? 0 : view.dayStamp,
        budgetDay: custom ? view.dayStamp : 0,
        budgetSettle: custom ? view.settleTime : 0,
        budgetSubject: custom ? view.subjectId : 0,
        acceleratorLimit: accelerators.value === '' ? (view.farm ? 4800 : military.dailyAcceleratorLimit) : Number(accelerators.value),
        diamondLimit: diamonds.value === '' ? military.dailyDiamondLimit : Number(diamonds.value),
        materialLimits: Object.fromEntries(
          caps.filter(([, i]) => i.value !== '').map(([id, i]) => [id, Number(i.value)])
        )
      });
    save.disabled = true;
    try {
      await call('/api/military/settings', {
        method: 'POST',
        body: JSON.stringify({
          military,
          resources: {
            keepAccelerators: Number(keep.value),
            diamondThreshold: Number(ruby.value),
            allowDiamonds: allow.checked,
            diamondDailyLimit: Number(globalLimit.value)
          },
          revision: saved.revision,
          baseRevision: saved.baseRevision
        })
      });
      if (serial === militarySerial) await loadMilitary('军备计划已保存。');
    } catch (error) {
      if (serial === militarySerial) $('military-status').textContent = error.message;
    } finally {
      save.disabled = false;
    }
  };
}
async function loadMilitary(message = '') {
  if (!current) return resetMilitary();
  const account = current,
    serial = ++militarySerial;
  militaryOwner = account;
  const valid = () => account === current && serial === militarySerial;
  $('military-refresh').disabled = true;
  $('military-status').textContent = '正在读取军备计划…';
  try {
    const saved = await call('/api/military/settings');
    if (!valid()) return;
    let view = null;
    if (snapshot.connected && !snapshot.paused) {
      try {
        view = await call('/api/military');
      } catch (error) {
        message += ' ' + error.message;
      }
    } else message += ' 连接游戏后可查看当期排名和预算。';
    if (!valid()) return;
    militaryToday(view);
    militaryPolicy(saved, view, serial);
    $('military-status').textContent = message;
  } catch (error) {
    if (valid()) $('military-status').textContent = error.message;
  } finally {
    if (valid()) $('military-refresh').disabled = false;
  }
}
$('military-refresh').onclick = () => loadMilitary();
