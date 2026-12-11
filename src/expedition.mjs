import { createHash } from 'node:crypto';
import { exactAutomationId, automationWireId } from './automation-policy.mjs';
import { waitForChallenge } from './battle-pacing.mjs';
import { toNumber } from './client.mjs';
import { gameplayOpenDay, worldOpenDays } from './extra-rewards.mjs';
import { applyExpeditionLoadout, expeditionRole, expeditionRows as rows, planExpeditionLoadout, readExpeditionLoadout } from './expedition-loadout.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const request = (client, name, body = {}, reply = name + 'Response') => client.request(name + 'Request', body, reply);
const now = client => Math.floor((Date.now() + (client.serverClockOffsetMs ?? 0)) / 1000);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sorted = ids => [...ids].sort();
const nameOf = row => row.dungeonName.replace('{0}', row.dungeonParam ?? '');
const positive = n => Number.isSafeInteger(n) && n > 0;
const nonnegative = n => Number.isSafeInteger(n) && n >= 0;
const roleOrder = { front: 0, attack: 1, support: 2 };
const scopeFor = player => 'expedition:' + (exactAutomationId(player.worldId) ?? '0') + ':' + (exactAutomationId(player.playerId) ?? '0') + ':';
const stageRows = (config, id) => rows(config, 'ExpeditionStageCfg').filter(stage => stage.raidId === id).sort((a, b) => a.stageId - b.stageId);
const rosterIds = info => sorted(info.hero.map(hero => hero.heroId));

function readInfo(client) {
  return request(client, 'ExpeditionInfo').then(info => {
    if (!nonnegative(info?.raidId) || !nonnegative(info.passedStage ?? 0) || !nonnegative(info.endTime ?? 0)
      || !Array.isArray(info.hero) || !Array.isArray(info.stageBuff) || !Array.isArray(info.buff) || !Array.isArray(info.passedRaid)
      || new Set(info.hero.map(hero => hero.heroId)).size !== info.hero.length
      || info.hero.some(hero => typeof hero.heroId !== 'string' || !hero.heroId || hero.hp == null || !nonnegative(toNumber(hero.hp)))) {
      throw Error('远征状态未完整同步');
    }
    return { ...info, passedStage: info.passedStage ?? 0, endTime: info.endTime ?? 0 };
  });
}

function gate(client, config, player) {
  const level = rows(config, 'ModuleOpenCfg').find(row => row.moduleId === '远征')?.playerLevel;
  if (!positive(level)) return '远征开放配置尚未同步';
  if (!positive(player?.level) || player.level < level) return '角色达到 ' + level + ' 级后开放';
  const openDay = gameplayOpenDay(config, player, '远征');
  const day = worldOpenDays(player, now(client));
  if (openDay > 1 && day === null) return '开服天数尚未同步';
  return openDay > 1 && day < openDay ? '本赛季开服第 ' + openDay + ' 天开放' : '';
}

function formationRecord(formation) {
  const heroPositions = [...(formation?.heroPositions ?? [])].map(({ heroId, pos }) => ({ heroId, pos: { x: pos?.x, y: pos?.y } }))
    .sort((a, b) => a.heroId.localeCompare(b.heroId));
  return { presetId: formation?.presetId || 1, heroPositions, petUid: exactAutomationId(formation?.petUid) };
}

function describeHero(hero, byHero, hpById, hpAttr) {
  const cfg = byHero.get(hero.heroId);
  const maxHp = toNumber(hero.attributes?.find(attr => attr.attr === hpAttr)?.value ?? 0);
  const hp = hpById.get(hero.heroId);
  return { heroId: hero.heroId, name: hero.showName || cfg?.name || hero.heroId, career: cfg?.career ?? '',
    faction: cfg?.faction ?? '', feature: cfg?.featureDesc ?? '', quality: cfg?.qualityIndex ?? 0, star: hero.star ?? 0,
    power: toNumber(hero.power ?? 0), level: hero.level ?? 0, exclusiveLevel: hero.exclusive?.level ?? 0,
    hp: hp ?? null, hpRatio: hp == null || maxHp <= 0 ? null : Math.min(1, hp / maxHp) };
}

