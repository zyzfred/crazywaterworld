// 只使用隔离账本和模拟服务器。加 --codec 时额外经过本机协议包。
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDeclaredProtocol } from './fixtures/declared-protocol.mjs';
import { createUsageLedger, defaultSettings, exportAutomationSettings, importAutomationSettings, validateSettings } from '../src/automation-settings.mjs';
import { fleetRecordReason, reserveDispatch } from '../src/fleet-availability.mjs';
import { pendingPetrol } from '../src/dispatch-preview.mjs';
import { planWorldFields, readWorldFields, runWorldFields } from '../src/world-fields.mjs';
import { readFleetStations, planFleetStations } from '../src/fleet-station.mjs';
import { runLoop } from '../src/loop.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fields-'));
const names = ['WarDeclaration','WorldInfo','MyResFields','GuildInfo','MyFleets','OnWater','AllItem'];
const protocol = process.argv.includes('--codec') ? (await import('../src/proto.mjs')).loadProtocol() :
  createDeclaredProtocol([...names.flatMap(n=>[n+'Request',n+'Response']), 'GiveUpResFieldRequest','ChallengeResFieldRequest']);
const wire = (name, data) => protocol[name].decode(protocol[name].encode(data).finish());
const at = hour => Date.UTC(2026,11,13,hour-8)/1000;
const ship = '1远征船';
let count=0, seq=0;
const test = async (name, run) => { await run(); count++; console.log('通过：'+name); };
function fixture() {
  const player = { playerId:'9007199254740993', worldId:1001001, guildId:'9007199254741007', level:40, scenarioId:1 };
  const file = path.join(dir, ++seq+'.json');
  const settings = defaultSettings();
  settings.worldFields.enabled = true;
  const client = new EventEmitter(); client.setMaxListeners(32);
  client.connected=true;
  const map = { width:10, height:10, tileWidth:100, tileHeight:75, cityInfo:{},
    fieldAt(grid){ const f=fields.get(grid); return f && {gridIdx:grid,cityId:f.cityId,resType:f.type}; } };
  const cities = [], live = [], fields = new Map();
  for(const [id,level,type,name,grid] of [[1,1,3,'本部',1],[2,2,1,'低级工厂',2],[3,15,2,'山景城',3],
    [4,5,1,'五级工厂',4],[5,6,1,'六级工厂',5],[6,10,3,'高级油桶',6],[7,5,1,'另一块五级',7]]) {
    cities.push({id,level,resLevel:level,name,guildIndex:id===1?7:0});
    live.push({id,guildIdx:7,state:1});
    map.cityInfo[id]={gridIdx:10+id,res:[grid]};
    fields.set(grid,{gridIdx:grid,cityId:id,type});
  }
  const config = {tables:{'1_CityCfg':{data:cities},ModuleOpenCfg:{data:[{moduleId:'世界',playerLevel:16}]},
    WorldParamCfg:{data:[{paramName:'资源地消耗汽油',paramValue:300},{paramName:'资源地消耗耐久',paramValue:0}]}}};
  const fleet = {buildingId:ship,state:1,curGridIdx:0,durability:100,cityId:1,owner:{playerId:player.playerId},power:9999};
  const f = {client,config,player,settings,map,fields,live,fleet,owned:[1,4],max:2,fuel:1000,reads:[],writes:[],steps:[],end:at(21),
    setTime(h){client.serverClockOffsetMs=at(h)*1000-Date.now();},ledger:()=>createUsageLedger('test',{file}),
    allow(...ids){for(const c of live)c.guildIdx=ids.includes(c.id)||c.id===1?7:8;} };
  f.setTime(21);
  client.request=async(name,body,reply)=>{
    f.reads.push(name); f.hook?.(name);
    const data={
      WarDeclarationRequest:{declarations:[],startTime:at(20),endTime:f.end},
      GuildInfoRequest:{guild:{guildId:player.guildId,level:1}},
      WorldInfoRequest:{cities:live}, MyResFieldsRequest:{info:{fields:f.owned.map(g=>fields.get(g)),maxNum:f.max}},
      MyFleetsRequest:{fleets:[fleet]},OnWaterRequest:{building:[{buildingId:ship,level:1,fleet:{formation:{heroPositions:[{heroId:'甲',pos:{x:0,y:0}}]}}}]},
      AllItemRequest:{items:[{itemId:'汽油',num:f.fuel}]},
    }[name];
    assert(data,'未声明的读取 '+name);
    wire(name,body); return wire(reply,data);
  };
  client.sendWatch=async(name,body,{beforeSend})=>{
    f.sending?.(name);
    if(!beforeSend())throw Object.assign(Error('授权变化'),{request:name,notSent:true});
    const g=wire(name,body).resFieldGridIdx;
    f.writes.push([name,g]);
    if(f.reject===name)throw Object.assign(Error('拒绝'),{request:name,prompt:{}});
    if(f.unknown===name)throw Error('超时');
    if(f.stale===name)return;
    if(name==='GiveUpResFieldRequest'){assert.notEqual(g,1);f.owned=f.owned.filter(x=>x!==g);}
    else {assert.equal(name,'ChallengeResFieldRequest'); assert.deepEqual(body.fleetBuildingIds,[ship]); assert(f.owned.length<f.max);
      f.fuel-=300;
      if(f.lose)client.emit('message',{name:'SCResFieldCampaignEnd',body:{resFieldGridIdx:g,isWin:false}});
      else f.owned.push(g);
    }
    f.after?.(name);
  };
  const mapLoader=async()=>map;
  f.read=()=>readWorldFields(client,protocol,config,player,{mapLoader});
  f.preview=async()=>planWorldFields(await f.read(),f.settings,f.ledger(),client);
  f.run=()=>runWorldFields(client,protocol,config,player,{mapLoader,enabled:()=>!f.paused,getSettings:()=>f.settings,
    ledger:f.ledger(),onStep:e=>f.steps.push(e)});
  return f;
}
const drop='GiveUpResFieldRequest', occupy='ChallengeResFieldRequest';
try {
  await test('旧配置默认不弃地，优先级完整、不重复，支持六种顺序与导入回读',()=>{
    const saved=exportAutomationSettings(defaultSettings());delete saved.settings.worldFields;
    assert.equal(importAutomationSettings(saved).worldFields.enabled,false);
    const s=defaultSettings();
    for(const a of ['工厂','农田','油桶']) for(const b of ['工厂','农田','油桶'].filter(x=>x!==a)){
      s.worldFields.priority=[a,b,...['工厂','农田','油桶'].filter(x=>x!==a&&x!==b)];
      assert.deepEqual(importAutomationSettings(exportAutomationSettings(s)).worldFields,s.worldFields);
    }
    for(const order of [[],['农田','油桶'],['工厂','工厂','农田'],['农田','油桶','其他']]){
      s.worldFields.priority=order;assert.throws(()=>validateSettings(s));
    }
  });
  await test('先比较类型，2级工厂优先15级农田。空位直接补齐，预览不产生写入',async()=>{
    const f=fixture(); f.setTime(9);f.allow(2,3,6); f.owned=[1];
    const plan=await f.preview();assert.equal(plan.actions[0].target.gridIdx,2);
    assert.equal(f.writes.length,0);assert.deepEqual(f.ledger().keyRecords(),{});
    await f.run(); assert.deepEqual(f.writes,[[occupy,2]]);assert.equal(f.ledger().confirmedCounters().worldFieldPetrol,300);
    const g=fixture();g.settings.worldFields.priority=['农田','油桶','工厂'];await g.run();
    assert.deepEqual(g.writes,[[drop,4],[occupy,3]]);
  });
  await test('失城高等级资源先换，低级可用地胜过失效地，回读后逐块补齐',async()=>{
    const f=fixture();f.owned=[1,5,6];f.max=3;f.allow(2,3);
    const plan=await f.preview();
    assert.match(plan.notes.join('，'),/失效 2/);
    await f.run();await f.run();await f.run();
    assert.deepEqual(f.owned,[1,2,3]);
    assert.deepEqual(f.writes.map(([request])=>request),[drop,occupy,drop,occupy]);
    assert.equal(f.ledger().confirmedCounters().worldFieldPetrol,600);
    const g=fixture();g.owned=[1,3,5];g.max=3;g.allow(2,3);
    await g.run();assert.deepEqual(g.writes,[[drop,5],[occupy,2]]);
  });
  await test('旧地归属未知、复核时收复或没有替补都不误弃，延迟结算会复查',async()=>{
    for(const change of [f=>f.live.splice(3,1),f=>delete f.live[3].guildIdx,
      f=>f.live[3].battlePoints=[{leftFighter:{},rightFighter:{}}], f=>f.allow()]){
      const f=fixture();f.allow(2);change(f);
      assert((await f.run()).nextAt<=at(21)+60);assert.deepEqual(f.writes,[]);
    }
    const f=fixture();f.allow(2);let reads=0;
    f.hook=name=>{if(name==='WorldInfoRequest'&&++reads===2)f.allow(2,4);};
    await f.run();assert.deepEqual(f.writes,[]);
    const g=fixture();g.allow(2,4);assert((await g.run()).nextAt<=at(21)+60);
    g.allow(2);await g.run();assert.deepEqual(g.writes,[[drop,4],[occupy,2]]);
  });
  await test('先保本部，同类升级5→6，满仓只放一块，重复运行不抖动',async()=>{
    const f=fixture();await f.run();await f.run();
    assert.deepEqual(f.writes,[[drop,4],[occupy,5]]);assert.deepEqual(f.owned,[1,5]);
    assert.equal(f.steps.filter(e=>e.status==='confirmed').length,2);
    const g=fixture(); g.allow(2,3,4,6,7);await g.run();assert.deepEqual(g.writes,[]);
    const h=fixture();h.owned=[1];h.max=1;await h.run();assert.deepEqual(h.writes,[]);
  });
  await test('本部缺地先补，低等级本部不受优先级影响',async()=>{
    const f=fixture(); f.owned=[4];await f.run();assert.deepEqual(f.writes,[[occupy,1]]);
  });
  await test('首次排序和二次排序均以类型为先，多个位置从最差的一块开始',async()=>{
    const f=fixture();f.max=4;f.owned=[1,2,3,6];await f.run();
    assert.deepEqual(f.writes,[[drop,6],[occupy,5]]);await f.run();assert.deepEqual(f.writes.slice(2),[[drop,3],[occupy,4]]);
  });
  await test('按服务器北京时间，上午不弃地，20时禁派，21时延长城战不弃地，结束后按最新归属选地',async()=>{
    const f=fixture();f.setTime(9);assert.equal((await f.run()).nextAt,at(21));
    f.setTime(20);await f.run();f.setTime(21);f.end=at(22);await f.run();assert.deepEqual(f.writes,[]);
    f.setTime(22);f.allow(3,4,6,7);assert((await f.run()).nextAt<=at(22)+60);assert.deepEqual(f.writes,[]);
    f.allow(3,4,5,6);await f.run();assert.deepEqual(f.writes,[[drop,4],[occupy,5]]);
  });
  await test('占用、预留、无编队可派、汽油保留或本部归属不明时不弃地',async()=>{
    for(const change of [f=>f.fleet.state=2,f=>f.fleet.durability=0,f=>reserveDispatch(f.client,'maintenance',[ship]),
      f=>f.settings.worldFields.petrolReserve=701,f=>f.live[0].guildIdx=8,f=>f.owned.push(1),f=>f.map.cityInfo[1].res=[],
      f=>f.ledger().reserve({radarPetrol:701},{},{},{uniqueKey:'test:1'})]){
      const f=fixture();change(f);await f.run();assert.deepEqual(f.writes,[]);
    }
  });
  await test('复核时失城、切设置、发送前暂停均取消，弃地后变化不继续',async()=>{
    for(const change of [f=>f.live[4].guildIdx=8,f=>f.settings=structuredClone(f.settings),f=>f.max=3]){
      const f=fixture();let n=0;f.hook=name=>{if(name==='WorldInfoRequest'&&++n===2)change(f);};await f.run();assert.deepEqual(f.writes,[]);
    }
    const f=fixture();f.sending=()=>f.paused=true;await f.run();assert.equal(f.ledger().snapshot().uncertain,0);assert.deepEqual(f.writes,[]);
    const g=fixture();g.after=()=>g.live[4].guildIdx=8;await g.run();assert.deepEqual(g.writes,[[drop,4]]);
  });
  await test('弃地回读未确认、回包丢失或明确拒绝时不会连续弃地',async()=>{
    for(const key of ['unknown','stale','reject']){
      const f=fixture();f[key]=drop;await f.run();if(key!=='reject')await f.run();
      assert.deepEqual(f.writes,[[drop,4]]);assert.equal(f.ledger().snapshot().uncertain,key==='reject'?0:1);
    }
  });
  await test('派遣超时跨重启锁定舰队和汽油，迟到归属即使关闭任务也可结算',async()=>{
    const f=fixture();f.unknown=occupy;await f.run();await f.run();
    assert.deepEqual(f.writes,[[drop,4],[occupy,5]]);assert.equal(pendingPetrol(f.ledger()),300);
    assert(fleetRecordReason(f.ledger().keyRecords(),ship,'1001001'));assert(!fleetRecordReason(f.ledger().keyRecords(),ship,'1001002'));
    f.settings.worldFields.enabled=false;f.owned.push(5);await f.run();
    assert.equal(pendingPetrol(f.ledger()),0);assert.deepEqual(f.ledger().keyRecords(),{});
  });
  await test('占领战败仅确认消耗，日志不误报占领',async()=>{
    const f=fixture();f.lose=true;await f.run();assert.deepEqual(f.owned,[1]);assert.equal(f.steps.at(-1).ok,false);
    assert.equal(f.ledger().confirmedCounters().worldFieldPetrol,300);
  });
  await test('最近己城不受等级或圈数限制，驻在最近的同距城不搬迁',async()=>{
    const f=fixture(); f.settings.fleetStation.enabled=true; f.allow(1,2,4,5);
    const plan=async()=>planFleetStations(await readFleetStations(f.client,protocol,f.config,f.player,{mapLoader:async()=>f.map}),f.settings,f.ledger(),f.client);
    assert.equal((await plan()).actions[0].cityId,2);f.fleet.cityId=4;assert.equal((await plan()).actions.length,0);
    f.allow(1,5,6);f.fleet.cityId=1;f.map.cityInfo[1].gridIdx=51;assert.equal((await plan()).actions[0].cityId,5);
  });
  await test('世界资源独立于城战开关，主轮读取战时状态后记录暂停原因',async()=>{
    const f=fixture();f.setTime(20);f.settings.league.autoClimb=false;f.settings.loop.world=false;
    const log=[];
    await runLoop(f.client,protocol,{player:f.player,config:f.config,allowMutate:true,rounds:1,getSettings:()=>f.settings,
      usageLedger:f.ledger(),isEnabled:()=>false,onStep:entry=>log.push(entry)});
    assert(log.some(e=>e.taskKey==='worldFields.enabled' && e.title.includes('城战中')));
    assert.deepEqual(f.writes,[]);
  });
  await test('20:59:55 开始挂机，主轮间隔一小时仍在服务器 21:00 重新读取领地并换地',async()=>{
    const oldNow=Date.now, offset=125000;
    let wall=at(21)*1000-offset-5000;
    Date.now=()=>wall;
    try {
      const f=fixture(),controller=new AbortController(),sleeps=[],writes=[];
      f.settings.league.autoClimb=false;f.settings.loop.world=false;
      f.client.serverClockOffsetMs=offset;
      const mapFile=path.join(dir,'offline-world.json'), mapData=Array(100).fill(0);
      for(const [grid,field] of f.fields)mapData[grid]=field.type*10000+field.cityId;
      const asset={mapInfo:{width:10,height:10},cityInfo:f.map.cityInfo,mapData};
      fs.writeFileSync(mapFile,JSON.stringify([0,0,0,0,0,[[0,0,asset]]]));
      f.config.resources={mapFiles:{1:mapFile}};
      f.allow(4);
      f.sending=()=>writes.push(wall+offset);
      await runLoop(f.client,protocol,{player:f.player,config:f.config,allowMutate:true,rounds:2,everyMs:3600000,
        getSettings:()=>f.settings,usageLedger:f.ledger(),isEnabled:()=>false,stop:controller.signal,
        sleep:async ms=>{assert(sleeps.length<3);sleeps.push(ms);wall+=ms;f.allow(4,5);},
        onStep:e=>{if(e.status==='confirmed'&&e.label.includes('占领')&&!e.label.includes('释放'))controller.abort();}});
      assert.deepEqual(sleeps,[5000]);assert.deepEqual(writes,[at(21)*1000,at(21)*1000]);
      assert.deepEqual(f.writes,[[drop,4],[occupy,5]]);
    } finally {Date.now=oldNow;}
  });
  console.log('世界资源专项 '+count+'/'+count+' 通过');
} finally { fs.rmSync(dir,{recursive:true,force:true}); }
