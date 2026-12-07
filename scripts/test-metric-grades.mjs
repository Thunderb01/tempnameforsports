// Tests for src/lib/metricGrades.js — percentile-within-position letter grades.
// Run: node scripts/test-metric-grades.mjs (also part of `npm run build`).
import {
  buildGradeIndex, percentileOf, metricGrade, graderFor, MIN_PEER_POOL, GRADED_METRICS,
  qualifiedPeers, QUALIFIED_MIN_PCT,
} from "../src/lib/metricGrades.js";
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

console.log("\n── qualified peers (Min_per >= 20) ──");
const mp = r => r.min_pct;
check("threshold matches pipeline", QUALIFIED_MIN_PCT, 20);
check("filters below 20, keeps 20 exactly",
  qualifiedPeers([{ min_pct: 19.9 }, { min_pct: 20 }, { min_pct: 55 }], mp).map(mp), [20, 55]);
check("missing minutes excluded when others have it",
  qualifiedPeers([{ min_pct: null }, { min_pct: 40 }, {}], mp).map(mp), [40]);
check("no minutes data anywhere → pool left whole",
  qualifiedPeers([{ min_pct: null }, {}, { min_pct: "" }], mp).length, 3);
check("null rows dropped", qualifiedPeers([null, { min_pct: 30 }], mp).length, 1);

// The distortion this fixes: 100 regulars spread 20..80 plus 300 bench
// players shrunk to ~50. A regular at 55 is only a bit above average among
// regulars, but outranks the whole bench pile when the bench counts.
const regulars = Array.from({ length: 100 }, (_, i) => ({ positions: ["PG"], min_pct: 60, sei: 20 + i * 0.6 }));
const bench = Array.from({ length: 300 }, (_, i) => ({ positions: ["PG"], min_pct: 8, sei: 49 + (i % 3) }));
const everyone = buildGradeIndex([...regulars, ...bench]);
const qualified = buildGradeIndex(qualifiedPeers([...regulars, ...bench], mp));
check("with bench in pool, 55 is inflated", metricGrade(everyone, "Guard", "sei", 55).label, "A-");
check("against regulars only, 55 is middling", metricGrade(qualified, "Guard", "sei", 55).label, "C");
check("with bench in pool, 45 is deflated", metricGrade(everyone, "Guard", "sei", 45).label, "F");
check("against regulars only, 45 is a C-", metricGrade(qualified, "Guard", "sei", 45).label, "C-");

console.log(failures ? `\n${failures} FAILED` : "\nAll metric-grade tests passed.");
process.exit(failures ? 1 : 0);
