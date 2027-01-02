#!/usr/bin/env python3
"""
Coach profiles (men's): what has worked for each Division I head coach, and how
well every player on the board fits them. Fills the three tables from
supabase/coach_pages.sql that the Coach Profile page and the Roster Builder's
Sandbox read.

    python coach_profiles.py                      # build and summarise, write nothing
    python coach_profiles.py --coach "Matt Painter"   # one coach, printed
    python coach_profiles.py --write              # save to Supabase
    python coach_profiles.py --history FILE.csv --write   # replace the coach history too

Inputs
  coach_seasons (Supabase)       who coached where, one row per coach and season
                                 (season = the year it ends; the live year = today's job)
  data/team_results.csv          team rank, record and margin per 100 possessions
                                 (barttorvik.com/<year>_team_results.csv)
  historical_stats, season_board_archive (Supabase): past players' NIL in today's market
  the Torvik CSV and play-by-play file of every season, the live board in Supabase

This repository is public. Coach history and exact prices stay out of it: past prices
are kept in data/past_player_prices.csv.gz after the first run, which git ignores.

Fit is about STYLE, not talent: the part of each stat that overall quality
explains is removed first. Otherwise every coach "fits" the same stars. In a
back-test on ~3,200 transfers a perfect fit was worth about 0.4 BPM over the
worst, so it moves a price by 8% at most. See CLAUDE.md, "Coach profiles".

Players are matched by torvik_pid only, never by name.
"""
import argparse
import collections
import contextlib
import csv
import io
import json
import os
import re
from concurrent.futures import ProcessPoolExecutor
from math import erf

import numpy as np
import pandas as pd

import archetype_past_seasons as past
import archetypes
import torvik_metrics
from transfer_study import LIVE_YEAR, family, load as load_players

try:
    from dotenv import load_dotenv
    load_dotenv(".env.local")
except ImportError:
    pass

LAST = LIVE_YEAR - 1                 # newest finished season
TEAM_SEASONS = 5                     # past teams of the school itself to compare a roster with
FIRST = 2010                         # first season with play-by-play data
ASSISTANT_WEIGHT = 0.75
HALF_LIFE = 4                        # seasons
NIL_ERA = 2022                       # seasons from here on count 1.25x
METRICS = ["sei", "ath", "ris", "dds", "cdi"]   # percentiles within position and season; METRICS in coachFit.js
STATS = ["ppg", "rpg", "apg", "usg", "ast_tov", "fg_pct", "3p_pct", "ft_pct"]   # STATS in coachFit.js
PRICES = "data/past_player_prices.csv.gz"
THIN_HISTORY = 4                     # below this many seasons, this season's rotation helps
MAX_FIT_PCT = 8                      # most that fit moves a price (MAX_FIT_PCT in coachFit.js)

BUCKETS = ["Guard", "Wing", "Forward", "Big"]
TIERS = ["LM", "MM", "HMM", "HM"]
SHOWN = {"LM": "LM", "MM": "MM", "HMM": "MM+", "HM": "HM"}
FAMILIES = ["Playmaker", "Scorer", "Shooter", "Rim", "Defender", "Connector", "Star", "Role"]

# The 16 traits fit is measured on. Order matters: coachFit.js names them by position.
TRAITS = dict(
    sei="Scoring efficiency", cdi="Playmaking", dds="Defense", ath="Athleticism", ris="Rim & paint",
    shot_difficulty="Tough shot-making", usg="Usage", tpa_pg="Threes taken", three_pct="3-point accuracy",
    rim_share="Shots at the rim", ast_pct="Assist rate", stl_40="Steals", blk_40="Blocks",
    orb_pct="Offensive rebounding", drb_pct="Defensive rebounding", height="Height")
TK = list(TRAITS)
Q = ["q_" + k for k in TK]
# How a player plays, for the production score. STYLE_TRAITS in playerMatch.js, in the same order.
STYLE = ["usg", "ast_to", "tpa_pg", "three_pct", "rim_share", "shot_difficulty", "blk_40", "stl_40", "orb_pct", "drb_pct", "height"]

# Development, skill by skill: key, direction (-1 = lower is better). Same order as SKILLS in coachFit.js.
SKILLS = [("ts", 1), ("rim", 1), ("tp", 1), ("tpr", 1), ("ft", 1), ("ast", 1), ("to", -1),
          ("orb", 1), ("drb", 1), ("stl", 1), ("blk", 1), ("pf", -1), ("usg", 1)]


def quiet(fn, *a):
    with contextlib.redirect_stdout(io.StringIO()):
        return fn(*a)


def num(v, places=1):
    return None if v is None or pd.isna(v) else round(float(v), places)


def fam(base):
    """transfer_study's family, with the star labels kept as their own type."""
    f = family(base, 0)
    return "Star" if f == "Connector" and "Star" in base else f


def style_of(q):
    """A player's style percentiles as whole numbers, in STYLE order."""
    return [None if pd.isna(q["s_" + k]) else int(round(q["s_" + k])) for k in STYLE]


