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
eq(Number(py.match(/^MAX_FIT_PCT = (\d+)/m)[1]), C.MAX_FIT_PCT, "MAX_FIT_PCT");
for (const f of C.FAMILIES) ok(C.FAMILY_PLURAL[f] && !C.typeName("Wing", f).includes("undefined"), `${f} has a name`);

// Reading a fit row.
const id = "86ab6e58-8412-4000-8000-000000000000";
const profile = {
  cf: { Guard: 0.9 }, past: [["Old Player", 2020, "Purdue", "Floor General", 12.1]],
  fit: { "86ab6e5884": [90, 0, 1, 0, 70, 28, 0, 9, -10], "aaaaaaaaaa": [null, 0, 7, 1, 40, 9] },
};
const read = C.fitFor(profile, id);
eq([read.fit, read.bucket, read.family, read.minutes, read.finalSeason], [90, "Guard", "Scorer", 28, false]);
eq(read.why, ["High 3-point accuracy", "Low shots at the rim"]);
eq(read.similar.name, "Old Player");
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
const role = (bucket, family) => ({ bucket, family }), man = (name, bucket, family, minutes = 20) => ({ name, bucket, family, minutes });
eq(C.roleMatch(man("", "Guard", "Scorer"), role("Guard", "Scorer")), 1);
eq(C.roleMatch(man("", "Wing", "Scorer"), role("Guard", "Scorer")), 0.75);
eq(C.roleMatch(man("", "Forward", "Scorer"), role("Guard", "Scorer")), 0, "two positions away");
eq(C.roleMatch(man("", "Guard", "Rim"), role("Guard", "Role")), 1, "a Role spot takes any type");
const roles = [role("Guard", "Scorer"), role("Wing", "Scorer")];
const pair = [man("A", "Guard", "Scorer"), man("B", "Wing", "Scorer")];
eq(C.fillRoles(pair, roles).filled.map(p => p.name), ["A", "B"]);
eq(C.fillRoles(pair, roles).percent, 100);
eq(C.fillRoles([man("W", "Wing", "Scorer"), man("F", "Forward", "Scorer")], roles).filled.map(p => p.name), ["W", "F"],
  "moves a player over when that fills both");
eq(C.fillRoles([], roles), { filled: [null, null], percent: 0 });
eq(C.fillRoles([man("X", "Guard", "Rim")], roles).percent, 0, "wrong type doesn't cover a role");
// Exact: the same as trying every assignment, whatever order players come in.
let seed = 7;
const pick = a => a[(seed = seed * 48271 % 2147483647) % a.length];
for (let t = 0; t < 60; t++) {
  const rs = Array.from({ length: 4 }, () => role(pick(C.BUCKETS), pick(["Scorer", "Rim", "Role"])));
  const ps = Array.from({ length: 5 }, (_, i) => man("p" + i, pick(C.BUCKETS), pick(["Scorer", "Rim"])));
  const brute = (i, used) => i === rs.length ? 0 : Math.max(brute(i + 1, used), ...ps.map((p, k) => {
    const m = C.roleMatch(p, rs[i]);
    return used.has(k) || m < 0.75 ? 0 : m + brute(i + 1, new Set([...used, k]));
  }));
  const res = C.fillRoles(ps, rs);
  eq(res.percent, Math.round(100 * brute(0, new Set()) / 4), "best assignment");
  eq(C.fillRoles([...ps].reverse(), rs).percent, res.percent, "player order doesn't matter");
}

// Suggestions: identical open roles don't repeat a player.
const pool = Array.from({ length: 8 }, (_, i) => ({ ...man("s" + i, "Big", "Rim"), fit: 10 * i, overall: 50 }));
const [one, two] = C.suggestFor([role("Big", "Rim"), role("Big", "Rim")], pool);
eq(one.map(p => p.name), ["s7", "s6", "s5"]);
eq(two.map(p => p.name), ["s4", "s3", "s2"]);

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
