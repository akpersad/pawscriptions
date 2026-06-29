import { notFound } from "next/navigation";
import { DateTime } from "luxon";
import { AppShell } from "@/components/AppShell";
import { MedicationForm } from "@/components/MedicationForm";
import { MedActions } from "@/components/MedActions";
import { SupplyCard } from "@/components/SupplyCard";
import { getDailyPlans, getMedication, getMedicationSupply } from "@/lib/data";
import { nowInAppTz } from "@/lib/schedule";
import { appTimezone } from "@/lib/env";
import { updateMedication } from "@/lib/actions";

export const dynamic = "force-dynamic";

export default async function EditMedicationPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const med = await getMedication(id);
  if (!med) notFound();

  const now = nowInAppTz();
  const plans = await getDailyPlans(now.toISODate()!);
  const supply = (await getMedicationSupply([med], plans, now)).get(med.id) ?? null;
  const runOutLabel = supply?.runOutDate
    ? DateTime.fromISO(supply.runOutDate, { zone: appTimezone() }).toFormat("LLL d")
    : null;

  return (
    <AppShell title="Edit medication" subtitle={med.name} back={{ href: "/medications" }}>
      <SupplyCard
        medId={med.id}
        unit={med.unit}
        lowSupplyDays={med.low_supply_days}
        concentration={med.concentration_units_per_ml}
        forecast={supply}
        runOutLabel={runOutLabel}
      />
      <MedicationForm med={med} action={updateMedication.bind(null, med.id)} />
      <MedActions id={med.id} active={med.active} />
    </AppShell>
  );
}
