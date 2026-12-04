export const FAILING_STREAK = 3;

export const FAILING_BADGE = "This page is failing";

export function nextFailureStreak(current: number, ok: boolean): number {
  if (ok) return 0;
  return Math.max(0, current) + 1;
}

export function pageIsFailing(consecutiveFailures: number): boolean {
  return consecutiveFailures >= FAILING_STREAK;
}

export function failingBadge(consecutiveFailures: number): string | null {
  return pageIsFailing(consecutiveFailures) ? FAILING_BADGE : null;
}
