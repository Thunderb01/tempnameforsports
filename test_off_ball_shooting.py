"""Tests for off_ball_shooting.py and the budget/rating split.  python test_off_ball_shooting.py"""
import json
import os
import pandas as pd
import off_ball_shooting as O

CFG_ALL = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "nil_budget_tiers.json")))
C = CFG_ALL["off_ball_shooter"]
N = 0


def check(cond, name):
    global N
    assert cond, f"FAIL: {name}"
    N += 1


# 0 elite, 1 self-created threes, 2 no assisted data, 3 hot but unproven, 4 bench, 5-6 league-average filler
df = pd.DataFrame({
    "pid": [1, 2, 3, 4, 5, 6, 7],
    "TPM": [40, 40, 40, 9, 40, 300, 300], "TPA": [90, 90, 90, 18, 90, 940, 940],
    "twoPA": [30, 30, 30, 5, 30, 500, 500], "GP": [11, 11, 11, 3, 11, 11, 11],
    "Min_per": [80, 80, 80, 80, 30, 80, 80],
})
assisted = pd.Series([.95, .30, None, .95, .95, .9, .9])
prior = {1: (100.0, 230.0), 2: (100.0, 230.0), 3: (100.0, 230.0), 5: (100.0, 230.0)}
r = O.off_ball_shooters(df, assisted, prior, df["Min_per"] >= 20, C)
check(bool(r.qualifies[0]) and bool(r.elite[0]), "proven assisted volume shooter is elite")
check(not r.qualifies[1], "self-created threes don't qualify")
check(not r.qualifies[2], "missing assisted share doesn't qualify")
check(r.proven_3p[3] < .40 and not r.elite[3], "50% on 18 attempts is pulled to average")
check(not r.qualifies[4], "too few minutes doesn't qualify")
check((r.strength[~r.qualifies] == 0).all(), "strength is 0 for everyone else")

sh = pd.DataFrame({"elite": [True, True, True, False, True], "strength": [1.0, 1.0, 1.0, 1.0, .6]})
W = pd.Series([.603, .603, .85, .603, .70])
b = O.nil_score_bonus(W, sh, pd.Series([.733, None, .95, .9, .50]), C)
check(abs(b[0] - (.4 * .13 + .06)) < 1e-9, "full bonus below fade_start")
check(abs(b[1] - .06) < 1e-9, "no prior season -> skill part only")
check(b[2] == 0, "a star already past fade_end gets nothing")
check(b[3] == 0, "not elite -> nothing")
check(0 < b[4] < .036, "worse prior never lowers; bonus fades")

try:
    import torvik_metrics as T
except (ImportError, SystemExit):
    T = None
    print("  (skipping valuation checks: supabase/pandas not installed)")
if T is not None:
    check(T.rating_team_budget("HM") == 20_000_000 and T.rating_team_budget("LM") == 4_500_000, "rating budgets")
    import apply_premium_ramp as R
    p, boosts = R.ramp_price(.95, R.rating_ceiling("HM") * R.curve(.95, 1.0), "HM")
    check(abs(boosts - 1) < 1e-9 and abs(p - 4_500_000 * R.curve(.95, 1.0)) < 1, "HM star priced on the $15M budget")
    p, _ = R.ramp_price(.6, R.rating_ceiling("HM") * R.curve(.6, 1.0), "HM")
    check(abs(p - 3_000_000 * R.curve(.6, 1.0)) < 1, "HM mid-range price unchanged by the cap")
print(f"test_off_ball_shooting.py: {N} checks passed")
