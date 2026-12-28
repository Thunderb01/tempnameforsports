"""
test_archetypes.py — tests for archetypes.py and the Shot Difficulty rate x volume
==================================================================================
Plain asserts, no pytest needed:

    python test_archetypes.py

Covers the Player Archetype Definitions (Draft v1) rules that are easy to get
subtly wrong: first-match ordering, missing-input-is-unknown (never 0), the
star counts, Forward rules, the Elite modifier's exclusions, parameter
overrides, and the spec's Shot Difficulty worked example (section 4).
"""

import math

import archetypes as A

PASSED = 0


def check(cond, msg):
    global PASSED
    assert cond, msg
    PASSED += 1


def label(bucket, **inputs):
    r = A.classify(inputs, bucket)
    return r["label"] if r else None


# ── Position groups ───────────────────────────────────────────────────────────
check(A.classify({}, "Forward")["group"] == "forward", "Forward has its own rules")
check(A.classify({}, "PG") is None, "non Guard/Wing/Forward/Big position gets no archetype")
check(A.classify({}, None) is None, "missing position gets no archetype")
check(label("Guard") == "Role Guard", "nothing known -> Role label")
check(label("Wing") == "Role Wing", "nothing known -> Role label (wing)")
check(label("Big") == "Role Big", "nothing known -> Role label (big)")
check(label("Forward") == "Role Forward", "nothing known -> Role label (forward)")

# ── Star counts ───────────────────────────────────────────────────────────────
check(A.star_counts({"sei": 95, "ath": 96, "ris": 94, "dds": 90, "cdi": None}) == (2, 4),
      "count95/count90 over the five composites, missing doesn't count")
check(A.star_counts({"shot_difficulty": 99}) == (0, 0), "Shot Difficulty excluded from star counts")

# ── Guard ordering ────────────────────────────────────────────────────────────
star = dict(sei=96, ath=96, ris=96, dds=80, cdi=96, usg=25)
check(label("Guard", **star) == "Superstar Lead Guard", "superstar lead guard")
check(label("Guard", **{**star, "cdi": 80, "dds": 96}) == "Superstar Two-Way Guard", "two-way")
check(label("Guard", **{**star, "usg": 19}) == "Scoring Lead Guard", "superstar needs USG 20+, else all-around")
check(label("Guard", **{**star, "usg": None}) == "Scoring Lead Guard", "missing usage blocks superstar, not all-around")
check(label("Big", sei=96, ath=96, ris=96, dds=96, cdi=91, usg=19) in A.STAR_LABELS, "big superstar tiers need USG 20+")
for grp in ("Guard", "Wing", "Forward", "Big"):
    check(label(grp, sei=91, ath=91, ris=91, dds=50, cdi=50, usg=12) in A.STAR_LABELS, f"{grp}: three at 90+ is a star at any usage")
    check(label(grp, sei=91, ath=91, ris=89, dds=50, cdi=50, usg=30) not in A.STAR_LABELS, f"{grp}: two at 90+ isn't a star")
check(not any("usg" in k for k in A.DEFAULT_PARAMS if "all_around" in k or ".star_" in k), "all-around star doesn't read usage")
check(label("Guard", sei=91, ath=91, ris=91, dds=91, cdi=50, usg=20) == "Two-Way Scoring Guard", "scoring + defense")
# All-Around Star is split by which of scoring / playmaking / defense hit 90.
STYLES = {  # (sei, cdi, dds) at 90+
    "Guard": {(1, 1, 1): "All-Around Star Guard", (1, 1, 0): "Scoring Lead Guard", (1, 0, 1): "Two-Way Scoring Guard",
              (0, 1, 1): "Two-Way Lead Guard", (1, 0, 0): "Downhill Scoring Guard", (0, 0, 1): "Slashing Stopper",
              (0, 1, 0): "Downhill Playmaker"},
    "Big":   {(1, 1, 1): "All-Around Star Big", (1, 1, 0): "Scoring Hub Big", (1, 0, 1): "Two-Way Scoring Big",
              (0, 1, 1): "Two-Way Hub Big", (1, 0, 0): "Power Scoring Big", (0, 0, 1): "Defensive Anchor",
              (0, 1, 0): "Athletic Hub Big"},
}
for grp in ("Guard", "Wing", "Forward", "Big"):
    seen = set()
    for combo in [(a, b, c) for a in (0, 1) for b in (0, 1) for c in (0, 1) if a + b + c]:
        s_, p_, d_ = (91 if x else 60 for x in combo)
        got = label(grp, sei=s_, cdi=p_, dds=d_, ath=91, ris=91, usg=15)
        seen.add(got)
        check(got in A.STAR_LABELS, f"{grp} {combo}: three at 90+ is always a star style, got {got}")
        if grp in STYLES:
            check(got == STYLES[grp][combo], f"{grp} {combo}: got {got}")
    check(len(seen) == 7, f"{grp}: seven different styles")
