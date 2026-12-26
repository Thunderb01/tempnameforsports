// Projected level and ceiling ("HM Starter" / "HM All-Conference"), from
// assign_player_levels.py. Men's only. Everything that shows a player's level
// goes through projectedLevelFor(), which falls back to the old NIL-based tier
// label where the new one doesn't exist (women's, past seasons, or before
// supabase/add_projected_level.sql has run).

// undefined (not null) when the row has no such column, so callers can tell
// "not available here" from "not enough minutes".
export function levelFieldsFromRow(row) {
  return { projectedLevel: row?.projected_level, projectedLevelCeiling: row?.projected_level_ceiling };
}

/**
 * null  -> no new label here: show the old tier label.
 * {level: null} -> live men's player without enough minutes for one.
 * {level, ceiling} -> ceiling is null when it equals the level.
 * statsRow: newest player_stats row, for pages that don't load the fields.
 */
export function projectedLevelFor(p, { sport = "mens", season = null, statsRow = null } = {}) {
  if (!p || sport === "womens") return null;
  const own = p.projectedLevel !== undefined ? levelPair(p) : fromRow(p);
  const found = own ?? (season == null ? fromRow(statsRow) : null);
  if (!found || (season != null && !found.level)) return null;
  return { level: found.level, ceiling: found.ceiling === found.level ? null : found.ceiling };
}

const levelPair = p => ({ level: p.projectedLevel ?? null, ceiling: p.projectedLevelCeiling ?? null });
const fromRow = r => (r?.projected_level === undefined ? null : levelPair(levelFieldsFromRow(r)));
