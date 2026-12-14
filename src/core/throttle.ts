export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function humanDelay(minMs: number, maxMs: number): Promise<void> {
  const lo = Math.min(minMs, maxMs);
  const hi = Math.max(minMs, maxMs);
  return sleep(lo + Math.random() * (hi - lo));
}
