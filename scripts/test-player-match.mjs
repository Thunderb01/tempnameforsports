import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as M from "../src/lib/playerMatch.js";

let n = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const ok = (v, m) => { assert.ok(v, m); n++; };
const read = f => JSON.parse(readFileSync(new URL(f, import.meta.url)));

// Cutoffs: interpolation, ends, and the middle of a tie block.
const cuts = [0, 0, 0, 10, 20];           // 0th, 25th, 50th, 75th, 100th
eq(M.percentileFromCutoffs(cuts, 0), 25, "ties take the middle");
eq(M.percentileFromCutoffs(cuts, 5), 62.5, "between cutoffs");
eq(M.percentileFromCutoffs(cuts, 10), 75, "on a cutoff");
eq(M.percentileFromCutoffs(cuts, 99), 100, "above");
eq(M.percentileFromCutoffs(cuts, -1), 0, "below");
eq(M.percentileFromCutoffs(cuts, null), null, "missing stays unknown");

// Fit.
const prof = (v, group = "guard") => ({ group, minutesOk: true, raw: {}, pct: { sei: v, cdi: v, usg: v } });
eq(M.fitScore(prof(80), prof(80)), 100);
eq(M.fitScore(prof(80), prof(40)), 50);
eq(M.fitScore({ pct: {} }, prof(1)), null, "nothing shared");
eq(M.fitScore({ pct: { sei: 80, cdi: null } }, prof(80)), 100, "unknown traits are skipped, not 0");
eq(M.fitReason({ pct: { sei: 90, cdi: 80, usg: 70, height: 50 } }, { pct: { sei: 90, cdi: 79, usg: 75, height: 90 } }),
  "Closest in scoring and playmaking. Biggest gap: taller.");

// Live pool: same group only, low minutes never suggested but can be a target.
const inp = (group, v, min_pct = 50) => ({ group, min_pct, sei: v, cdi: v, ath: v, dds: v, ris: v, usg: v });
const board = ["a", "b", "c", "d"].map(id => ({ id, height: "6-4" }));
const live = M.liveProfiles(board, new Map([["a", inp("guard", 50)], ["b", inp("guard", 60)], ["c", inp("big", 50)], ["d", inp("guard", 50, 5)]]));
eq(M.closestPlayers(live.get("a"), board.filter(p => p.id !== "a"), live).map(r => r.player.id), ["b"]);
eq(M.closestPlayers(live.get("d"), board.filter(p => p.id !== "d"), live).map(r => r.player.id), ["a", "b"]);
// No archetype inputs (women's): ranked on board stats.
const w = M.liveProfiles([{ id: 1, positions: ["C"], stats: { sei: 10, usg: 20 } }, { id: 2, positions: ["C"], stats: { sei: 90, usg: 25 } }, { id: 3, positions: ["C"], stats: {} }]);
eq([w.size, w.get(1).group, w.get(1).pct.sei, w.get(2).pct.sei], [2, "big", 25, 75]);

// Eligibility.
eq(M.seasonsLeft({ year: "Senior" }, 2), 2, "stored value wins");
eq(["Senior", "RS Sr", "Graduate", "5th Year", "Junior", "So", "Freshman", null].map(year => M.seasonsLeft({ year })), [1, 1, 1, 1, 2, 3, 4, null]);
eq([M.levelAtLeast("MM+ Starter", "MM+"), M.levelAtLeast("MM Starter", "MM+"), M.levelAtLeast("HM Starter", "MM+"), M.levelAtLeast(null, "HM"), M.levelAtLeast(null, "")],
  [true, false, true, false, true]);

// The shipped files line up with the code.
const cut = read("../src/data/finderCutoffs.json");
for (const [year, groups] of Object.entries(cut)) {
  for (const g of ["guard", "wing", "forward", "big"]) ok(groups[g]?.length === M.STYLE_TRAITS.length && groups[g].every(c => c.length === 21), `${year} ${g}`);
}
const style = readFileSync(new URL("../build_finder_data.py", import.meta.url), "utf8").match(/^STYLE = (\[.*\])$/m)[1];
eq(JSON.parse(style), M.STYLE_TRAITS.map(t => t.key), "same trait order as build_finder_data.py");
const names = read("../public/finder-names.json");
ok(names.players.every(p => p.length === 5), "names file holds names, teams and seasons only");
const index = M.indexNames(names, t => t === "Villanova");
const top = M.searchNames(index, "jalen brun")[0];
eq([top.name, top.first, top.last, top.own], ["Jalen Brunson", 2016, 2018, true]);
ok(M.searchNames(index, "").every(p => p.own), "no query: own program");
eq(M.searchNames(index, "zzzq"), []);
eq(M.findPastPid(names, { name: "Jonathan Mogbo", team: "San Francisco", season: 2024 }), 77296);
eq(M.findPastPid(names, { name: "Jonathan Mogbo", team: "San Francisco", season: 2022 }), null, "not there that season");
eq(M.findPastPid(names, { name: "Nobody", team: "San Francisco", season: 2024 }), null);
eq(M.keyTraits({ pct: { sei: 90, cdi: 59, usg: 95, blk_40: null } }, 2).map(t => t.key), ["usg", "sei"]);
eq(M.seasonLabel(2010), "2009-10");
for (const [t, v] of [["", null], ["  ", null], ["750,000", 750000], ["$750k", 750000], ["1.5M", 1500000], [".5m", 500000], ["1.", 1], ["0", 0]]) eq(M.parsePrice(t), v, `price ${t}`);
for (const t of ["abc", "1.5.2", "-5", "2mk", "$k"]) ok(Number.isNaN(M.parsePrice(t)), `not a price: ${t}`);
console.log(`test-player-match: ${n} checks passed`);
