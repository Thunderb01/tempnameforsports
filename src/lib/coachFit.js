// Coach profiles: names, fit, Program Value and the Sandbox's role matching.
// Rows come from coach_profiles.py (coach_profiles.profile). Men's only.
// Pure module, tested by scripts/test-coach-fit.mjs, which also checks the
// lists below against coach_profiles.py: both sides refer to them by position.

import { overallFor } from "./display.js";   // relative: the plain-node test imports this file
import { STYLE_TRAITS } from "./playerMatch.js";

export const BUCKETS  = ["Guard", "Wing", "Forward", "Big"];
export const FAMILIES = ["Playmaker", "Scorer", "Shooter", "Rim", "Defender", "Connector", "Star", "Role"];
export const TRAITS = [
  "Scoring efficiency", "Playmaking", "Defense", "Athleticism", "Rim & paint", "Tough shot-making", "Usage",
  "Threes taken", "3-point accuracy", "Shots at the rim", "Assist rate", "Steals", "Blocks",
  "Offensive rebounding", "Defensive rebounding", "Height",
];
/** The five metrics and the plain stats a player is compared on, in the order the rows carry them. */
export const METRICS = ["sei", "ath", "ris", "dds", "cdi"];
export const SKILL_LABELS = ["Scoring", "Athleticism", "Rim impact", "Defending", "Playmaking"];
export const STATS = ["ppg", "rpg", "apg", "usg", "ast_tov", "fg_pct", "3p_pct", "ft_pct"];
export const SKILLS = [
  { key: "ts",  label: "Scoring efficiency",      show: v => `${v.toFixed(0)}% TS` },
  { key: "rim", label: "Finishing at the rim",    show: v => `${v.toFixed(0)}%` },
  { key: "tp",  label: "3-point shooting",        show: v => `${v.toFixed(0)}%` },
  { key: "tpr", label: "Threes attempted",        show: v => `${v.toFixed(1)} per 40`, per40: true },
  { key: "ft",  label: "Free throws",             show: v => `${v.toFixed(0)}%` },
  { key: "ast", label: "Passing",                 show: v => `${v.toFixed(0)}% assist rate` },
  { key: "to",  label: "Taking care of the ball", show: v => `${v.toFixed(0)}% turnovers`, lower: true },
  { key: "orb", label: "Offensive rebounding",    show: v => `${v.toFixed(0)}%` },
  { key: "drb", label: "Defensive rebounding",    show: v => `${v.toFixed(0)}%` },
  { key: "stl", label: "Steals",                  show: v => `${v.toFixed(1)}%` },
  { key: "blk", label: "Blocks",                  show: v => `${v.toFixed(1)}%` },
  { key: "pf",  label: "Avoiding fouls",          show: v => `${v.toFixed(1)} per 40`, lower: true, per40: true },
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
  const [fit, b, f, final, overall, minutes, ...rest] = row, pct = rest.slice(0, METRICS.length);
  return { fit, bucket: BUCKETS[b], family: FAMILIES[f], finalSeason: !!final, overall, minutes, pct, proj: rest[METRICS.length] ?? null, bpm: rest[METRICS.length + 1] ?? null, prod: rest[METRICS.length + 2] ?? null, style: rest[METRICS.length + 3] ?? null };
}

/** What a player is worth to this program, as opposed to the market price. The name shown to coaches. */
export const PROGRAM_VALUE = "Program Value";
// The most each reason can move a price. Fit's cap is small because its measured effect is.
export const MAX_FIT_PCT  = 8;    // MAX_FIT_PCT in coach_profiles.py

/**
 * What a coach's record says about a player like this, for the Program Value pop-up: { coach, seasons, jobs, thin, fit,
 * done: 1 / -1 when that type has clearly done better / worse for them than usual, else 0, names: who they were }.
 */
