// ── nilBudget.js ──────────────────────────────────────────────────────────────
// NIL budget tiers: the ONLY place the frontend reads data/nil_budget_tiers.json
// (shared with torvik_metrics.py, which uses the same file to value players).
// `npm run check:lookups` fails the build if anything else imports it.
//
// Model: a team's NIL budget depends on its conference tier (HM $15M, high MM
// $12M, MM $8M, LM $4.5M). No player can command more than MAX_PLAYER_SHARE
// (30%) of a team budget. The pipeline stores each player's share of their own
// tier's budget (players.nil_cap_share), which is budget-independent — so the
// roster builder can price the same player against ANY team's projected spend:
//
//   value to your team = nil_cap_share × your NIL budget
//
// Pure module (no Vite-only imports) so scripts/test-nil-budget.mjs can run it
// under plain node. Team-name → budget goes through getTeamConference() at the
// call site, never a raw lookup.

import cfg from "../../data/nil_budget_tiers.json" with { type: "json" };

export const MAX_PLAYER_SHARE = cfg.max_player_share;
export const NIL_TIERS        = cfg.tiers;
export const DEFAULT_NIL_TIER = cfg.default_tier;

/** Conference code (e.g. "B10", "MWC") → tier key ("HM" | "HMM" | "MM" | "LM"). */
export function nilTierForConference(conf) {
  const key = conf == null ? "" : String(conf).trim();
  return cfg.conferences[key] ?? DEFAULT_NIL_TIER;
}

/** Conference code → that tier's full-team NIL budget, in dollars. */
export function teamBudgetForConference(conf) {
  return NIL_TIERS[nilTierForConference(conf)].team_budget;
}

/** Conference code → the most one player can be valued at in that tier. */
export function playerCeilingForConference(conf) {
  return teamBudgetForConference(conf) * MAX_PLAYER_SHARE;
}

// ── Dollar scale for display ─────────────────────────────────────────────────
// OVR badges, projected-tier labels and grade cutoffs were all calibrated
// against the old flat $3M per-player cap. Men's current-season RATINGS top out
// at $6M instead (30% × rating_team_budget, $20M), so those displays scale
// their thresholds by `ceiling / LEGACY_PLAYER_CEILING`.
//
// This is NOT the price cap: high-major teams spend at most $15M, so prices
// stop at $4.5M (playerCeilingForConference). Ratings stay on their own fixed
// budget so a change in what teams can spend never moves an OVR.
//
// Still on the legacy scale: women's (torvik_metrics_w.py hasn't moved to
// budget tiers yet) and men's seasons archived before the revamp.
export const HM_RATING_CEILING      = cfg.rating_team_budget * MAX_PLAYER_SHARE;
export const LEGACY_PLAYER_CEILING  = 3_000_000;
export const FIRST_BUDGET_TIER_SEASON = 2027;

/**
 * Per-player dollar ceiling that a given sport/season's valuations were
 * computed under. Men's Time Machine rows (historical_stats, pre-2027
 * season_board_archive) re-valued in today's market carry nil_rating_value
 * and switch to HM_RATING_CEILING per row in ceilingForPlayer() below.
 */
export function valueCeilingFor({ sport = "men", season = null } = {}) {
  if (String(sport).toLowerCase().startsWith("w")) return LEGACY_PLAYER_CEILING;
  if (season != null && Number(season) < FIRST_BUDGET_TIER_SEASON) return LEGACY_PLAYER_CEILING;
  return HM_RATING_CEILING;
}

/**
 * The ceiling to rate ONE live player's value against. A row the pipeline
 * hasn't re-valued since the budget-tier revamp has no nil_cap_share, so its
 * nil_valuation / open_market_high are still on the legacy $3M scale. Rating
 * those against the $6M HM ceiling squashed every OVR (the board's best
 * player dropped from ~97 to 86, confirmed 2026-12-09: PR #56 merged after
 * the last pipeline run, so every live row was still legacy). Pick the scale
 * per row instead, so OVR and tier labels stay put until the pipeline
 * actually writes revamp-scale values, then switch over automatically.
 *
 * Archive rows (source "archive": season_board_archive and historical_stats)
 * never carry nil_cap_share. Their scale is the season's (valueCeilingFor),
 * EXCEPT a row that carries nil_rating_value: that one was valued by the
 * current formula -- archived 2027+, or a past season re-valued in today's
 * market by import_historical.py / revalue_archive_nil.py -- so it's on the
 * HM scale whatever its season. A past-season row those scripts haven't
 * reached yet has no rating value and stays on the legacy scale.
 */
export function ceilingForPlayer(player, ceiling = HM_RATING_CEILING) {
  if (!player) return ceiling;
  if (player.source === "archive") {
    const rating = Number(player.nilRatingValue ?? player.nil_rating_value);
    return rating > 0 ? HM_RATING_CEILING : ceiling;
  }
  if (ceiling === LEGACY_PLAYER_CEILING) return ceiling;
  const share = player.nilCapShare ?? player.nil_cap_share;
  return share == null ? LEGACY_PLAYER_CEILING : ceiling;
}

