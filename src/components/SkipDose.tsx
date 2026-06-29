"use client";

import { useState } from "react";
import { skipDose } from "@/lib/actions";
import { BottomSheet, useSheet } from "./BottomSheet";
import { GiverField } from "./GiverField";

const GIVER_KEY = "pawscriptions_giver";

const pad = (n: number) => String(n).padStart(2, "0");
function nowParts() {
  const d = new Date();
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  };
}

/**
 * Record a scheduled dose as deliberately skipped (vomited it back up, vet said
 * hold). A peer of GiveDose on each due row — its own visible action, not buried
 * inside the give flow. The reason is optional and rides along in `notes`.
 */
export function SkipDose({
  medicationId,
  medicationName,
  scheduledFor,
  strength,
  initialDate,
  initialTime,
}: {
  medicationId: string;
  medicationName: string;
  scheduledFor?: string;
  strength?: string | null;
  initialDate?: string; // "YYYY-MM-DD" in app tz
  initialTime?: string; // "HH:MM" in app tz
}) {
  const { open, show, openSheet: mountSheet, closeSheet } = useSheet();
  const [pending, setPending] = useState(false);
  const [reason, setReason] = useState("");
  const [givenBy, setGivenBy] = useState("");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");

  function openSheet() {
    setReason("");
    setGivenBy(typeof window !== "undefined" ? localStorage.getItem(GIVER_KEY) ?? "" : "");
    const now = nowParts();
    setDate(initialDate || now.date);
    setTime(initialTime || now.time);
    mountSheet();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    const fd = new FormData();
    fd.set("medication_id", medicationId);
    if (scheduledFor) fd.set("scheduled_for", scheduledFor);
    if (date && time) {
      fd.set("given_date", date);
      fd.set("given_time", time);
    }
    if (givenBy) {
      fd.set("given_by", givenBy);
      localStorage.setItem(GIVER_KEY, givenBy);
    }
    if (reason) fd.set("notes", reason); // the skip reason
    try {
      await skipDose(fd);
      closeSheet();
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <button
        onClick={openSheet}
        className="tap shrink-0 rounded-full px-3.5 py-2 text-sm font-medium text-muted hover:bg-surface-2 hover:text-ink"
        aria-label={`Skip dose for ${medicationName}`}
      >
        Skip
      </button>

      {open && (
        <BottomSheet show={show} onClose={closeSheet} label={`Skip dose for ${medicationName}`}>
        <form onSubmit={submit}>
          <div className="mb-3">
            <p className="text-[0.75rem] font-medium uppercase tracking-[0.06em] text-muted">
              Skip dose
            </p>
            <p className="truncate text-lg font-semibold text-ink">
              {medicationName}
              {strength && <span className="ml-1.5 text-sm font-normal text-muted">{strength}</span>}
            </p>
          </div>

          <p className="mb-4 text-[0.8125rem] text-muted">
            Records that this dose was intentionally not given — it won&apos;t count as missed
            and uses no supply.
          </p>

          <div className="mb-3 flex items-center justify-between gap-3 rounded-row bg-surface-2 p-3">
            <span className="text-sm font-medium text-muted">Time</span>
            <input
              type="time"
              value={time}
              onChange={(e) => setTime(e.target.value)}
              aria-label="Time"
              className="input tnum w-auto"
            />
          </div>

          <GiverField initial={givenBy} onChange={setGivenBy} />
          <label className="mb-4 block">
            <span className="sr-only">Reason</span>
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Reason (optional) — vomited, vet hold…"
              className="input"
            />
          </label>

          <div className="flex gap-2.5">
            <button
              type="button"
              onClick={closeSheet}
              className="tap rounded-full px-5 py-3 text-sm font-medium text-muted hover:bg-surface-2"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={pending}
              className="tap flex-1 rounded-full bg-surface-3 py-3 text-sm font-semibold text-ink hover:bg-border-strong disabled:opacity-60"
            >
              {pending ? "Saving…" : "Confirm skip"}
            </button>
          </div>
        </form>
        </BottomSheet>
      )}
    </>
  );
}
