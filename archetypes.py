"""
archetypes.py — Player Archetype engine (Player Archetype Definitions, Draft v1)
================================================================================
Pure, dependency-free implementation of the rule-based archetype system:
star counts -> ordered first-match-wins base archetype per position group ->
Elite modifier. No Supabase, no pandas: `assign_archetypes.py` is the runner
that gathers inputs and writes results; this file only decides labels, so it
can be unit-tested in isolation (`test_archetypes.py`).

This is a DIFFERENT system from the admin-editable `archetype_defs` min/max
ranges (`src/lib/archetypeMatch.js` / `backfill_archetypes.py`). Those can't
express "count at 95 >= 3", "either A or B", or first-match ordering, which
this spec needs. The two must not both write `players.archetype` -- see
`assign_archetypes.py --sync-board`.

Inputs (`classify(inputs, bucket)`), all keyed by the canonical names below.
A missing input (None / NaN) is UNKNOWN, never zero (spec section 2): any
condition reading it is "not met" and the player falls to the next rule.

  Composites, 0-100 percentiles:
    sei              Scoring Efficiency
    ath              Athleticism
    ris              Rim Impact
    dds              Defense
    cdi              Playmaking
    shot_difficulty  Shot Difficulty (rate x volume, torvik_metrics.py)
  Raw stats:
    usg         USG%, whole number (22 = 22%)
    three_pct   3P%, DECIMAL (0.36)
    tpa_pg      3PA per game
    ast_to      AST/TO
    blk_40      blocks per 40 minutes
    rim_share   share of FGA at the rim (incl. dunks), decimal
    rim_fg_pct  FG% at the rim (incl. dunks), decimal
    orb_pct     offensive rebound %, whole number (10 = 10%)
    drb_pct     defensive rebound %, whole number
    stl_40      steals per 40 minutes
    min_pct     share of team minutes played, whole number (40 = 40%)
    ast_pct     assist rate: % of teammates' baskets assisted, whole number
    ast_rank    ast_pct's percentile within position (rank_within_position)

`bucket` is the 4-bucket peer group (Guard/Wing/Forward/Big, same vocabulary
as torvik_metrics.normalise_pos / src/lib/positions.js legacyBucketFor()).
Forward has its own rules (added 2026-12-23, by request; not in Draft v1,
which sent Forward to the Big rules): a mix of the Wing and Big rules plus a
Point Forward for playmakers. Anything else -> no archetype.

Every cutoff is a parameter (spec section 11). DEFAULT_PARAMS is generated
from the rule tables below; key format is "<group>.<rule_slug>.<field>_<op>"
(e.g. "guard.lead_creator.usg_gt"). Override any subset by passing
`params={key: value}` -- `assign_archetypes.py` loads overrides from the
`archetype_params` / `w_archetype_params` table.
"""

import bisect
import math
from collections import defaultdict

# ── Canonical input names ─────────────────────────────────────────────────────
COMPOSITES = ["sei", "ath", "ris", "dds", "cdi", "shot_difficulty"]
# off_ball_shooter: 0 = no, 1 = qualifies, 2 = proven elite (off_ball_shooting.py).
RAW_STATS = ["usg", "three_pct", "tpa_pg", "ast_to", "blk_40", "rim_share", "rim_fg_pct", "off_ball_shooter",
             "orb_pct", "drb_pct", "stl_40", "min_pct", "ast_pct", "ast_rank"]
ALL_INPUTS = COMPOSITES + RAW_STATS

# The five composites the star counts run over. Shot Difficulty is excluded
# on purpose (spec section 5).
STAR_COMPOSITES = ["sei", "ath", "ris", "dds", "cdi"]

COMPOSITE_LABELS = {
    "sei": "Scoring Efficiency", "ath": "Athleticism", "ris": "Rim Impact",
    "dds": "Defense", "cdi": "Playmaking", "shot_difficulty": "Shot Difficulty",
}

# ── Position group ────────────────────────────────────────────────────────────
BUCKET_TO_GROUP = {"Guard": "guard", "Wing": "wing", "Forward": "forward", "Big": "big"}
GROUPS = ["guard", "wing", "forward", "big"]

