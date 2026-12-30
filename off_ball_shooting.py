"""
off_ball_shooting.py -- who counts as an Off-Ball Shooter, and how good.
========================================================================

Shared by torvik_metrics.py (NIL bonus for the proven elite ones) and
assign_archetypes.py (the "Off-Ball Shooter" label), so the two can't drift
apart. Cutoffs live in data/nil_budget_tiers.json -> off_ball_shooter.

An Off-Ball Shooter plays a real role, takes most of his shots from three at
real volume, is set up by teammates, and has PROVEN shooting: 3P% over this
season and up to two before it, pulled toward the league average by
`regress_attempts` average attempts, so one hot month doesn't qualify.

Quality = extra points a game over an average three-point shooter
        = 3PA/G x (proven 3P% - league 3P%) x 3
scaled 0-1 into `strength` (value_floor -> 0, value_full -> 1). Players at or
above `elite_strength` are the "proven elite" group that gets the NIL bonus.

Missing data (no assisted share, no games) = doesn't qualify, never 0.
Players are matched across seasons by torvik_pid only.
"""

import json
import os

import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
PRIOR_SEASONS = 2
# Per-season Torvik CSVs, first one that exists wins.
CSV_NAMES = ("torvik_{y}.csv", "trank_adv_{y}.csv", "trank_data_{y}.csv")
# Women's pids are a separate ID space, so never mix the two lists.
W_CSV_NAMES = ("trank_ncaaw_{y}.csv",)


# Women's: the league average from three is about 3 points lower, and volume too.
W_CONFIG = {"min_proven_3p": 0.34, "min_3pa_per_game": 4.5}


def load_config(womens=False):
    with open(os.path.join(HERE, "data", "nil_budget_tiers.json"), encoding="utf-8") as f:
        cfg = json.load(f)["off_ball_shooter"]
    return {**cfg, **W_CONFIG} if womens else cfg


def load_prior_threes(year, read_csv, data_dir=None, names=CSV_NAMES):
    """{torvik_pid: (3PM, 3PA)} summed over the PRIOR_SEASONS before `year`.
    `read_csv` must be torvik_metrics.read_trank_csv (headerless exports)."""
    data_dir = data_dir or os.path.join(HERE, "data")
    out = {}
    for y in range(year - PRIOR_SEASONS, year):
        path = next((p for p in (os.path.join(data_dir, n.format(y=y)) for n in names)
                     if os.path.exists(p)), None)
        if path is None:
            print(f"  ⚠ No Torvik CSV for {y}: proven 3P% will skip that season")
            continue
        d = read_csv(path)
        d = pd.DataFrame({k: pd.to_numeric(d[k], errors="coerce") for k in ("pid", "TPM", "TPA")})
        d = d.dropna(subset=["pid"]).drop_duplicates("pid")
        for pid, m, a in zip(d["pid"], d["TPM"].fillna(0), d["TPA"].fillna(0)):
            pm, pa = out.get(int(pid), (0.0, 0.0))
            out[int(pid)] = (pm + float(m), pa + float(a))
    return out


def off_ball_shooters(df, assisted_three, prior_threes, qualified, cfg):
    """DataFrame (df's index): qualifies (bool), elite (bool), strength (0-1),
    proven_3p, value. `assisted_three` = assisted share of made threes (0-1);
    `qualified` = the Min_per >= 20 pool the league 3P% is computed from."""
    num = lambda c: pd.to_numeric(df[c], errors="coerce")
    tpm, tpa, two = num("TPM"), num("TPA"), num("twoPA")
    gp = num("GP").where(lambda g: g > 0)
    league = tpm[qualified].sum() / tpa[qualified].sum() if tpa[qualified].sum() > 0 else float("nan")

    prior = [prior_threes.get(int(p), (0.0, 0.0)) if pd.notna(p) else (0.0, 0.0) for p in num("pid")]
    made = tpm.fillna(0) + pd.Series([m for m, _ in prior], index=df.index)
    att = tpa.fillna(0) + pd.Series([a for _, a in prior], index=df.index)
    k = cfg["regress_attempts"]
    proven = (made + league * k) / (att + k)

    per_game = tpa / gp
    fga = (tpa + two).where(lambda f: f > 0)
    assisted = pd.to_numeric(assisted_three, errors="coerce")
    qualifies = (
        (num("Min_per") >= cfg["min_minutes_pct"])
        & (tpa / fga >= cfg["min_three_share"])
        & (per_game >= cfg["min_3pa_per_game"])
        & (assisted >= cfg["min_assisted_share"])
        & (proven >= cfg["min_proven_3p"])
    )
    value = per_game * (proven - league) * 3
    strength = ((value - cfg["value_floor"]) / (cfg["value_full"] - cfg["value_floor"])).clip(0, 1)
    strength = strength.where(qualifies, 0.0).fillna(0.0)
    return pd.DataFrame({
        "qualifies": qualifies, "elite": qualifies & (strength >= cfg["elite_strength"]),
        "strength": strength, "proven_3p": proven, "value": value,
    })


def nil_score_bonus(W, shooters, prior_W, cfg):
    """Points added to the NIL performance score W for proven elite shooters.

    prior_credit of any gap up to last season's score, plus skill_bonus x
    strength, fading out between fade_start and fade_end so a player already
    priced as a star gets nothing. Never negative, 0 for everyone else.
    """
    W = W.astype(float)
    prior = pd.to_numeric(prior_W, errors="coerce").fillna(W)
    gap = (prior - W).clip(lower=0)
    fade = ((cfg["fade_end"] - W) / (cfg["fade_end"] - cfg["fade_start"])).clip(0, 1)
    raw = (cfg["prior_credit"] * gap + cfg["skill_bonus"] * shooters["strength"]) * fade
    return raw.where(shooters["elite"], 0.0).fillna(0.0)
