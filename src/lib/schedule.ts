import { DateTime } from "luxon";
import { appTimezone } from "./env";
import type {
  DailyDosePlan,
  DoseLog,
  DoseSlot,
  MedicationWithSchedules,
  Schedule,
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
    if (s.log) return false; // already given
    const minutesPast = now.diff(reminderFireTime(s), "minutes").minutes;
    return minutesPast >= 0 && minutesPast < windowMinutes;
  });
}
