import { useState, useEffect, useMemo } from "react";
import { SiteHeader } from "@/components/SiteHeader";
import { PlayerModal } from "@/components/PlayerModal";
import { supabase }   from "@/lib/supabase";
import { useTeamLogos } from "@/hooks/useTeamLogos";
import { money, nilValue } from "@/lib/display";
import { getTeamConference } from "@/lib/teamLookup";
import { valueCeilingFor, scaleLegacyDollars, HM_PLAYER_CEILING, ratingDollars } from "@/lib/nilBudget";
import { POSITIONS, DEFAULT_STARTER_COUNTS, assignToPositions, positionLabel } from "@/lib/positions";

// ── Previous BTP scoring formula (kept for reference) ─────────────────────
// const SLOT_WEIGHTS = [1.0, 0.55, 0.30, 0.15, 0.08];
// function playerScore(p) {
//   const sei    = (p.sei || 0) * 15000;
//   const ath    = (p.ath || 0) * 5000;
//   const ris    = (p.ris || 0) * 4000;
//   const dds    = (p.dds || 0) * 4000;
//   const cdi    = (p.cdi || 0) * 4000;
//   const market = (p.open_market_high || 0);
//   return sei * 0.50 + market * 0.15 + ath * 0.13 + ris * 0.08 + dds * 0.08 + cdi * 0.06;
// }
// function scoreTeam(players) {
//   const byPos = {};
//   players.forEach(p => {
//     const pos = p.primary_position || "Wing";
//     if (!byPos[pos]) byPos[pos] = [];
//     byPos[pos].push(p);
//   });
//   let total = 0;
//   Object.values(byPos).forEach(group => {
//     group.sort((a, b) => playerScore(b) - playerScore(a))
//          .forEach((p, i) => { total += playerScore(p) * (SLOT_WEIGHTS[i] ?? 0.05); });
//   });
//   return total;
// }
// ──────────────────────────────────────────────────────────────────────────────

// Individual player score used only for sorting within the expand row
function playerScore(p) {
  return ratingHigh(p);
}

// Market high on the RATING scale (uncompressed by the NIL premium ramp --
// see ratingScaleFor in @/lib/nilBudget). Every ranking, grade and score on
// this page uses it; only the dollar amounts shown as text stay on the price.
function ratingHigh(p) {
  return ratingDollars(p, p.open_market_high);
}

// Depth coefficient: C_n = 1 + (n-1) * 0.05, where n is 1-indexed rank within position group.
// Rewards roster depth — each successive player at a position is worth slightly more.
function depthCoeff(zeroIdx) {
  return 1 + zeroIdx * 0.05;
}

// Team score = sum of (MPV * C_i) per position group, players sorted by MPV desc within group.
function scoreTeam(players) {
  if (!players.length) return 0;
  // Players with no market value don't count toward the class-size divisor.
  const numPlayers = players.filter(p => ratingHigh(p) > 0).length;
  if (!numPlayers) return 0;   // guard: an all-zero-value class used to divide by 0 → NaN

  // Assign each player to one position so a multi-position player isn't
  // counted in two depth groups.
  const byPos = assignToPositions(players, DEFAULT_STARTER_COUNTS, ratingHigh);
  let total = 0;
  Object.values(byPos).forEach(group => {
    group
      .sort((a, b) => ratingHigh(b) - ratingHigh(a))
      .forEach((p, i) => { total += ratingHigh(p) * depthCoeff(i); });
  });
  return total / numPlayers;  // normalize for class size
}

