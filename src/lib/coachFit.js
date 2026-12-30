// Coach profiles: names, fit, "worth to you" and the Sandbox's role matching.
// Rows come from coach_profiles.py (coach_profiles.profile). Men's only.
// Pure module, tested by scripts/test-coach-fit.mjs, which also checks the
// lists below against coach_profiles.py: both sides refer to them by position.

export const BUCKETS  = ["Guard", "Wing", "Forward", "Big"];
export const FAMILIES = ["Playmaker", "Scorer", "Shooter", "Rim", "Defender", "Connector", "Star", "Role"];
export const TRAITS = [
  "Scoring efficiency", "Playmaking", "Defense", "Athleticism", "Rim & paint", "Tough shot-making", "Usage",
  "Threes taken", "3-point accuracy", "Shots at the rim", "Assist rate", "Steals", "Blocks",
  "Offensive rebounding", "Defensive rebounding", "Height",
];
export const SKILLS = [
  { key: "ts",  label: "Scoring efficiency",      show: v => `${v.toFixed(0)}% TS` },
  { key: "rim", label: "Finishing at the rim",    show: v => `${v.toFixed(0)}%` },
  { key: "tp",  label: "3-point shooting",        show: v => `${v.toFixed(0)}%` },
  { key: "tpr", label: "Threes attempted",        show: v => `${v.toFixed(1)} per 40` },
  { key: "ft",  label: "Free throws",             show: v => `${v.toFixed(0)}%` },
  { key: "ast", label: "Passing",                 show: v => `${v.toFixed(0)}% assist rate` },
  { key: "to",  label: "Taking care of the ball", show: v => `${v.toFixed(0)}% turnovers`, lower: true },
  { key: "orb", label: "Offensive rebounding",    show: v => `${v.toFixed(0)}%` },
  { key: "drb", label: "Defensive rebounding",    show: v => `${v.toFixed(0)}%` },
  { key: "stl", label: "Steals",                  show: v => `${v.toFixed(1)}%` },
  { key: "blk", label: "Blocks",                  show: v => `${v.toFixed(1)}%` },
  { key: "pf",  label: "Avoiding fouls",          show: v => `${v.toFixed(1)} per 40`, lower: true },
  { key: "usg", label: "Usage",                   show: v => `${v.toFixed(0)}%` },
];

export const BUCKET_PLURAL = { Guard: "Guards", Wing: "Wings", Forward: "Forwards", Big: "Bigs" };
export const FAMILY_PLURAL = {
  Playmaker: "Playmakers", Scorer: "Scorers", Shooter: "Shooters", Rim: "Rim attackers",
  Defender: "Defenders", Connector: "Connectors", Star: "All-around stars", Role: "Role players",
};
const ADJECTIVE = {
  Playmaker: "Playmaking", Scorer: "Scoring", Shooter: "Shooting", Rim: "Rim-attacking",
  Defender: "Defensive", Connector: "Connecting", Star: "All-around star", Role: "Role",
};

