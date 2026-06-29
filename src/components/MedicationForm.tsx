"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { MedType, MedicationWithSchedules } from "@/lib/types";
import type { ParsedLabel } from "@/lib/parseLabel";
import { ScanLabel } from "./ScanLabel";
import { PlusIcon, XIcon } from "./icons";

const DAY_LABELS = ["S", "M", "T", "W", "T", "F", "S"]; // index = 0..6 (Sun..Sat)

const TYPES: { value: MedType; label: string; hint: string }[] = [
  { value: "fixed", label: "Fixed", hint: "Same dose at set times each day." },
  { value: "variable", label: "Variable", hint: "Dose changes day to day; set it when you give it." },
  { value: "as_needed", label: "As needed", hint: "No schedule — give it whenever it's needed." },
];

type Repeat = "daily" | "every_other" | "every_n" | "weekdays";

const REPEATS: { value: Repeat; label: string }[] = [
  { value: "daily", label: "Every day" },
  { value: "every_other", label: "Every other day" },
  { value: "every_n", label: "Every N days" },
  { value: "weekdays", label: "Specific days" },
];

interface Row {
  time: string;
  repeat: Repeat;
  days: number[]; // for "weekdays"; empty = every day
  intervalDays: number; // for "every_n" (>= 2)
  startDate: string; // "" = none
  endDate: string; // "" = none
  showDates: boolean; // UI only — reveal the start/end date inputs
}

function newRow(time = "08:00"): Row {
  return { time, repeat: "daily", days: [], intervalDays: 3, startDate: "", endDate: "", showDates: false };
}

function toRows(med?: MedicationWithSchedules): Row[] {
  if (!med || med.schedules.length === 0) return [newRow()];
  return med.schedules.map((s) => {
    const interval = s.interval_days ?? 1;
    const repeat: Repeat =
      interval === 2
        ? "every_other"
        : interval > 2
          ? "every_n"
          : s.days_of_week && s.days_of_week.length > 0
            ? "weekdays"
            : "daily";
    return {
      time: s.time_of_day.slice(0, 5),
      repeat,
      days: s.days_of_week ?? [],
      intervalDays: interval >= 2 ? interval : 3,
      startDate: s.start_date ?? "",
      endDate: s.end_date ?? "",
      showDates: Boolean(s.start_date || s.end_date),
    };
  });
}

/** Plain-language description of a schedule row, shown under its inputs. */
function rowSummary(row: Row): string {
  const cadence =
    row.repeat === "every_other"
      ? "Every other day"
      : row.repeat === "every_n"
        ? `Every ${row.intervalDays} days`
        : row.repeat === "weekdays"
          ? row.days.length === 0 || row.days.length === 7
            ? "Every day"
            : "Selected days only"
          : "Every day";
  const range =
    row.startDate && row.endDate
      ? ` · ${row.startDate} to ${row.endDate}`
      : row.startDate
        ? ` · from ${row.startDate}`
        : row.endDate
          ? ` · until ${row.endDate}`
          : "";
  return cadence + range;
}

