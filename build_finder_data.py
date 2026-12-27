"""
build_finder_data.py -- the static files behind Player Finder's past-player search (men's).
===========================================================================================
Reads the season files in data/, never Supabase. Writes:
    public/finder-names.json    every player with a season of 20%+ minutes, for the search box
    src/data/finderCutoffs.json where each style stat's 0th, 5th ... 100th percentile sat, per
                                season and position group, to rank a past player among their peers

Why a names file: a name search on historical_stats scans all 80,000 rows and took 1-9 seconds,
or timed out. Names, teams and seasons only: files in public/ can be read without signing in, so
never add ratings here. A chosen player's scores come from Supabase, by torvik_pid.

Re-run at rollover, after LAST_YEAR in archetype_past_seasons.py moves.
Usage: python build_finder_data.py
"""
import json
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


def main():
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
    print(f"{len(players)} players, {len(teams)} teams, {len(seasons)} seasons")


if __name__ == "__main__":
    main()
