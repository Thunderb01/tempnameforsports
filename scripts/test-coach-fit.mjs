// Tests for src/lib/coachFit.js. Run: node scripts/test-coach-fit.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as C from "../src/lib/coachFit.js";
import { STYLE_TRAITS } from "../src/lib/playerMatch.js";
import { isCommitted } from "../src/lib/playerStatus.js";

let n = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const ok = (v, m) => { assert.ok(v, m); n++; };

// Rows refer to these lists by position, so both sides have to agree.
const py = readFileSync(new URL("../coach_profiles.py", import.meta.url), "utf8");
const strings = s => [...s.matchAll(/"([^"]+)"/g)].map(m => m[1]);
const block = re => strings(py.match(re)[1]);
eq(block(/^BUCKETS = \[(.*?)\]/ms), C.BUCKETS, "BUCKETS");
eq(block(/^FAMILIES = \[(.*?)\]/ms), C.FAMILIES, "FAMILIES");
eq(JSON.parse(py.match(/^STYLE = (\[.*?\])$/m)[1]), STYLE_TRAITS.map(t => t.key), "STYLE");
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
eq(read.proj, null, "rows saved before the projection existed");
const projected = C.fitFor({ fit: { "86ab6e5884": [90, 0, 1, 0, 70, 28, 80, 60, 50, 40, 30, 3.1] } }, id);
eq([projected.proj, projected.pct.length], [3.1, 5]);
eq(C.fitFor(profile, "aaaaaaaa-aa00").fit, null, "unknown fit stays unknown");
eq(C.fitFor(profile, "missing"), null);
eq(C.fitFor(null, id), null, "no profile");

// Style fit moves a price 8% at most, and only with a record at the position.
eq(C.fitPct(profile, read), 5.8);
eq(C.fitPct(profile, { fit: null, bucket: "Guard" }), 0);
eq(C.fitPct(profile, { fit: 90, bucket: "Big" }), 0, "no record at the position");

// Program Value: all together, a level's players are worth what the market pays for them.
{
  const level = Array.from({ length: 101 }, (_, i) => ({ tier: "MM", proj: i / 10 - 5, minutes: 20, price: 1000 * (i + 1) }));
  const { MM, HM } = C.impactPrices([...level, { tier: "HM", proj: 5, minutes: 30, price: 1e6 }, { tier: "MM", proj: null, minutes: 20, price: 9e9 }]);
  eq(HM, undefined, "too few players to price a level");
  eq([MM.bench, MM.floor], [-4.5, 4000]);
  const total = f => Math.round(level.reduce((t, p) => t + f(p), 0));
  eq(total(p => Math.max(0, p.proj - MM.bench) * p.minutes * MM.rate), total(p => p.price));
  const at = o => C.valueToProgram({ proj: 1, minutes: 20, level: { bench: -2, rate: 5000 }, ...o }).value;
  eq(at(), 300_000, "3 points x 20 minutes x $5,000");
  eq([at({ minutes: 10 }), at({ fit: 8 }), at({ scale: 0.5 }), at({ cap: 200_000 })], [150_000, 324_000, 150_000, 200_000]);
  const level2 = { bench: -2, rate: 5000, floor: 30_000 };
  eq(at({ proj: -3, level: level2 }), 30_000, "a deep-bench player still costs something");
  eq(at({ proj: -3, level: level2, scale: 0.5 }), 15_000, "a smaller budget pays them less");
  eq(at({ level: level2 }), 300_000, "the floor changes nobody above it");
  eq([C.valueToProgram({ proj: null, minutes: 20, level: MM }), C.valueToProgram({ proj: 1, minutes: 20 })], [null, null], "unknown, never 0");
}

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
near(C.roleMatch(man("", "Wing", "Scorer"), role("Guard", "Scorer")), 0.5, "one position away");
eq(C.roleMatch(man("", "Forward", "Scorer"), role("Guard", "Scorer")), 0, "two positions away");
// How they play: style stats and type. Different counts against a player in either direction.
{
  const styled = (family, v, bucket = "Guard") => ({ bucket, family, style: Array(11).fill(v) });
  const m = (a, b) => C.styleMatch(a, b);
  near(m(styled("Rim", 50), styled("Rim", 50)), 1);
  near(m(styled("Scorer", 50), styled("Rim", 50)), 0.6, "wrong type");
  near(m(styled("Rim", 50), styled("Role", 50)), 1, "a Role spot takes any type");
  near(m(styled("Rim", 95), styled("Rim", 50)), m(styled("Rim", 5), styled("Rim", 50)), "more is as different as less");
  near(m(styled("Rim", 95), styled("Rim", 50)), 0.4, "type alone when nothing else is alike");
  eq([m(styled("Rim", 50, "Big"), styled("Rim", 50)), m({ bucket: "Guard", family: "Rim" }, styled("Rim", 50)), m({ bucket: "Guard", family: "Shooter" }, styled("Rim", 50))], [0, 1, 0],
    "two positions away; no style stats leaves the type");
  const mackay = { ...styled("Connector", 50), style: [50, 50, 90, 50, 20, 50, 50, 50, 50, 50, 10] };
  eq(C.styleDifferences(mackay, styled("Rim", 50)), ["higher three-point volume", "shorter", "lower share of shots at the rim"]);
}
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

