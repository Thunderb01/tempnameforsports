"""
archetype_past_seasons.py -- archetypes for past seasons (2010-2026), men's.
=========================================================================
Labels past seasons with the same rules AND the same scoring steps as the live
2027 board, from two files per season:
    data/trank_adv_<year>.csv (2010-2025), data/trank_data_2026.csv
    data/<year>_pbp_playerstat_array.json

Results go to historical_stats (2010-2025, run supabase/historical_archetypes.sql
first) and season_board_archive (2026). Only existing rows are updated, and the
Time Machine's own metrics (sei/ath/ris/dds/cdi) and NIL are never touched:
those are unshrunk, and partly from older formulas, so labels built on them
would not mean the same thing as today's. The scores the labels did use are in
archetype_inputs.

2009 can't be labelled the same way: Barttorvik has no play-by-play for it.

Players are matched by torvik_pid. A few players a season have a different pid
in the two Barttorvik files; those are linked by shot totals within the team
(see link_by_shot_line), never by name.

Usage:
    python archetype_past_seasons.py --all --preview-csv exports/x.csv   # no writes
    python archetype_past_seasons.py --all --write
    python archetype_past_seasons.py --year 2015 --write
    python archetype_past_seasons.py --check-live      # compare 2027 with the saved labels
Safe to re-run. Env: SUPABASE_URL, SUPABASE_SERVICE_KEY (not needed for a preview).
"""

import argparse
import csv
import json
import os
import sys
import time
from collections import Counter

try:
    from dotenv import load_dotenv
    load_dotenv(".env.local")
except ImportError:
    pass

import pandas as pd
from postgrest.exceptions import APIError

import archetypes as A
import torvik_metrics as T
from assign_archetypes import add_off_ball_shooters, fetch_all, gather_inputs, load_csv_by_pid, load_param_overrides
from db_retry import run_query
from import_pbp_shot_assists import IDX, build_rows

FIRST_YEAR, LAST_YEAR = 2010, 2026
BATCH = 200
ASSISTED = ["assisted_pct_rim", "assisted_pct_mid", "assisted_pct_three"]
# sb_* totals the live formulas look for. All blank = every player uses the
# Torvik fallback, which is what the 2027 run does.
SB_TOTALS = ["ast", "mp", "tov", "fga", "fta", "stl", "blk", "pf"]


def paths(year):
    trank = {2026: "data/trank_data_2026.csv", 2027: "data/torvik_2027.csv"}.get(year, f"data/trank_adv_{year}.csv")
    return trank, f"data/{year}_pbp_playerstat_array.json"


def link_by_shot_line(df, pbp):
    """{csv pid: pbp pid} for players whose pid differs between the files.
    Same team; 2-point makes, 2-point attempts and 3-point makes each within 2;
    and no other candidate on either side. (Missed threes aren't compared: the
    older play-by-play files undercount them.)"""
    v = lambda x: 0 if pd.isna(x) else int(x)
    csv_pids, pbp_pids = set(df["pid"]), {r[IDX["pid"]] for r in pbp}
    # Rim and midrange are summed: the two files don't always split them alike.
    spare = [(r[IDX["pid"]], r[IDX["school"]], r[IDX["rim_made"]] + r[IDX["mid_made"]],
              sum(r[IDX[k]] for k in ("rim_made", "rim_missed", "mid_made", "mid_missed")),
              r[IDX["three_made"]])
             for r in pbp if r[IDX["pid"]] not in csv_pids]
    links = {}
    for _, r in df[~df["pid"].isin(pbp_pids)].iterrows():
        made = v(r["rimmade"]) + v(r["midmade"])
        att = v(r["rimmade+rimmiss"]) + v(r["midmade+midmiss"])
        if att + v(r["TPM"]) < 10:
            continue  # too few shots to identify anyone
        hits = [s[0] for s in spare if s[1] == r["team"] and abs(s[2] - made) <= 2
                and abs(s[3] - att) <= 2 and abs(s[4] - v(r["TPM"])) <= 2]
        if len(hits) == 1:
            links[int(r["pid"])] = hits[0]
    used = Counter(links.values())
    return {k: p for k, p in links.items() if used[p] == 1}


def score(df):
    """The live pipeline's shrunk composites (torvik_metrics.main)."""
    df["pos_bucket"] = df["role"].apply(T.normalise_pos)
    for c in SB_TOTALS:
        df[f"sb_tot_{c}"] = float("nan")
    pool = df["Min_per"] >= 20
    shrink = lambda s: T.shrink_toward_average(s, df["mp"], df["mp"].max())
    return pd.DataFrame({
        "sei": shrink(T.compute_sei(df, reference_mask=pool)),
        "ath": shrink(T.compute_ath(df, reference_mask=pool)),
        "ris": shrink(T.compute_ris(df, reference_mask=pool)),
        "dds": shrink(T.compute_dds(df, reference_mask=pool)),
        "cdi": shrink(T.compute_cdi(df, reference_mask=pool)),
        "shot_difficulty": shrink(T.compute_shot_difficulty(df, reference_mask=pool)[0]),
    })


