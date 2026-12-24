// Tests for src/lib/traitFilters.js. Run: node scripts/test-trait-filters.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  TAG_CATEGORIES, traitFieldsFromRow, tagOptions, archetypeOptions, matchesTags, matchesArchetypes,
} from "../src/lib/traitFilters.js";

// The tag list must match the pipeline's rules, in order and by category.
const py = readFileSync(new URL("../player_tags.py", import.meta.url), "utf8");
const rules = [...py.matchAll(/^ {4}\("([^"]+)", "([^"]+)",/gm)].map(m => [m[2], m[1]]);
assert.equal(rules.length, 31);
assert.deepEqual(TAG_CATEGORIES.flatMap(([c, tags]) => tags.map(t => [c, t])), rules);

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
