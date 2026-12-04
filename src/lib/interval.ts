const UNIT_MS: Record<string, number> = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

export function parseEvery(value: string): number {
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(value.trim());
  if (!match) {
    throw new Error(`Invalid interval: ${value}`);
  }
  const amount = Number(match[1]);
  const unit = match[2];
  if (!Number.isFinite(amount) || amount <= 0 || unit == null) {
    throw new Error(`Invalid interval: ${value}`);
  }
  return amount * UNIT_MS[unit];
}

export function backoffDelayMs(
  failedAttempt: number,
  baseMs: number,
  capMs = 60_000
): number {
  const multiplier = 2 ** Math.max(0, failedAttempt - 1);
  return Math.min(capMs, baseMs * multiplier);
}