// Placing by hand: moves swap, and a lineup scores the same however it was made.
eq(C.placeIn(["a", "b", null], 0, "b"), ["b", "a", null], "two players swap");
eq(C.placeIn(["a", "b", null], 0, "c"), ["c", "b", null], "a new player replaces");
eq(C.placeIn(["a", "b", null], 2, "a"), [null, "b", "a"], "moving to an open role leaves a gap");
eq(C.placeIn(["a", "b", null], 1, null), ["a", null, null]);
eq(C.placeIn(["a", "b", null], 1, "b"), ["a", "b", null]);
const auto = C.fillRoles(pair, roles);
eq(C.scoreLineup(auto.filled, roles), auto, "same score as filling automatically");
eq(C.scoreLineup([null, null], roles), { filled: [null, null], scores: [0, 0], percent: 0 });

// Who to look at for a role.
const pool = Array.from({ length: 4 }, (_, i) => ({ ...man("s" + i, "Big", "Rim"), fit: 10 * i, overall: 50 }));
pool.push({ ...man("shooter", "Big", "Shooter"), fit: 99, overall: 50 }, { ...man("forward", "Forward", "Rim"), fit: 99, overall: 50 }, { ...man("guard", "Guard", "Rim"), fit: 99, overall: 99 });
eq(C.playersForRole(role("Big", "Rim"), pool).map(p => p.name).sort(), ["forward", "s0", "s1", "s2", "s3", "shooter"], "nearby positions, never two away");
eq(C.playersForRole(role("Big", "Rim"), pool, true).length, 7, "unless the coach asked for that archetype");

// How good a player is next to whoever held the role.
eq([C.stepDown("HM", "MM"), C.stepDown("MM", "MM"), C.stepDown("LM", "HM")], [-1.6, 0, 0], "only moving down costs impact");
eq([C.prodStepDown("HM", "MM"), C.prodStepDown("LM", "HM")], [-0.2, 0]);
eq([C.roleProd({ prod: 1.5, here: 0.4 }), C.roleProd({ prod: 1.5, here: null }), C.roleProd({ prod: 0 }), C.roleProd({})], [0.4, 1.5, 0, null], "read at the coach's level");
const same = prod => ({ ...man(`p${prod}`, "Big", "Rim", 20, [50, 50, 50, 50, 50]), fit: 50, prod });
eq(C.playersForRole(role("Big", "Rim", 20, [50, 50, 50, 50, 50]), [same(-1), same(5), same(2)]).map(p => p.prod), [5, 2, -1], "equal in the role: the better player first");

