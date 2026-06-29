export type MedType = "fixed" | "variable" | "as_needed";

export type DoseStatus = "given" | "skipped";

export interface Medication {
  id: string;
  name: string;
  type: MedType;
  unit: string;
  default_dose: number | null;
  strength: string | null; // optional label, e.g. "25 mg"
  instructions: string | null;
  active: boolean;
  is_one_off: boolean; // ad-hoc med from a one-off dose; hidden from lists/pickers
  reminder_lead_minutes: number; // minutes before dose time to send the push (0 = at dose time)
  // Supply tracking — derived from logs, never a mutable counter (see schedule.ts).
  quantity_at_refill: number | null; // units on hand when last set; null = supply not tracked
  refilled_at: string | null; // ISO timestamp the quantity was set / last refilled
  low_supply_days: number; // alert when forecast days-of-supply remaining <= this
  // For liquids dosed in units but stocked by volume (insulin): units per mL,
  // e.g. U-40 insulin = 40 (a 10 mL bottle = 400 units). null = track in dose units.
  concentration_units_per_ml: number | null;
  created_at: string;
}

export interface Schedule {
  id: string;
  medication_id: string;
  time_of_day: string; // "HH:MM:SS"
  days_of_week: number[] | null; // 0=Sun..6=Sat, null = every day
  interval_days: number; // fire every N days from start_date (1 = daily)
  start_date: string | null; // "YYYY-MM-DD" anchor / phase start; null = no lower bound
  end_date: string | null; // "YYYY-MM-DD" last day this row applies, inclusive; null = forever
  created_at: string;
}

export interface DoseLog {
  id: string;
  medication_id: string;
  scheduled_for: string | null;
  given_at: string;
  dose_amount: number | null;
  unit: string | null;
  given_by: string | null;
  notes: string | null; // doubles as the skip reason when status = "skipped"
  status: DoseStatus;
  created_at: string;
}

export interface DailyDosePlan {
  id: string;
  medication_id: string;
  date: string; // YYYY-MM-DD
  planned_dose: number;
}

export interface MedicationWithSchedules extends Medication {
  schedules: Schedule[];
}

/** One expected dose slot for a given day, with whether it's been given. */
export interface DoseSlot {
  medication: Medication;
  scheduleId: string;
  scheduledFor: string; // ISO timestamp of the slot in absolute time
  timeLabel: string; // "8:00 AM"
  plannedDose: number | null;
  log: DoseLog | null; // present once given or skipped
}

/**
 * A medication's supply outlook, derived (never a stored counter) from the
 * refill quantity minus consumption, then forecast forward against the schedule.
 */
export interface SupplyForecast {
  onHand: number; // current units on hand (>= 0)
  perDoseEstimate: number | null; // representative units per administration
  dosesRemaining: number | null; // whole administrations the on-hand covers
  daysRemaining: number | null; // days until the next scheduled dose can't be fully covered
  runOutDate: string | null; // ISO date (YYYY-MM-DD) supply is exhausted; null if not forecastable
  beyondHorizon: boolean; // supply outlasts the forecast horizon
  isLow: boolean; // daysRemaining <= low_supply_days
  isOut: boolean; // nothing left on hand
}
