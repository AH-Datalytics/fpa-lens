#!/usr/bin/env python3
"""
Extract weekly river gate inspection counts from Engineering's running workbook.

Reads:  the inspection workbook Engineering keeps in SharePoint
        (FPA Lens Data/Engineering/Inspections), in either of two layouts:

        1. Weekly log (the original Nov 2026 proposal), one row per week:
           Week Ending | River Gates Inspected (this week) | Valves Exercised
           (this week) | Issues Found | Follow-up Needed | Notes

        2. Gate grid (what Engineering actually uploaded, Dec 2026,
           river-gates_YYYY.xlsx): one tab per month, a "Week N Ending:" row
           with the week-ending dates under it, a header row of
           "Week N Inspected" / "Week N Notes" columns, then one row per gate
           (EB00, EB01, ...). A gate counts as inspected in a week when its
           "Week N Inspected" cell is filled (normally the inspection date).
           The cycle total is DISTINCT gates inspected, so a gate inspected
           twice in a cycle counts once.
Writes: public/data/gate-inspections.json

Weekly-log columns are found by header text, not position, so Engineering can
reorder or relabel them ("River Gates Inspected This Week" and "River Gates Inspected"
both match). Counts are PER WEEK and are summed over the calendar-year
river gate cycle the latest week falls in.

PUBLIC REPO: only dates and numeric counts are published. Issues Found,
Follow-up Needed and Notes are free text that can name people or describe
defects at specific structures, so they are never read into the output. Gate
IDs from the grid layout are used only to de-duplicate and never published.

Usage:
  python3 scripts/extractGateInspections.py [workbook.xlsx ...]
  (every workbook in the SharePoint folder is passed; grid workbooks are merged)
"""
import datetime as dt
import json
import os
import re
import sys

import openpyxl

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_INPUT = os.path.join(REPO_ROOT, "data/sources/inspections/gate-inspections.xlsx")
OUTPUT_PATH = os.path.join(REPO_ROOT, "public/data/gate-inspections.json")

# 84 river gates, each inspected once per calendar year (cycle_for). Must match
# riverGateInspections in siteData.ts.
RIVER_GATE_TOTAL = 84


def norm(v):
    return re.sub(r"\s+", " ", str(v or "")).strip().lower()


def find_columns(ws):
    """Locate the header row and the three columns we read. Returns
    (header_row_index, {week, gates, valves}) or raises."""
    for r_idx, row in enumerate(ws.iter_rows(min_row=1, max_row=15, values_only=True), start=1):
        cols = {}
        for c_idx, v in enumerate(row):
            h = norm(v)
            if "week" in h and ("ending" in h or "end" in h):
                cols.setdefault("week", c_idx)
            elif "river gate" in h or ("gate" in h and "inspect" in h):
                cols.setdefault("gates", c_idx)
            elif "valve" in h:
                cols.setdefault("valves", c_idx)
        if "week" in cols and "gates" in cols:
            return r_idx, cols
    raise SystemExit("ERROR: no header row with 'Week Ending' and 'River Gates Inspected' in the first 15 rows")


def as_date(v):
    if isinstance(v, dt.datetime):
        return v.date()
    if isinstance(v, dt.date):
        return v
    if isinstance(v, str):
        for fmt in ("%m/%d/%Y", "%Y-%m-%d", "%m/%d/%y"):
            try:
                return dt.datetime.strptime(v.strip(), fmt).date()
            except ValueError:
                pass
    return None


def as_count(v, warnings, label):
    """Non-negative whole number, or None for a blank cell."""
    if v is None or (isinstance(v, str) and not v.strip()):
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        warnings.append(f"{label}: '{v}' is not a number, ignored")
        return None
    if f < 0 or f != int(f):
        warnings.append(f"{label}: {v} is not a whole count, ignored")
        return None
    return int(f)


WEEK_INSPECTED_RE = re.compile(r"week\s*(\d+)\s*inspected")
WEEK_ENDING_RE = re.compile(r"week\s*(\d+)\s*end")
# Cell text that means "not inspected" in a gate-grid week column.
NOT_INSPECTED = {"", "-", "n/a", "na", "no", "none", "not inspected"}


def as_long_date(v):
    """Week-ending cells in the grid layout are text like 'Oct 1, 2026'."""
    d = as_date(v)
    if d is None and isinstance(v, str):
        for fmt in ("%b %d, %Y", "%B %d, %Y", "%b %d %Y"):
            try:
                return dt.datetime.strptime(v.strip(), fmt).date()
            except ValueError:
                pass
    return d