// Individual player grade — calibrated to single-player NIL market value
// Cutoffs are on the legacy $3M-cap scale, rescaled to `ceiling` (the per-
// player cap this sport's values were computed under -- see @/lib/nilBudget).
function grade(nilValue, ceiling = HM_PLAYER_CEILING) {
  const v = (Number(nilValue) || 0) / scaleLegacyDollars(1, ceiling);
  if (v >= 2_000_000) return { label: "A+", color: "#4ade80" };  // HM All-American / Pre-Draft
  if (v >= 1_600_000) return { label: "A",  color: "#4ade80" };  // HM All-Conference (high)
  if (v >= 1_200_000) return { label: "A-", color: "#86efac" };  // HM All-Conference
  if (v >=   700_000) return { label: "B+", color: "#a3e635" };  // HM Starter (high)
  if (v >=   550_000) return { label: "B",  color: "#bef264" };  // HM Starter
  if (v >=   400_000) return { label: "B-", color: "#d9f99d" };  // HM Starter / MM All-Conference
  if (v >=   300_000) return { label: "C+", color: "#fde68a" };  // HM Rotation (high)
  if (v >=   200_000) return { label: "C",  color: "#fcd34d" };  // HM Rotation / MM Starter
  if (v >=   150_000) return { label: "C-", color: "#fbbf24" };  // HM Rotation (low)
  if (v >=   100_000) return { label: "D",  color: "#fb923c" };  // MM Starter / LM All-Conference
  return { label: "F", color: "#f87171" };                        // LM Rotation
}

// Team class grade — calibrated to the depth-weighted sum produced by scoreTeam().
// Reference anchors:
//   5 commits @ $400k avg  ≈  $2.1M  →  B   (solid mid-major class)
//   6 commits @ $700k avg  ≈  $4.3M  →  A-  (typical power-conf class)
//   8 commits @ $1M avg    ≈  $8.4M  →  A+  (elite class)
function teamGrade(score) {
  const v = Number(score) || 0;
  if (v >= 1_500_000) return { label: "A+", color: "#4ade80" };
  if (v >= 1_300_000) return { label: "A",  color: "#4ade80" };
  if (v >= 1_000_000) return { label: "A-", color: "#86efac" };
  if (v >= 800_000) return { label: "B+", color: "#a3e635" };
  if (v >= 600_000) return { label: "B",  color: "#bef264" };
  if (v >= 400_000) return { label: "B-", color: "#d9f99d" };
  if (v >= 200_000) return { label: "C", color: "#fde68a" };

  return { label: "F", color: "#f87171" };
}

function displayName(name) {
  return (name || "").replace(/\s+(II|III|IV|V|Jr\.?|Sr\.?)$/i, "").trim();
}

function toModalPlayer(p) {
  return {
    id:           p.id,
    name:         p.name,
    espn_id:      p.espn_id   ?? null,
    team:         p.current_team ?? null,
    conf:         getTeamConference(p.current_team) ?? p.conference ?? null,
    pos:          p.primary_position ?? null,
    positions:    p.positions ?? null,
    year:         p.year ?? null,
    height:       p.height   ?? null,
    hometown:     p.hometown ?? null,
    marketLow:    p.open_market_low  ?? 0,
    marketHigh:   p.open_market_high ?? 0,
    nilValuation: p.nil_valuation    ?? 0,
    nilRatingValue: p.nil_rating_value ?? null, // uncompressed NIL (premium ramp) -- see ratingScaleFor in @/lib/nilBudget
    nilOvrValue:    p.nil_ovr_value ?? null, // OVR basis (option B) -- see ovrScaleFor in @/lib/nilBudget
  };
}

