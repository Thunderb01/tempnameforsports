"""
espn_positions_w.py -- ESPN's listed position for every women's player.
=======================================================================
Barttorvik's roles are built around men's sizes, so nearly half of the women it
calls "Wing G" (and a few guards) are forwards or centers on ESPN. assign_archetypes.py uses this
file to put those players in the Forward group.

Matched by w_players.espn_id only, never by name. Players without an ESPN ID
aren't in the file and keep Barttorvik's group. Writes
data/espn_positions_w_<year>.json: {torvik_pid: "G" | "F" | "C" | ...}.
Re-run after a run that adds players and their ESPN IDs.

    python espn_positions_w.py --year 2027
"""
import argparse
import json
import os
from concurrent.futures import ThreadPoolExecutor

import requests

from assign_archetypes import fetch_all
from espn_id_lookup import ESPN_HEADERS, ESPN_ROSTER_URL, load_team_map

SPORT = "womens-college-basketball"


def roster(team_id):
    for attempt in range(3):
        try:
            r = requests.get(ESPN_ROSTER_URL.format(sport_path=SPORT, team_id=team_id),
                             headers=ESPN_HEADERS, timeout=20)
            r.raise_for_status()
            return r.json().get("athletes", [])
        except requests.RequestException as e:
            err = e
    print(f"  ⚠ no roster for ESPN team {team_id}: {err}")
    return []


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--year", type=int, required=True)
    args = p.parse_args()
    from supabase import create_client
    db = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_KEY"])
    with ThreadPoolExecutor(4) as ex:
        rosters = list(ex.map(roster, sorted(set(load_team_map(SPORT).values()))))
    listed = {str(a["id"]): (a.get("position") or {}).get("abbreviation") for r in rosters for a in r}
    players = [x for x in fetch_all(db, "w_players", "id, torvik_pid, espn_id, on_board")
               if x["on_board"] and x["torvik_pid"] is not None]
    out = {str(x["torvik_pid"]): listed[str(x["espn_id"])] for x in players if listed.get(str(x["espn_id"]))}
    path = f"data/espn_positions_w_{args.year}.json"
    with open(path, "w", encoding="utf-8") as f:
        json.dump(out, f, sort_keys=True, indent=0)
        f.write("\n")
    print(f"{path}: {len(out)} of {len(players)} on-board players")


if __name__ == "__main__":
    main()