# ── Rule tables (spec sections 6-8), in evaluation order ──────────────────────
# Condition forms:
#   (field, op, default_cutoff)          op in ">=", ">", "<=", "<"
#   ("any", [cond, cond, ...])           met if ANY sub-condition is met
# `field` is an input name above or "count95" / "count90".
# A rule with conditions=None is the group's catch-all Role label.
# All-Around Star has no usage minimum and needs three metrics at 90+, not four
# (2026-12-24, by request). Superstar and Dominant keep USG 20+.
#
# 2026-12-28, by request: All-Around Star was "any three metrics at 90+", which
# covered 300 players and didn't say what they do well. It now needs scoring,
# playmaking and defense all at 90+. The rest get their normal archetype with the
# Elite prefix (see classify()).
_ALL_AROUND = [("sei", ">=", 90), ("cdi", ">=", 90), ("dds", ">=", 90)]

# Rare skill first (2026-12-28, by request): a big, forward or wing in the top 5%
# of their position in assist rate is labelled for the passing, before the common
# scoring and rim-protecting rules get a look. No AST/TO bar, by decision (the
# Turnover-Prone trait covers it). Uses the actual assist rate, not cdi, which
# mixes in other things. The label's normal rule still applies further down.
_RARE_PASSER = [("ast_rank", ">=", 95), ("min_pct", ">=", 20)]

