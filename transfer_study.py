"""
transfer_study.py -- what happens to players when they change levels (men's).
============================================================================
Reads files, never Supabase. main() is the study; assign_player_levels.py uses
load() and project() to write the site's projected level and ceiling.

Question: given what a player did this season, their archetype and their level,
what role would they hold at LM / MM / HMM / HM, and what is their ceiling?

Data: every player-season 2010-2027 (Torvik CSVs + play-by-play files),
labelled by archetype_past_seasons.py, joined season to season by torvik_pid.

Level = the tier in data/nil_budget_tiers.json for the conference that season,
except the Pac-10/Pac-12 through 2024, which is HM (it played at HM strength).

Role at a level, from the season actually played there:
    3 All-Conference  20+ mpg and top 10% of that level's rotation in value
                      (Torvik PRPG! + D-PRPG; about one player per team)
    2 Starter         22+ mpg (at 22 about two thirds of players, at every
                      position, are top five in minutes on their team; 25 was
                      too strict, above all for bigs)
    1 Rotation        12+ mpg
    0 Bench           under 12 mpg
Players with 12+ mpg but under 10 games are left out as injured.

Model: one ridge logistic per role cutoff, on production, minutes, usage, class,
conference strength, the season before, and archetype FAMILY with its own effect
when moving up. Stayers count 15% of a mover; older seasons fade (4-year
half-life). Then a calibration fitted only on out-of-sample predictions.

Usage:  python transfer_study.py --out exports/transfer_study
Needs:  scikit-learn, and archetype_past_seasons.py with its play-by-play files.
"""
import argparse, json, os, warnings
os.environ.setdefault("OMP_NUM_THREADS", "1"); os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
from concurrent.futures import ProcessPoolExecutor
warnings.filterwarnings("ignore")
import numpy as np
import pandas as pd
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import StandardScaler

LV = ["LM", "MM", "HMM", "HM"]
LIVE_YEAR = 2027      # move at rollover: the season being projected
STARTER_MPG = 22
ROLES = ["Bench", "Rotation", "Starter", "All-Conference"]
CONF = json.load(open("data/nil_budget_tiers.json"))["conferences"]
FAM = ["Star", "Playmaker", "Scorer", "Shooter", "Rim", "Defender", "Connector", "Role"]
FAM_WORDS = [  # first match wins; set before looking at any result
    ("Role", ("Role ",)),
    ("Playmaker", ("Lead", "Table", "General", "Playmaking", "Hub", "Ball-Moving", "Point", "Game Man")),
    ("Shooter", ("Off-Ball", "Spot-Up", "Volume", "Stretch", "Floor", "3&D")),
    ("Defender", ("Rim Prot", "Defensive", "Stopper", "Lockdown", "Two-Way")),
    ("Rim", ("Rim Runner", "Finish", "Slash", "Rim-Pressure", "Rebound", "Interior")),
    ("Scorer", ("Scor", "Shot-Creating", "Inside-Out"))]
NUM = ["val", "bpm", "mp", "ppg", "usg", "W", "yr_n", "cs", "hasb", "d_val", "d_bpm", "d_mp"]


def family(b, count90=0):
    # Star = three metrics at 90+, whatever the label says. That's who the family
    # has always held, so relabelling them doesn't move projected levels.
    if count90 >= 3:
        return "Star"
    return next((f for f, ws in FAM_WORDS if any(w in b for w in ws)), "Connector")


def level(conf, year):
    if conf == "P10" or (conf == "P12" and year <= 2024):
        return "HM"
    return CONF.get(conf, "LM")


