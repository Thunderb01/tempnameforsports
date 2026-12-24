// Full Board filters for player tags and archetypes. Pure; tested by
// scripts/test-trait-filters.mjs (part of `npm run build`).

// Display order only: the rules are in player_tags.py, and the test checks the
// two lists match. A tag missing here still shows up, under "Other".
export const TAG_CATEGORIES = [
  ["Playmaking", ["Primary Playmaker", "Secondary Playmaker", "Ball Dominant", "High-IQ Passer", "Non-Passer", "Turnover-Prone", "Low-Mistake Handler", "Paint Touch Creator"]],
  ["Shooting/Scoring", ["Non-Shooter", "Shooter", "Elite Shooter", "Volume Scorer", "Efficient Scorer", "Low-Efficiency Scorer", "Low-USG Finisher"]],
  ["Shotmaking", ["Shot Maker", "Elite Shot Maker", "Tough-Shot Specialist", "Limited Self-Creation"]],
  ["Rim/Interior", ["Slasher", "Elite Rim Pressure", "Elite Rim Finisher", "Offensive Glass Threat", "Rim Protector", "Interior Force"]],
  ["Defense", ["Disruptive Defender", "Elite Disruptor", "Stocks Monster", "Steals Playmaker", "Defensive Glass Cleaner", "Foul-Prone Defender"]],
];

const GROUPS = { guard: "Guard", wing: "Wing", forward: "Forward", big: "Big" };

/** The per-player fields both filters read, from a vw_players or archive row. */
export function traitFieldsFromRow(row) {
  return {
    tags:           row.tags            ?? null,
    archetypeBase:  row.archetype_base  ?? null,
    archetypeElite: row.archetype_elite ?? false,
    archetypeGroup: row.archetype_group ?? null,
  };
}

/** Tags held by at least one player, grouped by category. */
export function tagOptions(players) {
  const present = new Set(players.flatMap(p => p.tags || []));
  const known = TAG_CATEGORIES.flatMap(([group, tags]) =>
    tags.filter(t => present.delete(t)).map(t => ({ value: t, label: t, group })));
  return [...known, ...[...present].sort().map(t => ({ value: t, label: t, group: "Other" }))];
}

// Some labels exist in several position groups ("Volume Shooter"), so the
// position is part of the value.
export function archetypeKey(p) {
  if (!p.archetypeBase) return null;
  return `${GROUPS[p.archetypeGroup] ?? "Other"}: ${p.archetypeBase}`;
}

/** Archetypes held by at least one player, by position then A-Z, Role last. */
export function archetypeOptions(players) {
  const byKey = new Map();
  for (const p of players) {
    const value = archetypeKey(p);
    if (value && !byKey.has(value)) byKey.set(value, { value, label: p.archetypeBase, group: GROUPS[p.archetypeGroup] ?? "Other" });
  }
  const order = [...Object.values(GROUPS), "Other"];
  const isRole = o => (o.label.startsWith("Role ") ? 1 : 0);
  return [...byKey.values()].sort((a, b) =>
    order.indexOf(a.group) - order.indexOf(b.group) || isRole(a) - isRole(b) || a.label.localeCompare(b.label));
}

/** mode "all" = has every selected tag, "any" = at least one. */
export function matchesTags(p, selected, mode = "all") {
  if (!selected.length) return true;
  const has = t => (p.tags || []).includes(t);
  return mode === "any" ? selected.some(has) : selected.every(has);
}

export function matchesArchetypes(p, selected, eliteOnly = false) {
  if (eliteOnly && !p.archetypeElite) return false;
  return !selected.length || selected.includes(archetypeKey(p));
}