RULES = {
    "guard": [
        ("superstar_lead",     "Superstar Lead Guard",    [("usg", ">=", 20), ("count95", ">=", 3), ("cdi", ">=", 95)]),
        ("superstar_two_way",  "Superstar Two-Way Guard", [("usg", ">=", 20), ("count95", ">=", 3), ("dds", ">=", 90)]),
        ("all_around_star",    "All-Around Star Guard", _ALL_AROUND),
        ("off_ball_shooter",   "Off-Ball Shooter",        [("off_ball_shooter", ">=", 1)]),
        ("lead_creator",       "Lead Creator",            [("usg", ">", 22), ("cdi", ">=", 75), ("shot_difficulty", ">=", 60)]),
        ("scoring_guard",      "Scoring Guard",           [("usg", ">", 22), ("any", [("sei", ">=", 65), ("shot_difficulty", ">=", 70)])]),
        ("rim_pressure",       "Rim-Pressure Guard",      [("ris", ">=", 70), ("rim_share", ">=", 0.30)]),
        ("three_and_d",        "3&D Guard",               [("three_pct", ">=", 0.36), ("tpa_pg", ">=", 3), ("dds", ">=", 65), ("usg", "<=", 20)]),
        ("table_setter",       "Table Setter",            [("cdi", ">=", 65), ("ast_to", ">=", 1.5), ("usg", "<=", 20)]),
        # Added 2026-12-24 for rotation players the rules above miss.
        ("floor_general",       "Floor General",           [("cdi", ">=", 80), ("ast_to", ">=", 2.0)]),
        ("secondary_scorer",    "Secondary Scoring Guard", [("usg", ">=", 18), ("any", [("sei", ">=", 60), ("shot_difficulty", ">=", 65)])]),
        ("stopper",             "Perimeter Stopper",       [("dds", ">=", 70), ("min_pct", ">=", 40),
                                                            ("any", [("stl_40", ">=", 1.8), ("blk_40", ">=", 0.6), ("drb_pct", ">=", 12)])]),
        ("spot_up",             "Spot-Up Shooter",         [("tpa_pg", ">=", 2.5), ("three_pct", ">=", 0.34)]),
        ("game_manager",        "Game Manager",            [("cdi", ">=", 60)]),
        ("slasher",             "Slashing Guard",          [("ris", ">=", 55), ("rim_share", ">=", 0.25)]),
        ("floor_spacer",        "Floor Spacer",            [("tpa_pg", ">=", 1.5), ("three_pct", ">=", 0.33), ("sei", ">=", 50)]),
        ("volume_shooter",      "Volume Shooter",          [("tpa_pg", ">=", 4), ("three_pct", ">=", 0.25)]),
        ("role",               "Role Guard",              None),
    ],
    "wing": [
        ("superstar",          "Superstar Wing",          [("usg", ">=", 20), ("count95", ">=", 4)]),
        ("all_around_star",    "All-Around Star Wing", _ALL_AROUND),
        ("off_ball_shooter",   "Off-Ball Shooter",        [("off_ball_shooter", ">=", 1)]),
        ("rare_passer",        "Playmaking Wing",         _RARE_PASSER),
        ("shot_creating",      "Shot-Creating Wing",      [("usg", ">", 22), ("shot_difficulty", ">=", 70)]),
        ("three_and_d",        "3&D Wing",                [("three_pct", ">=", 0.36), ("tpa_pg", ">=", 3), ("dds", ">=", 65)]),
        ("athletic_slasher",   "Athletic Slasher",        [("ath", ">=", 75), ("ris", ">=", 65), ("rim_share", ">=", 0.35)]),
        ("connector",          "Connector",               [("cdi", ">=", 60), ("usg", "<=", 22), ("sei", ">=", 50)]),
        # Added 2026-12-24 for rotation players the rules above miss.
        ("secondary_scorer",    "Secondary Scoring Wing",  [("usg", ">=", 18), ("any", [("sei", ">=", 60), ("shot_difficulty", ">=", 65)])]),
        ("stopper",             "Perimeter Stopper",       [("dds", ">=", 70), ("min_pct", ">=", 40),
                                                            ("any", [("stl_40", ">=", 1.8), ("blk_40", ">=", 0.8), ("drb_pct", ">=", 14)])]),
        ("spot_up",             "Spot-Up Shooter",         [("tpa_pg", ">=", 2.5), ("three_pct", ">=", 0.34)]),
        ("glue_guy",            "Glue Guy",                [("cdi", ">=", 65), ("drb_pct", ">=", 14), ("usg", "<=", 20)]),
        ("ball_mover",          "Playmaking Wing",         [("cdi", ">=", 60)]),
        ("slasher",             "Slashing Wing",           [("ris", ">=", 55), ("rim_share", ">=", 0.25)]),
        ("rebounder",           "Rebounding Wing",         [("any", [("orb_pct", ">=", 6), ("drb_pct", ">=", 16)])]),
        ("floor_spacer",        "Floor Spacer",            [("tpa_pg", ">=", 1.5), ("three_pct", ">=", 0.33), ("sei", ">=", 50)]),
        ("volume_shooter",      "Volume Shooter",          [("tpa_pg", ">=", 4), ("three_pct", ">=", 0.25)]),
        ("role",               "Role Wing",               None),
    ],
    # Forward: not in Draft v1 (which used the Big rules). Drafted 2026-12-23
    # by request as a Wing/Big mix, with Point Forward for playmaking forwards.
    # Cutoffs are first drafts, to be tuned against the preview.
    "forward": [
        ("superstar",          "Superstar Forward",       [("usg", ">=", 20), ("count95", ">=", 4)]),
        ("all_around_star",    "All-Around Star Forward", _ALL_AROUND),
        ("off_ball_shooter",   "Off-Ball Shooting Forward", [("off_ball_shooter", ">=", 1)]),
        ("rare_passer",        "Point Forward",           _RARE_PASSER),
        ("point_forward",      "Point Forward",           [("cdi", ">=", 75), ("ast_to", ">=", 1.3), ("usg", ">=", 18)]),
        # Inside-Out and Interior come before Shot-Creating: they're the more
        # specific high-usage profiles, and Shot-Creating otherwise took 127
        # of the 188 high-usage forwards in the first preview.
        ("inside_out",         "Inside-Out Forward",      [("usg", ">", 22), ("ris", ">=", 70), ("tpa_pg", ">=", 2), ("three_pct", ">=", 0.33)]),
        ("interior",           "Interior Forward",        [("usg", ">", 22), ("ris", ">=", 75), ("tpa_pg", "<", 2)]),
        ("shot_creating",      "Shot-Creating Forward",   [("usg", ">", 22), ("shot_difficulty", ">=", 70)]),
        ("three_and_d",        "3&D Forward",             [("three_pct", ">=", 0.35), ("tpa_pg", ">=", 2.5), ("dds", ">=", 65)]),
        ("stretch",            "Stretch Forward",         [("tpa_pg", ">=", 2.5), ("three_pct", ">=", 0.34)]),
        ("slasher",            "Slashing Forward",        [("ath", ">=", 70), ("ris", ">=", 65), ("rim_share", ">=", 0.40)]),
        ("defensive",          "Defensive Forward",       [("dds", ">=", 70), ("blk_40", ">", 1.0)]),
        # Added 2026-12-24 for rotation players the rules above miss.
        ("secondary_scorer",    "Secondary Scoring Forward",[("usg", ">=", 18), ("any", [("sei", ">=", 60), ("shot_difficulty", ">=", 65)])]),
        ("stopper",             "Lockdown Forward",        [("dds", ">=", 70), ("min_pct", ">=", 40),
                                                            ("any", [("stl_40", ">=", 1.8), ("blk_40", ">=", 0.8), ("drb_pct", ">=", 17)])]),
        ("glue_guy",            "Glue Guy",                [("cdi", ">=", 65), ("drb_pct", ">=", 16), ("usg", "<=", 20)]),
        ("ball_mover",          "Connecting Forward",      [("cdi", ">=", 60)]),
        ("rebounder",           "Rebounding Forward",      [("any", [("orb_pct", ">=", 8), ("drb_pct", ">=", 18)])]),
        ("finisher",            "Finishing Forward",       [("ris", ">=", 55), ("rim_share", ">=", 0.35)]),
        ("floor_spacer",        "Floor-Spacing Forward",   [("tpa_pg", ">=", 1.5), ("three_pct", ">=", 0.33), ("sei", ">=", 50)]),
        ("volume_shooter",      "Volume Shooter",          [("tpa_pg", ">=", 4), ("three_pct", ">=", 0.25)]),
        ("role",               "Role Forward",            None),
    ],
    "big": [
        ("superstar_hub",      "Superstar Hub Big",       [("usg", ">=", 20), ("count95", ">=", 4), ("cdi", ">=", 90)]),
        ("dominant",           "Dominant Big",            [("usg", ">=", 20), ("count95", ">=", 4)]),
        ("all_around_star",    "All-Around Star Big", _ALL_AROUND),
        ("rare_passer",        "Hub Big",                 _RARE_PASSER),
        ("rim_protector",      "Rim Protector",           [("blk_40", ">", 1.5), ("dds", ">=", 70), ("tpa_pg", "<", 1)]),
        ("inside_out",         "Inside-Out Scoring Big",  [("usg", ">", 22), ("ris", ">=", 75), ("tpa_pg", ">=", 2.5), ("three_pct", ">=", 0.34)]),
        ("stretch",            "Stretch Big",             [("tpa_pg", ">=", 2.5), ("three_pct", ">=", 0.34)]),
        ("interior_scorer",    "Interior Scorer",         [("usg", ">", 22), ("ris", ">=", 75)]),
        ("hub",                "Hub Big",                 [("cdi", ">=", 70), ("ast_to", ">=", 1.5)]),
        ("rim_runner",         "Rim Runner",              [("rim_share", ">=", 0.55), ("rim_fg_pct", ">=", 0.65), ("usg", "<=", 20)]),
        # Added 2026-12-24 for rotation players the rules above miss.
        ("two_way",             "Two-Way Big",             [("dds", ">=", 75), ("ris", ">=", 75)]),
        ("secondary_scorer",    "Secondary Scoring Big",   [("usg", ">=", 18), ("sei", ">=", 60)]),
        ("defensive",           "Defensive Big",           [("dds", ">=", 70), ("min_pct", ">=", 40),
                                                            ("any", [("stl_40", ">=", 1.8), ("blk_40", ">=", 1.5), ("drb_pct", ">=", 18)])]),
        ("finisher",            "Interior Finisher",       [("ris", ">=", 65)]),
        ("ball_mover",          "Ball-Moving Big",         [("cdi", ">=", 65)]),
        ("rebounder",           "Rebounding Big",          [("any", [("orb_pct", ">=", 10), ("drb_pct", ">=", 20)])]),
        ("floor_spacer",        "Floor-Spacing Big",       [("tpa_pg", ">=", 1.5), ("three_pct", ">=", 0.33), ("sei", ">=", 50)]),
        ("volume_shooter",      "Volume Shooter",          [("tpa_pg", ">=", 4), ("three_pct", ">=", 0.25)]),
        ("role",               "Role Big",                None),
    ],
}