check(label("Guard", usg=23, cdi=75, shot_difficulty=60) == "Lead Creator", "lead creator")
check(label("Guard", usg=22, cdi=75, shot_difficulty=60) != "Lead Creator", "lead creator usg is strictly > 22")
# Scoring Guard's either/or
check(label("Guard", usg=23, sei=65) == "Scoring Guard", "scoring guard via SEI")
check(label("Guard", usg=23, shot_difficulty=70) == "Scoring Guard", "scoring guard via Shot Difficulty")
check(label("Guard", usg=23, sei=64, shot_difficulty=69) == "Secondary Scoring Guard", "scoring guard needs one of the two")
check(label("Guard", usg=23, sei=70, shot_difficulty=None) == "Scoring Guard", "missing alt branch doesn't block the other")
check(label("Guard", ris=70, rim_share=0.30) == "Rim-Pressure Guard", "rim pressure")
check(label("Guard", three_pct=0.36, tpa_pg=3, dds=65, usg=20) == "3&D Guard", "3&D guard")
check(label("Guard", three_pct=0.36, tpa_pg=3, dds=65, usg=None) == "Spot-Up Shooter",
      "3&D guard needs a KNOWN usg <= 20 (missing is unknown, not 0)")
check(label("Guard", cdi=65, ast_to=1.5, usg=18) == "Table Setter", "table setter")

# ── Wing ──────────────────────────────────────────────────────────────────────
check(label("Wing", sei=96, ath=96, ris=96, dds=96, cdi=10, usg=20) == "Superstar Wing", "superstar wing")
check(label("Wing", usg=23, shot_difficulty=70) == "Shot-Creating Wing", "shot creating wing")
check(label("Wing", three_pct=0.36, tpa_pg=3, dds=65, usg=30) == "3&D Wing", "3&D wing has no usg cap")
check(label("Wing", ath=75, ris=65, rim_share=0.35) == "Athletic Slasher", "slasher")
check(label("Wing", cdi=60, usg=22, sei=50) == "Connector", "connector")

# ── Big ordering (spec section 12: Inside-Out above Stretch and Interior) ─────
check(label("Big", usg=23, ris=75, tpa_pg=2.5, three_pct=0.34) == "Inside-Out Scoring Big", "inside-out")
check(label("Big", usg=18, ris=75, tpa_pg=2.5, three_pct=0.34) == "Stretch Big", "stretch without usage")
check(label("Big", usg=23, ris=75, tpa_pg=0.5) == "Interior Scorer", "interior scorer")
check(label("Big", blk_40=1.6, dds=70, tpa_pg=0.9) == "Rim Protector", "rim protector")
check(label("Big", blk_40=1.5, dds=70, tpa_pg=0.9) != "Rim Protector", "blk/40 strictly > 1.5")
check(label("Big", blk_40=2.0, dds=70, tpa_pg=None) == "Role Big",
      "rim protector's 3PA condition with missing 3PA is NOT met (spreadsheet treated blank as 0)")
