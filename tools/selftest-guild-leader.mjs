import assert from 'node:assert/strict';
import { createLeaderService,newLeaderState,surveyLeader,leaderScope,leaderActions } from '../src/guild-leader.mjs';
const scope='8.10.101';
function fixture(saved) {
  const state=saved??newLeaderState('领奖'),time={ms:1700000000000}, writes=[],chats=[];
  const roles=new Map(Array.from({length:12},(_,i)=>[String(10+i),i===0?5:2]));
  const f={state,time,writes,chats,roles,alive:true,silent:false,reject:false};
  const s=createLeaderService({scope,state,now:()=>time.ms,alive:()=>f.alive,save:()=>{},chatType:2,textType:1,
    survey:async()=>({self:'10',role:roles.get('10'),guildName:'测试盟',members:[...roles].map(([id,title])=>({id,title,name:'成员'+id}))}),
    change:async(id,title)=>{writes.push([id,title]); if(f.reject)throw Object.assign(Error('拒绝'),{prompt:{},request:'ChangeGuildMemberTitleRequest'});
      if(!f.silent){roles.set(id,title);if(title===5)roles.set('10',4);}},
    nominate:async text=>{chats.push(text);}
  });
  const cmd=(action,p={})=>s.command({scope,action,originRole:roles.get('10'),...p});
  const msg=(id,seq,text='领奖',kind=2)=>({channel:{type:kind},message:{seq,timestamp:Math.floor(time.ms/1000),sender:{playerId:id},content:{type:1,text}}});
  return {...f,f,s,cmd,msg,enable:()=>cmd('enable',{value:true}),settings:()=>cmd('settings',{code:'领奖',distribute:true,nominations:true})};
}
{
  const {s,cmd,time,roles,writes,enable,settings,msg}=fixture();
  await enable();await settings();await cmd('commander',{id:'11'});await s.step();assert.deepEqual(writes,[['11',4]]);
  s.chat('SCBatchChatReceive',{messages:[msg('14',3),msg('12',1),msg('13',2),msg('15',4,' 领奖'),msg('16',5,'领奖',1)]});
  await s.step();assert.deepEqual(writes.slice(1),[['12',4],['13',4],['14',4]]);
  await cmd('batch',{ids:['15','16','17','18']});await s.step();assert.deepEqual(s.view().queue,['15','16','17','18']);
  time.ms+=10000;roles.set('13',2);await s.step();assert.deepEqual(writes.at(-1),['15',4]);
  time.ms+=49999;await s.step();assert.equal(writes.length,5);
  time.ms++;await s.step();assert.deepEqual(writes.slice(5),[['12',2],['14',2],['16',4],['17',4]]);
  assert.equal(roles.get('11'),4);time.ms+=10000;await s.step();assert.deepEqual(writes.slice(-2),[['15',2],['18',4]]);
  s.chat('SCChatReceive',msg('12',1));await s.step();assert(!s.view().queue.includes('12'));
  await cmd('commander',{id:''});assert.equal(s.view().seats.filter(x=>x.fixed).length,0);
}
{
  const {s,cmd,roles,enable,settings,msg,time,writes}=fixture();
  roles.set('11',4);await enable();await settings();
  s.chat('SCChatReceive',msg('12',1,'副盟提名 13 14'));
  s.chat('SCChatReceive',msg('11',2,'副盟提名 15 16'));await s.step();
  assert.deepEqual(writes,[['15',4],['16',4]]);
  s.chat('SCChatReceive',msg('17',3));await s.step();assert.equal(s.view().seats.filter(x=>x.id).length,4);
  time.ms+=60000;await s.step();assert.deepEqual(writes.filter(([,title])=>title===2),[['15',2],['16',2],['17',2]]);assert.equal(roles.get('11'),4);
  await assert.rejects(cmd('batch',{ids:['12','12']}));await assert.rejects(cmd('batch',{ids:['12','13','14','15','16']}));
  await assert.rejects(cmd('transfer',{id:'10'}));await cmd('transfer',{id:'20'});assert.equal(roles.get('20'),5);
  assert.equal(s.view().enabled,false);await assert.rejects(cmd('enable',{value:true}));
  await cmd('batch',{ids:['12','13']});assert.deepEqual(roles.get('12'),2);
}
{
  const {s,cmd,roles,enable,writes,f,state,time}=fixture();
  await enable();await cmd('batch',{ids:['12']});f.silent=true;await s.step();await s.step();
  assert.equal(writes.length,1);assert(state.pending['12']);
  const recovered=fixture(structuredClone(state));recovered.roles.set('12',4);recovered.time.ms=time.ms+60000;await recovered.s.step();
  assert.deepEqual(recovered.writes,[['12',2]]);
  await cmd('transfer',{id:'14'});time.ms+=61000;await s.step();assert.equal(writes.length,2);
  await assert.rejects(cmd('transfer',{id:'14'}));roles.set('10',4);roles.set('14',5);await s.step();assert.equal(s.view().transfer,null);
}
{
  const {s,cmd,enable,writes,f,roles}=fixture();await enable();
  await cmd('batch',{ids:['12']});f.reject=true;await assert.rejects(s.step());assert.deepEqual(s.view().queue,['12']);
  f.reject=false;await cmd('enable',{value:false});await s.step();assert.deepEqual(s.view().queue,[]);assert.equal(writes.length,1);
  roles.set('10',2);await assert.rejects(cmd('batch',{ids:['12']}));f.alive=false;await assert.rejects(s.refresh());
}
{
  const {s,cmd,enable,roles,state,writes}=fixture();
  await enable();
  await cmd('batch',{ids:['12']});
  roles.set('10',4);roles.set('11',5);
  s.authorityChanged(4);
  await s.refresh();
  assert.match(s.view().note,/本号已失去盟主权限/);
  const saved=structuredClone(state);

  roles.set('10',5);roles.set('11',4);
  s.authorityChanged(5);
  assert.equal(s.view().role,5);
  assert.equal(s.view().note,'');
  assert.equal(s.view().enabled,false);
  assert.deepEqual(s.view().queue,[]);
  await s.step();
  assert.deepEqual(writes,[]);

  // Reopening the console can miss the promotion push and load an older stop notice.
  const reopened=fixture(saved);
  await reopened.s.refresh();
  assert.equal(reopened.s.view().role,5);
  assert.equal(reopened.s.view().note,'');
  assert.equal(reopened.state.note,'');
  assert.equal(reopened.s.view().enabled,false);
  await reopened.enable();
  await reopened.cmd('enable',{value:false});
  await reopened.s.refresh();
  assert.equal(reopened.s.view().note,'盟主管理已关闭');
}
{
  const big='9007199254740995',player={worldId:8,playerId:10,guildId:101},calls=[];
  const member=(playerId,guildTitle)=>({playerId,guildTitle,nickname:'成员'+playerId});
  const client={request:async(name,body)=>{calls.push([name,body]);if(name==='GuildInfoRequest')return {myTitle:5,guild:{guildId:101}};
    if(name==='GuildR2PageRequest')return {members:[member(big,2)]};
    return {total:2,titleList:[{guildTitle:5,members:[member(10,5)]},{guildTitle:2,members:[member(11,2)]}]};}};
  const result=await surveyLeader(client,player,leaderScope(player),()=>true);assert.equal(result.members.at(-1).id,big);
  assert.deepEqual(calls[1],['GuildR2PageRequest',{pageNo:1}]);
  const actions=leaderActions({sendWatch:(...args)=>calls.push(args)},{ChatChannelType:{CHAT_GUILD:2},ChatContentType:{TEXT:1}});
  await actions.change(big,5);assert.equal(calls.at(-1)[1].memberId.high,2097152);await actions.nominate('提名');assert.equal(calls.at(-1)[1].channel.type,2);
}
{
  const {s,cmd,roles,writes,enable,settings,msg}=fixture();roles.set('17',1);
  await enable();await settings();
  const foreign=msg('15',1,'领奖',3);
  s.chat('SCBatchChatReceive',{messages:[foreign,msg('17',undefined),msg('16',undefined)]});await s.step();
  assert.deepEqual(writes,[['17',4],['16',4]]);
  await cmd('transfer',{id:'14'});assert.equal(roles.get('14'),5);
}
{
  // A read can delay an already prepared write. Revoke permission before the actual send.
  const {GameClient}=await import('../src/client.mjs');
  let release, sent=false, allowed=true;
  const gate=new Promise(r=>release=r),client={heldByRead:()=>Boolean(client.readGate),readGate:gate,
    sendWatch:GameClient.prototype.sendWatch,send:()=>{sent=true;}};
  const call=client.sendWatch('ChangeGuildMemberTitleRequest',{}, {beforeSend:()=>allowed});
  allowed=false;client.readGate=null;release();await assert.rejects(call,e=>e.notSent===true);assert.equal(sent,false);
}