export function MedicationForm({
  med,
  action,
}: {
  med?: MedicationWithSchedules;
  action: (formData: FormData) => Promise<void>;
}) {
  const router = useRouter();
  const [type, setType] = useState<MedType>(med?.type ?? "fixed");
  const [rows, setRows] = useState<Row[]>(toRows(med));
  const [pending, setPending] = useState(false);

  // Controlled so a label scan can prefill them.
  const [name, setName] = useState(med?.name ?? "");
  const [unit, setUnit] = useState(med?.unit ?? "pill");
  const [strength, setStrength] = useState(med?.strength ?? "");
  const [dose, setDose] = useState(med?.default_dose != null ? String(med.default_dose) : "");
  const [concentration, setConcentration] = useState(
    med?.concentration_units_per_ml != null ? String(med.concentration_units_per_ml) : "",
  );
  const [instructions, setInstructions] = useState(med?.instructions ?? "");

  const showSchedule = type !== "as_needed";
  const typeHint = TYPES.find((t) => t.value === type)!.hint;

  function applyParsed(p: ParsedLabel) {
    if (p.name) setName(p.name);
    if (p.strength) setStrength(p.strength);
    if (p.unit) setUnit(p.unit);
    if (p.dose != null) setDose(String(p.dose));
    if (p.times && p.times.length > 0) {
      setRows(p.times.map((t) => newRow(t)));
      if (type === "as_needed") setType("fixed"); // a schedule implies it's scheduled
    }
  }

  function updateRow(i: number, patch: Partial<Row>) {
    setRows((rs) => rs.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  }
  function toggleDay(i: number, day: number) {
    setRows((rs) =>
      rs.map((r, idx) =>
        idx === i
          ? {
              ...r,
              days: r.days.includes(day)
                ? r.days.filter((d) => d !== day)
                : [...r.days, day].sort(),
            }
          : r,
      ),
    );
  }

  async function onSubmit(formData: FormData) {
    setPending(true);
    formData.set("type", type);
    formData.set(
      "schedules",
      JSON.stringify(
        rows.map((r) => ({
          time: r.time,
          days: r.repeat === "weekdays" && r.days.length < 7 ? r.days : [],
          intervalDays:
            r.repeat === "every_other" ? 2 : r.repeat === "every_n" ? Math.max(2, r.intervalDays) : 1,
          startDate: r.startDate || null,
          endDate: r.endDate || null,
        })),
      ),
    );
    try {
      await action(formData);
      router.push("/medications");
    } finally {
      setPending(false);
    }
  }

  return (
    <form action={onSubmit} className="flex flex-col gap-5">
      {!med && <ScanLabel onParsed={applyParsed} />}

      <Group>
        <Field label="Name">
          <input
            name="name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="input"
            placeholder="e.g. Apoquel"
          />
        </Field>

        <Field label="Type">
          <div role="radiogroup" className="grid grid-cols-3 gap-1 rounded-full bg-surface-2 p-1">
            {TYPES.map((t) => {
              const active = type === t.value;
              return (
                <button
                  key={t.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setType(t.value)}
                  className={`tap rounded-full py-1.5 text-[0.8125rem] font-medium ${
                    active ? "bg-surface text-ink shadow-[var(--shadow-sm)]" : "text-muted"
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </div>
          <p className="mt-1.5 text-[0.8125rem] text-muted">{typeHint}</p>
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Unit">
            <input
              name="unit"
              value={unit}
              onChange={(e) => setUnit(e.target.value)}
              className="input"
            />
          </Field>
          <Field label={type === "variable" ? "Default dose" : "Dose"}>
            <input
              name="default_dose"
              type="number"
              step="any"
              value={dose}
              onChange={(e) => setDose(e.target.value)}
              className="input tnum"
              placeholder="e.g. 1"
            />
          </Field>
        </div>

        <Field label="Strength (optional)">
          <input
            name="strength"
            value={strength}
            onChange={(e) => setStrength(e.target.value)}
            className="input"
            placeholder="e.g. 25 mg"
          />
        </Field>

        <Field label="Concentration (optional)">
          <div className="flex items-center gap-2">
            <input
              name="concentration_units_per_ml"
              type="number"
              step="any"
              inputMode="decimal"
              value={concentration}
              onChange={(e) => setConcentration(e.target.value)}
              className="input tnum"
              placeholder="e.g. 40"
            />
            <span className="shrink-0 text-[0.8125rem] text-muted">units / mL</span>
          </div>
          <p className="mt-1.5 text-[0.8125rem] text-muted">
            For liquids dosed in units but bought by volume. U-40 insulin = 40 (a 10 mL
            bottle = 400 units). Lets you log refills by the bottle. Leave blank otherwise.
          </p>
        </Field>

        <Field label="Instructions (optional)">
          <textarea
            name="instructions"
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            rows={2}
            className="input resize-none"
            placeholder="With food, etc."
          />
        </Field>
      </Group>

      {showSchedule && (
        <div>
          <p className="mb-2 px-1 text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-muted">
            Times
          </p>
          <div className="flex flex-col gap-2.5">
            {rows.map((row, i) => (
              <div key={i} className="rounded-row bg-surface p-3.5 shadow-[var(--shadow-sm)]">
                <div className="flex items-center gap-2">
                  <input
                    type="time"
                    value={row.time}
                    onChange={(e) => updateRow(i, { time: e.target.value })}
                    className="input tnum flex-1"
                  />
                  <select
                    value={row.repeat}
                    onChange={(e) => updateRow(i, { repeat: e.target.value as Repeat })}
                    aria-label="Repeats"
                    className="input w-auto flex-1"
                  >
                    {REPEATS.map((r) => (
                      <option key={r.value} value={r.value}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                  {rows.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setRows((rs) => rs.filter((_, idx) => idx !== i))}
                      aria-label="Remove time"
                      className="tap grid size-9 shrink-0 place-items-center rounded-full text-muted hover:bg-surface-2 hover:text-danger"
                    >
                      <XIcon className="size-4" />
                    </button>
                  )}
                </div>

                {row.repeat === "every_n" && (
                  <div className="mt-3 flex items-center gap-2 text-sm text-muted">
                    <span>Every</span>
                    <input
                      type="number"
                      min={2}
                      step={1}
                      value={row.intervalDays}
                      onChange={(e) =>
                        updateRow(i, { intervalDays: Math.max(2, Number(e.target.value) || 2) })
                      }
                      aria-label="Interval in days"
                      className="input tnum w-20"
                    />
                    <span>days</span>
                  </div>
                )}

                {row.repeat === "weekdays" && (
                  <div className="mt-3 flex justify-between gap-1">
                    {DAY_LABELS.map((d, day) => {
                      const on = row.days.length === 0 || row.days.includes(day);
                      return (
                        <button
                          key={day}
                          type="button"
                          onClick={() => toggleDay(i, day)}
                          aria-pressed={on}
                          className={`tap size-8 rounded-full text-[0.8125rem] font-medium ${
                            on ? "bg-accent text-accent-ink" : "bg-surface-2 text-muted"
                          }`}
                        >
                          {d}
                        </button>
                      );
                    })}
                  </div>
                )}

                {row.showDates ? (
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <label className="flex flex-col gap-1 text-[0.75rem] text-muted">
                      Starts
                      <input
                        type="date"
                        value={row.startDate}
                        onChange={(e) => updateRow(i, { startDate: e.target.value })}
                        className="input tnum"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-[0.75rem] text-muted">
                      Ends
                      <input
                        type="date"
                        value={row.endDate}
                        onChange={(e) => updateRow(i, { endDate: e.target.value })}
                        className="input tnum"
                      />
                    </label>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => updateRow(i, { showDates: true })}
                    className="tap mt-2.5 text-[0.8125rem] font-medium text-accent"
                  >
                    + Add a date range
                  </button>
                )}

                <p className="mt-2 text-[0.75rem] text-muted">{rowSummary(row)}</p>
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setRows((rs) => [...rs, newRow("20:00")])}
            className="tap mt-2.5 inline-flex items-center gap-1.5 px-1 text-sm font-semibold text-accent"
          >
            <PlusIcon className="size-4" />
            Add another time or phase
          </button>
          <p className="mt-1.5 px-1 text-[0.75rem] text-muted">
            For a med whose cadence changes over time, add one row per phase — e.g. “every
            day” ending in 3 weeks, plus “every other day” starting then.
          </p>

          <div className="mt-4">
            <Field label="Remind me">
              <select
                name="reminder_lead_minutes"
                defaultValue={String(med?.reminder_lead_minutes ?? 0)}
                className="input"
              >
                <option value="0">At dose time</option>
                <option value="5">5 minutes before</option>
                <option value="10">10 minutes before</option>
                <option value="15">15 minutes before</option>
                <option value="30">30 minutes before</option>
                <option value="60">1 hour before</option>
              </select>
            </Field>
          </div>
        </div>
      )}

      <button
        type="submit"
        disabled={pending}
        className="tap rounded-full bg-accent py-3.5 font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-60"
      >
        {pending ? "Saving…" : med ? "Save changes" : "Add medication"}
      </button>
    </form>
  );
}

function Group({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-4 rounded-card bg-surface p-4 shadow-[var(--shadow-sm)]">
      {children}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[0.8125rem] font-medium text-muted">{label}</span>
      {children}
    </label>
  );
}
