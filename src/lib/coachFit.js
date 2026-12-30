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
/** The five metrics and the plain stats a player is compared on, in the order the rows carry them. */
export const METRICS = ["sei", "ath", "ris", "dds", "cdi"];
export const STATS = ["ppg", "rpg", "apg", "usg", "ast_tov", "fg_pct", "3p_pct", "ft_pct"];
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
  const [fit, b, f, final, overall, minutes, ...pct] = row;
  return { fit, bucket: BUCKETS[b], family: FAMILIES[f], finalSeason: !!final, overall, minutes, pct };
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
/** Top-eight rows -> roles: who held each one, their minutes, metric percentiles and plain stats. Most minutes first. */
export const rolesOf = eight => eight.e.map(([was, bucket, family, archetype, minutes, pct, stats]) =>
  ({ was, bucket, family, archetype, minutes, pct, stats }));

const SKILL_SHARE = 0.7;      // the rest is position and type
const DEFAULT_MINUTES = 20;   // a role with no minutes on file
/** A role covered less than this still needs someone. */
export const NEED = 0.6;

/** 0-1: 60% position (one step away counts half), 40% type. A "Role" spot takes any type. 0 when two positions away. */
export function roleMatch(player, role) {
  const steps = Math.abs(BUCKETS.indexOf(player.bucket) - BUCKETS.indexOf(role.bucket));
  if (steps > 1) return 0;
  return (steps ? 0.3 : 0.6) + (role.family === "Role" || player.family === role.family ? 0.4 : 0);
}

/**
 * 0-1: how close a player comes to the one who held the role, metric by metric. Only falling short
 * counts, and it counts most where that player was strong. null when either has no metrics.
 */
export function skillMatch(player, role) {
  let short = 0, all = 0;
  METRICS.forEach((_, i) => {
    const had = role.pct?.[i], has = player.pct?.[i];
    if (had == null || has == null) return;
    short += (had + 20) * Math.max(0, had - has);
    all += (had + 20) * 100;
  });
  return all ? 1 - short / all : null;
}

/** 0-1: how much of a past player's role this player covers: their share of the minutes x how well they match. */
export function roleScore(player, role) {
  const match = roleMatch(player, role), skill = skillMatch(player, role);
  if (!match) return 0;
  const minutes = Math.min(1, (player.minutes || 0) / (role.minutes || DEFAULT_MINUTES));
  return minutes * (skill == null ? match : SKILL_SHARE * skill + (1 - SKILL_SHARE) * match);
}

/**
 * Best possible way to fill the roles, each player used once. Returns { filled: player or null per
 * role, scores: 0-100 per role, percent }, where percent is the scores weighted by the minutes each
 * role had. Exact (every set of filled roles is tried), so player order never changes it.
 */
export function fillRoles(players, roles) {
  const size = 1 << roles.length, weight = roles.map(r => r.minutes || DEFAULT_MINUTES);
  const table = players.map(p => roles.map(r => roleScore(p, r)));
  let best = new Array(size).fill(-1);
  best[0] = 0;
  const took = table.map(m => {
    const next = best.slice(), role = new Array(size).fill(-1);
    for (let set = 0; set < size; set++) {
      if (best[set] < 0) continue;
      roles.forEach((_, i) => {
        if (set >> i & 1 || !m[i]) return;
        const with_ = set | 1 << i, score = best[set] + m[i] * weight[i];
        if (score > next[with_]) { next[with_] = score; role[with_] = i; }
      });
    }
    best = next;
    return role;
  });
  const top = Math.max(...best);
  let set = best.indexOf(top);
  const filled = roles.map(() => null), scores = roles.map(() => 0);
  for (let k = players.length - 1; k >= 0; k--) {
    const i = took[k][set];
    if (i >= 0) { filled[i] = players[k]; scores[i] = Math.round(100 * table[k][i]); set ^= 1 << i; }
  }
  const total = weight.reduce((s, w) => s + w, 0);
  return { filled, scores, percent: total ? Math.round(100 * top / total) : 0 };
}

/** The roles with these players in them (one or null per role), in the shape fillRoles returns. */
export function scoreLineup(filled, roles) {
  const weight = roles.map(r => r.minutes || DEFAULT_MINUTES), total = weight.reduce((s, w) => s + w, 0);
  const scores = roles.map((r, i) => (filled[i] ? roleScore(filled[i], r) : 0));
  return { filled, scores: scores.map(v => Math.round(100 * v)),
    percent: total ? Math.round(100 * scores.reduce((s, v, i) => s + v * weight[i], 0) / total) : 0 };
}

/** Put a player (an id, or null to empty it) in role i. Someone already in another role swaps with whoever was there. */
export function placeIn(lineup, i, id) {
  const from = id == null ? -1 : lineup.indexOf(id);
  return lineup.map((now, k) => (k === i ? id : k === from ? lineup[i] : now));
}

/**
 * Who to look at for a role, best first: half how much of it they'd cover, half fit and overall.
 * Same position and type, unless `anyType`, which takes everyone who could cover part of it.
 */
export function playersForRole(role, candidates, anyType = false) {
  return candidates
    .filter(p => anyType || (p.bucket === role.bucket && (role.family === "Role" || p.family === role.family)))
    .map(p => ({ p, score: roleScore(p, role) }))
    .filter(x => x.score > 0)
    .sort((a, b) => (50 * b.score + matchScore(b.p) / 2) - (50 * a.score + matchScore(a.p) / 2))
    .map(x => x.p);
}

/**
 * What a conference pays by role: { starter, bench }, the price three in four of its players cost
 * less than. Starters are each team's top five in minutes, bench the next three. null when unknown.
 * `players` = [{ team, minutes, price }]. Worked out from the board, so it follows every price update.
 */
export function typicalPrices(players) {
  const teams = new Map();
  for (const p of players) if (p.minutes > 0 && p.price > 0) teams.set(p.team, [...(teams.get(p.team) ?? []), p]);
  const starters = [], bench = [];
  for (const list of teams.values()) {
    list.sort((a, b) => b.minutes - a.minutes).slice(0, 8).forEach((p, i) => (i < 5 ? starters : bench).push(p.price));
  }
  const top = prices => (prices.length
    ? Math.round(prices.sort((a, b) => a - b)[Math.floor(0.75 * (prices.length - 1))] / 10000) * 10000 : null);
  return { starter: top(starters), bench: top(bench) };
}

/** Skills a group really improved: clearly above expectation, for most players, and in the plain number too. */
export function clearGains(group) {
  return group.s.filter(([i, gain, n, beat, before, after]) =>
    gain >= 2 && beat / n >= 0.55 && (SKILLS[i].lower ? after < before : after > before));
}