def season_table(y):
    import archetypes as A, archetype_past_seasons as B, torvik_metrics as T
    lab = pd.DataFrame([{"pid": p["pid"], "base": p["result"]["base"], "count90": p["result"]["count90"]} for p in B.label_season(y, A.resolve_params({}))])
    df = T.read_trank_csv(B.paths(y)[0])
    df["pid"] = pd.to_numeric(df["pid"], errors="coerce")
    df = df[df["pid"].notna()].drop_duplicates("pid").reset_index(drop=True)
    df["pid"] = df["pid"].astype(int)
    s = B.score(df)
    for c in ("sei", "ath", "ris", "dds", "cdi"):
        df["_" + c] = s[c]
    n = df.copy()
    if y <= 2024:  # the Pac-12 of those years gets high-major credit in the old label too
        n["conf"] = n["conf"].replace({"P10": "B12", "P12": "B12"})
    r = T.compute_nil_valuation(n, reference_mask=df["Min_per"] >= 20)
    df["W"], df["rating"] = r[4], r[6]
    # Overall as the site shows it (overallFor in src/lib/display.js): from the top of the market range.
    top = r[7] * r[2] / r[0].where(r[0] > 0)
    df["ovr"] = 60 + 39 * np.sqrt((top / (T.rating_team_budget("HM") * T.NIL_BUDGET_TIERS["max_player_share"])).clip(0, 1))
    o = df[["pid", "player_name", "team", "conf", "GP", "Min_per", "mp", "usg", "porpag", "dporpag", "bpm", "pts",
            "yr", "pos_bucket", "W", "rating", "ovr"]].merge(lab, on="pid", how="left")
    o.insert(0, "season", y)
    return o


def load():
    with ProcessPoolExecutor(4) as ex:
        P = pd.concat(ex.map(season_table, range(2010, LIVE_YEAR + 1)), ignore_index=True)
    P["lvl"] = [level(c, y) for c, y in zip(P.conf, P.season)]
    P["val"] = P.porpag.fillna(0) + P.dporpag.fillna(0)
    P["base"] = P.base.fillna("Role (none)")
    P["fam"] = [family(b, c) for b, c in zip(P.base, P["count90"].fillna(0))]
    rot = (P.mp >= 12) & (P.GP >= 5)
    P["pct"] = np.nan
    for _, i in P.groupby(["season", "lvl"]).groups.items():
        ref = np.sort(P.loc[i, "val"][rot.loc[i]].values)
        P.loc[i, "pct"] = np.searchsorted(ref, P.loc[i, "val"].values) / len(ref)
    P["role"] = np.select([(P.mp >= 20) & (P.pct >= .9), P.mp >= STARTER_MPG, P.mp >= 12], [3, 2, 1], 0)
    # The live season is ~10 games old, so its injury cutoff is lower.
    P["inj"] = (P.mp >= 12) & (P.GP < np.where(P.season == LIVE_YEAR, 4, 10))
    k = [P.season, P.conf]
    P["cs"] = (P.bpm.fillna(0) * P.Min_per).groupby(k).transform("sum") / P.Min_per.groupby(k).transform("sum")
    P["yr_n"] = P.yr.map({"Fr": 0, "So": 1, "Jr": 2, "Sr": 3, "Gr": 3}).fillna(2)
    P["ppg"] = P.pts.fillna(0)
    P["bpm"] = P.bpm.fillna(-5).clip(-15, 15)
    P = P.sort_values(["pid", "season"]).reset_index(drop=True)
    g = P.groupby("pid")
    has = (P.season - g.season.shift()) <= 2
    P["hasb"] = has * 1.
    for c in ("val", "bpm", "mp"):
        P["d_" + c] = np.where(has, g[c].shift() - P[c], 0.)
    n = g[["season", "team", "lvl", "role", "inj", "mp", "val"]].shift(-1).add_prefix("n_")
    return pd.concat([P, n], axis=1)


def add_dest(X):
    X = X.copy()
    step = X.n_lvl.map(LV.index) - X.lvl.map(LV.index)
    X["step"], X["up"] = step, (step > 0) * 1.
    return X