/** ("Big", "Rim") -> "Interior scoring big" */
export function typeName(bucket, family, plural = false) {
  const inside = family === "Rim" && (bucket === "Big" || bucket === "Forward");
  return `${inside ? "Interior scoring" : ADJECTIVE[family]} ${(plural ? BUCKET_PLURAL[bucket] : bucket).toLowerCase()}`;
}
export const seasonLabel = y => `${y - 1}-${String(y).slice(2)}`;
export const signed = (v, places = 0) =>
  v == null ? "–" : (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(places);

// ── Fit ──────────────────────────────────────────────────────────────────────

/** Key into profile.fit: a player's id without dashes, first 10 characters (load_board in coach_profiles.py). */
export const playerKey = id => String(id ?? "").replace(/-/g, "").slice(0, 10);

/** This coach's read on a player, or null when the player has no entry (too few minutes, or not on the board). */
export function fitFor(profile, id) {
  const row = profile?.fit?.[playerKey(id)];
  if (!row) return null;
  const [fit, b, f, final, overall, minutes, like, ...why] = row;
  const [n, s, t, a, ppg] = profile.past?.[like] ?? [];
  return {
    fit, bucket: BUCKETS[b], family: FAMILIES[f], finalSeason: !!final, overall, minutes,
    similar: n ? { name: n, season: s, team: t, archetype: a, ppg } : null,
    why: why.map(k => `${k > 0 ? "High" : "Low"} ${TRAITS[Math.abs(k) - 1].toLowerCase()}`),
  };
}

// The most each reason can move a price. Fit's cap is small because its measured effect is.
export const MAX_FIT_PCT  = 8;    // MAX_FIT_PCT in coach_profiles.py
export const MAX_OPEN_PCT = 12;
const FULL_OPENING = 30;          // minutes a game that earn all of it

/** % this coach should move a player's price for style. 0 when fit is unknown. */
export function fitPct(profile, player) {
  if (player?.fit == null) return 0;
  return Math.round(MAX_FIT_PCT * 10 * (2 * player.fit / 100 - 1) * (profile.cf?.[player.bucket] ?? 0)) / 10;
}
export const openingPct = minutes => Math.min(MAX_OPEN_PCT, Math.max(0, minutes || 0) / FULL_OPENING * MAX_OPEN_PCT);

/** Market price moved for fit and for minutes the coach has marked as opening at the position. */
export function worthToYou(price, fit = 0, opening = 0) {
  return Math.round((Number(price) || 0) * (1 + (fit + opening) / 100) / 1000) * 1000;
}

/** Minutes a game opening up at each position: who's leaving, less who has been added. */
export function openMinutes(leaving, added) {
  const out = Object.fromEntries(BUCKETS.map(b => [b, 0]));
  for (const p of leaving) if (p.bucket in out) out[p.bucket] += p.minutes || 0;
  for (const p of added)   if (p.bucket in out) out[p.bucket] -= p.minutes || 0;
  for (const b of BUCKETS) out[b] = Math.max(0, Math.round(out[b]));
  return out;
}

const LEVELS = ["LM", "MM", "MM+", "HM"];
const levelOf = label => LEVELS.indexOf(String(label ?? "").split(" ")[0]);

/** Could this player realistically play here? Projected at this level, or below it with a ceiling that reaches it. */
export function isRealistic(player, level) {
  const here = LEVELS.indexOf(level), now = levelOf(player.projectedLevel);
  return now >= 0 && (now === here || (now < here && levelOf(player.projectedLevelCeiling) >= here));
}
/** Order for suggestions: mostly fit, partly how good the player is. */
export const matchScore = p => 0.6 * (p.fit ?? 50) + 0.4 * (p.overall ?? 0);

// ── The Sandbox: a roster against a top eight that worked ────────────────────

/** Past top eights to aim for: the coach's own best, or good teams at the level when there are fewer than two. */
export function blueprints(profile) {
  const own = (profile.bp ?? []).map(s => profile.t8.find(q => q.s === s)).filter(Boolean).map(q => ({ ...q, own: true }));
  return own.length >= 2 ? own : [...own, ...(profile.lb ?? [])].slice(0, 4);
}
/** [name, bucket, family, ...] rows -> roles. The first five played the most minutes. */
export const rolesOf = eight => eight.e.map(([was, bucket, family]) => ({ was, bucket, family }));

const roleWeight = i => (i < 5 ? 1 : 0.6);
const MIN_MATCH = 0.75;

/** 0-1: half for position (one step away counts half), half for type. A "Role" spot takes any type. */
export function roleMatch(player, role) {
  const steps = Math.abs(BUCKETS.indexOf(player.bucket) - BUCKETS.indexOf(role.bucket));
  const position = steps === 0 ? 1 : steps === 1 ? 0.5 : 0;
  return position && 0.5 * position + (role.family === "Role" || player.family === role.family ? 0.5 : 0);
}

/**
 * Best possible way to fill the roles, each player used once. Returns
 * { filled: player or null per role, percent }. Exact (every set of filled roles is tried), so
 * the order players are listed in never changes the percentage.
 */
export function fillRoles(players, roles) {
  const size = 1 << roles.length;
  let best = new Array(size).fill(-1);
  best[0] = 0;
  const took = players.map(p => {
    const next = best.slice(), role = new Array(size).fill(-1);
    const m = roles.map(r => roleMatch(p, r));
    for (let set = 0; set < size; set++) {
      if (best[set] < 0) continue;
      roles.forEach((_, i) => {
        if (set >> i & 1 || m[i] < MIN_MATCH) return;
        const with_ = set | 1 << i, score = best[set] + m[i] * roleWeight(i) + (p.minutes || 0) / 1e4;
        if (score > next[with_]) { next[with_] = score; role[with_] = i; }
      });
    }
    best = next;
    return role;
  });
  let set = best.indexOf(Math.max(...best));
  const filled = roles.map(() => null);
  for (let k = players.length - 1; k >= 0; k--) {
    const i = took[k][set];
    if (i >= 0) { filled[i] = players[k]; set ^= 1 << i; }
  }
  const total = roles.reduce((s, _, i) => s + roleWeight(i), 0);
  const got = roles.reduce((s, r, i) => s + (filled[i] ? roleMatch(filled[i], r) * roleWeight(i) : 0), 0);
  return { filled, percent: total ? Math.round(100 * got / total) : 0 };
}

/** Three players per open role. Two identical open roles get different players. */
export function suggestFor(openRoles, candidates, each = 3) {
  const seen = {};
  const ranked = [...candidates].sort((a, b) => matchScore(b) - matchScore(a));
  return openRoles.map(role => {
    const key = role.bucket + role.family, from = seen[key] ?? 0;
    seen[key] = from + each;
    return ranked.filter(p => p.bucket === role.bucket && (role.family === "Role" || p.family === role.family)).slice(from, from + each);
  });
}

/**
 * Each shortlisted player goes under the one open role they match best (on a tie, the role with
 * the fewest so far, best player first). Whoever matches none, or has no type yet, is in `other`.
 */
export function placeShortlist(openRoles, shortlisted) {
  const byRole = openRoles.map(() => []), other = [];
  for (const p of [...shortlisted].sort((a, b) => matchScore(b) - matchScore(a))) {
    const match = openRoles.map(r => (p.hasType ? roleMatch(p, r) : 0));
    const best = match.reduce((k, m, i) =>
      (m >= MIN_MATCH && (k < 0 || m > match[k] || (m === match[k] && byRole[i].length < byRole[k].length)) ? i : k), -1);
    (best < 0 ? other : byRole[best]).push(p);
  }
  return { byRole, other };
}

/** Skills a group really improved: clearly above expectation, for most players, and in the plain number too. */
export function clearGains(group) {
  return group.s.filter(([i, gain, n, beat, before, after]) =>
    gain >= 2 && beat / n >= 0.55 && (SKILLS[i].lower ? after < before : after > before));
}
