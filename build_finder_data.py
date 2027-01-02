"""
build_finder_data.py -- the static files behind Player Finder's past-player search (men's).
===========================================================================================
Reads the season files in data/ and, for finderProduction.json, saved prices in Supabase. Writes:
    public/finder-names.json    every player with a season of 20%+ minutes, for the search box
    src/data/finderCutoffs.json where each style stat's 0th, 5th ... 100th percentile sat, per
                                season and position group, to rank a past player among their peers
    src/data/finderProduction.json  what turns a past season into the Sandbox's production score:
                                each season's average Overall and BPM, the usual production by
                                position and level, and each archetype's family. Averages only.

Why a names file: a name search on historical_stats scans all 80,000 rows and took 1-9 seconds,
or timed out. Names, teams and seasons only: files in public/ can be read without signing in, so
never add ratings here. A chosen player's scores come from Supabase, by torvik_pid.

Re-run at rollover, after LAST_YEAR in archetype_past_seasons.py moves.
Usage: python build_finder_data.py               (needs SUPABASE_URL and SUPABASE_SERVICE_KEY)
       python build_finder_data.py --production  only finderProduction.json, about 2 minutes
"""
import json
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np

import archetypes as A
from archetype_past_seasons import FIRST_YEAR, LAST_YEAR, label_season

MIN_PCT = 20      # same reference pool as the ratings; MIN_MINUTES_PCT in src/lib/playerMatch.js
# Order matters: STYLE_KEYS in src/lib/playerMatch.js reads the lists by position.
STYLE = ["usg", "ast_to", "tpa_pg", "three_pct", "rim_share", "shot_difficulty", "blk_40", "stl_40", "orb_pct", "drb_pct", "height"]
STEPS = np.arange(0, 101, 5)


def inches(h):
    try:
        ft, inch = str(h).split("-")[:2]
        n = int(ft) * 12 + int(inch)
        return n if 60 <= n <= 96 else None
    except ValueError:
        return None


def season(year):
    import pandas as pd
    import torvik_metrics as T
    from archetype_past_seasons import paths
    df = T.read_trank_csv(paths(year)[0])
    heights = {int(p): inches(h) for p, h in zip(pd.to_numeric(df["pid"], errors="coerce"), df["ht"]) if pd.notna(p)}
    pool = [p for p in label_season(year, A.resolve_params({})) if (p["inputs"].get("min_pct") or 0) >= MIN_PCT]
    cut = {}
    for group in ("guard", "wing", "forward", "big"):
        rows = [{**p["inputs"], "height": heights.get(p["pid"])} for p in pool if p["result"]["group"] == group]
        cut[group] = [[round(float(q), 3) for q in np.percentile([r[k] for r in rows if r.get(k) is not None], STEPS)] for k in STYLE]
    return year, [(p["pid"], p["name"], p["team"]) for p in pool], cut


def production():
    """Overall as saved for the Time Machine runs about 2 points above the coach profiles', which use today's
    formulas. Measured against its own season's average, the two agree (r = 0.98)."""
    import pandas as pd
    import coach_profiles as C
    import torvik_metrics as T
    import transfer_study as TS
    best = T.rating_team_budget("HM") * T.NIL_BUDGET_TIERS["max_player_share"]
    P = C.quiet(TS.load)
    C.add_production(P)
    pool = P[(P.Min_per >= MIN_PCT) & P.bpm.notna()]
    db, cols = C.connect(), "id,torvik_pid,open_market_high,nil_valuation,nil_ovr_value"
    seasons = {}
    for year in range(FIRST_YEAR, LAST_YEAR + 1):
        old = year < 2026   # 2026 on is in the archive
        saved = C.fetch(db, *(("historical_stats", cols, lambda q: q.eq("year", year).gte("torvik_min_pct", MIN_PCT)) if old else
                              ("season_board_archive", cols, lambda q: q.eq("season_year", year).not_.is_("torvik_pid", "null"))))
        z = pool[pool.season == year]
        saved = saved[saved.torvik_pid.isin(z.pid)]
        top = saved.open_market_high * saved.nil_ovr_value / saved.nil_valuation.where(saved.nil_valuation > 0)
        ovr = (60 + 39 * np.sqrt((top / best).clip(0, 1))).dropna()
        seasons[year] = [round(float(v), 3) for v in (ovr.mean(), ovr.std(), z.bpm.mean(), z.bpm.std())]
        print(year, len(z), len(ovr), seasons[year])
    # The same average C.Study reads a past role at the coach's level with.
    usual = C.usual_production(P)
    out = {"seasons": seasons, "families": {b: C.fam(b) for b in sorted(P.base.unique())},
           "usual": {b: {lv: round(float(usual[b, lv]), 3) for lv in C.TIERS} for b in C.BUCKETS}}
    with open("src/data/finderProduction.json", "w") as f:
        json.dump(out, f, separators=(",", ":"))
        f.write("\n")


def main():
    if "--production" in sys.argv:
        return production()
    years = range(FIRST_YEAR, LAST_YEAR + 1)
    with ProcessPoolExecutor(4) as ex:
        seasons = sorted(ex.map(season, years), key=lambda s: s[0])
    teams, players = {}, {}
    for year, pool, _ in seasons:
        for pid, name, team in pool:
            t = teams.setdefault(team, len(teams))
            p = players.setdefault(pid, [pid, name, year, year, []])
            p[1], p[3] = name, year
            p[4] = [x for x in p[4] if x != t] + [t]   # latest team last
    with open("public/finder-names.json", "w", encoding="utf-8") as f:
        json.dump({"teams": list(teams), "players": list(players.values())}, f, separators=(",", ":"), ensure_ascii=False)
    with open("src/data/finderCutoffs.json", "w") as f:
        json.dump({str(y): c for y, _, c in seasons}, f, separators=(",", ":"))
        f.write("\n")
    production()
    print(f"{len(players)} players, {len(teams)} teams, {len(seasons)} seasons")


if __name__ == "__main__":
    main()