def label_season(year, params):
    """[{pid, name, team, mpg, gp, has_pbp, assisted, scores, inputs, result}]"""
    csv_path, pbp_path = paths(year)
    with open(pbp_path) as f:
        pbp = json.load(f)
    by_pid = build_rows(pbp, year)

    df = T.read_trank_csv(csv_path)
    df["pid"] = pd.to_numeric(df["pid"], errors="coerce")
    df = df[df["pid"].notna()].drop_duplicates("pid").reset_index(drop=True)
    df["pid"] = df["pid"].astype(int)

    links = link_by_shot_line(df, pbp)
    shots = {p: by_pid.get(links.get(p, p)) for p in df["pid"]}
    for c in ASSISTED:
        df[c] = pd.to_numeric(pd.Series([(shots[p] or {}).get(c) for p in df["pid"]]), errors="coerce")
    scores = score(df)
    # Not in the play-by-play at all = unknown. (The formula would read it as
    # "never assisted" and overrate the player.)
    has_pbp = pd.Series([shots[p] is not None for p in df["pid"]])
    scores.loc[~has_pbp, "shot_difficulty"] = float("nan")

    raw = load_csv_by_pid(csv_path, T)
    add_off_ball_shooters(raw, csv_path, T, year, dict(zip(df["pid"], df["assisted_pct_three"])))

    out = []
    for i, r in df.iterrows():
        role = r["role"]
        if pd.isna(role) or not str(role).strip():
            continue  # no position on file, no archetype (spec section 11)
        pid = int(r["pid"])
        out.append({"pid": pid, "name": r["player_name"], "team": r["team"], "mpg": A._num(r["mp"]),
                    "gp": A._num(r["GP"]), "has_pbp": bool(has_pbp[i]), "linked": pid in links,
                    "bucket": r["pos_bucket"], "assisted": {c: A._num(r[c]) for c in ASSISTED},
                    "scores": gather_inputs(scores.loc[i].to_dict(), raw[pid])})
    ranked = A.rank_within_position([(p["bucket"], p["scores"]) for p in out])
    for p, inputs in zip(out, ranked):
        p["inputs"] = inputs
        p["result"] = A.classify(inputs, p["bucket"], params)
    return out


# ── Supabase ──────────────────────────────────────────────────────────────────
def client():
    url, key = os.environ.get("SUPABASE_URL", ""), os.environ.get("SUPABASE_SERVICE_KEY", "")
    if not url or not key:
        sys.exit("Set SUPABASE_URL and SUPABASE_SERVICE_KEY.")
    from supabase import create_client
    return create_client(url, key)


def label_fields(p):
    res = p["result"]
    return {"archetype": res["label"], "archetype_base": res["base"],
            "archetype_elite": res["elite"], "archetype_group": res["group"]}


def save_batch(db, table, rows, conflict, attempts=5):
    """Upsert one batch, waiting and retrying if the database is overloaded
    (57014 = statement timeout; the batch was rolled back). Never run several
    copies of this script with --write at once: that is what overloads it."""
    for attempt in range(1, attempts + 1):
        try:
            return run_query(db.table(table).upsert(rows, on_conflict=conflict))
        except APIError as e:
            if e.code != "57014" or attempt == attempts:
                raise
            print(f"    database busy, retrying in {5 * attempt}s")
            time.sleep(5 * attempt)


def fetch_season_rows(db, year):
    """A season's historical_stats rows. Paged by (name, id), which the
    (year, name) index serves; ordering by id alone scans every season and
    timed out."""
    rows = []
    while True:
        batch = run_query(db.table("historical_stats").select("id, torvik_pid, name").eq("year", year)
                          .order("name").order("id").range(len(rows), len(rows) + 999)).data or []
        rows += batch
        if len(batch) < 1000:
            return rows


def saved_inputs(p):
    return {**p["inputs"], **{f"{k}_score": p["scores"][k] for k in A.COMPOSITES}}


def archive_has_inputs(db):
    """Player Finder matches past players on archetype_inputs."""
    try:
        run_query(db.table("season_board_archive").select("archetype_inputs").limit(1))
        return True
    except APIError as e:
        if e.code != "42703":  # undefined column
            raise
        print("    season_board_archive has no archetype_inputs column: run "
              "supabase/add_archive_archetype_inputs.sql, then this again, or Player Finder can't match this season")
        return False


