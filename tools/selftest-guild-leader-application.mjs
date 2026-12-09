import assert from 'node:assert/strict';
import {createLeaderApplication,readApplicationIdentity} from '../src/guild-leader-application.mjs';
import {leaderActions} from '../src/guild-leader.mjs';
const drain=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(state={}) {
  const f={time:0,role:2,leader:'9007199254740997',chat:[],reads:[],alive:true}, timers=new Map();
  let key=0;
  const make=()=>createLeaderApplication({state,now:()=>f.time,alive:()=>f.alive,save:()=>{},
    inspect:async()=>{f.reads.push(f.time);if(f.readFail)throw Error('读取失败');return {role:f.role,self:'10',id:f.leader,name:f.leader};},
    readJob:work=>f.readJob?f.readJob(work):work(),
    guildChat:async(text,gate)=>{assert(gate()); f.chat.push(['guild',text]);await f.onGuild?.();},
    privateChat:async(id,text,gate)=>{assert(gate());f.chat.push(['private',id,text]);},
    setTimer:(fn,ms)=>{timers.set(++key,{at:f.time+ms,fn});return key;},clearTimer:i=>timers.delete(i)});
  async function until(t) {
    for(;;){ const pair=[...timers.entries()].sort((a,b)=>a[1].at-b[1].at)[0];
      if(!pair || pair[1].at>t)break; f.time=pair[1].at;timers.delete(pair[0]);pair[1].fn();await drain();
    }f.time=t;
  }
  return {f,s:make(),make,until,state};
}
{
  const {s,f,until}=fixture();await s.start('  请转让盟主  ',null);
  assert.deepEqual(f.chat,[['guild','请转让盟主'],['private',f.leader,'请转让盟主']]);
  await assert.rejects(s.start('重复',s.view().id));const first=s.view().id;
  await until(9999);assert.equal(s.view().checks,0);await until(119999);assert.equal(s.view().checks,11);
  await until(120000);assert.equal(s.view().checks,12);assert.equal(s.view().status,'timeout');
  assert.deepEqual(f.reads.slice(2),Array.from({length:12},(_,i)=>(i+1)*10000));
  await until(380000);assert.equal(f.chat.length,2);assert.equal(s.view().checks,12);
  await assert.rejects(s.start('重复旧提交',null));await s.start('再申请一次',first);assert.equal(f.chat.length,4);
  f.role=5;await until(390000);assert.equal(s.view().status,'success');await until(600000);assert.equal(s.view().checks,1);
}
{
  const {s,f,until}=fixture();f.onGuild=()=>{f.leader='11';throw Error('回执超时');};
  await s.start('申请',null);assert.equal(s.view().guild,'unknown');assert.deepEqual(f.chat[1],['private','11','申请']);
  f.readFail=true;await until(120000);assert.equal(s.view().checks,12);assert.equal(s.view().status,'timeout');assert.equal(f.chat.length,2);
}
{
  const {s,f,until,make}=fixture();await s.start('申请',null);await until(10000);s.dispose();await until(53000);
  const restored=make();restored.resume();await until(60000);assert.equal(restored.view().checks,2);assert.equal(f.chat.length,2);
  restored.stop();await until(119999);await assert.rejects(restored.start('停后重发',restored.view().id));await until(120000);
  await restored.start('手动再发',restored.view().id);assert.equal(f.chat.length,4);
}
{
  const {s,f,until}=fixture();f.onGuild=()=>s.observe(5);
  await s.start('申请',null);assert.equal(s.view().private,'unsent');assert.equal(s.view().status,'success');await until(150000);assert.equal(f.chat.length,1);
}
{
  const {s,f,until}=fixture();f.role=5;await assert.rejects(s.start('已是盟主',null));f.role=2;
  await assert.rejects(s.start(' \n',null));assert.equal(f.chat.length,0);
  let release;f.readJob=work=>new Promise(r=>{release=()=>r(work());});await s.start('排队阻塞',null);const before=f.reads.length;
  await until(120000);assert.equal(s.view().status,'timeout');release();await drain();assert.equal(s.view().checks,0);assert.equal(f.reads.length,before);
}
{
  const identity=await readApplicationIdentity({request:async()=>({guild:{guildId:101,president:{playerId:{low:5,high:2097152},nickname:'盟主'}},myTitle:3})},
    {playerId:10,guildId:101},()=>true);assert.equal(identity.id,'9007199254740997');
  const calls=[],actions=leaderActions({sendWatch:(...a)=>calls.push(a)},{ChatContentType:{TEXT:1},ChatChannelType:{CHAT_GUILD:2}});
  await actions.privateChat(identity.id,'申请',()=>true);assert.deepEqual(calls[0].slice(0,2),['PrivateChatSendRequest',{type:1,peerPlayerId:{low:5,high:2097152,unsigned:false},message:'申请'}]);
}
console.log('盟主申请专项通过：双渠道各一次、10 秒节拍、2 分钟手动重试、换盟主、停止、断线恢复和回执未知');