def parse_grid_sheet(ws, warnings):
    """One month tab of the gate-grid layout. Returns
    [(week_ending, gate_id)] for every filled "Week N Inspected" cell, or None
    if the tab is not in this layout."""
    rows = list(ws.iter_rows(min_row=1, max_row=min(ws.max_row or 0, 400), values_only=True))
    header_idx, week_cols = None, {}
    for i, row in enumerate(rows[:15]):
        cols = {}
        for c, v in enumerate(row):
            m = WEEK_INSPECTED_RE.search(norm(v))
            if m:
                cols[int(m.group(1))] = c
        if cols:
            header_idx, week_cols = i, cols
            break
    if header_idx is None:
        return None

    # Week-ending dates: the "Week N Ending:" label row, dates either beside
    # the label or in the same column on the row below it.
    week_end = {}
    for i in range(header_idx):
        for c, v in enumerate(rows[i]):
            m = WEEK_ENDING_RE.search(norm(v))
            if not m:
                continue
            n = int(m.group(1))
            below = rows[i + 1][c] if i + 1 < header_idx and c < len(rows[i + 1]) else None
            beside = rows[i][c + 1] if c + 1 < len(rows[i]) else None
            d = as_long_date(below) or as_long_date(beside)
            if d:
                week_end[n] = d
    missing = sorted(n for n in week_cols if n not in week_end)
    if missing:
        warnings.append(f"tab '{ws.title}': no week-ending date for week(s) {missing}; those columns ignored")

    hits = []
    for row in rows[header_idx + 1:]:
        gate = str(row[0]).strip() if row and row[0] is not None else ""
        # Gate rows have an ID in column A and nothing in "Reporting Basis";
        # the "River gates inspected | This week (count)" summary row is skipped.
        if not gate or (len(row) > 1 and row[1] not in (None, "")):
            continue
        for n, c in week_cols.items():
            if n not in week_end or c >= len(row):
                continue
            v = row[c]
            if v is None or (isinstance(v, str) and norm(v) in NOT_INSPECTED):
                continue
            hits.append((week_end[n], gate))
    return hits


def parse_grid(wb, warnings):
    """All month tabs of the gate-grid layout, or None if no tab matches."""
    hits, matched = [], False
    for ws in wb.worksheets:
        sheet_hits = parse_grid_sheet(ws, warnings)
        if sheet_hits is None:
            continue
        matched = True
        hits.extend(sheet_hits)
    return hits if matched else None


def cycle_for(d):
    """Calendar-year cycle (Jan 1 - Dec 31) the week falls in. Was Oct 1 -
    Dec 31 until Dec 16 2026, when Engineering's workbooks showed gates are
    inspected through the year (Apr-Jun, Sep, Oct-Dec) and Ben chose to count
    the whole year."""
    return dt.date(d.year, 1, 1), dt.date(d.year, 12, 31)


def main():
    paths = [os.path.expanduser(a) for a in sys.argv[1:]] or [DEFAULT_INPUT]
    for p in paths:
        if not os.path.exists(p):
            raise SystemExit(f"ERROR: File not found: {p}")
    warnings = []
    # Gate-grid workbooks (one per period since Dec 2026) are merged: hits from
    # every file feed one series, and the cycle total stays DISTINCT gates, so
    # a gate listed in two files counts once.
    grid_hits, grid_paths, log_paths = [], [], []
    for p in paths:
        print(f"Reading {p}...")
        hits = parse_grid(openpyxl.load_workbook(p, data_only=True), warnings)
        if hits is None:
            log_paths.append(p)
        else:
            grid_paths.append(p)
            grid_hits.extend(hits)
    if grid_paths:
        if log_paths:
            warnings.append(
                f"{len(log_paths)} workbook(s) not in the gate-grid layout were ignored: "
                + ", ".join(os.path.basename(p) for p in log_paths)
            )
        write_output(grid_paths[0], grid_output(grid_paths, grid_hits, warnings))
        return
    if len(log_paths) > 1:
        warnings.append(f"{len(log_paths)} weekly-log workbooks found; only the last one is read")
    path = log_paths[-1]
    wb = openpyxl.load_workbook(path, data_only=True)

    ws = wb[wb.sheetnames[0]]
    header_row, cols = find_columns(ws)

    weeks = []
    for row in ws.iter_rows(min_row=header_row + 1, values_only=True):
        week = as_date(row[cols["week"]]) if cols["week"] < len(row) else None
        if week is None:
            continue
        label = f"week ending {week.isoformat()}"
        gates = as_count(row[cols["gates"]] if cols["gates"] < len(row) else None, warnings, label)
        valves = None
        if "valves" in cols and cols["valves"] < len(row):
            valves = as_count(row[cols["valves"]], warnings, label)
        if gates is None and valves is None:
            continue  # a pre-filled week nobody has reported yet
        weeks.append({"weekEnding": week.isoformat(), "gatesInspected": gates, "valvesExercised": valves})

    weeks.sort(key=lambda w: w["weekEnding"])
    out = {
        "source": os.path.basename(path),
        "sourceModified": os.environ.get("REFRESH_SOURCE_MODIFIED") or None,
        "latestWeekEnding": None,
        "riverGates": None,
        "weeks": weeks,
        "warnings": warnings,
    }

    reported = [w for w in weeks if w["gatesInspected"] is not None]
    if reported:
        latest = dt.date.fromisoformat(reported[-1]["weekEnding"])
        start, end = cycle_for(latest)
        in_cycle = [w for w in reported if start <= dt.date.fromisoformat(w["weekEnding"]) <= end]
        completed = sum(w["gatesInspected"] for w in in_cycle)
        out["latestWeekEnding"] = latest.isoformat()
        if not in_cycle:
            warnings.append(
                f"latest reported week {latest.isoformat()} is outside the river gate cycle; no cycle total published"
            )
        else:
            if completed > RIVER_GATE_TOTAL:
                warnings.append(
                    f"river gates sum to {completed} this cycle, more than the {RIVER_GATE_TOTAL} gates; "
                    "check that weekly (not running) totals were entered"
                )
            out["riverGates"] = {
                "periodStart": start.isoformat(),
                "periodEnd": end.isoformat(),
                "completed": completed,
                "weeksReported": len(in_cycle),
            }

    write_output(path, out)


