"""Tests for compute_eligibility_remaining.py's pure functions. Run: python test_eligibility_remaining.py"""
from compute_eligibility_remaining import compute_remaining, plan_updates

CUR = 2027
cases = [
    # (description, appearances, expected years_left incl. this season, or None)
    ("freshman this season",               [(1, 2027, "Fr")], 5),
    ("freshman not in current CSV yet",    [(1, 2026, "Fr")], 4),
    ("4th straight season",                [(1, 2024, "Fr"), (1, 2025, "So"), (1, 2026, "Jr"), (1, 2027, "Sr")], 2),
    ("5th straight season -> graduating",  [(1, y, "Fr" if y == 2023 else "Sr") for y in range(2023, 2028)], 1),
    ("missed season is given back",        [(1, 2023, "Fr"), (1, 2025, "So"), (1, 2026, "Jr"), (1, 2027, "Sr")], 2),
    ("redshirt-style gap, senior w/ 3",    [(1, 2024, "Fr"), (1, 2026, "So"), (1, 2027, "Sr")], 3),
    ("6th season -> 1, never 0",           [(1, y, "Fr" if y == 2022 else "Sr") for y in range(2022, 2028)], 1),
    ("first season not Fr -> unknown",     [(1, 2026, "Jr"), (1, 2027, "Sr")], None),
    ("Fr label later doesn't count",       [(1, 2025, "So"), (1, 2026, "Fr")], None),
    ("future seasons ignored",             [(1, 2027, "Fr"), (1, 2028, "So")], 5),
]
fails = 0
for desc, apps, want in cases:
    got = compute_remaining(apps, CUR).get(1, {}).get("years_left")
    ok = got == want
    fails += not ok
    print(f"{'PASS' if ok else 'FAIL'}  {desc}: got {got}, want {want}")

computed = compute_remaining([(10, 2027, "Fr")], CUR)
players = [
    {"id": "a", "torvik_pid": 10, "eligibility_years": 4},       # class-based 4 -> 5
    {"id": "b", "torvik_pid": 10, "eligibility_years": 5},       # unchanged
    {"id": "c", "torvik_pid": 20, "eligibility_years": 2},       # doesn't qualify: kept as-is
    {"id": "d", "torvik_pid": None, "eligibility_years": 3},     # no pid: never touched
]
want = {5: ["a"]}
got = plan_updates(players, computed)
ok = got == want
fails += not ok
print(f"{'PASS' if ok else 'FAIL'}  plan_updates: got {got}, want {want}")
got = plan_updates(players, computed, only_blank=True)      # "a" already has a value
ok = got == {}
fails += not ok
print(f"{'PASS' if ok else 'FAIL'}  plan_updates only_blank: got {got}, want {{}}")
if fails:
    raise SystemExit(f"{fails} failure(s)")
print("all eligibility tests passed")
