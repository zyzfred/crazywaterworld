// A connection owns one consumer. Game writes only run inside the account's existing writer.
import { guildChatChannel, chatChannelType } from './guild-chat-channel.mjs';
import { exactAutomationId as idOf, automationWireId } from './automation-policy.mjs';

const LEASE = 60_000;
const nominationPrefix = '副盟提名 ';
// These messages are also stored in existing accounts' rotation state.
const authorityStopNotes = {
  lost: '本号已失去盟主权限，轮换已停止',
  transferred: '已确认转让盟主，轮换已停止',
  otherSuccessor: '已确认本号失去盟主权限，轮换已停止；接任人和原转让目标不同',
};
const clean = code => typeof code === 'string' && code.trim().length > 0 && code.length <= 150 &&
  !/[\u0000-\u001f\u007f]/.test(code) && !code.startsWith(nominationPrefix);
const idsValid = ids => Array.isArray(ids) && ids.length >= 1 && ids.length <= 4 &&
  new Set(ids).size === ids.length && ids.every(id => idOf(id) === id);
export const leaderScope = player => {
  const parts = [player?.worldId, player?.playerId, player?.guildId].map(idOf);
  return parts.every(Boolean) && BigInt(parts[2]) % 1000n !== 0n ? parts.join('.') : null;
};
export function newLeaderState(code) {
  return { enabled:false, commander:null, code:clean(code)?code:'1', distribute:false, nominations:false, since:0,
    queue:[], rotationDeadlines:{}, pending:{}, transfer:null, seen:[], note:'' };
}

// GuildMemberResponse.total counts R2 only. The game's next R2 page starts at 1.
export async function surveyLeader(client, player, scope, valid) {
  const check = () => { if (!valid() || leaderScope(player)!==scope) throw Error('角色或联盟已变化，请刷新'); };
  const request = async (type,body={}) => { check(); const value=await client.request(type+'Request',body,type+'Response',8000); check(); return value; };
  const roster=await request('GuildMember'), members=new Map(), groups=new Set();
  const add=(row,title) => {
    const id=idOf(row.playerId);
    if (!id || !row.nickname?.trim() || members.has(id) || (row.guildTitle && row.guildTitle!==title)) throw Error('联盟名单发生变化，请重新核对');
    members.set(id,{id,name:row.nickname,title});
  };
  if (!Array.isArray(roster?.titleList) || !Number.isSafeInteger(roster.total) || roster.total<0) throw Error('联盟成员名单不完整');
  let r2=0;
  for (const group of roster.titleList) {
    // The game's appointment selector includes listed R1 (后备) members.
    if (![1,2,3,4,5].includes(group.guildTitle) || groups.has(group.guildTitle) || !Array.isArray(group.members)) throw Error('联盟职位分组不完整');
    groups.add(group.guildTitle);
    for (const m of group.members) add(m,group.guildTitle);
    if(group.guildTitle===2)r2=group.members.length;
  }
  for(let pageNo=1;r2<roster.total;pageNo++){
    const page=await request('GuildR2Page',{pageNo});
    if(!page?.members?.length || !Array.isArray(page.members))throw Error('R2 名单分页未完整返回');
    for(const m of page.members)add(m,2);
    r2+=page.members.length;
  }
  const info=await request('GuildInfo');
  const self=idOf(player.playerId), guild=idOf(info?.guild?.guildId);
  if(r2!==roster.total || guild!==idOf(player.guildId) || !members.has(self) || info.myTitle!==members.get(self).title ||
    [...members.values()].filter(m=>m.title===5).length!==1 || [...members.values()].filter(m=>m.title===4).length>4)
    throw Error('本人职级或联盟成员名单待确认');
  return { self,role:info.myTitle,guildName:info.guild.name || '当前联盟',members:[...members.values()] };
}

