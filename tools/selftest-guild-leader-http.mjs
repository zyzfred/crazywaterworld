import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {EventEmitter} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cw-leader-http-'));
process.env.CW_DATA_DIR=dir;process.env.CW_CONFIG_PACK=path.join(dir,'config.json');
fs.writeFileSync(process.env.CW_CONFIG_PACK,'[]');
const {createConsole}=await import('../src/server.mjs'),{saveStore}=await import('../src/accounts.mjs');
saveStore({activeId:'fixture',accounts:[{id:'fixture',label:'测试盟主',url:'ws://invalid.invalid',login:{},automation:{enabled:false}}]});
const app=createConsole({port:0,protocol:{ChatChannelType:{CHAT_GUILD:2},ChatContentType:{TEXT:1}}}),root=await app.listen();
const route=root+'/api/guild/leader?account=fixture',scope='8.10.101';
async function query(body){const r=await fetch(route,body?{method:'POST',body:JSON.stringify({confirm:true,scope,...body})}:{});
  return {status:r.status,data:await r.json()};}
async function ok(body){const r=await query(body);assert.equal(r.status,200,JSON.stringify(r));return r.data;}
const names=['盟主','海鸥','青屿','白帆','星河','云舟','远岸','逐浪'];
const roles=new Map(names.map((n,i)=>[String(10+i),i===0?5:2])),writes=[];
try{
  const offline=await ok();
  assert.equal(offline.available,false);
  assert.equal(offline.connected,false);
  assert.match(offline.reason,/连接/);
  assert.notEqual((await query({action:'enable',value:true})).status,200);
  const session=app.sessions.get('fixture'),client=new EventEmitter();client.connected=true;client.stop=()=>{client.connected=false;client.emit('close');};
  client.request=async name=>{
    if(name==='GuildInfoRequest')return {guild:{guildId:101,name:'潮汐联盟',president:{playerId:[...roles].find(([,t])=>t===5)?.[0],nickname:'现任盟主'}},myTitle:roles.get('10')};
    if(name!=='GuildMemberRequest')return {};
    return {total:[...roles.values()].filter(v=>v===2).length,titleList:[2,3,4,5].map(t=>({guildTitle:t,members:[...roles].filter(([,v])=>v===t).map(([id])=>({playerId:id,nickname:names[Number(id)-10]}))}))};
  };
  client.sendWatch=async(name,body,{beforeSend})=>{assert(beforeSend());writes.push([name,body]);
    if(name==='ChangeGuildMemberTitleRequest'){roles.set(String(body.memberId.low),body.title);if(body.title===5)roles.set('10',4);} };
  session.client=client;session.player={worldId:8,playerId:10,guildId:101};session.paused=false;
  assert.equal((await ok()).enabled,false);
  assert.notEqual((await query({action:'enable',value:true,confirm:false})).status,200);
  assert.notEqual((await query({action:'enable',value:true,scope:'8.10.102'})).status,200);
  roles.set('17',4);
  const manual={action:'demoteBatch',ids:['17'],demotionRevision:0};
  assert.notEqual((await query({...manual,confirm:false})).status,200);
  assert.equal(roles.get('17'),4);
  const done=await ok(manual);assert.equal(roles.get('17'),2);
  assert.match(done.message,/已确认 1 名副盟主降至 R2/);
  roles.set('17',4);
  assert.notEqual((await query(manual)).status,200);assert.equal(roles.get('17'),4);
  roles.set('17',2);
  await ok({action:'enable',value:true});await ok({action:'commander',id:'11'});
  await ok({action:'settings',code:'1',distribute:true,nominations:true});
  const deadline=async predicate=>{for(let i=0;i<240 && !predicate();i++)await wait(25);assert(predicate());};
  await deadline(()=>roles.get('11')===4);
  client.emit('message',{name:'SCChatReceive',body:{channel:{type:2},message:{seq:1,timestamp:Math.floor(Date.now()/1000),
    sender:{playerId:12},content:{type:1,text:'1'}}}});
  await deadline(()=>roles.get('12')===4);
  await ok({action:'batch',ids:['13','14','15'],originRole:5});await deadline(()=>roles.get('14')===4);
  assert.deepEqual((await ok()).queue,['15']);
  roles.set('13',2);await deadline(()=>roles.get('15')===4);
  client.serverClockOffsetMs=60_001;
  await deadline(()=>['12','14','15'].every(id=>roles.get(id)===2));
  assert.equal(roles.get('11'),4);
  assert(!writes.some(([name,body])=>name==='ChangeGuildMemberTitleRequest' && body.title===3));
  await ok({action:'transfer',id:'11'});assert.equal(roles.get('11'),5);assert.equal((await ok()).enabled,false);
  assert.notEqual((await query({action:'batch',ids:['17'],originRole:5})).status,200);
  await ok({action:'batch',ids:['17'],originRole:4});assert.equal(writes.at(-1)[0],'SendChatRequest');
  assert.equal(roles.get('17'),2);assert.notEqual((await query({action:'transfer',id:'17'})).status,200);
  assert.notEqual((await query({action:'demoteBatch',ids:['10'],demotionRevision:1})).status,200);
  const before=writes.length;
  const appView=await ok({action:'apply',text:'请转让盟主',previousRound:null});
  assert.equal(appView.application.status,'waiting');
  assert.deepEqual(writes.slice(before).map(w=>w[0]),['SendChatRequest','PrivateChatSendRequest']);
  assert.equal(writes.at(-1)[1].peerPlayerId.low,11);
  assert.notEqual((await query({action:'apply',text:'请转让盟主',previousRound:null})).status,200);
  assert.equal((await ok({action:'stopApplication',round:appView.application.id})).application.status,'stopped');
  assert.equal(writes.length,before+2);
  console.log('盟主管理 HTTP、聊天推送、后台消费、角色切换与账号隔离专项通过');
}finally{await app.close();fs.rmSync(dir,{recursive:true,force:true});}
