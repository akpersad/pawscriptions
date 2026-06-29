import { DateTime } from "luxon";
import { appTimezone } from "./env";
import type {
  DailyDosePlan,
  DoseLog,
  DoseSlot,
  MedicationWithSchedules,
  Schedule,
  SupplyForecast,
} from "./types";

/** "now" as a luxon DateTime in the app timezone. */
export function nowInAppTz(): DateTime {
  return DateTime.now().setZone(appTimezone());
}

/** Parse "HH:MM:SS" / "HH:MM" into {hour, minute}. */
function parseTime(t: string): { hour: number; minute: number } {
  const [h, m] = t.split(":");
  return { hour: Number(h), minute: Number(m) };
}

/**
 * Does this schedule fire on `day` (a local DateTime in the app tz)? Combines
 * three constraints, all of which must pass:
 *  - days_of_week: only the listed weekdays (null/empty = any weekday)
 *  - start_date / end_date: the day must fall within the (inclusive) window
 *  - interval_days: the day must be a whole multiple of N days from start_date
 *    (1 = daily). With interval > 1 but no start_date, the cadence has no anchor
 *    so we don't filter on it.
 */
function firesOn(schedule: Schedule, day: DateTime): boolean {
  const weekday0Sun = day.weekday % 7; // luxon 1=Mon..7=Sun → 0=Sun..6=Sat
  if (
    schedule.days_of_week &&
    schedule.days_of_week.length > 0 &&
    !schedule.days_of_week.includes(weekday0Sun)
  ) {
    return false;
  }

  const dateKey = day.toISODate()!; // ISO dates compare correctly as strings
  if (schedule.start_date && dateKey < schedule.start_date) return false;
  if (schedule.end_date && dateKey > schedule.end_date) return false;

  const interval = schedule.interval_days ?? 1;
  if (interval > 1 && schedule.start_date) {
    const anchor = DateTime.fromISO(schedule.start_date, { zone: day.zoneName! });
    const elapsed = Math.round(
      day.startOf("day").diff(anchor.startOf("day"), "days").days,
    );
    if (elapsed % interval !== 0) return false;
  }
  return true;
}

/** Absolute timestamp of a schedule's slot on a given local day. */
export function slotDateTime(timeOfDay: string, day: DateTime): DateTime {
  const { hour, minute } = parseTime(timeOfDay);
  return day.set({ hour, minute, second: 0, millisecond: 0 });
}

/**
 * Build the expected dose slots for `day` (defaults to today in app tz) from the
 * scheduled meds, matched against the day's dose logs and any variable-dose plans.
 */