# Labels that are stars by name; they never get the Elite prefix.
STAR_LABELS = {label for rules in RULES.values() for slug, label, _conds in rules
               if slug.startswith(("superstar", "dominant", "all_around"))}

# ── Elite modifier (spec section 9) ───────────────────────────────────────────
# Two ways to earn it: three or more of the five metrics at 90+ (any archetype but
# star and Role ones; 2026-12-28, by request), or this archetype's own pair:
# base archetype -> the two composites that must BOTH clear the elite bar.
# Star labels (STAR_LABELS) and Role labels are deliberately absent:
# they never get the prefix.
ELITE_COMPOSITES = {
    "Lead Creator":           ("cdi", "sei"),
    "Scoring Guard":          ("sei", "shot_difficulty"),
    "Rim-Pressure Guard":     ("ris", "ath"),
    "3&D Guard":              ("dds", "sei"),
    "Table Setter":           ("cdi", "dds"),
    "Shot-Creating Wing":     ("shot_difficulty", "sei"),
    "3&D Wing":               ("dds", "sei"),
    "Athletic Slasher":       ("ath", "ris"),
    "Connector":              ("cdi", "sei"),
    "Point Forward":          ("cdi", "sei"),
    "Shot-Creating Forward":  ("shot_difficulty", "sei"),
    "Inside-Out Forward":     ("ris", "sei"),
    "3&D Forward":            ("dds", "sei"),
    "Stretch Forward":        ("sei", "ath"),
    "Slashing Forward":       ("ath", "ris"),
    "Interior Forward":       ("ris", "sei"),
    "Defensive Forward":      ("dds", "ath"),
    "Glue Guy":               ("cdi", "sei"),
    "Floor General":          ("cdi", "dds"),
    "Rim Protector":          ("dds", "ris"),
    "Inside-Out Scoring Big": ("ris", "sei"),
    "Stretch Big":            ("sei", "ath"),
    "Interior Scorer":        ("ris", "sei"),
    "Hub Big":                ("cdi", "ris"),
    "Rim Runner":             ("ris", "ath"),
    "Secondary Scoring Guard":   ("sei", "shot_difficulty"),
    "Secondary Scoring Wing":    ("sei", "shot_difficulty"),
    "Secondary Scoring Forward": ("sei", "shot_difficulty"),
    "Secondary Scoring Big":     ("sei", "ris"),
    "Perimeter Stopper":         ("dds", "ath"),
    "Lockdown Forward":          ("dds", "ath"),
    "Two-Way Big":               ("dds", "ris"),
}