export function styleHistory(profile, player) {
  if (!profile) return null;
  const type = profile.types?.find(t => t.b === player.bucket && t.f === player.family);
  return { coach: profile.coach, seasons: profile.yrs ?? new Set(profile.jobs.flatMap(j => Array.from({ length: j.b - j.a + 1 }, (_, i) => j.a + i))).size,
    jobs: [...new Set(profile.jobs.map(j => j.r))].sort().reverse(), thin: !!profile.thin, fit: player.fit ?? null, done: !type || Math.abs(type.perf) < 3 ? 0 : Math.sign(type.perf),
    names: (type?.ex ?? []).map(e => e[0]).filter(n => n !== player.name).slice(0, 3) };
}

/** % this coach should move a player's price for style. 0 when fit is unknown. */
export function fitPct(profile, player) {
  if (player?.fit == null) return 0;
  return Math.round(MAX_FIT_PCT * 10 * (2 * player.fit / 100 - 1) * (profile.cf?.[player.bucket] ?? 0)) / 10;
}
/**
 * What each level pays for a player's impact, from every priced player on the board:
 * { HM: { bench, floor, rate }, ... }. `bench` is a deep-bench player's projected impact there (only 1 in 20
 * rate lower). `rate` is dollars per point above that, per minute a game. It's set so a level's
 * players are worth, all together, exactly what the market pays for them. `floor` is the middle price
 * of its deep-bench players: even they aren't free.
 * players = [{ tier, proj, minutes, price }].
 */
export function impactPrices(players) {
  const out = {};
  for (const tier of new Set(players.map(p => p.tier))) {
    const rows = players.filter(p => p.tier === tier && p.proj != null && p.minutes > 0 && p.price > 0);
    if (rows.length < 50) continue;
    const bench = rows.map(p => p.proj).sort((a, b) => a - b)[Math.floor(0.05 * (rows.length - 1))];
    const points = rows.reduce((t, p) => t + Math.max(0, p.proj - bench) * p.minutes, 0);
    const low = rows.filter(p => p.proj <= bench).map(p => p.price).sort((a, b) => a - b);
    if (points > 0) out[tier] = { bench, floor: low[Math.floor(low.length / 2)], rate: rows.reduce((t, p) => t + p.price, 0) / points };
  }
  return out;
}

/**
 * Program Value: what this level pays for the impact a player is projected to add over `minutes` a game,
 * moved for style fit. `scale` = the program's budget next to a normal one at its level; `cap` = the most
 * it would pay one player. Never below the level's `floor`. Returns the steps too, so the page can show how it got there.
 */
export function valueToProgram({ proj, minutes, fit = 0, level, scale = 1, cap = Infinity }) {
  if (proj == null || !level) return null;
  const above = Math.max(0, proj - level.bench), rate = level.rate * scale, base = above * minutes * rate;
  const full = base * (1 + fit / 100), floor = (level.floor ?? 0) * scale, value = Math.min(cap, Math.max(full, floor));
  return { value: Math.round(value / 1000) * 1000, above, minutes, rate, base, fit, bench: level.bench, floor, floored: full < floor, capped: full > cap };
}

/** Points a game a player adds over a deep-bench player in this many minutes. Impact is per 100 possessions; a game has about 70. */
export const pointsAdded = ({ above, minutes }) => above * (minutes / 40) * 0.7;

// Players who move down a level land this far below their projection, per level (1,267 moves, 2011-2026):
// impact partly measures the team around them. Players moving up aren't adjusted.
const STEP_DOWN = 0.8, PROD_STEP_DOWN = 0.1, TIER_ORDER = ["LM", "MM", "HMM", "HM"];
/** What to take off a player's projected impact when they'd come down from `from` to `to` (NIL tier keys). 0 or less. */
export const stepDown = (from, to) => -STEP_DOWN * levelsDown(from, to) || 0;
const levelsDown = (from, to) => Math.max(0, TIER_ORDER.indexOf(from) - TIER_ORDER.indexOf(to));
/** The same for `prod`, which moves less because Overall does. */
export const prodStepDown = (from, to) => -PROD_STEP_DOWN * levelsDown(from, to) || 0;

const LEVELS = ["LM", "MM", "MM+", "HM"];
const levelOf = label => LEVELS.indexOf(String(label ?? "").split(" ")[0]);

