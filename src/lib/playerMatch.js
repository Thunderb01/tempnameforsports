// ── playerMatch.js ───────────────────────────────────────────────────────────
// How alike two players are, for Player Finder ("Replace a current player" and
// "Find the next..."). Pure: no Supabase, plain-node tests load it.
//
// Every trait is compared as a PERCENTILE within position group and season,
// never raw. Stored metrics can't be compared across seasons: 2027 on is shrunk
// toward 50, the Time Machine's older ones aren't. `archetype_inputs` can be:
// archetype_past_seasons.py scores past seasons with the live formulas.
//
// Five skills alone matched poorly: a past player's own next season came up
// 96th of ~820 at the position. With the style traits it was about 20th. All
// traits count equally, by the owner's decision ("Balanced", no options).
import { percentileOf } from "./metricGrades.js";
import { metricBucketFor } from "./positions.js";
import { skillValue } from "./skillMetrics.js";
import { heightToInches } from "./display.js";

export const SKILL_TRAITS = [
  { key: "sei", label: "Scoring" },
  { key: "cdi", label: "Playmaking" },
  { key: "ris", label: "Rim impact" },
  { key: "dds", label: "Defending" },
  { key: "ath", label: "Athleticism" },
];
const pct0 = v => `${Math.round(v)}%`, share = v => `${Math.round(v * 100)}%`, one = v => v.toFixed(1);
// Same order as STYLE in build_finder_data.py: finderCutoffs.json is read by position.
export const STYLE_TRAITS = [
  { key: "usg",             label: "Usage",                  words: "usage",                     format: pct0 },
  { key: "ast_to",          label: "Assists per turnover",   words: "assist-to-turnover ratio",  format: one },
  { key: "tpa_pg",          label: "Threes tried a game",    words: "three-point volume",        format: one },
  { key: "three_pct",       label: "Three-point %",          words: "three-point accuracy",      format: share },
  { key: "rim_share",       label: "Shots at the rim",       words: "share of shots at the rim", format: share },
  { key: "shot_difficulty", label: "Shot difficulty",        words: "shot difficulty",           format: v => String(Math.round(v)) },
  { key: "blk_40",          label: "Blocks per 40",          words: "blocks",                    format: one },
  { key: "stl_40",          label: "Steals per 40",          words: "steals",                    format: one },
  { key: "orb_pct",         label: "Off. rebound %",         words: "offensive rebounding",      format: pct0 },
  { key: "drb_pct",         label: "Def. rebound %",         words: "defensive rebounding",      format: pct0 },
  { key: "height",          label: "Height",                 words: "size",                      format: v => `${Math.floor(v / 12)}-${v % 12}` },
];
const SKILLS = SKILL_TRAITS.map(t => t.key), STYLES = STYLE_TRAITS.map(t => t.key);
const ALL = [...SKILLS, ...STYLES];
const WORDS = Object.fromEntries([...SKILL_TRAITS.map(t => [t.key, t.label.toLowerCase()]), ...STYLE_TRAITS.map(t => [t.key, t.words])]);
/** Below this share of team minutes a player isn't ranked against or suggested (MIN_PCT in build_finder_data.py). */
export const MIN_MINUTES_PCT = 20;

const num = v => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const inches = h => { const n = heightToInches(h); return n > 0 ? n : null; };

/**
 * Map(id -> profile) for the live board. profile = { group, minutesOk, pct: {trait: 0-100|null}, raw: {trait: value|null} }.
 * inputsById: Map(id -> archetype_inputs fields + `group`). Players without one (women's, or before
 * archetypes are assigned) are ranked on the stats the board row carries, against each other.
 */