def grid_output(paths, hits, warnings):
    """Gate-grid layout: weekly counts of distinct gates, cycle total of
    distinct gates. `paths` are every workbook the hits came from."""
    hits = sorted(set(hits))  # same gate + week listed in two files counts once
    per_week = {}
    for week, _gate in hits:
        per_week[week] = per_week.get(week, 0) + 1
    weeks = [
        {"weekEnding": w.isoformat(), "gatesInspected": n, "valvesExercised": None}
        for w, n in sorted(per_week.items())
    ]
    out = {
        "source": ", ".join(sorted(os.path.basename(p) for p in paths)),
        "sourceModified": os.environ.get("REFRESH_SOURCE_MODIFIED") or None,
        "latestWeekEnding": None,
        "riverGates": None,
        "weeks": weeks,
        "warnings": warnings,
    }
    if not hits:
        return out
    latest = max(w for w, _ in hits)
    start, end = cycle_for(latest)
    out["latestWeekEnding"] = latest.isoformat()
    in_cycle = [(w, g) for w, g in hits if start <= w <= end]
    if not in_cycle:
        warnings.append(
            f"latest reported week {latest.isoformat()} is outside the river gate cycle; no cycle total published"
        )
        out["cycles"] = cycles_of(hits)
        return out
    completed = len({g for _, g in in_cycle})
    if completed > RIVER_GATE_TOTAL:
        warnings.append(
            f"{completed} distinct gates marked inspected this cycle, more than the {RIVER_GATE_TOTAL} gates; check the gate list"
        )
    out["riverGates"] = {
        "periodStart": start.isoformat(),
        "periodEnd": end.isoformat(),
        "completed": completed,
        "weeksReported": len({w for w, _ in in_cycle}),
    }
    out["cycles"] = cycles_of(hits)
    return out


def cycles_of(hits):
    """One entry per calendar-year cycle in the data, oldest first, so the site
    can show the current year's count and last year's as the prior cycle
    (it picks the year from today's date; nothing is rolled by hand)."""
    by_cycle = {}
    for w, g in hits:
        by_cycle.setdefault(cycle_for(w), []).append((w, g))
    out = []
    for (start, end), cyc in sorted(by_cycle.items()):
        out.append({
            "year": start.year,
            "periodStart": start.isoformat(),
            "periodEnd": end.isoformat(),
            "completed": len({g for _, g in cyc}),
            "weeksReported": len({w for w, _ in cyc}),
            "latestWeekEnding": max(w for w, _ in cyc).isoformat(),
        })
    return out


def write_output(path, out):
    os.makedirs(os.path.dirname(OUTPUT_PATH), exist_ok=True)
    with open(OUTPUT_PATH, "w", encoding="utf-8") as f:
        json.dump(out, f, indent=2)
        f.write("\n")
    weeks, warnings = out["weeks"], out["warnings"]
    rg = out["riverGates"]
    print(
        f"Wrote {OUTPUT_PATH}: {len(weeks)} reported week(s)"
        + (f", {rg['completed']} river gates over {rg['weeksReported']} week(s) of the {rg['periodStart'][:4]} cycle" if rg else "")
    )
    for w in warnings:
        print(f"  WARNING: {w}")


if __name__ == "__main__":
    main()