/** Could this player realistically play here? Projected at this level, or below it with a ceiling that reaches it. */
export function isRealistic(player, level) {
  const here = LEVELS.indexOf(level), now = levelOf(player.projectedLevel);
  return now >= 0 && (now === here || (now < here && levelOf(player.projectedLevelCeiling) >= here));
}

// ── The Sandbox: a roster against a top eight that worked ────────────────────

/** Past top eights to aim for: the coach's own best, or good teams at the level when there are fewer than two. */
export function blueprints(profile) {
  const own = (profile.bp ?? []).map(s => profile.t8.find(q => q.s === s)).filter(Boolean).map(q => ({ ...q, own: true }));
  return own.length >= 2 ? own : [...own, ...(profile.lb ?? [])].slice(0, 4);
}
/**
 * Top-eight rows -> roles: who held each one, their minutes, metric percentiles, plain stats, impact (BPM), Overall and
 * production (`prod`, below). Most minutes first. `style` = percentiles in STYLE_TRAITS order. `here` = the production that would stand out as much at the coach's
 * level now, null when the season was at that level.
 */
export const rolesOf = eight => eight.e.map(([was, bucket, family, archetype, minutes, pct, stats, bpm = null, ovr = null, prod = null, here = null, style = null]) =>
  ({ was, bucket, family, archetype, minutes, pct, stats, bpm, ovr, prod, here, style }));
/** `sandbox.plan` when the coach is rebuilding today's roster, the default, not aiming for a past lineup. */
export const REBUILD = "now";
/**
 * Today's eight most-used players as roles, each held by the player himself (`id`), so a spot only opens when
 * he leaves. His production is next season's projection. `spots` = the ids in the order saved with a lineup placed
 * by hand, used while they're all still on the team, so new minutes don't move anyone.
 */
export function todaysRoles(players, spots) {
  const kept = spots?.map(id => players.find(p => p.id === id));
  const eight = kept?.length && kept.every(Boolean) ? kept
    : players.filter(p => p.minutes > 0).sort((a, b) => b.minutes - a.minutes).slice(0, 8);
  return eight.map(p => ({ id: p.id, was: p.name, bucket: p.bucket, family: p.family, archetype: p.archetype, minutes: p.minutes,
    pct: p.pct, bpm: p.bpm ?? null, ovr: overallFor(p), prod: p.prod ?? null, here: null, proj: p.proj ?? null, style: p.style ?? null }));
}
/**
 * A past season outside the coach profiles as a role, for Player Finder. `row` = { name, archetype, base, group, pct,
 * minutes, ovr, bpm, style, from: its level }; `to` = the coach's level; `averages` = src/data/finderProduction.json.
 */
export function pastRole({ season, group, base, from, name, ...row }, to, { seasons, families, usual }) {
  const bucket = BUCKETS.find(b => b.toLowerCase() === group), year = seasons[season];
  const prod = !year || row.ovr == null || row.bpm == null ? null : ((row.ovr - year[0]) / year[1] + (row.bpm - year[2]) / year[3]) / 2;
  return { ...row, was: name, bucket, family: families[base] ?? "Role", prod,
    here: prod == null || !to || from === to ? null : prod + usual[bucket][to] - usual[bucket][from] };
}
/** The same season as the coach profile already has it, when it was one of the teams on file. Null otherwise. */
export function roleOnFile(profile, { name, team, season }) {
  const eight = [...profile.t8, ...(profile.ty ?? []), ...(profile.lb ?? [])].find(q => q.t === team && q.s === season);
  return (eight && rolesOf(eight).find(r => r.was === name)) ?? null;
}
/** Everyone in his own spot, then the best way to fill the ones left open. Same shape as fillRoles. */
export const keepSpots = (players, roles) => scoreProduction(pairUp(players, roles, fillProduction).map(x => x.you), roles);
/** The school's own past teams, newest first, whoever coached them. */
export const teamSeasons = profile => [...profile.t8.filter(q => q.t === profile.team), ...(profile.ty ?? [])]
  .filter(q => q.m != null).sort((a, b) => b.s - a.s).slice(0, 5);
