"""Tests for compute_eligibility_remaining.py's pure functions. Run: python test_eligibility_remaining.py"""
from compute_eligibility_remaining import compute_remaining, plan_updates

CUR = 2027
cases = [
    # (description, appearances, expected remaining or None)
    ("freshman this season",               [(1, 2027, "Fr")], 4),
    ("freshman not in current CSV yet",    [(1, 2026, "Fr")], 3),
    ("4th straight season",                [(1, 2024, "Fr"), (1, 2025, "So"), (1, 2026, "Jr"), (1, 2027, "Sr")], 1),
    ("missed season is given back",        [(1, 2023, "Fr"), (1, 2025, "So"), (1, 2026, "Jr"), (1, 2027, "Sr")], 1),
    ("redshirt-style gap, senior w/ 2",    [(1, 2024, "Fr"), (1, 2026, "So"), (1, 2027, "Sr")], 2),
    ("6th season -> 0, not negative",      [(1, y, "Fr" if y == 2022 else "Sr") for y in range(2022, 2028)], 0),
    ("first season not Fr -> unknown",     [(1, 2026, "Jr"), (1, 2027, "Sr")], None),
    ("Fr label later doesn't count",       [(1, 2025, "So"), (1, 2026, "Fr")], None),
    ("future seasons ignored",             [(1, 2027, "Fr"), (1, 2028, "So")], 4),
]
fails = 0
for desc, apps, want in cases:
    got = compute_remaining(apps, CUR).get(1, {}).get("remaining")
    ok = got == want
    fails += not ok
    print(f"{'PASS' if ok else 'FAIL'}  {desc}: got {got}, want {want}")

computed = compute_remaining([(10, 2027, "Fr"), (20, 2027, "Jr")], CUR)
players = [
    {"id": "a", "torvik_pid": 10, "eligibility_remaining": None},   # gets 4
    {"id": "b", "torvik_pid": 10, "eligibility_remaining": 4},      # unchanged
    {"id": "c", "torvik_pid": 20, "eligibility_remaining": 2},      # stale -> cleared
    {"id": "d", "torvik_pid": None, "eligibility_remaining": 3},    # no pid: never touched
]
want = {4: ["a"], None: ["c"]}
got = plan_updates(players, computed)
ok = got == want
fails += not ok
print(f"{'PASS' if ok else 'FAIL'}  plan_updates: got {got}, want {want}")
if fails:
    raise SystemExit(f"{fails} failure(s)")
print("all eligibility tests passed")
