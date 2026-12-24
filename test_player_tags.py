"""Tests for player_tags.py and assign_player_tags.py. Run: python test_player_tags.py"""
import os
import sys

from player_tags import TAG_RULES, tags_for

SHEET = {  # tag: (inputs that earn it, inputs that just miss)
    "Primary Playmaker":       (dict(usg=20.1, creation=150.1), dict(usg=20.1, creation=150)),
    "Secondary Playmaker":     (dict(usg=18.1, creation=150), dict(usg=18.1, creation=130)),
    "Ball Dominant":           (dict(usg=24.1), dict(usg=24)),
    "High-IQ Passer":          (dict(ast_to=2.1, creation=131), dict(ast_to=2, creation=131)),
    "Non-Passer":              (dict(creation=89), dict(creation=90)),
    "Turnover-Prone":          (dict(ast_to=0.9, to_pg=3.1), dict(ast_to=0.9, to_pg=3)),
    "Low-Mistake Handler":     (dict(position="Guard", to_pg=2, usg=20, ast_to=1.5), dict(position="Wing", to_pg=2, usg=20, ast_to=1.5)),
    "Paint Touch Creator":     (dict(position="Guard", ris=110, to_pg=2.1, usg=20, ast_to=1.5), dict(position="Guard", ris=110, to_pg=2, usg=20, ast_to=1.5)),
    "Non-Shooter":             (dict(three_pa_pg=0.9), dict(three_pa_pg=1)),
    "Shooter":                 (dict(three_pct=0.35, three_pa_pg=2), dict(three_pct=0.40, three_pa_pg=2)),
    "Elite Shooter":           (dict(three_pct=0.40, three_pa_pg=2), dict(three_pct=0.40, three_pa_pg=1.9)),
    "Volume Scorer":           (dict(usg=24.1, sei=121), dict(usg=24.1, sei=120)),
    "Efficient Scorer":        (dict(sei=130), dict(sei=129.9)),
    "Low-Efficiency Scorer":   (dict(sei=99, usg=22.1), dict(sei=100, usg=22.1)),
    "Low-USG Finisher":        (dict(sei=111, usg=19), dict(sei=111, usg=20)),
    "Shot Maker":              (dict(smi=120), dict(smi=150)),
    "Elite Shot Maker":        (dict(smi=150), dict(smi=149.9)),
    "Tough-Shot Specialist":   (dict(smi=150, sei=124), dict(smi=150, sei=125)),
    "Limited Self-Creation":   (dict(smi=95), dict(smi=95.1)),
    "Slasher":                 (dict(position="Wing", ris=120), dict(position="Forward", ris=120)),
    "Elite Rim Pressure":      (dict(ris=120, rim_assisted=0.29), dict(ris=120, rim_assisted=0.30)),
    "Elite Rim Finisher":      (dict(rim_pct=0.65), dict(rim_pct=0.649)),
    "Offensive Glass Threat":  (dict(orb_per40=4.1), dict(orb_per40=4)),
    "Rim Protector":           (dict(blk_per40=1.6), dict(blk_per40=1.5)),
    "Interior Force":          (dict(ris=140), dict(ris=139.9)),
    "Disruptive Defender":     (dict(dds=130), dict(dds=129.9)),
    "Elite Disruptor":         (dict(dds=150), dict(dds=149.9)),
    "Stocks Monster":          (dict(stl_per40=1.5, blk_per40=1.5), dict(stl_per40=1.5, blk_per40=1.4)),
    "Steals Playmaker":        (dict(stl_per40=2), dict(stl_per40=1.9)),
    "Defensive Glass Cleaner": (dict(drb_per40=7.1, min_pct=41), dict(drb_per40=7.1, min_pct=40)),
    "Foul-Prone Defender":     (dict(pf_per40=4.5), dict(pf_per40=4.4)),
}


def test_every_rule_at_its_cutoff():
    assert [r[0] for r in TAG_RULES] == list(SHEET) and len(SHEET) == 31
    needs = {r[0]: r[2] for r in TAG_RULES}
    for tag, (hit, miss) in SHEET.items():
        assert tag in tags_for({"min_pct": 50, **hit}), tag
        assert tag not in tags_for({"min_pct": 50, **miss}), tag
        for key in needs[tag]:  # any one input missing -> tag skipped
            for blank in (None, float("nan")):
                if key != "min_pct":
                    assert tag not in tags_for({"min_pct": 50, **hit, key: blank}), (tag, key)


def test_minutes_and_empty():
    assert tags_for({"min_pct": 19.9, "usg": 30}) is None
    assert tags_for({"usg": 30}) is None
    assert tags_for({"min_pct": 20, "usg": 30}) == ["Ball Dominant"]
    assert tags_for({"min_pct": 50}) == []


def test_inputs():
    os.environ.setdefault("SUPABASE_URL", "x")
    import pandas as pd
    import torvik_metrics as metrics
    from assign_player_tags import ASSISTED, changed, compute
    df = metrics.read_trank_csv("data/torvik_2027.csv").drop_duplicates("pid").reset_index(drop=True)
    df["pos_bucket"] = df["role"].apply(metrics.normalise_pos)
    for c in ASSISTED:
        df[c] = 0.5
    df.loc[0, ASSISTED] = float("nan")
    out, inp = compute(df, metrics)
    q = inp["Min_per"] >= 20
    for key in ("creation", "sei", "ris", "dds", "smi"):  # 100 = position average
        assert ((inp[q].groupby("position")[key].mean() - 100).abs() < 1e-6).all(), key
    assert pd.isna(inp.loc[0, "smi"])  # no play-by-play -> unknown, not elite
    r = inp[(inp["ast/tov"] > 0)].iloc[5]
    assert abs(r["ast"] / r["to_pg"] - r["ast/tov"]) < 1e-6
    assert inp.loc[(inp["ast/tov"] == 0) & (inp["ast"] > 0), "ast_to"].isna().all()
    new = out[int(r["pid"])]
    assert not changed(dict(new), new)
    assert changed({**new, "tags": ["x"]}, new) and changed({**new, "to_pg": None}, new)


if __name__ == "__main__":
    tests = [f for n, f in list(globals().items()) if n.startswith("test_")]
    for t in tests:
        t()
        print(f"ok  {t.__name__}")
    sys.exit(0)
