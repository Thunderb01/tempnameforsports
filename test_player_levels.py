"""python test_player_levels.py: label rules in assign_player_levels.py."""
from assign_player_levels import CEILING, LIKELY, RANK, headline, label, labels, order

n = 0


def eq(got, want):
    global n
    assert got == want, f"got {got!r}, want {want!r}"
    n += 1


def ch(hm, hmm, mm, lm):
    return {"HM": hm, "HMM": hmm, "MM": mm, "LM": lm}


star = ch((.99, .97, .96), (.99, .97, .97), (1, .99, .99), (1, .99, .99))
eq(labels(star), {"projected_level": "HM All-Conference", "projected_level_ceiling": "HM All-Conference"})
mid = ch((.7, .35, .02), (.8, .55, .1), (.9, .7, .2), (.95, .8, .3))
eq(labels(mid), {"projected_level": "MM+ Starter", "projected_level_ceiling": "HM Starter"})
sub = ch((.1, .02, 0), (.2, .05, 0), (.4, .1, 0), (.6, .15, 0))
rare = ch((.95, .7, .25), (.95, .8, .4), (1, .9, .6), (1, .9, .8))
eq(labels(rare), {"projected_level": "HM Starter", "projected_level_ceiling": "HM All-Conference"})
eq(labels(sub), {"projected_level": "LM Rotation", "projected_level_ceiling": "MM Rotation"})
# Not a starter anywhere (Dallas Thomas, Clemson): highest rotation level.
bench = ch((.728, .293, .005), (.844, .429, .018), (.876, .484, .046), (.919, .497, .065))
eq(labels(bench), {"projected_level": "HM Rotation", "projected_level_ceiling": "MM+ Starter"})
eq(label(ch((.52, .1, 0), (.7, .2, 0), (.8, .2, 0), (.9, .3, 0)), LIKELY, "MM+ Rotation"), "MM+ Rotation")
eq(label(bench, LIKELY, "LM Starter"), "LM Starter")
eq(label(bench, LIKELY, "LM Rotation"), "HM Rotation")
eq(labels(ch(*[(.1, 0, 0)] * 4))["projected_level"], "LM Bench")

# Buffer: a saved label survives a wobble around the line, not a real move.
def hm_start(p):
    return ch((.9, p, 0), (.9, .7, 0), (.9, .8, 0), (.9, .9, 0))


eq(label(hm_start(.49), LIKELY), "MM+ Starter")
eq(label(hm_start(.49), LIKELY, "HM Starter"), "HM Starter")
eq(label(hm_start(.51), LIKELY, "MM+ Starter"), "MM+ Starter")
eq(label(hm_start(.46), LIKELY, "HM Starter"), "MM+ Starter")
eq(label(hm_start(.54), LIKELY, "MM+ Starter"), "HM Starter")
eq(label(hm_start(.49), LIKELY, "LM Bench"), "MM+ Starter")
eq(label(hm_start(.49), LIKELY, "not a label"), "MM+ Starter")

# The ceiling is never below the likely label, whatever was saved.
for a in range(0, 101, 7):
    for b in range(0, a + 1, 7):
        c = ch((a / 100, b / 100, b / 200), *[(max(a, 60) / 100, max(b, 40) / 100, b / 150)] * 3)
        for s in RANK:
            got = labels(c, {"projected_level": s, "projected_level_ceiling": s})
            assert order(RANK[got["projected_level"]]) <= order(RANK[got["projected_level_ceiling"]])
            assert order(headline(c, LIKELY)) <= order(headline(c, CEILING))
n += 1
print(f"test_player_levels.py: {n} checks passed")