// One production score, as a % of the player who held the role: 45 for being as good, 40 for playing the same way, 15 for the job.
{
  const style = Array(11).fill(50);
  const job = { ...role("Big", "Rim", 20, [80, 80, 80, 80, 80]), was: "X", prod: 1, style };
  const at = (minutes, prod, more) => ({ ...man("m", "Big", "Rim", minutes, [80, 80, 80, 80, 80]), id: "m", prod, style, ...more });
  const s = p => C.productionScore(p, job), parts = p => [s(p).score, s(p).level, s(p).style, s(p).fits];
  eq(parts(at(20, 1)), [100, 45, 40, 15], "as good, the same style and the same job is all of it");
  eq(s(at(14, 1)).score, 100, "70% of the job is enough");
  eq([s(at(7, 1)).fits, s(at(20, 0)).level, s(at(20, -1)).level, s(at(20, -4)).level], [8, 23, 0, 0]);
  eq([s(at(20, 1.5)).score, s(at(20, 9)).score], [111, 120], "better scores more, up to 120");
  const unlike = { family: "Shooter", style: style.map((_, i) => (i % 2 ? 95 : 5)) };
  eq(parts(at(20, 1, unlike)), [60, 45, 0, 15], "as good but nothing alike");
  ok(s(at(20, 2, unlike)).score < s(at(20, 0.3)).score, "a much better player who plays nothing like him doesn't pass one who does");
  eq([s(at(20, null)).score, s(at(20, null)).level, s(at(20, null)).gap], [55, 0, null], "too few minutes to judge");
  eq([C.productionScore(at(20, 1), { ...job, prod: null }).score, C.productionScore(at(20, 1), { ...job, prod: null }).level], [100, null], "production unknown: the other two alone");
  eq(C.productionScore(at(20, -2), { ...job, id: "m" }).score, 100, "in their own spot");
  eq([C.asGood(at(5, 1), job), C.asGood(at(20, 0.9), job), C.asGood(at(20, null), job)], [true, false, false]);
  for (const p of [at(5, -3), at(9, 1), at(18, 7)]) eq(s(p).fits + s(p).style + s(p).level, s(p).score, "the parts add up");
  const guard = { ...man("g", "Guard", "Rim", 30, [99, 99, 99, 99, 99]), prod: 3 };
  eq(C.fillProduction([guard], [job]).filled, [null], "never fills a role two positions away by itself");
  // Wanting another archetype in the spot changes who fits, not the minutes or the production to match.
  const open = { ...job, wants: [{ key: "Guard: Lead Creator", bucket: "Guard", family: "Rim" }, { key: "Wing: Slashing Wing", bucket: "Wing", family: "Rim" }] };
  eq([C.productionScore(guard, job).covers, C.productionScore(guard, open).style, C.productionScore(guard, open).fits], [0, 40, 15]);
  eq(C.productionScore({ ...guard, minutes: 7 }, open).fits, 8);
  eq(C.productionScore(guard, open).level, C.productionScore(guard, job).level);
  eq([C.roleName(open), C.roleName(job)], ["Lead Creator or Slashing Wing", "Interior scoring big"]);
  eq(C.fillProduction([guard], [open]).filled, [guard]);
  const lineup = C.fillProduction([at(20, 0)], [job]);
  eq([lineup.percent, C.scoreProduction(lineup.filled, [job])], [78, lineup]);
  const small = { ...role("Guard", "Rim", 20, [80, 80, 80, 80, 80]), was: "Y", prod: 0 };
  eq([C.shareOf([at(20, 1), null], [job, small]), C.shareOf([guard, at(20, 1)], [job, small])], [50, 110], "half a team is half of it; players find the job they do best");
}

// Whole teams.
const teamFit = {}, teamBoard = [];
for (const [t, base] of [["A", 4], ["B", 0]]) for (let i = 0; i < 9; i++) {
  const key = `${t === "A" ? "a" : "b"}${i}`.padEnd(10, "0");
  teamFit[key] = [50, i % 4, 7, 0, 50, 30 - 2 * i, 60, 60, 60, 60, 60, base];
  teamBoard.push({ id: key, name: `${t}${i}`, team: t, conf: "WCC" });
}
const [best, other] = C.currentTeams([...teamBoard].reverse(), { fit: teamFit });
eq([best.team, best.players.length, best.players[0].name, best.players[0].bpm], ["A", 8, "A0", 4], "best first, eight most used");
near(best.strength, 4.65 * 4 - 2.34); eq(best.skills.map(Math.round), [60, 60, 60, 60, 60]);
eq([C.rankAmong(100, [best, other]), C.rankAmong(5, [best, other]), C.rankAmong(-100, [best, other])], [1, 2, 3]);
eq(C.benchLevel([best, other]), 4); eq(C.benchLevel([]), 0);
const two = [{ minutes: 30 }, { minutes: 10 }];
near(C.lineupTeam([{ proj: 4, pct: [80, 80, 80, 80, 80] }, null], two, 0).strength, 4.65 * 3 - 2.34, "an open role counts as a bench player");
eq(C.lineupTeam([{ proj: 4, pct: [80, 80, 80, 80, 80] }, null], two, 0).skills[0], 80, "and leaves the skills alone");
const eight = { m: 12.5, e: [["Old", "Big", "Rim", "", 30, [90, 90, 90, 90, 90], [], 6.5], ["Older", "Big", "Rim", "", 10, [50, 50, 50, 50, 50], []]] };
const before = C.pastTeam(eight);
eq([before.strength, before.skills[0], before.players[0].bpm, before.players[1].bpm], [12.5, 80, 6.5, null]);
const pairs = C.pairUp([{ ...best.players[1] }, { ...best.players[3], id: "new" }], [best.players[1], best.players[3], best.players[0]]);
eq(pairs.map(x => x.you?.id ?? null), [best.players[1].id, "new", null], "the same player stays beside themselves");

