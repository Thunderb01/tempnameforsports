"""python test_player_levels.py: label rules in assign_player_levels.py."""
from assign_player_levels import RANK, labels, order

n = 0


def eq(got, want):
    global n
    assert got == want, f"got {got!r}, want {want!r}"
    n += 1


def likely(chances, saved=None):
    return labels(chances, {"projected_level": saved})["projected_level"]


def ch(hm, hmm, mm, lm):
    return {"HM": hm, "HMM": hmm, "MM": mm, "LM": lm}


star = ch((.99, .97, .96), (.99, .97, .97), (1, .99, .99), (1, .99, .99))
eq(labels(star), {"projected_level": "HM All-Conference", "projected_level_ceiling": "HM All-Conference"})
mid = ch((.7, .35, .02), (.8, .55, .1), (.9, .7, .2), (.95, .8, .3))
eq(labels(mid), {"projected_level": "MM+ Starter", "projected_level_ceiling": "HM Starter"})
sub = ch((.1, .02, 0), (.2, .05, 0), (.4, .1, 0), (.6, .15, 0))
rare = ch((.95, .7, .25), (.95, .8, .4), (1, .9, .6), (1, .9, .8))
eq(labels(rare), {"projected_level": "HM Starter", "projected_level_ceiling": "HM All-Conference"})
eq(labels(sub), {"projected_level": "LM Rotation", "projected_level_ceiling": "MM+ Rotation"})
# Not a starter anywhere (Dallas Thomas, Clemson): highest rotation level.
bench = ch((.728, .293, .005), (.844, .429, .018), (.876, .484, .046), (.919, .497, .065))
eq(labels(bench), {"projected_level": "HM Rotation", "projected_level_ceiling": "HM Starter"})
eq(likely(ch((.52, .1, 0), (.7, .2, 0), (.8, .2, 0), (.9, .3, 0)), "MM+ Rotation"), "MM+ Rotation")
eq(likely(bench, "LM Starter"), "LM Starter")
eq(likely(bench, "LM Rotation"), "HM Rotation")
eq(labels(ch(*[(.1, 0, 0)] * 4))["projected_level"], "LM Bench")

# Buffer: a saved label survives a wobble around the line, not a real move.
def hm_start(p):
    return ch((.9, p, 0), (.9, .7, 0), (.9, .8, 0), (.9, .9, 0))


eq(likely(hm_start(.49)), "MM+ Starter")
eq(likely(hm_start(.49), "HM Starter"), "HM Starter")
eq(likely(hm_start(.51), "MM+ Starter"), "MM+ Starter")
eq(likely(hm_start(.46), "HM Starter"), "MM+ Starter")
eq(likely(hm_start(.54), "MM+ Starter"), "HM Starter")
eq(likely(hm_start(.49), "LM Bench"), "MM+ Starter")
eq(likely(hm_start(.49), "not a label"), "MM+ Starter")

# Non-starters: 1 in 5, never below the level in the label.
low = ch((.55, .1, 0), (.7, .15, 0), (.8, .3, 0), (.9, .45, 0))
eq(labels(low), {"projected_level": "HM Rotation", "projected_level_ceiling": "HM Rotation"})
up = ch((.4, .1, 0), (.6, .15, 0), (.8, .3, 0), (.9, .45, 0))
eq(labels(up), {"projected_level": "MM+ Rotation", "projected_level_ceiling": "HM Rotation"})
eq(labels(up, {"projected_level": "MM Rotation", "projected_level_ceiling": "LM Starter"})["projected_level_ceiling"], "HM Rotation")
# Starters keep the stricter 1 in 3.
eq(labels(ch((.8, .3, 0), (.9, .6, 0), (.9, .7, 0), (.9, .8, 0)))["projected_level_ceiling"], "MM+ Starter")

# Whatever was saved, the ceiling is never below the label.
for a in range(0, 101, 7):
    for b in range(0, a + 1, 7):
        c = ch((a / 100, b / 100, b / 200), *[(max(a, 60) / 100, max(b, 40) / 100, b / 150)] * 3)
        for s in RANK:
            for s2 in RANK:
                got = labels(c, {"projected_level": s, "projected_level_ceiling": s2})
                lo, hi = RANK[got["projected_level"]], RANK[got["projected_level_ceiling"]]
                assert order(lo) <= order(hi) and lo[0] <= hi[0], (c, s, s2, got)
n += 1
print(f"test_player_levels.py: {n} checks passed")