# Their Elite prefix comes from off_ball_shooter == 2, not a composite pair.
OFF_BALL_SHOOTER_LABELS = {"Off-Ball Shooter", "Off-Ball Shooting Forward"}

_OP_NAMES = {">=": "min", ">": "gt", "<=": "max", "<": "lt"}
_OPS = {
    ">=": lambda v, c: v >= c,
    ">":  lambda v, c: v > c,
    "<=": lambda v, c: v <= c,
    "<":  lambda v, c: v < c,
}


def _param_key(group, slug, field, op, suffix=""):
    return f"{group}.{slug}.{field}_{_OP_NAMES[op]}{suffix}"


def _walk_conditions(group, slug, conds, _any_idx=None):
    """Yield (param_key, field, op, default) for every atomic condition."""
    for i, c in enumerate(conds):
        if c[0] == "any":
            for key, field, op, default in _walk_conditions(group, slug, c[1], _any_idx=i):
                yield key, field, op, default
        else:
            field, op, default = c
            suffix = f"_any{_any_idx}" if _any_idx is not None else ""
            yield _param_key(group, slug, field, op, suffix), field, op, default


def _build_default_params():
    params = {
        "star.high": 95,     # "count at 95"
        "star.low": 90,      # "count at 90"
        "elite.threshold": 95,
        "elite.count90_min": 3,
    }
    for group, rules in RULES.items():
        for slug, _label, conds in rules:
            if conds is None:
                continue
            for key, _f, _op, default in _walk_conditions(group, slug, conds):
                assert key not in params, f"duplicate param key {key}"
                params[key] = default
    return params


