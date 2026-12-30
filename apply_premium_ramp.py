"""
apply_premium_ramp.py — apply the NIL premium ramp to the live board from
Supabase data alone (no Barttorvik download, no stats refresh).
==========================================================================

torvik_metrics.py compresses mid-tier NIL prices (premium ramp, see
CLAUDE.md "Premium ramp" and data/nil_budget_tiers.json) on every pipeline
run. This one-off applies the same compression to the values ALREADY in
Supabase, so the site switches over without waiting for the next full
pipeline run. The next normal pipeline run recomputes everything from fresh
stats and overwrites what this writes; it is a bridge, not a second
valuation path.

Inputs, per men's player (players row with nil_valuation > 0 and
nil_cap_share set, i.e. already valued on the budget-tier scale):
  - W        = player_stats.nil_perf_score for --year (the pipeline's NIL
               performance score, written every run)
  - rating   = players.nil_rating_value if already set, else nil_valuation
               (= the uncompressed budget-tier value, before this script)
  - tier     = from nil_valuation / nil_cap_share (= the tier's team budget)
  - boosts   = rating / (tier ceiling x curve(W, V)) -- the position / class /
               3PT-specialist multipliers, recovered exactly from the stored
               value, except for players clipped at the tier ceiling (whose
               W is far above the ramp, so the price is the rating anyway)
Writes: players.nil_valuation, open_market_low/high, nil_cap_share scaled
by price/current, players.nil_rating_value = rating, players.nil_ovr_value
(HM-equivalent rating x ovr_level_factor, once supabase/add_nil_ovr_value.sql
has run), and the season's player_stats.nil_valuation. Projected tier is untouched (rating-based).
nil_valuation_overall is left for the next pipeline run (not displayed).

Idempotent: a second run computes the same price and writes nothing new.

    python apply_premium_ramp.py --year 2027            # preview, writes nothing
    python apply_premium_ramp.py --year 2027 --write

Needs SUPABASE_URL and, unless a proxy injects it, SUPABASE_SERVICE_KEY
(read from .env.local if python-dotenv is installed). Men's only.
"""

import argparse
import csv
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor

import requests

from code_version import require_current_code

HERE = os.path.dirname(os.path.abspath(__file__))

try:
    from dotenv import load_dotenv
    load_dotenv(os.path.join(HERE, ".env.local"))
except ImportError:
    pass

with open(os.path.join(HERE, "data", "nil_budget_tiers.json")) as f:
    CFG = json.load(f)
TIERS = CFG["tiers"]
MAX_SHARE = CFG["max_player_share"]
RAMP = CFG["premium_ramp"]


def rating_ceiling(tier):
    """Per-player ceiling RATINGS are measured on (torvik_metrics.rating_team_budget)."""
    return (CFG["rating_team_budget"] if tier == "HM" else TIERS[tier]["team_budget"]) * MAX_SHARE


def curve(w, v):
    """W^3 x (1 - (1 - V^4)(1 - W)^2)^1.5 -- the shape compute_nil_valuation uses."""
    return w ** 3 * (1 - (1 - v ** 4) * (1 - w) ** 2) ** 1.5


def tier_for_budget(budget):
    best = min(TIERS, key=lambda t: abs(TIERS[t]["team_budget"] - budget))
    return best if abs(TIERS[best]["team_budget"] - budget) <= 0.01 * budget else None


def ovr_value(w, boosts, tier):
    """HM-equivalent rating x the tier's ovr_level_factor (compute_nil_valuation's ovr_value)."""
    hm = TIERS["HM"]
    hm_ceiling = rating_ceiling("HM")
    hm_value = min(max(min(hm_ceiling * curve(w, hm["competition_factor"]), hm_ceiling) * boosts, 0.0), hm_ceiling)
    return hm_value * TIERS[tier]["ovr_level_factor"]


def ramp_price(w, rating, tier):
    """Compressed price for one player: same math as compute_nil_valuation."""
    t = TIERS[tier]
    ceiling = t["team_budget"] * MAX_SHARE
    full_rating = rating_ceiling(tier) * curve(w, t["competition_factor"])
    boosts = rating / full_rating if full_rating > 0 else 1.0
    full = min(rating * ceiling / rating_ceiling(tier), ceiling)  # same value, at the real budget
    base_ceiling = t["base_player_ceiling"]
    base_curve = min(base_ceiling * curve(w, t["base_competition_factor"]), base_ceiling)
    base_value = min(max(base_curve * boosts, 0.0), base_ceiling)
    x = min(max((w - RAMP["w_start"]) / (RAMP["w_end"] - RAMP["w_start"]), 0.0), 1.0)
    s = x * x * (3 - 2 * x)
    price = (1 - s) * base_value + s * max(full, base_value)
    return min(max(price, 0.0), ceiling), boosts


