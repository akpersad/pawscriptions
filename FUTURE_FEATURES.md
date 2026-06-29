# Future Features

Ideas considered for the app. The first four were **implemented** on
`design/ui-ux-mastery` (2026-06-29) — kept here with notes on how they shipped.
Remaining/declined ideas stay below so they aren't lost.

## ✅ Supply / refill tracking — *shipped*
Track how much of each medication is on hand so a refill never sneaks up.

- **Shipped as:** per-med supply with a **derived** on-hand count — never a mutable
  counter. `medications` gained `quantity_at_refill`, `refilled_at`, and
  `low_supply_days`. Current on-hand = `quantity_at_refill` minus the sum of *given*
  `dose_amount`s since `refilled_at`, so logging / editing / undoing / skipping a dose
  self-corrects with zero bookkeeping in the dose write paths.
- **Days-of-supply forecast** (`supplyForecast` in `lib/schedule.ts`) walks the schedule
  forward day by day, subtracting each day's actual consumption, so cadence and per-day
  dose are honored: 30 pills at half a pill once daily = 60 doses / 60 days; at half a
  pill twice daily = 60 doses / **30 days**. Surfaced as a Supply card on the med detail
  page (with a Refill action + low-day threshold), a chip on the medications list, a
  low-supply banner on Today, and a once-daily low-supply push from the reminders cron.
- **Insulin / volume-stocked meds:** `medications.concentration_units_per_ml` (e.g. U-40
  insulin = 40 units/mL) lets a med be dosed in units but refilled by the bottle — the
  Supply card takes mL and converts (10 mL × 40 = 400 units), so days-left forecasts off
  the daily units the dog actually gets.

## ✅ Skip-with-reason — *shipped*
Log a dose as deliberately *skipped* (vomited it back up, vet said hold) rather than missed.

- **Shipped as:** `dose_logs.status` (`given` | `skipped`). The dose sheet has a
  "Couldn't give it — skip this dose" path; the reason rides in `notes`. A skipped dose
  satisfies its slot (leaves "Due", suppresses reminders) but **consumes no supply** and
  doesn't count toward given-dose stats. Shown distinctly on Today, History, and the CSV.

## ✅ Overdue escalation reminder — *shipped*
A follow-up nudge if a due dose still isn't logged N minutes after its time.

- **Shipped as:** `escalationSlots` + a second cron pass. Default 30 min after dose time
  (`?overdue=N`, 0 disables). Deduped independently via the new
  `notifications_sent.kind` column (`reminder` | `overdue` | `low_supply`).

## ✅ Export history for the vet — *shipped*
- **Shipped as:** `GET /api/export` streams a CSV (date, time, med, status, dose, unit,
  given-by, notes), honoring the History page's med/from/to filters. Cookie-gated like
  the rest of the app. "Export" button lives in the History header.

## Weight log — *declined*
Track the dog's weight over time. **Intentionally not built:** the dog isn't weighed at
home; the vet weighs him at visits and her notes track the trend.

## Other ideas (not built)
- As-needed **minimum-interval** warning (e.g. "no more than every 8h").
- A dedicated **daily-dose-plan editor** for variable meds (`setDailyPlan` exists, no UI).
- **Multi-pet** support (intentionally deferred — current model is single-dog).