function TeamExpandRow({ r, colCount, onOpenModal, valueCeiling = HM_PLAYER_CEILING }) {
  const sortedPlayers = useMemo(() => {
    // Sort by the position each player was actually assigned to, so the list
    // order matches the position groups rendered above it.
    const posOf = {};
    for (const pos of POSITIONS) for (const p of (r.byPos[pos] || [])) posOf[p.id] = pos;
    return [...r.players].sort((a, b) => {
      const posA = POSITIONS.indexOf(posOf[a.id] ?? "SF");
      const posB = POSITIONS.indexOf(posOf[b.id] ?? "SF");
      if (posA !== posB) return posA - posB;
      return playerScore(b) - playerScore(a);
    });
  }, [r.players, r.byPos]);

  const posCounts = POSITIONS.map(pos => ({
    pos,
    players: (r.byPos[pos] || []).sort((a, b) => playerScore(b) - playerScore(a)),
  })).filter(g => g.players.length > 0);

  return (
    <tr>
      <td colSpan={colCount} style={{ padding: 0, background: "rgba(0,0,0,.35)", borderBottom: "2px solid var(--border)" }}>
        <div style={{ padding: "16px 20px" }}>
          {/* Position group bars */}
          <div style={{ display: "flex", gap: 12, marginBottom: 16, flexWrap: "wrap" }}>
            {posCounts.map(({ pos, players }) => {
              return (
                <div key={pos} style={{ flex: "1 1 200px", minWidth: 180, background: "rgba(255,255,255,.04)", borderRadius: 8, padding: "10px 14px" }}>
                  <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: ".06em", opacity: .5, marginBottom: 8 }}>{pos}</div>
                  {players.map((p, i) => {
                    const pct = Math.min((ratingHigh(p) / scaleLegacyDollars(2_000_000, valueCeiling)) * 100, 100);
                    const g = grade(ratingHigh(p), valueCeiling);
                    return (
                      <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                        <span style={{ background: g.color, color: "#0e1521", fontWeight: 700, fontSize: 10, padding: "1px 6px", borderRadius: 8, minWidth: 26, textAlign: "center" }}>{g.label}</span>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 4 }}>
                            <span style={{ fontWeight: 600, fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{displayName(p.name)}</span>
                            <span style={{ fontSize: 11, opacity: .45, whiteSpace: "nowrap" }}>{p.year || "—"}</span>
                          </div>
                          <div style={{ height: 3, background: "rgba(255,255,255,.08)", borderRadius: 2, marginTop: 3 }}>
                            <div style={{ height: "100%", width: `${pct}%`, background: g.color, borderRadius: 2, opacity: .7 }} />
                          </div>
                        </div>
                        <span style={{ fontSize: 11, opacity: .4, whiteSpace: "nowrap" }}>{nilValue(p.open_market_high)}</span>
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>

          {/* Full player table */}
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
            <thead>
              <tr style={{ opacity: .45 }}>
                {["Player", "Pos", "Yr", "Market High", "PPG", "RPG", "APG"].map(h => (
                  <th key={h} style={{ padding: "4px 10px", textAlign: "left", fontWeight: 600, fontSize: 11, borderBottom: "1px solid var(--border)" }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sortedPlayers.map(p => (
                <tr key={p.id}
                  onClick={() => onOpenModal && onOpenModal(p)}
                  style={{ borderBottom: "1px solid rgba(255,255,255,.04)", cursor: "pointer" }}
                  onMouseEnter={e => e.currentTarget.style.background = "rgba(255,255,255,.04)"}
                  onMouseLeave={e => e.currentTarget.style.background = ""}
                >
                  <td style={{ padding: "6px 10px", fontWeight: 500 }}>{displayName(p.name)}</td>
                  <td style={{ padding: "6px 10px", opacity: .6 }}>{positionLabel(p)}</td>
                  <td style={{ padding: "6px 10px", opacity: .6 }}>{p.year || "—"}</td>
                  <td style={{ padding: "6px 10px" }}>{nilValue(p.open_market_high)}</td>
                  <td style={{ padding: "6px 10px", opacity: .7 }}>{p.ppg != null ? Number(p.ppg).toFixed(1) : "—"}</td>
                  <td style={{ padding: "6px 10px", opacity: .7 }}>{p.rpg != null ? Number(p.rpg).toFixed(1) : "—"}</td>
                  <td style={{ padding: "6px 10px", opacity: .7 }}>{p.apg != null ? Number(p.apg).toFixed(1) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </td>
    </tr>
  );
}

export function PortalRankingsPage({ sport = "men" }) {
  const isWomens = sport === "women";
  const vwPlayersTable = isWomens ? "vw_w_players" : "vw_players";

  const teamLogos = useTeamLogos();
  const [rows,      setRows]      = useState([]);
  const [loading,   setLoading]   = useState(true);
  const [search,     setSearch]     = useState("");
  const [posFilter,  setPosFilter]  = useState("all");
  const [confFilter, setConfFilter] = useState("all");
  const [expanded,   setExpanded]   = useState(null);
  const [modal,     setModal]     = useState(null);

  useEffect(() => {
    async function load() {
      setLoading(true);
      // Committed transfers and their destination team now live inline on
      // the player row itself (transfer_status/transfer_to_team), so this
      // is one query instead of a portal_transfers join followed by a
      // second vw_players fetch for full player data.
      const COLS = "id, name, primary_position, positions, open_market_high, open_market_low, sei, ath, ris, dds, cdi, nil_valuation, year, ppg, rpg, apg, espn_id, current_team, conference, height, hometown, transfer_to_team";
      const fetchCommits = cols => supabase
        .from(vwPlayersTable)
        .select(cols)
        .eq("player_status", "transferring")
        .eq("transfer_status", "committed")
        .not("transfer_to_team", "is", null);
      // Men's also wants nil_rating_value (supabase/add_nil_rating_value.sql).
      // An explicit select of a column the view doesn't have yet fails the
      // whole query, so fall back to the base columns until the migration's
      // view step has run (ratingHigh() then just uses the price, as before).
      // Same for nil_ovr_value (supabase/add_nil_ovr_value.sql): try the
      // richest column list first and drop the newest column on each failure.
      const tries = isWomens ? [COLS] : [`${COLS}, nil_rating_value, nil_ovr_value`, `${COLS}, nil_rating_value`, COLS];
      let players, error;
      for (const cols of tries) {
        ({ data: players, error } = await fetchCommits(cols));
        if (!error) break;
      }

      if (error) { console.error(error); setLoading(false); return; }
      if (!players?.length) { setRows([]); setLoading(false); return; }

      const teamMap = {};
      players.forEach(p => {
        const team = p.transfer_to_team;
        if (!teamMap[team]) teamMap[team] = [];
        teamMap[team].push(p);
      });

      const scored = Object.entries(teamMap).filter(([, players]) => players.length >= 3).map(([team, players]) => ({
        team,
        players,
        conference: getTeamConference(team),
        raw: scoreTeam(players),
        commits: players.length,
        // Same one-player-one-slot assignment scoreTeam uses, so the displayed
        // position groups match what was actually scored.
        byPos: assignToPositions(players, DEFAULT_STARTER_COUNTS, ratingHigh),
        topCommit: [...players].sort((a, b) => ratingHigh(b) - ratingHigh(a))[0],
        marketTotal: players.reduce((s, p) => s + (p.open_market_high || 0), 0),
      }));

      scored.sort((a, b) => b.raw - a.raw);
      const n = scored.length;
      const ranked = scored.map((t, i) => ({
        ...t,
        rank: i + 1,
        percentile: Math.round(100 - (i / (n - 1 || 1)) * 100),
      }));

      setRows(ranked);
      setLoading(false);
    }
    load();
  }, [vwPlayersTable]);

  const conferences = useMemo(() =>
    [...new Set(rows.map(r => r.conference).filter(Boolean))].sort(),
  [rows]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter(r => {
      if (q && !r.team.toLowerCase().includes(q)) return false;
      if (posFilter !== "all" && !r.byPos[posFilter]?.length) return false;
      if (confFilter !== "all" && r.conference !== confFilter) return false;
      return true;
    });
  }, [rows, search, posFilter, confFilter]);

  // Total header count: "", Rank, Team, Grade, Class Score, Commits,
  // <one per position>, Proj. Transfer Value, Top Commit.
  const COL_COUNT = 8 + POSITIONS.length;   // 13 with five positions

  return (
    <>
      <SiteHeader />
      {modal && <PlayerModal player={modal} {...(isWomens ? { sport: "womens" } : {})} onClose={() => setModal(null)} />}
      <div className="app-shell">
        <div className="app-top">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12, marginBottom: 16 }}>
            <div>
              <h1 style={{ margin: 0 }}>Portal Rankings</h1>
              <p className="muted" style={{ marginTop: 4 }}>
                Teams ranked by portal class strength. Click a team to see roster construction.
              </p>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <input className="input" placeholder="Search team…" value={search} onChange={e => setSearch(e.target.value)} style={{ width: 180 }} />
              <select className="input" value={confFilter} onChange={e => setConfFilter(e.target.value)}>
                <option value="all">All conferences</option>
                {conferences.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
              <select className="input" value={posFilter} onChange={e => setPosFilter(e.target.value)}>
                <option value="all">All positions</option>
                {POSITIONS.map(p => <option key={p} value={p}>{p}</option>)}
              </select>
            </div>
          </div>
        </div>

        {loading
          ? <div className="empty">Loading portal data…</div>
          : filtered.length === 0
          ? <div className="empty">No results.</div>
          : (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead>
                  <tr>
                    {["", "Rank", "Team", "Grade", "Class Score", "Commits", ...POSITIONS, "Proj. Transfer Value", "Top Commit"].map(h => (
                      <th key={h} style={thStyle}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filtered.map(r => {
                    const g = teamGrade(r.raw);
                    const isOpen = expanded === r.team;
                    const posScore = pos => {
                      const players = (r.byPos[pos] || []).sort((a, b) => playerScore(b) - playerScore(a));
                      if (!players.length) return <span style={{ opacity: .25 }}>—</span>;
                      return (
                        <div>
                          <span style={{ fontWeight: 600 }}>{displayName(players[0].name).split(" ").pop()}</span>
                          {players.length > 1 && <span style={{ opacity: .4, fontSize: 11 }}> +{players.length - 1}</span>}
                        </div>
                      );
                    };
                    return (
                      <>
                        <tr
                          key={r.team}
                          onClick={() => setExpanded(isOpen ? null : r.team)}
                          style={{ borderBottom: isOpen ? "none" : "1px solid var(--border)", cursor: "pointer", background: isOpen ? "rgba(91,156,246,.07)" : undefined, transition: "background .15s" }}
                          onMouseEnter={e => { if (!isOpen) e.currentTarget.style.background = "rgba(255,255,255,.03)"; }}
                          onMouseLeave={e => { if (!isOpen) e.currentTarget.style.background = ""; }}
                        >
                          <td style={{ ...tdStyle, width: 28, opacity: .4, fontSize: 11 }}>
                            {isOpen ? "▾" : "▸"}
                          </td>
                          <td style={{ ...tdStyle, fontWeight: 700, opacity: .5, width: 48 }}>#{r.rank}</td>
                          <td style={tdStyle}>
                            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                              {teamLogos[r.team]
                                ? <div style={{ width: 32, height: 32, borderRadius: "50%", background: "rgba(255,255,255,.07)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, overflow: "hidden" }}>
                                    <img src={teamLogos[r.team]} alt={r.team} style={{ width: "72%", height: "72%", objectFit: "contain" }} />
                                  </div>
                                : <div style={{ width: 32, height: 32, borderRadius: "50%", background: "rgba(255,255,255,.07)", flexShrink: 0 }} />
                              }
                              <span style={{ fontWeight: 500 }}>{r.team}</span>
                            </div>
                          </td>
                          <td style={tdStyle}>
                            <span style={{ background: g.color, color: "#0e1521", fontWeight: 700, fontSize: 13, padding: "2px 10px", borderRadius: 10 }}>
                              {g.label}
                            </span>
                          </td>
                          <td style={{ ...tdStyle, fontWeight: 600 }}>{money(r.raw)}</td>
                          <td style={tdStyle}>{r.commits}</td>
                          {POSITIONS.map(pos => <td key={pos} style={tdStyle}>{posScore(pos)}</td>)}
                          <td style={tdStyle}>{money(r.marketTotal)}</td>
                          <td style={tdStyle}>
                            {r.topCommit
                              ? <div>
                                  <div style={{ fontWeight: 500 }}>{displayName(r.topCommit.name)}</div>
                                  <div style={{ fontSize: 11, opacity: .45 }}>{positionLabel(r.topCommit)} · {nilValue(r.topCommit.open_market_high)}</div>
                                </div>
                              : "—"
                            }
                          </td>
                        </tr>
                        {isOpen && <TeamExpandRow key={`${r.team}-expand`} r={r} colCount={COL_COUNT} valueCeiling={valueCeilingFor({ sport })} onOpenModal={p => setModal(toModalPlayer(p))} />}
                      </>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        }
      </div>
    </>
  );
}

const thStyle = { padding: "10px 12px", textAlign: "left", background: "rgba(0,0,0,.6)", backdropFilter: "blur(6px)", position: "sticky", top: 0, whiteSpace: "nowrap", borderBottom: "1px solid var(--border)", fontWeight: 500, fontSize: 12 };
const tdStyle = { padding: "10px 12px", verticalAlign: "middle", whiteSpace: "nowrap" };