export function liveProfiles(board, inputsById = new Map()) {
  const full = inputsById.size > 0;
  const profiles = new Map();
  for (const p of board || []) {
    const inp = full ? inputsById.get(p.id) : null;
    if (full && !inp?.group) continue;
    const raw = { height: inches(p.height) };
    if (inp) {
      for (const k of ALL) if (k !== "height") raw[k] = num(inp[k]);
    } else {
      if (num(p.stats?.sei) == null) continue;
      for (const k of SKILLS) raw[k] = skillValue(p.stats, k);
      raw.usg = num(p.stats.usg);
      raw.ast_to = num(p.stats.ast_tov);
      raw.three_pct = num(p.stats["3p_pct"]) == null ? null : Number(p.stats["3p_pct"]) / 100;
    }
    profiles.set(p.id, { group: (inp?.group ?? metricBucketFor(p)).toLowerCase(), minutesOk: !inp || (num(inp.min_pct) ?? 0) >= MIN_MINUTES_PCT, raw, pct: {} });
  }
  const pools = {};
  for (const { group, minutesOk, raw } of profiles.values()) {
    if (!minutesOk) continue;
    for (const k of ALL) if (raw[k] != null) ((pools[group] ??= {})[k] ??= []).push(raw[k]);
  }
  for (const g of Object.values(pools)) for (const list of Object.values(g)) list.sort((a, b) => a - b);
  for (const p of profiles.values()) {
    for (const k of ALL) {
      // archetype_inputs' composites are already percentiles within position.
      p.pct[k] = full && SKILLS.includes(k) ? p.raw[k] : percentileOf(pools[p.group]?.[k], p.raw[k]);
    }
  }
  return profiles;
}

/** Percentile of v on a list of evenly spaced percentile cutoffs (0th ... 100th). Ties take the middle. */
export function percentileFromCutoffs(cuts, v) {
  if (!cuts?.length || v == null) return null;
  const step = 100 / (cuts.length - 1);
  if (v < cuts[0]) return 0;
  if (v > cuts[cuts.length - 1]) return 100;
  const lo = cuts.findIndex(c => c >= v), hi = cuts.findLastIndex(c => c <= v);
  if (lo <= hi) return ((lo + hi) / 2) * step;
  return (hi + (v - cuts[hi]) / (cuts[lo] - cuts[hi])) * step;
}

/** Profile of a past season: its archetype_inputs, group and height, ranked with that season's cutoffs. */
export function pastProfile({ inputs, group, height }, seasonCutoffs) {
  if (!inputs || !group) return null;
  const raw = { height: inches(height) }, pct = {};
  for (const k of ALL) if (k !== "height") raw[k] = num(inputs[k]);
  for (const k of SKILLS) pct[k] = raw[k];
  STYLES.forEach((k, i) => { pct[k] = percentileFromCutoffs(seasonCutoffs?.[group]?.[i], raw[k]); });
  return { group, minutesOk: true, raw, pct };
}

const shared = (a, b) => ALL.filter(k => a.pct[k] != null && b.pct[k] != null);

/** 100 = identical, about 50 = two random players at the same position. null = nothing to compare. */
export function fitScore(a, b) {
  const keys = shared(a, b);
  if (!keys.length) return null;
  const rms = Math.sqrt(keys.reduce((s, k) => s + (a.pct[k] - b.pct[k]) ** 2, 0) / keys.length);
  return Math.max(0, 100 - 1.25 * rms);
}

/** "Closest in usage and scoring. Biggest gap: lower blocks." -- b described against a. */
export function fitReason(a, b) {
  const gaps = shared(a, b).map(k => ({ k, d: b.pct[k] - a.pct[k], top: Math.max(a.pct[k], b.pct[k]) }))
    .sort((x, y) => Math.abs(x.d) - Math.abs(y.d));
  if (gaps.length < 3) return "";
  // Being alike at something neither does well isn't worth saying.
  const near = gaps.filter(g => g.top >= 60).slice(0, 2).map(g => WORDS[g.k]);
  const far = gaps[gaps.length - 1];
  const gap = far.k === "height" ? (far.d > 0 ? "taller" : "shorter") : `${far.d > 0 ? "higher" : "lower"} ${WORDS[far.k]}`;
  return `${near.length ? `Closest in ${near.join(" and ")}. ` : ""}Biggest gap: ${gap}.`;
}

