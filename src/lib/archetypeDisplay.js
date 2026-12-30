// How a stored archetype label is shown: which part is "Elite", how loud it
// should be, and the short "why" line on the player card.
// Color shows the LEVEL, never the archetype: there are too many archetypes for
// one color each, and green/blue/amber/red already mean grades.
import RULES from "../../data/archetype_rules.json" with { type: "json" };

export const ELITE_COLOR = "#c4b5fd";

/** "Elite Lead Creator" -> { elite: true, base: "Lead Creator", level: "elite" } */
export function splitArchetype(label) {
  const elite = /^Elite /.test(label ?? "");
  const base = (label ?? "").replace(/^Elite /, "");
  const level = elite ? "elite"
    : RULES.stars.includes(base) ? "star"
    : /^Role /.test(base) ? "role" : "regular";
  return { elite, base, level };
}

/** A view row's full label. vw_players has no `archetype` column, only the
 *  base name and the elite flag; archive rows carry the label itself. */
export function archetypeFromRow(row) {
  if (row?.archetype) return row.archetype;
  if (!row?.archetype_base) return null;
  return row.archetype_elite ? `Elite ${row.archetype_base}` : row.archetype_base;
}

const OPS = { ">=": (v, c) => v >= c, ">": (v, c) => v > c, "<=": (v, c) => v <= c, "<": (v, c) => v < c };
const STAR_COMPOSITES = ["sei", "ath", "ris", "dds", "cdi"];

function ordinal(v) {
  const n = Math.min(99, Math.max(1, Math.round(v)));
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? "th" : { 1: "st", 2: "nd", 3: "rd" }[n % 10] ?? "th";
  return `${n}${suffix}`;
}
const pct = v => `${Math.round(v)}%`;
const share = v => `${Math.round(v * 100)}%`;

// Composites are ranks within position (assign_archetypes.py), hence "96th".
const FORMAT = {
  sei:             v => `Scoring efficiency ${ordinal(v)}`,
  ath:             v => `Athleticism ${ordinal(v)}`,
  ris:             v => `Rim impact ${ordinal(v)}`,
  dds:             v => `Defense ${ordinal(v)}`,
  cdi:             v => `Playmaking ${ordinal(v)}`,
  shot_difficulty: v => `Shot difficulty ${ordinal(v)}`,
  usg:        v => `${pct(v)} usage`,
  three_pct:  v => `${share(v)} from three`,
  tpa_pg:     v => `${v.toFixed(1)} threes a game`,
  ast_to:     v => `${v.toFixed(1)} AST/TO`,
  blk_40:     v => `${v.toFixed(1)} blocks per 40`,
  stl_40:     v => `${v.toFixed(1)} steals per 40`,
  orb_pct:    v => `${pct(v)} offensive rebound rate`,
  drb_pct:    v => `${pct(v)} defensive rebound rate`,
  rim_share:  v => `${share(v)} of shots at the rim`,
  rim_fg_pct: v => `${share(v)} shooting at the rim`,
  min_pct:    v => `${pct(v)} of minutes`,
  ast_pct:    v => `${pct(v)} assist rate`,
};
const LAST = ["usg", "min_pct"]; // context, not the reason itself

/** The inputs behind a label, most telling first. Women's has its own cutoffs. */
export function archetypeReasonFields(label, group, inputs, sport = "mens") {
  const { elite, base } = splitArchetype(label);
  const normal = (sport === "womens" ? RULES.womensRules : RULES.rules)[group]?.[base];
  if (!normal?.length || !inputs) return [];
  const num = f => (typeof inputs[f] === "number" ? inputs[f] : null);

  // A top-5% passer got the label for that alone, so say so first.
  const shortcut = RULES.shortcuts[group]?.[base];
  const rarePasser = shortcut?.every(([f, o, c]) => num(f) != null && OPS[o](num(f), c));
  const conds = rarePasser ? [] : normal;

  // Elite comes from the archetype's own pair at 95+, else from three or more
  // metrics at 90+: then those are the reason, best first.
  const pair = RULES.elite[base] ?? [];
  const at90 = STAR_COMPOSITES.filter(f => num(f) >= 90).sort((a, b) => num(b) - num(a));
  const fields = rarePasser ? ["ast_pct", "cdi"] : [];
  fields.push(...(!elite ? [] : at90.length >= 3 && !pair.every(f => num(f) >= 95) ? at90 : pair));
  for (const [field, op, cut] of conds) {
    if (field === "count95" || field === "count90") {
      const bar = field === "count95" ? 95 : 90;
      fields.push(...STAR_COMPOSITES.filter(f => num(f) >= bar).sort((a, b) => num(b) - num(a)));
    } else if (field === "off_ball_shooter") {
      fields.push("three_pct", "tpa_pg");
    } else if (field === "any") {
      const met = op.find(([f, o, c]) => num(f) != null && OPS[o](num(f), c));
      if (met) fields.push(met[0]);
    } else fields.push(field);
  }
  const unique = [...new Set(fields)].filter(f => num(f) != null && FORMAT[f]);
  const context = LAST.filter(f => unique.includes(f)).slice(0, 1);
  return [...unique.filter(f => !LAST.includes(f)).slice(0, 3 - context.length), ...context];
}

/**
 * "Playmaking 96th · Scoring efficiency 96th · 26% usage", or null.
 * `rows` are the player's player_stats rows; only a row that stores this exact
 * label can explain it, so a label from another run never gets the wrong reason.
 */
export function archetypeWhy(label, rows, sport = "mens") {
  const row = rows?.find(r => r.archetype === label && r.archetype_inputs);
  if (!row) return null;
  const inputs = row.archetype_inputs;
  return archetypeReasonFields(label, row.archetype_group, inputs, sport).map(f => FORMAT[f](inputs[f])).join("  ·  ") || null;
}