function nextRaid(config, player, roster, info, isContinuing) {
  const raids = [...rows(config, 'ExpeditionRaidCfg')].sort((a, b) => a.raidId - b.raidId);
  const current = raids.find(raid => raid.raidId === info.raidId);
  if (isContinuing) return current;
  const highest = Math.max(0, ...info.passedRaid);
  const next = raids.find(raid => raid.raidId > highest);
  if (!next || player.level < next.unlockLv) return null;
  if (!highest) return next;
  const [count, star] = next.oraRequir ?? [];
  return positive(count) && nonnegative(star) && roster.filter(h => h.quality >= 3 && h.star >= star).length >= count ? next : null;
}

function getTeam(roster, config, player, info, enemy, failedTeams) {
  const capacity = Math.max(0, ...rows(config, 'FormationHeroNumCfg').filter(row => player.mainlineStage > row.mainlineStage).map(row => row.heroNum));
  if (!capacity) throw Error('未能确认远征上阵人数');
  const prior = formationRecord(info.formation);
  const preset = rows(config, 'FormationTypePositionCfg').filter(row => row.id === prior.presetId);
  const spaces = (preset.length >= capacity ? preset : rows(config, 'FormationTypePositionCfg').filter(row => row.id === 1))
    .map(row => ({ x: row.position[0], y: row.position[1] })).sort((a, b) => b.x - a.x || a.y - b.y);
  if (spaces.length < capacity) throw Error('未能确认合法远征站位');
  const presetId = preset.length >= capacity ? prior.presetId : 1;
  const score = hero => hero.power * (0.45 + 0.55 * (hero.hpRatio ?? 1));
  const alive = roster.filter(hero => hero.hp > 0).sort((a, b) => score(b) - score(a) || a.heroId.localeCompare(b.heroId));
  let team = [];
  const reasons = [];
  if (capacity >= 3 && alive.length > capacity) {
    const minimum = score(alive[capacity - 1]) * 0.65;
    for (const [role, label] of [['front', '保留承伤位'], ['support', '保留治疗或护盾位']]) {
      const member = alive.find(hero => expeditionRole(hero) === role && score(hero) >= minimum);
      if (member) { team.push(member); reasons.push(label); }
    }
  }
  for (const hero of alive) {
    if (team.length === capacity) break;
    if (!team.includes(hero)) team.push(hero);
  }
  const teamSignature = heroes => sorted(heroes.map(hero => hero.heroId)).join('|');
  if (failedTeams.has(teamSignature(team))) {
    const alternatives = [];
    for (const previous of team) {
      for (const substitute of alive.filter(hero => !team.includes(hero))) {
        const next = team.map(hero => hero === previous ? substitute : hero);
        if (failedTeams.has(teamSignature(next))) continue;
        const role = expeditionRole(previous);
        const coverage = role === 'attack' || next.some(hero => expeditionRole(hero) === role);
        alternatives.push({ team: next, score: score(substitute) - score(previous) - (coverage ? 0 : score(previous)) });
      }
    }
    const retry = alternatives.sort((a, b) => b.score - a.score)[0];
    if (!retry) return null;
    team = retry.team;
    reasons.push('本关已确认战败，改用另一套首发');
  }
  team.sort((a, b) => roleOrder[expeditionRole(a)] - roleOrder[expeditionRole(b)] || score(b) - score(a));
  const sameTeam = same(sorted(team.map(h => h.heroId)), sorted(prior.heroPositions.map(h => h.heroId)));
  const nativeSeats = spaces.map(pos => JSON.stringify(pos));
  const preserveSeats = sameTeam && prior.presetId === presetId
    && new Set(prior.heroPositions.map(h => JSON.stringify(h.pos))).size === team.length
    && prior.heroPositions.every(h => nativeSeats.includes(JSON.stringify(h.pos)));
  // Align the frontline with the densest visible enemy lane when a new team is placed.
  if (!preserveSeats && enemy?.defendHeroPosList?.length) {
    const lanes = enemy.defendHeroPosList.map(pos => Number(pos.split(',')[1])).filter(Number.isFinite);
    const y = lanes.length ? lanes.reduce((a, b) => a + b, 0) / lanes.length : 3;
    spaces.sort((a, b) => b.x - a.x || Math.abs(a.y - y) - Math.abs(b.y - y) || a.y - b.y);
  }
  const heroPositions = preserveSeats ? prior.heroPositions : team.map((hero, i) => ({ heroId: hero.heroId, pos: spaces[i] }));
  return { team, reasons, formation: formationRecord({ presetId, heroPositions, petUid: prior.petUid }) };
}