check(label("Big", sei=96, ath=96, ris=96, dds=96, cdi=91, usg=20) == "Superstar Hub Big", "superstar hub")
check(label("Big", sei=96, ath=96, ris=96, dds=96, cdi=50, usg=20) == "Dominant Big", "dominant")

# ── Forward (Wing/Big mix + Point Forward) ───────────────────────────────────
check(label("Forward", sei=96, ath=96, ris=96, dds=96, cdi=10, usg=20) == "Superstar Forward", "superstar forward")
check(label("Forward", sei=91, ath=91, ris=91, dds=91, cdi=50, usg=20) == "Two-Way Scoring Forward", "two-way scoring forward")
check(label("Forward", cdi=75, ast_to=1.3, usg=18) == "Point Forward", "point forward")
check(label("Forward", cdi=75, ast_to=1.3, usg=17) != "Point Forward", "point forward needs usage")
check(label("Forward", cdi=80, ast_to=2.0, usg=25, shot_difficulty=90) == "Point Forward",
      "point forward is checked before shot-creating")
check(label("Forward", usg=23, shot_difficulty=70) == "Shot-Creating Forward", "shot-creating forward")
check(label("Forward", usg=23, ris=70, tpa_pg=2, three_pct=0.33) == "Inside-Out Forward", "inside-out forward")
check(label("Forward", three_pct=0.35, tpa_pg=2.5, dds=65) == "3&D Forward", "3&D forward")
check(label("Forward", three_pct=0.35, tpa_pg=2.5, dds=60) == "Stretch Forward", "shooter without defense -> stretch")
check(label("Forward", ath=70, ris=65, rim_share=0.40) == "Slashing Forward", "slashing forward")
check(label("Forward", usg=23, ris=75, tpa_pg=0.5) == "Interior Forward", "interior forward")
check(label("Forward", usg=23, ris=75, tpa_pg=0.5, shot_difficulty=90) == "Interior Forward", "interior is checked before shot-creating")
check(label("Forward", usg=23, ris=75, tpa_pg=3, three_pct=0.30, shot_difficulty=90) == "Shot-Creating Forward",
      "a high-usage forward who shoots threes (badly) isn't Interior")
check(label("Forward", dds=70, blk_40=1.1) == "Defensive Forward", "defensive forward")
check(label("Forward", dds=70, blk_40=1.0) != "Defensive Forward", "blk/40 strictly > 1.0")
check(label("Forward", cdi=65, drb_pct=16, usg=20) == "Glue Guy", "glue guy (forward)")
check(label("Forward", rim_share=0.55, rim_fg_pct=0.65, usg=20) == "Role Forward", "forwards no longer use Big rules")
check(label("Forward", cdi=95, ast_to=1.3, usg=18, sei=95) == "Elite Point Forward", "elite point forward")
check(all(lab.endswith("Forward") or lab in ("Glue Guy", "Volume Shooter") for _s, lab, _c in A.RULES["forward"]),
      "Forward labels say Forward, except the two shared across positions")