{
  const writes=[];
  const legacy=leaderActions({sendWatch:(...args)=>writes.push(args)}, {ChatChannel:{CHAT_GUILD:2},ChatContentType:{TEXT:1}});
  await legacy.nominate('领奖',()=>true);
  assert.equal(writes[0][1].channel,2);
  const {s,roles,enable,settings,msg}=fixture();
  await enable();await settings();
  const guild=msg('12',1), world=msg('13',2);
  guild.channel=2;world.channel=1;
  s.chat('SCBatchChatReceive',{messages:[world,guild]});await s.step();
  assert.equal(roles.get('12'),4);assert.equal(roles.get('13'),2);
}

// Legacy leases could have been created simply by opening management.
{
  const legacy={...newLeaderState(),enabled:true,leases:{11:1,12:1,13:1,14:1},pending:{11:{to:4,at:1}}};
  delete legacy.rotationDeadlines;
  const {s,roles,writes,cmd,time}=fixture(legacy);
  for(const id of ['11','12','13','14'])roles.set(id,4);
  s.authorityChanged(5);await s.refresh();await s.step();time.ms+=120000;await s.step();
  assert.deepEqual(writes,[]);assert(s.view().seats.every(seat=>seat.deadline==null));
  await cmd('commander',{id:'11'});await cmd('commander',{id:''});await s.step();
  time.ms+=60000;await s.step();assert.deepEqual(writes,[]);
}
{
  const {s,roles,writes,cmd,time,enable}=fixture();
  for(const id of ['11','12','13','14'])roles.set(id,4);
  await enable();await cmd('commander',{id:'11'});await cmd('batch',{ids:['15']});time.ms+=120000;await s.step();
  assert.deepEqual(writes,[]);
  const demote=(ids,overrides={})=>cmd('demoteBatch',{ids,confirm:true,demotionRevision:s.view().demotionRevision,...overrides});
  await assert.rejects(demote(['11']));await assert.rejects(demote(['12','99']));
  await assert.rejects(demote(['12'],{confirm:false}));assert.deepEqual(writes,[]);
  const initial=s.view().demotionRevision;
  await demote(['12','13','14']);assert.deepEqual(writes,[['12',2],['13',2],['14',2]]);
  await assert.rejects(demote(['11'],{commanderId:'11',demotionRevision:initial}));
  await s.step();assert.equal(roles.get('15'),4);assert.equal(roles.get('11'),4);
  await demote(['11'],{commanderId:'11'});await s.step();assert.equal(roles.get('11'),2);assert.equal(s.view().commander,null);
}
{
  const {s,cmd,roles,writes,f,enable,state}=fixture();roles.set('11',4);roles.set('12',4);await enable();f.silent=true;
  await cmd('demoteBatch',{ids:['11','12'],demotionRevision:0,confirm:true});await s.step();
  assert.deepEqual(writes,[['11',2]]);assert.equal(roles.get('12'),4);
  const restored=fixture(structuredClone(state));restored.roles.set('11',4);restored.roles.set('12',4);
  restored.time.ms+=120000;await restored.s.step();assert.deepEqual(restored.writes,[]);
}
console.log('盟主轮换专项通过（独立时限、四席 FIFO、放权、暗号、提名、转让、未知结果恢复、精确 ID 与 R2 分页）');
