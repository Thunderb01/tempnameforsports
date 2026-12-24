"""
player_tags.py — the 31 player tags (owner's btp_tags_breakdown.csv)
====================================================================
Pure rules, no Supabase or pandas. assign_player_tags.py builds the inputs.

Metric inputs (creation, sei, ris, dds, smi) are on the sheet's index scale:
raw metric / average for the player's position * 100, so 100 = average and
150 = 50% above it. They are NOT the 1-100 scores shown on the site.
smi is the raw Shot Creation metric on that scale (owner's decision).

A missing input is unknown, never 0: every tag that reads it is skipped.
"""

import math

# (tag, category, inputs that must be present, rule)
TAG_RULES = [
    ("Primary Playmaker", "Playmaking", ("usg", "creation"),
     lambda p: p["usg"] > 20 and p["creation"] > 150),
    ("Secondary Playmaker", "Playmaking", ("usg", "creation"),
     lambda p: p["usg"] > 18 and 130 < p["creation"] <= 150),
    ("Ball Dominant", "Playmaking", ("usg",),
     lambda p: p["usg"] > 24),
    ("High-IQ Passer", "Playmaking", ("ast_to", "creation"),
     lambda p: p["ast_to"] > 2 and p["creation"] > 130),
    ("Non-Passer", "Playmaking", ("creation",),
     lambda p: p["creation"] < 90),
    ("Turnover-Prone", "Playmaking", ("ast_to", "to_pg"),
     lambda p: p["ast_to"] < 1 and p["to_pg"] > 3),
    ("Low-Mistake Handler", "Playmaking", ("position", "to_pg", "usg", "ast_to"),
     lambda p: p["position"] == "Guard" and _low_mistake(p)),
    # Only when Low-Mistake Handler wasn't earned (nested IF in the sheet), so
    # it needs that tag's inputs too.
    ("Paint Touch Creator", "Playmaking", ("position", "ris", "to_pg", "usg", "ast_to"),
     lambda p: p["position"] == "Guard" and p["ris"] >= 110 and not _low_mistake(p)),

    ("Non-Shooter", "Shooting/Scoring", ("three_pa_pg",),
     lambda p: p["three_pa_pg"] < 1),
    ("Shooter", "Shooting/Scoring", ("three_pct", "three_pa_pg"),
     lambda p: 0.35 <= p["three_pct"] < 0.40 and p["three_pa_pg"] >= 2),
    ("Elite Shooter", "Shooting/Scoring", ("three_pct", "three_pa_pg"),
     lambda p: p["three_pct"] >= 0.40 and p["three_pa_pg"] >= 2),
    ("Volume Scorer", "Shooting/Scoring", ("usg", "sei"),
     lambda p: p["usg"] > 24 and p["sei"] > 120),
    ("Efficient Scorer", "Shooting/Scoring", ("sei",),
     lambda p: p["sei"] >= 130),
    ("Low-Efficiency Scorer", "Shooting/Scoring", ("sei", "usg"),
     lambda p: p["sei"] < 100 and p["usg"] > 22),
    ("Low-USG Finisher", "Shooting/Scoring", ("sei", "usg"),
     lambda p: p["sei"] > 110 and p["usg"] < 20),

    ("Shot Maker", "Shotmaking", ("smi",),
     lambda p: 120 <= p["smi"] < 150),
    ("Elite Shot Maker", "Shotmaking", ("smi",),
     lambda p: p["smi"] >= 150),
    ("Tough-Shot Specialist", "Shotmaking", ("smi", "sei"),
     lambda p: p["smi"] >= 150 and p["sei"] < 125),
    ("Limited Self-Creation", "Shotmaking", ("smi",),
     lambda p: p["smi"] <= 95),

    ("Slasher", "Rim/Interior", ("position", "ris"),
     lambda p: p["position"] in ("Guard", "Wing") and p["ris"] >= 120),
    ("Elite Rim Pressure", "Rim/Interior", ("ris", "rim_assisted"),
     lambda p: p["ris"] >= 120 and p["rim_assisted"] < 0.30),
    ("Elite Rim Finisher", "Rim/Interior", ("rim_pct",),
     lambda p: p["rim_pct"] >= 0.65),
    ("Offensive Glass Threat", "Rim/Interior", ("orb_per40",),
     lambda p: p["orb_per40"] > 4),
    ("Rim Protector", "Rim/Interior", ("blk_per40",),
     lambda p: p["blk_per40"] > 1.5),
    ("Interior Force", "Rim/Interior", ("ris",),
     lambda p: p["ris"] >= 140),

    ("Disruptive Defender", "Defense", ("dds",),
     lambda p: p["dds"] >= 130),
    ("Elite Disruptor", "Defense", ("dds",),
     lambda p: p["dds"] >= 150),
    ("Stocks Monster", "Defense", ("stl_per40", "blk_per40"),
     lambda p: p["stl_per40"] + p["blk_per40"] >= 3),
    ("Steals Playmaker", "Defense", ("stl_per40",),
     lambda p: p["stl_per40"] >= 2),
    ("Defensive Glass Cleaner", "Defense", ("drb_per40", "min_pct"),
     lambda p: p["drb_per40"] > 7 and p["min_pct"] > 40),
    ("Foul-Prone Defender", "Defense", ("pf_per40",),
     lambda p: p["pf_per40"] >= 4.5),
]

# Below this share of team minutes a player gets no tags (one good game would
# otherwise earn an "elite" tag). Same cutoff as the metrics' comparison pool.
MIN_MINUTES_PCT = 20


def _low_mistake(p):
    return p["to_pg"] <= p["usg"] / 10 and p["ast_to"] >= 1.5


def _missing(v):
    return v is None or (isinstance(v, float) and math.isnan(v))


def tags_for(p):
    """Tags earned, in sheet order. None = not rated (too few minutes)."""
    if _missing(p.get("min_pct")) or p["min_pct"] < MIN_MINUTES_PCT:
        return None
    return [name for name, _cat, needs, rule in TAG_RULES
            if not any(_missing(p.get(k)) for k in needs) and rule(p)]
