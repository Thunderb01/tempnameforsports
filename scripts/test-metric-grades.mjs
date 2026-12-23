// Tests for src/lib/metricGrades.js — percentile-within-position letter grades.
// Run: node scripts/test-metric-grades.mjs (also part of `npm run build`).
import {
  buildGradeIndex, percentileOf, metricGrade, graderFor, MIN_PEER_POOL, GRADED_METRICS,
  percentileGradeSeason, FIRST_SHRUNK_SEASON, inSeasonGradePool,
} from "../src/lib/metricGrades.js";
import { skillValue, scoringKey, scoringLabelFor } from "../src/lib/skillMetrics.js";
import { letterGrade } from "../src/lib/display.js";

let failures = 0;
function check(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  const ok = a === e;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `\n        got ${a}\n        want ${e}`}`);
}
const round = x => (x == null ? x : Math.round(x * 100) / 100);

console.log("── percentileOf ──");
check("empty pool", percentileOf([], 50), null);
check("null value", percentileOf([1, 2, 3], null), null);
check("top of 4", percentileOf([10, 20, 30, 40], 40), 87.5);
check("bottom of 4", percentileOf([10, 20, 30, 40], 10), 12.5);
check("ties share mid-rank", percentileOf([10, 20, 20, 40], 20), 50);
check("above max", percentileOf([10, 20, 30, 40], 99), 100);
check("below min", percentileOf([10, 20, 30, 40], 0), 0);
check("between values", percentileOf([10, 20, 30, 40], 25), 50);

// Reproduce the real problem: true percentiles 0..100, shrunk toward 50 with
// the pipeline's weight = mp / (mp + 0.25*max_mp). Nobody clears 90, so the
// raw-score grader never hands out an A+ and barely any A.
console.log("\n── shrunk population (mirrors shrink_toward_average) ──");
const N = 400;
const guards = [];
for (let i = 0; i < N; i++) {
  const truePct = (i / (N - 1)) * 100;
  const mp = 200 + ((i * 7919) % 800);  // spread of minutes, max 999
  const w = mp / (mp + 0.25 * 999);
  const shrunk = w * truePct + (1 - w) * 50;
  guards.push({ positions: ["PG"], sei: shrunk, ath: shrunk, ris: shrunk, dds: shrunk, cdi: shrunk });
}
const maxShrunk = Math.max(...guards.map(g => g.sei));
check("shrunk max stays below 90", maxShrunk < 90, true);
check("raw grader: zero A+ in pool", guards.filter(g => letterGrade(g.sei) === "A+").length, 0);

const idx = buildGradeIndex(guards);
check("index bucketed as Guard", Object.keys(idx), ["Guard"]);
check("all five metrics indexed", Object.keys(idx.Guard).sort(), [...GRADED_METRICS].sort());
const pctGrades = guards.map(g => metricGrade(idx, "Guard", "sei", g.sei).label);
const aPlus = pctGrades.filter(l => l === "A+").length;
check("percentile grader: ~5% A+", aPlus >= N * 0.04 && aPlus <= N * 0.06, true);
check("percentile grader: best player is A+", metricGrade(idx, "Guard", "sei", maxShrunk).label, "A+");
check("percentile grader: worst player is F",
  metricGrade(idx, "Guard", "sei", Math.min(...guards.map(g => g.sei))).label, "F");
check("pct is returned", round(metricGrade(idx, "Guard", "sei", maxShrunk).pct) > 99, true);

console.log("\n── graded in the group the metric was scored in ──");
const wingG = Array.from({ length: 30 }, (_, i) => ({ positions: ["SG", "SF"], sei: 40 + i, shot_difficulty: 40 + i }));
const stretch4 = Array.from({ length: 30 }, (_, i) => ({ positions: ["PF"], sei: 40 + i }));
const scored = buildGradeIndex([...wingG, ...stretch4]);
check("Wing G -> Wing, Stretch 4 -> Forward", Object.keys(scored).sort(), ["Forward", "Wing"]);
check("grader uses the same group", graderFor(scored, { positions: ["SG", "SF"] })("sei", 69), "A+");
check("shot metrics are graded too", graderFor(scored, { positions: ["SG", "SF"] })("shot_difficulty", 69), "A+");

console.log("\n── adjusted scoring display ──");
check("adjusted wins when present", skillValue({ sei: 70, adjusted_sei: 75 }, "sei"), 75);
check("falls back to sei", [scoringKey({ sei: 70, adjusted_sei: null }), skillValue({ sei: 70 }, "sei")], ["sei", 70]);
check("missing stays missing", skillValue(undefined, "sei"), null);
check("label follows the data", [scoringLabelFor([{ stats: { adjusted_sei: 60 } }]), scoringLabelFor([{ stats: { sei: 60 } }])], ["Adj. Scoring Efficiency", "Scoring Efficiency"]);

console.log("\n── position buckets are separate pools ──");
const bigs = Array.from({ length: 50 }, (_, i) => ({ positions: ["C"], ris: 40 + i * 0.2 })); // 40..49.8
const forwards = Array.from({ length: 50 }, (_, i) => ({ positions: ["SF", "PF"], ris: 10 + i }));
const mixed = buildGradeIndex([...bigs, ...forwards]);
check("buckets", Object.keys(mixed).sort(), ["Big", "Forward"]);
// 49.8 is the best Big (A+) but only middling among Forwards.
check("best big is A+ among bigs", metricGrade(mixed, "Big", "ris", 49.8).label, "A+");
check("same value middling among forwards", metricGrade(mixed, "Forward", "ris", 49.8).label, "B+");
check("graderFor resolves bucket from player",
  graderFor(mixed, { positions: ["C"] })("ris", 49.8), "A+");
check("graderFor: bare SF is Wing (no pool) → raw fallback",
  graderFor(mixed, { positions: ["SF"] })("ris", 49.8), letterGrade(49.8));

console.log("\n── fallbacks ──");
const tiny = buildGradeIndex(Array.from({ length: MIN_PEER_POOL - 1 }, (_, i) => ({ positions: ["PG"], sei: i })));
check("pool below MIN_PEER_POOL → raw grade", metricGrade(tiny, "Guard", "sei", 23), { label: letterGrade(23), pct: null });
check("null index → raw grade", metricGrade(null, "Guard", "sei", 72), { label: "B-", pct: null });
check("missing value → dash", metricGrade(idx, "Guard", "sei", null), { label: "—", pct: null });
check("non-numeric values skipped when indexing",
  buildGradeIndex([{ positions: ["PG"], sei: null, ath: "", ris: "NaN", dds: 5 }]).Guard, { dds: [5] });
check("valuesOf reads nested stats",
  buildGradeIndex([{ positions: ["PG"], stats: { cdi: 7 } }], { valuesOf: p => p.stats }).Guard, { cdi: [7] });

console.log("\n── percentileGradeSeason (which views get percentile grades) ──");
check("Time Machine: never", percentileGradeSeason({ archiveSeason: 2026, row: { calendar_year: 2027 } }), null);
check("Time Machine overall: never", percentileGradeSeason({ archiveSeason: 2026, overall: true }), null);
check("live current season", percentileGradeSeason({ row: { calendar_year: FIRST_SHRUNK_SEASON } }), FIRST_SHRUNK_SEASON);
check("live pre-shrinkage season: raw", percentileGradeSeason({ row: { calendar_year: 2026 } }), null);
check("live inline stats", percentileGradeSeason({ row: { calendar_year: null } }), "current");
check("live overall", percentileGradeSeason({ overall: true }), "overall");
check("no row", percentileGradeSeason({}), null);

console.log(failures ? `\n${failures} FAILED` : "\nAll metric-grade tests passed.");
console.log("── inSeasonGradePool ──");
check("live season: on-board player kept", inSeasonGradePool({ on_board: true }, 2027, 2027), true);
check("live season: departed player dropped", inSeasonGradePool({ on_board: false }, 2027, 2027), false);
check("live season: on_board missing counts as on board", inSeasonGradePool({}, 2027, 2027), true);
check("past season: departed player kept", inSeasonGradePool({ on_board: false }, 2027, 2028), true);
check("live season unknown: departed player kept (old behavior)", inSeasonGradePool({ on_board: false }, 2027, null), true);
check("no players row: dropped", inSeasonGradePool(undefined, 2027, 2027), false);
check("year as string still matches", inSeasonGradePool({ on_board: false }, "2027", 2027), false);

// The real failure: unshrunk departed rows (up to 99.9) in the live pool push
// the best on-board player (shrunk max ~89.6) out of the top grade.
{
  const onBoard = Array.from({ length: 100 }, (_, i) => ({ on_board: true, cdi: 40 + i * 0.5 }));   // 40 .. 89.5
  const departed = Array.from({ length: 40 }, (_, i) => ({ on_board: false, cdi: 60 + i }));        // 60 .. 99
  const all = [...onBoard, ...departed];
  const idx = rows => buildGradeIndex(rows, { bucketOf: () => "Guard" });
  const best = 89.5;
  const before = metricGrade(idx(all), "Guard", "cdi", best);
  const after = metricGrade(idx(all.filter(r => inSeasonGradePool(r, 2027, 2027))), "Guard", "cdi", best);
  check("best on-board player: A+ once departed rows are filtered", after.label, "A+");
  check("best on-board player: below A+ with departed rows in the pool", before.label !== "A+", true);
}

process.exit(failures ? 1 : 0);
