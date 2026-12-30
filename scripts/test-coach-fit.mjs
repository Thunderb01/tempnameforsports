// Tests for src/lib/coachFit.js. Run: node scripts/test-coach-fit.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as C from "../src/lib/coachFit.js";

let n = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const ok = (v, m) => { assert.ok(v, m); n++; };

// Rows refer to these lists by position, so both sides have to agree.
const py = readFileSync(new URL("../coach_profiles.py", import.meta.url), "utf8");
const strings = s => [...s.matchAll(/"([^"]+)"/g)].map(m => m[1]);
const block = re => strings(py.match(re)[1]);
eq(block(/^BUCKETS = \[(.*?)\]/ms), C.BUCKETS, "BUCKETS");
eq(block(/^FAMILIES = \[(.*?)\]/ms), C.FAMILIES, "FAMILIES");
eq(block(/^TRAITS = dict\((.*?)\)\nTK/ms), C.TRAITS, "TRAITS");
eq(block(/^SKILLS = \[(.*?)\]\n/ms), C.SKILLS.map(s => s.key), "SKILLS");
eq(block(/^METRICS = \[(.*?)\]/ms), C.METRICS, "METRICS");
eq(block(/^STATS = \[(.*?)\]/ms), C.STATS, "STATS");
eq(Number(py.match(/^MAX_FIT_PCT = (\d+)/m)[1]), C.MAX_FIT_PCT, "MAX_FIT_PCT");
for (const f of C.FAMILIES) ok(C.FAMILY_PLURAL[f] && !C.typeName("Wing", f).includes("undefined"), `${f} has a name`);

// Reading a fit row.
const id = "86ab6e58-8412-4000-8000-000000000000";
const profile = {
  cf: { Guard: 0.9 },
  fit: { "86ab6e5884": [90, 0, 1, 0, 70, 28, 80, 60, 50, 40, 30], "aaaaaaaaaa": [null, 0, 7, 1, 40, 9, 5, 5, 5, 5, 5] },
};
const read = C.fitFor(profile, id);
eq([read.fit, read.bucket, read.family, read.minutes, read.finalSeason], [90, "Guard", "Scorer", 28, false]);
eq(read.pct, [80, 60, 50, 40, 30]);
eq(C.fitFor(profile, "aaaaaaaa-aa00").fit, null, "unknown fit stays unknown");
eq(C.fitFor(profile, "missing"), null);
eq(C.fitFor(null, id), null, "no profile");

// Worth: never more than 20% from the market, and nothing moves without a reason.
eq(C.fitPct(profile, read), 5.8);
eq(C.fitPct(profile, { fit: null, bucket: "Guard" }), 0);
eq(C.fitPct(profile, { fit: 90, bucket: "Big" }), 0, "no record at the position");
eq([C.openingPct(0), C.openingPct(15), C.openingPct(90)], [0, 6, 12]);
eq(C.worthToYou(1_000_000), 1_000_000);
eq(C.worthToYou(1_000_000, C.MAX_FIT_PCT, C.MAX_OPEN_PCT), 1_200_000);
eq(C.worthToYou(null, 8, 12), 0);
eq(C.openMinutes([{ bucket: "Big", minutes: 30 }], [{ bucket: "Big", minutes: 12 }, { bucket: "Wing", minutes: 20 }]),
  { Guard: 0, Wing: 0, Forward: 0, Big: 18 }, "adding a player closes minutes, never below 0");

// Who is realistic.
const at = (projectedLevel, projectedLevelCeiling = projectedLevel) => ({ projectedLevel, projectedLevelCeiling });
ok(C.isRealistic(at("MM+ Starter"), "MM+"));
ok(C.isRealistic(at("MM Starter", "MM+ Rotation"), "MM+"), "ceiling reaches the level");
ok(!C.isRealistic(at("MM Starter"), "MM+"));
ok(!C.isRealistic(at("HM Starter"), "MM+"), "projected above the level");
ok(!C.isRealistic({}, "LM"), "no projection");

// Filling roles.
const near = (a, b, m) => ok(Math.abs(a - b) < 1e-9, m ?? `${a} is ${b}`);
const role = (bucket, family, minutes = 20, pct) => ({ bucket, family, minutes, pct });
const man = (name, bucket, family, minutes = 20, pct) => ({ name, bucket, family, minutes, pct });
near(C.roleMatch(man("", "Guard", "Scorer"), role("Guard", "Scorer")), 1);
near(C.roleMatch(man("", "Wing", "Scorer"), role("Guard", "Scorer")), 0.7);
eq(C.roleMatch(man("", "Forward", "Scorer"), role("Guard", "Scorer")), 0, "two positions away");
near(C.roleMatch(man("", "Guard", "Rim"), role("Guard", "Role")), 1, "a Role spot takes any type");
near(C.roleMatch(man("", "Guard", "Rim"), role("Guard", "Scorer")), 0.6, "wrong type");
eq(C.skillMatch({ pct: [90, 90, 90, 90, 90] }, { pct: [50, 50, 50, 50, 50] }), 1, "being better is never held against a player");
ok(C.skillMatch({ pct: [40, 90, 0, 0, 0] }, { pct: [90, 40, 0, 0, 0] }) < C.skillMatch({ pct: [90, 0, 0, 0, 0] }, { pct: [90, 40, 0, 0, 0] }),
  "falling short counts most where the past player was strong");
