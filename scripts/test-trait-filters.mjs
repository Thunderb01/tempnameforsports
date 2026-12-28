// Tests for src/lib/traitFilters.js. Run: node scripts/test-trait-filters.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  TAG_CATEGORIES, traitFieldsFromRow, tagOptions, archetypeOptions, matchesTags, matchesArchetypes,
} from "../src/lib/traitFilters.js";
import { TAG_INFO, splitTags } from "../src/lib/tagDisplay.js";

// The tag list must match the pipeline's rules, in order and by category.
const py = readFileSync(new URL("../player_tags.py", import.meta.url), "utf8");
const rules = [...py.matchAll(/^ {4}\("([^"]+)", "([^"]+)",/gm)].map(m => [m[2], m[1]]);
assert.equal(rules.length, 31);
assert.deepEqual(TAG_CATEGORIES.flatMap(([c, tags]) => tags.map(t => [c, t])), rules);

// Card text: every tag has an entry, and every cutoff in its rule is in the text,
// as itself, as a percentage, or as a distance from 100 (the average).
assert.deepEqual(Object.keys(TAG_INFO), rules.map(r => r[1]));
for (const [, tag, rule] of py.matchAll(/^ {4}\("([^"]+)",[^\n]*\n\s+lambda p: (.*)\),$/gm)) {
  const shown = new Set((TAG_INFO[tag].text.match(/[\d.]+/g) ?? []).map(Number));
  for (const [, n] of rule.matchAll(/[<>=] ?(\d[\d.]*)/g)) {
    const v = Number(n);
    const ok = v === 100 ? /average/.test(TAG_INFO[tag].text)
      : [v, Math.round(v * 100), Math.abs(v - 100)].some(x => shown.has(x));
    assert.ok(ok, `${tag}: cutoff ${n} in player_tags.py isn't in its card text`);
  }
}
const names = list => list.map(x => x.tag);
const split = splitTags(["Non-Passer", "Elite Shooter", "Disruptive Defender", "Elite Disruptor", "Brand New Tag"]);
assert.deepEqual(names(split.strengths), ["Elite Shooter", "Elite Disruptor", "Brand New Tag"]);
assert.deepEqual(names(split.limitations), ["Non-Passer"]);
assert.deepEqual(names(splitTags(["Disruptive Defender"]).strengths), ["Disruptive Defender"]);
assert.deepEqual(splitTags(null), { strengths: [], limitations: [] });

const row = (tags, base, group, elite = false) =>
  traitFieldsFromRow({ tags, archetype_base: base, archetype_group: group, archetype_elite: elite });
const a = row(["Rim Protector", "Shooter"], "Volume Shooter", "big");
const b = row(["Shooter", "Brand New Tag"], "Volume Shooter", "guard", true);
const c = row([], "Role Guard", "guard");
const d = row(null, "Table Setter", "guard");
const none = traitFieldsFromRow({});
const all = [a, b, c, d, none];

assert.deepEqual(tagOptions(all).map(o => [o.group, o.value]),
  [["Shooting/Scoring", "Shooter"], ["Rim/Interior", "Rim Protector"], ["Other", "Brand New Tag"]]);
assert.deepEqual(archetypeOptions(all).map(o => o.value),
  ["Guard: Table Setter", "Guard: Volume Shooter", "Guard: Role Guard", "Big: Volume Shooter"]);
assert.deepEqual([tagOptions([none]), archetypeOptions([none])], [[], []]); // filters hide

const pick = f => all.filter(f);
assert.deepEqual(pick(p => matchesTags(p, [])), all);
assert.deepEqual(pick(p => matchesTags(p, ["Shooter", "Rim Protector"])), [a]);
assert.deepEqual(pick(p => matchesTags(p, ["Brand New Tag", "Rim Protector"], "any")), [a, b]);
assert.deepEqual(pick(p => matchesArchetypes(p, [])), all);
assert.deepEqual(pick(p => matchesArchetypes(p, ["Guard: Volume Shooter"])), [b]);
assert.deepEqual(pick(p => matchesArchetypes(p, ["Guard: Volume Shooter", "Big: Volume Shooter"])), [a, b]);
assert.deepEqual(pick(p => matchesArchetypes(p, [], true)), [b]);

console.log("trait filters: all passed");
