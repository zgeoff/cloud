// rounds up, so a wait over a limit never prints as equal to the limit it broke
export function formatWaitSeconds(durationMs: number): string {
  return `${(Math.ceil(durationMs / 100) / 10).toFixed(1)} s`;
}