# ── Rotation archetypes (2026-12-24): checked last, so they only catch players
#    the earlier rules miss ────────────────────────────────────────────────────
check(label("Guard", usg=21, sei=60) == "Secondary Scoring Guard", "secondary scoring guard")
check(label("Guard", usg=15, dds=70, min_pct=40, stl_40=1.8) == "Perimeter Stopper", "stopper")
check(label("Guard", usg=15, dds=99) == "Role Guard", "Defense score alone isn't a stopper")
check(label("Guard", usg=15, dds=99, min_pct=39, stl_40=3) == "Role Guard", "stopper needs real minutes")
check(label("Guard", usg=15, dds=99, min_pct=80, stl_40=1.7, blk_40=0.5, drb_pct=11) == "Role Guard", "stopper needs steals, blocks or boards")
check(label("Wing", usg=15, dds=70, min_pct=40, drb_pct=14) == "Perimeter Stopper", "rebounding counts for a stopper")
check(label("Big", usg=15, dds=70, min_pct=40, drb_pct=18, ris=50) == "Defensive Big", "defensive big via rebounding")
check(label("Wing", usg=15, tpa_pg=2.5, three_pct=0.34, dds=50) == "Spot-Up Shooter", "spot-up")
check(label("Wing", tpa_pg=3, three_pct=0.36, dds=70) == "3&D Wing", "3&D is still checked before stopper and spot-up")
check(label("Wing", tpa_pg=3.9, three_pct=0.30, sei=80) == "Role Wing", "a 30% shooter isn't a floor spacer")
check(label("Wing", tpa_pg=1.5, three_pct=0.33, sei=50) == "Floor Spacer", "floor spacer")
check(label("Wing", tpa_pg=1.5, three_pct=0.40, sei=49) == "Role Wing", "floor spacer needs scoring efficiency")
check(label("Wing", drb_pct=16) == "Rebounding Wing", "rebounding via either glass")
check(label("Forward", orb_pct=8) == "Rebounding Forward", "rebounding forward")
check(label("Forward", dds=70, blk_40=0.5, stl_40=1.8, min_pct=40) == "Lockdown Forward", "defense without blocks")
check(label("Forward", dds=70, blk_40=1.1) == "Defensive Forward", "defensive forward still comes first")
check(label("Big", dds=75, ris=75, usg=21) == "Two-Way Big", "two-way big")
check(label("Big", dds=95, ris=95, usg=21) == "Elite Two-Way Big", "elite two-way big")
check(label("Big", dds=75, ris=75, tpa_pg=0.5, blk_40=2) == "Rim Protector", "rim protector still comes first")
check(label("Big", cdi=65, ast_to=0.8) == "Ball-Moving Big", "ball-moving big has no AST/TO bar")
check(label("Big", orb_pct=9, drb_pct=19) == "Role Big", "just under both rebounding bars")

check(label("Guard", cdi=80, ast_to=2.0, usg=21, sei=90) == "Floor General", "floor general is checked before secondary scoring")
check(label("Guard", cdi=80, ast_to=1.9, usg=21, sei=90) == "Secondary Scoring Guard", "floor general takes care of the ball")
check(label("Guard", cdi=95, ast_to=3, usg=18) == "Table Setter", "low-usage passers stay Table Setters")
check(label("Wing", cdi=65, drb_pct=14, usg=20) == "Glue Guy", "glue guy (wing)")
check(label("Wing", cdi=65, drb_pct=13, usg=20) == "Playmaking Wing", "glue guy needs rebounding")
check(label("Wing", cdi=65, drb_pct=14, usg=17, dds=90, min_pct=60) == "Perimeter Stopper", "stopper before glue guy")
check(label("Forward", cdi=60, drb_pct=20, usg=20) == "Connecting Forward", "glue guy needs more passing than connecting")
for grp in ("Guard", "Wing", "Forward", "Big"):
    check(label(grp, tpa_pg=4, three_pct=0.25) == "Volume Shooter", f"{grp}: volume shooter")
    check(label(grp, tpa_pg=4, three_pct=0.24) == f"Role {grp}", f"{grp}: under 25% isn't a volume shooter")

# ── Exported rules for the site ──
with open(A.DISPLAY_RULES_PATH, encoding="utf-8") as f:
    check(f.read() == A.display_rules_json(), "data/archetype_rules.json is current (run: python archetypes.py)")

# ── Elite ─────────────────────────────────────────────────────────────────────
check(label("Big", usg=18, tpa_pg=3, three_pct=0.4, sei=95, ath=95) == "Elite Stretch Big", "elite stretch")
check(label("Big", usg=18, tpa_pg=3, three_pct=0.4, sei=95, ath=94) == "Stretch Big", "elite needs both")
r = A.classify(dict(usg=18, tpa_pg=3, three_pct=0.4, sei=95, ath=95), "Big")
check(r["base"] == "Stretch Big" and r["elite"], "base stays unprefixed for coach-fit grouping")
check(label("Guard", ris=40, rim_share=0.1, sei=99, ath=99) == "Role Guard", "Role never gets Elite")
check(all(b not in A.STAR_LABELS and not b.startswith("Role") for b in A.ELITE_COMPOSITES),
      "no star or Role label in the Elite table")