/** Last name without a suffix. */
export const lastName = n => n.replace(/,? (Jr\.?|Sr\.?|II|III|IV)$/, "").split(" ").pop();
/**
 * The production to match in a role, read at the coach's level. `prod` is half Overall and half BPM, in standard
 * deviations from an average rotation player (add_production in coach_profiles.py). BPM alone rewards good teammates.
 * A player's own `prod` is projected for next season.
 */
export const roleProd = role => role?.here ?? role?.prod ?? null;

const SKILL_SHARE = 0.7;      // the rest is position
const DEFAULT_MINUTES = 20;   // a role with no minutes on file

const stepsAway = (a, b) => Math.abs(BUCKETS.indexOf(a.bucket) - BUCKETS.indexOf(b.bucket));
/** 0-1: the position. One step away counts half, two not at all. */
export const roleMatch = (player, role) => [1, 0.5][stepsAway(player, role)] ?? 0;

// How a player plays, next to whoever held the role: 60% the style stats, 40% the type. On the stats, two random
// players at a position are about 52 alike and a player's own next season is 72 (2010-2026), so those are 0 and 1.
const TYPE_SHARE = 0.4, UNALIKE = 52, ALIKE = 72;
const styleGaps = (player, role) => STYLE_TRAITS.map((t, i) => ({ t, gap: player.style?.[i] == null || role.style?.[i] == null ? null : player.style[i] - role.style[i] }))
  .filter(x => x.gap != null);
/** 0-1. Being different counts against a player in either direction. On type alone when either has no style stats. */
export function styleMatch(player, role) {
  const steps = stepsAway(player, role), gaps = styleGaps(player, role);
  if (steps > 1) return 0;
  const type = role.family === "Role" || player.family === role.family ? (steps ? 0.5 : 1) : 0;
  if (!gaps.length) return type;
  const alike = 100 - 1.25 * Math.sqrt(gaps.reduce((t, { gap }) => t + gap * gap, 0) / gaps.length);
  return TYPE_SHARE * type + (1 - TYPE_SHARE) * Math.min(1, Math.max(0, (alike - UNALIKE) / (ALIKE - UNALIKE)));
}
/** The clearest differences in how they play, biggest first: ["higher three-point volume", "shorter"]. */
export const styleDifferences = (player, role, n = 3) => styleGaps(player, role).filter(x => Math.abs(x.gap) >= 25)
  .sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap)).slice(0, n)
  .map(({ t, gap }) => (t.key === "height" ? (gap > 0 ? "taller" : "shorter") : `${gap > 0 ? "higher" : "lower"} ${t.words}`));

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

