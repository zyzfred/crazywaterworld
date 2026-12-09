// Only start() can send chat. A timer, reconnect or UI refresh can only read the role.
import { randomUUID } from 'node:crypto';
import { exactAutomationId } from './automation-policy.mjs';

const interval = 10_000, duration = 120_000;

export async function readApplicationIdentity(client, player, valid, timeout = 5000, needPresident = false) {
  const self = exactAutomationId(player.playerId), guild = exactAutomationId(player.guildId);
  const check = () => { if (!valid() || !self || !guild || exactAutomationId(player.guildId)!==guild ||
    exactAutomationId(player.playerId)!==self) throw Error('账号或联盟已变化'); };
  check();
  const info = await client.request('GuildInfoRequest', {}, 'GuildInfoResponse', timeout);
  check();
  if (exactAutomationId(info?.guild?.guildId)!==guild || ![1,2,3,4,5].includes(info.myTitle)) throw Error('本盟身份尚未确认');
  let president = info.guild.president;
  if(needPresident && info.myTitle!==5 && !exactAutomationId(president?.playerId)){
    const roster=await client.request('GuildMemberRequest',{},'GuildMemberResponse',timeout);
    check();
    const group=roster?.titleList?.filter(g=>g.guildTitle===5);
    if(group?.length===1 && group[0].members?.length===1)president=group[0].members[0];
  }
  const id = exactAutomationId(president?.playerId);
  return { role:info.myTitle, self, id, name:president?.nickname || id };
}

export function createLeaderApplication({state,save,now,alive,inspect,guildChat,privateChat,readJob,
  setTimer=setTimeout,clearTimer=clearTimeout,onError=()=>{}}) {
  let timer, expiryTimer, finalRead, generation=0, closed=false;
  const current = () => state.application;
  const live = () => !closed && alive();
  const persist = () => { if(!live())throw Error('账号连接已变化'); save(state); };
  const clear = () => { clearTimer(timer); clearTimer(expiryTimer); timer=expiryTimer=undefined; };
  const waiting = r => live() && r && current()===r && r.status==='waiting';
  function finish(status) {
    const r=current(); if(!waiting(r))return;
    clear(); r.status=status; r.nextCheckAt=null; persist();
  }
  function observe(role) {
    if(role===0 || role===5)generation++;
    const r=current(); if(!waiting(r))return;
    if (role===0) finish('left');
    else if (role===5) finish(now()<=r.until+1000?'success':'timeout');
  }
  function arm() {
    clear(); const r=current(); if(!waiting(r))return;
    timer=setTimer(()=>void poll(r).catch(onError),Math.max(0,r.nextCheckAt-now())); timer?.unref?.();
    // A queued read may be delayed by another operation. End the round even if it never runs.
    const expire=()=>{try{if(waiting(r))finish('timeout');}catch(error){onError(error);}};
    expiryTimer=setTimer(()=>{
      if(finalRead!==r){expire();return;}
      // Only allow the last request already in flight to return, never schedule another.
      expiryTimer=setTimer(expire,Math.max(0,r.until+1000-now())); expiryTimer?.unref?.();
    },Math.max(0,r.until-now())); expiryTimer?.unref?.();
  }
  async function poll(r) {
    if(!waiting(r))return;
    // Never replay missed checks. Allow normal timer jitter for the 120s final check.
    const until=r.until, final=r.nextCheckAt===until;
    const expired=()=>now()>until+(final?1000:0);
    try {
      if(expired()){finish('timeout');return;}
      await readJob(async()=>{
        if(!waiting(r) || expired())return;
        if(final)finalRead=r;
        r.checks++; r.lastCheckAt=now();
        const {role}=await inspect(Math.max(1,Math.min(5000,until+1000-now())));
        if(!waiting(r))return;
        r.lastError=null; observe(role);
      });
    } catch(error) { if(waiting(r))r.lastError=error.message; }
    finally {if(finalRead===r)finalRead=null;}
    if(!waiting(r))return;
    if(final || now()>=until){finish('timeout');return;}
    r.nextCheckAt=Math.min(until,Math.max(r.nextCheckAt+interval,r.startedAt+(Math.floor((now()-r.startedAt)/interval)+1)*interval));
    persist(); arm();
  }
  function resume() {
    const r=current(); if(!waiting(r))return;
    if(now()>=r.until){finish('timeout');return;}
    if(r.nextCheckAt<=now())r.nextCheckAt=Math.min(r.until,r.startedAt+(Math.floor((now()-r.startedAt)/interval)+1)*interval);
    arm();
  }
  async function start(text, previous, revision=generation) {
    if(!live() || generation!==revision)throw Error('申请已取消或连接已变化');
    if(typeof text!=='string' || !text.trim() || text.length>150 || /[\u0000-\u001f\u007f]/.test(text))throw Error('请输入 1–150 字的单行申请语');
    const old=current();
    if(previous!==(old?.id??null))throw Error('申请轮次已变化，请刷新后重试');
    if(old?.status==='waiting' || (old?.until>now() && old.status==='stopped'))throw Error('本轮申请尚未到期，不能重复发送');
    const first=await inspect(5000,true);
    if(!live() || revision!==generation || current()!==old)throw Error('申请状态已变化');
    if(first.role===5)throw Error('本号已经是盟主');
    if(!first.id || first.id===first.self)throw Error('现任盟主身份未确认，未发送申请');
    const at=now();
    const r={id:randomUUID(),text:text.trim(),status:'waiting',startedAt:at,until:at+duration,nextCheckAt:at+interval,
      checks:0,lastCheckAt:null,lastError:null,recipient:first.name,guild:'unknown',private:'unsent'};
    state.application=r; persist(); arm();
    const canSend=()=>waiting(r) && generation===revision && now()<r.until;
    async function send(channel, fn) {
      if(!canSend())return;
      r[channel]='unknown'; persist(); // crash after this point never causes a resend
      try {await fn(); if(live() && current()===r)r[channel]='submitted';}
      catch(error){if(live() && current()===r)r[channel]=error.notSent?'unsent':error.prompt?'rejected':'unknown';}
      if(live() && current()===r)persist();
    }
    await send('guild',()=>guildChat(r.text,canSend));
    if(!canSend())return;
    // The first message can prompt an immediate transfer. Resolve its recipient again.
    let next;
    try { next=await inspect(5000,true); }
    catch(error){if(canSend()){r.lastError=error.message;persist();}return;}
    if(!canSend())return;
    if(next.role===5){finish('success');return;}
    if(!next.id || next.id===next.self){r.lastError='无法确认现任盟主，未发送私聊';persist();return;}
    r.recipient=next.name;
    await send('private',()=>privateChat(next.id,r.text,canSend));
  }
  return {start,resume,observe,view:()=>current()??null,
    get revision(){return generation;},
    stop(){generation++;finish('stopped');},
    dispose(){closed=true;generation++;clear();}};
}