// Typical prices: five starters and three off the bench per team; deeper players and blanks don't count.
const paid = team => Array.from({ length: 10 }, (_, i) => ({ team, minutes: 36 - 3 * i, price: 1_000_000 - 100_000 * i }));
eq(C.typicalPrices([...paid("A").reverse(), { team: "A", minutes: 40, price: 0 }]), { starter: 900_000, bench: 400_000 });
eq(C.typicalPrices([...paid("A"), ...paid("B")]), { starter: 900_000, bench: 400_000 }, "ranked within each team");
eq(C.typicalPrices([]), { starter: null, bench: null });

// Top eights to aim for.
const t8 = [2024, 2025, 2026].map(s => ({ s, t: "X", e: [] })), lb = [{ s: 2023, t: "Y", e: [] }];
eq(C.blueprints({ t8, bp: [2026, 2024] }).map(q => q.s), [2026, 2024]);
eq(C.blueprints({ t8, bp: [2026], lb }).map(q => [q.t, !!q.own]), [["X", true], ["Y", false]]);
eq(C.blueprints({ t8: [], bp: [], lb }).length, 1);

// "Got better at": turnovers and fouls improve by going down.
eq(C.clearGains({ s: [[0, 3, 10, 8, 50, 55, []], [6, 3, 10, 8, 20, 16, []], [6, 3, 10, 8, 16, 20, []], [1, 1, 10, 8, 50, 60, []], [2, 5, 10, 5, 30, 40, []]] })
  .map(r => [r[0], r[4]]), [[0, 50], [6, 20]]);
// An average that fell can still beat expected; it's said separately, never as "got better at".
eq(C.heldUp({ s: [[0, 2, 18, 12, 58.7, 58.1, []], [6, 3, 10, 8, 16, 20, []], [1, 3, 10, 8, 50, 60, []], [2, 1, 10, 8, 40, 30, []]] }).map(r => r[0]), [0, 6]);
eq([C.againstExpected(0, 58.1, 57), C.againstExpected(6, 16.3, 15.3), C.againstExpected(0, 57.01, 57.04), C.againstExpected(0, 58, undefined)], [1, -1, 0, 0]);
eq([C.skillValue(0, 58.1), C.skillValue(3, 4.64), C.skillValue(0, undefined)], ["58.1%", "4.6", "–"]);

// Rebuilding today's roster: everyone keeps his own spot, and only a leaver's opens.
{
  const man = (id, bucket, minutes, proj, v = 60) => ({ id, name: `P ${id}`, bucket, family: "Scorer", minutes, proj, pct: [v, v, v, v, v] });
  const team = [man("a", "Guard", 34, 3, 90), man("b", "Guard", 30, 1), man("c", "Wing", 28, 0), man("d", "Big", 25, 2), man("e", "Forward", 20, -1),
    man("f", "Guard", 15, -2, 40), man("g", "Wing", 12, -2), man("h", "Big", 10, -3), man("i", "Guard", 5, -4, 20), man("j", "Guard", 0, null)];
  const roles = C.todaysRoles([...team].reverse());
  eq(roles.map(r => r.id).join(""), "abcdefgh", "top eight by minutes");
  eq([C.keepSpots(team, roles).filled.map(p => p.id).join(""), C.keepSpots(team, roles).percent], ["abcdefgh", 100]);
  const left = C.keepSpots(team.filter(p => p.id !== "a"), roles);
  eq(left.filled.map(p => p.id).join(""), "ibcdefgh", "nobody else moves when one leaves");
  ok(left.percent < 100);
  eq(C.todaysRoles(team, ["b", "a", "c"]).map(r => r.id).join(""), "bac", "a saved order holds");
  eq(C.todaysRoles(team, ["b", "gone"]).length, 8, "until someone in it has left");
  const s = (t, y, m = 1) => ({ t, s: y, m });
  eq(C.teamSeasons({ team: "X", t8: [s("X", 2024), s("Y", 2026), s("X", 2020)], ty: [s("X", 2026), s("X", 2025), s("X", 2023), s("X", 2022, null)] })
    .map(q => q.s), [2026, 2025, 2024, 2023, 2020]);
  eq(C.teamSeasons({ team: "X", t8: [] }), [], "a profile saved before the school's seasons were");
}