function buffOptions(config, info, heroes) {
  const buffs = new Map(rows(config, 'ExpeditionBuffsCfg').map(row => [row.buffId, row]));
  const alive = heroes.filter(h => h.hp > 0);
  const dead = heroes.filter(h => h.hp === 0);
  const injured = alive.filter(h => h.hpRatio != null && h.hpRatio < 0.8).length;
  const needsFront = !alive.some(h => expeditionRole(h) === 'front');
  return info.stageBuff.map(id => {
    const row = buffs.get(id);
    const name = row ? row.buffName.replace('{0}', row.buffNameParam || '').trim() : '增益 ' + id;
    if (!row) return { id, name, score: null };
    let score = null;
    if (row.buffName === '恢复生命') score = injured * 12 + (alive.some(h => h.hpRatio > 0 && h.hpRatio < 0.4) ? 14 : 0);
    else if (row.buffName === '复活英雄') score = dead.length ? 28 + (needsFront && dead.some(h => expeditionRole(h) === 'front') ? 20 / dead.length : 0) : 0;
    else if (row.type === '叠加') {
      const eligible = alive.filter(h => (!row.career || h.career === row.career) && (!row.faction || h.faction === row.faction));
      score = eligible.length * 3 + (/攻击|法强|生命|减伤/.test(name) ? 5 : 0);
      if (row.maxLayer > 0 && (info.buff.find(b => b.buffId === id)?.num ?? 0) >= row.maxLayer) score = 0;
    }
    return { id, name, score };
  });
}

function recordsFor(ledger, player) {
  const entries = Object.entries(ledger.keyRecords()).filter(([key]) => key.startsWith(scopeFor(player)));
  return { pending: entries.find(([, record]) => !record.confirmed), revision: entries.at(-1)?.[1]?.id ?? null,
    losses: entries.map(([, record]) => record.details).filter(action => action?.outcome === 'lost') };
}

function resultOf(action, info, time) {
  if (action.type === 'start') {
    if (info.endTime > time && info.hero.length && info.raidId === action.raidId && same(rosterIds(info), sorted(action.heroIds))) return 'started';
    if (info.endTime > time && info.endTime !== action.beforeEndTime && info.hero.length) return 'changed';
    if (positive(action.requestedAt) && time >= action.requestedAt + 48 * 3600) return 'expired';
    return null;
  }
  if (action.endTime !== info.endTime || action.raidId !== info.raidId) {
    return action.endTime > 0 && time >= action.endTime ? 'expired' : null;
  }
  if (action.type === 'buff') {
    if (info.passedStage > action.passedStage) return 'changed';
    return info.passedStage === action.passedStage && info.stageBuff.length === 0 ? 'buff' : null;
  }
  if (info.passedStage > action.stageId) return 'changed';
  if (info.passedStage === action.stageId) return 'won';
  return action.ackStage === action.passedStage && info.passedStage === action.passedStage ? 'lost' : null;
}

