"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { clearSupply, setSupply } from "@/lib/actions";
import type { SupplyForecast } from "@/lib/types";
import { daysLeftLabel, onHandLabel, roundQty, unitLabel } from "@/lib/supply";
import { BottleIcon } from "./icons";

export function SupplyCard({
  medId,
  unit,
  lowSupplyDays,
  concentration,
  forecast,
  runOutLabel,
}: {
  medId: string;
  unit: string;
  lowSupplyDays: number;
  /** units per mL for volume-stocked meds (insulin); null = track in dose units. */
  concentration: number | null;
  /** null when supply isn't being tracked for this med. */
  forecast: SupplyForecast | null;
  /** Pre-formatted run-out date (server-side, in app tz), if any. */
  runOutLabel: string | null;
}) {
  const router = useRouter();
  const tracked = forecast != null;
  // When a concentration is set, the on-hand is entered/shown as mL (bottle
  // volume) and converted to the dose unit (units) for tracking.
  const isVolume = concentration != null && concentration > 0;
  const toEntry = (onHandUnits: number) =>
    isVolume ? roundQty(onHandUnits / concentration!) : roundQty(onHandUnits);

  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const [qty, setQty] = useState(forecast ? String(toEntry(forecast.onHand)) : "");
  const [low, setLow] = useState(String(lowSupplyDays));

  // Live preview of the mL → units conversion while editing a volume med.
  const qtyNum = Number(qty);
  const convertedUnits =
    isVolume && qty.trim() !== "" && Number.isFinite(qtyNum)
      ? roundQty(qtyNum * concentration!)
      : null;

  function openEditor() {
    setQty(forecast ? String(toEntry(forecast.onHand)) : "");
    setLow(String(lowSupplyDays));
    setEditing(true);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (qty.trim() === "" || !Number.isFinite(qtyNum)) return;
    setPending(true);
    const fd = new FormData();
    // Always store the dose-unit quantity; convert from mL when volume-stocked.
    fd.set("quantity", String(isVolume ? qtyNum * concentration! : qtyNum));
    fd.set("low_supply_days", low || "7");
    try {
      await setSupply(medId, fd);
      setEditing(false);
      router.refresh();
    } finally {
      setPending(false);
    }
  }

  async function stop() {
    setPending(true);
    try {
      await clearSupply(medId);
      setEditing(false);
      router.refresh();
    } finally {
      setPending(false);
    }
  }

  const tone = forecast?.isOut
    ? "text-danger"
    : forecast?.isLow
      ? "text-warning"
      : "text-ink";
  const days = forecast ? daysLeftLabel(forecast) : null;

  return (
    <section
      className="mb-6 rounded-card bg-surface p-4"
      style={{ boxShadow: "var(--shadow-md), var(--inner-highlight)" }}
    >
      <div className="flex items-center gap-2">
        <span className="grid size-7 place-items-center rounded-full bg-accent-soft text-accent">
          <BottleIcon className="size-[1.1rem]" />
        </span>
        <h2 className="text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-muted">
          Supply
        </h2>
        {tracked && !editing && (
          <button
            type="button"
            onClick={openEditor}
            className="tap ml-auto rounded-full px-3 py-1 text-[0.8125rem] font-semibold text-accent hover:bg-accent-soft"
          >
            Refill / update
          </button>
        )}
      </div>

      {editing ? (
        <form onSubmit={save} className="mt-3 flex flex-col gap-3">
          <label className="flex flex-col gap-1.5">
            <span className="text-[0.8125rem] font-medium text-muted">
              {isVolume ? "Amount on hand (mL)" : `Quantity on hand (${unit})`}
            </span>
            <input
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              inputMode="decimal"
              autoFocus
              placeholder={isVolume ? "e.g. 10 (one bottle)" : "e.g. 30"}
              aria-label={isVolume ? "Amount on hand in mL" : "Quantity on hand"}
              className="input tnum"
            />
            {isVolume && (
              <span className="tnum text-[0.75rem] text-muted">
                {convertedUnits != null
                  ? `${qtyNum} mL × ${concentration} ${unitLabel(unit, 2)}/mL = ${convertedUnits} ${unitLabel(unit, convertedUnits)}`
                  : `${concentration} ${unitLabel(unit, 2)} per mL (e.g. a 10 mL bottle = ${roundQty(10 * concentration!)} ${unitLabel(unit, 2)})`}
              </span>
            )}
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-[0.8125rem] font-medium text-muted">
              Warn me when supply drops to
            </span>
            <div className="flex items-center gap-2">
              <input
                value={low}
                onChange={(e) => setLow(e.target.value)}
                inputMode="numeric"
                aria-label="Low-supply threshold in days"
                className="input tnum w-20"
              />
              <span className="text-sm text-muted">days left</span>
            </div>
          </label>
          <div className="flex items-center gap-2.5 pt-1">
            {tracked && (
              <button
                type="button"
                onClick={stop}
                disabled={pending}
                className="tap mr-auto rounded-full px-3 py-2.5 text-sm font-medium text-danger hover:bg-danger-soft disabled:opacity-60"
              >
                Stop tracking
              </button>
            )}
            <button
              type="button"
              onClick={() => setEditing(false)}
              disabled={pending}
              className="tap rounded-full px-4 py-2.5 text-sm font-medium text-muted hover:bg-surface-2"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={pending || qty.trim() === ""}
              className="tap rounded-full bg-accent px-5 py-2.5 text-sm font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-60"
            >
              {pending ? "Saving…" : "Save"}
            </button>
          </div>
        </form>
      ) : tracked && forecast ? (
        <div className="mt-2.5">
          {(() => {
            const onHandText = isVolume
              ? `${onHandLabel(forecast, unit)} · ${roundQty(forecast.onHand / concentration!)} mL`
              : onHandLabel(forecast, unit);
            return (
              <>
                <p className={`text-[1.375rem] font-semibold leading-tight ${tone}`}>
                  {days ?? onHandText}
                </p>
                <p className="tnum mt-1 text-[0.8125rem] text-muted">
                  {[
                    days != null ? onHandText : null,
                    forecast.dosesRemaining != null && !forecast.beyondHorizon
                      ? `≈ ${forecast.dosesRemaining} ${unitLabel("dose", forecast.dosesRemaining)} left`
                      : null,
                    runOutLabel ? `runs out ${runOutLabel}` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </>
            );
          })()}
          {(forecast.isLow || forecast.isOut) && (
            <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-warning-soft px-3 py-1 text-[0.8125rem] font-medium text-warning">
              {forecast.isOut ? "Out of stock — refill needed" : "Running low — time to refill soon"}
            </p>
          )}
        </div>
      ) : (
        <div className="mt-2.5">
          <p className="text-[0.8125rem] text-muted">
            Track how much you have on hand and we&apos;ll forecast the days of supply left
            and warn you before you run out.
          </p>
          <button
            type="button"
            onClick={openEditor}
            className="tap mt-3 inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-hover"
          >
            <BottleIcon className="size-4" />
            Track supply
          </button>
        </div>
      )}
    </section>
  );
}