/** [{ player, fit }] best first: same position group, enough minutes. */
export function closestPlayers(target, players, profiles) {
  if (!target) return [];
  return players
    .map(player => ({ player, profile: profiles.get(player.id) }))
    .filter(({ profile }) => profile?.minutesOk && profile.group === target.group)
    .map(({ player, profile }) => ({ player, fit: fitScore(target, profile) }))
    .filter(r => r.fit != null)
    .sort((a, b) => b.fit - a.fit);
}

/** What a player was really about: the traits they ranked highest in, best first. */
export function keyTraits(profile, n = 6) {
  return [...SKILL_TRAITS, ...STYLE_TRAITS].filter(t => profile.pct[t.key] != null)
    .sort((a, b) => profile.pct[b.key] - profile.pct[a.key]).slice(0, n);
}

/** torvik_pid of whoever played for `team` in `season` under this name, or null. Reads finder-names.json, for looking someone up only. */
export function findPastPid({ teams, players }, { name, team, season }) {
  const t = teams.indexOf(team);
  const hits = players.filter(p => p[1] === name && p[4].includes(t) && p[2] <= season && season <= p[3]);
  return hits.length === 1 ? hits[0][0] : null;
}

const CLASS_YEARS_LEFT = { f: 4, s: 3, j: 2 };
/** Seasons left including this one: eligibility_years, else a guess from the class label. */
export function seasonsLeft(player, stored) {
  if (stored != null) return stored;
  const y = String(player?.year ?? "").trim().toLowerCase().replace(/^(rs|redshirt)[\s-]*/, "");
  if (!y) return null;
  return /^(sr|se|gr|5)/.test(y) ? 1 : CLASS_YEARS_LEFT[y[0]] ?? null;
}

const LEVELS = ["LM", "MM", "MM+", "HM"];
/** Whether a projected-level label ("HM Starter") is at `min` ("MM+") or above. No minimum = everyone. */
export function levelAtLeast(label, min) {
  return !min || LEVELS.indexOf(String(label ?? "").split(" ")[0]) >= LEVELS.indexOf(min);
}

const fold = s => String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[.'’]/g, "").toLowerCase();

/** finder-names.json -> [{ pid, name, first, last, teams, own, key }], most recent first. */
export function indexNames({ teams, players }, isOwnTeam = () => false) {
  const own = teams.map(isOwnTeam);
  return players
    .map(([pid, name, first, last, t]) => ({ pid, name, first, last, teams: t.map(i => teams[i]), own: t.some(i => own[i]), key: fold(name) }))
    .sort((a, b) => b.last - a.last || a.name.localeCompare(b.name));
}

/** Names matching every typed word, your own program first. No query: your program's most recent players. */
export function searchNames(index, query, limit = 8) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const hits = words.length ? index.filter(p => words.every(w => p.key.startsWith(w) || p.key.includes(` ${w}`))) : index.filter(p => p.own);
  return [...hits.filter(p => p.own), ...hits.filter(p => !p.own)].slice(0, limit);
}

/** 2018 -> "2017-18" */
export const seasonLabel = y => `${y - 1}-${String(y).slice(2)}`;

/** A typed price as dollars: "750,000", "$750k", "1.5m". null = blank, NaN = not a price. */
export function parsePrice(text) {
  const t = String(text ?? "").toLowerCase().replace(/[$,\s]/g, "");
  if (!t) return null;
  const m = /^(\d+\.?\d*|\.\d+)([km]?)$/.exec(t);
  return m ? Math.round(Number(m[1]) * { "": 1, k: 1e3, m: 1e6 }[m[2]]) : NaN;
}
