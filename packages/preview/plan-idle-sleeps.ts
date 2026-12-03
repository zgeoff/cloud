import type { ImpActivity } from './plan-slot-evictions.ts';

export function planIdleSleeps(imps: readonly ImpActivity[], idleMs: number, now: Date): string[] {
  // impd counts a request through its wake proxy as use, and an imp's creation as its first
  return imps
    .filter((imp) => imp.state === 'running' && now.getTime() - imp.lastUsedAt.getTime() >= idleMs)
    .map((imp) => imp.name);
}