async function survey(client, config, player, { ledger, hpAttr, enhanceAttr }, includePlan = true) {
  const reason = gate(client, config, player);
  if (reason) return { view: { mode: 'locked', reason } };
  const info = await readInfo(client);
  const records = recordsFor(ledger, player);
  const pending = records.pending;
  const time = now(client);
  const knownStages = stageRows(config, info.raidId);
  const complete = Boolean(knownStages.length && knownStages.at(-1).stageId === info.passedStage);
  const continuing = info.raidId > 0 && (info.endTime > time || complete && !info.gotFinal);
  const passed = continuing ? knownStages.findIndex(stage => stage.stageId === info.passedStage) + 1 : 0;
  const current = continuing && !complete ? knownStages[passed] : null;
  const view = { mode: 'blocked', raidId: info.raidId, endTime: continuing ? info.endTime : 0, passed,
    total: knownStages.length, raidName: rows(config, 'ExpeditionRaidCfg').find(row => row.raidId === info.raidId)?.dungeonName || '' };
  if (pending) {
    view.mode = 'pending';
    view.reason = '上次远征操作待核对';
    return { view, info, pending };
  }
  if (continuing && info.raidId && (!knownStages.length || info.passedStage && !passed)) {
    view.reason = '远征关卡配置与服务端进度不一致';
    return { view, info };
  }
  const raw = (await request(client, 'AllHero'))?.heroes;
  if (!Array.isArray(raw)) throw Error('无法读取英雄名单');
  const byHero = new Map(rows(config, 'HeroCfg').map(row => [row.id, row]));
  const hpById = new Map(info.hero.map(hero => [hero.heroId, toNumber(hero.hp)]));
  const owned = raw.filter(hero => byHero.has(hero.heroId)).map(hero => describeHero(hero, byHero, hpById, hpAttr))
    .sort((a, b) => b.power - a.power || a.heroId.localeCompare(b.heroId));
  const raid = nextRaid(config, player, owned, info, continuing);
  if (!raid) {
    view.reason = '没有已解锁的新远征副本，请查看游戏内副本条件';
    return { view, info };
  }
  view.raidId = raid.raidId;
  view.raidName = nameOf(raid);
  view.total = stageRows(config, raid.raidId).length;
  view.heroes = owned.filter(h => continuing && hpById.has(h.heroId));
  const signature = hash([records.revision, raid.raidId, info.raidId, info.endTime, info.passedStage, info.stageFormId,
    info.hero.map(h => [h.heroId, toNumber(h.hp)]).sort(), info.stageBuff, info.buff, formationRecord(info.formation)]);
  if (complete && continuing) {
    view.mode = 'complete';
    view.reason = info.gotFinal ? '已通关，本期奖励已领取' : '已通关，请在游戏内领取通关奖励';
    return { view, info };
  }
  if (!continuing || info.hero.length === 0) {
    view.mode = 'select';
    view.candidates = owned.map(({ heroId, name, power, career, level }) => ({ heroId, name, power, career, level }));
    view.heroCount = raid.heroCount;
    view.suggested = owned.slice(0, raid.heroCount).map(hero => hero.heroId);
    view.version = signature;
    return { view, info };
  }
  if (info.stageBuff.length) {
    view.mode = 'buff';
    view.buffs = buffOptions(config, info, view.heroes);
    view.suggestedBuff = [...view.buffs].filter(row => row.score != null).sort((a, b) => b.score - a.score)[0]?.id ?? null;
    view.version = signature;
    return { view, info };
  }
  if (!current || view.heroes.length !== info.hero.length || !view.heroes.some(hero => hero.hp > 0)) {
    view.reason = '可出战英雄或当前关卡未确认，请查看游戏内远征';
    return { view, info };
  }
  view.mode = 'challenge';
  view.stageId = current.stageId;
  view.stage = passed + 1;
  view.difficulty = current.difficulty;
  view.enemyPower = toNumber(info.stagePower ?? 0);
  const enemy = rows(config, 'ExpeditionDefendHeroCfg').find(row => row.defendHeroId === info.stageFormId);
  view.enemy = [...(enemy?.defendHeroList ?? []), enemy?.boss].filter(Boolean).map(id => byHero.get(id)?.name || id);
  if (!includePlan) return { view, info };
  const failedTeams = new Set(records.losses.filter(action => action.raidId === info.raidId && action.endTime === info.endTime
    && action.stageId === current.stageId && action.stageFormId === info.stageFormId).map(action => action.team));
  const candidate = getTeam(view.heroes, config, player, info, enemy, failedTeams);
  if (!candidate) {
    view.mode = 'blocked';
    view.reason = '当前没有可替换的上阵组合，请手动调整后再查看';
    return { view, info };
  }
  const { team, reasons, formation } = candidate;
  const chipDay = gameplayOpenDay(config, player, '芯片');
  const chipOpen = chipDay > 0 && worldOpenDays(player, time) >= chipDay;
  let items, loadoutNote;
  try { items = await readExpeditionLoadout(client, config, raw, player, chipOpen, enhanceAttr); }
  catch (error) { loadoutNote = error.message + '。本次预案仅调整阵容。'; }
  const changes = items ? planExpeditionLoadout(config, items, team, rosterIds(info)) : [];
  view.plan = {
    lineup: formation.heroPositions.map(({ heroId, pos }) => ({ heroId, name: byHero.get(heroId)?.name ?? heroId, ...pos })),
    moves: changes.map(({ heroId, item, previous }) => ({ name: item.name, kind: item.kind, hero: byHero.get(heroId)?.name ?? heroId,
      from: item.owner ? byHero.get(item.owner)?.name ?? item.owner : '仓库', previous: previous?.name })),
    reasons, loadoutNote,
  };
  view.version = hash([signature, team, formation, changes]);
  return { view, info, formation, changes };
}

