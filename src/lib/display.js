// ── display.js ───────────────────────────────────────────────────────────────
// Shared display/formatting utilities used across pages and components.
// Import what you need: import { money, projectedTier, ... } from "@/lib/display";

import { HM_RATING_CEILING, scaleLegacyDollars, ceilingForPlayer, ratingDollars, ovrScaleFor } from "./nilBudget.js"; // relative, not @/: plain-node tests import this file

// ── Currency ──────────────────────────────────────────────────────────────────
export function money(n) {
  return Number(n || 0).toLocaleString(undefined, {
    style: "currency", currency: "USD", maximumFractionDigits: 0,
  });
}

export function nilValue(v) {
  return v > 0 ? money(v) : "N/A";
}

export function nilRange(low, high) {
  return low > 0 || high > 0 ? `${money(low)} – ${money(high)}` : "N/A";
}

// ── Overall rating (2K-style) ───────────────────────────────────────────────
// Public-facing player VALUE is shown as a 60–99 "Overall", not a NIL dollar
// figure. Monotonic in the underlying (calculated) value so the ranking order is
// identical — the per-player ceiling maps to 99. Returns null for unrated
// (value ≤ 0) so callers can show "—"/"N/A" instead of a misleading floor rating.
//
// `ceiling` is the per-player dollar cap the value was computed under: the
// high-major rating ceiling (30% × $20M) for men's current season by default; pass
// valueCeilingFor({ sport, season }) from @/lib/nilBudget for women's or an
// archived pre-revamp season, which are still on the legacy $3M scale.
export function overallRating(value, ceiling = HM_RATING_CEILING) {
  const v = Math.max(0, Number(value) || 0);
  if (v <= 0) return null;
  const FLOOR = 60, CEIL = 99;
  return Math.round(FLOOR + (CEIL - FLOOR) * Math.sqrt(Math.min(v / ceiling, 1)));
}

// Pick the best available calculated value off a player-shaped object and rate it.
export function overallFor(p, ceiling = HM_RATING_CEILING) {
  if (!p) return null;
  const v = p.marketHigh ?? p.open_market_high ?? p.nilValuation ?? p.nil_valuation ?? 0;
  // Rated on the high-major-equivalent OVR value (nil_ovr_value, option B --
  // see ovrScaleFor in nilBudget.js), falling back to the uncompressed rating
  // value, so neither the premium ramp nor a mid-major tier ceiling caps it.
  // Per-row scale: a value the pipeline hasn't re-run on is still legacy-scale.
  return overallRating(v * ovrScaleFor(p), ceilingForPlayer(p, ceiling));
}

// Projected-tier label for a player-shaped object: from the uncompressed
// rating value, on that row's dollar scale. Use this rather than calling
// projectedTier(p.nilValuation, ...) directly, which would label the
// compressed price.
export function projectedTierFor(p, ceiling = HM_RATING_CEILING) {
  if (!p) return null;
  const v = p.nilValuation ?? p.nil_valuation ?? 0;
  return projectedTier(ratingDollars(p, v), ceilingForPlayer(p, ceiling));
}

// Color for a 60–99 overall (reuses the 0–100 metric palette).
export function overallColor(rating) {
  return gradeColorFromVal(rating);
}

// ── Position bucketing ────────────────────────────────────────────────────────
// Canonical 3-bucket grouping used by roster strength + depth charts. The
// domestic data already stores Guard/Wing/Big in players.primary_position, but
// the helper also handles raw RealGM-style positions (PG/SG/SF/PF/C) so a
// single source of truth lives here. Power forwards bucket as Big.
export const POSITION_BUCKETS = ["Guard", "Wing", "Big"];

export function bucketPosition(pos) {
  if (!pos) return "Wing";
  if (POSITION_BUCKETS.includes(pos)) return pos;
  const p = String(pos).trim().toUpperCase();
  if (p === "PG" || p === "SG" || p === "G")  return "Guard";
  if (p === "C"  || p === "PF")                return "Big";
  return "Wing"; // SF, F, anything else
}

// ── Height ────────────────────────────────────────────────────────────────────
export function heightToInches(h) {
  if (!h || h === "—") return -1;
  const m = String(h).match(/^(\d+)-(\d+)$/);
  return m ? parseInt(m[1]) * 12 + parseInt(m[2]) : -1;
}

