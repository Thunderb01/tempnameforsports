"""python test_player_levels.py: label rules in assign_player_levels.py."""
from assign_player_levels import CEILING, LIKELY, RANK, headline, label, labels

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
eq(labels(mid), {"projected_level": "High-mid Starter", "projected_level_ceiling": "HM Starter"})
sub = ch((.1, .02, 0), (.2, .05, 0), (.4, .1, 0), (.6, .15, 0))
rare = ch((.95, .7, .25), (.95, .8, .4), (1, .9, .6), (1, .9, .8))
eq(labels(rare), {"projected_level": "HM Starter", "projected_level_ceiling": "HM All-Conference"})
eq(labels(sub), {"projected_level": "LM Rotation", "projected_level_ceiling": "LM Rotation"})
eq(labels(ch(*[(.1, 0, 0)] * 4))["projected_level"], "LM Bench")

# Buffer: a saved label survives a wobble around the line, not a real move.
def hm_start(p):
    return ch((.9, p, 0), (.9, .7, 0), (.9, .8, 0), (.9, .9, 0))


eq(label(hm_start(.49), LIKELY), "High-mid Starter")
eq(label(hm_start(.49), LIKELY, "HM Starter"), "HM Starter")
eq(label(hm_start(.51), LIKELY, "High-mid Starter"), "High-mid Starter")
eq(label(hm_start(.46), LIKELY, "HM Starter"), "High-mid Starter")
eq(label(hm_start(.54), LIKELY, "High-mid Starter"), "HM Starter")
eq(label(hm_start(.49), LIKELY, "LM Bench"), "High-mid Starter")
eq(label(hm_start(.49), LIKELY, "not a label"), "High-mid Starter")

# The ceiling is never below the likely label, whatever was saved.
for a in range(0, 101, 7):
    for b in range(0, a + 1, 7):
        c = ch((a / 100, b / 100, b / 200), *[(max(a, 60) / 100, max(b, 40) / 100, b / 150)] * 3)
        for s in RANK:
            got = labels(c, {"projected_level": s, "projected_level_ceiling": s})
            assert RANK[got["projected_level"]] <= RANK[got["projected_level_ceiling"]]
            assert headline(c, LIKELY) <= headline(c, CEILING)
n += 1
print(f"test_player_levels.py: {n} checks passed")