class Rest:
    def __init__(self):
        url = os.environ.get("SUPABASE_URL", "").rstrip("/")
        if not url:
            sys.exit("SUPABASE_URL is not set (env or .env.local).")
        self.base = f"{url}/rest/v1"
        self.s = requests.Session()
        key = os.environ.get("SUPABASE_SERVICE_KEY")
        if key:
            self.s.headers.update({"apikey": key, "Authorization": f"Bearer {key}"})
        self.s.headers["Content-Type"] = "application/json"

    def get_all(self, table, select, params=None):
        out, page = [], 1000
        while True:
            r = self.s.get(f"{self.base}/{table}", params={"select": select, **(params or {})},
                           headers={"Range": f"{len(out)}-{len(out) + page - 1}"}, timeout=60)
            r.raise_for_status()
            rows = r.json()
            out.extend(rows)
            if len(rows) < page:
                return out

    def patch(self, table, filters, body):
        r = self.s.patch(f"{self.base}/{table}", params=filters, data=json.dumps(body),
                         headers={"Prefer": "return=minimal"}, timeout=60)
        r.raise_for_status()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--year", type=int, required=True, help="Season whose player_stats.nil_perf_score to use")
    ap.add_argument("--write", action="store_true", help="Actually write (default: preview only)")
    ap.add_argument("--out", default="premium_ramp_preview.csv")
    args = ap.parse_args()
    if args.write:
        require_current_code()

    db = Rest()
    # Refuse if the migration isn't complete: without the view column the
    # site would rate on compressed prices and drop mid-tier OVRs.
    def has_col(col):
        try:
            for table in ("players", "vw_players"):
                db.get_all(table, col, {"limit": 1})
            return True
        except requests.HTTPError:
            return False
    if not has_col("nil_rating_value"):
        sys.exit("players/vw_players.nil_rating_value missing; run supabase/add_nil_rating_value.sql first.")
    # OVR value (option B) only once supabase/add_nil_ovr_value.sql has run.
    write_ovr = has_col("nil_ovr_value")
    if not write_ovr:
        print("⚠ nil_ovr_value missing on players or vw_players -- run supabase/add_nil_ovr_value.sql; "
              "skipping OVR values this run.")

    players = db.get_all("players", "id,name,current_team,nil_valuation,open_market_low,open_market_high,"
                                    "nil_cap_share,nil_rating_value" + (",nil_ovr_value" if write_ovr else ""),
                         {"nil_valuation": "gt.0", "nil_cap_share": "not.is.null"})
    stats = db.get_all("player_stats", "id,player_id,nil_perf_score",
                       {"calendar_year": f"eq.{args.year}", "nil_perf_score": "not.is.null"})
    w_by_player = {s["player_id"]: s for s in stats}
    print(f"{len(players)} valued players, {len(stats)} with a {args.year} nil_perf_score")

    updates, skipped, odd = [], {"no_score": 0, "no_tier": 0}, []
    for p in players:
        st = w_by_player.get(p["id"])
        if not st:
            skipped["no_score"] += 1
            continue
        price_now = float(p["nil_valuation"])
        tier = tier_for_budget(price_now / float(p["nil_cap_share"]))
        if tier is None:
            skipped["no_tier"] += 1
            continue
        rating = float(p["nil_rating_value"] or price_now)
        w = float(st["nil_perf_score"])
        price, boosts = ramp_price(w, rating, tier)
        clipped = rating >= rating_ceiling(tier) * 0.999
        if not clipped and not 0.9 <= boosts <= 1.5:
            odd.append((p["name"], p["current_team"], tier, round(w, 4), round(boosts, 3)))
        scale = price / price_now
        ovr = ovr_value(w, boosts, tier)
        updates.append({
            "id": p["id"], "stats_id": st["id"], "name": p["name"], "team": p["current_team"],
            "tier": tier, "w": w, "rating": rating, "old": price_now, "new": price, "scale": scale,
            "had_rating": p["nil_rating_value"] is not None,
            "ovr": ovr, "ovr_changed": write_ovr and abs(ovr - float(p.get("nil_ovr_value") or 0)) > 0.5,
            "patch": {
                "nil_valuation": price,
                "open_market_low": float(p["open_market_low"] or 0) * scale,
                "open_market_high": float(p["open_market_high"] or 0) * scale,
                "nil_cap_share": round(float(p["nil_cap_share"]) * scale, 6),
                "nil_rating_value": rating,
            },
        })

    print(f"skipped: {skipped['no_score']} with no {args.year} score, {skipped['no_tier']} with an unrecognised budget")
    if odd:
        print(f"⚠ {len(odd)} players whose implied boost is outside 0.9-1.5 (stored value and score from "
              f"different runs?) -- first 10:")
        for o in odd[:10]:
            print("   ", o)
    for t in TIERS:
        rows = [u for u in updates if u["tier"] == t]
        if rows:
            ratios = sorted(u["scale"] for u in rows)
            print(f"  {t:4} {len(rows):5} players, median price change x{ratios[len(ratios) // 2]:.3f}")

    with open(args.out, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["name", "team", "tier", "nil_perf_score", "old_price", "new_price", "rating_value", "ovr_value"])
        for u in sorted(updates, key=lambda u: -u["rating"]):
            w.writerow([u["name"], u["team"], u["tier"], round(u["w"], 4), round(u["old"]), round(u["new"]), round(u["rating"]), round(u["ovr"])])
    print(f"→ preview written to {args.out}")

    if not args.write:
        print("(preview only -- rerun with --write to apply)")
        return

    # Price moved, or the rating value was never written (top players whose
    # price doesn't change still need it stored).
    todo = [u for u in updates if abs(u["new"] - u["old"]) > 0.5 or not u["had_rating"] or u["ovr_changed"]]
    if write_ovr:
        for u in todo:
            u["patch"]["nil_ovr_value"] = u["ovr"]
    print(f"writing {len(todo)} players …")

    def write_one(u):
        db.patch("players", {"id": f"eq.{u['id']}"}, u["patch"])
        db.patch("player_stats", {"id": f"eq.{u['stats_id']}"}, {"nil_valuation": u["new"]})

    with ThreadPoolExecutor(max_workers=8) as ex:
        for i, _ in enumerate(ex.map(write_one, todo), 1):
            if i % 500 == 0:
                print(f"  {i}/{len(todo)}")
    print("done. Bump sessionBoardVer so cached sessions refetch.")


if __name__ == "__main__":
    main()
