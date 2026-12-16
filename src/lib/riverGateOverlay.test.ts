import { describe, it, expect } from "vitest";
import { applyGateInspections, centralYear, type RiverGateMetrics } from "./riverGateOverlay";

const base = (): RiverGateMetrics => ({
  total: 84,
  completed: 0,
  percentComplete: 0,
  periodStart: "2026-01-01",
  periodEnd: "2026-12-31",
  source: "Engineering inspection workbooks",
  lastCycleCompleted: true,
  lastCycleLabel: "2025",
});

const cycle = (year: number, completed: number, latestWeekEnding: string) => ({
  year,
  periodStart: `${year}-01-01`,
  periodEnd: `${year}-12-31`,
  completed,
  weeksReported: 5,
  latestWeekEnding,
});

const json = {
  latestWeekEnding: "2026-12-10",
  riverGates: { periodStart: "2026-01-01", periodEnd: "2026-12-31", completed: 83, weeksReported: 10 },
  cycles: [cycle(2026, 83, "2026-12-10")],
};

const dec2026 = new Date("2026-12-16T18:00:00Z");
const jan2027 = new Date("2027-01-05T18:00:00Z");

describe("applyGateInspections", () => {
  it("sets the current year's count, percent and log date", () => {
    const rg = applyGateInspections(base(), json, dec2026);
    expect(rg.completed).toBe(83);
    expect(rg.percentComplete).toBe(99);
    expect(rg.dataAsOf).toBe("2026-12-10");
    expect(rg.source).toContain("Dec 10, 2026");
    expect(rg.lastCycleLabel).toBe("2025");
    expect(rg.lastCycleCompleted).toBe(true); // curated, no 2025 data
  });

  it("rolls to the new year on its own, with last year as the prior cycle", () => {
    const rg = applyGateInspections(base(), json, jan2027);
    expect(rg.periodStart).toBe("2027-01-01");
    expect(rg.periodEnd).toBe("2027-12-31");
    expect(rg.completed).toBe(0);
    expect(rg.dataAsOf).toBeUndefined();
    expect(rg.lastCycleLabel).toBe("2026");
    expect(rg.lastCycleCount).toBe(83);
    expect(rg.lastCycleCompleted).toBe(false);
  });

  it("picks up the new year's count once a 2027 week is reported", () => {
    const j = { ...json, cycles: [...json.cycles, cycle(2027, 4, "2027-01-14")] };
    const rg = applyGateInspections(base(), j, new Date("2027-01-20T18:00:00Z"));
    expect(rg.completed).toBe(4);
    expect(rg.dataAsOf).toBe("2027-01-14");
  });

  it("drops a stale curated prior cycle it has no data for", () => {
    const rg = applyGateInspections(base(), { cycles: [] }, new Date("2028-03-01T18:00:00Z"));
    expect(rg.lastCycleLabel).toBe("2027");
    expect(rg.lastCycleCompleted).toBeUndefined();
  });

  it("reads older outputs that carry only riverGates", () => {
    const { cycles: _c, ...old } = json;
    const rg = applyGateInspections(base(), old, dec2026);
    expect(rg.completed).toBe(83);
  });

  it("caps at the gate total", () => {
    const rg = applyGateInspections(base(), { cycles: [cycle(2026, 90, "2026-12-10")] }, dec2026);
    expect(rg.completed).toBe(84);
    expect(rg.percentComplete).toBe(100);
  });

  it("uses New Orleans time for the year boundary", () => {
    expect(centralYear(new Date("2027-01-01T03:00:00Z"))).toBe(2026); // 9pm Dec 31 CST
    expect(centralYear(new Date("2027-01-01T07:00:00Z"))).toBe(2027);
  });
});