def design(X):
    M = [X[NUM].fillna(0).values.astype(float)]
    to = {l: (X.n_lvl == l).values * 1. for l in LV}
    M += [to[l][:, None] for l in LV]
    M += [(to[l] * X[c].values)[:, None] for c in ("val", "bpm", "cs") for l in LV[1:]]
    M += [(X.pos_bucket == b).values[:, None] * 1. for b in ("Wing", "Forward", "Big")]
    return np.hstack(M)


def backtest_year(job):
    """One season's transfers, predicted only from earlier seasons."""
    X, fam, y = job
    b = X[(X.n_team != X.team) & (X.n_season == y)]
    return pd.DataFrame(Model(fam).fit(X[X.n_season < y], y).raw(b), index=b.index)


class Model:
    FS = .3  # small scale = strong pull toward "archetype makes no difference"
    def __init__(self, fam=True): self.fam = fam
    def full(self, X):
        A = [self.sc.transform(design(X))]
        if self.fam:
            o = np.stack([(X.fam == f).values * 1. for f in FAM], 1); up = X.up.values[:, None]
            A += [o * self.FS, o * up * self.FS, up]
        return np.hstack(A)
    def fit(self, X, before):
        self.sc = StandardScaler().fit(design(X))
        w = np.where(X.n_team != X.team, 1, .15) * .5 ** ((before - 1 - X.n_season) / 4)
        F = self.full(X)
        self.m = [LogisticRegression(max_iter=1000).fit(F, X.n_role >= r, sample_weight=w) for r in (1, 2, 3)]
        return self
    def raw(self, X):
        F = self.full(X)
        return np.stack([m.decision_function(F) for m in self.m], 1)


def fit_cal(z, role):
    return [LogisticRegression(C=1e6).fit(z[:, [i]], role >= i + 1) for i in range(3)]


def cal(c, z):
    p = np.stack([c[i].predict_proba(z[:, [i]])[:, 1] for i in range(3)], 1)
    return np.minimum.accumulate(p, 1)


def likely(p): return (p >= .5).sum(1)
def ceiling(p): return (p >= .2).sum(1)


def usable_pairs(P):
    """Back-to-back seasons the model can learn from."""
    ok = (P.mp >= 8) & (P.GP >= 8)
    return add_dest(P[ok & P.n_season.notna() & (P.n_season - P.season <= 2) & (P.n_inj == False)])


def backtest(X, last, ex, fam=True):
    return pd.concat(ex.map(backtest_year, [(X, fam, y) for y in range(2016, last + 1)]))


def project(P, X, Z):
    """Role chances at every level for the live season's players with 8+ mpg and
    5+ games: (rows, {level: array of P(rotation+), P(starter+), P(all-conf)}).
    Z = backtest() output; only seasons before the live one are used."""
    full = Model().fit(X[X.n_season < LIVE_YEAR], LIVE_YEAR)
    past = X.loc[Z.index]
    m = (past.n_season < LIVE_YEAR).values
    c = fit_cal(Z.values[m], past.n_role.astype(int).values[m])
    N = P[(P.season == LIVE_YEAR) & (P.mp >= 8) & (P.GP >= 5)].copy()
    ps = {l: cal(c, full.raw(add_dest(N.assign(n_lvl=l)))) for l in LV}
    for i in range(1, 4):  # a role can't be easier to hold at a higher level
        ps[LV[i]] = np.minimum(ps[LV[i]], ps[LV[i - 1]])
    return N, ps


