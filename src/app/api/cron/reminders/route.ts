import { NextRequest, NextResponse } from "next/server";
import { DateTime } from "luxon";
import { getSupabase } from "@/lib/supabase";
import {
  getDailyPlans,
  getMedicationSupply,
  getMedicationsWithSchedules,
  getScheduledLogsForDay,
} from "@/lib/data";
import {
  buildDoseSlots,
  dueNowSlots,
  escalationSlots,
  nowInAppTz,
} from "@/lib/schedule";
import { daysLeftLabel } from "@/lib/supply";
import { sendToAll } from "@/lib/push";
import { dogName } from "@/lib/env";
import type { DoseSlot, Medication, SupplyForecast } from "@/lib/types";

export const dynamic = "force-dynamic";

function authorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const fromQuery = req.nextUrl.searchParams.get("secret");
  const fromHeader = req.headers.get("authorization")?.replace("Bearer ", "");
  return fromQuery === secret || fromHeader === secret;
}

/**
 * Claim slots in notifications_sent so a given (med, slot, kind) is only ever
 * notified once, even across concurrent cron runs. Returns the slots this run
 * actually claimed (i.e. should send for).
 */
async function claimSlots(
  supabase: ReturnType<typeof getSupabase>,
  slots: DoseSlot[],
  kind: string,
  sentKeys: Set<string>,
): Promise<DoseSlot[]> {
  const claimed: DoseSlot[] = [];
  for (const slot of slots) {
    const key = `${slot.medication.id}|${DateTime.fromISO(slot.scheduledFor).toMillis()}|${kind}`;
    if (sentKeys.has(key)) continue;
    const { error } = await supabase.from("notifications_sent").insert({
      medication_id: slot.medication.id,
      scheduled_for: slot.scheduledFor,
      kind,
    });
    if (error) continue; // already claimed by a concurrent run
    claimed.push(slot);
  }
  return claimed;
}

/** Group slots by dose time and send one push per group. */
async function sendGrouped(
  slots: DoseSlot[],
  copy: (group: DoseSlot[]) => string,
  tagPrefix: string,
): Promise<number> {
  const groups = new Map<string, DoseSlot[]>();
  for (const slot of slots) {
    const k = DateTime.fromISO(slot.scheduledFor).toMillis().toString();
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(slot);
  }
  let sent = 0;
  for (const [millis, group] of groups) {
    await sendToAll({
      title: "Pawscriptions",
      body: copy(group),
      tag: `${tagPrefix}|${millis}`,
      url: "/",
    });
    sent++;
  }
  return sent;
}