DEFAULT_PARAMS = _build_default_params()

# ── Women's cutoffs (2026-12-30) ──────────────────────────────────────────────
# Same rules and labels as the men's. Only raw-stat cutoffs that don't carry over
# change, to where about the same share of women clears them as men (rotation
# players, 2026-27). 3P% is the exception: 3 points lower everywhere, the gap
# between the two league averages (30.9% and 33.7%). Usage, minutes, rim share
# and everything ranked within position stay as they are.
# (field, men's cutoff) -> women's, for every group unless the group is named.
_W_CUTOFFS = {
    ("three_pct", 0.36): 0.33, ("three_pct", 0.35): 0.32, ("three_pct", 0.34): 0.31,
    ("three_pct", 0.33): 0.30, ("three_pct", 0.25): 0.22,
    ("tpa_pg", 4): 3.5, ("tpa_pg", 3): 2.5, ("tpa_pg", 2.5): 2, ("tpa_pg", 2): 1.5,
    ("stl_40", 1.8): 2.1,
    ("rim_fg_pct", 0.65): 0.58,
    ("guard", "ast_to", 1.5): 1.0, ("guard", "ast_to", 2.0): 1.25, ("guard", "blk_40", 0.6): 0.75,
    ("wing", "blk_40", 0.8): 1.0, ("wing", "drb_pct", 14): 16, ("wing", "drb_pct", 16): 18, ("wing", "orb_pct", 6): 7,
    ("forward", "ast_to", 1.3): 0.85, ("forward", "blk_40", 0.8): 0.9, ("forward", "blk_40", 1.0): 1.1,
    ("forward", "drb_pct", 16): 17, ("forward", "drb_pct", 17): 18, ("forward", "drb_pct", 18): 19,
    ("forward", "orb_pct", 8): 9,
    ("big", "ast_to", 1.5): 0.9, ("big", "blk_40", 1.5): 1.7, ("big", "drb_pct", 18): 19.5,
    ("big", "drb_pct", 20): 21, ("big", "orb_pct", 10): 11.5,
}


def _womens_cutoff(group, field, cutoff):
    return _W_CUTOFFS.get((group, field, cutoff), _W_CUTOFFS.get((field, cutoff), cutoff))


W_DEFAULT_PARAMS = {**DEFAULT_PARAMS, **{
    key: _womens_cutoff(group, field, default)
    for group, rules in RULES.items() for slug, _label, conds in rules if conds
    for key, field, _op, default in _walk_conditions(group, slug, conds)
}}


# ── Helpers ───────────────────────────────────────────────────────────────────
def _num(v):
    """float, or None for missing / non-numeric / NaN. Never coerces to 0."""
    if v is None or v == "":
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return None if math.isnan(f) else f


def resolve_params(overrides=None, defaults=DEFAULT_PARAMS):
    """`defaults` (W_DEFAULT_PARAMS for women's) with `overrides` applied. Unknown keys raise, so a typo
    in the parameter table fails loudly instead of silently doing nothing."""
    params = dict(defaults)
    for k, v in (overrides or {}).items():
        if k not in params:
            raise KeyError(f"Unknown archetype parameter {k!r}")
        n = _num(v)
        if n is None:
            raise ValueError(f"Archetype parameter {k!r} has non-numeric value {v!r}")
        params[k] = n
    return params


def star_counts(inputs, params=None):
    """(count at high bar, count at low bar) over the five star composites.
    A missing composite simply doesn't count -- so a count rule is met only
    when the KNOWN values already satisfy it, which is exactly the spec's
    "missing input -> not met" rule applied to a count."""
    p = params or DEFAULT_PARAMS
    vals = [_num(inputs.get(k)) for k in STAR_COMPOSITES]
    hi = sum(1 for v in vals if v is not None and v >= p["star.high"])
    lo = sum(1 for v in vals if v is not None and v >= p["star.low"])
    return hi, lo


