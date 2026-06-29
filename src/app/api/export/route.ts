import { NextRequest, NextResponse } from "next/server";
import { DateTime } from "luxon";
import { getHistory, getMedicationsWithSchedules } from "@/lib/data";
import { appTimezone, dogName } from "@/lib/env";

export const dynamic = "force-dynamic";

/** RFC-4180 field escaping: wrap in quotes and double any embedded quotes. */
function csvField(value: string | number | null | undefined): string {
  const s = value == null ? "" : String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Export dose history as CSV for the vet. Auth is handled by the route guard
 * (this path isn't in proxy.ts's public allowlist, so it needs the session
 * cookie). Honors the same med/from/to filters as the History page.
 */
export async function GET(req: NextRequest) {
  const tz = appTimezone();
  const sp = req.nextUrl.searchParams;
  const med = sp.get("med") || undefined;
  const from = sp.get("from") || undefined;
  const to = sp.get("to") || undefined;

  const fromIso = from
    ? DateTime.fromISO(from, { zone: tz }).startOf("day").toUTC().toISO()!
    : undefined;
  const toIso = to
    ? DateTime.fromISO(to, { zone: tz }).endOf("day").toUTC().toISO()!
    : undefined;

  const [meds, logs] = await Promise.all([
    getMedicationsWithSchedules(),
    getHistory({ medicationId: med, from: fromIso, to: toIso, limit: 100000 }),
  ]);
  const nameOf = new Map(meds.map((m) => [m.id, m.name]));

  const header = [
    "Date",
    "Time",
    "Medication",
    "Status",
    "Dose",
    "Unit",
    "Given by",
    "Notes",
  ];
  // Oldest-first reads naturally as a chronological record for the vet.
  const rows = [...logs].reverse().map((log) => {
    const dt = DateTime.fromISO(log.given_at).setZone(tz);
    return [
      dt.toFormat("yyyy-LL-dd"),
      dt.toFormat("HH:mm"),
      nameOf.get(log.medication_id) ?? "",
      log.status === "skipped" ? "Skipped" : "Given",
      log.dose_amount ?? "",
      log.unit ?? "",
      log.given_by ?? "",
      log.notes ?? "",
    ];
  });

  const csv = [header, ...rows]
    .map((r) => r.map(csvField).join(","))
    .join("\r\n");

  const today = DateTime.now().setZone(tz).toFormat("yyyy-LL-dd");
  const dog = dogName().toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const filename = `${dog}-dose-history-${today}.csv`;

  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
