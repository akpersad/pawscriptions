import type { SupplyForecast } from "./types";

/** Round to at most 2 decimals, dropping trailing zeros (0.5, 12, 1.25). */
export function roundQty(n: number): number {
  return Math.round(n * 100) / 100;
}

const COUNTABLE = new Set([
  "pill",
  "pills",
  "tablet",
  "tablets",
  "capsule",
  "capsules",
  "chew",
  "chews",
  "drop",
  "drops",
  "dose",
  "doses",
]);

/** Pluralize countable units (pill → pills) but leave measures (mg, ml) alone. */
export function unitLabel(unit: string, n: number): string {
  const u = unit.trim();
  if (n === 1) return u;
  if (COUNTABLE.has(u.toLowerCase()) && !u.toLowerCase().endsWith("s")) return `${u}s`;
  return u;
}

/** "30 pills" — the current on-hand amount with its unit. */
export function onHandLabel(f: SupplyForecast, unit: string): string {
  const n = roundQty(f.onHand);
  return `${n} ${unitLabel(unit, n)}`;
}

/**
 * Headline days-of-supply phrase, or null when it can't be forecast (no dose set
 * / as-needed). "Runs out today", "1 day left", "12 days left", "2+ years left".
 */
export function daysLeftLabel(f: SupplyForecast): string | null {
  if (f.isOut) return "Out of stock";
  if (f.beyondHorizon) return "2+ years left";
  if (f.daysRemaining == null) return null;
  if (f.daysRemaining <= 0) return "Runs out today";
  if (f.daysRemaining === 1) return "1 day left";
  return `${f.daysRemaining} days left`;
}

/** Compact status for list rows: "Low · 5 days left", "12 days left", "Out". */
export function supplyChipLabel(f: SupplyForecast, unit: string): string {
  if (f.isOut) return "Out of stock";
  const days = daysLeftLabel(f);
  if (days == null) {
    // No days forecast (as-needed with a known per-dose): fall back to doses.
    if (f.dosesRemaining != null) return `${f.dosesRemaining} doses left`;
    return onHandLabel(f, unit);
  }
  return f.isLow ? `Low · ${days}` : days;
}