all_labels = {lab for rules in A.RULES.values() for _s, lab, _c in rules}
check(set(A.ELITE_COMPOSITES) <= all_labels, "every Elite entry names a real base archetype")

# ── Ranking within position ──────────────────────────────────────────────────
ents = [("Guard", {"sei": float(i), "usg": 30.0}) for i in range(30)] + [("Big", {"sei": 89.0})] * 30
rk = A.rank_within_position(ents)
check(abs(rk[29]["sei"] - (29.5 / 30 * 100)) < 1e-9, "top of the pool gets its mid-rank percentile")
check(rk[0]["sei"] < 2, "bottom of the pool ranks near 0")
check(rk[29]["usg"] == 30.0, "non-composite inputs are left alone")
check(rk[30]["sei"] == 50.0, "ties share the middle rank")
check(rk[29]["sei"] > 95 and rk[30]["sei"] == 50.0, "each position ranks only against itself")
small = A.rank_within_position([("Wing", {"sei": 80.0})] * 24)
check(small[0]["sei"] == 80.0, "pool under MIN_PEER_POOL keeps the raw score")
miss = A.rank_within_position([("Guard", {"sei": None})] + ents[:30])
check(miss[0]["sei"] is None, "missing stays missing")
check(ents[0][1]["sei"] == 0.0, "input dicts aren't modified")
shrunk = [("Guard", dict(sei=50 + i * 1.3, ath=50 + i * 1.3, ris=50 + i * 1.3, dds=50 + i * 1.3, cdi=50 + i * 1.3, usg=25))
          for i in range(30)]
top = A.classify(A.rank_within_position(shrunk)[-1], "Guard")
check(top["count95"] == 5, "a shrunk 87.7 that tops its pool reaches the 95 star tier once ranked")

# ── Parameters ────────────────────────────────────────────────────────────────
check(A.DEFAULT_PARAMS["guard.lead_creator.usg_gt"] == 22, "param key format")
check(A.DEFAULT_PARAMS["forward.point_forward.cdi_min"] == 75, "forward params exist")
check(A.DEFAULT_PARAMS["guard.scoring_guard.sei_min_any1"] == 65, "either/or params get their own key")
p = A.resolve_params({"big.stretch.three_pct_min": 0.30, "elite.threshold": 92})
check(label("Big", usg=18, tpa_pg=3, three_pct=0.31) == "Role Big", "default 3P% cutoff")
check(A.classify(dict(usg=18, tpa_pg=3, three_pct=0.31), "Big", p)["base"] == "Stretch Big", "override applies")
check(A.classify(dict(usg=18, tpa_pg=3, three_pct=0.31, sei=93, ath=93), "Big", p)["elite"], "elite bar override")
try:
    A.resolve_params({"guard.typo.usg_gt": 1})
    check(False, "unknown param key must raise")
except KeyError:
    check(True, "unknown param key raises")

# ── Sanity-check warnings ─────────────────────────────────────────────────────
res = [A.classify({}, "Guard") for _ in range(10)]
check(any("Role Guard" in w for w in A.distribution_warnings(res)), "role share warning")

# ── Runner: CSV-derived raw stats ─────────────────────────────────────────────
import assign_archetypes as R

d = R.derive_csv_stats({"GP": 10, "mp": 30, "blk": 1.5, "TPA": 40, "twoPA": 60, "TP_per": 0.35,
                        "rimmade+rimmiss": 25, "dunksmiss+dunksmade": 5, "rimmade": 17, "dunksmade": 5,
                        "usg": 21, "ast/tov": 1.2, "ORB_per": 9.5, "DRB_per": 20})