/** 0-1: how much of a past player's job this player covers: their share of the minutes x their skills and position. */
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
export function fillRoles(players, roles, score = roleScore) {
  const size = 1 << roles.length, weight = roles.map(r => r.minutes || DEFAULT_MINUTES);
  const table = players.map(p => roles.map(r => score(p, r)));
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
export function scoreLineup(filled, roles, score = roleScore) {
  const weight = roles.map(r => r.minutes || DEFAULT_MINUTES), total = weight.reduce((s, w) => s + w, 0);
  const scores = roles.map((r, i) => (filled[i] ? score(filled[i], r) : 0));
  return { filled, scores: scores.map(v => Math.round(100 * v)),
    percent: total ? Math.round(100 * scores.reduce((s, v, i) => s + v * weight[i], 0) / total) : 0 };
}

/** Put a player (an id, or null to empty it) in role i. Someone already in another role swaps with whoever was there. */
export function placeIn(lineup, i, id) {
  const from = id == null ? -1 : lineup.indexOf(id);
  return lineup.map((now, k) => (k === i ? id : k === from ? lineup[i] : now));
}

// ── One score for a player in a role ─────────────────────────────────────────
/** The name coaches see. */
export const PRODUCTION = "Production score";
// 100% = as good as the player who held it, plays the same way and does the whole job. Playing the same way counts nearly
// as much as being as good (the owner's rule): on quality and coverage alone, 58% of same-position pairs got full marks for
// fit, so a three-point shooter scored 82% for a slasher's spot. Tested on 14,800 pairings of a past opening and a transfer
// who joined, 2016-2026: weighing style this much picks who'll produce more 61% of the time, against 65% without it.
export const PRODUCTION_LEVEL = 45, PRODUCTION_STYLE = 40, PRODUCTION_ROLE = 15;
const NOTHING_LIKE = 2;    // this far below the holder's production earns nothing for quality; each point above adds as fast
const MOST_LEVEL = 65;     // so a score tops out at 120%
/** Covering this much of the job earns all of its points: past that, only being better or more alike helps. */
export const ENOUGH_ROLE = 0.7;
/** A role scoring less than this still needs someone. */
export const NEED_SCORE = 60;

/**
 * The role as this player would fill it. A coach can want another archetype in a spot (`role.wants` =
 * [{ key, bucket, family }]): it keeps its minutes and the production to match, but nobody has to resemble the one who held it.
 */
export function wantedRole(player, role) {
  if (!role.wants?.length) return role;
  const options = role.wants.map(({ bucket, family }) => ({ ...role, bucket, family, pct: null, style: null, wants: null }));
  const suits = r => styleMatch(player, r) + roleScore(player, r);
  return options.reduce((best, r) => (suits(r) > suits(best) ? r : best));
}
/** A role's name, as the coach wants it now. */
export const roleName = role => (role.wants?.length ? role.wants.map(w => w.key.split(": ").pop()).join(" or ") : typeName(role.bucket, role.family));

/**
 * How much of a role a player would give, where 100 = the player who held it: { score, level, style, fits, covers: roleScore,
 * gap: production above theirs }. `level` (how good) + `style` (plays the same way) + `fits` (does the job) = score. Without
 * the role's production `level` is null and the other two fill the 100; without the player's, it's 0. In their own spot = 100 (`own`).
 */
export function productionScore(player, wanted) {
  const role = wantedRole(player, wanted), covers = roleScore(player, role), target = roleProd(role);
  if (role.id && player.id === role.id) return { score: 100, own: true, level: PRODUCTION_LEVEL, style: PRODUCTION_STYLE, fits: PRODUCTION_ROLE, covers, gap: 0 };
  const gap = target == null || player.prod == null ? null : player.prod - target;
  const share = target == null ? 100 / (PRODUCTION_STYLE + PRODUCTION_ROLE) : 1;
  const style = Math.round(share * PRODUCTION_STYLE * styleMatch(player, role));
  const fits = Math.round(share * PRODUCTION_ROLE * Math.min(1, covers / ENOUGH_ROLE));
  const level = target == null ? null : gap == null ? 0
    : Math.round(Math.min(MOST_LEVEL, Math.max(0, PRODUCTION_LEVEL * (1 + gap / NOTHING_LIKE))));
  return { score: style + fits + (level ?? 0), level, style, fits, covers, gap };
}
/** Whether a player is at least as good as whoever held the role. */
export const asGood = (player, role) => (productionScore(player, role).gap ?? -1) >= 0;
const production = (player, role) => productionScore(player, role).score / 100;
/** fillRoles and scoreLineup on the production score. Filling never puts anyone two positions away. */
export const fillProduction = (players, roles) => fillRoles(players, roles, (p, r) => (productionScore(p, r).covers ? production(p, r) : 0));
export const scoreProduction = (filled, roles) => scoreLineup(filled, roles, production);

/** Who to look at for a role, best production score first. `anyone` keeps players who cover none of it, for when the coach picked an archetype. */
export function playersForRole(role, candidates, anyone = false) {
  return candidates.map(p => ({ p, s: productionScore(p, role) })).filter(x => anyone || x.s.covers > 0)
    .sort((a, b) => b.s.score - a.s.score || (b.p.prod ?? -99) - (a.p.prod ?? -99)).map(x => x.p);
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

// ── Comparing whole teams ────────────────────────────────────────────────────
// A team = { strength, skills: one 0-100 per metric, players }. Strength is points per 100 possessions
// against an average team, from its eight most-used players.

const average = (rows, value) => {
  const known = rows.filter(r => value(r) != null), total = known.reduce((s, r) => s + r.minutes, 0);
  return total ? known.reduce((s, r) => s + value(r) * r.minutes, 0) / total : null;
};
const skillsOf = rows => METRICS.map((_, i) => average(rows, r => r.pct?.[i]));
/** Projected impact, averaged over minutes, to team strength. Fitted on next-season results, 2016-2026 (r = 0.89). */
const toStrength = impact => 4.65 * impact - 2.34;

/** Every team on the board as it plays now, best first. `bpm` is each player's projected impact. */
export function currentTeams(board, profile) {
  const teams = new Map();
  for (const p of board) {
    const read = p.team && fitFor(profile, p.id);
    if (read?.proj == null || !read.minutes) continue;
    if (!teams.has(p.team)) teams.set(p.team, { team: p.team, conf: p.conf, players: [] });
    teams.get(p.team).players.push({ id: p.id, name: p.name, ...read, bpm: read.proj });
  }
  return [...teams.values()].filter(t => t.players.length >= 5).map(t => {
    const players = t.players.sort((a, b) => b.minutes - a.minutes).slice(0, 8);
    return { ...t, players, strength: toStrength(average(players, p => p.proj)), skills: skillsOf(players) };
  }).sort((a, b) => b.strength - a.strength);
}
/** A finished season: its real scoring margin, and the eight who played most. */
export function pastTeam(eight) {
  const players = rolesOf(eight);
  return { strength: eight.m, skills: skillsOf(players), players };
}
/** Typical impact off the bench across these teams, which stands in for an open role. */
export function benchLevel(teams) {
  const all = teams.flatMap(t => t.players.slice(5).map(p => p.proj)).sort((a, b) => a - b);
  return all.length ? all[Math.floor(all.length / 2)] : 0;
}
/** How much of a past or current team a lineup gives, 100 = all of it: each of theirs against the one of yours who does the job best. */
export const shareOf = (filled, theirs) => scoreProduction(pairUp(filled.filter(Boolean), theirs, fillProduction).map(x => x.you), theirs).percent;
/** The Sandbox lineup as a team, everyone playing their role's minutes. */
export function lineupTeam(filled, roles, bench) {
  const rows = roles.map((r, i) => ({ minutes: r.minutes || DEFAULT_MINUTES, proj: filled[i]?.proj ?? bench, pct: filled[i]?.pct }));
  return { strength: toStrength(average(rows, r => r.proj)), skills: skillsOf(rows) };
}
/** Where a strength would place among these teams, 1 = best. */
export const rankAmong = (strength, teams) => 1 + teams.filter(t => t.strength > strength).length;

/** Another team's players, each beside the one of yours most like them: [{ them, you }]. Someone on both is paired with themselves. */
export function pairUp(yours, theirs, fill = fillRoles) {
  const same = theirs.map(t => (t.id && yours.find(p => p.id === t.id)) || null);
  const left = theirs.filter((_, i) => !same[i]);
  const { filled } = fill(yours.filter(p => !same.includes(p)), left);
  return theirs.map((t, i) => ({ them: t, you: same[i] ?? filled[left.indexOf(t)] }));
}

/** Skills a group really improved: clearly above expectation, for most players, and in the plain number too. */
export const clearGains = group => aboveExpected(group).filter(improved);
/** Skills that beat expectation just as clearly without the plain number rising: similar players slipped more. */
export const heldUp = group => aboveExpected(group).filter(r => !improved(r));
const aboveExpected = group => group.s.filter(([, gain, n, beat]) => gain >= 2 && beat / n >= 0.55);
const improved = ([i, , , , before, after]) => (SKILLS[i].lower ? after < before : after > before);

/** A skill's average as shown beside what was expected: one decimal, so small differences are visible. */
export const skillValue = (i, v) => (v == null ? "–" : v.toFixed(1) + (SKILLS[i].per40 ? "" : "%"));
/** 1 = better than expected, -1 = worse, 0 = the same as shown. */
export const againstExpected = (i, actual, expected) =>
  expected == null ? 0 : Math.sign(Number(actual.toFixed(1)) - Number(expected.toFixed(1))) * (SKILLS[i].lower ? -1 : 1);
