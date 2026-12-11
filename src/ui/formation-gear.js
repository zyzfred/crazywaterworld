// Shared text-only equipment editor. The calling editor owns the draft and save.
function formationGearEditor({ model, choices, onChange = () => {}, isEditable = () => true, teamIndex = null }) {
  const node = (tag, text = '', className = '') => {
    const element = document.createElement(tag);
    element.textContent = text;
    element.className = className;
    return element;
  };
  const button = (text, action, className = 'config-small-button') => {
    const element = node('button', text, className);
    element.type = 'button';
    element.onclick = action;
    return element;
  };
  const root = node('div', '', 'formation-gear');
  if (!choices.length) { root.append(node('p', '请先选择出战英雄', 'config-help')); return root; }
  const picker = node('label', '', 'formation-gear-picker');
  const select = node('select', '', 'config-select');
  const notice = node('div', '', 'config-help');
  notice.setAttribute('role', 'status');
  notice.hidden = true;
  const card = node('div', '', 'formation-gear-card');
  picker.append(node('span', '配置英雄'), select);
  const heroes = new Map(model.heroes.map(hero => [hero.id, hero]));
  for (const choice of choices) {
    const option = node('option', heroes.get(choice.heroId)?.name ?? choice.heroId);
    option.value = choice.heroId;
    select.append(option);
  }
  select.value = choices[0].heroId;
  root.append(picker, notice, card);
  const nameOf = id => heroes.get(id)?.name ?? id;
  const itemText = item => [item.name, !item.core && item.level ? item.level + ' 级' : '',
    item.star != null ? item.star + ' 星' : '', item.refineLevel ? '精炼 ' + item.refineLevel : ''].filter(Boolean).join(' · ');
  const attrs = item => item?.badgeAttributes ?? item?.equipmentAttributes;
  const itemSource = (item, heroId) => !item.owner ? '仓库' : item.owner === heroId ? '本英雄当前佩戴' : '来自 ' + nameOf(item.owner);
  const textKey = value => String(value).normalize('NFKC').toLowerCase();
  const crossTeam = (field, uid) => teamIndex == null ? null : Object.entries(model.loadouts ?? {}).find(([index, loadout]) =>
    Number(index) !== teamIndex && loadout.heroes.some(hero => hero[field].some(part => part.uid === uid)))?.[0];
  const chosenSlot = (outfit, field, key, slot) => (outfit?.[field] ?? []).find(item => item[key] === slot);
  let expanded = null;

  function showAttributes(target, item) {
    const data = attrs(item);
    const groups = [
      ['星级基础', data?.base], ['等级成长', data?.growth], ['附加属性', data?.affix ? [data.affix] : []],
      ['洗练词条', data?.rerolls], ['精炼基础', data?.refinement], ['精炼成长', data?.refinementGrowth],
    ];
    let count = 0;
    for (const [label, values] of groups) {
      if (!values?.length) continue;
      const line = node('div', '', 'formation-gear-attribute');
      line.append(node('strong', label), node('span', values.join(' · ')));
      target.append(line);
      count++;
    }
    if (!count) target.append(node('p', '属性未同步', 'config-help'));
  }

  function itemCard(title, item, heroId, missing) {
    const body = node('div', '', 'formation-gear-compare-card');
    body.append(node('h5', title));
    if (!item) {
      body.append(node('p', missing ? '物品资料未同步' : '空槽', 'config-help'));
      return body;
    }
    body.append(node('p', itemText(item), 'formation-gear-item-name'), node('div', itemSource(item, heroId), 'formation-gear-source'));
    showAttributes(body, item);
    return body;
  }

  function wearSlot(group, choice, hero, spec) {
    const { kind, field, key, slot, label, accepts } = spec;
    const noun = kind === 'badge' ? '徽章' : '装备';
    const row = node('div', '', 'formation-wear-row');
    const header = node('div', '', 'formation-wear-heading');
    const summary = node('span', '', 'formation-wear-value');
    const entries = model.items.filter(item => item.kind === kind && accepts(item))
      .sort((a, b) => Number(b.owner === hero.id) - Number(a.owner === hero.id)
        || (b.quality ?? 0) - (a.quality ?? 0) || (b.star ?? 0) - (a.star ?? 0) || (b.level ?? 0) - (a.level ?? 0)
        || a.name.localeCompare(b.name, 'zh-CN', { numeric: true }) || a.uid.localeCompare(b.uid, 'zh-CN', { numeric: true }));
    const byId = new Map(entries.map(item => [item.uid, item]));
    const current = chosenSlot(hero.outfit, field, key, slot);
    const draft = chosenSlot(choice, field, key, slot);
    const selected = byId.get(draft?.uid);
    const preview = node('div', '', 'formation-gear-current');
    summary.textContent = selected ? itemText(selected) : draft ? '物品资料未同步' : '空槽';
    if (selected) {
      const data = attrs(selected);
      const quick = [data?.affix, ...(data?.rerolls ?? []), ...(!data?.affix && !data?.rerolls?.length ? data?.base ?? [] : [])];
      preview.textContent = quick.filter(Boolean).join(' · ');
    }
    const toggle = button('更换' + noun, open);
    toggle.setAttribute('aria-label', '更换' + noun + ' · ' + label);
    toggle.setAttribute('aria-expanded', 'false');
    toggle.disabled = !isEditable();
    header.append(node('strong', label), summary, toggle);
    row.append(header);
    if (preview.textContent) row.append(preview);
    if (!entries.length) row.append(node('p', kind === 'badge' ? '库存没有适合' + (hero.career || '该英雄') + '的徽章' : '库存没有适合此槽位的装备', 'config-help'));
    group.append(row);

    function open() {
      if (expanded?.toggle === toggle) { expanded.close(); return; }
      if (!isEditable()) return;
      expanded?.close();
      const panel = node('div', '', 'formation-wear-panel');
      const controls = node('div', '', 'formation-wear-controls');
      const search = node('input', '', 'config-input');
      search.type = 'search';
      search.placeholder = '搜名称、词条、持有人或编号';
      search.setAttribute('aria-label', '搜索' + noun + ' · ' + label);
      const onlyWarehouse = node('input');
      onlyWarehouse.type = 'checkbox';
      const filter = node('label', '', 'formation-wear-filter');
      filter.append(onlyWarehouse, node('span', '只看仓库'));
      controls.append(search, filter);
      const comparison = node('div', '', 'formation-wear-comparison');
      const list = node('div', '', 'formation-wear-results');
      const count = node('p', '', 'config-help');
      count.setAttribute('role', 'status');
      const actions = node('div', '', 'formation-wear-controls');
      let picked = draft?.uid ?? '', visible = 12;
      const apply = button('用到方案', () => {
        if (!isEditable() || !picked || crossTeam(field, picked) || !byId.has(picked)) return;
        commit(picked);
      });
      const empty = button('清空该槽', () => { if (isEditable()) commit(''); });
      const more = button('显示更多', () => { visible += 12; paintResults(); });
      actions.append(apply, empty);
      panel.append(controls, comparison, count, list, more, actions);
      row.append(panel);
      toggle.setAttribute('aria-expanded', 'true');
      toggle.textContent = '收起' + noun;
      expanded = { toggle, close() {
        panel.remove();
        toggle.setAttribute('aria-expanded', 'false');
        toggle.textContent = '更换' + noun;
        expanded = null;
      } };

      function priorSelection(uid) {
        for (const other of choices) {
          const part = other[field].find(item => item.uid === uid);
          if (!part || other === choice && part[key] === slot) continue;
          return nameOf(other.heroId) + ' ' + (field === 'badges' ? '徽章槽 ' + part.pos : part.type);
        }
        return '';
      }

      function paintComparison() {
        comparison.replaceChildren(
          itemCard('当前佩戴', byId.get(current?.uid), hero.id, current?.uid),
          itemCard(picked === draft?.uid ? '方案已选' : '候选' + noun, byId.get(picked), hero.id, picked),
        );
        const otherSlot = priorSelection(picked);
        const otherTeam = crossTeam(field, picked);
        if (otherSlot) comparison.append(node('p', '应用后会从方案的「' + otherSlot + '」移到这里。', 'config-help'));
        if (otherTeam) comparison.append(node('p', '第 ' + otherTeam + ' 队的方案已使用此物品。', 'config-help'));
        apply.disabled = !picked || !byId.has(picked) || picked === draft?.uid || !!otherTeam;
        apply.dataset.conflict = String(apply.disabled);
        empty.disabled = !draft;
        empty.dataset.conflict = String(empty.disabled);
      }

      function paintResults(focusUid = null) {
        const terms = textKey(search.value ?? '').trim().split(/\s+/).filter(Boolean);
        const filtered = entries.filter(item => {
          if (onlyWarehouse.checked && item.owner) return false;
          if (!terms.length) return true;
          const data = attrs(item);
          const haystack = textKey([itemText(item), item.uid, item.qualityName, item.id, item.attrs,
            data?.affix, ...(data?.base ?? []), ...(data?.growth ?? []), ...(data?.rerolls ?? []), ...(data?.refinement ?? []), itemSource(item, hero.id)].join(' '));
          return terms.every(term => haystack.includes(term));
        });
        list.replaceChildren();
        count.textContent = filtered.length ? '共有 ' + filtered.length + ' 项，显示 ' + Math.min(visible, filtered.length) + ' 项' : '没有匹配项';
        for (const item of filtered.slice(0, visible)) {
          const data = attrs(item);
          const used = crossTeam(field, item.uid);
          const option = button('', () => { if (isEditable() && !used) { picked = item.uid; paintComparison(); paintResults(item.uid); } }, 'formation-wear-option');
          const distinguishing = [data?.affix, ...(data?.rerolls ?? [])].filter(Boolean);
          option.setAttribute('aria-label', '查看' + item.name + ' · ' + item.uid.slice(-6));
          option.setAttribute('aria-pressed', String(picked === item.uid));
          option.disabled = !!used;
          option.dataset.conflict = String(!!used);
          option.append(node('strong', itemText(item)),
            node('span', [...(distinguishing.length ? distinguishing : data?.base ?? []), itemSource(item, hero.id),
              used ? '第 ' + used + ' 队已用' : '', '编号尾号 ' + item.uid.slice(-6)].filter(Boolean).join(' · ')));
          list.append(option);
          if (focusUid === item.uid) option.focus({ preventScroll: true });
        }
        more.hidden = filtered.length <= visible;
      }

      function commit(uid) {
        const otherSlot = priorSelection(uid);
        for (const other of choices) {
          if (uid) other[field] = other[field].filter(item => item.uid !== uid);
        }
        choice[field] = choice[field].filter(item => item[key] !== slot);
        if (uid) choice[field].push({ [key]: slot, uid });
        onChange();
        expanded = null;
        display();
        notice.hidden = false;
        notice.textContent = label + (uid ? '已选 ' + byId.get(uid).name + (otherSlot ? '，已从「' + otherSlot + '」移入' : '') : '已清空') + '。请保存方案。';
      }
      search.oninput = onlyWarehouse.onchange = () => { visible = 12; paintResults(); };
      paintComparison();
      paintResults();
    }
  }

  function chipSlots(choice, hero) {
    const group = node('section', '', 'formation-gear-section');
    const heading = node('h4', '芯片 · ' + choice.chips.length + '/' + hero.chipSlots.length);
    group.append(heading);
    if (!hero.chipSlots.length) group.append(node('p', '暂无已解锁槽位', 'config-help'));
    for (const slot of hero.chipSlots) {
      const label = slot === 5 ? '核心芯片' : '芯片槽 ' + slot;
      const row = node('label', '', 'formation-gear-slot');
      const input = node('select', '', 'config-select');
      const source = node('span', '', 'formation-gear-source');
      const information = node('span', '', 'formation-gear-info');
      const entries = new Map();
      for (const item of model.items.filter(item => item.kind === 'chip' && Boolean(item.core) === (slot === 5))) {
        const existing = entries.get(item.id);
        if (!existing || !item.owner || existing.owner && item.owner === hero.id) entries.set(item.id, item);
      }
      const chosen = choice.chips.find(chip => chip.pos === slot)?.id ?? '';
      for (const [value, text] of [['', '空槽'], ...[...entries].map(([id, item]) => [id, itemText(item) + ' · ' + itemSource(item, hero.id)])]) {
        const option = node('option', text);
        option.value = value;
        input.append(option);
      }
      if (chosen && !entries.has(chosen)) {
        const unavailable = node('option', '已保存项目不可用 · ' + chosen);
        unavailable.value = chosen;
        unavailable.disabled = true;
        input.append(unavailable);
      }
      input.value = chosen;
      input.disabled = !isEditable();
      input.setAttribute('aria-label', hero.name + ' · 芯片 · ' + label);
      const paintDetails = value => {
        const item = entries.get(value);
        source.textContent = !value ? '未配置' : item ? itemSource(item, hero.id) : '等待库存同步';
        information.textContent = item?.core ? item.name : '';
        information.hidden = !information.textContent;
      };
      paintDetails(chosen);
      input.onchange = () => {
        if (!isEditable()) return;
        const value = input.value;
        choice.chips = choice.chips.filter(chip => chip.pos !== slot);
        if (value) choice.chips.push({ pos: slot, id: value });
        heading.textContent = '芯片 · ' + choice.chips.length + '/' + hero.chipSlots.length;
        paintDetails(value);
        onChange();
      };
      row.append(node('span', label, 'formation-gear-slotname'), input, source, information);
      group.append(row);
    }
    return group;
  }

  function display() {
    expanded = null;
    card.replaceChildren();
    const choice = choices.find(row => row.heroId === select.value);
    const hero = heroes.get(choice?.heroId);
    if (!hero) { card.append(node('p', '该英雄的穿戴资料暂不可用', 'config-help')); return; }
    const equipment = node('section', '', 'formation-gear-section');
    equipment.append(node('h4', '装备 · ' + choice.equipment.length + '/' + hero.equipmentSlots.length));
    for (const type of hero.equipmentSlots)
      wearSlot(equipment, choice, hero, { kind: 'equipment', field: 'equipment', key: 'type', slot: type, label: type, accepts: item => item.type === type });
    const badges = node('section', '', 'formation-gear-section');
    badges.append(node('h4', '徽章 · ' + choice.badges.length + '/' + hero.badgeSlots.length));
    for (const pos of hero.badgeSlots)
      wearSlot(badges, choice, hero, { kind: 'badge', field: 'badges', key: 'pos', slot: pos, label: '徽章槽 ' + pos,
        accepts: item => !item.type || item.type === hero.career });
    for (const { pos, level } of hero.lockedBadgeSlots ?? [])
      badges.append(node('div', '徽章槽 ' + pos + ' · 英雄达到 ' + level + ' 级解锁', 'config-help formation-wear-locked'));
    card.append(equipment, badges, chipSlots(choice, hero));
  }
  select.onchange = () => { notice.hidden = true; display(); };
  display();
  return root;
}
