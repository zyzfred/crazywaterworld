// The controls keep their drafts while cached seat and queue data refresh in place.
{
  const panel = $('guild-leader-panel'), view = $('leader-view'), feedback = $('leader-feedback');
  const tabs = [$('guild-general-tab'), $('guild-leader-tab')];
  let owner, scope, data, serial = 0, saving = false, loading = false, skew = 0, selected = [], draft = {}, formKey, boardKey, nextRosterRead = 0;
  const visible = () => !document.hidden && !panel.hidden && !$('tab-guild').classList.contains('hidden');
  const online = () => current && snapshot.connected && !snapshot.paused && !disconnected.has(current);
  function reset() {
    serial++; loading = saving = false; data = scope = formKey = boardKey = null; selected = []; draft = {};
    clear(view); view.inert = false; feedback.textContent = ''; $('leader-role').textContent = online() ? '等待核对身份' : '请先连接当前账号';
    $('leader-refresh').disabled = !online();
  }
  window.syncLeaderAccount = () => {
    const next = [current, Boolean(online())].join('/');
    if (next !== owner) { owner = next; reset(); if (visible() && online()) void refresh(true); }
  };
  function activate(i) {
    tabs.forEach((b,n) => { b.setAttribute('aria-selected', String(n === i)); b.tabIndex = n === i ? 0 : -1; });
    $('guild-general-panel').hidden = i === 1; panel.hidden = i === 0;
    if (i && online()) void refresh(true);
  }
  tabs.forEach((tab,i) => {
    tab.onclick = () => activate(i);
    tab.onkeydown = e => { const target = ({ ArrowLeft:1-i, ArrowRight:1-i, Home:0, End:1 })[e.key];
      if (target !== undefined) { e.preventDefault(); activate(target); tabs[target].focus(); } };
  });
  function btn(label, action) { const b = smallButton(label); b.type = 'button'; b.onclick = action; return b; }
  function group(label) { const section = el('section','leader-section'); section.append(el('h3','',label)); return section; }
  function field(label, input) { const wrap = el('label','guild-mutual-field'); wrap.append(el('span','',label), input); return wrap; }
  const nameOf = id => data?.members?.find(m => m.id === id)?.name || id;
  async function refresh(fresh = false) {
    if (!visible() || !online() || saving || (!fresh && loading)) return;
    const version = ++serial, account = current; loading = true;
    try {
      const readRoster = fresh || !data || (!data.enabled && !data.transfer && Date.now()>=nextRosterRead);
      const result = await call('/api/guild/leader' + (readRoster ? '?refresh=1' : ''));
      if (readRoster && version===serial) nextRosterRead=Date.now()+15000;
      if (version !== serial || current !== account) return; paint(result);
    } catch (err) { if (version === serial) { reset(); feedback.textContent = err.message; } }
    finally { if (version === serial) loading = false; }
  }
  function command(action, args, title, message) {
    const account = current, expected = scope;
    const submit = async () => {
      if (account !== current || expected !== scope || !online() || saving) return;
      saving = true; ++serial; loading = false; view.inert = true;
      try {
        const result = await call('/api/guild/leader?account=' + encodeURIComponent(account),
          {method:'POST', body:JSON.stringify({action,scope:expected,...args,confirm:true})});
        if (account !== current || scope !== expected) return;
        if (action === 'batch') { selected = []; formKey = null; }
        if (action === 'settings') { delete draft.code; delete draft.intake; delete draft.nominations; }
        if (action === 'commander') delete draft.commander;
        paint(result); feedback.textContent = result.message || '已保存';
      } catch (err) { if (account === current && scope === expected) feedback.textContent = err.message; }
      finally { if (account === current && scope === expected) { saving = false; view.inert = false; void refresh(true); } }
    };
    if (message) openConfirm(title,[el('p','',message)],submit); else void submit();
  }
  function makeForm() {
    const isLeader = data.role === 5, isDeputy = data.role === 4;
    const controls = el('div','leader-forms');
    if (isLeader) {
      const admin = group('盟主管理');
      const toggle = component('config-switch-template');
      toggle.onclick = () => command('enable',{value:!data.enabled},'切换盟主管理',
        data.enabled ? '关闭后清空候补，停止任免。已在位成员保留当前职位。' : '开启后开始管理四个席位。现任副盟主从首次核对起计时，满 60 秒仍在位会直接降至 R2。可指定一名指挥免计时。');
      toggle.dataset.state=data.enabled?'checked':'unchecked'; toggle.setAttribute('aria-checked',String(data.enabled)); toggle.setAttribute('aria-label','盟主管理'); toggle.disabled=Boolean(data.transfer);
      const line=el('div','bar'); line.append(toggle,el('span','dim',data.enabled?'已开启 · 关闭网页后继续轮换':'未开启 · 仅查看席位')); admin.append(line);
      controls.append(admin);
      if (!data.enabled || data.transfer) return controls;
      const captain = group('团战指挥'), pick = el('select','config-input');
      pick.add(new Option('不设指挥 · 四席轮换',''));
      for (const m of data.members.filter(m=>m.id!==data.self)) pick.add(new Option(m.name+' · R'+m.title+' · '+m.id,m.id));
      pick.value = draft.commander ?? data.commander ?? ''; pick.onchange=()=>{draft.commander=pick.value;};
      captain.append(field('固定在第 1 席',pick),btn('保存指挥',()=>command('commander',{id:pick.value},'设置团战指挥')));
      const settings = group('联盟聊天'), code = el('input','config-input');
      code.maxLength = 150; code.value = draft.code ?? data.code; code.oninput=()=>{draft.code=code.value;};
      const intake = el('input'), nominations = el('input'); intake.type = nominations.type = 'checkbox';
      intake.checked = draft.intake ?? data.distribute; nominations.checked = draft.nominations ?? data.nominations;
      intake.onchange=()=>{draft.intake=intake.checked;}; nominations.onchange=()=>{draft.nominations=nominations.checked;};
      settings.append(field('分发暗号（整条消息匹配）',code),field('接收暗号',intake),field('接收副盟主批量提名',nominations),
        btn('保存聊天设置',()=>command('settings',{code:code.value,distribute:intake.checked,nominations:nominations.checked},'保存聊天设置')));
      controls.append(captain,settings);
    }
    if (data.transfer) return controls;
    if (isLeader || isDeputy) {
      const batch = group(isDeputy ? '提名副盟主' : '批量任命'), search = el('input','config-input'), list = el('div','leader-candidates'), summary = el('p','dim');
      search.type = 'search'; search.value=draft.search || ''; search.placeholder = '搜索昵称或角色 ID'; search.setAttribute('aria-label','搜索盟友');
      const eligible = data.members.filter(m=>m.title < 4 && m.id!==data.commander && !data.queue.includes(m.id));
      selected = selected.filter(id=>eligible.some(m=>m.id===id));
      const submit = btn(isDeputy ? '发送提名' : '按选择顺序入队',()=>{
        if (!selected.length) return;
        command('batch',{ids:[...selected],originRole:data.role},isDeputy?'发送副盟主提名':'批量任命副盟主',
          (isDeputy?'会在联盟聊天中发送提名，接收提名的盟主在线时才会处理。顺序为':'按以下顺序加入候补队列：')+selected.map(nameOf).join(' → '));
      });
      function choices() {
        clear(list); const q = search.value.trim().toLowerCase();
        for (const m of eligible.filter(m=>(m.name+' '+m.id).toLowerCase().includes(q))) {
          const input = el('input'); input.type = 'checkbox'; input.dataset.id=m.id; input.checked = selected.includes(m.id); input.disabled = !input.checked && selected.length >= 4;
          input.onchange = () => { selected = input.checked ? [...selected,m.id] : selected.filter(id=>id!==m.id); choices(); list.querySelector('[data-id="'+m.id+'"]')?.focus(); };
          const label = el('label'); label.append(input,el('span','',m.name+' · R'+m.title),el('small','dim',m.id)); list.append(label);
        }
        if (!list.children.length) list.textContent = '没有符合条件的盟友';
        summary.textContent = selected.length+'/4 已选'+(selected.length?' · '+selected.map(nameOf).join(' → '):''); submit.disabled = !selected.length;
      }
      search.oninput=()=>{draft.search=search.value;choices();}; choices(); batch.append(search,list,summary,submit); controls.append(batch);
    }
    if (isLeader) {
      const transfer = group('转让盟主'), pick = el('select','config-input');
      pick.add(new Option('请选择接任盟主','')); for (const m of data.members.filter(m=>m.id!==data.self)) pick.add(new Option(m.name+' · R'+m.title+' · '+m.id,m.id));
      const send = btn('转让盟主…',()=>command('transfer',{id:pick.value},'确认转让盟主','将盟主转让给 '+nameOf(pick.value)+'（'+pick.value+'）。转让成功后本号立即失去管理权限，轮换停止。'));
      pick.value=draft.transfer || ''; send.disabled=!pick.value; pick.onchange=()=>{draft.transfer=pick.value;send.disabled=!pick.value;}; transfer.append(field('接任成员',pick),send); controls.append(transfer);
    }
    return controls;
  }
  function paint(result) {
    if (scope !== result.scope) { reset(); scope = result.scope; }
    if (data && (data.role!==result.role || data.enabled!==result.enabled)) { draft={}; selected=[]; }
    data = result; skew = result.now - Date.now();
    $('leader-role').textContent = result.role ? result.guildName+' · 本号 R'+result.role+({5:' 盟主',4:' 副盟主'}[result.role]||'') : '当前身份待确认';
    if (!view.children.length) view.append(el('div','leader-live'),el('div'));
    const [board,forms] = view.children;
    const boardSig = JSON.stringify([result.seats,result.queue,result.note,result.transfer,result.members.map(m=>m.name)]);
    if (boardSig !== boardKey) {
      boardKey=boardSig; clear(board); const seats=el('div','leader-seats');
      result.seats.forEach((s,i)=>{const card=el('div','leader-seat'); card.dataset.fixed=String(s.fixed);
        card.append(el('small','dim','0'+(i+1)+' / '+(s.fixed?'指挥席':'轮换席')),el('strong','',s.id?nameOf(s.id):'空席'));
        const status=el('span','dim',s.status); if(s.deadline)status.dataset.deadline=s.deadline; card.append(status); seats.append(card);});
      board.append(seats,el('p','',result.queue.length?'候补 '+result.queue.length+' 人 · '+result.queue.map((id,i)=>(i+1)+'. '+nameOf(id)).join('　'):'候补队列为空'));
      if(result.note)board.append(el('p','warn',result.note));
    }
    const key=JSON.stringify([result.role,result.enabled,result.transfer,result.members,result.commander,result.code,result.distribute,result.nominations,result.queue]);
    if (formKey!==key) { formKey=key; forms.replaceChildren(makeForm()); }
    tick();
  }
  function tick() {
    for (const n of view.querySelectorAll('[data-deadline]')) {const s=Math.ceil((Number(n.dataset.deadline)-Date.now()-skew)/1000);
      n.textContent=s>0?'剩余 '+s+' 秒':'已到期 · 等待撤回确认';}
  }
  $('leader-refresh').onclick=()=>void refresh(true);
  setInterval(()=>{if(visible())tick();},500);
  setInterval(()=>{if(visible()&&online())void refresh();},2500);
}