def write_season(db, year, players):
    """Update rows already on file. Upserts carry the row's own key and
    required columns, so re-sending one is harmless."""
    by_pid = {p["pid"]: p for p in players}
    rows = []
    if year <= 2025:
        table, conflict = "historical_stats", "torvik_pid,year"
        for r in fetch_season_rows(db, year):
            p = by_pid.get(r["torvik_pid"])
            if p:
                rows.append({"torvik_pid": p["pid"], "year": year, "name": r["name"], **label_fields(p),
                             **p["assisted"], "shot_difficulty": p["scores"]["shot_difficulty"],
                             "archetype_inputs": saved_inputs(p)})
    else:
        table, conflict = "season_board_archive", "season_year,player_id"
        has_inputs = archive_has_inputs(db)
        for r in fetch_all(db, table, "id, torvik_pid, player_id, name", eq={"season_year": year}):
            p = by_pid.get(r["torvik_pid"])
            if p:
                rows.append({"season_year": year, "player_id": r["player_id"], "name": r["name"],
                             **label_fields(p), "archetypes": [p["result"]["label"]],
                             "assisted_pct_rim": p["assisted"]["assisted_pct_rim"],
                             **({"archetype_inputs": saved_inputs(p)} if has_inputs else {})})
    for i in range(0, len(rows), BATCH):
        save_batch(db, table, rows[i:i + BATCH], conflict)
    print(f"    wrote {len(rows)} rows to {table} ({len(players) - len(rows)} labelled players have no row there)")


def check_live(db, players):
    """How many saved 2027 labels this script reproduces."""
    pids = {r["id"]: r["torvik_pid"] for r in fetch_all(db, "players", "id, torvik_pid")}
    saved = {pids.get(r["player_id"]): r["archetype"] for r in
             fetch_all(db, "player_stats", "id, player_id, archetype", eq={"calendar_year": 2027}) if r["archetype"]}
    for floor in (0, 10):
        both = [p for p in players if p["pid"] in saved and (p["mpg"] or 0) >= floor]
        same = sum(p["result"]["label"] == saved[p["pid"]] for p in both)
        print(f"  {floor}+ mpg: {same}/{len(both)} labels identical ({same / len(both):.1%})")
    diff = [p for p in both if p["result"]["label"] != saved[p["pid"]]]
    for p in diff[:15]:
        print(f"    {p['name']} ({p['team']}): saved {saved[p['pid']]}, here {p['result']['label']}")


def report(year, players):
    core = [p for p in players if (p["mpg"] or 0) >= 10 and (p["gp"] or 0) >= 5]
    missing = [p for p in core if not p["has_pbp"]]
    role = sum(p["result"]["base"].startswith("Role ") for p in core)
    star = sum(p["result"]["base"].startswith(("Superstar", "Dominant", "All-Around Star")) for p in core)
    elite = sum(p["result"]["elite"] for p in core)
    print(f"  {year}: {len(players)} labelled | 10+ mpg: {len(core)}, with play-by-play "
          f"{len(core) - len(missing)} ({1 - len(missing) / len(core):.2%}), relinked {sum(p['linked'] for p in core)} | "
          f"star {star / len(core):.1%}, elite {elite / len(core):.1%}, role only {role / len(core):.1%}")
    for p in missing:
        print(f"      no play-by-play: {p['name']} ({p['team']}, {p['gp']:.0f} games, {p['mpg']:.1f} mpg)")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--year", type=int)
    ap.add_argument("--all", action="store_true", help=f"{FIRST_YEAR}-{LAST_YEAR}")
    ap.add_argument("--write", action="store_true")
    ap.add_argument("--preview-csv")
    ap.add_argument("--check-live", action="store_true")
    args = ap.parse_args()

    db = client() if args.write or args.check_live or os.environ.get("SUPABASE_URL") else None
    params = A.resolve_params(load_param_overrides(db, "archetype_params") if db else {})
    if args.check_live:
        players = label_season(2027, params)
        report(2027, players)
        check_live(db, players)
        return
    if not args.all and not args.year:
        sys.exit("Pass --year or --all.")
    if args.year and not FIRST_YEAR <= args.year <= LAST_YEAR:
        sys.exit(f"--year must be {FIRST_YEAR}-{LAST_YEAR}.")
    years = list(range(FIRST_YEAR, LAST_YEAR + 1)) if args.all else [args.year]

    if args.write and min(years) <= 2025:
        try:
            db.table("historical_stats").select("archetype,archetype_inputs,assisted_pct_rim,shot_difficulty").limit(1).execute()
        except Exception as e:
            sys.exit(f"historical_stats has no archetype columns yet: run supabase/historical_archetypes.sql first. ({e})")

    preview = []
    for y in years:
        players = label_season(y, params)
        report(y, players)
        preview += [(y, p) for p in players]
        if args.write:
            write_season(db, y, players)

    if args.preview_csv:
        os.makedirs(os.path.dirname(args.preview_csv) or ".", exist_ok=True)
        with open(args.preview_csv, "w", newline="", encoding="utf-8") as f:
            w = csv.writer(f)
            w.writerow(["season", "name", "team", "position", "games", "mpg", "archetype", "has_play_by_play"]
                       + A.ALL_INPUTS)
            for y, p in preview:
                w.writerow([y, p["name"], p["team"], p["bucket"], p["gp"], p["mpg"], p["result"]["label"], p["has_pbp"]]
                           + [None if p["inputs"].get(k) is None else round(p["inputs"][k], 3) for k in A.ALL_INPUTS])
        print(f"Preview: {args.preview_csv} ({len(preview)} rows)")
    if not args.write:
        print("Nothing saved. Re-run with --write to save.")


if __name__ == "__main__":
    main()
