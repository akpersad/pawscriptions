"use server";

import { revalidatePath } from "next/cache";
import { DateTime } from "luxon";
import { getSupabase } from "./supabase";
import { appTimezone } from "./env";
import type { MedType } from "./types";

interface ScheduleInput {
  time: string; // "HH:MM"
  days: number[] | null; // 0=Sun..6=Sat, null = every day
  intervalDays: number; // fire every N days from startDate (1 = daily)
  startDate: string | null; // "YYYY-MM-DD" anchor / phase start
  endDate: string | null; // "YYYY-MM-DD" last day this row applies, inclusive
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function dateOrNull(v: unknown): string | null {
  return typeof v === "string" && ISO_DATE.test(v) ? v : null;
}

function parseSchedules(raw: FormDataEntryValue | null): ScheduleInput[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(String(raw));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((s) => s && typeof s.time === "string" && /^\d{2}:\d{2}/.test(s.time))
      .map((s) => {
        const interval = Number(s.intervalDays);
        return {
          time: s.time.slice(0, 5),
          days: Array.isArray(s.days) && s.days.length > 0 ? s.days.map(Number) : null,
          intervalDays: Number.isFinite(interval) && interval >= 1 ? Math.floor(interval) : 1,
          startDate: dateOrNull(s.startDate),
          endDate: dateOrNull(s.endDate),
        };
      });
  } catch {
    return [];
  }
}

