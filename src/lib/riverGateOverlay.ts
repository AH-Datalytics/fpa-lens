/**
 * Overlay Engineering's river gate inspection workbooks
 * (public/data/gate-inspections.json, from scripts/extractGateInspections.py)
 * onto readinessMetrics.riverGateInspections.
 *
 * The cycle is the calendar year (Jan 1 - Dec 31, since Dec 16 2026), and the
 * year is taken from `today` in Central time, not from code: on Jan 1 the card
 * moves to the new year by itself. The extractor publishes one total per year
 * (`cycles`), so the current year's count feeds the card and the previous
 * year's count feeds the "last cycle" text. Nothing needs rolling by hand.
 *
 * Sets `dataAsOf` to the current year's latest reported week, so the card and
 * the home rollup grade river gates on the workbooks' own date instead of the
 * monthly SITREP date. With no week reported yet this year, the card shows its
 * "Underway" state.
 */

export interface GateCycle {
  year: number;
  periodStart: string;
  periodEnd: string;
  completed: number;
  weeksReported: number;
  latestWeekEnding?: string | null;
}

export interface GateInspectionsJson {
  latestWeekEnding?: string | null;
  riverGates?: {
    periodStart: string;
    periodEnd: string;
    completed: number;
    weeksReported: number;
  } | null;
  cycles?: GateCycle[] | null;
}

export interface RiverGateMetrics {
  total: number;
  completed: number;
  percentComplete: number;
  periodStart: string;
  periodEnd: string;
  source: string;
  dataAsOf?: string;
  lastCycleCompleted?: boolean;
  lastCycleLabel?: string;
  lastCycleCount?: number;
}

function weekLabel(iso: string): string {
  const d = new Date(iso + "T00:00:00");
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/** Calendar year of `d` in New Orleans time. */
export function centralYear(d: Date): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", year: "numeric" }).format(d));
}

/** Per-year cycles from the JSON; older outputs carry only `riverGates`. */
function cyclesOf(json: GateInspectionsJson | null | undefined): GateCycle[] {
  if (json?.cycles?.length) return json.cycles;
  const rg = json?.riverGates;
  if (!rg) return [];
  return [{ ...rg, year: Number(rg.periodStart.slice(0, 4)), latestWeekEnding: json?.latestWeekEnding ?? null }];
}

const isCalendarYear = (c: GateCycle) =>
  c.periodStart === `${c.year}-01-01` && c.periodEnd === `${c.year}-12-31`;

export function applyGateInspections<T extends RiverGateMetrics>(
  rg: T,
  json: GateInspectionsJson | null | undefined,
  today: Date = new Date(),
): T {
  const year = centralYear(today);
  rg.periodStart = `${year}-01-01`;
  rg.periodEnd = `${year}-12-31`;

  const cycles = cyclesOf(json).filter(isCalendarYear);
  const prev = cycles.find((c) => c.year === year - 1);
  if (prev) {
    rg.lastCycleLabel = String(year - 1);
    rg.lastCycleCount = Math.min(prev.completed, rg.total);
    rg.lastCycleCompleted = prev.completed >= rg.total;
  } else if (rg.lastCycleLabel !== String(year - 1)) {
    // The curated baseline describes an older year: say nothing rather than
    // claim a completion we have no data for.
    rg.lastCycleLabel = String(year - 1);
    rg.lastCycleCount = undefined;
    rg.lastCycleCompleted = undefined;
  }

  const cur = cycles.find((c) => c.year === year);
  if (!cur || !cur.latestWeekEnding || typeof cur.completed !== "number" || cur.completed < 0) {
    rg.completed = 0;
    rg.percentComplete = 0;
    rg.dataAsOf = undefined;
    return rg;
  }
  const completed = Math.min(cur.completed, rg.total);
  rg.completed = completed;
  rg.percentComplete = rg.total > 0 ? Math.round((completed / rg.total) * 100) : 0;
  rg.dataAsOf = cur.latestWeekEnding;
  rg.source = `Engineering river gate inspection workbooks (week ending ${weekLabel(cur.latestWeekEnding)})`;
  return rg;
}