def _eval(group, slug, conds, values, params, _any_idx=None):
    for i, c in enumerate(conds):
        if c[0] == "any":
            if not any(_eval(group, slug, [sub], values, params, _any_idx=i) for sub in c[1]):
                return False
            continue
        field, op, _default = c
        suffix = f"_any{_any_idx}" if _any_idx is not None else ""
        cutoff = params[_param_key(group, slug, field, op, suffix)]
        v = values.get(field)
        if v is None or not _OPS[op](v, cutoff):
            return False
    return True


# ── Ranking within position (2026-12-23) ─────────────────────────────────────
# From 2027 on, stored metrics are shrunk toward 50 (torvik_metrics.py,
# shrink_toward_average), so nobody gets past ~90 and the 90/95 star cutoffs
# can't be reached. The cutoffs are percentiles, so each composite is first
# re-ranked within its Guard/Wing/Forward/Big peer group, the same way
# src/lib/metricGrades.js grades the card letters (mid-rank percentile, raw
# score kept when the pool is smaller than MIN_PEER_POOL). Seasons before
# FIRST_SHRUNK_SEASON are stored as real percentiles already and aren't
# re-ranked.
FIRST_SHRUNK_SEASON = 2027
MIN_PEER_POOL = 25


def rank_within_position(entries, keys=COMPOSITES, min_pool=MIN_PEER_POOL):
    """entries: list of (bucket, inputs). Returns a new inputs dict per entry
    with every `keys` value replaced by its percentile (0-100) among the
    entries in the same bucket. Missing stays missing. Also adds ast_rank."""
    pools = defaultdict(list)
    for bucket, inputs in entries:
        for k in keys:
            v = _num(inputs.get(k))
            if v is not None:
                pools[(bucket, k)].append(v)
    for pool in pools.values():
        pool.sort()
    out = []
    for bucket, inputs in entries:
        ranked = dict(inputs)
        for k in keys:
            v = _num(inputs.get(k))
            pool = pools.get((bucket, k))
            if v is None or not pool or len(pool) < min_pool:
                continue
            lo, hi = bisect.bisect_left(pool, v), bisect.bisect_right(pool, v)
            ranked[k] = (lo + (hi - lo) / 2) / len(pool) * 100
        out.append(ranked)
    return add_passing_rank(out, [b for b, _ in entries], min_pool)


PASSING_POOL_MIN_PCT = 20   # same "who counts" cutoff as torvik_metrics.py


def add_passing_rank(rows, buckets, min_pool=MIN_PEER_POOL):
    """Sets ast_rank on each inputs dict: the share of position peers (20%+ of
    minutes) with a lower assist rate. Unknown when the pool is too small."""
    pools = defaultdict(list)
    for b, r in zip(buckets, rows):
        a, m = _num(r.get("ast_pct")), _num(r.get("min_pct"))
        if a is not None and m is not None and m >= PASSING_POOL_MIN_PCT:
            pools[b].append(a)
    for pool in pools.values():
        pool.sort()
    for b, r in zip(buckets, rows):
        a, pool = _num(r.get("ast_pct")), pools.get(b, [])
        r["ast_rank"] = None if a is None or len(pool) < min_pool else bisect.bisect_left(pool, a) / len(pool) * 100
    return rows


def group_for_bucket(bucket):
    return BUCKET_TO_GROUP.get(str(bucket).strip()) if bucket is not None else None


def classify(inputs, bucket, params=None):
    """
    Assign one player-season. Returns None when the bucket isn't one of
    Guard/Wing/Forward/Big (spec section 11), else a dict:
      group      "guard" | "wing" | "forward" | "big"
      base       base archetype name (never Elite-prefixed)
      label      display label ("Elite " + base when elite, else base)
      elite      bool
      count95 / count90   star counts (at params' star.high / star.low)
    """
    group = group_for_bucket(bucket)
    if group is None:
        return None
    p = params or DEFAULT_PARAMS

    values = {k: _num(inputs.get(k)) for k in ALL_INPUTS}
    c_hi, c_lo = star_counts(values, p)
    values["count95"] = c_hi
    values["count90"] = c_lo

    base = None
    for slug, label, conds in RULES[group]:
        if conds is None or _eval(group, slug, conds, values, p):
            base = label
            break

    elite = False
    pair = ELITE_COMPOSITES.get(base)
    if pair:
        a, b = (values.get(k) for k in pair)
        bar = p["elite.threshold"]
        elite = a is not None and b is not None and a >= bar and b >= bar
    elif base in OFF_BALL_SHOOTER_LABELS:
        # Elite = the same proven group that gets the NIL bonus.
        elite = values["off_ball_shooter"] >= 2
    if base not in STAR_LABELS and not base.startswith("Role ") and c_lo >= p["elite.count90_min"]:
        elite = True

    return {
        "group": group,
        "base": base,
        "label": f"Elite {base}" if elite else base,
        "elite": elite,
        "count95": c_hi,
        "count90": c_lo,
    }