function numOrNull(v: FormDataEntryValue | null): number | null {
  if (v == null || String(v).trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Build a UTC ISO timestamp from a wall-clock date ("YYYY-MM-DD") and time
 * ("HH:MM") entered by the user, interpreting them in APP_TIMEZONE (the dog's
 * local time) — not server-local time. Returns null if either is missing/invalid,
 * so the caller can fall back to the DB `now()` default.
 */
function buildGivenAt(
  date: FormDataEntryValue | null,
  time: FormDataEntryValue | null,
): string | null {
  const d = String(date ?? "").trim();
  const t = String(time ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !/^\d{2}:\d{2}/.test(t)) return null;
  const dt = DateTime.fromISO(`${d}T${t.slice(0, 5)}`, { zone: appTimezone() });
  return dt.isValid ? dt.toUTC().toISO() : null;
}

async function replaceSchedules(medicationId: string, schedules: ScheduleInput[]) {
  const supabase = getSupabase();
  await supabase.from("schedules").delete().eq("medication_id", medicationId);
  if (schedules.length > 0) {
    const { error } = await supabase.from("schedules").insert(
      schedules.map((s) => ({
        medication_id: medicationId,
        time_of_day: s.time,
        days_of_week: s.days,
        interval_days: s.intervalDays,
        // An interval cadence needs an anchor; default it to today if absent.
        start_date:
          s.startDate ??
          (s.intervalDays > 1
            ? DateTime.now().setZone(appTimezone()).toISODate()
            : null),
        end_date: s.endDate,
      })),
    );
    if (error) throw error;
  }
}

export async function createMedication(formData: FormData) {
  const supabase = getSupabase();
  const type = String(formData.get("type")) as MedType;
  const name = String(formData.get("name") ?? "").trim();
  if (!name) throw new Error("Medication name is required.");
  const { data, error } = await supabase
    .from("medications")
    .insert({
      name,
      type,
      unit: String(formData.get("unit") ?? "pill").trim() || "pill",
      default_dose: numOrNull(formData.get("default_dose")),
      strength: String(formData.get("strength") ?? "").trim() || null,
      instructions: String(formData.get("instructions") ?? "").trim() || null,
      reminder_lead_minutes:
        type === "as_needed" ? 0 : numOrNull(formData.get("reminder_lead_minutes")) ?? 0,
      concentration_units_per_ml: numOrNull(formData.get("concentration_units_per_ml")),
      active: true,
    })
    .select("id")
    .single();
  if (error) throw error;

  if (type !== "as_needed") {
    await replaceSchedules(data.id, parseSchedules(formData.get("schedules")));
  }
  revalidatePath("/medications");
  revalidatePath("/");
}

export async function updateMedication(id: string, formData: FormData) {
  const supabase = getSupabase();
  const type = String(formData.get("type")) as MedType;
  const name = String(formData.get("name") ?? "").trim();
  if (!name) throw new Error("Medication name is required.");
  const { error } = await supabase
    .from("medications")
    .update({
      name,
      type,
      unit: String(formData.get("unit") ?? "pill").trim() || "pill",
      default_dose: numOrNull(formData.get("default_dose")),
      strength: String(formData.get("strength") ?? "").trim() || null,
      instructions: String(formData.get("instructions") ?? "").trim() || null,
      reminder_lead_minutes:
        type === "as_needed" ? 0 : numOrNull(formData.get("reminder_lead_minutes")) ?? 0,
      concentration_units_per_ml: numOrNull(formData.get("concentration_units_per_ml")),
    })
    .eq("id", id);
  if (error) throw error;

  await replaceSchedules(
    id,
    type === "as_needed" ? [] : parseSchedules(formData.get("schedules")),
  );
  revalidatePath("/medications");
  revalidatePath("/");
}

export async function setMedicationActive(id: string, active: boolean) {
  const supabase = getSupabase();
  const { error } = await supabase
    .from("medications")
    .update({ active })
    .eq("id", id);
  if (error) throw error;
  revalidatePath("/medications");
  revalidatePath("/");
}

export async function deleteMedication(id: string) {
  const supabase = getSupabase();
  const { error } = await supabase.from("medications").delete().eq("id", id);
  if (error) throw error;
  revalidatePath("/medications");
  revalidatePath("/");
}

/** Log a dose. `scheduled_for` empty → as-needed / unscheduled. */
export async function logDose(formData: FormData) {
  const supabase = getSupabase();
  const scheduledFor = String(formData.get("scheduled_for") ?? "").trim();
  const givenAt = buildGivenAt(formData.get("given_date"), formData.get("given_time"));
  const { error } = await supabase.from("dose_logs").insert({
    medication_id: String(formData.get("medication_id")),
    scheduled_for: scheduledFor || null,
    // When the user noted a time, honor it (in app tz); else let the DB stamp now().
    ...(givenAt ? { given_at: givenAt } : {}),
    dose_amount: numOrNull(formData.get("dose_amount")),
    unit: String(formData.get("unit") ?? "").trim() || null,
    given_by: String(formData.get("given_by") ?? "").trim() || null,
    notes: String(formData.get("notes") ?? "").trim() || null,
  });
  // Unique-violation on (medication_id, scheduled_for) means it was already logged.
  if (error && error.code !== "23505") throw error;
  revalidatePath("/");
  revalidatePath("/history");
}

/**
 * Log a dose that isn't on the regular schedule. Either references a known med
 * (`medication_id`) or, when a free-typed `name` is given, auto-creates a hidden
 * `as_needed` med (`is_one_off`) so the dose has something to attribute to.
 */
export async function logAdHocDose(formData: FormData) {
  const supabase = getSupabase();
  let medicationId = String(formData.get("medication_id") ?? "").trim();
  const unit = String(formData.get("unit") ?? "").trim() || "pill";

  if (!medicationId) {
    const name = String(formData.get("name") ?? "").trim();
    if (!name) throw new Error("A medication name is required.");
    const { data, error } = await supabase
      .from("medications")
      .insert({
        name,
        type: "as_needed",
        unit,
        strength: String(formData.get("strength") ?? "").trim() || null,
        active: true,
        is_one_off: true,
      })
      .select("id")
      .single();
    if (error) throw error;
    medicationId = data.id;
  }

  const givenAt = buildGivenAt(formData.get("given_date"), formData.get("given_time"));
  const { error } = await supabase.from("dose_logs").insert({
    medication_id: medicationId,
    scheduled_for: null,
    ...(givenAt ? { given_at: givenAt } : {}),
    dose_amount: numOrNull(formData.get("dose_amount")),
    unit,
    given_by: String(formData.get("given_by") ?? "").trim() || null,
    notes: String(formData.get("notes") ?? "").trim() || null,
  });
  if (error) throw error;
  revalidatePath("/");
  revalidatePath("/history");
}

/** Edit an already-logged dose (amount, time, who gave it, notes). */
export async function editDose(logId: string, formData: FormData) {
  const supabase = getSupabase();
  const givenAt = buildGivenAt(formData.get("given_date"), formData.get("given_time"));
  const { error } = await supabase
    .from("dose_logs")
    .update({
      dose_amount: numOrNull(formData.get("dose_amount")),
      ...(givenAt ? { given_at: givenAt } : {}),
      given_by: String(formData.get("given_by") ?? "").trim() || null,
      notes: String(formData.get("notes") ?? "").trim() || null,
    })
    .eq("id", logId);
  if (error) throw error;
  revalidatePath("/");
  revalidatePath("/history");
}

/**
 * Mark a scheduled slot as deliberately skipped (vomited it back up, vet said
 * hold) rather than simply missed. A skipped dose satisfies its slot — so it
 * leaves "Due" and suppresses reminders — but records no amount and consumes no
 * supply. The reason rides along in `notes`.
 */
export async function skipDose(formData: FormData) {
  const supabase = getSupabase();
  const scheduledFor = String(formData.get("scheduled_for") ?? "").trim();
  const givenAt = buildGivenAt(formData.get("given_date"), formData.get("given_time"));
  const { error } = await supabase.from("dose_logs").insert({
    medication_id: String(formData.get("medication_id")),
    scheduled_for: scheduledFor || null,
    ...(givenAt ? { given_at: givenAt } : {}),
    dose_amount: null,
    unit: null,
    given_by: String(formData.get("given_by") ?? "").trim() || null,
    notes: String(formData.get("notes") ?? "").trim() || null,
    status: "skipped",
  });
  // Unique-violation on (medication_id, scheduled_for) means it was already logged.
  if (error && error.code !== "23505") throw error;
  revalidatePath("/");
  revalidatePath("/history");
}

/**
 * Set / refill a med's supply. Every save re-anchors to now ("here's what I have
 * right now"), so on-hand is derived going forward as this quantity minus doses
 * given since. Also updates the low-supply day threshold.
 */
export async function setSupply(medId: string, formData: FormData) {
  const supabase = getSupabase();
  const quantity = numOrNull(formData.get("quantity"));
  if (quantity == null || quantity < 0) {
    throw new Error("Enter the quantity on hand.");
  }
  const lowDaysRaw = numOrNull(formData.get("low_supply_days"));
  const lowDays = lowDaysRaw != null && lowDaysRaw >= 0 ? Math.floor(lowDaysRaw) : 7;
  const { error } = await supabase
    .from("medications")
    .update({
      quantity_at_refill: quantity,
      refilled_at: new Date().toISOString(),
      low_supply_days: lowDays,
    })
    .eq("id", medId);
  if (error) throw error;
  revalidatePath("/");
  revalidatePath("/medications");
  revalidatePath(`/medications/${medId}`);
}

/** Stop tracking a med's supply (clears the on-hand quantity + refill anchor). */
export async function clearSupply(medId: string) {
  const supabase = getSupabase();
  const { error } = await supabase
    .from("medications")
    .update({ quantity_at_refill: null, refilled_at: null })
    .eq("id", medId);
  if (error) throw error;
  revalidatePath("/");
  revalidatePath("/medications");
  revalidatePath(`/medications/${medId}`);
}

export async function undoDose(logId: string) {
  const supabase = getSupabase();
  const { error } = await supabase.from("dose_logs").delete().eq("id", logId);
  if (error) throw error;
  revalidatePath("/");
  revalidatePath("/history");
}

/** Set the planned dose for a variable med on a specific day. */
export async function setDailyPlan(formData: FormData) {
  const supabase = getSupabase();
  const planned = numOrNull(formData.get("planned_dose"));
  const medication_id = String(formData.get("medication_id"));
  const date = String(formData.get("date"));
  if (planned == null) {
    await supabase
      .from("daily_dose_plan")
      .delete()
      .eq("medication_id", medication_id)
      .eq("date", date);
  } else {
    const { error } = await supabase
      .from("daily_dose_plan")
      .upsert(
        { medication_id, date, planned_dose: planned },
        { onConflict: "medication_id,date" },
      );
    if (error) throw error;
  }
  revalidatePath("/");
}
