import type { ChildProcess } from 'node:child_process';

/**
 * Reports child processes started on this thread, so a worker's ffmpeg processes can be killed by
 * the main thread even when the app exits abruptly (a worker gets no chance to clean up then).
 */
let hook: ((pid: number, alive: boolean) => void) | undefined;

export function onChildProcess(fn: (pid: number, alive: boolean) => void): void {
  hook = fn;
}

export function trackChild(proc: ChildProcess): void {
  const pid = proc.pid;
  if (!pid || !hook) return;
  hook(pid, true);
  proc.once('exit', () => hook?.(pid, false));
}