async function run(req: NextRequest) {
  if (!authorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const now = nowInAppTz();
  const windowMinutes = Number(req.nextUrl.searchParams.get("window") ?? 5);
  // Overdue escalation: re-nudge a still-unlogged dose this many minutes after
  // its time (0 disables). The low-supply digest fires once at this local hour.
  const overdueAfter = Number(req.nextUrl.searchParams.get("overdue") ?? 30);
  const lowHour = Number(req.nextUrl.searchParams.get("lowHour") ?? 9);

  const [meds, logs, plans] = await Promise.all([
    getMedicationsWithSchedules({ activeOnly: true }),
    getScheduledLogsForDay(now),
    getDailyPlans(now.toISODate()!),
  ]);

  const slots = buildDoseSlots(meds, logs, plans, now);
  const due = dueNowSlots(slots, now, windowMinutes);
  const overdue =
    overdueAfter > 0 ? escalationSlots(slots, now, overdueAfter, windowMinutes) : [];

  const supabase = getSupabase();
  // Which (med, slot, kind) have we already notified about today?
  const dayStart = now.startOf("day").toUTC().toISO()!;
  const dayEnd = now.endOf("day").toUTC().toISO()!;
  const { data: already } = await supabase
    .from("notifications_sent")
    .select("medication_id, scheduled_for, kind")
    .gte("scheduled_for", dayStart)
    .lte("scheduled_for", dayEnd);
  const sentKeys = new Set(
    (already ?? []).map(
      (r) =>
        `${r.medication_id}|${DateTime.fromISO(r.scheduled_for).toMillis()}|${r.kind ?? "reminder"}`,
    ),
  );

  // 1) On-time reminders.
  const claimedReminders = await claimSlots(supabase, due, "reminder", sentKeys);
  const sentReminders = await sendGrouped(claimedReminders, reminderBody, "due");

  // 2) Overdue escalation nudges.
  const claimedOverdue = await claimSlots(supabase, overdue, "overdue", sentKeys);
  const sentOverdue = await sendGrouped(claimedOverdue, overdueBody, "overdue");

  // 3) Low-supply digest — once per low med per day, at lowHour local time.
  let sentLowSupply = 0;
  let lowCount = 0;
  if (now.hour === lowHour) {
    const supply = await getMedicationSupply(meds, plans, now);
    const lowMeds = meds
      .map((m) => ({ med: m as Medication, f: supply.get(m.id) }))
      .filter((x): x is { med: Medication; f: SupplyForecast } =>
        Boolean(x.f && (x.f.isLow || x.f.isOut)),
      );
    lowCount = lowMeds.length;
    const anchorIso = now.startOf("day").set({ hour: lowHour }).toUTC().toISO()!;
    const toClaim: { med: Medication; f: SupplyForecast }[] = [];
    for (const item of lowMeds) {
      const key = `${item.med.id}|${DateTime.fromISO(anchorIso).toMillis()}|low_supply`;
      if (sentKeys.has(key)) continue;
      const { error } = await supabase.from("notifications_sent").insert({
        medication_id: item.med.id,
        scheduled_for: anchorIso,
        kind: "low_supply",
      });
      if (error) continue;
      toClaim.push(item);
    }
    if (toClaim.length > 0) {
      await sendToAll({
        title: "Pawscriptions",
        body: lowSupplyBody(toClaim),
        tag: `low|${DateTime.fromISO(anchorIso).toMillis()}`,
        url: "/medications",
      });
      sentLowSupply = 1;
    }
  }

  return NextResponse.json({
    checked: slots.length,
    due: due.length,
    overdue: overdue.length,
    low: lowCount,
    sent: sentReminders + sentOverdue + sentLowSupply,
    sentReminders,
    sentOverdue,
    sentLowSupply,
  });
}

/**
 * Reminder copy that scales with how many meds are due at the same time:
 *  1 → the med (with dose); 2 → "Dog: A and B"; 3+ → "Dog has N meds due".
 */
function reminderBody(group: DoseSlot[]): string {
  const timeLabel = group[0].timeLabel;
  const dog = dogName();
  if (group.length === 1) {
    const s = group[0];
    const dose = s.plannedDose != null ? ` (${s.plannedDose} ${s.medication.unit})` : "";
    return `Time for ${s.medication.name}${dose} — ${timeLabel}`;
  }
  if (group.length === 2) {
    return `${dog}: ${group[0].medication.name} and ${group[1].medication.name} — ${timeLabel}`;
  }
  return `${dog} has ${group.length} meds due — ${timeLabel}`;
}

/** Gentle overdue nudge for a dose still unlogged past its time. */
function overdueBody(group: DoseSlot[]): string {
  const timeLabel = group[0].timeLabel;
  const dog = dogName();
  if (group.length === 1) {
    return `Still due: ${group[0].medication.name} from ${timeLabel} — not logged yet`;
  }
  return `${dog} has ${group.length} doses from ${timeLabel} still not logged`;
}

/** Once-daily low-supply digest copy. */
function lowSupplyBody(items: { med: Medication; f: SupplyForecast }[]): string {
  const dog = dogName();
  if (items.length === 1) {
    const { med, f } = items[0];
    if (f.isOut) return `${med.name} is out of stock — time to refill`;
    return `${med.name} is running low — ${daysLeftLabel(f) ?? "refill soon"}`;
  }
  if (items.length === 2) {
    return `${dog}: ${items[0].med.name} and ${items[1].med.name} are running low`;
  }
  return `${dog} has ${items.length} meds running low on supply`;
}

export async function GET(req: NextRequest) {
  return run(req);
}
export async function POST(req: NextRequest) {
  return run(req);
}
