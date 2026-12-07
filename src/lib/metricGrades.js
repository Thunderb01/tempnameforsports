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
// Big via legacyBucketFor()), the same groups the metrics are computed in.
//
// Pure, with no Supabase import, so scripts/test-metric-grades.mjs can run it
// under plain node. Population loading lives in src/hooks/useMetricGrades.js.

import { letterGrade } from "./display.js";
import { legacyBucketFor } from "./positions.js";

export const GRADED_METRICS = ["sei", "ath", "ris", "dds", "cdi"];

// A peer group smaller than this is too thin to rank against: fall back to
// grading the raw score (the old behavior) rather than handing out A+ for
// being the best of three.
export const MIN_PEER_POOL = 25;

// Who counts as a peer: the same Min_per >= 20 cutoff the pipeline uses for
// its reference population (torvik_metrics.py's qualified_mask). Every player
// is still GRADED; this only decides who they are graded AGAINST. Without it,
// low-minutes players (shrunk to ~50) pile up mid-pool, so a rotation player
// a bit above 50 outranks that pile and one a bit below drops toward D/F.
export const QUALIFIED_MIN_PCT = 20;

/**
 * Keep only rows whose minutes share clears QUALIFIED_MIN_PCT.
 * A row with no minutes data is excluded, like the pipeline's NaN >= 20 test,
 * unless NO row in the population has minutes data (e.g. a season loaded
 * before torvik_min_pct was stored), in which case the pool is left whole
 * rather than emptied.
 *
 * @param minPctOf (row) => minutes % (0–100) or null
 */
export function qualifiedPeers(rows, minPctOf) {
  const list = (rows || []).filter(Boolean);
  if (!list.some(r => isNum(minPctOf(r)))) return list;
  return list.filter(r => isNum(minPctOf(r)) && Number(minPctOf(r)) >= QUALIFIED_MIN_PCT);
}

function isNum(v) {
  return v != null && v !== "" && Number.isFinite(Number(v));
}

/**
 * Build a { [bucket]: { [metric]: sortedAscValues[] } } index.
 *
 * @param rows      any iterable of row objects
 * @param opts.bucketOf (row) => "Guard"|"Wing"|"Forward"|"Big"|undefined.
 *                  Defaults to legacyBucketFor(row) (reads positions /
 *                  primary_position / pos).
 * @param opts.valuesOf (row) => { sei, ath, ris, dds, cdi }. Defaults to the
 *                  row itself.
 */
export function buildGradeIndex(rows, { bucketOf = legacyBucketFor, valuesOf = r => r } = {}) {
  const index = {};
  for (const row of rows || []) {
    if (!row) continue;
    const bucket = bucketOf(row);
    if (!bucket) continue;
    const vals = valuesOf(row);
    if (!vals) continue;
    const b = (index[bucket] ??= {});
    for (const key of GRADED_METRICS) {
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

/** Convenience: a (key, val) => label grader bound to one player's bucket. */
export function graderFor(index, player) {
  const bucket = player ? legacyBucketFor(player) : undefined;
  return (key, val) => metricGrade(index, bucket, key, val).label;
}
