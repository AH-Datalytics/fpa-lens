import { describe, expect, it } from "vitest";
import {
  computeMonthlyKpi,
  cycle1TickPosition,
  isWinterMonth,
  monthlyTargetAcres,
  targetCyclesPerMonth,
  type AnyZone,
} from "./turfMaintenance";
import type { ReportingMonth } from "@/data/grassCutting";

const month = (m: number, isComplete = true): ReportingMonth => ({
  label: `M${m}`,
  year: m >= 11 ? 2026 : 2027,
  month: m,
  isComplete,
});

const zone = (monthlyFrequency: number, c1: number, c2: number | null): AnyZone => ({
  key: "Z",
  name: "Zone",
  color: "#000",
  darkBackground: false,
  acres: 100,
  operators: 1,
  monthlyFrequency,
  reaches: [{ name: "R", acres: 100, cycle1Pct: c1, cycle2Pct: c2 }],
  hasReportedData: true,
  lastCycle: { startDate: "", completionDate: "", totalDays: 0, calendarDays: 0 },
});

describe("winter maintenance schedule", () => {
  it("runs November through March", () => {
    expect([11, 12, 1, 2, 3].every(isWinterMonth)).toBe(true);
    expect([4, 5, 6, 7, 8, 9, 10].some(isWinterMonth)).toBe(false);
  });

  it("drops every zone to one cycle per month in winter and restores it in April", () => {
    expect(targetCyclesPerMonth(zone(2, 0, 0), month(11))).toBe(1);
    expect(targetCyclesPerMonth(zone(1.5, 0, 0), month(2))).toBe(1);
    expect(targetCyclesPerMonth(zone(1, 0, null), month(12))).toBe(1);
    expect(targetCyclesPerMonth(zone(2, 0, 0), month(4))).toBe(2);
    expect(targetCyclesPerMonth(zone(1.5, 0, 0), month(10))).toBe(1.5);
    expect(monthlyTargetAcres(zone(2, 0, 0), month(12))).toBe(100);
    expect(monthlyTargetAcres(zone(2, 0, 0), month(4))).toBe(200);
  });

  it("grades one full cycle as on pace in winter but behind in April", () => {
    const z = zone(2, 1, 0);
    expect(computeMonthlyKpi(z, month(12)).level).toBe("green");
    expect(computeMonthlyKpi(z, month(4)).level).toBe("red");
  });

  it("credits a winter cut logged in either cycle column", () => {
    expect(computeMonthlyKpi(zone(2, 0, 1), month(1)).level).toBe("green");
  });

  it("hides the Cycle 1 tick in winter", () => {
    expect(cycle1TickPosition(zone(2, 0, 0), month(11))).toBeNull();
    expect(cycle1TickPosition(zone(2, 0, 0), month(5))).toBe(0.5);
  });
});
