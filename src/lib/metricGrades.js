// ── metricGrades.js ──────────────────────────────────────────────────────────
// Letter grades for the five BTP metrics (sei/ath/ris/dds/cdi), assigned by
// the player's PERCENTILE RANK among their position-group peers, not by the
// raw 0–100 score.
//
// Why: torvik_metrics.py's shrink_toward_average() blends every metric toward
// 50 by weight = mp / (mp + 0.25*max_mp). Even the season's minutes leader
// only gets weight 0.8, so the displayed score is capped at 50 + 0.8*50 = 90:
// A+ (>= 95) was mathematically unreachable and A (>= 90) needed a 100th-
// percentile player who also led the country in minutes. The shrinkage is
// intentional and stays (see CLAUDE.md "Shrinkage toward the position
// average"). This module re-ranks the displayed scores for grading only; the
// number shown and the pipeline are both unchanged.
//
// Peer groups are the Full Board / metric 4-bucket split (Guard/Wing/Forward/
// Big), the groups the metrics are computed in: metricBucketFor(), which is
// NOT quite the Full Board display bucket.
//
// Pure, with no Supabase import, so scripts/test-metric-grades.mjs can run it
// under plain node. Population loading lives in src/hooks/useMetricGrades.js.

import { letterGrade } from "./display.js";
import { metricBucketFor } from "./positions.js";

export const GRADED_METRICS = ["sei", "ath", "ris", "dds", "cdi"];
// Men's-only shot metrics, graded the same way (2027 on; 2025 and 2026 hold
// unshrunk values, graded raw like the rest of those seasons).
export const SHOT_METRICS = ["adjusted_sei", "shot_creation", "shot_difficulty"];

// A peer group smaller than this is too thin to rank against: fall back to
// grading the raw score (the old behavior) rather than handing out A+ for
// being the best of three.
export const MIN_PEER_POOL = 25;

function isNum(v) {
  return v != null && v !== "" && Number.isFinite(Number(v));
}

/**
 * Build a { [bucket]: { [metric]: sortedAscValues[] } } index.
 *
 * @param rows      any iterable of row objects
 * @param opts.bucketOf (row) => "Guard"|"Wing"|"Forward"|"Big"|undefined.
 *                  Defaults to metricBucketFor(row) (reads positions /
 *                  primary_position / pos).
 * @param opts.valuesOf (row) => { sei, ath, ris, dds, cdi }. Defaults to the
 *                  row itself.
 */
export function buildGradeIndex(rows, { bucketOf = metricBucketFor, valuesOf = r => r } = {}) {
  const index = {};
  for (const row of rows || []) {
    if (!row) continue;
    const bucket = bucketOf(row);
    if (!bucket) continue;
    const vals = valuesOf(row);
    if (!vals) continue;
    const b = (index[bucket] ??= {});
    for (const key of [...GRADED_METRICS, ...SHOT_METRICS]) {
      if (isNum(vals[key])) (b[key] ??= []).push(Number(vals[key]));
    }
  }
  for (const b of Object.values(index)) {
    for (const arr of Object.values(b)) arr.sort((x, y) => x - y);
  }
  return index;
}

// First index i with sorted[i] >= v (or > v when `strict`).
function lowerBound(sorted, v, strict = false) {
  let lo = 0, hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (strict ? sorted[mid] <= v : sorted[mid] < v) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/**
 * Mid-rank percentile (0–100) of `val` within a sorted population:
 * (count below + half of ties) / n. The best player in a pool of n lands at
 * ~100 - 50/n, the worst at ~50/n, and a tie block shares one value.
 */
export function percentileOf(sorted, val) {
  if (!sorted?.length || !isNum(val)) return null;
  const v = Number(val);
  const below = lowerBound(sorted, v);
  const ties = lowerBound(sorted, v, true) - below;
  return ((below + ties / 2) / sorted.length) * 100;
}

/**
 * Grade one metric value against its peer group.
 * Returns { label, pct } where pct is the percentile (null when the grade
 * fell back to the raw score: no index, unknown bucket, or a pool smaller
 * than MIN_PEER_POOL).
 */
export function metricGrade(index, bucket, key, val) {
  if (!isNum(val)) return { label: "—", pct: null };
  const pool = index?.[bucket]?.[key];
  if (!pool || pool.length < MIN_PEER_POOL) return { label: letterGrade(Number(val)), pct: null };
  const pct = percentileOf(pool, val);
  return { label: letterGrade(pct), pct };
}

/**
 * Whether a season's player_stats row belongs in that season's grade pool.
 *
 * The live (newest) season ranks only players on the board right now. Its
 * player_stats can also hold rows for players who aren't on this season's
 * board: on 2026-12-22, 2,024 of 7,204 rows for 2027, about 1,186 of them
 * never shrunk (CDI up to 99.9) and left over from an earlier run. Ranking
 * against those pushed every current player's grade down. A past season
 * keeps everyone with a row: departed players really played that season,
 * and `on_board` describes today's board, not theirs.
 *
 * @param player     the players / w_players row ({ on_board }), or undefined
 * @param year       the season being graded
 * @param liveSeason the newest calendar_year on file; null when unknown,
 *                   which keeps every row (the old behavior)
 */
export function inSeasonGradePool(player, year, liveSeason) {
  if (!player) return false;
  if (liveSeason == null || Number(year) !== Number(liveSeason)) return true;
  return player.on_board !== false;
}

// First season whose stored metrics went through shrink_toward_average()
// (added 2026-11-13, during the 2026-27 season = calendar_year 2027). Earlier
// seasons' metrics are plain percentiles, which letterGrade() already grades
// correctly; re-ranking them would inflate grades.
export const FIRST_SHRUNK_SEASON = 2027;

/**
 * Which population (if any) PlayerModal should percentile-grade against.
 * Returns "overall" | "current" | <calendar_year>, or null to keep the
 * original raw-score grade. Percentile grading is limited to the live board:
 * any `archiveSeason` (Time Machine) returns null, as does any row from a
 * season before FIRST_SHRUNK_SEASON.
 */
export function percentileGradeSeason({ archiveSeason = null, overall = false, row = null } = {}) {
  if (archiveSeason != null) return null;
  if (overall) return "overall";
  if (!row) return null;
  const year = row.calendar_year;
  if (year == null) return "current";
  return Number(year) >= FIRST_SHRUNK_SEASON ? Number(year) : null;
}

/** Convenience: a (key, val) => label grader bound to one player's bucket. */
export function graderFor(index, player) {
  const bucket = player ? metricBucketFor(player) : undefined;
  return (key, val) => metricGrade(index, bucket, key, val).label;
}
