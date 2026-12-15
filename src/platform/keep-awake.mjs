import { spawn as launch } from 'node:child_process';

// One assertion per process. -w releases it even if the console exits unexpectedly.
export function createSleepGuard({ platform = process.platform, spawn = launch } = {}) {
  const active = new Set();
  let current;
  return function holdAwake(log = () => {}) {
    if (platform !== 'darwin') return () => {};
    const holder = { log };
    active.add(holder);
    const notify = (level, text) => { for (const entry of active) entry.log(level, text); };
    if (!current) {
      try {
        const child = spawn('/usr/bin/caffeinate', ['-i', '-s', '-w', String(process.pid)], { stdio: 'ignore' });
        current = child;
        child.once('spawn', () => {
          if (current === child) notify('info', '挂机期间已启用 macOS 防自动休眠，允许显示器熄灭');
        });
        const failed = () => {
          if (current !== child) return;
          current = null;
          notify('warn', 'macOS 防自动休眠进程未运行，系统休眠时会中断挂机');
        };
        child.once('error', failed);
        child.once('exit', failed);
        child.unref?.();
      } catch (error) {
        notify('warn', '无法启用 macOS 防自动休眠 · ' + error.message);
      }
    }
    return () => {
      if (!active.delete(holder) || active.size || !current) return;
      const child = current;
      current = null;
      child.kill();
    };
  };
}