def price_range(v):
    """Fans only ever see a range: $500K steps from $1M up, $200K steps below."""
    if v is None:
        return None
    step = 500 if v >= 1e6 else 200
    low = int(v // (step * 1000)) * step
    show = lambda k: f"${k / 1000:g}M" if k >= 1000 else f"${k}K"
    return "Under $200K" if low == 0 else f"{show(low)}–{show(low + step)}"


# ── Inputs ──────────────────────────────────────────────────────────────────

def label_season(year):
    """Archetype label and rule inputs for a season, with today's rules."""
    return [{"season": year, "pid": p["pid"], "label": p["result"]["label"],
             **{k: p["inputs"].get(k) for k in TK + ["ast_to"] if k != "height"}}
            for p in quiet(past.label_season, year, archetypes.resolve_params({}))]


def inches(s):
    m = re.match(r"(\d+)\D(\d+)", str(s))
    v = int(m[1]) * 12 + int(m[2]) if m else 0
    return v if 60 < v < 96 else np.nan


def box_season(year):
    """Raw rates from the Torvik CSV, for skill-by-skill development."""
    d = quiet(torvik_metrics.read_trank_csv, past.paths(year)[0])
    n = lambda c: pd.to_numeric(d[c], errors="coerce")
    minutes, rim, threes, fts = n("mp") * n("GP"), n("rimmade+rimmiss"), n("TPA"), n("FTA")
    return pd.DataFrame({
        "season": year, "pid": n("pid"), "height": d.ht.map(inches), "ts": n("TS_per"),
        "rim": (100 * n("rimmade") / rim).where(rim >= 25), "tp": (100 * n("TPM") / threes).where(threes >= 30),
        "tpr": threes / minutes * 40, "ft": (100 * n("FTM") / fts).where(fts >= 25), "ast": n("AST_per"),
        "to": n("TO_per"), "orb": n("ORB_per"), "drb": n("DRB_per"), "stl": n("stl_per"),
        "blk": n("blk_per"), "pf": n("pfr"), "usg_raw": n("usg"),
        "rpg": n("treb"), "apg": n("ast"), "ast_tov": n("ast/tov"), "fg_pct": 100 * (n("twoPM") + n("TPM")) / (n("twoPA") + threes),
        "3p_pct": 100 * n("TPM") / threes, "ft_pct": 100 * n("FTM") / fts})


def load_history(prices):
    years = range(FIRST, LIVE_YEAR + 1)
    with ProcessPoolExecutor(min(4, os.cpu_count() or 1)) as ex:
        labels = pd.DataFrame([r for rows in ex.map(label_season, years) for r in rows])
    box = pd.concat([box_season(y) for y in years]).dropna(subset=["pid"]).drop_duplicates(["season", "pid"])
    P = quiet(load_players).drop(columns="usg")
    shown = ["height", "rpg", "apg", "usg_raw", "ast_tov", "fg_pct", "3p_pct", "ft_pct"]
    for extra in (labels, box[["season", "pid"] + shown], prices):
        P = P.merge(extra, on=["season", "pid"], how="left")
    P = P.sort_values(["pid", "season"]).reset_index(drop=True)
    P["fam"] = P.base.map(fam)
    add_traits(P)
    add_production(P)
    P["proj"] = project(P, "bpm")
    P["prod_next"] = project(P, "prod")
    # Projections bunch up around the average. Spread like real seasons, a player can be held against a past one.
    pool = P[(P.Min_per >= 20) & P["prod"].notna()]
    each = pool.groupby("season").prod_next
    P["prod_next"] = (P.prod_next - P.season.map(each.mean())) / P.season.map(each.std()) * pool["prod"].std()
    return P, box.drop(columns=shown[:3] + shown[4:]).rename(columns={"usg_raw": "usg"})


def add_traits(P):
    """q_<trait>: percentile within position and season, minus what overall quality explains. s_<trait>: the plain
    percentile, 0-100, for the style traits."""
    pool = P.Min_per >= 20
    every = TK + [k for k in STYLE if k not in TK]
    for k in every:
        P[k] = pd.to_numeric(P[k], errors="coerce")
        P["q_" + k] = np.nan
    for _, i in P.groupby(["season", "pos_bucket"]).groups.items():
        ok = pool.loc[i].values
        for k in every:
            v = P.loc[i, k].values
            ref = np.sort(v[ok][~np.isnan(v[ok])])
            if len(ref):
                mid = (np.searchsorted(ref, v) + np.searchsorted(ref, v, "right")) / 2 / len(ref)
                P.loc[i, "q_" + k] = np.where(np.isnan(v), np.nan, mid)
    for k in STYLE:
        P["s_" + k] = 100 * P["q_" + k]
    P["quality"] = P.groupby(["season", "pos_bucket"]).val.rank(pct=True) - .5
    for _, i in P.groupby("pos_bucket").groups.items():
        ok, a = pool.loc[i].values, P.loc[i, "quality"].values
        M = np.c_[a, a ** 2, np.ones(len(a))]
        for q in Q:
            v = P.loc[i, q].fillna(.5).values.copy()
            P.loc[i, q] = v - M @ np.linalg.lstsq(M[ok], v[ok], rcond=None)[0]


def add_production(P):
    """prod: how good a season was, half Overall and half BPM, each in standard deviations from that season's
    average rotation player.

    BPM alone rewards good teammates: among high majors it follows the team's margin at 0.59, Overall at 0.26. For
    2,900 transfers, a new team 10 points better raised BPM by 0.29 sd and lowered Overall by 0.19; the two together
    barely moved (0.05), and predicted next season's BPM and Overall about as well as anything.
    """
    pool = P[(P.Min_per >= 20) & P.bpm.notna()].groupby("season")
    P["prod"] = sum((P[k] - P.season.map(pool[k].mean())) / P.season.map(pool[k].std()) for k in ("ovr", "bpm")) / 2


def usual_production(P):
    """Average production by position and level. Also in src/data/finderProduction.json, for Player Finder."""
    z = P[(P.season <= LAST) & (P.season >= 2015) & (P.mp >= 8) & (P.GP >= 8)]
    return z.groupby(["pos_bucket", "lvl"])["prod"].mean()


def project(P, stat):
    """What to expect of a stat next season, from this one, the last one, class and level.

    A short season counts for less. Tested on 2016-2026: r = 0.76 and a typical miss of 2.4 for BPM, r = 0.82 for prod.
    """
    minutes = P.mp * P.GP
    share = lambda m: m / (m + 300)
    key = ["pid", "season"]
    season = P[key].assign(v=P[stat], m=minutes).dropna()
    before = P[key].merge(season.assign(season=season.season + 1), on=key, how="left")
    after = P[key].merge(season.assign(season=season.season - 1), on=key, how="left")
    now = share(minutes)
    old = share(before.m.fillna(0)).values * (1 - now)
    X = np.c_[np.ones(len(P)), P[stat].fillna(0) * now, now, before.v.fillna(0) * old, old, P.yr_n,
              pd.get_dummies(P.lvl, dtype=float)[TIERS[1:]]].astype(float)
    # Finished seasons only: this one is still being played.
    fit = ((P.season < LAST) & (minutes >= 60) & (P.mp >= 8) & (after.m >= 300) & P[stat].notna() & P.yr_n.notna()).values
    w = np.sqrt(share(after.m.values[fit]))
    b = np.linalg.lstsq(X[fit] * w[:, None], after.v.values[fit] * w, rcond=None)[0]
    return np.where(P[stat].notna(), X @ b, np.nan)


def load_team_results():
    """vs = margin per 100 possessions against what the program's last four seasons predicted."""
    T = pd.read_csv("data/team_results.csv").sort_values(["team", "season"])
    m = T.groupby("team").margin
    T["last"] = m.shift()
    T["before"] = sum(m.shift(k).fillna(m.shift()) for k in (2, 3, 4)) / 3
    o = T.dropna(subset=["last", "before"])
    o = o[o.season <= LAST]
    b = np.linalg.lstsq(np.c_[o["last"], o.before, np.ones(len(o))], o.margin, rcond=None)[0]
    T["vs"] = T.margin - (b[0] * T["last"] + b[1] * T.before + b[2])
    return T.set_index(["team", "season"])


def expected_impact(P):
    """Each player-season against what the season before predicted, and which ones were misses."""
    cols = ["pid", "season", "team", "bpm", "mp", "GP", "yr_n", "lvl", "pos_bucket", "fam", "price"]
    before = P[cols].rename(columns={"price": "price_p"}).assign(season=P.season + 1)
    t = P[["pid", "season", "team", "player_name", "label", "base", "bpm", "mp", "lvl", "GP", "inj", "Min_per", "price"]]
    t = t.merge(before, on=["pid", "season"], suffixes=("", "_p"))
    t = t[(t.mp_p >= 10) & (t.GP_p >= 8) & (t.season <= LAST)].copy()
    t["new"] = t.team != t.team_p
    X = pd.get_dummies(t[["lvl", "lvl_p", "pos_bucket", "fam"]], dtype=float)
    X[["b", "m", "y", "n", "c"]] = np.c_[t.bpm_p, t.mp_p, t.yr_n, t.new, np.ones(len(t))]
    ok = ((t.mp >= 8) & (t.GP >= 10)).values
    b = np.linalg.lstsq(X[ok].values, t.bpm[ok].values, rcond=None)[0]
    t["res"] = np.where(ok, t.bpm - X.values @ b, np.nan)
    t["lost"] = (t.mp_p >= 20) & (t.mp < 12) & (t.GP >= 10)
    t["dud"] = ((t.res <= -1.1 * np.nanstd(t.res)) | t.lost) & ~t.inj
    return t


def skill_changes(P, box):
    """r_<skill>: percentile points gained over a season beyond what similar players gained.
    e_<skill>: the plain number similar players would have reached."""
    keep = ["pid", "season", "player_name", "team", "label", "base", "lvl", "pos_bucket", "mp", "GP",
            "Min_per", "yr_n", "bpm", "fam"]
    Z = P[keep].merge(box, on=["pid", "season"])
    Z = Z[(Z.Min_per >= 20) & (Z.GP >= 12) & Z.pos_bucket.notna()].copy()
    for k, sign in SKILLS:
        Z["p_" + k] = (sign * Z[k]).groupby([Z.season, Z.pos_bucket]).rank(pct=True) * 100
    t = Z.merge(Z.assign(season=Z.season + 1), on=["pid", "season"], suffixes=("", "_0"))
    t = t[t.season <= LAST].reset_index(drop=True)
    X = pd.get_dummies(t[["lvl", "lvl_0", "pos_bucket", "fam_0"]], dtype=float)
    X["m"], X["b"], X["y"], X["nw"] = t.mp_0, t.bpm_0, t.yr_n, (t.team != t.team_0) * 1.
    for k, _ in SKILLS:
        q = t[f"p_{k}_0"]
        M = np.c_[X.values, q, q ** 2, np.ones(len(t))]
        ok = (q.notna() & t["p_" + k].notna()).values
        b = np.linalg.lstsq(M[ok], t["p_" + k][ok].values, rcond=None)[0]
        t["r_" + k] = np.nan
        t.loc[ok, "r_" + k] = t["p_" + k][ok].values - M[ok] @ b
        # The same miss in the stat itself: what a percentile point was worth that season at the position.
        d = pd.DataFrame({"v": Z[k], "p": Z["p_" + k], "g": Z.season.astype(str) + Z.pos_bucket}).dropna()
        c = d[["v", "p"]] - d.groupby("g")[["v", "p"]].transform("mean")
        worth = (c.v * c.p).groupby(d.g).sum() / (c.p ** 2).groupby(d.g).sum()
        t["e_" + k] = t[k] - t["r_" + k] * (t.season.astype(str) + t.pos_bucket).map(worth)
    return t


def spread(values, groups):
    """(variance between groups, variance within): how much a group average should be trusted."""
    d = pd.DataFrame({"v": values, "g": groups}).dropna()
    x = d.groupby("g").v.agg(["size", "mean", "var"])
    x = x[x["size"] >= 2]
    n, total = x["size"], x["size"].sum()
    within = ((n - 1) * x["var"]).sum() / (total - len(x))
    between = (n * (x["mean"] - (n * x["mean"]).sum() / total) ** 2).sum() / (len(x) - 1)
    size = (total - (n ** 2).sum() / total) / (len(x) - 1)
    return max(0, (between - within) / size), within


def team_names():
    """Torvik team name -> every spelling a login or the team menu may use."""
    norm = lambda s: re.sub(r"\s+", " ", re.sub(r"[.']", "", re.sub(r"\bsaint\b", "st", re.sub(
        r"\bstate\b", "st", s.strip().lower())))).strip()
    index = {}
    with open("data/team_conferences.csv", newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            names = {row["team"].strip(), *filter(None, (a.strip() for a in (row["aliases"] or "").split("|")))}
            for n in list(names):
                index.setdefault(norm(n), set()).update(names)

    def of(team):
        names = {team} | index.get(norm(team), set())
        if team == "Central Connecticut":   # the one school the rules below can't link
            names.add("Central Connecticut St.")
        for n in list(names):
            names |= {re.sub(r"\bState\b", "St.", n), re.sub(r"\bSt\.$", "State", n)}
        return sorted(names)
    return of


# ── Supabase ────────────────────────────────────────────────────────────────

def connect():
    url, key = os.environ.get("SUPABASE_URL", ""), os.environ.get("SUPABASE_SERVICE_KEY", "")
    if not url or not key:
        raise SystemExit("Set SUPABASE_URL and SUPABASE_SERVICE_KEY (or put them in .env.local).")
    from supabase import create_client
    return create_client(url, key)


def fetch(db, table, columns, narrow=lambda q: q):
    from db_retry import run_when_free
    rows, last = [], None
    while True:
        def page():
            q = narrow(db.table(table).select(columns)).order("id").limit(1000)
            return q.gt("id", last) if last else q
        got = run_when_free(page).data
        rows += got
        if len(got) < 1000:
            return pd.DataFrame(rows)
        last = got[-1]["id"]


def load_board(db, P):
    view = fetch(db, "vw_players", "id,nil_valuation,projected_level,projected_level_ceiling")
    ids = fetch(db, "players", "id,torvik_pid,eligibility_years",
                lambda q: q.eq("on_board", True).not_.is_("torvik_pid", "null"))
    live = P[(P.season == LIVE_YEAR) & P.pos_bucket.notna()].merge(
        view.merge(ids, on="id"), left_on="pid", right_on="torvik_pid")
    live[Q] = live[Q].fillna(0)
    live["final"] = np.where(live.eligibility_years.notna(), live.eligibility_years <= 1, live.yr == "Sr")
    live["key"] = live.id.str.replace("-", "").str[:10]
    if live.key.duplicated().any():
        raise SystemExit("Two players share a short id. Lengthen it here and in coachFit.js (playerKey).")
    return live


def load_prices(db):
    if os.path.exists(PRICES):
        return pd.read_csv(PRICES)
    from db_retry import run_when_free
    rows = []
    for table, col, years in (("historical_stats", "year", range(FIRST, LAST)),
                              ("season_board_archive", "season_year", range(max(LAST, 2026), LIVE_YEAR))):
        for y in years:
            for start in range(0, 20000, 1000):   # (year, name) is what historical_stats is indexed on
                got = run_when_free(lambda: db.table(table).select("id,torvik_pid,nil_valuation").eq(col, y)
                                    .order("name").order("id").range(start, start + 999)).data
                rows += [(y, r["torvik_pid"], r["nil_valuation"]) for r in got]
                if len(got) < 1000:
                    break
    d = pd.DataFrame(rows, columns=["season", "pid", "price"]).dropna().drop_duplicates(["season", "pid"])
    d = d.astype(float).round().astype(int)
    d.to_csv(PRICES, index=False)
    return d


def load_coaches(db, path=None):
    cols = ["coach", "team", "season", "role"]
    C = pd.read_csv(path)[cols] if path else fetch(db, "coach_seasons", ",".join(["id"] + cols))
    if C.empty:
        raise SystemExit("coach_seasons is empty. Pass the coach history with --history FILE.csv.")
    today = C[(C.season == LIVE_YEAR) & (C.role == "Head coach")]
    if len(today) < 300 or today.team.duplicated().any():
        raise SystemExit(f"Need one head coach per team for {LIVE_YEAR}; found {len(today)} rows, "
                         f"repeated: {today.team[today.team.duplicated()].tolist()}")
    return C[cols]


# ── The study ───────────────────────────────────────────────────────────────

class Study:
    def __init__(self, live_board, C, prices):
        P, box = load_history(prices)
        self.P = P
        self.now = C[(C.season == LIVE_YEAR) & (C.role == "Head coach")].set_index("coach").team.to_dict()
        C = C[C.season <= LAST].copy()
        C["w"] = np.where(C.role == "Assistant", ASSISTANT_WEIGHT, 1.)
        self.C = C
        jobs = C.rename(columns={"role": "job"})[["coach", "team", "season", "w", "job"]]

        self.T = load_team_results()
        self.t = expected_impact(P)
        self.miss_rate = self.t[self.t.GP >= 10].dud.mean()

        # Rotation players, each trait measured against their level and position.
        r = P[(P.Min_per >= 20) & P.pos_bucket.notna()].copy()
        r[Q] = r[Q].fillna(0)
        typical = r[r.season >= 2019].groupby(["lvl", "pos_bucket"])[Q].mean()
        r[Q] = r[Q].values - typical.reindex(pd.MultiIndex.from_frame(r[["lvl", "pos_bucket"]])).values
        r["above"] = r.pct - r.groupby(["pos_bucket", "fam"]).pct.transform("mean")
        r = r.merge(self.t[["pid", "season", "res", "dud", "new"]], on=["pid", "season"], how="left")
        use = r[r.season >= 2019].groupby(["lvl", "pos_bucket", "fam"]).Min_per.sum()
        self.usual = use / use.groupby(level=[0, 1]).transform("sum")
        self.X = r[r.season <= LAST].merge(jobs, on=["team", "season"])
        self.this_season = r[(r.season == LIVE_YEAR) & (r.GP >= 4)].assign(
            job="Head coach", w=lambda d: (d.GP / 32).clip(upper=1))

        self.D = skill_changes(P, box).merge(jobs, on=["team", "season"])
        skills = [c for k, _ in SKILLS for c in (k, k + "_0", "r_" + k, "e_" + k)]
        self.D = self.D[["coach", "w", "player_name", "season", "fam_0", "base_0", "label_0"] + skills]
        self.trust = {}
        for k, _ in SKILLS:
            v = self.D["r_" + k]
            coach, within = spread(v, self.D.coach)
            by_type = max(spread(v, self.D.coach + "|" + self.D.fam_0)[0] - coach, .1 * coach)
            self.trust[k] = (within / coach, within / by_type)

        e = P[(P.season <= LAST) & P.pos_bucket.notna() & (P.GP >= 8)]
        e = e.sort_values("Min_per", ascending=False).groupby(["team", "season"]).head(8)
        self.eights = {key: [[q["player_name"], q["pos_bucket"], q["fam"] if isinstance(q["fam"], str) else "Role",
                              q["label"] if isinstance(q["label"], str) else "Role player", num(q["mp"], 0),
                              [num(q[m], 0) for m in METRICS],
                              [num(q["usg_raw" if s == "usg" else s], 2 if s == "ast_tov" else 1) for s in STATS], num(q["bpm"]), num(q["ovr"], 0), num(q["prod"], 2), style_of(q)]
                             for q in d.to_dict("records")]
                       for key, d in e.groupby(["team", "season"]) if len(d) == 8}

        # Average production by position and level: a role held at another level is read at the coach's own.
        self.usual_prod = usual_production(P)
        self.level = P.groupby(["team", "season"]).lvl.first().to_dict()
        self.live = live_board(P)
        self.pool = self.live[(self.live.mp >= 8) & (self.live.GP >= 4)].copy()
        self.pool["overall"] = self.pool.val.rank(pct=True)
        self.examples = {lv: self.level_examples(lv) for lv in TIERS}

    def eight(self, team, season, job="Head coach", lv=None):
        """`lv` = the level to read it for. Each player from another level also gets the production that
        would stand out as much there: the same distance above that level's average player."""
        r, at = self.T.loc[(team, season)], self.level.get((team, season))
        rows, usual = self.eights[(team, season)], self.usual_prod
        moved = lv and at and at != lv
        rows = [[*e[:10], num(e[9] + usual[e[1], lv] - usual[e[1], at], 2) if moved and e[9] is not None else None, e[10]] for e in rows]
        return {"s": int(season), "t": team, "j": job, "rec": r.record, "rk": int(r["rank"]),
                "vs": num(r.vs), "m": num(r.margin), "e": rows}

    def level_examples(self, lv):
        """Recent teams at a level that were good and beat expectations, for coaches without a record."""
        T = self.T
        good = T.margin[[self.level.get(i) == lv for i in T.index]].quantile(.7)
        z = T[(T.index.get_level_values(1) >= 2022) & (T.index.get_level_values(1) <= LAST)]
        z = z.dropna(subset=["vs"]).sort_values("vs", ascending=False)
        return [self.eight(*i) for i in z.index
                if i in self.eights and self.level.get(i) == lv and z.loc[i].margin > good][:4]

    # ── One coach ──
    def coach(self, name):
        team = self.now[name]
        lv = self.level.get((team, LIVE_YEAR), "LM")
        cs = self.C[self.C.coach == name].sort_values("season")
        eff = float(cs[cs.season >= FIRST].w.sum())
        thin = eff < THIN_HISTORY
        x = self.X[self.X.coach == name]
        if thin:
            x = pd.concat([x, self.this_season[self.this_season.team == team]], ignore_index=True)
        x = x.copy()
        x["W"] = (x.w * x.Min_per / 60 * .5 ** ((LAST - x.season) / HALF_LIFE) * np.where(x.season >= NIL_ERA, 1.25, 1)
                  * x.lvl.map(lambda l: [1, .85, .7, .7][abs(TIERS.index(l) - TIERS.index(lv))]))
        out = {
            "coach": name, "team": team, "lvl": SHOWN[lv], "eff": num(eff, 2), "thin": thin,
            "yrs": int(cs[cs.season >= FIRST].season.nunique()),
            "conf": "High" if eff >= 8 else "Medium" if eff >= THIN_HISTORY else "Low" if eff > 0 else "None",
            "jobs": sorted(({"t": t, "r": j, "a": int(d.season.min()), "b": int(d.season.max())}
                            for (t, j), d in cs.groupby(["team", "role"], sort=False)), key=lambda s: s["a"]),
        }
        out["types"], out["skills"], style, weight = self.types_and_style(x, lv)
        t = self.t.merge(cs[["team", "season", "w", "role"]].rename(columns={"role": "job"}), on=["team", "season"])
        t = t[t.GP >= 8]
        out["dev"] = self.development(t)
        out.update(self.top_eights(cs, lv))
        # The school's own last few teams, whoever coached them, less the ones already in t8.
        have = {(q["t"], q["s"]) for q in out["t8"]}
        out["ty"] = [self.eight(team, s, None, lv) for s in range(LAST, LAST - TEAM_SEASONS, -1)
                     if (team, s) not in have and (team, s) in self.eights and (team, s) in self.T.index]
        if len(out["bp"]) < 2:
            out["lb"] = self.examples[lv]
        out["skd"] = self.skill_by_skill(self.D[self.D.coach == name])
        counts = x.groupby("pos_bucket").size()
        style = {b: v for b, v in style.items() if counts.get(b, 0) >= (2 if thin else 4)}
        out["cf"] = {b: num(weight[b] / (weight[b] + 4), 2) for b in style}
        out["fit"] = self.fits(style, team, thin)
        me = self.live[(self.live.team == team) & (self.live.mp >= 4)].sort_values("mp", ascending=False)
        out["rot"] = [[q.player_name, q.pos_bucket, q.fam if isinstance(q.fam, str) else "Role", q.label, num(q.mp, 0)]
                      for q in me[me.mp >= 8].itertuples()]
        return out, self.fan_page(name, cs, t)

    def types_and_style(self, x, lv):
        types, skills, style, weight = [], {}, {}, {}
        for b in BUCKETS:
            z = x[x.pos_bucket == b]
            total = z.W.sum()
            if not len(z):
                continue
            for f, d in z.groupby("fam"):
                n = d.W.sum()
                share, usual = n / total, float(self.usual.get((lv, b, f), .02))
                above = np.average(d.above.fillna(0), weights=d.W) * n / (n + 3)
                dv = d.dropna(subset=["res"])
                gain = float((dv.res * dv.W).sum() / (dv.W.sum() + 6)) if len(dv) else 0
                used = np.log2((share + .05) / (usual + .05)) * total / (total + 3)
                z_ = .55 * used * 1.2 + .35 * above / .12 + .1 * gain / .6
                if f == "Role" or d.pid.nunique() < 3:
                    continue
                top = d.sort_values("W", ascending=False).drop_duplicates("pid").head(5)
                types.append({
                    "b": b, "f": f, "fit": int(np.clip(round(50 * (1 + erf(z_ / 2 ** .5))), 1, 99)), "n": len(d),
                    "use": num(100 * share, 0), "norm": num(100 * usual, 0), "perf": num(100 * above, 0),
                    "dud": int(d.dud.eq(True).sum()), "arch": collections.Counter(d.base).most_common(4),
                    "ex": [[q.player_name, int(q.season), q.team, q.label, num(q.ppg), q.job[0]] for q in top.itertuples()]})
            v = (z[Q].mul(z.W, axis=0).sum() / (total + 4)).values
            style[b], weight[b] = v, total
            skills[b] = [int(round(100 * a)) for a in v]
        return sorted(types, key=lambda q: -q["fit"]), skills, style, weight

    def development(self, t):
        if not len(t):
            return None
        rr = t.dropna(subset=["res"])
        row = lambda q: {"n": q.player_name, "s": int(q.season), "t": q.team, "a": q.label,
                         "frm": q.team_p if q.new else None, "b0": num(q.bpm_p), "b1": num(q.bpm),
                         "m0": num(q.mp_p, 0), "m1": num(q.mp, 0), "r": num(q.res)}
        bad = t[t.dud].copy()
        bad["k"] = bad.res.fillna(-3) + (bad.season - LAST) * .25
        return {"n": len(rr), "avg": num(rr.res.sum() / (len(rr) + 8), 2), "dud": num(100 * t.dud.mean(), 0),
                "dudn": num(100 * self.miss_rate, 0), "nd": int(t.dud.sum()), "all": len(t),
                "up": [row(q) for q in rr.sort_values("res", ascending=False).head(6).itertuples()],
                "down": [row(q) for q in bad.sort_values("k").head(6).itertuples()]}

    def top_eights(self, cs, lv):
        known = [(q.team, int(q.season), q.role) for q in cs[cs.season >= FIRST].itertuples()]
        t8 = [self.eight(*q, lv) for q in known if q[:2] in self.eights and q[:2] in self.T.index]
        rated = [q for q in t8 if q["vs"] is not None]
        out = {"t8": sorted(t8, key=lambda q: -q["s"]), "mix": None}
        # A recent season wins a close call.
        best = sorted((q for q in rated if q["vs"] > 0), key=lambda q: -(q["vs"] - .15 * (LAST - q["s"])))
        out["bp"] = [q["s"] for q in best[:4]]
        if len(rated) >= 6:
            z = sorted(rated, key=lambda q: -q["vs"])
            n = max(3, len(z) // 3)
            mean = lambda rows, i, v: num(np.mean([sum(e[i] == v for e in q["e"]) for q in rows]))
            out["mix"] = {"n": n, "m": len(z) - n,
                          "b": [[b, mean(z[:n], 1, b), mean(z[n:], 1, b)] for b in BUCKETS],
                          "f": [[f, mean(z[:n], 2, f), mean(z[n:], 2, f)] for f in FAMILIES]}
        return out

    def skill_by_skill(self, d):
        """Gains per skill, for everyone and for each type. A small group leans on the coach's overall result."""
        if len(d) < 4:
            return []
        overall = {}
        for k, _ in SKILLS:
            a = d.dropna(subset=["r_" + k])
            overall[k] = (a.w * a["r_" + k]).sum() / (a.w.sum() + self.trust[k][0]) if len(a) else 0

        def group(name, kind, g):
            rows = []
            for i, (k, sign) in enumerate(SKILLS):
                r, before = "r_" + k, k + "_0"
                a = g.dropna(subset=[r])
                if len(a) < 4:
                    continue
                gain = overall[k]
                if kind != "all":
                    gain += (np.average(a[r], weights=a.w) - gain) * a.w.sum() / (a.w.sum() + self.trust[k][1])
                # Examples must have improved in the plain number too, not only against expectation.
                top = a[(a[r] > 0) & (sign * (a[k] - a[before]) > 0)].sort_values(r, ascending=False).head(3)
                rows.append([i, num(gain), len(a), int((a[r] > 0).sum()), num(a[before].mean()), num(a[k].mean()),
                             [[q["player_name"], int(q["season"]), q["label_0"], num(q[before]), num(q[k])]
                              for q in top.to_dict("records")],
                             num(a["e_" + k].mean())])
            return {"n": name, "k": kind, "c": len(g), "s": sorted(rows, key=lambda q: -q[1])}

        out = [group("All players", "all", d)]
        for col, kind in (("fam_0", "fam"), ("base_0", "arch")):
            groups = sorted(d.groupby(col), key=lambda q: -len(q[1]))
            out += [group(n, kind, g) for n, g in groups if len(g) >= 4 and not n.startswith("Role")]
        return out

    def fits(self, style, team, thin):
        """{player key: [fit, bucket, family, final season?, overall, minutes, one percentile per metric, projected BPM, BPM, projected production, style percentiles]}"""
        def row(q, fit, overall):
            f = q["fam"] if isinstance(q["fam"], str) else "Role"
            return [fit, BUCKETS.index(q["pos_bucket"]), FAMILIES.index(f), int(q["final"]), overall, int(round(q["mp"])),
                    *(num(q[m], 0) for m in METRICS), num(q["proj"]), num(q["bpm"]), num(q["prod_next"], 2), style_of(q)]

        rows = {}
        for i in BUCKETS:
            z = self.pool[self.pool.pos_bucket == i]
            v = style.get(i)
            rank = pd.Series(z[Q].values @ v).rank(pct=True, method="first").values if v is not None else None
            for n, q in enumerate(z.to_dict("records")):
                # A new coach's own players made the profile, so their fit says nothing.
                fit = None if v is None or (thin and q["team"] == team) else max(1, int(round(100 * rank[n])))
                rows[q["key"]] = row(q, fit, int(round(100 * q["overall"])))
        # The coach's own bench is on the roster too, even with too few minutes for a fit.
        for q in self.live[self.live.team == team].to_dict("records"):
            rows.setdefault(q["key"], row(q, None, 0))
        return rows

    # ── The fan page: ranges only, never an exact price ──
    def fan_page(self, name, cs, t):
        heads = cs[cs.role == "Head coach"]
        h = self.P.merge(heads[["team", "season"]], on=["team", "season"])
        h = h[h.season <= LAST]
        if not len(h):
            return {"asst": sorted(set(cs.team))}
        moved = self.t[self.t.new][["pid", "season"]].drop_duplicates()
        moved = h.merge(moved, on=["pid", "season"])
        moved = moved[moved.Min_per >= 20]
        seniors = h[(h.yr == "Sr") & h.n_season.isna() & (h.Min_per >= 20)]
        seasons = [k for k in zip(heads.team, heads.season) if k in self.T.index]
        records = [re.match(r"(\d+)-(\d+)", str(self.T.loc[k].record)) for k in seasons]
        best = min(seasons, key=lambda k: self.T.loc[k]["rank"])
        rotation = h[h.Min_per >= 20].sort_values("price", ascending=False)
        up = t[(t.job == "Head coach") & ~t.new].dropna(subset=["price", "price_p"])
        up = up.assign(gain=up.price - up.price_p).sort_values("gain", ascending=False).head(3)
        ident = lambda q: {"n": q.player_name, "s": int(q.season), "t": q.team, "a": q.label}
        jumps = [{**ident(q), "v0": price_range(q.price_p), "v1": price_range(q.price)}
                 for q in up.itertuples() if q.gain > 0]
        return {
            "seasons": len(heads), "w": sum(int(m[1]) for m in records), "l": sum(int(m[2]) for m in records),
            "ac": int(h[h.role == 3].pid.nunique()),
            "trn": len(moved), "tr": price_range(num(moved.price.mean(), 0)),
            "grn": len(seniors), "gr": price_range(num(seniors.price.mean(), 0)),
            "best": [best[0], int(best[1]), int(self.T.loc[best]["rank"]), self.T.loc[best].record],
            "top": [{**ident(q), "p": num(q.ppg), "v": price_range(num(q.price, 0))}
                    for q in rotation.drop_duplicates("pid").head(5).itertuples()],
            "jump": [j for j in jumps if j["v0"] != j["v1"]],
            "arch": collections.Counter(b for b in rotation.base if not b.startswith("Role")).most_common(3),
            "five": [{**ident(d.iloc[0]), "b": b} for b in BUCKETS
                     for d in [rotation[rotation.pos_bucket == b]] if len(d)]}


def clean(v):
    if isinstance(v, dict):
        return {k: clean(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [clean(x) for x in v]
    if isinstance(v, np.generic):
        v = v.item()
    return None if isinstance(v, float) and v != v else v


STUDY = None


def one(name):
    profile, public = STUDY.coach(name)
    return clean(profile), clean(public)


def save(db, results, history=None):
    """Upserts by primary key, so running it twice leaves the same rows."""
    from datetime import datetime, timezone
    from db_retry import run_when_free
    now, names = datetime.now(timezone.utc).isoformat(), team_names()

    def upsert(table, rows, size, key):
        for i in range(0, len(rows), size):
            run_when_free(lambda: db.table(table).upsert(rows[i:i + size], on_conflict=key))
        print(f"  {table}: {len(rows)} rows")

    if history is not None:
        upsert("coach_seasons", history.to_dict("records"), 1000, "coach,team,season")
    upsert("coach_profiles", [{
        "team": p["team"], "team_names": names(p["team"]), "coach": p["coach"], "confidence": p["conf"],
        "seasons_counted": p["eff"], "profile": p, "updated_at": now} for p, _ in results], 4, "team")
    upsert("coach_public", [{"team": p["team"], "coach": p["coach"], "stats": {**f, "names": names(p["team"])}, "updated_at": now}
                            for p, f in results], 100, "team")


def main():
    global STUDY
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--coach", help="build one coach and print the profile")
    ap.add_argument("--history", help="coach history CSV (coach,team,season,role) to use instead of the saved one")
    ap.add_argument("--out", help="also save every profile to this JSON file")
    ap.add_argument("--write", action="store_true", help="save to Supabase")
    args = ap.parse_args()

    db = connect()
    coaches = load_coaches(db, args.history)
    STUDY = Study(lambda P: load_board(db, P), coaches, load_prices(db))
    print(f"{len(STUDY.now)} coaches, {len(STUDY.pool)} players to fit")
    if args.coach:
        print(json.dumps(one(args.coach), indent=1, ensure_ascii=False)[:20000])
        return
    import multiprocessing as mp   # fork: the workers share the loaded study
    with mp.get_context("fork").Pool(min(4, os.cpu_count() or 1)) as pool:
        results = pool.map(one, sorted(STUDY.now), chunksize=8)
    sizes = [len(json.dumps(p)) for p, _ in results]
    print("confidence:", dict(collections.Counter(p["conf"] for p, _ in results)),
          f"| profile size {np.mean(sizes) / 1024:.0f} KB on average, {max(sizes) / 1024:.0f} KB at most")
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(results, f, ensure_ascii=False)
    if args.write:
        save(db, results, coaches if args.history else None)
    else:
        print("Nothing was written. Add --write to save.")


if __name__ == "__main__":
    main()