check(d["stl_40"] is None and d["min_pct"] is None, "missing steals/minutes stay missing")
check(d["orb_pct"] == 9.5 and d["drb_pct"] == 20, "rebound rates come from the CSV")
check(d["tpa_pg"] == 4.0, "3PA/G from season total")
check(abs(d["blk_40"] - 2.0) < 1e-9, "BLK/40 from per-game blk and mp")
check(d["rim_share"] == 0.25, "rim share: CSV rim already includes dunks, not added twice")
check(d["rim_fg_pct"] == 17 / 25, "at-rim FG%: dunks not added twice")
check(R.derive_csv_stats({"GP": 0, "TPA": 4})["tpa_pg"] is None, "0 GP -> missing, not 0")
g = R.gather_inputs({"torvik_3p_pct": None, "3p_pct": 36.0, "usg": None}, {"usg": 19})
check(abs(g["three_pct"] - 0.36) < 1e-9 and g["usg"] == 19, "source fallback chain + scaling")

# ── Off-Ball Shooter (2026-12-23) ────────────────────────────────────────────
for grp in ("Guard", "Wing", "Forward"):
    r = A.classify({"off_ball_shooter": 1, "dds": 80, "three_pct": .4, "tpa_pg": 6, "usg": 18}, grp)
    check(r["base"] == ("Off-Ball Shooting Forward" if grp == "Forward" else "Off-Ball Shooter") and not r["elite"], f"{grp}: off-ball shooter before 3&D/stretch")
r = A.classify({"off_ball_shooter": 2}, "Forward")
check(r["label"] == "Elite Off-Ball Shooting Forward", "proven elite shooters get the Elite prefix")
check(A.classify({"off_ball_shooter": 0}, "Wing")["base"] == "Role Wing", "0 is not a shooter")
check(A.classify({"off_ball_shooter": 2, "tpa_pg": 6, "three_pct": .4}, "Big")["base"] == "Stretch Big", "bigs keep Stretch Big")

# ── Shot Difficulty: spec section 4 worked example + volume ───────────────────
try:
    import pandas as pd
    import torvik_metrics as TM
except SystemExit:
    pd = None
    print("  (skipping Shot Difficulty checks: pandas/supabase not installed)")

if pd is not None:
    df = pd.DataFrame({
        "pos_bucket": ["Guard", "Guard"],
        "GP": [1, 1],
        "TPA": [5, 5], "TPM": [2, 2],
        "rimmade+rimmiss": [4, 4], "rimmade": [2, 2],
        "dunksmiss+dunksmade": [0, 0], "dunksmade": [0, 0],
        "midmade+midmiss": [1, 1], "midmade": [1, 1],
        "assisted_pct_three": [0.8, 0.8], "assisted_pct_rim": [0.6, 0.6], "assisted_pct_mid": [0.0, 0.0],
    })
    df.loc[1, "GP"] = 2   # same diet, half the per-game creation
    pct, modifier = TM.compute_shot_difficulty(df)
    check(abs(df.at[0, "_shot_difficulty_raw"] - 0.6078) < 1e-3, "worked example rate = 0.61 (spec's 0.55 predates the 2026-12-23 weights)")
    vol = 2 * 0.2 * 1.0 + 2 * 0.4 * 0.8 + 1 * 1.0 * 0.8
    check(abs(df.at[0, "_shot_difficulty_volume"] - vol) < 1e-9, "volume = weighted unassisted makes/game")
    check(abs(df.at[1, "_shot_difficulty_volume"] - vol / 2) < 1e-9, "volume is per game")
    check(pct[0] > pct[1], "same rate, more volume -> higher Shot Difficulty")
    check(modifier[0] == modifier[1], "Adjusted SEI modifier stays rate-only")

    import torvik_metrics_w as TMW
    df_w = df.copy()
    TMW.compute_shot_difficulty(df_w)
    check(abs(df_w.at[0, "_shot_difficulty_raw"] - 0.5503) < 1e-3, "women's keeps the spec weights (worked example rate = 0.55)")

print(f"test_archetypes.py: {PASSED} checks passed")