// ── NIL tiers ─────────────────────────────────────────────────────────────────
// New canonical labels are the ones produced by projectedTier() and listed in
// PROJECTED_TIER_OPTIONS below. The legacy "HM All-American / Pre-Draft" style
// keys are kept here so anything still in the DB with the old labels (older
// torvik runs) still renders with the right color until that data is migrated.
export const TIER_COLORS = {
  // New (canonical)
  "High Major + / Pre-Draft":           "#4ade80",
  "High Major":                         "#5b9cf6",
  "High Major -/ Mid Major +":          "#f5c542",
  "Mid Major":                          "#fb923c",
  "Mid Major -/ Low Major +":           "#e05c5c",
  "Low Major":                          "#94a3b8",

  // Legacy (kept for back-compat with pre-migration DB rows)
  "HM All-American / Pre-Draft":        "#4ade80",
  "HM All-Conference":                  "#5b9cf6",
  "HM Starter / MM All-Conference":     "#f5c542",
  "HM Rotation / MM Starter":           "#fb923c",
  "MM Starter / LM All-Conference":     "#e05c5c",
  "LM Rotation":                        "#94a3b8",
};

export function tierColor(label) {
  return TIER_COLORS[label] || "#64748b";
}

// Ordered list of projected-tier labels for the INTERNATIONAL admin dropdown.
// Domestic and international intentionally use different tier vocabularies:
//   • Domestic mixes player-level + program-level ("HM Starter / MM All-Conference")
//   • International is program-level only ("High Major", "Mid Major", etc.)
// projectedTier() below maps NIL valuations to the DOMESTIC labels and is only
// called from domestic pages (PortalPage, BoardPage, PlayerModal,
// PlayerComparison). International uses this options array directly.
export const PROJECTED_TIER_OPTIONS = [
  "High Major + / Pre-Draft",
  "High Major",
  "High Major -/ Mid Major +",
  "Mid Major",
  "Mid Major -/ Low Major +",
  "Low Major",
];

// Domestic: NIL valuation → tier label. The labels below MUST stay in sync with
// torvik_metrics.py's assign_tier(), since the DB column players.projected_tier
// is populated by that script.
// Thresholds are written on the legacy $3M-cap scale and rescaled to `ceiling`
// (see overallRating above for what to pass).
export function projectedTier(v, ceiling = HM_RATING_CEILING) {
  v = Number(v) || 0;
  const t = amt => scaleLegacyDollars(amt, ceiling);
  if (v >= t(2_000_000)) return "HM All-American / Pre-Draft";
  if (v >= t(1_200_000)) return "HM All-Conference";
  if (v >= t(  400_000)) return "HM Starter / MM All-Conference";
  if (v >= t(  200_000)) return "HM Rotation / MM Starter";
  if (v >= t(  100_000)) return "MM Starter / LM All-Conference";
  return "LM Rotation";
}

// ── Metric grades ─────────────────────────────────────────────────────────────
export function letterGrade(val) {
  if (val == null) return "—";
  if (val >= 95) return "A+"; if (val >= 90) return "A";
  if (val >= 85) return "A-"; if (val >= 80) return "B+";
  if (val >= 75) return "B";  if (val >= 70) return "B-";
  if (val >= 60) return "C+"; if (val >= 50) return "C";
  if (val >= 40) return "C-"; if (val >= 30) return "D+";
  if (val >= 20) return "D";  return "F";
}

/** Color for a letter grade string (e.g. "A+", "B-", "F", "—"). */
export function gradeColor(grade) {
  if (!grade || grade === "—" || grade === "…") return "rgba(255,255,255,.4)"; // "…" = still loading
  if (grade.startsWith("A")) return "#4ade80";
  if (grade.startsWith("B")) return "#5b9cf6";
  if (grade.startsWith("C")) return "#f5a623";
  if (grade.startsWith("D")) return "#fb923c";
  return "#e05c5c"; // F
}

/** Color for a raw 0–100 numeric metric value. */
export function gradeColorFromVal(val) {
  if (val == null) return "rgba(255,255,255,.25)";
  if (val >= 85) return "#4ade80";
  if (val >= 70) return "#5b9cf6";
  if (val >= 50) return "#f5a623";
  if (val >= 30) return "#fb923c";
  return "#e05c5c";
}