export async function readExpedition(client, config, player, options) {
  return (await survey(client, config, player, options)).view;
}

async function checkedAction(client, player, options, version, action, body) {
  const { ledger, ready } = options;
  const key = scopeFor(player) + version;
  const name = { start: 'ExpeditionChooseRaid', challenge: 'ExpeditionChallenge', buff: 'ExpeditionChooseBuff' }[action.type];
  await ready();
  const ticket = ledger.reserve({}, {}, {}, { uniqueKey: key, details: action });
  try {
    await ready();
    const reply = await request(client, name, body, action.type === 'start' ? 'ExpeditionInfoResponse' : undefined);
    if (action.type === 'challenge' && reply?.raidId === action.raidId
      && [action.stageId, action.passedStage].includes(reply.stageId)) {
      action.ackStage = reply.stageId;
      ledger.updateKeyDetails(key, action);
    }
  } catch (error) {
    if (error.notSent || error.prompt && error.request === name + 'Request') {
      ledger.cancel(ticket);
      throw error;
    }
  }
  try {
    const info = await readInfo(client);
    const outcome = resultOf(action, info, now(client));
    if (outcome) { ledger.resolveKey(key, true, { ...action, outcome }); return { outcome, info }; }
  } catch { /* The persistent operation remains open until a subsequent status read. */ }
  return { outcome: 'pending' };
}