def old_label_role(X):
    """The role today's label promises at the destination. Labels have no
    separate high-mid role, so only HM, MM and LM moves can be compared."""
    c = pd.cut(X.rating, [-1, 2e5, 4e5, 8e5, 2.4e6, 1e9], labels=False, right=False).values
    m = {"HM": [0, 0, 1, 2, 3], "MM": [0, 2, 2, 3, 3], "LM": [1, 3, 3, 3, 3]}
    return np.array([m[l][k] if l in m else -1 for l, k in zip(X.n_lvl, c)])


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--out", default="exports/transfer_study"); a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    P = load()
    X = usable_pairs(P)
    moved = X.n_team != X.team
    out = {"seasons": int(len(P)), "pairs": int(len(X)), "moves": int(moved.sum()), "ups": int((moved & (X.step > 0)).sum())}

    # ── Backtest: each year predicted only from earlier years ────────────────
    with ProcessPoolExecutor(4) as ex:
        Z = {f: backtest(X, LIVE_YEAR, ex, f) for f in (True, False)}
    T = X.loc[Z[True].index].copy(); T["n_role"] = T.n_role.astype(int)
    pr = {f: np.zeros((len(T), 3)) for f in Z}
    for f in Z:
        for y in range(2020, 2028):  # calibration also uses earlier years only
            m, h = (T.n_season == y).values, (T.n_season < y).values
            pr[f][m] = cal(fit_cal(Z[f].values[h], T.n_role.values[h]), Z[f].values[m])
    late = (T.n_season >= 2020).values
    T = T[late]; pr = {f: p[late] for f, p in pr.items()}
    T["likely"], T["ceil"], T["old"] = likely(pr[True]), ceiling(pr[True]), old_label_role(T)
    T["e1"], T["e2"], T["e3"] = pr[True].T
    lls = lambda p, r: -np.where(T.n_role.values >= r, np.log(p[:, r - 1]), np.log(1 - p[:, r - 1]))
    print(json.dumps(out))
    def score(name, m):
        d = T[m]; c = d[d.old >= 0]
        res = {"n": len(d), "likely_exact": (d.likely == d.n_role).mean(), "likely_within1": ((d.likely - d.n_role).abs() <= 1).mean(),
               "always_rotation": (d.n_role == 1).mean(), "same_role_as_before": (d.role == d.n_role).mean(),
               "over_ceiling": (d.n_role > d.ceil).mean(), "reach_ceiling": (d.n_role >= d.ceil).mean(),
               "old_n": len(c), "old_exact": (c.old == c.n_role).mean(), "new_exact_same": (c.likely == c.n_role).mean(),
               "old_miss": (c.old - c.n_role).abs().mean(), "new_miss": (c.likely - c.n_role).abs().mean(), "old_bias": (c.old - c.n_role).mean(), "new_bias": (c.likely - c.n_role).mean()}
        out[name] = {k: round(float(v), 3) for k, v in res.items()}; print(name, out[name])
    past = (T.n_season <= 2026)
    score("all 2020-26", past); score("up 2020-26", past & (T.step > 0)); score("up to HM 2020-26", past & (T.step > 0) & (T.n_lvl == "HM"))
    score("same or down 2020-26", past & (T.step <= 0)); score("THIS SEASON (2027)", ~past); score("this season, up", ~past & (T.step > 0))
    for nm, m in (("all", past), ("up", past & (T.step > 0))):
        print("archetype family gain x1000 log loss,", nm, [round(1000 * (lls(pr[False], r) - lls(pr[True], r))[m.values].mean(), 2) for r in (1, 2, 3)])
    print("calibration (predicted, actual, n):")
    for r in (1, 2, 3):
        q = pd.DataFrame({"p": pr[True][:, r - 1], "y": (T.n_role.values >= r) * 1.})[past.values]
        t = q.groupby(pd.cut(q.p, [0, .1, .2, .4, .6, .8, 1]), observed=True).agg(p=("p", "mean"), y=("y", "mean"), n=("y", "size")).round(2)
        out[f"cal{r}"] = t.values.tolist(); print(" ", ROLES[r], out[f"cal{r}"])

    # ── What happened: levels, families, archetypes (all moves 2011-2026) ─────
    M = X[moved & (X.n_season <= 2026)].copy(); M["n_role"] = M.n_role.astype(int)
    def dist(g): return g.n_role.agg(n="size", rot=lambda s: (s >= 1).mean(), start=lambda s: (s >= 2).mean(), allc=lambda s: (s >= 3).mean())
    t = dist(M[M.role >= 2].groupby(["lvl", "n_lvl", "role"])).round(3).reset_index()
    t["role"] = t.role.map(ROLES.__getitem__); t.to_csv(f"{a.out}/by_level.csv", index=False)
    print(t[t.n_lvl == "HM"].to_string())
    print("mean change moving up/down one season: ", M.assign(dmp=M.n_mp - M.mp, dv=M.n_val - M.val).groupby("step")[["dmp", "dv"]].mean().round(2).to_dict())
    U = T[past & (T.step > 0)]
    def vs(g, c):
        o = pd.DataFrame({"moves_up": g.size()})
        for r, n in ((1, "rotation"), (2, "starter"), (3, "allconf")):
            o[n] = g.apply(lambda d: (d.n_role >= r).mean()); o[n + "_exp"] = g[f"e{r}_0"].mean()
        o["start_z"] = g.apply(lambda d: ((d.n_role >= 2) - d.e2_0).sum() / np.sqrt((d.e2_0 * (1 - d.e2_0)).sum()))
        return o.round(3).sort_values("start_z")
    p0 = pd.DataFrame(pr[False], index=T.index)
    U = U.assign(**{f"e{r}_0": p0.loc[U.index, r - 1] for r in (1, 2, 3)})
    fa = vs(U.groupby("fam"), "fam"); fa.to_csv(f"{a.out}/by_family.csv"); print("moving up, actual vs expected from production alone"); print(fa.to_string())
    ar = vs(U.groupby("base"), "base"); ar.insert(0, "family", [U[U.base == b].fam.mode().iat[0] for b in ar.index]); ar.to_csv(f"{a.out}/by_archetype.csv"); print(ar[ar.moves_up >= 25].to_string())

    # ── Preview: today's players at every level ───────────────────────────────
    N, ps = project(P, X, Z[True])
    V = N[["pid", "player_name", "team", "conf", "lvl", "base", "fam", "GP", "mp", "val"]].rename(columns={"lvl": "level_now", "base": "archetype", "fam": "family"})
    V["label_now"] = pd.cut(N.rating, [-1, 2e5, 4e5, 8e5, 2.4e6, 4e6, 1e9], right=False, labels=["LM Rotation", "MM Starter / LM All-Conference", "HM Rotation / MM Starter", "HM Starter / MM All-Conference", "HM All-Conference", "HM All-American / Pre-Draft"])
    for l in LV[::-1]:
        V[f"{l}_likely"] = [ROLES[k] for k in likely(ps[l])]; V[f"{l}_ceiling"] = [ROLES[k] for k in ceiling(ps[l])]
        V[f"{l}_start_pct"] = (100 * ps[l][:, 1]).round(); V[f"{l}_allconf_pct"] = (100 * ps[l][:, 2]).round()
    V.sort_values("HM_start_pct", ascending=False).to_csv(f"{a.out}/preview_2027.csv", index=False)
    print(len(V)); print(pd.crosstab(V.level_now, V.HM_likely)); print(pd.crosstab(V.level_now, V.HM_ceiling)); print(pd.crosstab(V.label_now, V.HM_likely))
    for l in LV:
        print(V[V.level_now == l].sort_values(["HM_allconf_pct"], ascending=False).head(6)[["player_name", "team", "archetype", "label_now", "HM_likely", "HM_ceiling", "HM_start_pct", "HM_allconf_pct"]].to_string(index=False))
    T.assign(season_to=T.n_season)[["pid", "player_name", "season", "team", "lvl", "base", "season_to", "n_team", "n_lvl", "n_role", "n_mp", "likely", "ceil", "old", "e1", "e2", "e3"]].round(3).to_csv(f"{a.out}/backtest_moves.csv", index=False)
    json.dump(out, open(f"{a.out}/summary.json", "w"), indent=1)


if __name__ == "__main__":
    main()
