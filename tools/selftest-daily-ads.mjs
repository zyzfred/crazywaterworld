import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDeclaredProtocol } from './fixtures/declared-protocol.mjs';
import { createUsageLedger, defaultSettings, importAutomationSettings, exportAutomationSettings } from '../src/automation-settings.mjs';
import { runLoop } from '../src/loop.mjs';
import { dailyAdProgress } from '../src/ad-rewards.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(),'daily-ads-'));
const protocol = { ...createDeclaredProtocol(['OnWater','AfkInfo','DrawAfkReward','RecruitInfo','RecruitStart','AntiqueRecruit','FirstCharge',
  'TrialRaidInfo','MonthCard','AllResource','DailyTaskInfo','AllItem'].flatMap(n=>[n+'Request',n+'Response'])
  .concat(['WatchAdvRequest','OkResponse','TrialRaidBuySweepRequest'])), AdvType:{ADV_EFFECT:1}, Resource:{RUBY:4} };
const table = data => ({data});
const ids = [1,2,3];
const config = { materialName:x=>x,nextAfkRewardLevel:()=>null,tables:{
  AdvChannelCfg:table([{key:'17001784',isOpen:true,minAppVersion:'1.11.6'}]),
  ModuleOpenCfg:table([{moduleId:'广告',playerLevel:9}]),
  AdvEffectCfg:table([1,2,3,4,5,7].map(id=>({id,dailyLimit:[2,7].includes(id)?3:1}))),
  VipLevelCfg:table([{level:3,effects:[['免广告',1]]},{level:1,effects:[]}]),
  TrialRaidCfg:table(ids.map(raidId=>({raidId,title:'试炼'+raidId}))),
  TrialRaidStageCfg:table(ids.map(raidId=>({raidId,stageId:1,openLevel:16}))),
  TrialRaidBuySweepCfg:table([{buyTimes:1,costRuby:0},{buyTimes:2,costRuby:50}]),
  TrialRaidParamCfg:table([{paramName:'试炼副本扫荡次数',paramValue:3}]),
}};
let seq=0;
function fixture(){
  const client=new EventEmitter();client.connected=true;client.setMaxListeners(32);
  const info={appId:'14021102',channelId:'17001784',originVersion:'1.9.4.434',clientVersion:'1.12.11'};
  const player={...info,worldId:1001001,playerId:'9007199254740993',level:72,vip:{vipLevel:3}};
  const settings=defaultSettings();
  for(const key of Object.keys(settings.schedule))settings.schedule[key]=false;
  Object.assign(settings.loop,{world:false,tasks:false});
  Object.assign(settings.dailyMode,{shop:false,museum:false,adShop:false,mutual:false,radar:false,battle:false,pirate:false});
  settings.league.autoClimb=false;
  const ledger=createUsageLedger('test',{file:path.join(root,++seq+'.json')});
  const now=()=>Math.floor(Date.now()/1000);
  const afk={level:10,afkStartTime:now()-3600,afkFinishTime:now()+90000};
  const state={client,info,settings,player,afk,ledger,log:[],writes:[],used:{1:0,2:0,3:0},count:{hero:10,antique:20},
    adv:{1:0,2:0,3:0,4:0,5:0,7:0},watch:null};
  client.request=async (name,body={},response=name.replace('Request','Response'),timeout,opts={})=>{
    assert(protocol[name] && protocol[response],name);
    if(opts.beforeSend)assert(opts.beforeSend());
    switch(name){
      case 'DailyTaskInfoRequest':return {dailyTask:[],dailyResetTime:now()+86400};
      case 'AfkInfoRequest':return {afkInfo:{...afk}};
      case 'FirstChargeRequest':return {firstCharge:{record:[]}};
      case 'MonthCardRequest':return {cardItem:[]};
      case 'AllItemRequest':return {items:[]};
      case 'AllResourceRequest':return {list:[{res:4,amount:1000}]};
      case 'TrialRaidInfoRequest':return {raid:{raidId:body.raidId,passedStage:1,buySweepTimes:state.used[body.raidId]}};
      case 'OnWaterRequest':return {building:[],adv:Object.entries(state.adv).map(([id,gotTimes])=>({id:+id,gotTimes}))};
      case 'RecruitInfoRequest':return {hero:{recruitTimes:state.count.hero},antique:{recruitTimes:state.count.antique}};
      case 'WatchAdvRequest':
        assert.equal(body.type,1);state.watch=body.id;state.writes.push('广告'+body.id);return {};
      case 'DrawAfkRewardRequest':
        if(body.useAdvCard){assert.equal(state.watch,1);state.adv[1]++;}
        state.writes.push(body.useAdvCard?'加领':'普通');afk.afkStartTime=now();afk.afkFinishTime=now()+90000;
        return {...afk,reward:{assetPackage:{asset:[{id:'金币',num:10}]}}};
      case 'RecruitStartRequest': case 'AntiqueRecruitRequest': {
        const kind=name==='RecruitStartRequest'?'hero':'antique';
        assert.equal(body.way,5);assert.equal(state.watch,kind==='hero'?2:7);
        state.writes.push(kind);state.adv[state.watch]++;state.count[kind]++;
        return {recruitData:{recruitTimes:state.count[kind]}};
      }
      default:throw Error('未声明的协议 '+name);
    }
  };
  client.sendWatch=async(name,{raidId,useAdvCard},{beforeSend})=>{
    assert.equal(name,'TrialRaidBuySweepRequest');assert(beforeSend());
    state.writes.push((useAdvCard?'额外':'免费')+raidId);
    if(useAdvCard){assert.equal(state.used[raidId],1);assert.equal(state.watch,[0,4,3,5][raidId]);state.adv[state.watch]++;}
    else {assert.equal(state.used[raidId],0);state.used[raidId]++;}
  };
  state.run=()=>runLoop(client,protocol,{config,player,getSettings:()=>settings,usageLedger:ledger,rounds:1,everyMs:0,
    allowMutate:true,isEnabled:key=>key==='dailyMode'||settings.schedule[key],adChannel:{clientInfo:info,language:'zh_CN'},onStep:e=>state.log.push(e)});
  return state;
}
try {
  const keys=['heroAdRecruit','antiqueAdRecruit','trialAdSweep','afkAd'];
  const old=exportAutomationSettings(defaultSettings());
  for(const k of keys)delete old.settings.dailyMode[k];
  const migrated=importAutomationSettings(old);
  assert(keys.every(k=>migrated.dailyMode[k]));
  migrated.dailyMode.heroAdRecruit=false;
  assert.equal(importAutomationSettings(exportAutomationSettings(migrated)).dailyMode.heroAdRecruit,false);
  console.log('通过：新老账号每日默认开启，关闭后保留');
  const f=fixture();await f.run();
  assert.deepEqual(f.adv,{1:1,2:3,3:1,4:1,5:1,7:3},JSON.stringify(f.log).slice(0,1500));
  assert.deepEqual(f.used,{1:1,2:1,3:1});assert.equal(f.ledger.snapshot().uncertain,0);
  assert.deepEqual(f.writes.slice(0,3),['普通','广告1','加领']);
  assert(keys.every(k=>f.log.some(e=>e.ok&&e.taskKey==='dailyMode.'+k)));
  const first=[...f.writes];await f.run();assert.deepEqual(f.writes,first);
  const labels=await dailyAdProgress(f.client,config,f.player,f.settings,{clientInfo:f.info,language:'zh_CN'});
  assert.equal(labels.length,6);assert(labels.every(s=>s.includes('已完成')));assert.deepEqual(f.writes,first);
  console.log('通过：每日广告预览展示六个入口回读计数，零写入');
  console.log('通过：手机账号仅每日模式，跨日满额先收普通，10 次广告奖励与三次免费扫荡均回读，重复运行不重领');
  const g=fixture();g.adv[2]=2;g.adv[7]=3;g.adv[1]=1;g.adv[4]=1;g.settings.trials.raidIds=['1','2'];
  g.settings.schedule.heroAdRecruit=true;g.settings.schedule.antiqueAdRecruit=true;
  await g.run();
  assert.deepEqual(g.writes,['免费1','免费2','广告3','额外2','广告2','hero']);
  console.log('通过：部分完成、只选两个副本、原招募也开启，按剩余次数执行');
  for(const change of [s=>s.player.vip.vipLevel=1,s=>s.info.clientVersion='1.9.0',s=>s.info.channelId='999',s=>s.player.level=8]){
    const h=fixture();change(h);await h.run();
    assert(h.writes.every(x=>x.startsWith('免费')),JSON.stringify(h.writes));
  }
  console.log('通过：权益、版本、渠道或等级不满足不申请广告、不提前收收益');
  const off=fixture();for(const k of keys)off.settings.dailyMode[k]=false;
  await off.run();assert.deepEqual(off.writes,[]);
  console.log('通过：关闭每日四项后不领取');
}finally{fs.rmSync(root,{recursive:true,force:true});}
