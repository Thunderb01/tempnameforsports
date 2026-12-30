import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/lib/supabase";
import { projectedLevelFor } from "@/lib/projectedLevel";
import { ProjectedLevel } from "@/components/ProjectedLevel";
import { money, nilRange, overallFor, overallColor } from "@/lib/display";
import { hasNil, valueCeilingFor } from "@/lib/nilBudget";
import { positionLabel } from "@/lib/positions";
import { SkillProfile, PENTAGON_METRICS } from "@/components/SkillProfile";
import { ArchetypeLabel } from "@/components/ArchetypeLabel";
import { PlayerTags } from "@/components/PlayerTags";
import { archetypeWhy } from "@/lib/archetypeDisplay";
import { useNilVisible } from "@/hooks/useNilVisible";
import { useMetricGradeIndex } from "@/hooks/useMetricGrades";
import { graderFor, percentileGradeSeason } from "@/lib/metricGrades";

function fmt(val, key) {
  if (val === null || val === undefined || val === "" || (typeof val === "number" && isNaN(val)) || val === "NaN") return "—";
  const str = ["school"];
  if (str.includes(key)) return val;
  const pct = ["fg_pct","ft_pct","3p_pct","usg","torvik_usg","torvik_ts","torvik_efg","torvik_to_pct","torvik_ast_pct","torvik_blk_pct","torvik_stl_pct","torvik_orb_pct","torvik_drb_pct"];
  if (pct.includes(key)) return `${Number(val).toFixed(1)}%`;
  if (key === "torvik_rim_pct") return `${(Number(val) * 100).toFixed(1)}%`;
  return Number(val) % 1 === 0 ? Number(val).toFixed(0) : Number(val).toFixed(1);
}

const STAT_ROWS = [
  { key: "school",        label: "School" },
  { key: "calendar_year", label: "Season" },
  { key: "ppg",           label: "PTS/G" },
  { key: "rpg",           label: "REB/G" },
  { key: "apg",           label: "AST/G" },
  { key: "ast_tov",       label: "AST/TOV" },
  { key: "fg_pct",        label: "FG%" },
  { key: "3p_pct",        label: "3P%" },
  { key: "ft_pct",        label: "FT%" },
];

const ADV_ROWS = [
  { key: "school",          label: "School" },
  { key: "calendar_year",   label: "Season" },
  { key: "torvik_usg",      label: "USG%" },
  { key: "torvik_ts",       label: "TS%" },
  { key: "torvik_efg",      label: "eFG%" },
  { key: "torvik_to_pct",   label: "TO%" },
  { key: "torvik_ast_pct",  label: "AST%" },
  { key: "torvik_blk_pct",  label: "BLK%" },
  { key: "torvik_stl_pct",  label: "STL%" },
  { key: "torvik_orb_pct",  label: "ORB%" },
  { key: "torvik_drb_pct",  label: "DRB%" },
];

// const ADV_ROWS = [
//   { key: "cdi", label: "CDI" },
//   { key: "dds", label: "DDS" },
//   { key: "sei", label: "SEI" },
//   { key: "smi", label: "SMI" },
//   { key: "ris", label: "RIS" },
// ];

// Opens and closes an optional part of the card (Traits, Advanced).
function TogglePill({ open, onClick, children }) {
  return (
    <button type="button" aria-expanded={open} onClick={onClick} style={{
      fontSize: 11, fontWeight: 600, padding: "3px 10px", borderRadius: 20, cursor: "pointer", border: "1px solid",
      background:  open ? "rgba(91,156,246,.2)" : "transparent",
      color:       open ? "#5b9cf6" : "rgba(255,255,255,.4)",
      borderColor: open ? "rgba(91,156,246,.5)" : "rgba(255,255,255,.15)",
      transition: "all .15s",
    }}>
      {children}
    </button>
  );
}

