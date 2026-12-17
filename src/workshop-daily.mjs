// 公告没有给出任务 ID。配置和当期服务端任务必须同时、唯一地指向 20 体力。
export function workshopDaily(daily, config) {
  const rows = config?.tables?.DailyTaskCfg?.data;
  if (!Array.isArray(rows) || !Array.isArray(daily?.dailyTask)) return null;
  const candidates = rows.filter(row => {
    const text = [row?.type, row?.moduleId, row?.desc].join(' ');
    return /工坊/.test(text) && /消耗/.test(text) && /体力/.test(text);
  });
  if (candidates.length !== 1) return null;
  const id = candidates[0].taskId;
  if (!Number.isSafeInteger(id) || id <= 0 || rows.filter(row => row?.taskId === id).length !== 1) return null;
  const matches = daily.dailyTask.filter(task => task?.id === id);
  const task = matches[0];
  if (matches.length !== 1 || task.targetProgress !== 20 || !Number.isSafeInteger(task.progress) || task.progress < 0) return null;
  return { id, progress: task.progress, target: task.targetProgress, claimed: task.rewardClaimed === true };
}
