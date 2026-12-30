import assert from "node:assert/strict";
import RULES from "../data/archetype_rules.json" with { type: "json" };
import { archetypeFromRow, archetypeReasonFields, archetypeWhy, splitArchetype } from "../src/lib/archetypeDisplay.js";

let n = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };

eq(splitArchetype("Elite Lead Creator"), { elite: true, base: "Lead Creator", level: "elite" });
eq(splitArchetype("Superstar Hub Big").level, "star");
eq(splitArchetype("All-Around Star Wing").level, "star");
eq(splitArchetype("Role Wing").level, "role");
eq(splitArchetype("Glue Guy").level, "regular");
eq(splitArchetype(null).base, "");

eq(archetypeFromRow({ archetype_base: "Lead Creator", archetype_elite: true }), "Elite Lead Creator");
eq(archetypeFromRow({ archetype_base: "Glue Guy", archetype_elite: false }), "Glue Guy");
eq(archetypeFromRow({ archetype: "Role Wing", archetype_base: "Glue Guy" }), "Role Wing");
eq(archetypeFromRow({}), null);

const row = (archetype, archetype_group, archetype_inputs) => [{ archetype, archetype_group, archetype_inputs }];
eq(archetypeWhy("Elite Lead Creator", row("Elite Lead Creator", "guard", { cdi: 96.2, sei: 95.9, shot_difficulty: 80, usg: 26.3 })),
  "Playmaking 96th  ·  Scoring efficiency 96th  ·  26% usage");
eq(archetypeWhy("Table Setter", row("Table Setter", "guard", { cdi: 71, ast_to: 2.4, usg: 17 })),
  "Playmaking 71st  ·  2.4 AST/TO  ·  17% usage");
eq(archetypeWhy("Off-Ball Shooter", row("Off-Ball Shooter", "wing", { off_ball_shooter: 1, three_pct: 0.42, tpa_pg: 7 })),
  "42% from three  ·  7.0 threes a game");
eq(archetypeReasonFields("Elite Rim Protector", "big", { sei: 91, ath: 50, ris: 99, dds: 93, cdi: 89.9, blk_40: 2.5 }), ["ris", "dds", "sei"],
  "Elite from three metrics at 90+ is explained by those");
eq(archetypeReasonFields("Elite Rim Protector", "big", { sei: 99, ath: 99, ris: 96, dds: 97, cdi: 50, blk_40: 2.5 }), ["dds", "ris", "blk_40"],
  "Elite from the archetype's own pair is explained by the pair");
eq(archetypeReasonFields("Perimeter Stopper", "guard", { dds: 90, min_pct: 60, stl_40: 1, blk_40: 0.7, drb_pct: 20 }),
  ["dds", "blk_40", "min_pct"], "the first condition actually met explains an 'any'");
eq(archetypeWhy("Hub Big", row("Hub Big", "big", { ast_rank: 99, ast_pct: 28.4, min_pct: 60, cdi: 98, ast_to: 0.9 })),
  "28% assist rate  ·  Playmaking 98th", "a rare passer is explained by the passing");
eq(archetypeReasonFields("Elite Hub Big", "big", { ast_rank: 99, ast_pct: 28, min_pct: 60, cdi: 99, ath: 98, ris: 91 }), ["ast_pct", "cdi", "ath"]);
eq(archetypeReasonFields("Hub Big", "big", { ast_rank: 80, ast_pct: 14, min_pct: 60, cdi: 75, ast_to: 1.6 }), ["cdi", "ast_to"], "the normal rule keeps its own reason");
eq(archetypeWhy("Table Setter", row("Role Guard", "guard", { cdi: 71 })), null, "another label's numbers never explain this one");
eq(archetypeWhy("Role Guard", row("Role Guard", "guard", { cdi: 71 })), null);
eq(archetypeWhy("Table Setter", null), null);
eq(archetypeReasonFields("Perimeter Stopper", "guard", { dds: 90, min_pct: 60, stl_40: 1.9, blk_40: 0.8 }, "womens"), ["dds", "blk_40", "min_pct"],
  "women's has its own steals cutoff");

// Every non-Role label in every group can be explained.
const inputs = Object.fromEntries(["sei", "ath", "ris", "dds", "cdi", "shot_difficulty", "usg", "three_pct", "tpa_pg",
  "ast_to", "blk_40", "rim_share", "rim_fg_pct", "off_ball_shooter", "orb_pct", "drb_pct", "stl_40", "min_pct"].map(k => [k, 99]));
for (const [group, rules] of Object.entries(RULES.rules)) for (const base of Object.keys(rules)) {
  if (base.startsWith("Role ")) continue;
  assert.ok(archetypeReasonFields(base, group, inputs).length, `${group}: ${base} has a reason`); n++;
}
console.log(`test-archetype-display: ${n} checks passed`);