export function createLeaderService({scope,state,save,now,alive,survey,change,nominate,chatType,textType,application,wake=()=>{},report=()=>{}}) {
  let roster=null, revision=0, roleEpoch=0;
  const connectedSince=Math.floor(now()/1000);
  const check = () => {if(!alive())throw Error('角色、连接或联盟已变化');};
  const persist = () => {check(); save(state);};
  // Old leases were assigned to every R4, without recording how they took office.
  if (!state.rotationDeadlines || Object.hasOwn(state,'leases')) {
    state.rotationDeadlines={};
    delete state.leases;
    persist();
  }
  const known = id => roster?.members.find(m=>m.id===id);
  const deputies = () => roster?.members.filter(m=>m.title===4) || [];
  function stop(note) {
    Object.assign(state,{enabled:false,commander:null,distribute:false,nominations:false,queue:[],rotationDeadlines:{},note});
    for(const pending of Object.values(state.pending))delete pending.source;
    revision++; persist();
  }
  function observeRole(role) {
    application?.observe(role);
    if (role === 5 && Object.values(authorityStopNotes).includes(state.note)) {
      state.note = '';
      persist();
    }
  }
  async function refresh() {
    check(); const epoch=roleEpoch, fresh=await survey(); check();
    if(epoch!==roleEpoch)throw Error('联盟职级刚刚变化，请重新核对');
    roster=fresh; observeRole(fresh.role); return fresh;
  }
  function reconcile() {
    const previous=JSON.stringify(state);
    if(state.transfer && roster.role!==5) {
      const note=known(state.transfer)?.title===5 ? authorityStopNotes.transferred : authorityStopNotes.otherSuccessor;
      state.transfer=null; state.pending={}; stop(note); report(note); return;
    }
    if(roster.role!==5) {if(state.enabled)stop(authorityStopNotes.lost); return;}
    if(state.transfer)return;
    for(const [id,p] of Object.entries(state.pending)){
      const role=known(id)?.title;
      if(!role || (p.to===4 ? role===4 : role!==4)) {
        if(state.enabled && role===4 && p.to===4 && p.source==='queue' && id!==state.commander)
          state.rotationDeadlines[id]??=p.at+LEASE;
        if(role!==4 && p.to===2 && p.source==='manual' && id===state.commander)state.commander=null;
        report((known(id)?.name || id)+(role?' · 已核对为 R'+role:' · 已离盟'));
        delete state.pending[id];
      }
    }
    if(state.commander && !known(state.commander))state.commander=null;
    for(const id of Object.keys(state.rotationDeadlines))if(known(id)?.title!==4 || id===state.commander)delete state.rotationDeadlines[id];
    state.queue=state.queue.filter(q=>known(q.id)?.title<4 && q.id!==state.commander && !state.pending[q.id]);
    // Verify proposal authors against the live roster before accepting their nominees.
    state.queue=state.queue.filter(q=>!q.by || known(q.by)?.title===4);
    const accepted=new Set();
    state.queue=state.queue.filter(q=>!accepted.has(q.id) && accepted.add(q.id));
    for(const q of state.queue)delete q.by;
    if(previous!==JSON.stringify(state))persist();
  }
  function view(message) {
    check(); const v=deputies(), cmd=state.commander;
    const seat=m=>({id:m?.id||null,fixed:false,deadline:m&&state.enabled?state.rotationDeadlines[m.id]||null:null,status:m?'在位 · 不自动降职':state.enabled?'可分发':'暂无成员'});
    const seats=v.filter(m=>m.id!==cmd).map(seat);
    if(cmd && (known(cmd)?.title===4 || seats.length<4))seats.unshift({id:cmd,fixed:true,status:known(cmd)?.title===4?'固定 · 不计时':'等待任命'});
    for(const [id,p] of Object.entries(state.pending))if(p.to===4 && !seats.some(s=>s.id===id) && seats.length<4)seats.push({id,fixed:false,status:'已提交 · 待确认'});
    while(seats.length<4)seats.push(seat(null));
    const pending=Object.keys(state.pending);
    const note=state.transfer?'盟主转让已提交，正在回读。确认前暂停其他任免。':
      pending.length?'职位变更待回读：'+pending.map(id=>known(id)?.name||id).join('、'):
      cmd&&known(cmd)?.title!==4?'指挥等待空席，优先于下一位候补。':
      state.note || (roster?.role<4?'当前职级可查看席位。任免需要盟主权限。':'');
    return {scope,...roster,application:application?.view()??null,demotionRevision:state.demotionRevision??0,now:now(),enabled:state.enabled,code:state.code,distribute:state.distribute,nominations:state.nominations,
      commander:cmd,transfer:state.transfer,queue:state.queue.map(q=>q.id),seats,note,message};
  }
  function admit(ids,by,needsSurvey=false) {
    for(const id of ids) {
      if(id===roster.self || id===state.commander || state.pending[id] || state.rotationDeadlines[id] || (!needsSurvey && !(known(id)?.title<4)))continue;
      if(!state.queue.some(q=>q.id===id && (!q.by || q.by===by)))state.queue.push(by?{id,by}:{id});
    }
  }
  function chat(name,body) {
    if(!alive() || !state.enabled || state.transfer || roster?.role!==5 || !(state.distribute||state.nominations))return;
    const entries=name==='SCChatReceive'?[body]:name==='SCBatchChatReceive' && Array.isArray(body?.messages)?body.messages:[];
    let received=false;
    const ordered=entries.slice();
    // Without sequence numbers, keep the server's order for messages in the same second.
    const sequences=ordered.every(e=>idOf(e?.message?.seq));
    ordered.sort((a,b)=>{
      const dt=(a?.message?.timestamp || 0)-(b?.message?.timestamp || 0);
      if(dt || !sequences)return dt;
      const first=BigInt(idOf(a.message.seq)), second=BigInt(idOf(b.message.seq));
      return first===second?0:first<second?-1:1;
    });
    for(const e of ordered){
      const msg=e?.message,id=idOf(msg?.sender?.playerId),seq=idOf(msg?.seq),text=msg?.content?.text,at=msg?.timestamp;
      if(!chatType || !textType || chatChannelType(e?.channel)!==chatType || msg?.content?.type!==textType || !id ||
        typeof text!=='string' || !Number.isSafeInteger(at) || at<Math.max(state.since,connectedSince) ||
        at*1000>now()+5000 || id===roster.self)continue;
      const key=id+'/'+(seq||at+'/'+text);
      if(state.seen.includes(key))continue;
      if(state.distribute && text===state.code)admit([id],null,true);
      else if(state.nominations && text.startsWith(nominationPrefix)){
        const ids=text.slice(nominationPrefix.length).split(' '); if(!idsValid(ids))continue; admit(ids,id,true);
      }else continue;
      received=true; state.seen.push(key); if(state.seen.length>512)state.seen.shift();
    }
    if(received){persist();wake();}
  }
  async function write(id,to,source) {
    const manual=to===2 && source==='manual';
    const epoch=roleEpoch, rev=revision;
    const authorized=()=>{
      if(!alive() || epoch!==roleEpoch || rev!==revision || roster.role!==5 || (!state.enabled && !manual))return false;
      if(to!==2)return true;
      if(known(id)?.title!==4)return false;
      const deadline=state.rotationDeadlines[id];
      return manual || (source==='expired' && id!==state.commander && Number.isFinite(deadline) && deadline<=now());
    };
    if(!authorized() || state.transfer || state.pending[id])throw Error('职位变更未获授权或结果待确认');
    const at=now();
    if(to===5)state.transfer=id; else state.pending[id]={to,at,source};
    const item=state.queue.find(q=>q.id===id);
    state.queue=state.queue.filter(q=>q.id!==id); persist();
    try { await change(id,to,()=>authorized() && (to===5 ? state.transfer===id : !state.transfer && state.pending[id]?.to===to)); }
    catch(error) {
      if(alive() && (error.notSent || error.request==='ChangeGuildMemberTitleRequest' && error.prompt)){
        if(to===5)state.transfer=null; else delete state.pending[id];
        if(item && state.enabled)state.queue.unshift(item);
        state.note='游戏拒绝了本次职位变更：'+error.message; persist();
      }
      throw error;
    }
  }
  async function step(){
    if(!state.enabled && !state.transfer)return;
    // Re-read after each individual write. Holds no timer or sleep in the account queue.
    for(let actions=0;actions<=8;actions++){
      const rev=revision; await refresh(); reconcile();
      if(rev!==revision || !state.enabled || state.transfer || roster.role!==5 || actions===8)return;
      const expired=Object.entries(state.rotationDeadlines).filter(([id,at])=>at<=now() && !state.pending[id] && id!==state.commander).sort((a,b)=>a[1]-b[1])[0];
      if(expired){ await write(expired[0],2,'expired'); continue; }
      const reserved=Object.entries(state.pending).filter(([id,p])=>p.to===4 && known(id)?.title!==4).length;
      if(deputies().length+reserved>=4)return;
      const id=state.commander && known(state.commander)?.title<4 && !state.pending[state.commander]?state.commander:state.queue[0]?.id;
      if(!id)return;
      await write(id,4,id===state.commander?'commander':'queue');
    }
  }
  // Only an explicit, confirmed HTTP action enters this method. Never persist a batch to resume.
  async function demoteBatch(p) {
    const expected=state.demotionRevision??0;
    if(p.confirm!==true || !idsValid(p.ids) || p.demotionRevision!==expected)
      throw Error('请重新核对名单并确认本次降职');
    function eligible(id) {
      return known(id)?.title===4 && !state.pending[id] && (id!==state.commander || p.commanderId===id);
    }
    if(!p.ids.every(eligible))throw Error('副盟主或指挥名单已变化，请刷新并重新确认');
    const epoch=roleEpoch, rev=revision;
    state.demotionRevision=expected+1;
    persist();
    let confirmed=0;
    for(const id of p.ids){
      if(rev!==revision || epoch!==roleEpoch || roster.role!==5 || !eligible(id))
        throw Error('已确认降职 '+confirmed+' 人。身份或名单已变化，本批操作已停止');
      try {
        await write(id,2,'manual');
        await refresh(); reconcile();
      } catch(error) {
        throw Error('已确认降职 '+confirmed+' 人，本批操作已停止。'+error.message);
      }
      if(known(id)?.title!==2)
        return view('已确认降职 '+confirmed+' 人，当前成员尚未确认降为 R2，本批操作已停止');
      confirmed++;
    }
    wake();
    return view('已确认 '+confirmed+' 名副盟主降至 R2');
  }
  async function command(p,expectedRevision=revision,applicationRevision=application?.revision) {
    if(expectedRevision!==revision)throw Error('此操作已被取消，请刷新盟主页');
    if(p.scope!==scope)throw Error('所选角色或联盟已变化');
    if(p.action==='apply'){
      if(!application || state.transfer)throw Error('当前账号不能申请盟主');
      if(!roster && (await refresh()).role===5)throw Error('本号已经是盟主');
      await application.start(p.text,p.previousRound,applicationRevision);
      return view('本轮已处理，发送结果见申请记录');
    }
    const rev=revision; await refresh(); reconcile();
    if(rev!==revision || state.transfer)throw Error('身份已变化或转让结果待确认，请刷新');
    if(p.action==='batch' && p.originRole!==roster.role)throw Error('本号身份已变化，请核对后重新选择');
    if(p.action==='batch' && roster.role===4) {
      if(!idsValid(p.ids)||p.ids.some(id=>!(known(id)?.title<4)))throw Error('请选择 1–4 名可提名的本盟成员');
      check(); await nominate(nominationPrefix+p.ids.join(' '),()=>alive() && roster.role===4); return view('提名已提交至联盟聊天，请由盟主端确认接收');
    }
    if(roster.role!==5)throw Error('仅本盟盟主可执行此操作');
    if(p.action==='demoteBatch')return demoteBatch(p);
    if(p.action==='enable' && typeof p.value==='boolean'){
      if(p.value && !state.enabled){state.enabled=true;state.since=Math.floor(now()/1000);state.note='';persist();reconcile();}
      if(!p.value && state.enabled)stop('盟主管理已关闭');
    } else {
      if(!state.enabled)throw Error('请先开启盟主管理');
      if(p.action==='settings'){
        if(!clean(p.code)||typeof p.distribute!=='boolean'||typeof p.nominations!=='boolean')throw Error('请输入 1–150 字的单行暗号，不能使用提名格式');
        Object.assign(state,{code:p.code,distribute:p.distribute,nominations:p.nominations,since:Math.floor(now()/1000)});
      }else if(p.action==='commander'){
        if(p.id!=='' && (!known(p.id)||p.id===roster.self||state.pending[p.id]))throw Error('该成员不能设为指挥，请刷新名单');
        state.commander=p.id||null; reconcile();
      }else if(p.action==='batch'){
        if(!idsValid(p.ids)||p.ids.some(id=>!(known(id)?.title<4)||id===state.commander||state.pending[id]))throw Error('请选择 1–4 名可任命的本盟成员');
        admit(p.ids);
      }else if(p.action==='transfer'){
        if(!known(p.id)||p.id===roster.self)throw Error('请选择其他本盟成员接任盟主');
        await write(p.id,5,'transfer'); await refresh(); reconcile(); return view(state.transfer?'转让已提交，等待职位确认':state.note);
      }else throw Error('无效的盟主管理操作');
      persist();
    }
    wake(); return view(p.action==='batch'?'已按选择顺序入队':'已保存');
  }
  return {refresh,view,step,command,chat,active:()=>state.enabled||Boolean(state.transfer),get revision(){return revision;},get ready(){return Boolean(roster);},
    authorityChanged(title){
      roleEpoch++;
      if(roster)roster={...roster,role:title};
      observeRole(title);
      if(title!==5 && state.enabled)stop(authorityStopNotes.lost);
      wake();
    },
    cancel(){revision++; if(state.enabled && !state.transfer)stop('盟主管理已关闭');},
  };
}

export function leaderActions(client,protocol) {
  const channel=guildChatChannel(protocol);
  return { chatType:chatChannelType(channel), change:(id,title,beforeSend)=>client.sendWatch('ChangeGuildMemberTitleRequest',{memberId:automationWireId(id),title},{window:600,beforeSend}),
    privateChat:(id,text,beforeSend)=>client.sendWatch('PrivateChatSendRequest',{type:protocol.ChatContentType.TEXT,
      peerPlayerId:automationWireId(id),message:text},{window:600,beforeSend}),
    nominate:(text,beforeSend)=>{
      if (!channel) throw Object.assign(Error('当前协议缺少联盟聊天频道'),{notSent:true});
      return client.sendWatch('SendChatRequest',{channel,content:{type:protocol.ChatContentType.TEXT,text,attachment:{}}},{window:600,beforeSend});
    } };
}
