import { AsyncLocalStorage } from 'node:async_hooks';

// Per queued task, not per socket: a player's explicit single action on the same
// account must not inherit a concurrent background task's spending policy.
const automation = new AsyncLocalStorage();
const themes = new Map([
  ['HeroStarUpRequest', '英雄培养'],
  ['ActivateAntiqueRequest', '藏品培养'],
  ['AntiqueStarUpRequest', '藏品培养'],
  ['AntiqueSuitLevelUpRequest', '藏品培养'],
  ['PetLevelUpRequest', '海兽培养'],
  ['PetBreedRequest', '海兽培养'],
  ['MakeEquipRequest', '装备锻造'],
  ['SpeedMakeEquipRequest', '装备锻造'],
  ['FinishGuildOrderRequest', '种田发育'],
  ['FarmSpeedUpRequest', '种田发育'],
  ['FinishWorkerOrderRequest', '基地订单'],
  ['FillCargoShipRequest', '基地订单'],
  ['DrawShipRewardRequest', '基地订单'],
  ['SpeedUpFactoryProduceRequest', '基地订单'],
  ['SpeedUpFleetRequest', '城战杀敌'],
  ['SpeedUpRepairRequest', '城战杀敌']
]);

export function withAutomaticTasks(client, getSettings, work) {
  return automation.run({ client, getSettings }, work);
}

// Allow exactly this checked request and payload. Reads, callbacks and other
// actions in the same async chain never receive a blanket spending exemption.
export function withReviewedMilitaryStep(client, step, work) {
  const scope = automation.getStore();
  if (scope?.client !== client) return work();
  return automation.run({ ...scope, reviewed: step }, work);
}

export function militaryHold(client, request, body) {
  const scope = automation.getStore();
  if (!scope || scope.client !== client) return null;
  if (scope.reviewed && scope.reviewed.request === request && scope.reviewed.body === body) return null;
  const theme = request === 'RecruitStartRequest' ? '英雄培养' : themes.get(request);
  if (!theme) return null;
  if (request === 'RecruitStartRequest' && (body?.way === 1 || body?.way === 5)) return null;
  // Advertisements pay no items or diamonds. Farm uses param; the other
  // timed jobs use speedUp. Unspecified speed-up type defaults to diamonds.
  if (request === 'FarmSpeedUpRequest' && body?.param?.type === 3) return null;
  if (
    ['SpeedMakeEquipRequest', 'SpeedUpFactoryProduceRequest', 'SpeedUpRepairRequest'].includes(request) &&
    body?.speedUp?.type === 3
  )
    return null;
  return scope.getSettings()?.military?.enabled ? theme : null;
}

export function assertMilitarySpendAllowed(client, request, body) {
  const theme = militaryHold(client, request, body);
  if (theme)
    throw Object.assign(new Error('已为军备「' + theme + '」保留，由当日目标统一执行'), {
      code: 'AUTOMATION_SKIP',
      notSent: true,
      request
    });
}