eq([["transferring", "committed"], [null, "committed"], ["transferring", "uncommitted"]].map(([player_status, transfer_status]) => isCommitted({ player_status, transfer_status })),
  [true, false, false], "last summer's commitment doesn't count");

// Player Finder: a past season scored like a Sandbox role.
{
  const { readFileSync } = await import("node:fs");
  const data = JSON.parse(readFileSync(new URL("../src/data/finderProduction.json", import.meta.url)));
  ok(Object.values(data.families).every(f => C.FAMILIES.includes(f)), "families are the ones the profiles use");
  for (const y of Object.keys(data.seasons)) ok(data.seasons[y].length === 4 && data.seasons[y][1] > 0 && data.seasons[y][3] > 0, `season ${y}`);
  const avg = { seasons: { 2020: [77, 8, 0, 4] }, families: data.families, usual: { Guard: { HM: 0.5, MM: 0 } } };
  const row = { season: 2020, name: "Geo Baker", group: "guard", base: "Floor General", from: "HM", pct: [80, 50, 50, 50, 90], minutes: 34, ovr: 85, bpm: 4 };
  const at = C.pastRole(row, "HM", avg);
  eq([at.was, at.bucket, at.family, at.prod, at.here], ["Geo Baker", "Guard", "Playmaker", 1, null], "one sd above average in both");
  eq([C.pastRole(row, "MM", avg).here, C.roleProd(C.pastRole(row, "MM", avg))], [0.5, 0.5], "read at the coach's level");
  eq([C.pastRole({ ...row, bpm: null }, "MM", avg).prod, C.pastRole({ ...row, season: 1999 }, "MM", avg).here], [null, null], "unknown stays unknown");
  const twin = { id: "t", bucket: "Guard", family: "Playmaker", minutes: 34, pct: row.pct, prod: 1 };
  eq(C.productionScore(twin, at).score, 100);
  const file = ["Geo Baker", "Guard", "Playmaker", "Floor General", 34, row.pct, [], 4, 87, 1.2];
  const p = { t8: [{ t: "Rutgers", s: 2020, e: [file] }], ty: [{ t: "Rutgers", s: 2021, e: [file] }] };
  const styled = C.pastRole({ ...row, style: [1, 2] }, "HM", avg);
  eq([styled.style, C.rolesOf({ e: [[...file, null, [3, 4]]] })[0].style, C.rolesOf({ e: [file] })[0].style], [[1, 2], [3, 4], null], "style carried through; older profiles have none");
  eq(C.roleOnFile(p, { name: "Geo Baker", team: "Rutgers", season: 2021 }).prod, 1.2, "the Sandbox's own row wins");
  eq([C.roleOnFile(p, { name: "Geo Baker", team: "Rutgers", season: 2019 }), C.roleOnFile(p, { name: "X", team: "Rutgers", season: 2020 })], [null, null]);
}

// Why a player is worth what they are: the coach's record with that type.
{
  const type = (perf, ...names) => ({ b: "Wing", f: "Rim", n: 9, perf, ex: names.map(x => [x, 2024]) });
  const p = types => ({ coach: "Pat Coach", yrs: 7, jobs: [{ r: "Assistant" }, { r: "Head coach" }], thin: false, types });
  const w = { name: "New", bucket: "Wing", family: "Rim", fit: 90 };
  eq(C.styleHistory(p([type(6, "New", "A", "B", "C", "D")]), w), { coach: "Pat Coach", seasons: 7, jobs: ["Head coach", "Assistant"], thin: false, fit: 90, done: 1, names: ["A", "B", "C"] });
  eq([C.styleHistory(p([type(-6, "A")]), w).done, C.styleHistory(p([type(2, "A")]), w).done, C.styleHistory(p([]), w).names], [-1, 0, []]);
  eq(C.styleHistory({ ...p([]), yrs: undefined, jobs: [{ a: 2020, b: 2022 }, { a: 2022, b: 2024 }] }, w).seasons, 5, "profiles saved before the count was");
  near(C.pointsAdded({ above: 4, minutes: 20 }), 1.4);
}

console.log(`coach fit: ${n} checks passed`);
