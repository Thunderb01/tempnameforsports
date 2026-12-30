import { BoardFreshness } from "@/components/BoardFreshness";
import { useState, useEffect, useMemo, useRef, memo, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { createPortal } from "react-dom";
import { SiteHeader }       from "@/components/SiteHeader";
import { PlayerCard }       from "@/components/PlayerCard";
import { PlayerModal }      from "@/components/PlayerModal";
import { RosterSandbox }    from "@/components/coach/RosterSandbox";
import { SkillProfile }     from "@/components/SkillProfile";
import { IntlPlayerModal }  from "@/components/IntlPlayerModal";
import { useAuth }          from "@/hooks/useAuth";
import { useRosterBoard }   from "@/hooks/useRosterBoard";
import { useAdminTeam }     from "@/hooks/useAdminTeam";
import { useAppSettings }   from "@/hooks/useAppSettings";
import { useCoachNames, useCoachProfile } from "@/hooks/useCoachProfile";
import { TeamAutocomplete } from "@/components/TeamAutocomplete";
import { supabase }         from "@/lib/supabase";
import { exportRosterPDF }  from "@/lib/exportRoster";
import { track }            from "@/lib/track";
import { money, letterGrade, gradeColor } from "@/lib/display";
import { MultiSelectFilter, RangeFilter, FilterChips, parseHeight, formatHeight, playerHeightInches } from "@/components/Filters";
import { normalizeYear } from "@/lib/yearLookup";
import { fitFor } from "@/lib/coachFit";
import { getTeamConference, getCanonicalTeamName } from "@/lib/teamLookup";
import { LEAVING_PLAYER_STATUSES } from "@/lib/playerStatus";
import { teamBudgetForConference, currentTeamBudget, nilFieldsFromRow, LEGACY_PLAYER_CEILING, HM_RATING_CEILING, ratingDollars } from "@/lib/nilBudget";
import {
  POSITIONS, DEFAULT_STARTER_COUNTS, positionsFor, positionLabel,
  slotWeight, assignToPositions, computeOptimalLineup, scoreRoster,
} from "@/lib/positions";

// Absolute thresholds calibrated against portal rankings score distribution
function rosterGrade(score) {
  if (score >= 7000000) return { label: "A+", color: "#4ade80" };
  if (score >= 5500000) return { label: "A",  color: "#4ade80" };
  if (score >= 4500000) return { label: "A-", color: "#86efac" };
  if (score >= 3800000) return { label: "B+", color: "#a3e635" };
  if (score >= 3200000) return { label: "B",  color: "#bef264" };
  if (score >= 2600000) return { label: "B-", color: "#d9f99d" };
  if (score >= 2100000) return { label: "C+", color: "#fde68a" };
  if (score >= 1600000) return { label: "C",  color: "#fcd34d" };
  if (score >= 1100000) return { label: "C-", color: "#fbbf24" };
  if (score >= 600000)  return { label: "D",  color: "#fb923c" };
  return { label: "F", color: "#f87171" };
}

// ── Retention badge ───────────────────────────────────────────────────────────
const RETENTION = {
  returning:       { label: "Returning",       color: "#4ade80" },
  undecided:       { label: "Undecided",       color: "#f5a623" },
  graduating:      { label: "Graduating",      color: "#9ca3af" },
  entering_portal: { label: "Entering Portal", color: "#e05c5c" },
  entering_draft:  { label: "Entering Draft",  color: "#a78bfa" },
  transferred:     { label: "Transferred",     color: "#94a3b8" },
};

function RetentionBadge({ value, onChange }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, right: 0 });
  const [hovered, setHovered] = useState(null);
  const btnRef = useRef();
  const dropRef = useRef();
  const { label, color } = RETENTION[value] || RETENTION.returning;

  useEffect(() => {
    if (!open) return;
    const clickHandler = e => {
      const inBadge = btnRef.current?.closest("[data-retention-badge]")?.contains(e.target);
      const inDrop  = dropRef.current?.contains(e.target);
      if (!inBadge && !inDrop) setOpen(false);
    };
    const scrollHandler = () => setOpen(false);
    document.addEventListener("mousedown", clickHandler);
    window.addEventListener("scroll", scrollHandler, true);
    return () => {
      document.removeEventListener("mousedown", clickHandler);
      window.removeEventListener("scroll", scrollHandler, true);
    };
  }, [open]);

  function handleOpen() {
    if (!open && btnRef.current) {
      const r = btnRef.current.getBoundingClientRect();
      setPos({ top: r.bottom + 4, right: window.innerWidth - r.right });
    }
    setOpen(v => !v);
  }

  return (
    <div data-retention-badge="" style={{ position: "relative", display: "inline-block" }} onClick={e => e.stopPropagation()}>
      <button ref={btnRef} onClick={handleOpen} style={{
        display: "flex", alignItems: "center", gap: 5,
        background: color, border: `1px solid ${color}`,
        borderRadius: 12, padding: "2px 8px 2px 6px", fontSize: 11,
        fontWeight: 600, color: "#0e1521", cursor: "pointer", whiteSpace: "nowrap",
      }}>
        <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#0e152180", flexShrink: 0 }} />
        {label}
      </button>
      {open && createPortal(
        <div ref={dropRef} style={{
          position: "fixed", top: pos.top, right: pos.right, zIndex: 9999,
          background: "#111827", border: "1px solid #374151",
          borderRadius: 8, overflow: "hidden", minWidth: 160,
          boxShadow: "0 8px 24px rgba(0,0,0,.95)",
        }}>
          {Object.entries(RETENTION).map(([key, { label: lbl, color: c }]) => (
            <button key={key}
              onClick={() => { onChange(key); setOpen(false); }}
              onMouseEnter={() => setHovered(key)}
              onMouseLeave={() => setHovered(null)}
              style={{
                display: "flex", alignItems: "center", gap: 8,
                width: "100%", padding: "7px 12px", fontSize: 12,
                background: hovered === key ? "#2d3748" : value === key ? "#1f2937" : "#111827",
                color: c, cursor: "pointer", border: "none", textAlign: "left",
              }}>
              <span style={{ width: 7, height: 7, borderRadius: "50%", background: c, flexShrink: 0 }} />
              {lbl}
            </button>
          ))}
        </div>,
        document.body
      )}
    </div>
  );
}

// ── NIL input — local state, commits on blur only ────────────────────────────
const NilInput = memo(function NilInput({ value, onCommit }) {
  const [local, setLocal] = useState(value ?? 0);
  useEffect(() => { setLocal(value ?? 0); }, [value]);
  return (
    <div className="offer" onClick={e => e.stopPropagation()}>
      <label>NIL</label>
      <input className="input" type="number" min="0" step="1000"
        value={local}
        onChange={e => setLocal(e.target.value)}
        onBlur={e => onCommit(e.target.value)} />
      <span className="muted">{money(Number(local) || 0)}</span>
    </div>
  );
});