def inputs_needed(group):
    """Every input name any rule in `group` reads (for coverage reports)."""
    out = set()
    for slug, _label, conds in RULES[group]:
        if conds:
            for _k, field, _op, _d in _walk_conditions(group, slug, conds):
                if field not in ("count95", "count90"):
                    out.add(field)
    if any(conds and any(f in ("count95", "count90") for _k, f, _o, _d in _walk_conditions(group, s, conds))
           for s, _l, conds in RULES[group]):
        out.update(STAR_COMPOSITES)
    return sorted(out)


# ── Export for the site ───────────────────────────────────────────────────────
# src/lib/archetypeDisplay.js explains a label on the player card ("Playmaking
# 96th · 26% usage") from the same rules that assigned it. It reads this file,
# so after changing RULES or ELITE_COMPOSITES run:  python archetypes.py
# test_archetypes.py fails while the file is out of date.
DISPLAY_RULES_PATH = "data/archetype_rules.json"


def display_rules():
    # A label can have an earlier shortcut rule (rare_passer) besides its normal one.
    shortcut = {g: {label: conds for slug, label, conds in rules if slug == "rare_passer"} for g, rules in RULES.items()}
    # Women's: the same rules with W_DEFAULT_PARAMS cutoffs, shown the same way.
    def womens(group, cond):
        if cond[0] == "any":
            return ("any", [womens(group, c) for c in cond[1]])
        return (cond[0], cond[1], _womens_cutoff(group, cond[0], cond[2]))
    return {
        "stars": sorted(STAR_LABELS),
        "shortcuts": {g: r for g, r in shortcut.items() if r},
        "elite": {k: list(v) for k, v in ELITE_COMPOSITES.items()},
        "rules": {g: {label: conds or [] for slug, label, conds in rules if slug != "rare_passer"} for g, rules in RULES.items()},
        "womensRules": {g: {label: [womens(g, c) for c in conds or []] for slug, label, conds in rules if slug != "rare_passer"}
                        for g, rules in RULES.items()},
    }


def display_rules_json():
    import json
    return json.dumps(display_rules(), indent=1, ensure_ascii=False) + "\n"


# ── Sanity checks (spec section 12) ───────────────────────────────────────────
MAX_ARCHETYPE_SHARE = 0.35   # one archetype holding more than this of its group
MAX_ROLE_SHARE = 0.25        # Role bucket above this


def distribution_warnings(results):
    """results: iterable of classify() outputs. Returns human-readable warnings
    for the spec's "rules too loose / too tight" heuristics."""
    from collections import Counter, defaultdict
    by_group = defaultdict(Counter)
    for r in results:
        if r:
            by_group[r["group"]][r["base"]] += 1
    warnings = []
    for group, counts in by_group.items():
        total = sum(counts.values())
        for base, n in counts.items():
            share = n / total
            if base.startswith("Role ") and share > MAX_ROLE_SHARE:
                warnings.append(f"{group}: {base} holds {share:.0%} (> {MAX_ROLE_SHARE:.0%}) — rules may be too tight")
            elif not base.startswith("Role ") and share > MAX_ARCHETYPE_SHARE:
                warnings.append(f"{group}: {base} holds {share:.0%} (> {MAX_ARCHETYPE_SHARE:.0%}) — rule may be too loose")
    return warnings


if __name__ == "__main__":
    with open(DISPLAY_RULES_PATH, "w", encoding="utf-8") as f:
        f.write(display_rules_json())
    print(f"Wrote {DISPLAY_RULES_PATH}")