export async function runExpeditionStep(client, config, player, { ledger, hpAttr = 1, enhanceAttr, enabled, action, version, heroIds, buffId, report = () => {} }) {
  const ready = async () => {
    while (client.heldByRead?.()) await client.readGate;
    if (!enabled()) throw Object.assign(Error('账号已暂停或连接已变化'), { notSent: true });
  };
  const options = { ledger, hpAttr, enhanceAttr, ready };
  await ready();
  const state = await survey(client, config, player, options, action === 'challenge');
  const { view, info, pending } = state;
  const reload = () => readExpedition(client, config, player, options);
  if (pending) {
    if (action !== 'reconcile') throw Error('上次远征操作待核对，请先核对结果');
    const [key, record] = pending;
    const outcome = resultOf(record.details, info, now(client));
    if (outcome) {
      ledger.resolveKey(key, true, { ...record.details, outcome });
      return { message: '已核对上次远征操作', view: await reload() };
    }
    return { message: '服务端结果仍在待确认，保留本次记录', view };
  }
  if (action !== view.mode && !(action === 'start' && view.mode === 'select')) throw Error(view.reason || '远征阶段已变化，请刷新');
  if (typeof version !== 'string' || view.version !== version) throw Error('远征状态或方案已变化，请刷新');
  if (action === 'start') {
    const ids = new Set(view.candidates.map(hero => hero.heroId));
    if (!Array.isArray(heroIds) || heroIds.length !== view.heroCount || new Set(heroIds).size !== view.heroCount || !heroIds.every(id => ids.has(id))) {
      throw Error('请选满 ' + view.heroCount + ' 名已拥有的远征英雄');
    }
    const result = await checkedAction(client, player, options, version, { type: 'start', raidId: view.raidId, heroIds, beforeEndTime: info.endTime, requestedAt: now(client) },
      { raidId: view.raidId, heroId: heroIds });
    const message = { started: '远征名单已确认', changed: '服务端远征名单已变化', expired: '远征已换期' }[result.outcome] ?? '远征名单提交结果待核对';
    return { message, view: await reload() };
  }
  const context = { raidId: info.raidId, endTime: info.endTime, passedStage: info.passedStage };
  if (action === 'buff') {
    if (!view.buffs.some(row => row.id === buffId)) throw Error('该增益已不在待选列表');
    const result = await checkedAction(client, player, options, version, { ...context, type: 'buff', buffId }, { raidId: info.raidId, buffId });
    const message = { buff: '增益已确认', changed: '服务端已推进至后续关卡', expired: '远征已换期' }[result.outcome] ?? '增益选择结果待核对';
    return { message, view: await reload() };
  }
  const assertCurrent = async () => {
    const current = await readInfo(client);
    if (current.raidId !== info.raidId || current.endTime !== info.endTime || now(client) >= current.endTime
      || current.passedStage !== info.passedStage || current.stageFormId !== info.stageFormId || current.stageBuff.length
      || !same(rosterIds(current), rosterIds(info))) throw Error('远征关卡、期次或名单已变化，请刷新');
    return current;
  };
  await applyExpeditionLoadout(client, state.changes, { ready, enabled, report });
  let current = await assertCurrent();
  if (!same(formationRecord(current.formation), state.formation)) {
    await ready();
    const { petUid, ...formation } = state.formation;
    const reply = await request(client, 'ExpeditionSaveFormation', { raidId: info.raidId,
      formation: { ...formation, ...(petUid ? { petUid: automationWireId(petUid) } : {}) } });
    if (!reply?.formation || !same(formationRecord(reply.formation), state.formation)) throw Error('远征阵容保存结果未确认');
    current = await assertCurrent();
  }
  if (!same(formationRecord(current.formation), state.formation)) throw Error('远征回读阵容与预案不同，请刷新');
  await waitForChallenge(client, { beforeSend: ready });
  current = await assertCurrent();
  if (!same(formationRecord(current.formation), state.formation)
    || current.hero.filter(h => toNumber(h.hp) > 0).filter(h => state.formation.heroPositions.some(p => p.heroId === h.heroId)).length !== state.formation.heroPositions.length) {
    throw Error('远征阵容或存活名单已变化，请刷新');
  }
  const battle = await checkedAction(client, player, options, version, { ...context, type: 'challenge', stageId: view.stageId,
      stageFormId: info.stageFormId, team: sorted(state.formation.heroPositions.map(hero => hero.heroId)).join('|') },
    { raidId: info.raidId, stageId: view.stageId });
  if (battle.outcome === 'lost') return { message: '本关战败，已回读状态。请查看下一份方案。', view: await reload() };
  if (battle.outcome !== 'won') {
    const message = { changed: '服务端已推进至后续关卡', expired: '远征已换期' }[battle.outcome] ?? '本关结果待核对';
    return { message, view: await reload() };
  }
  const deaths = new Set(info.hero.filter(h => toNumber(h.hp) > 0).map(h => h.heroId));
  for (const hero of battle.info.hero) if (toNumber(hero.hp) > 0) deaths.delete(hero.heroId);
  let message = '第 ' + view.stage + ' 关已通过' + (deaths.size ? '，本关后 ' + deaths.size + ' 名英雄未存活' : '');
  const after = await survey(client, config, player, options, false);
  if (enabled() && after.view.mode === 'buff' && after.view.suggestedBuff && after.info.raidId === info.raidId
    && after.info.endTime === info.endTime && after.info.passedStage === view.stageId) {
    const selected = after.view.suggestedBuff;
    const result = await checkedAction(client, player, options, after.view.version,
      { type: 'buff', raidId: info.raidId, endTime: info.endTime, passedStage: view.stageId, buffId: selected },
      { raidId: info.raidId, buffId: selected });
    message += result.outcome === 'buff' ? '，已选 ' + after.view.buffs.find(row => row.id === selected).name : '，增益结果待核对';
  }
  return { message, view: await reload() };
}