eq(C.skillMatch({}, { pct: [1, 1, 1, 1, 1] }), null);
// San Francisco: same type and similar percentiles, but 4 minutes a game against 13.
const odonnell = role("Big", "Rim", 13, [4, 46, 11, 40, 33]);
const tyson = C.roleScore(man("Tyson", "Big", "Rim", 4, [32, 46, 36, 32, 33]), odonnell);
ok(tyson > 0.25 && tyson < 0.35, `Tyson covers ${tyson} of O'Donnell's role`);
eq(C.roleScore(man("O'Donnell", "Big", "Rim", 26, [87, 77, 78, 48, 83]), odonnell), 1, "never over 100%");
eq(C.roleScore(man("", "Big", "Rim", 0), odonnell), 0, "no minutes, nothing covered");

const roles = [role("Guard", "Scorer"), role("Wing", "Scorer")];
const pair = [man("A", "Guard", "Scorer"), man("B", "Wing", "Scorer")];
eq(C.fillRoles(pair, roles).filled.map(p => p.name), ["A", "B"]);
eq([C.fillRoles(pair, roles).percent, C.fillRoles(pair, roles).scores], [100, [100, 100]]);
eq(C.fillRoles([], roles), { filled: [null, null], scores: [0, 0], percent: 0 });
eq(C.fillRoles([man("H", "Guard", "Scorer", 10)], [role("Guard", "Scorer", 30), role("Big", "Rim", 10)]).percent, 25, "a role counts by its minutes");
// Exact: the same as trying every assignment, whatever order players come in.
let seed = 7;
const pick = a => a[(seed = seed * 48271 % 2147483647) % a.length];
for (let t = 0; t < 60; t++) {
  const rs = Array.from({ length: 4 }, () => role(pick(C.BUCKETS), pick(["Scorer", "Rim", "Role"]), pick([10, 20, 30])));
  const ps = Array.from({ length: 5 }, (_, i) => man("p" + i, pick(C.BUCKETS), pick(["Scorer", "Rim"]), pick([5, 15, 30])));
  const brute = (i, used) => i === rs.length ? 0 : Math.max(brute(i + 1, used), ...ps.map((p, k) =>
    used.has(k) ? 0 : C.roleScore(p, rs[i]) * rs[i].minutes + brute(i + 1, new Set([...used, k]))));
  const res = C.fillRoles(ps, rs), total = rs.reduce((s, r) => s + r.minutes, 0);
  ok(Math.abs(res.percent - 100 * brute(0, new Set()) / total) <= 0.5 + 1e-9, "best assignment");
  eq(C.fillRoles([...ps].reverse(), rs).percent, res.percent, "player order doesn't matter");
}

// Suggestions: nobody twice, and only players who'd cover more than whoever is there now.
const pool = Array.from({ length: 8 }, (_, i) => ({ ...man("s" + i, "Big", "Rim"), fit: 10 * i, overall: 50 }));
const [one, two] = C.suggestFor([role("Big", "Rim"), role("Big", "Rim")], pool);
eq(one.map(p => p.name), ["s7", "s6", "s5"]);
eq(two.map(p => p.name), ["s4", "s3", "s2"]);
eq(C.suggestFor([{ ...role("Big", "Rim", 40), have: 0.55 }], pool), [[]], "20 of 40 minutes is no improvement on 55%");

// Shortlist: one place each, best match first, spread over identical roles, unknown types aside.
const listed = (name, bucket, family, fit = 50, hasType = true) => ({ ...man(name, bucket, family), fit, overall: 50, hasType });
const places = r => [r.byRole.map(l => l.map(p => p.name)), r.other.map(p => p.name)];
eq(places(C.placeShortlist([role("Big", "Rim"), role("Big", "Rim"), role("Forward", "Rim")],
  [listed("lo", "Big", "Rim", 20), listed("hi", "Big", "Rim", 90), listed("f", "Forward", "Rim"), listed("g", "Guard", "Rim"), listed("new", "Big", "Role", null, false)])),
  [[["hi"], ["lo"], ["f"]], ["g", "new"]]);
eq(places(C.placeShortlist([], [listed("a", "Big", "Rim")])), [[], ["a"]], "nothing open");

// Top eights to aim for.
const t8 = [2024, 2025, 2026].map(s => ({ s, t: "X", e: [] })), lb = [{ s: 2023, t: "Y", e: [] }];
eq(C.blueprints({ t8, bp: [2026, 2024] }).map(q => q.s), [2026, 2024]);
eq(C.blueprints({ t8, bp: [2026], lb }).map(q => [q.t, !!q.own]), [["X", true], ["Y", false]]);
eq(C.blueprints({ t8: [], bp: [], lb }).length, 1);

// "Got better at": turnovers and fouls improve by going down.
eq(C.clearGains({ s: [[0, 3, 10, 8, 50, 55, []], [6, 3, 10, 8, 20, 16, []], [6, 3, 10, 8, 16, 20, []], [1, 1, 10, 8, 50, 60, []], [2, 5, 10, 5, 30, 40, []]] })
  .map(r => [r[0], r[4]]), [[0, 50], [6, 20]]);

console.log(`coach fit: ${n} checks passed`);
