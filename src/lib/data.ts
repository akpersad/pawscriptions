import "server-only";
import { DateTime } from "luxon";
import { getSupabase } from "./supabase";
import { appTimezone } from "./env";
import { supplyForecast } from "./schedule";
import type {
  DailyDosePlan,
  DoseLog,
  Medication,
  MedicationWithSchedules,
  Schedule,
  SupplyForecast,
} from "./types";

export async function getMedicationsWithSchedules(
  opts: { activeOnly?: boolean; includeOneOff?: boolean } = {},
): Promise<MedicationWithSchedules[]> {
  const supabase = getSupabase();
  let medQuery = supabase.from("medications").select("*").order("name");
  if (opts.activeOnly) medQuery = medQuery.eq("active", true);
  // Ad-hoc one-off meds are hidden from management lists/pickers by default;
  // callers that need them (Today, history name lookup) opt in.
  if (opts.includeOneOff === false) medQuery = medQuery.eq("is_one_off", false);

  const [{ data: meds, error: medErr }, { data: schedules, error: schErr }] =
    await Promise.all([
      medQuery,
      supabase.from("schedules").select("*").order("time_of_day"),
    ]);
  if (medErr) throw medErr;
  if (schErr) throw schErr;

  return (meds ?? []).map((m: Medication) => ({
    ...m,
    schedules: (schedules ?? []).filter(
      (s: Schedule) => s.medication_id === m.id,
    ),
  }));
}

export async function getMedication(
  id: string,
): Promise<MedicationWithSchedules | null> {
  const supabase = getSupabase();
  const { data: med, error } = await supabase
    .from("medications")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  if (!med) return null;
  const { data: schedules, error: schErr } = await supabase
    .from("schedules")
    .select("*")
    .eq("medication_id", id)
    .order("time_of_day");
  if (schErr) throw schErr;
  return { ...(med as Medication), schedules: (schedules ?? []) as Schedule[] };
}

/** Logs whose given_at falls on the given local day (default today). */
export async function getDoseLogsForDay(
  day: DateTime = DateTime.now().setZone(appTimezone()),
): Promise<DoseLog[]> {
  const start = day.setZone(appTimezone()).startOf("day").toUTC().toISO()!;
  const end = day.setZone(appTimezone()).endOf("day").toUTC().toISO()!;
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from("dose_logs")
    .select("*")
    .gte("given_at", start)
    .lte("given_at", end);
  if (error) throw error;
  return (data ?? []) as DoseLog[];
}

/** Logs satisfying a scheduled slot on the given local day (for cron matching). */
export async function getScheduledLogsForDay(
  day: DateTime,
): Promise<DoseLog[]> {
  const start = day.setZone(appTimezone()).startOf("day").toUTC().toISO()!;
  const end = day.setZone(appTimezone()).endOf("day").toUTC().toISO()!;
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from("dose_logs")
    .select("*")
    .not("scheduled_for", "is", null)
    .gte("scheduled_for", start)
    .lte("scheduled_for", end);
  if (error) throw error;
  return (data ?? []) as DoseLog[];
}

export async function getDailyPlans(
  dateKey: string,
): Promise<DailyDosePlan[]> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from("daily_dose_plan")
    .select("*")
    .eq("date", dateKey);
  if (error) throw error;
  return (data ?? []) as DailyDosePlan[];
}

/**
 * Current supply outlook for each tracked med. On-hand is DERIVED, never stored:
 * quantity_at_refill minus the sum of given dose_amounts since that med's
 * refilled_at — so editing or undoing a dose self-corrects with no bookkeeping.
 * Pass today's `plans` so variable meds forecast against today's planned dose.
 */
export async function getMedicationSupply(
  meds: MedicationWithSchedules[],
  plans: DailyDosePlan[] = [],
  now: DateTime = DateTime.now().setZone(appTimezone()),
): Promise<Map<string, SupplyForecast>> {
  const result = new Map<string, SupplyForecast>();
  const tracked = meds.filter(
    (m) => m.quantity_at_refill != null && m.refilled_at != null,
  );
  if (tracked.length === 0) return result;

  // One query covering every tracked med since the earliest refill; we then
  // attribute each given dose to its med only if it falls on/after that med's
  // own refill moment.
  const earliest = tracked.map((m) => m.refilled_at!).sort()[0];
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from("dose_logs")
    .select("medication_id, dose_amount, given_at, status")
    .in("medication_id", tracked.map((m) => m.id))
    .eq("status", "given")
    .not("dose_amount", "is", null)
    .gte("given_at", earliest);
  if (error) throw error;

  const consumed = new Map<string, number>(tracked.map((m) => [m.id, 0]));
  for (const row of (data ?? []) as Pick<
    DoseLog,
    "medication_id" | "dose_amount" | "given_at"
  >[]) {
    const med = tracked.find((m) => m.id === row.medication_id);
    if (!med || row.dose_amount == null) continue;
    if (DateTime.fromISO(row.given_at) >= DateTime.fromISO(med.refilled_at!)) {
      consumed.set(med.id, consumed.get(med.id)! + Number(row.dose_amount));
    }
  }

  for (const med of tracked) {
    const onHand = (med.quantity_at_refill ?? 0) - consumed.get(med.id)!;
    result.set(med.id, supplyForecast(med, onHand, plans, now));
  }
  return result;
}

export interface HistoryFilters {
  medicationId?: string;
  from?: string; // ISO
  to?: string; // ISO
  limit?: number;
}

export async function getHistory(
  filters: HistoryFilters = {},
): Promise<DoseLog[]> {
  const supabase = getSupabase();
  let q = supabase
    .from("dose_logs")
    .select("*")
    .order("given_at", { ascending: false })
    .limit(filters.limit ?? 200);
  if (filters.medicationId) q = q.eq("medication_id", filters.medicationId);
  if (filters.from) q = q.gte("given_at", filters.from);
  if (filters.to) q = q.lte("given_at", filters.to);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as DoseLog[];
}