export function buildDoseSlots(
  meds: MedicationWithSchedules[],
  logs: DoseLog[],
  plans: DailyDosePlan[],
  day: DateTime = nowInAppTz(),
): DoseSlot[] {
  const localDay = day.setZone(appTimezone());
  const dateKey = localDay.toISODate();

  const slots: DoseSlot[] = [];
  // Two phase rows can both fire on a boundary day at the same time; collapse
  // those into a single slot per med + dose time.
  const seen = new Set<string>();

  for (const med of meds) {
    if (!med.active || med.type === "as_needed") continue;

    const plan = plans.find(
      (p) => p.medication_id === med.id && p.date === dateKey,
    );
    const plannedDose = plan?.planned_dose ?? med.default_dose ?? null;

    for (const schedule of med.schedules) {
      if (!firesOn(schedule, localDay)) continue;

      const slot = slotDateTime(schedule.time_of_day, localDay);
      const dedupeKey = `${med.id}|${slot.toMillis()}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      const scheduledFor = slot.toUTC().toISO()!;

      const log =
        logs.find(
          (l) =>
            l.medication_id === med.id &&
            l.scheduled_for != null &&
            DateTime.fromISO(l.scheduled_for).toMillis() === slot.toMillis(),
        ) ?? null;

      slots.push({
        medication: med,
        scheduleId: schedule.id,
        scheduledFor,
        timeLabel: slot.toFormat("h:mm a"),
        plannedDose,
        log,
      });
    }
  }

  slots.sort((a, b) => a.scheduledFor.localeCompare(b.scheduledFor));
  return slots;
}

/* ---- Supply forecasting --------------------------------------------------- */

/** Distinct dose times a med fires on a local day, deduped like buildDoseSlots. */
function firingSlotTimes(med: MedicationWithSchedules, day: DateTime): DateTime[] {
  const seen = new Set<number>();
  const times: DateTime[] = [];
  for (const schedule of med.schedules) {
    if (!firesOn(schedule, day)) continue;
    const slot = slotDateTime(schedule.time_of_day, day);
    if (seen.has(slot.toMillis())) continue;
    seen.add(slot.toMillis());
    times.push(slot);
  }
  return times.sort((a, b) => a.toMillis() - b.toMillis());
}

/** The per-administration dose amount in effect for a med on a local day. */
function doseFor(
  med: MedicationWithSchedules,
  day: DateTime,
  plans: DailyDosePlan[],
): number | null {
  const dateKey = day.toISODate();
  const plan = plans.find((p) => p.medication_id === med.id && p.date === dateKey);
  return plan?.planned_dose ?? med.default_dose ?? null;
}

const SUPPLY_HORIZON_DAYS = 730; // forecast at most ~2 years out

/**
 * Forecast a med's supply outlook from the current on-hand amount (already net
 * of consumption — see getMedicationSupply in data.ts). For scheduled meds it
 * walks forward day by day, subtracting each day's scheduled consumption until
 * the on-hand can't cover the next dose, so cadence (every-other-day, weekday,
 * phased) and per-day dose are all honored: e.g. 30 pills at half a pill once
 * daily lasts 60 doses / 60 days; at half a pill twice daily, 60 doses / 30 days.
 *
 * Slots earlier today are excluded so already-given doses (already subtracted
 * from on-hand) aren't double-counted.
 */
export function supplyForecast(
  med: MedicationWithSchedules,
  onHandRaw: number,
  plans: DailyDosePlan[] = [],
  now: DateTime = nowInAppTz(),
): SupplyForecast {
  const onHand = Math.max(0, onHandRaw);
  const lowDays = med.low_supply_days ?? 7;
  const perDoseEstimate =
    med.default_dose != null && med.default_dose > 0 ? med.default_dose : null;

  const base = {
    onHand,
    perDoseEstimate,
    isOut: onHand <= 0,
  };

  // No schedule to forecast against (as-needed): report units + an estimated
  // dose count, but no days / run-out date.
  if (med.type === "as_needed" || med.schedules.length === 0) {
    return {
      ...base,
      dosesRemaining: perDoseEstimate != null ? Math.floor(onHand / perDoseEstimate) : null,
      daysRemaining: null,
      runOutDate: null,
      beyondHorizon: false,
      isLow: false,
    };
  }

  const localNow = now.setZone(appTimezone());
  const start = localNow.startOf("day");
  let qty = onHand;
  let doses = 0;
  let runOut: DateTime | null = null;

  for (let i = 0; i < SUPPLY_HORIZON_DAYS && !runOut; i++) {
    const day = start.plus({ days: i });
    const amt = doseFor(med, day, plans);
    if (amt == null || amt <= 0) continue; // no known dose this day → can't forecast it
    for (const slot of firingSlotTimes(med, day)) {
      if (i === 0 && slot < localNow) continue; // earlier-today doses already accounted for
      if (qty < amt) {
        runOut = day;
        break;
      }
      qty -= amt;
      doses++;
    }
  }

  if (runOut) {
    const daysRemaining = Math.round(runOut.startOf("day").diff(start, "days").days);
    return {
      ...base,
      dosesRemaining: doses,
      daysRemaining,
      runOutDate: runOut.toISODate(),
      beyondHorizon: false,
      isLow: onHand <= 0 || daysRemaining <= lowDays,
    };
  }

  // Lasted the whole horizon. If nothing was consumed, no dose is set so we
  // can't forecast; otherwise supply simply outlasts the horizon.
  return {
    ...base,
    dosesRemaining: doses > 0 ? doses : null,
    daysRemaining: null,
    runOutDate: null,
    beyondHorizon: doses > 0,
    isLow: false,
  };
}

/** The moment a slot's reminder should fire: dose time minus its lead. */
export function reminderFireTime(slot: DoseSlot): DateTime {
  const lead = slot.medication.reminder_lead_minutes ?? 0;
  return DateTime.fromISO(slot.scheduledFor).minus({ minutes: lead });
}

/**
 * Slots whose reminder is "due now" for the cron: their fire time (dose time
 * minus the med's reminder lead) has arrived within the last `windowMinutes` and
 * they haven't been given. Caller skips any already in notifications_sent.
 */
export function dueNowSlots(
  slots: DoseSlot[],
  now: DateTime = nowInAppTz(),
  windowMinutes = 5,
): DoseSlot[] {
  return slots.filter((s) => {
    if (s.log) return false; // already given or skipped
    const minutesPast = now.diff(reminderFireTime(s), "minutes").minutes;
    return minutesPast >= 0 && minutesPast < windowMinutes;
  });
}

/**
 * Slots for the overdue escalation nudge: their dose time passed `afterMinutes`
 * ago (within `windowMinutes`) and they still aren't given or skipped. The cron
 * dedupes these separately from the on-time reminder via notifications_sent.kind.
 */
export function escalationSlots(
  slots: DoseSlot[],
  now: DateTime = nowInAppTz(),
  afterMinutes = 30,
  windowMinutes = 5,
): DoseSlot[] {
  return slots.filter((s) => {
    if (s.log) return false; // given or skipped — nothing to escalate
    const minutesPast = now.diff(DateTime.fromISO(s.scheduledFor), "minutes").minutes;
    return minutesPast >= afterMinutes && minutesPast < afterMinutes + windowMinutes;
  });
}