/**
 * Rating scale for one player: how far their NIL price was compressed by the
 * premium ramp (data/nil_budget_tiers.json -> premium_ramp, torvik_metrics.py).
 * Prices (nil_valuation, open_market_*, nil_cap_share) are compressed for
 * everyone outside the top tier; ratings (OVR, projected-tier labels, the
 * team-score market term) must NOT move with them, so they multiply the price
 * by players.nil_rating_value / nil_valuation to get back the uncompressed
 * value. 1 when the row has no rating value (women's, archive seasons before
 * the column, custom/freshman players, rows the pipeline hasn't re-run).
 * market_low/high scale linearly with nil_valuation, so one ratio fits all three.
 */
export function ratingScaleFor(player) {
  const rating = Number(player?.nilRatingValue ?? player?.nil_rating_value);
  const price  = Number(player?.nilValuation ?? player?.nil_valuation);
  if (!(rating > 0) || !(price > 0)) return 1;
  return rating / price;
}

/**
 * OVR scale for one player (option B, 2026-12-15): OVR is rated on
 * players.nil_ovr_value -- the player's high-major-equivalent value times
 * their tier's ovr_level_factor (data/nil_budget_tiers.json) -- not on their
 * own tier's dollar ceiling. Returns nil_ovr_value / nil_valuation so it
 * applies to market high the same way ratingScaleFor does. Rows without an
 * OVR value fall back to ratingScaleFor (the previous OVR basis).
 */
export function ovrScaleFor(player) {
  const ovr   = Number(player?.nilOvrValue ?? player?.nil_ovr_value);
  const price = Number(player?.nilValuation ?? player?.nil_valuation);
  if (!(ovr > 0) || !(price > 0)) return ratingScaleFor(player);
  return ovr / price;
}

/** A dollar amount off this player's row, put back on the rating scale (see ratingScaleFor). */
export function ratingDollars(player, amount) {
  return (Number(amount) || 0) * ratingScaleFor(player);
}

/** Multiply a legacy-calibrated dollar threshold onto the given ceiling's scale. */
export function scaleLegacyDollars(amount, ceiling = HM_RATING_CEILING) {
  return amount * (ceiling / LEGACY_PLAYER_CEILING);
}

/**
 * What a player is worth to a team with the given NIL budget: their share of
 * a budget × that budget, capped at `maxShare` of it. Returns null when the
 * player has no stored share (women's, freshmen, custom/intl players, or rows
 * the pipeline hasn't re-run since the column existed) so callers can fall
 * back to the player's own market range.
 */
export function valueForTeamBudget(player, teamBudget, maxShare = MAX_PLAYER_SHARE) {
  const share  = Number(player?.nilCapShare);
  const budget = Number(teamBudget);
  if (!Number.isFinite(share) || share <= 0 || !Number.isFinite(budget) || budget <= 0) return null;
  return Math.round(Math.min(share, maxShare) * budget);
}

/**
 * Women's has no NIL values, by request (2026-12-30), and so no OVR or NIL tier
 * either: both are computed from NIL. Pages use this to leave those out.
 */
export const hasNil = sport => sport !== "women" && sport !== "womens";

/**
 * Every NIL field a player object needs, from a players / vw_players row.
 * Use this wherever a row is mapped by hand: leaving one field out silently
 * changes that page's OVR (no nilCapShare = rated on the legacy $3M scale,
 * no nilOvrValue = rated on price).
 */
export function nilFieldsFromRow(row, sport = "men") {
  if (!hasNil(sport)) row = null; // old 2026 values are still stored; never show them
  return {
    marketLow:      row?.open_market_low  ?? 0,
    marketHigh:     row?.open_market_high ?? 0,
    nilValuation:   row?.nil_valuation    ?? 0,
    nilCapShare:    row?.nil_cap_share    ?? null, // share of a team budget (valueForTeamBudget)
    nilRatingValue: row?.nil_rating_value ?? null, // uncompressed value (ratingScaleFor)
    nilOvrValue:    row?.nil_ovr_value    ?? null, // OVR basis (ovrScaleFor)
  };
}

// The high-major default before the $15M max (2026-12-23). Saved roster builds
// still carry it.
export const RETIRED_HM_TEAM_BUDGET = 20_000_000;

/**
 * A saved build's NIL budget, moved onto the current default if it was sitting
 * on the retired $20M one. Any other amount was typed in, so it's kept.
 */
export function currentTeamBudget(saved, conf) {
  return Number(saved) === RETIRED_HM_TEAM_BUDGET && nilTierForConference(conf) === "HM"
    ? teamBudgetForConference(conf)
    : saved;
}