// `season`: pass when showing an archived season, so pre-revamp valuations
// are rated on the legacy dollar scale (see valueCeilingFor in @/lib/nilBudget).
export function PlayerModal({ player, onClose, onReplace, sport = "mens", season = null }) {
  const navigate = useNavigate();
  const [stats, setStats] = useState(null);
  const [loadingStats, setLoadingStats] = useState(true);
  const [profileIdx, setProfileIdx] = useState(0);
  const [showAdv, setShowAdv] = useState(false);
  const [showTags, setShowTags] = useState(false);
  const [archetypes, setArchetypes] = useState([]);
  const [nilVisible] = useNilVisible();
  const valueCeiling = valueCeilingFor({ sport, season });
  const overall = overallFor(player, valueCeiling);
  // Pages that don't load the level fields fall back to the stats rows.
  const level = projectedLevelFor(player, { sport, season, statsRow: stats?.[0] });
  // Tags are per season and men's only. An archived season uses its own; the
  // live card uses the newest season's, never an older one's.
  const tags = sport === "womens" ? null
    : season != null ? player.tags
    : stats?.[0]?.tags ?? player.tags;
  // Same cutoff as MIN_MINUTES_PCT in player_tags.py.
  const tooFewMinutes = sport !== "womens" && season == null && stats?.[0]?.torvik_min_pct < 20;
  const hasTags = tags != null || tooFewMinutes; // otherwise no button
  // Multi-season blend (CLAUDE.md "Overall (multi-season) rating") -- a
  // different number from the market-value `overall` above. null on any
  // player the pipeline hasn't recomputed since the *_overall columns were
  // added, so this can be absent even when per-season `stats` exist.
  const hasOverallProfile = PENTAGON_METRICS.some(m => player.overall?.[m.key] != null);

  // Percentile-within-position letter grades (src/lib/metricGrades.js) apply
  // ONLY to the live board's shrunk seasons: the current season, inline-only
  // stats (calendar_year null), and the Overall blend. The Time Machine
  // (`season` set) and any season before shrinkage existed keep the original
  // raw-score grades: those numbers are already true percentiles, so
  // re-ranking them against a compressed population turned a 70 into an "A".
  const gradeSeason = percentileGradeSeason({
    archiveSeason: season,
    overall: profileIdx === "overall",
    row: profileIdx === "overall" ? null : stats?.[profileIdx],
  });
  const gradeIndex = useMetricGradeIndex(sport, gradeSeason);
  // null season → no grader → SkillProfile falls back to letterGrade(raw).
  // undefined index = still loading: show a placeholder instead of flashing
  // the raw-score grade and then swapping it out.
  const gradeFor = gradeSeason == null ? undefined
    : gradeIndex === undefined ? () => "…" : graderFor(gradeIndex, player);

  const playersTable = sport === "womens" ? "w_players"        : "players";
  const statsTable   = sport === "womens" ? "w_player_stats"   : "player_stats";

  useEffect(() => {
    function onKey(e) { if (e.key === "Escape") onClose(); }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (!player?.id) return;
    setLoadingStats(true);
    supabase
      .from(statsTable)
      .select("*")
      .eq("player_id", player.id)
      .order("calendar_year", { ascending: false })
      .then(({ data }) => {
        if (data?.length) {
          setStats(data);
        } else if (player.stats && PENTAGON_METRICS.some(m => player.stats[m.key] != null)) {
          // Players not in player_stats (e.g. official freshmen from team_freshmen)
          // carry their BTP metrics inline — render the skill profile from those.
          setStats([{ ...player.stats, school: player.team ?? null, calendar_year: null }]);
        } else {
          setStats(null);
        }
        setLoadingStats(false);
      });
  }, [player?.id, statsTable]);

  // Resolved archetype list. An archived season keeps the labels stored with it;
  // the players table only knows the live season's.
  useEffect(() => {
    if (!player?.id) { setArchetypes([]); return; }
    const inline = player.archetypes?.length ? player.archetypes : (player.archetype ? [player.archetype] : []);
    setArchetypes(inline);
    if (season != null) return;
    let stale = false;
    supabase.from(playersTable).select("archetype, archetypes").eq("id", player.id).maybeSingle()
      .then(({ data }) => {
        if (stale) return;
        if (data?.archetypes?.length) setArchetypes(data.archetypes);
        else if (data?.archetype) setArchetypes([data.archetype]);
      });
    return () => { stale = true; };
  }, [player?.id, playersTable, season]);

  if (!player) return null;

  return (
    <>
      <div className="modal-backdrop" onClick={onClose} />
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div className="modal-card">

          <div className="modal-head">
            <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
              {player.espn_id && (
                <img
                  src={`https://a.espncdn.com/i/headshots/${sport === "womens" ? "womens-college-basketball" : "mens-college-basketball"}/players/full/${player.espn_id}.png`}
                  alt={player.name}
                  style={{ width: 64, height: 64, borderRadius: "50%", objectFit: "cover", background: "rgba(255,255,255,.06)", flexShrink: 0 }}
                  onError={e => { e.target.style.display = "none"; }}
                />
              )}
              <div>
                <div className="modal-kicker">Player Card</div>
                <h3 className="modal-title" id="modal-title">{player.name}</h3>
                <div className="modal-sub">
                  {[player.team, player.conf, positionLabel(player), player.year, player.height, player.hometown]
                    .filter(Boolean).join(" · ")}
                </div>
                {archetypes.map(name => (
                  <ArchetypeLabel key={name} label={name} size={19} style={{ marginTop: 9 }}
                    why={season == null ? archetypeWhy(name, stats, sport) : null} />
                ))}
              </div>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              {onReplace && (
                <button className="btn btn-primary" style={{ fontSize: 12 }} onClick={onReplace}>
                  Replace This Player
                </button>
              )}
              <button className="btn btn-ghost" style={{ fontSize: 12 }}
                onClick={() => { onClose(); navigate(`/compare?p0=${player.id}`); }}>
                Compare
              </button>
              <button className="btn btn-ghost" onClick={onClose}>Close</button>
            </div>
          </div>

          <>

          {hasNil(sport) && <div className="modal-section" style={{ display: "flex", flexWrap: "wrap", gap: "14px 24px" }}>
            <div style={{ flex: "1 1 220px" }}>
            <h4>Overall</h4>
            {overall != null ? (
              <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                <span style={{ fontSize: 34, fontWeight: 800, lineHeight: 1, color: overallColor(overall) }}>{overall}</span>
                <span style={{ fontSize: 11, opacity: .4 }}>OVR</span>
              </div>
            ) : <div className="modal-sub">Unrated</div>}
            {nilVisible && (player.marketLow > 0 || player.marketHigh > 0) && (
              <div className="modal-sub" style={{ marginTop: 6 }}>
                NIL value: {nilRange(player.marketLow, player.marketHigh)}
              </div>
            )}
            {!level && (!loadingStats || season != null || sport === "womens") && <ProjectedLevel value={null} player={player} valueCeiling={valueCeiling} style={{ marginTop: 6 }} />}
            </div>
            {level && (
              <div style={{ flex: "1 1 220px" }}>
                <h4>Projected level</h4>
                <ProjectedLevel value={level} size={19} emptyText="Not enough minutes yet" />
              </div>
            )}
          </div>}

          <div className="modal-section">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
              <h4 style={{ margin: 0 }}>Stats</h4>
              <div style={{ display: "flex", gap: 6 }}>
                {hasTags && <TogglePill open={showTags} onClick={() => setShowTags(v => !v)}>Traits</TogglePill>}
                {stats && <TogglePill open={showAdv} onClick={() => setShowAdv(v => !v)}>Advanced</TogglePill>}
              </div>
            </div>
            {hasTags && showTags && <PlayerTags tags={tags} emptyText="Not enough minutes yet (needs 20% of team minutes)" />}
            {stats && stats[0]?.torvik_min_pct != null && stats[0].torvik_min_pct < 30 && (
              <div style={{
                display: "flex", alignItems: "flex-start", gap: 8,
                background: "rgba(251,191,36,.07)", border: "1px solid rgba(251,191,36,.25)",
                borderRadius: 8, padding: "8px 12px", marginBottom: 10, fontSize: 12,
              }}>
                <span style={{ color: "#fbbf24", flexShrink: 0, marginTop: 1 }}>⚠</span>
                <span style={{ color: "rgba(255,255,255,.6)", lineHeight: 1.5 }}>
                  Small sample — this player logged under 30% of team minutes ({stats[0].torvik_min_pct?.toFixed(1)}%). Stats and metrics may not be inconsistent.
                </span>
              </div>
            )}
            {loadingStats ? (
              <div style={{ opacity: .4, fontSize: 13 }}>Loading…</div>
            ) : !stats ? (
              <div style={{ opacity: .4, fontSize: 13 }}>No stats on file.</div>
            ) : (
              <div style={{ overflowX: "auto" }}>
                <table style={{ borderCollapse: "collapse", fontSize: 12, whiteSpace: "nowrap" }}>
                  <thead>
                    <tr>
                      {STAT_ROWS.map(({ key, label }) => (
                        <th key={key} style={{ padding: "4px 10px", opacity: .5, fontWeight: 600, textAlign: "center", borderBottom: "1px solid rgba(255,255,255,.1)" }}>
                          {label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {stats.map((row, i) => (
                      <tr key={row.calendar_year ?? i} style={i > 0 ? { opacity: 0.55 } : {}}>
                        {STAT_ROWS.map(({ key }) => (
                          <td key={key} style={{ padding: "6px 10px", textAlign: "center", fontVariantNumeric: "tabular-nums", fontWeight: 600 }}>
                            {fmt(row[key], key)}
                          </td>
                        ))}
                      </tr>
                    ))}
                    {showAdv && (
                      <>
                        <tr>
                          <td colSpan={STAT_ROWS.length} style={{ padding: "10px 10px 4px", opacity: .35, fontSize: 11, fontWeight: 600, letterSpacing: ".06em", textTransform: "uppercase" }}>
                            Advanced
                          </td>
                        </tr>
                        <tr>
                          {ADV_ROWS.map(({ key, label }) => (
                            <th key={key} style={{ padding: "4px 10px", opacity: .5, fontWeight: 600, textAlign: "center", borderBottom: "1px solid rgba(255,255,255,.1)" }}>
                              {label}
                            </th>
                          ))}
                        </tr>
                        {stats.map((row, i) => (
                          <tr key={`adv-${row.calendar_year ?? i}`} style={i > 0 ? { opacity: 0.55 } : {}}>
                            {ADV_ROWS.map(({ key }) => (
                              <td key={key} style={{ padding: "6px 10px", textAlign: "center", fontVariantNumeric: "tabular-nums", fontWeight: 600 }}>
                                {fmt(row[key], key)}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="modal-section">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }}>
              <h4 style={{ margin: 0 }}>Beyond the Portal Skill Profile</h4>
              {(stats?.length > 1 || hasOverallProfile) && (
                <div style={{ display: "flex", gap: 4 }}>
                  {hasOverallProfile && (
                    <button onClick={() => setProfileIdx("overall")} style={{
                      fontSize: 11, fontWeight: 600, padding: "2px 10px", borderRadius: 20, cursor: "pointer", border: "1px solid",
                      background: profileIdx === "overall" ? "rgba(91,156,246,.2)" : "transparent",
                      color:      profileIdx === "overall" ? "#5b9cf6" : "rgba(255,255,255,.35)",
                      borderColor: profileIdx === "overall" ? "rgba(91,156,246,.5)" : "rgba(255,255,255,.12)",
                    }}>
                      Overall
                    </button>
                  )}
                  {stats?.map((row, i) => (
                    <button key={row.calendar_year ?? i} onClick={() => setProfileIdx(i)} style={{
                      fontSize: 11, fontWeight: 600, padding: "2px 10px", borderRadius: 20, cursor: "pointer", border: "1px solid",
                      background: profileIdx === i ? "rgba(91,156,246,.2)" : "transparent",
                      color:      profileIdx === i ? "#5b9cf6" : "rgba(255,255,255,.35)",
                      borderColor: profileIdx === i ? "rgba(91,156,246,.5)" : "rgba(255,255,255,.12)",
                    }}>
                      {row.calendar_year ?? `Season ${i + 1}`}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div style={{ fontSize: 11, opacity: .4, marginBottom: 10 }}>
              {profileIdx === "overall"
                ? "Career blend — this season weighted most heavily, with up to 3 prior seasons factored in. " + (gradeFor ? "Grades reflect percentile rank among other career blends in the same position group (guards, wings, forwards, or bigs)." : "Grades reflect percentile rank within position group.")
                : gradeFor
                  ? "Grades reflect percentile rank within position group (guards, wings, forwards, or bigs) for that season; the number is the raw score."
                  : "Grades reflect percentile rank within position group (guards, wings, or bigs)."}
            </div>
            {profileIdx === "overall" ? (
              !hasOverallProfile ? (
                <div style={{ opacity: .4, fontSize: 13, fontStyle: "italic" }}>
                  No career rating yet — needs a pipeline run since this feature shipped.
                </div>
              ) : (
                <SkillProfile stats={player.overall} gradeFor={gradeFor} />
              )
            ) : loadingStats ? (
              <div style={{ opacity: .4, fontSize: 13 }}>Loading…</div>
            ) : !stats ? (
              <div style={{ opacity: .4, fontSize: 13 }}>No metrics on file.</div>
            ) : PENTAGON_METRICS.every(m => stats[profileIdx]?.[m.key] == null) ? (
              <div style={{ opacity: .4, fontSize: 13, fontStyle: "italic" }}>
                Insufficient playing time to generate a skill profile.
              </div>
            ) : (
              <SkillProfile stats={stats[profileIdx]} gradeFor={gradeFor} shotProfile={season == null} />
            )}
          </div>

          </>

        </div>
      </div>
    </>
  );
}
