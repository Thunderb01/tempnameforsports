// ── skillMetrics.js ──────────────────────────────────────────────────────────
// Which scoring metric a player is SHOWN with, in one place, so the card, Full
// Board, Player Finder and Compare can't disagree.
//
// Adjusted Scoring Efficiency (player_stats.adjusted_sei: Scoring Efficiency
// moved by shot difficulty) replaces Scoring Efficiency wherever a row has it:
// 2026-27 (calendar_year 2027) on, both sports. Everything else keeps the
// original: past seasons, the Time Machine, the career ("Overall") blend.
//
// Display only. NIL, OVR and roster/team scores are computed from the original
// `sei`, by decision (2026-12-23): don't swap this into btpPlayerScore.
//
// Pure, no Vite-only imports: plain-node tests load it.

export const SCORING_LABEL     = "Scoring Efficiency";
export const ADJ_SCORING_LABEL = "Adj. Scoring Efficiency";

/** The two metrics behind Adjusted Scoring Efficiency, for filters and columns. */
export const SHOT_PROFILE_METRICS = [
  { key: "shot_creation",   label: "Shot Creation",   short: "CREATE" },
  { key: "shot_difficulty", label: "Shot Difficulty", short: "DIFF"   },
];

const num = v => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** The metric key to show for scoring on this stats object. */
export function scoringKey(stats) {
  return num(stats?.adjusted_sei) != null ? "adjusted_sei" : "sei";
}

/** Value to show for one of the five skill keys; "sei" resolves to the adjusted one when present. */
export function skillValue(stats, key) {
  return num(stats?.[key === "sei" ? scoringKey(stats) : key]);
}

/** Label for the "sei" slot across a list of players: adjusted as soon as any row carries it. */
export function scoringLabelFor(players) {
  return (players || []).some(p => scoringKey(p?.stats) === "adjusted_sei") ? ADJ_SCORING_LABEL : SCORING_LABEL;
}

/** Whether a list of players has shot-profile data (live boards only), i.e. whether to offer it. */
export function hasShotProfile(players) {
  return (players || []).some(p => SHOT_PROFILE_METRICS.some(m => num(p?.stats?.[m.key]) != null));
}

/** Mean of the five skill scores, null if any is missing. Orders the women's lists, which have no NIL. */
export function skillAverage(stats) {
  const vals = ["sei", "ath", "ris", "dds", "cdi"].map(k => skillValue(stats, k));
  return vals.includes(null) ? null : vals.reduce((a, b) => a + b, 0) / vals.length;
}

/** The shot metrics off a vw_players row, for a player's `stats` object. */
export function shotMetricsFromRow(row) {
  return {
    adjusted_sei:    row?.adjusted_sei    ?? null,
    shot_creation:   row?.shot_creation   ?? null,
    shot_difficulty: row?.shot_difficulty ?? null,
  };
}
