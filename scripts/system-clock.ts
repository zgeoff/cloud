export interface ScriptClock {
  readonly now: () => number;
  readonly sleep: (durationMs: number) => Promise<void>;
}

export const systemClock: ScriptClock = {
  now: () => Date.now(),
  sleep: (durationMs) => Bun.sleep(durationMs),
};
