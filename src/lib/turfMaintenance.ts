/**
 * Per-zone monthly progress helpers for the Turf Maintenance page.
 *
 * The page reports against a "reporting month" (e.g. April 2026). Each zone
 * has a monthly target in acres (zone acres × cycles per month). Progress is
 * the sum of reach acreage weighted by reach-level cumulative cycle %
 * complete from the maintenance team's weekly workbook.
 *
 * KPI is pace-adjusted: when the month is in flight, expected progress is
 * scaled by elapsed-fraction-of-month so a zone reads on-pace if it's
 * keeping up with the calendar, not red on day 5 and green on day 30.
 */
import type {
  OldGrassCuttingZone,
  OtherDistrictZone,
  Reach,
  ReportingMonth,
} from "@/data/grassCutting";

export type AnyZone = OldGrassCuttingZone | OtherDistrictZone;
export type KpiLevel = "green" | "amber" | "red";

/**
 * Winter maintenance cycle (Levee Maintenance Administrator, Dec 3 2026,
 * after consulting the turf supervisor): from November 1 to April 1 every
 * year, each zone's target is ONE cycle per month, and that cycle can be a
 * tractor cut or a string (weed-eater) cut. Turf growth slows in the cooler,
 * drier months and crews shift to string cutting, herbicide and tree work.
 * The regular per-zone frequency (`zone.monthlyFrequency`) resumes in April
 * automatically; nobody has to flip anything. Zones already at 1x/mo
 * (Lake Borgne Basin) are unchanged.
 */
export const WINTER_CYCLES_PER_MONTH = 1;

/** True for November through March (1-indexed months). */
export function isWinterMonth(month: number): boolean {
  return month >= 11 || month <= 3;
}

export function isWinterSchedule(reportingMonth: ReportingMonth): boolean {
  return isWinterMonth(reportingMonth.month);
}

/** Cycles per month the zone is graded against in the given reporting month. */
export function targetCyclesPerMonth(zone: AnyZone, reportingMonth: ReportingMonth): number {
  return isWinterSchedule(reportingMonth)
    ? Math.min(zone.monthlyFrequency, WINTER_CYCLES_PER_MONTH)
    : zone.monthlyFrequency;
}

export function monthlyTargetAcres(zone: AnyZone, reportingMonth: ReportingMonth): number {
  return Math.round(zone.acres * targetCyclesPerMonth(zone, reportingMonth));
}

export function reachContribution(reach: Reach): number {
  return reach.acres * (reach.cycle1Pct + (reach.cycle2Pct ?? 0));
}

export function monthAcresDone(zone: AnyZone): number {
  return Math.round(zone.reaches.reduce((s, r) => s + reachContribution(r), 0));
}

/**
 * Position 0..1 of the Cycle 1 milestone on the monthly progress bar.
 * For 1×/mo zones, and every zone under the winter schedule, returns null (no
 * intermediate tick — the full bar is the cycle).
 */
export function cycle1TickPosition(zone: AnyZone, reportingMonth: ReportingMonth): number | null {
  const cycles = targetCyclesPerMonth(zone, reportingMonth);
  if (cycles <= 1) return null;
  return 1 / cycles;
}

/**
 * Today's elapsed fraction of the reporting month (0..1). Used to scale
 * the expected target when the month is still in flight.
 */
function elapsedFraction(month: ReportingMonth, today: Date): number {
  const monthStart = new Date(month.year, month.month - 1, 1);
  const monthEnd = new Date(month.year, month.month, 0); // last day of month
  const totalDays = monthEnd.getDate();
  if (today < monthStart) return 0;
  if (today > monthEnd) return 1;
  const elapsedDays = today.getDate();
  return Math.min(1, elapsedDays / totalDays);
}

export interface MonthlyKpi {
  done: number;
  target: number;
  /** Raw fraction of monthly target completed (0..1+). */
  progressFraction: number;
  /** Pace-adjusted fraction (done / expected-by-today). null when month complete. */
  paceFraction: number | null;
  level: KpiLevel;
  badgeLabel: string;
}

/**
 * System-wide rollup shared by the home readiness rollup, the infrastructure
 * turf card and the turf page header, so the three never disagree.
 *
 * Zones with no reported actuals for the month (`hasReportedData=false`, i.e.
 * nothing logged yet on the month's tab) are "awaiting weekly update": they
 * are excluded from both the numerator and the denominator rather than read
 * as Behind. Per the Regional Director (Oct 7 2026) a zone with no entry a
 * few days into the month is a reporting lag, not missed mowing. `level` is
 * null when no zone has reported yet.
 */
export interface SystemTurfRollup {
  onPace: number;
  reporting: number;
  awaiting: number;
  total: number;
  ratio: number;
  level: KpiLevel | null;
  badgeLabel: string;
}

export function computeSystemTurfRollup(
  zones: AnyZone[],
  reportingMonth: ReportingMonth,
  today: Date = new Date(),
): SystemTurfRollup {
  let onPace = 0;
  let reporting = 0;
  for (const zone of zones) {
    if (!zone.hasReportedData) continue;
    reporting += 1;
    if (computeMonthlyKpi(zone, reportingMonth, today).level === "green") onPace += 1;
  }
  const awaiting = zones.length - reporting;
  if (reporting === 0) {
    return { onPace, reporting, awaiting, total: zones.length, ratio: 0, level: null, badgeLabel: "Awaiting update" };
  }
  const ratio = (onPace / reporting) * 100;
  const level: KpiLevel = ratio >= 90 ? "green" : ratio >= 80 ? "amber" : "red";
  const badgeLabel = level === "green" ? "On pace" : level === "amber" ? "Watch" : "Behind";
  return { onPace, reporting, awaiting, total: zones.length, ratio, level, badgeLabel };
}

export function computeMonthlyKpi(
  zone: AnyZone,
  reportingMonth: ReportingMonth,
  today: Date = new Date(),
): MonthlyKpi {
  const target = monthlyTargetAcres(zone, reportingMonth);
  const done = monthAcresDone(zone);
  const progressFraction = target > 0 ? done / target : 0;

  // When the month is complete, compare to full target. When in flight,
  // compare to where we should be by today's date.
  let paceFraction: number | null;
  let assessFraction: number;
  if (reportingMonth.isComplete) {
    paceFraction = null;
    assessFraction = progressFraction;
  } else {
    const elapsed = elapsedFraction(reportingMonth, today);
    const expected = elapsed > 0 ? elapsed : 1;
    paceFraction = progressFraction / expected;
    assessFraction = paceFraction;
  }

  let level: KpiLevel;
  let badgeLabel: string;
  if (assessFraction >= 0.9) {
    level = "green";
    badgeLabel = "On pace";
  } else if (assessFraction >= 0.8) {
    level = "amber";
    badgeLabel = "At risk";
  } else {
    level = "red";
    badgeLabel = "Behind";
  }

  return { done, target, progressFraction, paceFraction, level, badgeLabel };
}
