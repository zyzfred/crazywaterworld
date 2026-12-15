import os from 'node:os';
// 九条批注新增行为的受控验证，不读取真实账号，不连接真实游戏。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { loadProtocol } from '../src/proto.mjs';
import { defaultSettings, validateSettings, importAutomationSettings, createUsageLedger } from '../src/automation-settings.mjs';
import { readWorldOnlineReward, claimWorldOnlineReward } from '../src/world-online-rewards.mjs';
import { runWorldOnlineDoubleReward } from '../src/world-online-double-rewards.mjs';
import { runTrialStages, createTrialTask } from '../src/trials.mjs';
import { classifyLog } from '../src/log-categories.mjs';
import { runLoop } from '../src/loop.mjs';
import { warForgeFixture } from './fixtures/war-forge.mjs';
const protocol = loadProtocol();
const parent = path.join(os.tmpdir(),'cw-nine-comments-tests');
fs.mkdirSync(parent, { recursive: true }); const directory = fs.mkdtempSync(path.join(parent, 'run-'));
process.env.CW_DATA_DIR = directory;
let serial = 0;
const results = [];
const check = async (name, run) => { try { await run(); results.push({ name, passed: true }); console.log('通过：' + name); } catch (error) { results.push({ name, passed: false, error: error.stack }); console.error('失败：' + name + '\n' + error.stack); } };
function onlineFixture() {
  const now = Math.floor(Date.now() / 1000), file = path.join(directory, `usage-${serial++}.json`);
  const state = { startTime: now - 120, endTime: now + 3600, num: 0, updateTime: now - 10, fail: '', duplicate: false, reads: 0, writes: 0 };
  const player = { level: 37, worldId: '1001001', playerId: '9007199254740993' };
  const config = { tables: { ModuleOpenCfg: { data: [{ moduleId: '世界', playerLevel: 16 }] }, WorldOnlineRwdCfg: { data: [{ stage: 1, seconds: 1 }, { stage: 2, seconds: 60 }, { stage: 3, seconds: 120 }] } } };
  const client = { connected: true, serverClockOffsetMs: 0, onRead: null,
    async request(name) { state.reads++; await client.onRead?.(name);
      if (state.fail === 'read') throw new Error('模拟断线');
      const value = name === 'WarDeclarationRequest' ? { declarations: [], startTime: state.startTime, endTime: state.endTime } : { counters: [ { type: 'DAILY_WORLD_ONLINE_RWD', num: state.num, updateTime: state.updateTime }, ...(state.duplicate ? [{ type: 'DAILY_WORLD_ONLINE_RWD', num: 0, updateTime: 0 }] : [])] };
      const t = protocol[name.replace(/Request$/, 'Response')]; return t.decode(t.encode(value).finish());
    },
    async sendWatch(name) { assert.equal(name, 'GotWorldOnlineRwdRequest'); state.writes++;
      if (state.fail === 'unknown') throw new Error('模拟结果未知');
      if (state.fail === 'reject') throw Object.assign(new Error('模拟明确拒绝'), { prompt: {}, request: name });
      if (state.fail !== 'stale') { state.num++; state.updateTime = Math.floor((Date.now() + client.serverClockOffsetMs) / 1000); }
    },
  };
  const ledger = createUsageLedger('online-qa', { file });
  return { state, player, config, client, ledger, file, run: options => claimWorldOnlineReward(client, config, player, { ledger, ...options }) };
}
function doubleRewardFixture() {
  const f = onlineFixture(), read = f.client.request, ordinaryClaim = f.client.sendWatch;
  const { state, client, player, config } = f;
  Object.assign(state, { role: 2, rankThree: 0, actions: [], double: true, demotionUnknown: false });
  player.guildId = '1001001001';
  config.tables.GuildTitleCfg = { data: [{ title: 2, maxNum: 0 }, { title: 3, maxNum: 20 }, { title: 4, maxNum: 4 }] };
  for (const row of config.tables.WorldOnlineRwdCfg.data) row.reward = [['汽油', 10]];
  const wire = (name, value) => protocol[name].decode(protocol[name].encode(value).finish());
  client.request = async (name, ...args) => {
    if (name === 'GuildInfoRequest') return { guild: { guildId: player.guildId }, myTitle: state.role };
    if (name === 'GuildMemberRequest') {
      return { titleList: [
        { guildTitle: 3, members: Array.from({ length: state.rankThree }, (_, i) => ({ playerId: String(i + 1), guildTitle: 3 })) },
        { guildTitle: 4, members: [{ playerId: player.playerId, guildTitle: 4 }] },
      ] };
    }
    if (name !== 'GotWorldOnlineRwdRequest') return read(name, ...args);
    assert.equal(state.role, 4);
    state.actions.push({ name });
    if (state.fail === 'unknown') throw Error('模拟领取回执未收到');
    state.num++;
    state.updateTime = Math.floor((Date.now() + client.serverClockOffsetMs) / 1000);
    return wire('GotRewardResponse', { reward: { asset: [{ type: 1, id: '汽油', num: state.double ? 20 : 10 }] } });
  };
  client.sendWatch = async (name, body) => {
    const decoded = wire(name, body);
    state.actions.push({ name, body: decoded });
    if (name === 'GotWorldOnlineRwdRequest') return ordinaryClaim(name);
    if (name === 'ChangeGuildMemberTitleRequest') {
      assert.equal(state.role, 4);
      if (state.demotionUnknown) throw Error('模拟降职回执未收到');
      state.role = decoded.title;
    }
  };
  f.runDouble = (options, availableProtocol = protocol) => runWorldOnlineDoubleReward(client, availableProtocol, config, player, {
    ledger: f.ledger, enabled: () => true, ...options,
  });
  return f;
}
function trialFixture() {
  const player = { level: 37 }, state = { passed: 0, outcomes: [], calls: [], badReply: false, afterUnknown: false };
  const config = { tables: { TrialRaidCfg: { data: [{ raidId: 1, title: '英雄经验副本' }] }, TrialRaidStageCfg: { data: [1, 2, 3].map(n => ({ raidId: 1, stageId: 1000 + n, stageLevel: n, openLevel: 16 })) } } };
  const client = { connected: true, onRead: null, stop() { this.connected = false; }, async request(name, body) {
    await client.onRead?.(name);
    if (name === 'TrialRaidInfoRequest') { if (state.afterUnknown && state.calls.length) throw new Error('战后状态读取失败'); const value = { raid: { raidId: 1, passedStage: state.passed, buySweepTimes: 0, sweepTimes: 0 } }; return protocol.TrialRaidInfoResponse.decode(protocol.TrialRaidInfoResponse.encode(value).finish()); }
    assert.equal(name, 'TrialRaidChallengeRequest'); state.calls.push(body.stageId);
    if (state.outcomes.shift() ?? true) state.passed = body.stageId;
    const reply = { raidId: 1, stageId: state.badReply ? 999 : body.stageId };
    return protocol.TrialRaidChallengeResponse.decode(protocol.TrialRaidChallengeResponse.encode(reply).finish());
  } };
  return { player, state, config, client, run: options => runTrialStages(client, player, config, 1, { wait: async () => {}, ...options }) };
}
try {
  await check('旧设置兼容，新增在线开关默认关闭，原值保留', () => {
    const old = validateSettings(defaultSettings()); delete old.schedule.worldOnlineRewards;
    const loaded = importAutomationSettings({ format: 'crazywaterword-automation', version: 1, settings: old });
    assert.equal(loaded.schedule.worldOnlineRewards, false); delete loaded.schedule.worldOnlineRewards; assert.deepEqual(loaded, old);
  });
  await check('在线奖励只读不领取，逐档计时并确认服务端计数', async () => {
    const f = onlineFixture(); assert.equal((await readWorldOnlineReward(f.client, f.config, f.player)).ready, true); assert.equal(f.state.writes, 0);
    assert.equal((await f.run()).ok, true); assert.equal(f.state.writes, 1); assert.equal((await f.run()).skipped, true);
    f.client.serverClockOffsetMs = 61000; assert.equal((await f.run()).ok, true); assert.equal(f.state.writes, 2);
  });
  await check('时段外、计时未满、档位已满、异常计数均不领取', async () => {
    for (const kind of ['early','late','waiting','full','bad','duplicate']) { const f = onlineFixture(), now = Math.floor(Date.now()/1000);
      if (kind === 'early') f.state.startTime = now + 60;
      if (kind === 'late') f.state.endTime = now - 1;
      if (kind === 'waiting') { f.state.num = 1; f.state.updateTime = now; }
      if (kind === 'full') f.state.num = 3;
      if (kind === 'bad') f.state.num = '-1';
      if (kind === 'duplicate') f.state.duplicate = true;
      assert.equal((await f.run()).skipped, true, kind); assert.equal(f.state.writes, 0);
    }
  });
  await check('在线领取前暂停、时段结束或身份变化都取消', async () => {
    for (const mode of ['paused','ended','identity']) { const f = onlineFixture(); let enabled = true, n = 0;
      f.client.onRead = name => { if (name === 'CounterInfoRequest' && ++n === 2) { if (mode === 'paused') enabled = false; if (mode === 'ended') f.state.endTime = Math.floor(Date.now()/1000)-1; if (mode === 'identity') f.player.playerId = '9007199254740995'; } };
      await f.run({ enabled: () => enabled }); assert.equal(f.state.writes, 0, mode);
    }
  });
  await check('未知在线领取跨重建不重发，后续计数可确认', async () => {
    const f = onlineFixture(); f.state.fail = 'unknown'; assert.equal((await f.run()).pending, true);
    await f.run({ ledger: createUsageLedger('online-qa', { file: f.file }) }); assert.equal(f.state.writes, 1);
    f.state.fail = ''; f.state.num = 1; f.state.updateTime = Math.floor(Date.now()/1000); await f.run();
    assert.equal(Object.values(f.ledger.keyRecords())[0].confirmed, true);
  });
  await check('空结果不报领取成功，明确拒绝才释放领取记录', async () => {
    const f = onlineFixture(); f.state.fail = 'stale'; assert.equal((await f.run()).pending, true); await f.run(); assert.equal(f.state.writes, 1);
    const g = onlineFixture(); g.state.fail = 'reject'; await g.run(); assert.equal(Object.keys(g.ledger.keyRecords()).length, 0); g.state.fail = ''; assert.equal((await g.run()).ok, true);
  });
  await check('并发领取只发送一次，关闭开关不读取或领取', async () => {
    const f = onlineFixture(); await f.run({ enabled: () => false }); assert.equal(f.state.reads, 0);
    await Promise.all([f.run(), f.run()]); assert.equal(f.state.writes, 1);
  });
  await check('在线奖励已接入真实协议的整轮挂机入口', async () => {
    const f=warForgeFixture(), s=defaultSettings(), now=Math.floor(Date.now()/1000); let claimed=0;
    for(const key of Object.keys(s.schedule))s.schedule[key]=key==='worldOnlineRewards';
    Object.assign(s.loop,{world:false,tasks:false,dailies:false,heroes:false});s.dailies.enabled=false;s.resident.rewards=false;
    f.config.tables.WorldOnlineRwdCfg={data:[{stage:1,seconds:1}]};const read=f.client.request;
    f.client.request=async(name,...args)=>name==='CounterInfoRequest'?protocol.CounterInfoResponse.decode(protocol.CounterInfoResponse.encode({counters:[{type:'DAILY_WORLD_ONLINE_RWD',num:claimed,updateTime:now-10}]}).finish()):read(name,...args);
    f.client.sendWatch=async name=>{assert.equal(name,'GotWorldOnlineRwdRequest');claimed++;};
    await runLoop(f.client,protocol,{config:f.config,player:f.player,allowMutate:true,rounds:1,everyMs:0,getSettings:()=>s,isEnabled:key=>key==='worldOnlineRewards',usageLedger:createUsageLedger('loop-qa',{file:path.join(directory,'loop-ledger.json')})});assert.equal(claimed,1);
  });
  await check('奖励加倍默认关闭，老配置补齐暗号，可保存单行自定义暗号', () => {
    const settings = defaultSettings();
    assert.equal(settings.cityWar.rewardDouble, false);
    assert.equal(settings.cityWar.rewardCode, '1');
    delete settings.cityWar.rewardDouble;
    delete settings.cityWar.rewardCode;
    const loaded = importAutomationSettings({ format: 'crazywaterword-automation', version: 1, settings });
    assert.equal(loaded.cityWar.rewardCode, '1');
    assert.equal(loaded.cityWar.rewardDouble, false);
    loaded.cityWar.rewardCode = '  领  ';
    assert.equal(validateSettings(loaded).cityWar.rewardCode, '领');
    loaded.cityWar.rewardCode = '1\n2';
    assert.throws(() => validateSettings(loaded), error => !!error.fields?.['cityWar.rewardCode']);
  });
  await check('两分钟重发跨账本重建保留，升到副盟主再领取并自降 R3，下一档重新等待', async () => {
    const f = doubleRewardFixture(), { state } = f;
    await f.runDouble({ code: '领' });
    assert.equal(state.actions[0].body.channel.type, protocol.ChatChannelType.CHAT_GUILD);
    assert.equal(state.actions[0].body.content.text, '领');
    f.client.serverClockOffsetMs = 118000;
    await f.runDouble({ ledger: createUsageLedger('online-qa', { file: f.file }) });
    assert.equal(state.actions.length, 1);
    f.client.serverClockOffsetMs = 122000;
    await f.runDouble();
    assert.equal(state.actions[1].body.content.text, '1');
    state.role = 4;
    const result = await f.runDouble();
    assert(result.ok);
    assert.match(result.title, /双倍奖励.*自降 R3/);
    assert.deepEqual(state.actions.map(row => row.name), ['SendChatRequest', 'SendChatRequest', 'GotWorldOnlineRwdRequest', 'ChangeGuildMemberTitleRequest']);
    assert.equal(state.role, 3);
    await f.runDouble();
    assert.equal(state.actions.length, 4);
    f.client.serverClockOffsetMs += 61000;
    await f.runDouble();
    assert.equal(state.actions.at(-1).name, 'SendChatRequest');
  });
  await check('剩余时间需留给后续档位，及时普通领取，副盟主仍优先加倍',async()=>{
    const f=doubleRewardFixture(), now=Math.floor(Date.now()/1000), checks=[];
    f.state.endTime=now+290;
    await f.runDouble({scheduler:{defer:(key,at)=>checks.push(at)}});
    assert.equal(f.state.actions[0].name,'SendChatRequest');
    assert(checks[0] <= now+20 && checks[0]>now,'首档须留出后两档180秒和至少90秒缓冲');
    f.client.serverClockOffsetMs=22000;
    const claim=await f.runDouble();
    assert(claim.ok);assert.match(claim.title,/普通领取/);
    assert.deepEqual(f.state.actions.map(a=>a.name),['SendChatRequest','GotWorldOnlineRwdRequest']);
    assert(!Object.keys(f.ledger.keyRecords()).some(key=>key.startsWith('worldOnlineDouble:')));
    const g=doubleRewardFixture();g.state.role=4;g.state.endTime=now+40;
    assert.match((await g.runDouble()).title,/双倍奖励/);
  });
  await check('最后一档普通兜底回执丢失，重启不重发，计数增长后完成核对',async()=>{
    const f=doubleRewardFixture(),now=Math.floor(Date.now()/1000);
    Object.assign(f.state,{startTime:now-1800,endTime:now+45,num:2,updateTime:now-130,fail:'unknown'});
    assert.equal((await f.runDouble()).status,'pending');
    f.ledger=createUsageLedger('online-qa',{file:f.file});
    await f.runDouble(); f.state.num=3;f.state.updateTime=now;await f.runDouble();
    assert.deepEqual(f.state.actions.map(a=>a.name),['GotWorldOnlineRwdRequest']);
    assert(Object.values(f.ledger.keyRecords()).every(r=>r.confirmed));
  });
  await check('R3 满员时只自降 R2，原已任副盟主则直接领取且保留职位', async () => {
    const f = doubleRewardFixture();
    await f.runDouble(); f.state.role = 4; f.state.rankThree = 20;
    assert.match((await f.runDouble()).title, /自降 R2/);
    assert.equal(f.state.actions.at(-1).body.title, 2);
    const appointed = doubleRewardFixture();
    appointed.state.role = 4;
    assert((await appointed.runDouble()).ok);
    assert.deepEqual(appointed.state.actions.map(row => row.name), ['GotWorldOnlineRwdRequest']);
  });
  await check('盟主到点普通领取，接任后清除旧暗号任务，下一档仍按时领取', async () => {
    for (const wasWaiting of [false, true]) {
      const f = doubleRewardFixture(), deadlines = new Map();
      if (wasWaiting) await f.runDouble();
      f.state.role = 5;
      const options = { scheduler: { defer: (key, at) => deadlines.set(key, at) } };
      const leaderProtocol = { GuildMemberTitle: protocol.GuildMemberTitle, GotWorldOnlineRwdRequest: protocol.GotWorldOnlineRwdRequest };
      const result = await f.runDouble(options, leaderProtocol);
      assert.equal(result.ok, true);
      assert.match(result.title, /盟主普通领取/);
      const tickets = Object.entries(f.ledger.keyRecords());
      assert.equal(tickets.length, 1);
      assert(tickets[0][0].startsWith('worldOnline:'));
      assert(tickets[0][1].confirmed);
      assert(!tickets[0][1].details.doubleReward);
      assert.equal(deadlines.get('cityWar.rewardDouble'), f.state.updateTime + 60);
      await f.runDouble(options);
      f.client.serverClockOffsetMs = 61000;
      assert.equal((await f.runDouble(options)).ok, true);
      assert.equal(f.state.role, 5);
      assert.deepEqual(f.state.actions.map(a => a.name), [
        ...(wasWaiting ? ['SendChatRequest'] : []), 'GotWorldOnlineRwdRequest', 'GotWorldOnlineRwdRequest',
      ]);
    }
  });
  await check('副盟主领取回执未知后接任盟主，只按服务器计数核销原档', async () => {
    const f = doubleRewardFixture();
    await f.runDouble();
    f.state.role = 4; f.state.fail = 'unknown';
    assert.equal((await f.runDouble()).status, 'pending');
    const key = Object.keys(f.ledger.keyRecords()).find(k => k.startsWith('worldOnline:'));
    f.state.role = 5; f.state.fail = '';
    await f.runDouble();
    assert.deepEqual(Object.keys(f.ledger.keyRecords()), [key]);
    assert.equal(f.ledger.keyRecords()[key].confirmed, false);
    f.state.num = 1;
    await f.runDouble();
    assert.equal(f.ledger.keyRecords()[key].confirmed, false);
    f.state.updateTime = Math.floor(Date.now() / 1000);
    await f.runDouble();
    assert.equal(f.ledger.keyRecords()[key].confirmed, true);
    assert.deepEqual(f.state.actions.map(a => a.name), ['SendChatRequest', 'GotWorldOnlineRwdRequest']);
  });
  await check('盟主普通领取前职级变化，保留该档供新职级处理', async () => {
    const f = doubleRewardFixture(); f.state.role = 5;
    let checks = 0;
    f.client.onRead = name => { if (name === 'CounterInfoRequest' && ++checks === 2) f.state.role = 2; };
    assert((await f.runDouble()).skipped);
    assert.deepEqual(f.state.actions, []);
    await f.runDouble();
    assert.deepEqual(f.state.actions.map(a => a.name), ['SendChatRequest']);
  });
  await check('副盟主领奖期间接任盟主，结束旧轮换并保留 R5', async () => {
    const f = doubleRewardFixture();
    await f.runDouble();
    f.state.role = 4;
    const read = f.client.request;
    f.client.request = async (name, ...args) => {
      const response = await read(name, ...args);
      if (name === 'GotWorldOnlineRwdRequest') f.state.role = 5;
      return response;
    };
    assert.equal((await f.runDouble()).ok, true);
    assert.equal(f.state.role, 5);
    assert(!Object.keys(f.ledger.keyRecords()).some(key => key.startsWith('worldOnlineDouble:')));
    assert.deepEqual(f.state.actions.map(a => a.name), ['SendChatRequest', 'GotWorldOnlineRwdRequest']);
  });
  await check('暗号明确被拒后，独立任命的副盟主领取时保留职位', async () => {
    const f = doubleRewardFixture(), send = f.client.sendWatch;
    f.client.sendWatch = async (name, body) => {
      if (name === 'SendChatRequest') throw Object.assign(Error('联盟聊天发送被拒'), { request: name, prompt: {} });
      return send(name, body);
    };
    assert.equal((await f.runDouble()).status, 'rejected');
    f.state.role = 4;
    assert((await f.runDouble()).ok);
    assert.deepEqual(f.state.actions.map(row => row.name), ['GotWorldOnlineRwdRequest']);
  });
  await check('领取或自降结果未知时只回读，未确认领取前保留副盟主职位', async () => {
    const f = doubleRewardFixture();
    await f.runDouble();
    f.state.role = 4; f.state.fail = 'unknown';
    assert.equal((await f.runDouble()).status, 'pending');
    await f.runDouble();
    assert.deepEqual(f.state.actions.map(row => row.name), ['SendChatRequest', 'GotWorldOnlineRwdRequest']);
    f.state.num = 1; f.state.updateTime = Math.floor(Date.now() / 1000); f.state.demotionUnknown = true;
    assert.equal((await f.runDouble()).status, 'pending');
    await f.runDouble();
    assert.equal(f.state.actions.length, 3);
    f.state.role = 3;
    assert((await f.runDouble()).ok);
    assert.equal(f.state.actions.length, 3);
  });
  await check('档位未到、开关未开、任命赶在重发前分别不会发送多余暗号', async () => {
    const f = doubleRewardFixture();
    await f.runDouble({ enabled: () => false });
    assert.equal(f.state.reads, 0);
    f.state.startTime += 400;
    await f.runDouble();
    assert.equal(f.state.actions.length, 0);
    f.state.startTime -= 400;
    await f.runDouble();
    f.state.role = 4;
    await f.runDouble();
    assert.equal(f.state.actions.filter(row => row.name === 'SendChatRequest').length, 1);
  });
  await check('整轮挂机在接任盟主后取消待发暗号，只开加倍也能普通领取', async () => {
    const f = warForgeFixture(), settings = defaultSettings();
    for (const key of Object.keys(settings.schedule)) settings.schedule[key] = key === 'worldOnlineRewards';
    Object.assign(settings.loop, { world: false, tasks: false, dailies: false, heroes: false });
    settings.dailies.enabled = settings.resident.rewards = false;
    settings.cityWar.rewardDouble = true;
    f.config.tables.WorldOnlineRwdCfg = { data: [{ stage: 1, seconds: 1, reward: [['汽油', 10]] }] };
    const read = f.client.request;
    let role = 2, claimedAt = 0, promoteOnResend = false, allowedAfterPromotion;
    f.client.request = async (name, ...args) => {
      if (name === 'CounterInfoRequest') return { counters: claimedAt ? [{ type: 'DAILY_WORLD_ONLINE_RWD', num: 1, updateTime: claimedAt }] : [] };
      if (name === 'GuildInfoRequest') return { guild: { guildId: f.player.guildId }, myTitle: role };
      return read(name, ...args);
    };
    const writes = [];
    f.client.sendWatch = async (name, body, { beforeSend } = {}) => {
      if (name === 'SendChatRequest' && promoteOnResend) {
        role = 5;
        f.client.emit('message', { name: 'SCGuildMemberTitleChange', body: { title: role } });
        allowedAfterPromotion = beforeSend?.() ?? true;
        if (!allowedAfterPromotion) throw Object.assign(Error('接任后取消待发暗号'), { notSent: true, request: name });
      }
      writes.push(name);
      if (name === 'GotWorldOnlineRwdRequest') claimedAt = Math.floor((Date.now() + f.client.serverClockOffsetMs) / 1000);
    };
    const ledger = createUsageLedger('loop-double', { file: path.join(directory, 'double-loop.json') });
    const run = () => runLoop(f.client, protocol, { config: f.config, player: f.player, allowMutate: true, rounds: 1, everyMs: 0,
      getSettings: () => settings, isEnabled: () => true, usageLedger: ledger });
    await run();
    assert.deepEqual(writes, ['SendChatRequest']);
    f.client.serverClockOffsetMs = 121000;
    promoteOnResend = true;
    await run();
    assert.equal(role, 5);
    assert.equal(allowedAfterPromotion, false);
    // 职级变化立即唤醒本轮后续检查点，按盟主普通领取，后续轮次不得重领。
    assert.deepEqual(writes, ['SendChatRequest', 'GotWorldOnlineRwdRequest']);
    settings.schedule.worldOnlineRewards = false;
    await run();
    settings.schedule.worldOnlineRewards = true;
    await run();
    assert.deepEqual(writes, ['SendChatRequest', 'GotWorldOnlineRwdRequest']);
  });
  await check('试炼连续通关，以实际进度前进至全通', async () => {
    const f = trialFixture(); const result = await f.run(); assert.equal(result.wins, 3); assert.deepEqual(f.state.calls,[1001,1002,1003]);
  });
  await check('试炼同关连续失败计数，过关后清零', async () => {
    const f = trialFixture(); f.state.outcomes = [false,true,false,false]; const r = await f.run({ maxFailures: 2 });
    assert.equal(r.wins,1); assert.equal(r.failures,2); assert.deepEqual(f.state.calls,[1001,1001,1002,1002]);
  });
  await check('试炼等级门控、异常输入、未知回包不重试', async () => {
    const f = trialFixture(); f.player.level=10; await f.run(); assert.equal(f.state.calls.length,0);
    await assert.rejects(f.run({maxFailures:0}),/失败次数/);
    for(const kind of ['badReply','afterUnknown']) {const g=trialFixture();g.state[kind]=true;await assert.rejects(g.run());assert.equal(g.state.calls.length,1);}
  });
  await check('试炼读状态期间暂停与等待期间停止不再战斗', async () => {
    const f=trialFixture();let enabled=true;f.client.onRead=()=>{enabled=false};await assert.rejects(f.run({enabled:()=>enabled}));assert.equal(f.state.calls.length,0);
    const g=trialFixture(),controller=new AbortController();await assert.rejects(g.run({signal:controller.signal,wait:async()=>controller.abort(new Error('停止'))}));assert.equal(g.state.calls.length,1);
  });
  await check('试炼任务拒绝重复开启、停止后可重新开启', async () => {
    const f=trialFixture(), task=createTrialTask(1);let release;const open=()=>new Promise(r=>{release=r});
    task.start({maxFailures:3},open);assert.throws(()=>task.start({maxFailures:3},open));task.stop();release(f);
    await new Promise(r=>setImmediate(r));assert.equal(task.view().running,false);
    task.start({maxFailures:3},async()=>({...f,wait:async()=>{}}));await new Promise(r=>setTimeout(r,20));assert.equal(task.view().wins,3);
  });
  await check('日志按实际功能分类，未知内容保留系统类别', () => {
    for(const [text,expected] of [['万吨巨轮 · 进度已满','treasure'],['联盟/城战 · 在线奖励','alliance'],['试炼 · 英雄经验副本已通关','trials'],['海面 · 农田播种','production'],['居民订单','events'],['系统连接成功','system']])assert.equal(classifyLog(text),expected);
  });
  await check('内嵌页面语法、旧页面ID和日志弹窗结构完整', async () => {
    const {PAGE}=await import('../src/page.mjs');new vm.Script(PAGE.match(/<script>([\s\S]*)<\/script>/)[1]);
    for(const id of ['tab-heroes','tab-dailies','tab-activities','journal-dialog','logs-open','log-category','resource-tabs'])assert(PAGE.includes('id="'+id+'"'));
    assert(!PAGE.includes('data-tab="heroes"')); assert(PAGE.includes('data-resource-tab="heroes"'));
  });
  await check('未连接也能预览运行安排，旧配置原值不变，不创建游戏连接', async () => {
    fs.writeFileSync(path.join(directory,'accounts.json'),JSON.stringify({version:1,activeId:'qa',accounts:[{id:'qa',label:'离线验证',url:'ws://127.0.0.1:1',login:{},automation:{paused:true,enabled:false}}]}));
    const {createConsole}=await import('../src/server.mjs');const app=createConsole({port:0});await app.listen();
    try {const root='http://127.0.0.1:'+app.server.address().port;
      const result=await fetch(root+'/api/settings/preview',{method:'POST',body:JSON.stringify({category:'runtime'}),headers:{'content-type':'application/json'}});assert.equal(result.status,200);const body=await result.json();assert.match(body.scopeLabel,/运行安排/);assert.equal(body.actions.length,0);assert.equal(app.sessions.get('qa').client,null);
      const no=await fetch(root+'/api/trials/start',{method:'POST',body:JSON.stringify({confirm:true,raidId:1,maxFailures:3})});assert.equal(no.status,400);assert.equal(app.sessions.get('qa').client,null);
      const session=app.sessions.get('qa'), f=trialFixture();session.client=f.client;session.player=f.player;session.paused=false;f.state.outcomes=[false];
      const start=await fetch(root+'/api/trials/start',{method:'POST',body:JSON.stringify({confirm:true,raidId:1,maxFailures:1})});assert.equal(start.status,200);
      await new Promise(r=>setTimeout(r,15));const tasks=await fetch(root+'/api/trials/tasks').then(r=>r.json());assert.equal(tasks['1'].running,false);assert.equal(tasks['1'].failures,1);assert.equal(f.state.calls.length,1);
      await fetch(root+'/api/trials/start',{method:'POST',body:JSON.stringify({confirm:true,raidId:1,maxFailures:10})});
      await fetch(root+'/api/accounts/pause',{method:'POST',body:JSON.stringify({paused:true})});await new Promise(r=>setTimeout(r,15));assert.equal(session.trials.get(1).view().running,false);
    }finally{app.server.closeAllConnections();await app.close();}
  });
} finally {
 const report={at:new Date().toISOString(),kind:'受控数据和真实协议编解码，不操作真实游戏',passed:results.filter(r=>r.passed).length,total:results.length,results};fs.writeFileSync(path.join(directory,'result.json'),JSON.stringify(report,null,2));console.log(`${report.passed}/${report.total} 通过`);console.log(path.join(directory,'result.json'));if(report.passed!==report.total)process.exitCode=1;
}
