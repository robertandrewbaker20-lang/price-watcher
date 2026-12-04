const DAY_MS = 24 * 60 * 60 * 1000;
const USUAL_BAND = 0.05;
const WAS_NEAR = 0.95;
const SHORT_HISTORY_DAYS = 30;
const LONG_HISTORY_DAYS = 90;

export const DEAL_LABELS = [
  "Lowest in 90 days",
  "Lowest in 30 days",
  "Lower than usual",
  "About the usual price",
  "Higher than usual",
  "Not enough history yet",
] as const;

export type DealLabel = (typeof DEAL_LABELS)[number];

export type WasPriceFlag = "Was-price looks inflated" | "Not enough history yet";

export type DealPoint = {
  price: number | null;
  checkedAt: number;
};

export type DealAssessment = {
  low30: number | null;
  low90: number | null;
  typical: number | null;
  lowestIn30: boolean;
  lowestIn90: boolean;
  historyDays: number;
  label: DealLabel | null;
  wasPriceFlag: WasPriceFlag | null;
};

function pricedAtOrBefore(points: DealPoint[], now: number): DealPoint[] {
  return points.filter((point) => {
    if (point.price == null || !Number.isFinite(point.price) || point.price <= 0) {
      return false;
    }
    return point.checkedAt <= now;
  });
}

function pricesInWindow(points: DealPoint[], now: number, days: number): number[] {
  const start = now - days * DAY_MS;
  const prices: number[] = [];
  for (const point of pricedAtOrBefore(points, now)) {
    if (point.checkedAt < start) continue;
    prices.push(point.price as number);
  }
  return prices;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? null;
  const left = sorted[mid - 1];
  const right = sorted[mid];
  if (left == null || right == null) return null;
  return (left + right) / 2;
}

function usualLabel(current: number, typical: number): DealLabel {
  const ratio = current / typical;
  if (ratio > 1 + USUAL_BAND) return "Higher than usual";
  if (ratio < 1 - USUAL_BAND) return "Lower than usual";
  return "About the usual price";
}

export function assessDeal(input: {
  points: DealPoint[];
  currentPrice: number | null;
  wasPrice: number | null;
  now: number;
}): DealAssessment {
  const usable = pricedAtOrBefore(input.points, input.now);
  const oldest = usable.reduce<number | null>((min, point) => {
    if (min == null || point.checkedAt < min) return point.checkedAt;
    return min;
  }, null);
  const historyDays = oldest == null ? 0 : (input.now - oldest) / DAY_MS;
  const prices30 = pricesInWindow(input.points, input.now, SHORT_HISTORY_DAYS);
  const prices90 = pricesInWindow(input.points, input.now, LONG_HISTORY_DAYS);
  const low30 = prices30.length > 0 ? Math.min(...prices30) : null;
  const low90 = prices90.length > 0 ? Math.min(...prices90) : null;
  const typical = median(prices90);
  const current = input.currentPrice;
  const currentOk = current != null && Number.isFinite(current) && current > 0;

  const lowestIn30 =
    currentOk && historyDays >= SHORT_HISTORY_DAYS && low30 != null && current <= low30;
  const lowestIn90 =
    currentOk && historyDays >= LONG_HISTORY_DAYS && low90 != null && current <= low90;
  const dipped30 = lowestIn30 && prices30.some((price) => price > current);
  const dipped90 = lowestIn90 && prices90.some((price) => price > current);

  let label: DealLabel | null = null;
  if (!currentOk) {
    label = null;
  } else if (historyDays < SHORT_HISTORY_DAYS) {
    label = "Not enough history yet";
  } else if (dipped90) {
    label = "Lowest in 90 days";
  } else if (dipped30) {
    label = "Lowest in 30 days";
  } else if (typical != null && typical > 0) {
    label = usualLabel(current, typical);
  } else {
    label = "Not enough history yet";
  }

  let wasPriceFlag: WasPriceFlag | null = null;
  const was = input.wasPrice;
  if (was != null && Number.isFinite(was) && was > 0) {
    if (historyDays < SHORT_HISTORY_DAYS) {
      wasPriceFlag = "Not enough history yet";
    } else {
      const peak = usable.reduce((max, point) => Math.max(max, point.price as number), 0);
      if (peak < was * WAS_NEAR) wasPriceFlag = "Was-price looks inflated";
    }
  }

  return {
    low30,
    low90,
    typical,
    lowestIn30,
    lowestIn90,
    historyDays,
    label,
    wasPriceFlag,
  };
}

export function dealPhrases(deal: DealAssessment): string[] {
  const lines: string[] = [];
  if (deal.label) lines.push(deal.label);
  if (deal.wasPriceFlag && deal.wasPriceFlag !== deal.label) {
    lines.push(deal.wasPriceFlag);
  }
  return lines;
}