// ── Custom players (freshmen / redshirts) ────────────────────────────────────
const CustomPlayersSection = memo(function CustomPlayersSection({ customPlayers, freshmanTiers = [], onAdd, onRemove, onNilChange, onNilBlur, activeTeam, userId }) {
  const nameRef = useRef(); const posRef = useRef(); const yearRef = useRef(); const nilRef = useRef(); const tierRef = useRef();
  const tierColorByName = Object.fromEntries(freshmanTiers.map(t => [t.name, t.color || "#fbbf24"]));
  return (
    <>
      <div className="section-divider">Freshmen / Redshirts</div>
      <div style={{ padding: "0 14px 8px", fontSize: 11, opacity: .5, fontStyle: "italic" }}>
        Freshman impact, BTP metrics, and NIL valuations are projections / estimates, not verified data.
      </div>
      {customPlayers.map(p => (
        <div key={p.id} className="row" style={{ opacity: .8 }}>
          <div className="row-main">
            <div className="row-title" style={{ fontSize: 13 }}>
              {p.name}
              {p.freshman_tier && (() => {
                const c = tierColorByName[p.freshman_tier] || "#fbbf24";
                return (
                  <span style={{ marginLeft: 8, display: "inline-block", padding: "1px 8px", borderRadius: 20,
                    fontSize: 10, fontWeight: 600, background: `${c}22`, color: c, border: `1px solid ${c}55` }}>
                    {p.freshman_tier}
                  </span>
                );
              })()}
            </div>
            <div className="row-sub" style={{ fontSize: 11 }}>{p.pos || "—"} · {p.year_label}</div>
            <div className="offer">
              <label>NIL</label>
              <input className="input" type="number" min="0" step="1000"
                value={p.nil_offer || 0}
                onChange={e => onNilChange(p.id, e.target.value)}
                onBlur={e => onNilBlur(p.id, e.target.value)} />
              <span className="muted">{money(p.nil_offer || 0)}</span>
            </div>
          </div>
          <div className="row-actions">
            <button className="btn btn-ghost" style={{ fontSize: 11 }} onClick={() => onRemove(p.id)}>Remove</button>
          </div>
        </div>
      ))}
      <div style={{ padding: "10px 14px", display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", borderTop: "1px solid var(--border)" }}>
        <input className="input" placeholder="Name" style={{ flex: "1 1 130px", fontSize: 12, padding: "5px 8px" }} ref={nameRef} defaultValue="" />
        <select className="input" style={{ fontSize: 12, padding: "5px 8px", width: 84 }} ref={posRef} defaultValue="PG" title="Position">
          {POSITIONS.map(p => <option key={p} value={p}>{p}</option>)}
        </select>
        <select className="input" style={{ fontSize: 12, padding: "5px 8px", width: 72 }} ref={yearRef} defaultValue="FR" title="Class">
          <option value="FR">FR</option><option value="RS FR">RS FR</option>
          <option value="SO">SO</option><option value="RS SO">RS SO</option>
          <option value="JR">JR</option>
        </select>
        <select className="input" style={{ fontSize: 12, padding: "5px 8px", width: 130 }} ref={tierRef} defaultValue="" title="Impact tier (roster strength)">
          <option value="">No impact</option>
          {freshmanTiers.map(t => <option key={t.name} value={t.name}>{t.name}</option>)}
        </select>
        <input className="input" placeholder="NIL" type="number" min="0" step="1000" style={{ width: 90, fontSize: 12, padding: "5px 8px" }} ref={nilRef} defaultValue="" />
        <button className="btn btn-ghost" style={{ fontSize: 12 }} onClick={async () => {
          const name = nameRef.current?.value?.trim();
          if (!name) return;
          await onAdd({ name, nil_offer: nilRef.current?.value || 0, pos: posRef.current?.value || "PG",
            year_label: yearRef.current?.value || "FR", freshman_tier: tierRef.current?.value || null }, activeTeam, userId);
          nameRef.current.value = ""; nilRef.current.value = ""; posRef.current.value = "PG";
          yearRef.current.value = "FR"; tierRef.current.value = "";
        }}>+ Add</button>
      </div>
    </>
  );
});

// ── View mode table columns ───────────────────────────────────────────────────
const VIEW_COLS = [
  { label: "Name",  get: p => p.name },
  { label: "Type",  get: p => p._type },
  { label: "Pos",   get: p => p.pos || p.primary_position || "—" },
  { label: "Yr",    get: p => p.year || "—" },
  { label: "Ht",    get: p => p.height || "—" },
  { label: "PPG",   get: p => p.stats?.ppg ?? "—" },
  { label: "RPG",   get: p => p.stats?.rpg ?? "—" },
  { label: "APG",   get: p => p.stats?.apg ?? "—" },
  { label: "NIL",   get: p => p.nilOffer ?? 0, isNil: true },
];

const TYPE_COLOR = {
  "Returning":     "rgba(255,255,255,.35)",
  "Undecided":     "#f5a623",
  "Transfer In":   "#5b9cf6",
  "Incoming":      "#34d399",
  "International": "#a78bfa",
  "FR/RS":       "rgba(255,255,255,.25)",
  "Official FR":  "#34d399",
};

// ── Roster Strength breakdown panel ──────────────────────────────────────────
// One algorithm, used identically for static team scores AND the user's live
// score. Within each position group (Guard / Wing / Big):
//   slots [0 .. startersN)               → weight 1.00   (the starters)
//   slots [startersN .. startersN + 3)   → weight 0.20   (next 3 off the bench)
//   everyone deeper                       → weight 0.04   (depth — almost nothing)
//
// International players are excluded from both pools so the comparison is
// strictly between domestic D1 rosters.
//
//   Static lineup = 2 Guards + 2 Wings + 1 Big (always) → every team is
//                   scored on the same yardstick.
//   Live lineup   = whatever you set in the sidebar (starterCounts).
const CMP_LEAVING_STATUSES  = LEAVING_PLAYER_STATUSES;

// slotWeightFor / computeOptimalLineup / the position-bucketed scorer all live
// in @/lib/positions now — this file used to carry its own copies that had to
// be kept in sync with useRosterBoard's and the women's fork's by hand.
const slotWeightFor = slotWeight;

// Position-assigned, weighted-slot scoring. Same function powers static team
// scores and the user's live score.
//
// `lineup` can be:
//   • { PG, SG, SF, PF, C } object → fixed starter counts per position
//   • "auto" → per-team optimal lineup (used for static team baselines, so
//     every team is scored at its best possible configuration with ≥1 per
//     filled position, not jammed into a one-size-fits-all starting five).
const scoreTeamPlayers = scoreRoster;
const BTP_METRICS = [
  { key: "sei", label: "SEI", desc: "Scoring Efficiency" },
  { key: "ath", label: "ATH", desc: "Athleticism" },
  { key: "ris", label: "RIS", desc: "Rim Impact" },
  { key: "dds", label: "DDS", desc: "Defending" },
  { key: "cdi", label: "CDI", desc: "Playmaking" },
];

// Players with prior-year-only stats (didn't play enough this year but had meaningful
// minutes the year before) get an 80% market discount to reflect the uncertainty.
const CURRENT_STATS_YEAR = 2025;
const MIN_PPG_MEANINGFUL  = 5;
function isPriorYearEval(p) {
  const s = p.stats || {};
  const cy = s.calendar_year || 0;
  return cy > 0 && cy < CURRENT_STATS_YEAR && (s.ppg ?? 0) >= MIN_PPG_MEANINGFUL;
}
function btpPlayerScoreDisplay(p) {
  // Incoming freshmen score by their admin-defined impact-tier effect.
  if (p._freshmanEffect != null) return p._freshmanEffect;
  const s = p.stats || {};
  const sei    = (s.sei || 0) * 15000;
  const ath    = (s.ath || 0) * 5000;
  const ris    = (s.ris || 0) * 4000;
  const dds    = (s.dds || 0) * 4000;
  const cdi    = (s.cdi || 0) * 4000;
  // NB: parens around the boolean OR — without them the `??` binds the wrong side
  // and `_priorYearEval === false` short-circuits to `false`, zeroing market entirely.
  // Normalized to the legacy $3M-cap dollar scale so the budget-tier revamp
  // (high-major values doubled) doesn't double market's weight here — must
  // match useRosterBoard's MARKET_SCORE_SCALE. Rating scale, not price (NIL
  // premium ramp -- see ratingScaleFor in @/lib/nilBudget).
  const market = ratingDollars(p, p.marketHigh) * (LEGACY_PLAYER_CEILING / HM_RATING_CEILING) * ((p._priorYearEval || isPriorYearEval(p)) ? 0.8 : 1.0);
  return sei * 0.50 + market * 0.15 + ath * 0.13 + ris * 0.08 + dds * 0.08 + cdi * 0.06;
}

function RosterStrengthPanel({ calc, onOpenModal, allPlayers = [], teamFreshmenAll = [], rosterIntl = [], freshmanTiers = [], userTeam = "", customOrder, setCustomOrder, starterCounts, setStarterCounts, showRawValues = false }) {
  const [includeIntl,     setIncludeIntl]     = useState(false);
  const [includeFreshmen, setIncludeFreshmen] = useState(false);
  // Coaches see only letter grades. Admin/superadmin see raw dollar values
  // alongside the grades. Controlled by the `showRawValues` prop the parent
  // sets from useAdminTeam().isAdmin.
  const [profileModalTeam, setProfileModalTeam] = useState(null);
  const { scoringPool = [] } = calc;
  // Single toggle drives both the team-comparison list AND all grades on this page.
  const [cmpScope, setCmpScope] = useState("conference");
  const POS_ORDER = POSITIONS;

  // Collapsed by default on phones — each of these three is its own long
  // scroll (a radar chart, a 5-wide depth chart, a 25-team ranked list), and
  // stacking all three open is most of what makes this tab feel endless on
  // mobile. The headline grade + position bars above them stay visible always.
  const mobileDefault = () => typeof window === "undefined" || window.innerWidth > 640;
  const [skillProfileOpen, setSkillProfileOpen] = useState(mobileDefault);
  const [depthChartOpen,   setDepthChartOpen]   = useState(mobileDefault);
  const [teamCompareOpen,  setTeamCompareOpen]  = useState(mobileDefault);

  // Convert a 1-indexed rank within a pool of N to a percentile (0-100).
  // Rank 1 → 100, rank N → 0. Smooth across the pool.
  function percentileFromRank(rank, total) {
    if (!total || total < 2 || !rank) return 50;
    return ((total - rank) / (total - 1)) * 100;
  }
  function gradeFromPercentile(pct) {
    const label = letterGrade(pct);
    return { label, color: gradeColor(label) };
  }

  // ── Score every team in a pool, including per-position breakdown ─────────────
  // Wraps `scoreTeamPlayers` — groups the global pool by team and applies the
  // same scoring rule to each. Static team scoring passes `"auto"` so every
  // team is scored at its own best 5; the user's live build uses the sidebar
  // counts so they can experiment with non-optimal lineups intentionally.
  function scorePool(pool, scorer, lineup = "auto") {
    // Bucket players by CANONICAL team name so aliases (UConn / Connecticut,
    // UNC / North Carolina, Miami / Miami FL, Ole Miss / Mississippi, ...)
    // collapse into a single school. Without this, the same program shows up
    // multiple times in the comparison list and gets ranked separately.
    const byTeam = {};
    pool.forEach(p => {
      if (!p.team || p.source === "intl") return;
      const canon = getCanonicalTeamName(p.team);
      if (!byTeam[canon]) byTeam[canon] = [];
      byTeam[canon].push(p);
    });
    return Object.entries(byTeam).map(([team, players]) => {
      const conf = getTeamConference(team) ?? players[0]?.conf ?? null;
      const { score, posScores } = scoreTeamPlayers(players, scorer, lineup);
      return { team, conf, score, posScores, playerCount: players.length };
    });
  }

  // Add overall + per-position ranks to a list of teams. Mutates and returns.
  function addRanks(teams) {
    const sortedTotal = [...teams].sort((a, b) => b.score - a.score);
    const totalRank = {};
    sortedTotal.forEach((t, i) => { totalRank[t.team] = i + 1; });
    const posRank = {};
    POS_ORDER.forEach(pos => {
      const sorted = [...teams].sort((a, b) => (b.posScores[pos] || 0) - (a.posScores[pos] || 0));
      posRank[pos] = {};
      sorted.forEach((t, i) => { posRank[pos][t.team] = i + 1; });
    });
    return teams
      .map(t => ({
        ...t,
        rank: totalRank[t.team],
        posRank: Object.fromEntries(POS_ORDER.map(pos => [pos, posRank[pos][t.team]])),
      }))
      .sort((a, b) => a.rank - b.rank);
  }

  // ── National team scores (absolute metrics) ──────────────────────────────────
  // A player counts toward their COMMITTED destination if they've committed;
  // otherwise toward their current_team unless they're explicitly leaving.
  // Committed transfers override the leaving-status filter (they're "leaving"
  // their old school but going somewhere we should credit).
  const teamScores = useMemo(() => {
    if (!allPlayers.length) return [];
    const pool = allPlayers.filter(p => {
      if (!p.team) return false;
      if (p._committed_to) return true;
      return !CMP_LEAVING_STATUSES.has(p.player_status);
    });
    // Official team freshmen raise each team's baseline (they bypass the
    // leaving-status filter — they're incoming, not on vw_players).
    return addRanks(scorePool([...pool, ...teamFreshmenAll], btpPlayerScoreDisplay));
  }, [allPlayers, teamFreshmenAll]);

  // Canonical form of the user's team — used everywhere we compare against
  // the scored pool, since scorePool now buckets by canonical name.
  // Display strings (e.g. "Your Miami build") still use raw `userTeam`.
  const canonicalUserTeam = useMemo(() => getCanonicalTeamName(userTeam), [userTeam]);
  const userConf = useMemo(() => getTeamConference(userTeam) ?? teamScores.find(t => t.team === canonicalUserTeam)?.conf ?? null, [teamScores, userTeam, canonicalUserTeam]);

  // ── Conference team scores ────────────────────────────────────────────────
  // Same scorer as national, just filtered to the conference pool. Committed
  // players are evaluated against their NEW team's conference (so a commit
  // crossing conferences moves to the new conference here too).
  const confTeamScores = useMemo(() => {
    if (!allPlayers.length || !userConf) return [];
    const confPool = allPlayers.filter(p => {
      if (!p.team) return false;
      const playerConf = getTeamConference(p.team) ?? p.conf;
      if (playerConf !== userConf) return false;
      if (p._committed_to) return true;
      return !CMP_LEAVING_STATUSES.has(p.player_status);
    });
    const freshConf = teamFreshmenAll.filter(f => (getTeamConference(f.team) ?? null) === userConf);
    if (confPool.length + freshConf.length < 2) return [];
    return addRanks(scorePool([...confPool, ...freshConf], btpPlayerScoreDisplay));
  }, [allPlayers, userConf, teamFreshmenAll]);
  // Depth chart state — owned by AppPage, passed in as props so it survives view switches

  // Plain variables (no memoization) — scoringPool is ≤20 players, compute is trivial,
  // and avoiding useMemo ensures these always reflect the latest scoringPool on every render.
  // International players are excluded from the strength chart since they're
  // also excluded from scoring. They still appear in the Roster tab.
  const defaultChart = (() => {
    // One player, one column — multi-position players are eligible for several
    // but occupy exactly one, so nobody appears twice in the depth chart.
    const groups = assignToPositions(scoringPool, starterCounts, btpPlayerScoreDisplay);
    POS_ORDER.forEach(pos => groups[pos].sort((a, b) => btpPlayerScoreDisplay(b) - btpPlayerScoreDisplay(a)));
    return groups;
  })();

  const chart = (() => {
    if (!customOrder) return defaultChart;
    const result = {};
    POS_ORDER.forEach(pos => {
      const poolMap = Object.fromEntries(defaultChart[pos].map(p => [p.id, p]));
      const ordered = (customOrder[pos] || []).map(id => poolMap[id]).filter(Boolean);
      const remaining = defaultChart[pos].filter(p => !(customOrder[pos] || []).includes(p.id));
      result[pos] = [...ordered, ...remaining];
    });
    return result;
  })();

  // ── Live chart: per-position score + total ─────────────────────────────────
  // Identical algorithm to static. Uses chart order so a manual drag promotes
  // a player into the starting lineup (slot weight 1.0), demotes another to
  // bench (0.20 if top-3, else 0.04). Intl excluded.
  //
  // `starterCounts` is seeded to the auto-optimal lineup on first load
  // (see the useEffect below), then the user can adjust freely.
  function computeLive(scorer) {
    const posScores = {};
    let total = 0;
    POS_ORDER.forEach(pos => {
      const n = starterCounts[pos] ?? 0;
      const players = (chart[pos] || []).filter(p => p?.source !== "intl");
      let s = 0;
      players.forEach((p, i) => { s += scorer(p) * slotWeightFor(i, n); });
      posScores[pos] = s;
      total += s;
    });
    return { score: total, posScores };
  }

  const liveNational = computeLive(btpPlayerScoreDisplay);
  // Conference scoring now uses the same raw formula, so the user's live score
  // is identical between scopes — only the pool / rank differs.
  const liveConf = liveNational;

  // Replace user's static entry with their live-built score, then re-rank both total & each position.
  function injectAndRank(list, live, team, conf, count) {
    if (!list.length || !team) return list;
    const existing = list.find(t => t.team === team);
    const entry = {
      ...(existing ?? { team, conf, playerCount: count }),
      score:     live.score,
      posScores: { ...(existing?.posScores ?? {}), ...live.posScores },
    };
    const others = list.filter(t => t.team !== team);
    const all    = [...others, entry];

    const totalRank = {};
    [...all].sort((a, b) => b.score - a.score).forEach((t, i) => { totalRank[t.team] = i + 1; });
    const posRank = {};
    POS_ORDER.forEach(pos => {
      posRank[pos] = {};
      [...all].sort((a, b) => (b.posScores?.[pos] || 0) - (a.posScores?.[pos] || 0))
              .forEach((t, i) => { posRank[pos][t.team] = i + 1; });
    });

    return all
      .map(t => ({
        ...t,
        rank: totalRank[t.team],
        posRank: Object.fromEntries(POS_ORDER.map(pos => [pos, posRank[pos][t.team]])),
      }))
      .sort((a, b) => a.rank - b.rank);
  }

  const liveTeamScores     = injectAndRank(teamScores,     liveNational, canonicalUserTeam, userConf, scoringPool.length);
  const liveConfTeamScores = injectAndRank(confTeamScores, liveConf,     canonicalUserTeam, userConf, scoringPool.length);

  // Backwards-compat shim — the comparison-list code below still reads `chartScore`.
  const chartScore = liveNational.score;

  if (!scoringPool.length) {
    return <div className="empty" style={{ marginTop: 24 }}>Add players to your roster to see the strength breakdown.</div>;
  }

  function slotBadge(pos, i) {
    const sc = starterCounts[pos] ?? 0;
    if (i < sc) return { label: "S", bg: "rgba(251,191,36,.2)", border: "rgba(251,191,36,.45)", color: "#fbbf24" };
    return { label: String(i - sc + 1), bg: "rgba(255,255,255,.05)", border: "rgba(255,255,255,.08)", color: "rgba(255,255,255,.35)" };
  }

  function slotLabel(pos, i) {
    const sc = starterCounts[pos] ?? 0;
    if (i < sc) return "Starter";
    const bench = i - sc;
    return bench === 0 ? "1st off bench" : bench === 1 ? "2nd off bench" : `#${bench + 1}`;
  }

  function movePlayer(pos, fromIdx, dir) {
    const toIdx = fromIdx + dir;
    if (toIdx < 0 || toIdx >= chart[pos].length) return;
    setCustomOrder(prev => {
      const base = prev ?? Object.fromEntries(POS_ORDER.map(p => [p, chart[p].map(pl => pl.id)]));
      const ids = [...(base[pos] || chart[pos].map(pl => pl.id))];
      [ids[fromIdx], ids[toIdx]] = [ids[toIdx], ids[fromIdx]];
      return { ...base, [pos]: ids };
    });
  }

  // ── Active scope drives every grade on this panel ───────────────────────────
  const activeList   = cmpScope === "conference" ? liveConfTeamScores : liveTeamScores;
  const userEntry    = activeList.find(t => t.team === canonicalUserTeam);
  const activeTotal  = activeList.length;
  const userTotalPct = userEntry ? percentileFromRank(userEntry.rank, activeTotal) : 50;
  const chartGrade   = gradeFromPercentile(userTotalPct);

  // For each position, percentile within active scope (if the user has scores there)
  const chartPosScores = liveNational.posScores; // raw scores for the depth-chart bar fill (national basis)
  const posPercentiles = Object.fromEntries(POS_ORDER.map(pos => {
    const userPosRank = userEntry?.posRank?.[pos];
    return [pos, userPosRank ? percentileFromRank(userPosRank, activeTotal) : 50];
  }));
  const posGrades = Object.fromEntries(POS_ORDER.map(pos => [pos, gradeFromPercentile(posPercentiles[pos])]));

  const maxPosScore    = Math.max(...Object.values(chartPosScores), 1);
  const maxPlayerScore = Math.max(...scoringPool.map(btpPlayerScoreDisplay), 1);
  const posCount       = POS_ORDER.filter(pos => (chart[pos] || []).length > 0).length;
  const hasFreshmen    = scoringPool.some(p => p._freshmanEffect != null || p._isTeamFreshman);

  // ── Roster skill profile (5-axis BTP pentagon, slot-weighted across the roster) ─
  // Base = domestic non-freshman rotation. Toggles fold in international players
  // (their mapped BTP stats) and freshmen (real metrics, or a uniform value
  // derived from their tier effect when they have no metrics).
  const PROFILE_AXES = ["sei", "ath", "ris", "dds", "cdi"];
  const isFreshmanP  = (p) => !!(p._isTeamFreshman || p._freshmanEffect != null);
  const freshmanMaxEffect = Math.max(1, ...freshmanTiers.map(t => Number(t.effect) || 0));

  function axisValues(p) {
    if (p.stats && PROFILE_AXES.some(a => p.stats[a] != null)) {
      return PROFILE_AXES.map(a => (p.stats[a] == null ? null : Number(p.stats[a])));
    }
    if (p._freshmanEffect != null) {
      const v = Math.min(100, Math.round((p._freshmanEffect / freshmanMaxEffect) * 100));
      return PROFILE_AXES.map(() => v);   // tier-only freshman → uniform across axes
    }
    return null;
  }

  const rosterProfile = (() => {
    let pool = scoringPool.filter(p => !isFreshmanP(p));        // domestic rotation (intl already excluded)
    if (includeFreshmen) pool = [...pool, ...scoringPool.filter(isFreshmanP)];
    if (includeIntl)     pool = [...pool, ...rosterIntl];

    const byPos = assignToPositions(pool, starterCounts, btpPlayerScoreDisplay);

    const acc = Object.fromEntries(PROFILE_AXES.map(a => [a, { sum: 0, w: 0 }]));
    POS_ORDER.forEach(pos => {
      const sorted = [...byPos[pos]].sort((a, b) => btpPlayerScoreDisplay(b) - btpPlayerScoreDisplay(a));
      const n = starterCounts[pos] ?? 0;
      sorted.forEach((p, i) => {
        const w = slotWeightFor(i, n);
        const vals = axisValues(p);
        if (!vals) return;
        PROFILE_AXES.forEach((a, idx) => {
          if (vals[idx] != null) { acc[a].sum += vals[idx] * w; acc[a].w += w; }
        });
      });
    });
    const out = {};
    let any = false;
    PROFILE_AXES.forEach(a => { out[a] = acc[a].w ? acc[a].sum / acc[a].w : 0; if (acc[a].w) any = true; });
    return any ? out : null;
  })();

  return (
    <div style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: 16 }}>
      {hasFreshmen && (
        <div style={{ fontSize: 11, opacity: .55, fontStyle: "italic", color: "#fbbf24" }}>
          ⚠ This grade includes incoming freshmen, whose impact, BTP metrics, and NIL valuations are
          projections / estimates — not verified production data.
        </div>
      )}

      {/* Roster Skill Profile */}
      <div style={{ background: "rgba(255,255,255,.04)", border: "1px solid var(--border)", borderRadius: 10, padding: "16px 20px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10, marginBottom: skillProfileOpen ? 12 : 0 }}>
          <button type="button" onClick={() => setSkillProfileOpen(o => !o)} style={{
            display: "flex", alignItems: "center", gap: 8, background: "none", border: "none",
            padding: 0, cursor: "pointer", color: "inherit",
          }}>
            <span style={{ fontSize: 11, opacity: .5, transform: skillProfileOpen ? "rotate(90deg)" : "none", transition: "transform .15s" }}>▸</span>
            <span style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: ".06em", opacity: .4 }}>Roster Skill Profile</span>
          </button>
          {skillProfileOpen && (
          <div style={{ display: "flex", gap: 6 }}>
            {[["intl", "Include international", includeIntl, setIncludeIntl, rosterIntl.length],
              ["fresh", "Include freshmen", includeFreshmen, setIncludeFreshmen, scoringPool.filter(isFreshmanP).length]
            ].map(([key, label, on, set, count]) => (
              <button key={key} onClick={() => set(v => !v)} disabled={!count} title={!count ? "None on this roster" : ""}
                style={{ fontSize: 10, fontWeight: 600, padding: "3px 10px", borderRadius: 12, cursor: count ? "pointer" : "default",
                  border: "1px solid", opacity: count ? 1 : .35,
                  background:  on ? "rgba(91,156,246,.18)" : "transparent",
                  color:       on ? "#5b9cf6" : "rgba(255,255,255,.45)",
                  borderColor: on ? "rgba(91,156,246,.5)" : "rgba(255,255,255,.12)" }}>
                {label}{count ? ` (${count})` : ""}
              </button>
            ))}
          </div>
          )}
        </div>
        {skillProfileOpen && (<>
        {rosterProfile
          ? <SkillProfile stats={rosterProfile} accent="#34d399" />
          : <div style={{ opacity: .4, fontSize: 13 }}>No metric'd players in the selected pool.</div>}
        <div style={{ fontSize: 10, opacity: .35, marginTop: 10 }}>
          Slot-weighted average across the rotation. International players use mapped BTP metrics;
          freshmen without metrics are estimated from their impact tier.
        </div>
        </>)}
      </div>

      {/* Overall header */}
      <div style={{ background: "rgba(255,255,255,.04)", border: "1px solid var(--border)", borderRadius: 10, padding: "16px 20px", display: "flex", alignItems: "center", gap: 20, flexWrap: "wrap" }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
            <span style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: ".06em", opacity: .4 }}>Overall Roster Strength</span>
            <div style={{ display: "flex", gap: 4 }}>
              {[["conference", "Conference"], ["all", "Country"]].map(([val, lbl]) => (
                <button key={val} onClick={() => setCmpScope(val)} style={{
                  fontSize: 10, fontWeight: 600, padding: "2px 8px", borderRadius: 12, cursor: "pointer",
                  border: "1px solid",
                  background:  cmpScope === val ? "rgba(91,156,246,.18)" : "transparent",
                  color:       cmpScope === val ? "#5b9cf6" : "rgba(255,255,255,.4)",
                  borderColor: cmpScope === val ? "rgba(91,156,246,.5)"  : "rgba(255,255,255,.12)",
                }}>{lbl}</button>
              ))}
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <span style={{ background: chartGrade.color, color: "#0e1521", fontWeight: 800, fontSize: 28, padding: "4px 18px", borderRadius: 12 }}>{chartGrade.label}</span>
            <div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>
                {Math.round(userTotalPct)}<span style={{ fontSize: 12, opacity: .45, fontWeight: 400 }}> percentile · vs {cmpScope === "conference" ? (userConf || "conference") : "country"}</span>
              </div>
              <div style={{ fontSize: 12, opacity: .4 }}>
                {userEntry ? `#${userEntry.rank} of ${activeTotal}` : `${activeTotal} teams in pool`}
                {showRawValues && ` · ${(chartScore / 1000000).toFixed(2)}M raw`}
              </div>
            </div>
          </div>
        </div>
        <div style={{ flex: 1, minWidth: 240, display: "flex", gap: 16, flexWrap: "wrap" }}>
          {POS_ORDER.filter(pos => (chart[pos] || []).length > 0).map(pos => {
            const fillPct = (chartPosScores[pos] / maxPosScore) * 100;
            const pg      = posGrades[pos];
            const posPct  = posPercentiles[pos];
            return (
              <div key={pos} style={{ flex: "1 1 100px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                  <span style={{ fontSize: 12, opacity: .55 }}>{pos}</span>
                  <span style={{ background: pg.color, color: "#0e1521", fontWeight: 700, fontSize: 10, padding: "1px 7px", borderRadius: 8 }}>{pg.label}</span>
                </div>
                <div style={{ height: 6, background: "rgba(255,255,255,.08)", borderRadius: 3 }}>
                  <div style={{ width: `${fillPct}%`, height: "100%", background: pg.color, borderRadius: 3, opacity: .8 }} />
                </div>
                <div style={{ fontSize: 11, opacity: .35, marginTop: 3 }}>
                  {Math.round(posPct)} pct · {(chart[pos] || []).length} players
                </div>
              </div>
            );
          })}
        </div>
        {customOrder && (
          <button onClick={() => setCustomOrder(null)} style={{ fontSize: 11, opacity: .5, background: "none", border: "1px solid rgba(255,255,255,.12)", borderRadius: 8, padding: "4px 10px", cursor: "pointer", color: "inherit", whiteSpace: "nowrap" }}>
            Reset to auto
          </button>
        )}
      </div>

      {/* Depth chart + settings sidebar */}
      <div>
        <button type="button" onClick={() => setDepthChartOpen(o => !o)} style={{
          display: "flex", alignItems: "center", gap: 8, background: "none", border: "none",
          padding: 0, marginBottom: depthChartOpen ? 10 : 0, cursor: "pointer", color: "inherit",
        }}>
          <span style={{ fontSize: 11, opacity: .5, transform: depthChartOpen ? "rotate(90deg)" : "none", transition: "transform .15s" }}>▸</span>
          <span style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: ".06em", opacity: .4 }}>Depth Chart</span>
        </button>
        {depthChartOpen && (
        <div className="depth-chart-row">

        {/* Depth chart columns */}
        <div className="depth-chart-grid">
          {POS_ORDER.map(pos => {
            const players = chart[pos] || [];
            const pg      = posGrades[pos];
            const posPct  = posPercentiles[pos];
            return (
              <div key={pos} style={{ background: "rgba(255,255,255,.03)", border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden" }}>
                {/* Column header */}
                <div style={{ padding: "10px 14px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontWeight: 700, fontSize: 14 }}>{pos}</span>
                  <span style={{ fontSize: 11, opacity: .35 }}>{players.length}</span>
                  <span style={{ marginLeft: "auto", background: pg.color, color: "#0e1521", fontWeight: 700, fontSize: 10, padding: "1px 7px", borderRadius: 8 }}>{pg.label}</span>
                  <span style={{ fontSize: 12, opacity: .45 }} title={showRawValues ? `${(chartPosScores[pos] / 1000000).toFixed(2)}M raw` : undefined}>{Math.round(posPct)}p</span>
                </div>

                {players.length === 0 ? (
                  <div style={{ padding: "20px 14px", fontSize: 12, opacity: .3, textAlign: "center" }}>No players</div>
                ) : players.map((p, i) => {
                  const score        = btpPlayerScoreDisplay(p);
                  const weight       = slotWeightFor(i, starterCounts[pos] ?? 0);
                  const contribution = score * weight;
                  const barPct       = (score / maxPlayerScore) * 100;
                  const s            = p.stats || {};
                  const isStarter    = i < (starterCounts[pos] ?? 0);
                  const badge        = slotBadge(pos, i);

                  return (
                    <div key={p.id} style={{
                      display: "flex", alignItems: "center", gap: 7,
                      padding: "8px 10px",
                      borderBottom: i < players.length - 1 ? "1px solid rgba(255,255,255,.04)" : "none",
                      background: isStarter ? "rgba(251,191,36,.03)" : "transparent",
                    }}>
                      {/* Up / down arrows */}
                      <div style={{ display: "flex", flexDirection: "column", gap: 1, flexShrink: 0 }}>
                        <button onClick={() => movePlayer(pos, i, -1)} disabled={i === 0}
                          style={{ background: "none", border: "none", cursor: i === 0 ? "default" : "pointer", padding: "1px 4px", lineHeight: 1, fontSize: 9, color: i === 0 ? "rgba(255,255,255,.1)" : "rgba(255,255,255,.45)" }}>▲</button>
                        <button onClick={() => movePlayer(pos, i, 1)} disabled={i === players.length - 1}
                          style={{ background: "none", border: "none", cursor: i === players.length - 1 ? "default" : "pointer", padding: "1px 4px", lineHeight: 1, fontSize: 9, color: i === players.length - 1 ? "rgba(255,255,255,.1)" : "rgba(255,255,255,.45)" }}>▼</button>
                      </div>

                      {/* Slot badge */}
                      <div style={{ width: 20, height: 20, borderRadius: "50%", flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10, fontWeight: 700, background: badge.bg, border: `1px solid ${badge.border}`, color: badge.color }}>
                        {badge.label}
                      </div>

                      {/* Player info */}
                      <div style={{ flex: 1, minWidth: 0, cursor: "pointer" }} onClick={() => onOpenModal && onOpenModal(p)}>
                        <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                          <span style={{ fontSize: 12, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</span>
                          {p._priorYearEval && <span title="Prior year stats" style={{ fontSize: 9, fontWeight: 700, color: "#f5a623", background: "rgba(245,166,35,.12)", border: "1px solid rgba(245,166,35,.35)", borderRadius: 4, padding: "0 3px", flexShrink: 0 }}>PY</span>}
                        </div>
                        <div style={{ fontSize: 10, opacity: .38, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                          {p.year} · {slotLabel(pos, i)}
                        </div>
                        {/* Metric colour dots */}
                        <div style={{ display: "flex", gap: 3, marginTop: 3 }}>
                          {BTP_METRICS.map(({ key, label }) => {
                            const val = s[key];
                            const color = val == null ? "rgba(255,255,255,.12)" : val >= 70 ? "#4ade80" : val >= 50 ? "#fcd34d" : "#f87171";
                            return <div key={key} title={`${label}: ${val != null ? Math.round(val) : "—"}`} style={{ width: 6, height: 6, borderRadius: "50%", background: color, flexShrink: 0 }} />;
                          })}
                        </div>
                      </div>

                      {/* Contribution + score bar */}
                      <div style={{ flexShrink: 0, textAlign: "right", minWidth: 36 }}>
                        {showRawValues && (
                          <>
                            <div style={{ fontSize: 11, fontWeight: 600, opacity: .7 }}>{(contribution / 1000).toFixed(0)}k</div>
                            <div style={{ fontSize: 9, opacity: .28 }}>×{weight.toFixed(2)}</div>
                          </>
                        )}
                        <div style={{ width: 36, height: 3, background: "rgba(255,255,255,.07)", borderRadius: 2, marginTop: showRawValues ? 3 : 0 }}>
                          <div style={{ width: `${barPct}%`, height: "100%", background: isStarter ? "#fbbf24" : "#6b7280", borderRadius: 2 }} />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>

        {/* Settings sidebar */}
        <div className="depth-chart-sidebar" style={{ background: "rgba(255,255,255,.03)", border: "1px solid var(--border)", borderRadius: 10, padding: "14px 16px" }}>
          <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: ".07em", textTransform: "uppercase", opacity: .4, marginBottom: 14 }}>Starter Slots</div>
          {POS_ORDER.map(pos => {
            const count   = starterCounts[pos] ?? 0;
            const maxSlot = (chart[pos] || []).length;
            return (
              <div key={pos} style={{ marginBottom: 14 }}>
                <div style={{ fontSize: 12, opacity: .55, marginBottom: 6 }}>{pos}</div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <button
                    onClick={() => setStarterCounts(prev => ({ ...prev, [pos]: Math.max(0, count - 1) }))}
                    disabled={count === 0}
                    style={{ width: 26, height: 26, borderRadius: 6, border: "1px solid rgba(255,255,255,.12)", background: "none", cursor: count === 0 ? "default" : "pointer", color: count === 0 ? "rgba(255,255,255,.2)" : "inherit", fontSize: 16, lineHeight: 1, display: "flex", alignItems: "center", justifyContent: "center" }}>−</button>
                  <span style={{ fontSize: 18, fontWeight: 700, minWidth: 22, textAlign: "center", color: count > 0 ? "#fbbf24" : "rgba(255,255,255,.25)" }}>{count}</span>
                  <button
                    onClick={() => setStarterCounts(prev => ({ ...prev, [pos]: Math.min(maxSlot, count + 1) }))}
                    disabled={count >= maxSlot}
                    style={{ width: 26, height: 26, borderRadius: 6, border: "1px solid rgba(255,255,255,.12)", background: "none", cursor: count >= maxSlot ? "default" : "pointer", color: count >= maxSlot ? "rgba(255,255,255,.2)" : "inherit", fontSize: 16, lineHeight: 1, display: "flex", alignItems: "center", justifyContent: "center" }}>+</button>
                </div>
              </div>
            );
          })}
          <div style={{ borderTop: "1px solid rgba(255,255,255,.06)", paddingTop: 10 }}>
            {(() => {
              const total = POS_ORDER.reduce((s, pos) => s + (starterCounts[pos] ?? 0), 0);
              return (
                <>
                  <div style={{ fontSize: 12, opacity: .4 }}>{total} starter{total !== 1 ? "s" : ""}</div>
                  {total !== 5 && (
                    <div style={{ fontSize: 10, color: "#fbbf24", marginTop: 4, opacity: .8 }}>standard is 5</div>
                  )}
                  <button
                    title="Picks the top 5 players by score with at least one starter at each filled position."
                    onClick={() => {
                      // One starter per filled position, then greedily fill the
                      // rest by score. Shared with static team baselines so the
                      // user's optimal build and every-team scoring agree.
                      const pool = Object.fromEntries(
                        POS_ORDER.map(pos => [pos, (chart[pos] || []).filter(p => p?.source !== "intl")])
                      );
                      setStarterCounts(computeOptimalLineup(pool, btpPlayerScoreDisplay));
                    }}
                    style={{
                      marginTop: 8, fontSize: 11, fontWeight: 600, cursor: "pointer", width: "100%",
                      padding: "6px 8px", borderRadius: 6,
                      background: "rgba(91,156,246,.12)", color: "#5b9cf6",
                      border: "1px solid rgba(91,156,246,.4)",
                    }}>
                    ⚡ Auto-optimize
                  </button>
                  {total !== 5 && (
                    <button onClick={() => setStarterCounts({ ...DEFAULT_STARTER_COUNTS })}
                      style={{ marginTop: 6, fontSize: 10, opacity: .45, background: "none", border: "1px solid rgba(255,255,255,.1)", borderRadius: 6, padding: "3px 8px", cursor: "pointer", color: "inherit" }}>Reset to 1-1-1-1-1</button>
                  )}
                </>
              );
            })()}
          </div>
        </div>
        </div>
        )}
      </div>

      {/* ── Conference / League comparison ─────────────────────────────────── */}
      {teamScores.length > 0 && (() => {
        // List shows STATIC scores for every team (with commits already reassigned
        // to their destination in loadPortalBoard). The user's own custom build
        // gets a separate "Your build" row above the list so their live score
        // can be seen alongside, without making the same team's score look
        // different depending on which team is currently selected.
        const baseList = cmpScope === "conference" ? confTeamScores : teamScores;
        const displayList = cmpScope === "conference" ? baseList : (() => {
          const userIdx = baseList.findIndex(t => t.team === canonicalUserTeam);
          if (userIdx === -1 || userIdx <= 24) return baseList.slice(0, 25);
          return [...baseList.slice(0, 5), null, ...baseList.slice(userIdx - 2, userIdx + 3)];
        })();
        const maxScore = Math.max(
          liveNational.score,
          ...displayList.filter(Boolean).map(t => t.score),
          1,
        );

        // Where the user's LIVE build would slot in (uses the live-injected list).
        const userLiveRankAll  = liveTeamScores.findIndex(t => t.team === canonicalUserTeam) + 1;
        const userLiveRankConf = liveConfTeamScores.findIndex(t => t.team === canonicalUserTeam) + 1;

        return (
          <div style={{ background: "rgba(255,255,255,.03)", border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden" }}>
            {/* Header */}
            <div style={{ padding: "12px 16px", borderBottom: teamCompareOpen ? "1px solid var(--border)" : "none", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <button type="button" onClick={() => setTeamCompareOpen(o => !o)} style={{
                display: "flex", alignItems: "center", gap: 8, background: "none", border: "none",
                padding: 0, cursor: "pointer", color: "inherit",
              }}>
                <span style={{ fontSize: 11, opacity: .5, transform: teamCompareOpen ? "rotate(90deg)" : "none", transition: "transform .15s" }}>▸</span>
                <span style={{ fontWeight: 700, fontSize: 14 }}>Team Comparison</span>
              </button>
              {userConf && (
                <span style={{ fontSize: 12, opacity: .4 }}>{userConf}</span>
              )}
              {teamCompareOpen && (<>
              <div style={{ marginLeft: "auto", display: "flex", gap: 4 }}>
                {[["conference", "Conference"], ["all", "Country"]].map(([val, lbl]) => (
                  <button key={val} onClick={() => setCmpScope(val)} style={{
                    fontSize: 11, fontWeight: 600, padding: "3px 10px", borderRadius: 14, cursor: "pointer",
                    border: "1px solid",
                    background:   cmpScope === val ? "rgba(91,156,246,.18)" : "transparent",
                    color:        cmpScope === val ? "#5b9cf6" : "rgba(255,255,255,.4)",
                    borderColor:  cmpScope === val ? "rgba(91,156,246,.5)"  : "rgba(255,255,255,.12)",
                  }}>{lbl}</button>
                ))}
              </div>
              <div style={{ width: "100%", fontSize: 11, opacity: .35 }}>
                {cmpScope === "conference"
                  ? `${confTeamScores.length} teams · static scores (transfer commits credited to destination)`
                  : `${teamScores.length} teams · static scores (transfer commits credited to destination)`}
              </div>
              </>)}
            </div>

            {/* Ranked list */}
            {teamCompareOpen && (
            <div style={{ padding: "10px 16px", display: "flex", flexDirection: "column", gap: 6 }}>
              {/* "Your build" row — uses the user's LIVE score so they can see
                  where their custom roster would slot in vs the static league. */}
              {userTeam && (
                <div
                  onClick={() => setProfileModalTeam("__live__")}
                  title="Click to see this team's skill profile"
                  style={{
                  display: "flex", alignItems: "center", gap: 10,
                  padding: "8px 8px", borderRadius: 6,
                  background: "rgba(245,158,11,.10)",
                  border: "1px solid rgba(245,158,11,.30)",
                  cursor: "pointer",
                }}>
                  <span style={{ width: 22, fontSize: 11, opacity: .55, textAlign: "right", flexShrink: 0, color: "#f59e0b" }}>
                    ▶
                  </span>
                  <span style={{ minWidth: 0, flex: "0 0 auto", maxWidth: 200, fontSize: 13, fontWeight: 700, color: "#f59e0b", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    Your {userTeam} build
                  </span>
                  <div style={{ flex: 1, height: 5, background: "rgba(255,255,255,.07)", borderRadius: 3, minWidth: 40 }}>
                    <div style={{ width: `${(liveNational.score / maxScore) * 100}%`, height: "100%", background: "#f59e0b", borderRadius: 3 }} />
                  </div>
                  {showRawValues && (
                    <span style={{ fontSize: 11, opacity: .85, flexShrink: 0, fontVariantNumeric: "tabular-nums", color: "#f59e0b" }}>
                      {(liveNational.score / 1000000).toFixed(2)}M
                    </span>
                  )}
                  <span style={{ background: chartGrade.color, color: "#0e1521", fontWeight: 700, fontSize: 10, padding: "1px 6px", borderRadius: 6, flexShrink: 0 }}>
                    {chartGrade.label}
                  </span>
                </div>
              )}
              {userTeam && (
                <div style={{ fontSize: 10, opacity: .4, marginBottom: 6, marginLeft: 32 }}>
                  Would rank #{userLiveRankAll} nationally{userConf ? ` · #${userLiveRankConf} in ${userConf}` : ""}
                </div>
              )}
              {displayList.map((t, idx) => {
                if (!t) return (
                  <div key={`sep-${idx}`} style={{ textAlign: "center", fontSize: 11, opacity: .25, padding: "2px 0" }}>· · ·</div>
                );
                const isUser = t.team === canonicalUserTeam;
                const barPct = (t.score / maxScore) * 100;
                const tPct   = percentileFromRank(t.rank, activeTotal);
                const tg     = gradeFromPercentile(tPct);
                return (
                  <div key={t.team}
                    onClick={() => setProfileModalTeam(t.team)}
                    title="Click to see this team's skill profile"
                    style={{
                    display: "flex", alignItems: "center", gap: 10,
                    padding: "6px 8px", borderRadius: 6,
                    background: isUser ? "rgba(91,156,246,.08)" : "transparent",
                    border: isUser ? "1px solid rgba(91,156,246,.2)" : "1px solid transparent",
                    cursor: "pointer",
                  }}>
                    <span style={{ width: 22, fontSize: 11, opacity: .4, textAlign: "right", flexShrink: 0 }}>
                      {t.rank}
                    </span>
                    <span style={{ minWidth: 0, flex: "0 0 auto", maxWidth: 180, fontSize: 13, fontWeight: isUser ? 700 : 400, color: isUser ? "#5b9cf6" : "inherit", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {isUser ? `▶ ${t.team}` : t.team}
                    </span>
                    <div style={{ flex: 1, height: 5, background: "rgba(255,255,255,.07)", borderRadius: 3, minWidth: 40 }}>
                      <div style={{ width: `${barPct}%`, height: "100%", background: isUser ? "#5b9cf6" : tg.color, borderRadius: 3, opacity: isUser ? 1 : .65 }} />
                    </div>
                    {showRawValues && (
                      <span style={{ fontSize: 11, opacity: .55, flexShrink: 0, fontVariantNumeric: "tabular-nums" }}>
                        {(t.score / 1000000).toFixed(2)}M
                      </span>
                    )}
                    <span style={{ background: tg.color, color: "#0e1521", fontWeight: 700, fontSize: 10, padding: "1px 6px", borderRadius: 6, flexShrink: 0 }}>
                      {tg.label}
                    </span>
                  </div>
                );
              })}
            </div>
            )}
          </div>
        );
      })()}

      {profileModalTeam && (
        <TeamSkillProfileModal
          team={profileModalTeam}
          userTeam={userTeam}
          scoringPool={scoringPool}
          allPlayers={allPlayers}
          activeList={activeList}
          cmpScope={cmpScope}
          onClose={() => setProfileModalTeam(null)}
          percentileFromRank={percentileFromRank}
          gradeFromPercentile={gradeFromPercentile}
        />
      )}
    </div>
  );
}

// ── Team Skill Profile Modal ──────────────────────────────────────────────────
// Click any row in the team comparison list to open this. Shows the team's
// weighted-average BTP metrics (SEI / ATH / RIS / DDS / CDI) as bars with
// letter grades, plus its players grouped by position. Lets a coach answer
// "where is this team strong vs weak?" without showing any dollar amounts.
//
// `team` is either a team name (string) or the sentinel "__live__" — the
// latter means show the user's live build (with portal additions) instead
// of that team's static roster.
function TeamSkillProfileModal({ team, userTeam, scoringPool, allPlayers, activeList, cmpScope, onClose, percentileFromRank, gradeFromPercentile }) {
  const isLive    = team === "__live__";
  const teamName  = isLive ? userTeam : team;

  // Pool the modal scores against: live for user's own build, static for everyone else.
  const teamPlayers = useMemo(() => {
    if (isLive) return (scoringPool || []).filter(p => p?.source !== "intl");
    // `team` here is the canonical name from scorePool. allPlayers carries raw
    // strings ("UConn" vs "Connecticut"), so canonicalize the filter key too.
    return (allPlayers || []).filter(p => getCanonicalTeamName(p?.team) === team && p?.source !== "intl");
  }, [isLive, team, scoringPool, allPlayers]);

  // Group by position, sort by BTP score, pick optimal lineup, then compute
  // each BTP metric's average weighted by each player's slot weight in that
  // optimal lineup. Starters dominate; deep bench barely moves the needle.
  const profile = useMemo(() => {
    const POS = POSITIONS;
    const assignedRaw = assignToPositions(teamPlayers, DEFAULT_STARTER_COUNTS, btpPlayerScoreDisplay);
    const byPos = Object.fromEntries(POS.map(pos => [
      pos,
      assignedRaw[pos]
        .map(p => ({ ...p, _score: btpPlayerScoreDisplay(p) }))
        .sort((a, b) => b._score - a._score),
    ]));
    const optimal = computeOptimalLineup(byPos, p => p._score);
    const totals = { sei: 0, ath: 0, ris: 0, dds: 0, cdi: 0 };
    let totalWeight = 0;
    for (const pos of POS) {
      const n = optimal[pos] || 0;
      byPos[pos].forEach((p, i) => {
        const w = slotWeightFor(i, n);
        totalWeight += w;
        for (const m of Object.keys(totals)) totals[m] += (p.stats?.[m] || 0) * w;
      });
    }
    const avg = Object.fromEntries(Object.keys(totals).map(m => [m, totalWeight > 0 ? totals[m] / totalWeight : 0]));
    return { byPos, optimal, avg };
  }, [teamPlayers]);

  // Where this team ranks in the active comparison list (so the modal shows
  // the same overall grade the row in the list does).
  const entry      = activeList.find(t => t.team === teamName);
  const total      = activeList.length;
  const pct        = entry ? percentileFromRank(entry.rank, total) : 50;
  const teamGrade  = gradeFromPercentile(pct);

  return createPortal(
    <div onClick={onClose} style={{
      position: "fixed", inset: 0, background: "rgba(0,0,0,.7)",
      zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 20,
    }}>
      <div onClick={e => e.stopPropagation()} style={{
        background: "#0e1521", border: "1px solid var(--border)", borderRadius: 12,
        padding: 24, maxWidth: 560, width: "100%", maxHeight: "90vh", overflow: "auto",
      }}>
        {/* Header */}
        <div style={{ display: "flex", alignItems: "center", gap: 14, marginBottom: 22 }}>
          <span style={{ background: teamGrade.color, color: "#0e1521", fontWeight: 800, fontSize: 26, padding: "4px 16px", borderRadius: 10 }}>
            {teamGrade.label}
          </span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 18, fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {isLive ? `Your ${teamName} build` : teamName}
            </div>
            <div style={{ fontSize: 12, opacity: .5 }}>
              {entry ? `#${entry.rank} of ${total} · ${cmpScope === "conference" ? "Conference" : "Country"}` : "Skill Profile"}
              {entry?.conf ? ` · ${entry.conf}` : ""}
            </div>
          </div>
          <button onClick={onClose} title="Close" style={{
            background: "none", border: "none", color: "rgba(255,255,255,.5)",
            cursor: "pointer", fontSize: 22, lineHeight: 1, padding: 4,
          }}>✕</button>
        </div>

        {/* Skill bars */}
        <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: ".07em", opacity: .4, marginBottom: 10 }}>Skill Profile</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 12, marginBottom: 22 }}>
          {BTP_METRICS.map(({ key, label, desc }) => {
            const val = profile.avg[key] || 0;
            const g   = gradeFromPercentile(val);
            return (
              <div key={key}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }}>
                  <span style={{ fontSize: 12, fontWeight: 600 }}>{desc}</span>
                  <span style={{ background: g.color, color: "#0e1521", fontWeight: 700, fontSize: 10, padding: "1px 8px", borderRadius: 8 }}>{g.label}</span>
                </div>
                <div style={{ height: 8, background: "rgba(255,255,255,.07)", borderRadius: 4 }}>
                  <div style={{ width: `${Math.min(100, Math.max(0, val))}%`, height: "100%", background: g.color, borderRadius: 4, opacity: .85 }} />
                </div>
              </div>
            );
          })}
        </div>

        {/* Roster by position */}
        <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: ".07em", opacity: .4, marginBottom: 10 }}>Roster · Optimal Lineup</div>
        <div style={{ display: "grid", gridTemplateColumns: `repeat(${POSITIONS.length}, 1fr)`, gap: 10 }}>
          {POSITIONS.map(pos => {
            const players  = profile.byPos[pos] || [];
            const starters = profile.optimal[pos] || 0;
            return (
              <div key={pos} style={{ background: "rgba(255,255,255,.03)", border: "1px solid var(--border)", borderRadius: 8, padding: 10 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                  <span style={{ fontSize: 12, fontWeight: 700 }}>{pos}</span>
                  <span style={{ fontSize: 10, opacity: .45 }}>{players.length}</span>
                </div>
                {players.length === 0 && (
                  <div style={{ fontSize: 11, opacity: .3 }}>—</div>
                )}
                {players.map((p, i) => (
                  <div key={p.id || `${p.name}-${i}`} style={{
                    fontSize: 11, padding: "3px 0",
                    color: i < starters ? "#fbbf24" : "rgba(255,255,255,.65)",
                    fontWeight: i < starters ? 600 : 400,
                  }}>
                    {i < starters ? "★ " : ""}{p.name}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>,
    document.body
  );
}

// ── Main component ────────────────────────────────────────────────────────────
export function AppPage() {
  const { profile, user } = useAuth();
  const navigate = useNavigate();
  const userId = user?.id || "";
  const { isAdmin, isNonAffiliate, activeTeam, selectedTeam, setSelectedTeam, allTeams } = useAdminTeam(profile);
  const coachNames = useCoachNames(isAdmin);
  const board = useRosterBoard(activeTeam, userId);
  const { transferSeasonActive } = useAppSettings();

  // This school's coach profile (staff only). Without one, the builder works as it always has.
  const { profile: coachProfile, loading: coachLoading } = useCoachProfile(activeTeam, !isNonAffiliate);
  const [chosenView,    setViewMode]      = useState(null);   // null: the Sandbox if there's a profile, else Build
  const viewMode = chosenView === "sandbox" && !coachProfile ? "build"
    : chosenView ?? (coachProfile ? "sandbox" : coachLoading ? "loading" : "build");
  const [fitFirst,      setFitFirst]      = useState(false);
  const [settingsOpen,  setSettingsOpen]  = useState(false);
  const [shortlistOpen, setShortlistOpen] = useState(false);
  // Collapsed by default on phones — stacked full-width, the Board panel's
  // whole player list otherwise sits between you and the Roster panel below
  // it. Both start open on desktop, where they're already side by side.
  const mobileDefault = () => typeof window === "undefined" || window.innerWidth > 640;
  const [boardPanelOpen,  setBoardPanelOpen]  = useState(mobileDefault);
  const [rosterPanelOpen, setRosterPanelOpen] = useState(mobileDefault);
  const [search,        setSearch]        = useState("");
  const [posFilter,     setPosFilter]     = useState([]);
  const [yearFilter,    setYearFilter]    = useState([]);
  const [heightMin,     setHeightMin]     = useState(null);
  const [heightMax,     setHeightMax]     = useState(null);
  const [portalOnly,    setPortalOnly]    = useState(true);
  const [boardMode,     setBoardMode]     = useState("domestic"); // "domestic" | "international"
  const [intlBoard,     setIntlBoard]     = useState(null);       // null until loaded
  const [modal,           setModal]           = useState(null);
  const [settings,        setSettings]        = useState(null);
  const [drawerOpen,    setDrawerOpen]    = useState(false);
  const [myRosters,     setMyRosters]     = useState([]);
  const [teamRosters,   setTeamRosters]   = useState([]);
  const [coaches,       setCoaches]       = useState({});
  const [loadingDrawer, setLoadingDrawer] = useState(false);
  const [saveName,      setSaveName]      = useState("");
  const [saving,        setSaving]        = useState(false);
  const [sortKey,       setSortKey]       = useState(null);
  const [sortDir,       setSortDir]       = useState("asc");

  // Depth chart state — lifted here so it survives view switches
  const [depthChartOrder,  setDepthChartOrder]  = useState(null);
  const [depthStarterCounts, setDepthStarterCounts] = useState({ ...DEFAULT_STARTER_COUNTS });

  // Seed depthStarterCounts to the auto-optimal lineup the first time we have
  // a roster for a given team. After that the user owns it — manual changes
  // via the +/− buttons or the auto-optimize button take over. The ref tracks
  // which team we've already seeded so reloads / view switches don't clobber
  // the user's adjustments.
  const seededTeamRef = useRef(null);
  useEffect(() => {
    if (!activeTeam || seededTeamRef.current === activeTeam) return;
    const scoringPool = board.calc?.scoringPool || [];
    if (scoringPool.length === 0) return;  // wait for roster to load
    const assigned = assignToPositions(scoringPool, DEFAULT_STARTER_COUNTS, btpPlayerScoreDisplay);
    setDepthStarterCounts(computeOptimalLineup(assigned, btpPlayerScoreDisplay));
    seededTeamRef.current = activeTeam;
  }, [activeTeam, board.calc?.scoringPool]);

  const handleCustomNilChange = useCallback((id, val) => board.updateCustomPlayerNil(id, val), [board.updateCustomPlayerNil]);
  const handleCustomNilBlur   = useCallback((id, val) => board.persistCustomPlayerNil(id, val), [board.persistCustomPlayerNil]);
  const handleCustomRemove    = useCallback((id) => board.removeCustomPlayer(id), [board.removeCustomPlayer]);

  useEffect(() => {
    if (!sessionStorage.getItem("btp_pv_app")) {
      sessionStorage.setItem("btp_pv_app", "1");
      track("page_view", { page: "app" });
    }
  }, []);

  useEffect(() => {
    const fetches = [board.loadPortalBoard()];
    if (activeTeam) fetches.push(board.loadReturningRoster(activeTeam));
    if (activeTeam && userId) fetches.push(board.loadCustomPlayers(activeTeam, userId));
    Promise.all(fetches);
  }, [activeTeam, userId]);

  // transfer_status now lives inline on each board row (added onto vw_players) —
  // no separate portal_transfers query needed to know who's still available.
  // player_status === "transferring" is required too — transfer_status can be
  // stale for a player who has since declared/graduated/returned.
  const availableIds = useMemo(
    () => new Set(board.state.board.filter(p => p.player_status === "transferring" && p.transfer_status === "uncommitted").map(p => p.id)),
    [board.state.board]
  );

  useEffect(() => { setSettings(board.state.settings); }, [board.state.settings]);

  function handleOpenModal(p) {
    track("player_modal_opened", { player_id: p.id, player_name: p.name, team: p.team, pos: p.pos });
    setModal(p);
  }

  // Lazy-load the international board the first time the user switches to it.
  useEffect(() => {
    if (boardMode !== "international" || intlBoard !== null) return;
    let alive = true;
    (async () => {
      const all = [];
      let page = 0;
      while (true) {
        const { data, error } = await supabase
          .from("international_players")
          .select("*")
          .range(page * 1000, (page + 1) * 1000 - 1);
        if (error) { console.error("intl board fetch:", error); break; }
        all.push(...(data || []));
        if ((data || []).length < 1000) break;
        page++;
      }
      if (!alive) return;
      setIntlBoard(all);
    })();
    return () => { alive = false; };
  }, [boardMode, intlBoard]);

  // Filtered international list — applies the same search/pos/year/height filters.
  const filteredIntl = useMemo(() => {
    if (!intlBoard) return [];
    const q = search.trim().toLowerCase();
    return intlBoard.filter(p => {
      if (q && !p.name.toLowerCase().includes(q) && !(p.league || "").toLowerCase().includes(q)) return false;
      // Was an inline re-bucketing that used a substring test, so "BIG"
      // matched as a Guard. Goes through the shared helper now.
      if (posFilter.length && !positionsFor(p).some(pos => posFilter.includes(pos))) return false;
      if (heightMin != null || heightMax != null) {
        const inches = playerHeightInches(p.height);
        if (inches == null) return false;
        if (heightMin != null && inches < heightMin) return false;
        if (heightMax != null && inches > heightMax) return false;
      }
      // yearFilter doesn't apply cleanly to intl players (they're "Intl" / classes)
      return true;
    }).sort((a, b) => (b.metrics?.translation_grade ?? 0) - (a.metrics?.translation_grade ?? 0));
  }, [intlBoard, search, posFilter, heightMin, heightMax]);

  function fitById(id) { return coachProfile ? fitFor(coachProfile, id)?.fit ?? null : null; }

  // ── Board filter ──────────────────────────────────────────────────────────
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return board.state.board
      .filter(p => {
        if (portalOnly && !availableIds.has(p.id)) return false;
        if (q && !p.name.toLowerCase().includes(q) && !(p.team || "").toLowerCase().includes(q)) return false;
        if (posFilter.length  && !positionsFor(p).some(pos => posFilter.includes(pos))) return false;
        // Stored years mix "Freshman" (Torvik imports) and "Fr" (admin edits);
        // normalize, and count a redshirt code as its base class.
        if (yearFilter.length && !yearFilter.includes((normalizeYear(p.year) || "").replace(/^RS /, ""))) return false;
        if (heightMin != null || heightMax != null) {
          const inches = playerHeightInches(p.height);
          if (inches == null) return false;
          if (heightMin != null && inches < heightMin) return false;
          if (heightMax != null && inches > heightMax) return false;
        }
        return true;
      })
      .sort((a, b) => (fitFirst ? (fitById(b.id) ?? -1) - (fitById(a.id) ?? -1) : 0) || (b.marketHigh || 0) - (a.marketHigh || 0));
  }, [board.state.board, search, posFilter, yearFilter, heightMin, heightMax, portalOnly, availableIds, fitFirst, coachProfile]);

  // ── View mode: combined roster table ─────────────────────────────────────
  const rosterPlayers = useMemo(() => {
    const retentionById = board.state.retentionById || {};
    const nilById       = board.state.nilById       || {};
    const rosteredIds   = new Set(board.state.roster.map(e => e.id));
    const LEAVING       = new Set(["entering_portal", "entering_draft", "transferred", "graduating"]);

    // Incoming transfers are auto-added to state.roster on load (see useRosterBoard).
    // We still tag those entries as "Incoming" in the table so the user sees the distinction.
    const incomingIdSet = new Set(board.incomingTransfers.map(p => p.id));

    const transfers = board.state.roster
      .map(entry => {
        const p = board.byId(entry.id); if (!p) return null;
        const isIncoming = incomingIdSet.has(entry.id);
        const isIntl     = entry.source === "intl" || p.source === "intl";
        return {
          ...p,
          _type:    isIntl ? "International" : isIncoming ? "Incoming" : "Transfer In",
          _typeKey: isIntl ? "intl"          : isIncoming ? "incoming" : "transfer",
          nilOffer: entry.nilOffer,
        };
      })
      .filter(Boolean);

    const returning = board.returningPlayers
      .filter(p => (retentionById[p.id] || "returning") === "returning")
      .map(p => ({ ...p, _type: "Returning", _typeKey: "returning", nilOffer: nilById[p.id] || 0 }));

    const undecided = board.returningPlayers
      .filter(p => retentionById[p.id] === "undecided")
      .map(p => ({ ...p, _type: "Undecided", _typeKey: "undecided", nilOffer: nilById[p.id] || 0 }));

    const leaving = board.returningPlayers
      .filter(p => LEAVING.has(retentionById[p.id]))
      .map(p => ({ ...p, _type: RETENTION[retentionById[p.id]]?.label || retentionById[p.id], _typeKey: retentionById[p.id], nilOffer: nilById[p.id] || 0 }));

    const custom = board.customPlayers.map(p => ({
      id: p.id, name: p.name, pos: p.pos || "—", year: p.year_label,
      nilOffer: p.nil_offer || 0, _type: "FR/RS", _typeKey: "custom", stats: {},
    }));

    // Official, superadmin-added freshmen for this team (read-only) --
    // excluding anyone torvik_metrics.py has since created a real players
    // row for (they then show up in board.returningPlayers too, with real
    // stats). team_freshmen is a pre-season manual seed nobody retires once
    // the real pipeline catches up to a given freshman, so without this
    // filter the same player doubles up: once with real stats under
    // "Returning"/"Undecided"/etc, and again as a blank "Official FR" row.
    // Matched by name alone (not team) since both lists are already
    // scoped to this one team's roster.
    const returningNameSet = new Set(board.returningPlayers.map(p => (p.name || "").trim().toLowerCase()));
    const officialFresh = (board.teamFreshmen || [])
      .filter(p => !returningNameSet.has((p.name || "").trim().toLowerCase()))
      .map(p => ({
        id: p.id, name: p.name, pos: p.pos || "—", year: "FR", team: p.team,
        nilOffer: 0, _type: "Official FR", _typeKey: "official_fr", _readOnly: true,
        freshman_tier: p.freshman_tier, stats: p.stats || {},
        marketLow: p.marketLow || 0, marketHigh: p.marketHigh || 0, nilValuation: p.nilValuation || 0,
      }));

    return [...transfers, ...returning, ...undecided, ...leaving, ...custom, ...officialFresh];
  }, [board.returningPlayers, board.incomingTransfers, board.state.board, board.state.roster, board.state.retentionById, board.state.nilById, board.customPlayers, board.teamFreshmen]);

  const sortedView = useMemo(() => {
    if (!sortKey) return rosterPlayers;
    const col = VIEW_COLS.find(c => c.label === sortKey);
    if (!col) return rosterPlayers;
    return [...rosterPlayers].sort((a, b) => {
      const av = col.get(a), bv = col.get(b);
      const an = parseFloat(String(av).replace(/[$,—]/g, ""));
      const bn = parseFloat(String(bv).replace(/[$,—]/g, ""));
      const cmp = !isNaN(an) && !isNaN(bn) ? an - bn
        : String(av === "—" ? "zzz" : av).localeCompare(String(bv === "—" ? "zzz" : bv));
      return sortDir === "asc" ? cmp : -cmp;
    });
  }, [rosterPlayers, sortKey, sortDir]);

  function handleSort(label) {
    setSortDir(prev => sortKey === label && prev === "asc" ? "desc" : "asc");
    setSortKey(label);
  }

  const calc = board.calc;

  function handleSettingChange(key, value) {
    let next = { ...board.state.settings, [key]: key === "program" ? value : Number(value) };
    // Picking a program defaults the NIL budget to its conference tier
    // (HM $15M / high MM $12M / MM $8M / LM $4.5M — data/nil_budget_tiers.json).
    // Replaces the old 3-level teams.level lookup.
    if (key === "program" && value) {
      next = { ...next, nilTotal: teamBudgetForConference(getTeamConference(value)) };
    }
    board.commitSettings(next);
    setSettings(next);
  }

  // ── Saved rosters ────────────────────────────────────────────────────────
  useEffect(() => {
    if (!drawerOpen || !activeTeam) return;
    setLoadingDrawer(true);
    Promise.all([
      supabase.from("saved_rosters").select("id, name, created_at, user_id, nil_budget, roster_size, nil_max_pct").eq("team", activeTeam).order("created_at", { ascending: false }),
      supabase.from("coaches").select("user_id, display_name").eq("team", activeTeam),
    ]).then(([{ data: rosters }, { data: coachRows }]) => {
      const coachMap = {};
      (coachRows || []).forEach(c => { coachMap[c.user_id] = c.display_name || "Coach"; });
      setCoaches(coachMap);
      const all = rosters || [];
      setMyRosters(all.filter(r => r.user_id === userId));
      setTeamRosters(all.filter(r => r.user_id !== userId));
      setLoadingDrawer(false);
    });
  }, [drawerOpen, activeTeam, userId]);

  async function handleSaveRoster() {
    if (!saveName.trim()) return;
    setSaving(true);
    try {
      const { data: row, error: rErr } = await supabase
        .from("saved_rosters")
        .insert({ name: saveName.trim(), team: activeTeam, user_id: userId, nil_budget: board.state.settings.nilTotal, roster_size: board.state.settings.scholarships, nil_max_pct: board.state.settings.maxPct })
        .select("id").single();
      if (rErr) throw rErr;

      const { retentionById = {}, nilById = {}, statusById = {}, shortlistIds = [] } = board.state;
      const returning = board.returningPlayers.map(p => ({ roster_id: row.id, player_id: p.id, player_type: retentionById[p.id] || "returning", nil_offer: nilById[p.id] || 0, status: statusById[p.id] || null, shortlisted: shortlistIds.includes(p.id) }));
      const transfers = board.state.roster.map(e => ({ roster_id: row.id, player_id: e.id, player_type: "transfer", nil_offer: e.nilOffer || 0, status: statusById[e.id] || null, shortlisted: shortlistIds.includes(e.id) }));
      const rosteredIds = new Set(board.state.roster.map(e => e.id));
      const shortlistedOnly = shortlistIds.filter(id => !rosteredIds.has(id)).map(id => ({ roster_id: row.id, player_id: id, player_type: "shortlisted", nil_offer: 0, status: statusById[id] || null, shortlisted: true }));

      const { error: pErr } = await supabase.from("saved_roster_players").insert([...returning, ...transfers, ...shortlistedOnly]);
      if (pErr) throw pErr;

      setMyRosters(prev => [{ id: row.id, name: saveName.trim(), created_at: new Date().toISOString(), user_id: userId }, ...prev]);
      setSaveName("");
    } catch (e) { alert("Save failed: " + e.message); }
    setSaving(false);
  }

  async function handleDeleteRoster(rosterId) {
    if (!confirm("Delete this saved roster?")) return;
    await supabase.from("saved_rosters").delete().eq("id", rosterId);
    setMyRosters(prev => prev.filter(r => r.id !== rosterId));
  }

  async function handleLoadRoster(rosterId) {
    const rosterMeta = [...myRosters, ...teamRosters].find(r => r.id === rosterId);
    const { data, error } = await supabase.from("saved_roster_players")
      .select("player_type, nil_offer, status, shortlisted, players(*, player_stats(*))").eq("roster_id", rosterId);
    if (error) { alert("Load failed: " + error.message); return; }

    if (rosterMeta?.nil_budget || rosterMeta?.roster_size) {
      board.commitSettings({ ...board.state.settings, ...(rosterMeta.nil_budget ? { nilTotal: currentTeamBudget(rosterMeta.nil_budget, getTeamConference(activeTeam)) } : {}), ...(rosterMeta.roster_size ? { scholarships: rosterMeta.roster_size } : {}), ...(rosterMeta.nil_max_pct ? { maxPct: rosterMeta.nil_max_pct } : {}) });
    }

    const players = (data || []).map(row => ({
      ...row.players, pos: row.players.primary_position, year: row.players.year,
      height: row.players.height ?? null, hometown: row.players.hometown ?? null,
      ...nilFieldsFromRow(row.players),
      stats: { ...(row.players.player_stats?.[0] || {}) },
      _typeKey: row.player_type, nilOffer: row.nil_offer, _status: row.status, _shortlisted: row.shortlisted,
    }));

    board.loadFromSaved(players);
    if (activeTeam) board.loadReturningRoster(activeTeam);
    setDrawerOpen(false);
  }

  if (!settings) return (
    <><SiteHeader /><div className="app-shell"><div className="empty">Loading…</div></div></>
  );

  const shortlistCount = board.state.shortlistIds.length;

  return (
    <>
      <SiteHeader />
      <div className="app-shell">

        {/* ── Header ─────────────────────────────────────────────────────── */}
        <div className="app-top">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12, marginBottom: 12 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <h1 style={{ margin: 0 }}>Roster Builder</h1>
              {isAdmin && (
                <TeamAutocomplete value={selectedTeam}
                  onChange={t => { setSelectedTeam(t); handleSettingChange("program", t); }}
                  teams={allTeams} coaches={coachNames} placeholder="Search team or coach…" />
              )}
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {!isNonAffiliate && (
                <>
                  <input className="input" placeholder="Name this roster…" style={{ width: 180 }}
                    value={saveName} onChange={e => setSaveName(e.target.value)}
                    onKeyDown={e => e.key === "Enter" && handleSaveRoster()} />
                  <button className="btn btn-primary" disabled={!saveName.trim() || saving} onClick={handleSaveRoster}>
                    {saving ? "Saving…" : "Save"}
                  </button>
                </>
              )}
              <button className="btn btn-ghost" onClick={() => {
                const ret = board.state.retentionById || {}, nil = board.state.nilById || {};
                const returning = board.returningPlayers.filter(p => (ret[p.id] || "returning") === "returning").map(p => ({ ...p, _type: "Returning", nilOffer: nil[p.id] || 0 }));
                const transfers = board.state.roster.map(r => { const p = board.byId(r.id); return p ? { ...p, _type: "Transfer In", nilOffer: r.nilOffer } : null; }).filter(Boolean);
                exportRosterPDF({ team: activeTeam, settings: board.state.settings, players: [...returning, ...transfers], projectedLow: calc.projectedLow, projectedHigh: calc.projectedHigh });
              }}>Export as PDF</button>
              <button className="btn btn-ghost" onClick={() => { track("finder_opened", {}); navigate("/finder"); }}>Find Players</button>
              <button className="btn btn-ghost" onClick={() => setDrawerOpen(true)}>Saved Rosters</button>
              <button className="btn btn-ghost" style={{ color: "#f77", borderColor: "rgba(220,70,70,.3)" }}
                onClick={() => { if (confirm("Reset all roster data?")) board.reset(activeTeam); }}>Reset</button>
            </div>
          </div>

          <BoardFreshness status={board.boardStatus} updatedAt={board.boardUpdatedAt} onRefresh={board.loadPortalBoard} style={{ marginBottom: 12 }} />

          {/* Summary strip */}
          <div style={{ background: "rgba(255,255,255,.04)", border: "1px solid var(--border)", borderRadius: 8, overflow: "hidden" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 24, flexWrap: "wrap", padding: "10px 16px" }}>
              <div>
                <div style={labelStyle}>Roster</div>
                <div style={valueStyle}>{calc.totalRoster} / {settings.scholarships}</div>
              </div>
              <div>
                <div style={labelStyle}>NIL Budget</div>
                <div style={valueStyle}>{money(settings.nilTotal)}</div>
              </div>
              <div>
                <div style={labelStyle}>NIL Committed</div>
                <div style={valueStyle}>{money(calc.nilCommitted)}</div>
              </div>
              <div>
                <div style={labelStyle}>NIL Remaining</div>
                <div style={{ ...valueStyle, color: calc.nilRemaining < 0 ? "#e05c5c" : "inherit" }}>{money(calc.nilRemaining)}</div>
              </div>
              <div>
                <div style={labelStyle}>Max NIL / Player</div>
                <div style={valueStyle}>{money(calc.maxPerPlayer)}</div>
              </div>
              <div>
                <div style={labelStyle}>Projected Roster Value</div>
                <div style={valueStyle}>{money(calc.projectedLow)} – {money(calc.projectedHigh)}</div>
              </div>
              {calc.rosterScore > 0 && (() => {
                const g = rosterGrade(calc.rosterScore);
                return (
                  <div>
                    <div style={labelStyle}>Roster Strength</div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span style={{ background: g.color, color: "#0e1521", fontWeight: 700, fontSize: 13, padding: "2px 10px", borderRadius: 10 }}>
                        {g.label}
                      </span>
                      <span style={{ ...valueStyle, opacity: .45, fontSize: 12 }}>{(calc.rosterScore / 1000000).toFixed(2)}M BTP</span>
                    </div>
                  </div>
                );
              })()}
              {calc.warnings.length > 0 && (
                <div style={{ fontSize: 12, color: "#f87171" }}>
                  ⚠ {calc.warnings[0]}{calc.warnings.length > 1 ? ` +${calc.warnings.length - 1} more` : ""}
                </div>
              )}
              <button className="btn btn-ghost" style={{ marginLeft: "auto", fontSize: 12 }} onClick={() => setSettingsOpen(v => !v)}>
                {settingsOpen ? "Hide Settings ▲" : "Settings ▼"}
              </button>
            </div>

            {settingsOpen && (
              <div style={{ borderTop: "1px solid var(--border)", padding: "12px 16px", display: "flex", flexWrap: "wrap", gap: 12 }}>
                {[
                  { id: "program",      label: "Program",        type: "text",   step: undefined },
                  { id: "scholarships", label: "Scholarships",   type: "number", step: 1 },
                  { id: "nilTotal",     label: "NIL Budget",     type: "number", step: 100000 },
                  { id: "maxPct",       label: "Max NIL / Player (%)", type: "number", step: 0.01 },
                ].map(({ id, label, type, step }) => (
                  <div key={id} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <label style={{ fontSize: 11, opacity: .5 }}>{label}</label>
                    <input className="input" type={type} step={step} value={settings[id] ?? ""}
                      onChange={e => handleSettingChange(id, e.target.value)} style={{ width: 140 }} />
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Sandbox / Build / View / Strength toggle */}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 12 }}>
            {[
              ...(coachProfile ? [{ key: "sandbox", label: "Sandbox" }] : []),
              { key: "build",    label: "Build" },
              { key: "view",     label: "View Roster" },
              { key: "strength", label: "Roster Strength (beta)" },
            ].map(({ key, label }) => (
              <button key={key} onClick={() => setViewMode(key)} style={{
                padding: "6px 18px", borderRadius: 6, fontSize: 13, fontWeight: 500, cursor: "pointer",
                background: viewMode === key ? "rgba(255,255,255,.1)" : "transparent",
                border: viewMode === key ? "1px solid rgba(255,255,255,.2)" : "1px solid transparent",
                color: viewMode === key ? "#fff" : "rgba(255,255,255,.4)",
              }}>
                {label}
              </button>
            ))}
          </div>
        </div>

        {viewMode === "loading" && <div className="empty">Loading…</div>}
        {viewMode === "sandbox" && (
          <RosterSandbox key={activeTeam} team={activeTeam} board={board} profile={coachProfile} midseason={!transferSeasonActive} onOpenPlayer={handleOpenModal} />
        )}

        {/* ── Build mode ──────────────────────────────────────────────────── */}
        {viewMode === "build" && (
          <div className="app-grid app-grid-2col">

            {/* Board panel */}
            <div className="panel">
              <div className="panel-head">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <button type="button" onClick={() => setBoardPanelOpen(o => !o)} style={{
                    display: "flex", alignItems: "center", gap: 8, background: "none", border: "none",
                    padding: 0, cursor: "pointer", color: "inherit",
                  }}>
                    <span style={{ fontSize: 11, opacity: .5, transform: boardPanelOpen ? "rotate(90deg)" : "none", transition: "transform .15s" }}>▸</span>
                    <h2 style={{ margin: 0 }}>Board</h2>
                  </button>
                  <button className="btn btn-ghost" style={{ fontSize: 12 }} onClick={() => setShortlistOpen(true)}>
                    Shortlist{shortlistCount > 0 && (
                      <span style={{ marginLeft: 6, background: "var(--accent,#5b9cf6)", color: "#fff", borderRadius: 10, fontSize: 10, padding: "1px 6px", fontWeight: 600 }}>
                        {shortlistCount}
                      </span>
                    )}
                  </button>
                </div>
                {boardPanelOpen && (<>
                <p className="muted">
                  {boardMode === "domestic" ? "Portal targets. Status subject to change." : "International prospects (RealGM-scraped)."}
                </p>
                <div style={{ display: "flex", gap: 4, marginTop: 6, marginBottom: 4 }}>
                  {[["domestic", "Domestic"], ["international", "International"]].map(([val, lbl]) => (
                    <button key={val} onClick={() => setBoardMode(val)} style={{
                      fontSize: 11, fontWeight: 600, padding: "3px 10px", borderRadius: 12, cursor: "pointer",
                      border: "1px solid",
                      background:  boardMode === val ? "rgba(91,156,246,.18)" : "transparent",
                      color:       boardMode === val ? "#5b9cf6" : "rgba(255,255,255,.45)",
                      borderColor: boardMode === val ? "rgba(91,156,246,.5)" : "rgba(255,255,255,.12)",
                    }}>{lbl}</button>
                  ))}
                </div>
                <div className="panel-tools" style={{ flexWrap: "wrap" }}>
                  <input className="input" type="search" placeholder="Search…" value={search} onChange={e => setSearch(e.target.value)} />
                  <MultiSelectFilter label="positions" options={POSITIONS}
                    value={posFilter} onChange={setPosFilter} width={130} />
                  {boardMode === "domestic" && (
                    <MultiSelectFilter label="years"
                      options={["Fr", "So", "Jr", "Sr"]}
                      value={yearFilter} onChange={setYearFilter} width={110} />
                  )}
                  <RangeFilter label="Ht"
                    min={heightMin} max={heightMax}
                    onChange={(lo, hi) => { setHeightMin(lo); setHeightMax(hi); }}
                    parse={parseHeight} format={formatHeight}
                    placeholder={["min", "max"]} width={55} />
                  {boardMode === "domestic" && (
                    <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, opacity: .7, cursor: "pointer", userSelect: "none", whiteSpace: "nowrap" }}>
                      <input type="checkbox" checked={portalOnly} onChange={e => setPortalOnly(e.target.checked)} />
                      Portal only
                    </label>
                  )}
                  {boardMode === "domestic" && coachProfile && (
                    <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, opacity: .7, cursor: "pointer", userSelect: "none", whiteSpace: "nowrap" }}>
                      <input type="checkbox" checked={fitFirst} onChange={e => setFitFirst(e.target.checked)} />
                      Best fit first
                    </label>
                  )}
                </div>
                {boardMode === "domestic" && coachProfile && fitFirst && !portalOnly && !transferSeasonActive && (
                  <div className="row-sub">During the season, players are suggested based on fit, not availability.</div>
                )}
                <FilterChips
                  items={[
                    ...posFilter.map(p => ({ label: `Pos: ${p}`, onClear: () => setPosFilter(posFilter.filter(x => x !== p)) })),
                    ...yearFilter.map(y => ({ label: `Yr: ${y}`, onClear: () => setYearFilter(yearFilter.filter(x => x !== y)) })),
                    ...(heightMin != null ? [{ label: `Ht ≥ ${formatHeight(heightMin)}`, onClear: () => setHeightMin(null) }] : []),
                    ...(heightMax != null ? [{ label: `Ht ≤ ${formatHeight(heightMax)}`, onClear: () => setHeightMax(null) }] : []),
                  ]}
                  onClearAll={() => { setPosFilter([]); setYearFilter([]); setHeightMin(null); setHeightMax(null); }}
                />
                </>)}
              </div>
              {boardPanelOpen && (
              <div className="list">
                {boardMode === "domestic" ? (
                  filtered.length === 0
                    ? <div className="empty">No players match your filters.</div>
                    : filtered.map(p => (
                      <PlayerCard key={p.id} player={p} fit={fitById(p.id)}
                        inRoster={board.inRoster(p.id)} inShortlist={board.inShort(p.id)}
                        onRoster={id => { track("roster_add", { player_id: id }); board.addToRoster(id); }}
                        onShortlist={id => { track("shortlist_add", { player_id: id }); board.addToShortlist(id); }}
                        onClick={handleOpenModal}
                      />
                    ))
                ) : (
                  intlBoard === null
                    ? <div className="empty">Loading international board…</div>
                    : filteredIntl.length === 0
                      ? <div className="empty">No international players match your filters.</div>
                      : filteredIntl.map(p => {
                          const onRoster = board.inRoster(p.id);
                          const tg = p.metrics?.translation_grade;
                          return (
                            <div key={p.id} className="row row-click"
                              onClick={e => { if (!e.target.closest("button")) handleOpenModal(p); }}>
                              <div className="row-main">
                                <div className="row-title">{p.name}</div>
                                <div className="row-sub" style={{ fontSize: 11 }}>
                                  {[p.league, p.primary_position, p.height, p.country_of_origin].filter(Boolean).join(" · ")}
                                  {tg != null && ` · TG ${Math.round(tg)}`}
                                </div>
                              </div>
                              <div className="row-actions">
                                <button className="btn btn-primary" style={{ fontSize: 11 }}
                                  disabled={onRoster}
                                  onClick={e => { e.stopPropagation(); board.addIntlToRoster(p); }}>
                                  {onRoster ? "Added" : "+ Roster"}
                                </button>
                              </div>
                            </div>
                          );
                        })
                )}
              </div>
              )}
            </div>

            {/* Roster panel */}
            <div className="panel">
              <div className="panel-head">
                <button type="button" onClick={() => setRosterPanelOpen(o => !o)} style={{
                  display: "flex", alignItems: "center", gap: 8, background: "none", border: "none",
                  padding: 0, cursor: "pointer", color: "inherit",
                }}>
                  <span style={{ fontSize: 11, opacity: .5, transform: rosterPanelOpen ? "rotate(90deg)" : "none", transition: "transform .15s" }}>▸</span>
                  <h2 style={{ margin: 0 }}>Roster</h2>
                </button>
                {rosterPanelOpen && <p className="muted">Returning players + incoming transfers + portal adds.</p>}
              </div>
              {rosterPanelOpen && (
              <div className="list">
                {(() => {
                  const retById = board.state.retentionById || {};
                  const nilById = board.state.nilById || {};

                  // Flat list, not split into Returning/Undecided/Leaving --
                  // that grouping only means anything once transfer season
                  // is actually underway and players' retention status has
                  // started to diverge. The RetentionBadge on each row still
                  // lets it be set; it's just not used to sort players into
                  // separate sections here.
                  const returningGroup = board.returningPlayers;

                  const makeReturningRow = (p) => {
                    const status = retById[p.id] || "returning";
                    return (
                      <div key={p.id} className="row row-click"
                        onClick={e => { if (!e.target.closest("button,input")) handleOpenModal({ ...p, _typeKey: status }); }}>
                        <div className="row-main">
                          <div className="row-title" style={{ fontSize: 13 }}>{p.name}</div>
                          <div className="row-sub" style={{ fontSize: 11 }}>{p.primary_position || p.pos} · {p.year}</div>
                          <NilInput value={nilById[p.id] || 0} onCommit={val => board.updateReturningNil(p.id, val)} />
                        </div>
                        {transferSeasonActive && (
                          <RetentionBadge value={status} onChange={val => board.setRetention(p.id, val)} />
                        )}
                      </div>
                    );
                  };

                  const hasAnything = board.state.roster.length || board.returningPlayers.length || board.customPlayers.length;

                  // Split rostered entries: committed-incoming vs international vs manual portal adds.
                  const incomingIdSet   = new Set(board.incomingTransfers.map(p => p.id));
                  const incomingEntries = board.state.roster.filter(e => incomingIdSet.has(e.id) && e.source !== "intl");
                  const intlEntries     = board.state.roster.filter(e => e.source === "intl");
                  const portalEntries   = board.state.roster.filter(e => !incomingIdSet.has(e.id) && e.source !== "intl");

                  const renderRosterRow = (entry) => {
                    const p = board.byId(entry.id);
                    if (!p) return null;
                    const typeKey = entry.source === "intl" || p.source === "intl" ? "intl" : "transfer";
                    return (
                      <div key={entry.id} className="row row-click"
                        onClick={e => { if (!e.target.closest("button,input")) handleOpenModal({ ...p, _typeKey: typeKey, nilOffer: entry.nilOffer }); }}>
                        <div className="row-main">
                          <div className="row-title">{p.name}</div>
                          <div className="row-sub">{p.team} · {p.pos} · {p.year}</div>
                          <NilInput value={entry.nilOffer || 0} onCommit={val => board.updateOffer(entry.id, val)} />
                        </div>
                        <div className="row-actions">
                          <button className="btn btn-ghost"
                            onClick={e => { e.stopPropagation(); board.removeFromRoster(entry.id); }}>Remove</button>
                        </div>
                      </div>
                    );
                  };

                  return (
                    <>
                      {/* 1. Incoming transfers (auto-added from portal_transfers) */}
                      {incomingEntries.length > 0 && (
                        <>
                          <div className="sub-label" style={{ color: "#34d399" }}>Incoming Transfers ({incomingEntries.length})</div>
                          {incomingEntries.map(renderRosterRow)}
                        </>
                      )}

                      {/* 2. Manual portal adds */}
                      {portalEntries.length > 0 && (
                        <>
                          <div className="sub-label" style={{ color: "#5b9cf6" }}>Portal Adds ({portalEntries.length})</div>
                          {portalEntries.map(renderRosterRow)}
                        </>
                      )}

                      {/* 2b. International signings */}
                      {intlEntries.length > 0 && (
                        <>
                          <div className="sub-label" style={{ color: "#a78bfa" }}>International ({intlEntries.length})</div>
                          {intlEntries.map(renderRosterRow)}
                        </>
                      )}

                      {/* 3. Returning -- label itself only shows once a superadmin
                          flips transfer_season_active on in /admin; outside the
                          transfer window every on_board player defaults to
                          "returning" so the label is pure noise. The rows
                          themselves (and the ability to set retention status
                          per row) are unaffected either way. */}
                      {returningGroup.length > 0 && (
                        <>
                          {transferSeasonActive && (
                            <div className="sub-label" style={{ color: "#4ade80" }}>Returning ({returningGroup.length})</div>
                          )}
                          {returningGroup.map(p => makeReturningRow(p))}
                        </>
                      )}

                      {/* 4. Shortlist */}
                      {board.state.shortlistIds.length > 0 && (
                        <>
                          <div className="sub-label">Shortlist ({board.state.shortlistIds.length})</div>
                          {board.state.shortlistIds.map(id => {
                            const p = board.byId(id);
                            if (!p) return null;
                            return (
                              <div key={id} className="row row-click"
                                onClick={e => { if (!e.target.closest("button")) handleOpenModal(p); }}>
                                <div className="row-main">
                                  <div className="row-title" style={{ fontSize: 13 }}>{p.name}</div>
                                  <div className="row-sub" style={{ fontSize: 11 }}>{p.team} · {p.pos} · {p.year}</div>
                                </div>
                                <div className="row-actions">
                                  <button className="btn btn-ghost" style={{ fontSize: 11 }}
                                    onClick={e => { e.stopPropagation(); board.removeFromShortlist(id); }}>✕</button>
                                  <button className="btn btn-primary" style={{ fontSize: 11 }}
                                    onClick={e => { e.stopPropagation(); board.addToRoster(id); }}>+ Roster</button>
                                </div>
                              </div>
                            );
                          })}
                        </>
                      )}

                      {/* 5. Freshmen / Redshirts */}
                      <CustomPlayersSection
                        customPlayers={board.customPlayers}
                        freshmanTiers={board.freshmanTiers}
                        onAdd={board.addCustomPlayer}
                        onRemove={handleCustomRemove}
                        onNilChange={handleCustomNilChange}
                        onNilBlur={handleCustomNilBlur}
                        activeTeam={activeTeam}
                        userId={userId}
                      />

                      {!hasAnything && <div className="empty">No roster players yet.</div>}
                    </>
                  );
                })()}
              </div>
              )}
            </div>
          </div>
        )}

        {/* ── View mode ───────────────────────────────────────────────────── */}
        {viewMode === "view" && (
          <div style={{ overflowX: "auto", marginTop: 8 }}>
            {sortedView.length === 0
              ? <div className="empty">No players yet. Add your returning roster and portal targets in Build mode.</div>
              : (
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                  <thead>
                    <tr>
                      {VIEW_COLS.map(col => (
                        <th key={col.label} style={{ ...thStyle, cursor: "pointer", userSelect: "none" }} onClick={() => handleSort(col.label)}>
                          {col.label}{sortKey === col.label ? (sortDir === "asc" ? " ▲" : " ▼") : ""}
                        </th>
                      ))}
                      <th style={thStyle} />
                    </tr>
                  </thead>
                  <tbody>
                    {sortedView.map((p, i) => (
                      <tr key={p.id ?? i} className="row-click"
                        style={{ borderBottom: "1px solid var(--border)" }}
                        onClick={e => { if (!e.target.closest("input,button")) handleOpenModal(p); }}>
                        {VIEW_COLS.map(col => (
                          <td key={col.label} style={{
                            ...tdStyle,
                            color: col.label === "Type" ? (TYPE_COLOR[p._type] || "inherit") : "inherit",
                            fontWeight: col.label === "Type" ? 500 : "inherit",
                          }}>
                            {col.label === "Type" && transferSeasonActive && p._typeKey !== "transfer" && p._typeKey !== "incoming" && p._typeKey !== "custom" && p._typeKey !== "intl" ? (
                              <div onClick={e => e.stopPropagation()}>
                                <RetentionBadge value={p._typeKey} onChange={val => board.setRetention(p.id, val)} />
                              </div>
                            ) : col.isNil ? (
                              <NilInput value={p.nilOffer || 0} onCommit={val => {
                                if (p._typeKey === "transfer" || p._typeKey === "incoming" || p._typeKey === "intl") board.updateOffer(p.id, val);
                                else if (p._typeKey !== "custom") board.updateReturningNil(p.id, val);
                              }} />
                            ) : col.get(p)}
                          </td>
                        ))}
                        <td style={{ ...tdStyle, textAlign: "right" }}>
                          {(p._typeKey === "transfer" || p._typeKey === "incoming" || p._typeKey === "intl") && (
                            <button className="btn btn-ghost"
                              style={{ fontSize: 11, padding: "2px 8px", color: "#f77", borderColor: "rgba(220,70,70,.3)" }}
                              onClick={e => { e.stopPropagation(); board.removeFromRoster(p.id); }}>Remove</button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )
            }
          </div>
        )}

        {/* ── Roster Strength breakdown ───────────────────────────────────── */}
        {viewMode === "strength" && <RosterStrengthPanel calc={calc} onOpenModal={handleOpenModal} allPlayers={board.state.board} teamFreshmenAll={board.allTeamFreshmen} rosterIntl={rosterPlayers.filter(p => p._typeKey === "intl")} freshmanTiers={board.freshmanTiers} userTeam={activeTeam} customOrder={depthChartOrder} setCustomOrder={setDepthChartOrder} starterCounts={depthStarterCounts} setStarterCounts={setDepthStarterCounts} showRawValues={isAdmin} />}

      </div>

      {/* ── Shortlist drawer ────────────────────────────────────────────── */}
      {shortlistOpen && (
        <>
          <div className="modal-backdrop" onClick={() => setShortlistOpen(false)} />
          <div style={{ position: "fixed", top: 0, right: 0, bottom: 0, zIndex: 201, width: "min(360px, 100vw)", background: "#0e1521", borderLeft: "1px solid var(--border)", display: "flex", flexDirection: "column" }}>
            <div style={{ padding: "20px 20px 16px", borderBottom: "1px solid var(--border)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>Shortlist</h3>
              <button className="btn btn-ghost" onClick={() => setShortlistOpen(false)}>Close</button>
            </div>
            <div style={{ overflowY: "auto", flex: 1 }}>
              {board.state.shortlistIds.length === 0
                ? <div className="empty" style={{ padding: 20 }}>No shortlisted players yet.</div>
                : board.state.shortlistIds.map(id => {
                    const p = board.byId(id);
                    if (!p) return null;
                    return (
                      <div key={id} className="row row-click" style={{ padding: "10px 16px" }}
                        onClick={e => { if (!e.target.closest("button")) handleOpenModal(p); }}>
                        <div className="row-main">
                          <div className="row-title">{p.name}</div>
                          <div className="row-sub">{p.team} · {p.pos} · {p.year}</div>
                        </div>
                        <div className="row-actions">
                          <button className="btn btn-ghost" style={{ fontSize: 11 }}
                            onClick={e => { e.stopPropagation(); board.removeFromShortlist(id); }}>✕</button>
                          <button className="btn btn-primary" style={{ fontSize: 11 }}
                            onClick={e => { e.stopPropagation(); board.addToRoster(id); setShortlistOpen(false); }}>Roster</button>
                        </div>
                      </div>
                    );
                  })
              }
            </div>
          </div>
        </>
      )}

      {/* ── Saved Rosters drawer ─────────────────────────────────────────── */}
      {drawerOpen && (
        <>
          <div className="modal-backdrop" onClick={() => setDrawerOpen(false)} />
          <div style={{ position: "fixed", top: 0, right: 0, bottom: 0, zIndex: 201, width: "min(400px, 100vw)", background: "#0e1521", borderLeft: "1px solid var(--border)", display: "flex", flexDirection: "column" }}>
            <div style={{ padding: "20px 20px 16px", borderBottom: "1px solid var(--border)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>Saved Rosters</h3>
              <button className="btn btn-ghost" onClick={() => setDrawerOpen(false)}>Close</button>
            </div>
            <div style={{ overflowY: "auto", flex: 1, padding: 20, display: "flex", flexDirection: "column", gap: 24 }}>
              {loadingDrawer ? <div style={{ opacity: .4, fontSize: 13 }}>Loading…</div> : (
                <>
                  <div>
                    <div style={drawerHeadStyle}>My Rosters ({myRosters.length})</div>
                    {myRosters.length === 0
                      ? <div style={{ fontSize: 13, opacity: .35 }}>No saved rosters yet.</div>
                      : <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                          {myRosters.map(r => (
                            <div key={r.id} style={rosterCardStyle}>
                              <div>
                                <div style={{ fontWeight: 600, fontSize: 13 }}>{r.name}</div>
                                <div style={{ fontSize: 11, opacity: .4, marginTop: 2 }}>{new Date(r.created_at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}</div>
                              </div>
                              <div style={{ display: "flex", gap: 6 }}>
                                <button className="btn btn-ghost" style={{ fontSize: 11, padding: "3px 10px" }} onClick={() => handleLoadRoster(r.id)}>Load</button>
                                <button className="btn btn-ghost" style={{ fontSize: 11, padding: "3px 10px", color: "#f77", borderColor: "rgba(220,70,70,.3)" }} onClick={() => handleDeleteRoster(r.id)}>Delete</button>
                              </div>
                            </div>
                          ))}
                        </div>
                    }
                  </div>
                  {teamRosters.length > 0 && (
                    <div>
                      <div style={drawerHeadStyle}>Staff Rosters ({teamRosters.length})</div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {teamRosters.map(r => (
                          <div key={r.id}>
                            <div style={{ fontSize: 10, opacity: .35, marginBottom: 4, paddingLeft: 2 }}>{coaches[r.user_id] || "Coach"}</div>
                            <div style={rosterCardStyle}>
                              <div>
                                <div style={{ fontWeight: 600, fontSize: 13 }}>{r.name}</div>
                                <div style={{ fontSize: 11, opacity: .4, marginTop: 2 }}>{new Date(r.created_at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}</div>
                              </div>
                              <button className="btn btn-ghost" style={{ fontSize: 11, padding: "3px 10px" }} onClick={() => handleLoadRoster(r.id)}>Load</button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </>
      )}

      {modal && (
        modal.source === "intl" || modal._typeKey === "intl" ? (
          <IntlPlayerModal
            profile={modal}
            onClose={() => setModal(null)}
            onAddToRoster={(p) => { board.addIntlToRoster(p); setModal(null); }}
            alreadyOnRoster={board.inRoster(modal.id)}
            canAddToRoster={!!activeTeam}
            onSelectPlayer={(client) => setModal(client)}
          />
        ) : (
          <PlayerModal
            player={modal}
            onClose={() => setModal(null)}
            onReplace={["returning", "undecided", "transfer"].includes(modal._typeKey)
              ? () => navigate(`/finder?mode=current&replace=${modal.id}`)
              : undefined}
          />
        )
      )}

    </>
  );
}

const labelStyle = { fontSize: 10, textTransform: "uppercase", letterSpacing: ".06em", opacity: .4, fontWeight: 500 };
const valueStyle = { fontSize: 15, fontWeight: 600, marginTop: 2 };
const drawerHeadStyle = { fontSize: 11, textTransform: "uppercase", letterSpacing: ".06em", opacity: .4, marginBottom: 10, fontWeight: 500 };
const rosterCardStyle = { background: "rgba(255,255,255,.04)", border: "1px solid var(--border)", borderRadius: 8, padding: "10px 14px", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 };
const thStyle = { padding: "10px 12px", textAlign: "left", background: "rgba(0,0,0,.6)", backdropFilter: "blur(6px)", position: "sticky", top: 0, whiteSpace: "nowrap", borderBottom: "1px solid var(--border)", fontWeight: 500, fontSize: 12 };
const tdStyle = { padding: "8px 12px", whiteSpace: "nowrap", verticalAlign: "middle" };
