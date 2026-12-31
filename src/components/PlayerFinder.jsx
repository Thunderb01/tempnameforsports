import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { PlayerModal } from "@/components/PlayerModal";
import { FinderMatches, TargetCard } from "@/components/finder/FinderMatches";
import { PastPlayerPicker } from "@/components/finder/PastPlayerPicker";
import { loadPastSeasons, useFinderGroup, usePastRole } from "@/hooks/useFinderData";
import { useCoachProfile } from "@/hooks/useCoachProfile";
import { useSandboxRoster } from "@/hooks/useSandboxRoster";
import { REBUILD, blueprints, rolesOf, todaysRoles } from "@/lib/coachFit";
import { liveProfiles, seasonLabel } from "@/lib/playerMatch";
import { nilTierForConference } from "@/lib/nilBudget";
import { getCanonicalTeamName, getTeamConference } from "@/lib/teamLookup";
import { positionLabel } from "@/lib/positions";
import { isCommitted } from "@/lib/playerStatus";
import { track } from "@/lib/track";

const MODES = [
  { key: "current", label: "Replace a current player", sub: "Someone on your roster now" },
  { key: "past",    label: "Find the next...",         sub: "Match a player from a past season", mensOnly: true },
];
const STARTER_MINUTES = 22;   // STARTER_MPG in transfer_study.py
const LEAVING = new Set(["graduating", "entering_portal", "entering_draft", "transferred"]);
const CLASSES = { Fr: "Freshman", So: "Sophomore", Jr: "Junior", Sr: "Senior", Gr: "Graduate" };
const boxScore = s => [[s?.ppg, "ppg"], [s?.rpg, "rpg"], [s?.apg, "apg"]]
  .filter(([v]) => v != null).map(([v, l]) => `${Number(v).toFixed(1)} ${l}`).join(", ");

/**
 * The Player Finder tab, shared by both sports. `board` comes from the page's own
 * roster hook. What's selected lives in the URL, so Back and refresh keep it:
 * ?role=<n>&for=<name>&max=<price> is a search opened from a Sandbox role: adding a player takes them there.
 * ?mode=current|past, ?replace=<player id>, ?past=<torvik_pid>&season=<year>.
 */
export function PlayerFinder({ board, team, sport = "mens" }) {
  const [params, setParams] = useSearchParams();
  const modes = MODES.filter(m => !m.mensOnly || sport !== "womens");
  const mode = modes.some(m => m.key === params.get("mode")) ? params.get("mode") : "current";
  const replaceId = params.get("replace") ?? "", pid = Number(params.get("past")) || null;
  const roleIndex = params.get("role") != null ? Number(params.get("role")) : null;
  const navigate = useNavigate();
  function addToRole(p) {
    board.setSandbox({ pending: { role: roleIndex, id: p.id } });
    setTimeout(() => navigate("/app"), 0);   // once the choice is saved, so the Sandbox finds it
  }
  const update = next => setParams(prev => {
    const out = new URLSearchParams(prev);
    for (const [k, v] of Object.entries(next)) (v == null || v === "" ? out.delete(k) : out.set(k, v));
    return out;
  }, { replace: true });

  const [modal, setModal] = useState(null);
  const [past, setPast] = useState({ pid: null, seasons: [], failed: false });
  const players = board.state.board;
  const liveYear = useMemo(() => players.reduce((y, p) => Math.max(y, p.stats?.calendar_year || 0), 0), [players]);

  useEffect(() => {
    if (!pid || mode !== "past") return;
    let alive = true;
    setPast({ pid: null, seasons: [], failed: false });
    loadPastSeasons(pid).then(
      seasons => { if (alive) setPast({ pid, seasons, failed: false }); },
      err => { console.error("past player:", err); if (alive) setPast({ pid, seasons: [], failed: true }); });
    return () => { alive = false; };
  }, [pid, mode]);

  // Everyone who could be added: not on this team, not already on this roster.
  const pool = useMemo(() => {
    const own = team && getCanonicalTeamName(team);
    const mine = new Set(board.returningPlayers.map(p => p.id));
    return players.filter(p => !mine.has(p.id) && !board.inRoster(p.id) && !isCommitted(p) && !(own && getCanonicalTeamName(p.team) === own));
  }, [players, board.returningPlayers, board.state.roster, team]);

  const retention = id => board.state.retentionById?.[id] || "returning";
  const added = board.state.roster.map(r => board.byId(r.id)).filter(p => p && p.source !== "intl");
  const staying = board.returningPlayers.filter(p => !LEAVING.has(retention(p.id)));
  const leaving = board.returningPlayers.filter(p => LEAVING.has(retention(p.id)));
  const current = [...board.returningPlayers, ...added].find(p => String(p.id) === replaceId) ?? null;

  const seasons = past.pid === pid ? past.seasons : [];
  const season = seasons.find(s => String(s.year) === params.get("season")) ?? seasons[seasons.length - 1] ?? null;

  const { profile: coach, loading: coachLoading } = useCoachProfile(team, sport !== "womens");
  const sandbox = useSandboxRoster(board, team, coach);
  const { role: pastHeld, loading: pastLoading } = usePastRole(mode === "past" ? season : null, coach, nilTierForConference(getTeamConference(team)));
  // The job the matches are scored for: the target's own, the same way the Sandbox scores a role.
  const role = useMemo(() => {
    if (!coach) return undefined;
    const target = mode === "past" ? pastHeld : current && sandbox.describe(current);
    const held = mode === "past" ? target : target?.hasType ? todaysRoles([target])[0] ?? null : null;
    const shared = { held, level: coach.lvl, describe: sandbox.describe };
    if (roleIndex == null) return { ...shared, max: held && sandbox.typical[held.minutes >= STARTER_MINUTES ? "starter" : "bench"], valueOf: p => sandbox.programValue(p, held?.minutes) };
    const saved = board.state.sandbox, rebuilding = !saved?.plan || saved.plan === REBUILD;
    const plan = rebuilding ? null : blueprints(coach).find(q => `${q.t}|${q.s}` === saved.plan);
    const roles = rebuilding ? todaysRoles(sandbox.mine, saved?.spots) : plan ? rolesOf(plan) : [];
    // Custom roles keep their minutes, so read those first.
    const minutes = (saved?.custom ?? roles)[roleIndex]?.minutes;
    const one = roles[roleIndex];
    const same = one && (rebuilding ? mode === "current" && one.id === current?.id
      : mode === "past" && String(plan.s) === params.get("season") && one.was === season?.name);
    return { ...shared, max: Number(params.get("max")) || null, held: same ? one : held, valueOf: p => sandbox.programValue(p, minutes ?? held?.minutes) };
  }, [roleIndex, coach, board.state, board.returningPlayers, params, season, mode, current, pastHeld]);

  const { rows, failed, retry } = useFinderGroup({
    sport, year: liveYear,
    group: mode === "past" ? season?.archetype_group : null,
    playerId: mode === "current" ? current?.id : null,
  });
  const profiles = useMemo(() => (rows && players.length ? liveProfiles(players, rows) : null), [rows, players]);

  let target = null, replacing = null;
  if (mode === "current" && current && profiles) {
    const profile = profiles.get(current.id) ?? null;
    target = {
      key: current.id, name: current.name, archetype: current.archetype, profile, box: boxScore(current.stats),
      meta: [positionLabel(current), current.year, current.height].filter(Boolean).join(", "),
      note: !profile ? "Not enough stats this season to match."
        : !profile.minutesOk ? "Percentiles at the position this season. Under 20% of the minutes, so treat the matches as rough."
        : "Percentiles at the position this season.",
    };
    const isAdded = board.inRoster(current.id);
    if (isAdded || !LEAVING.has(retention(current.id))) {
      replacing = { name: current.name, remove: () => (isAdded ? board.removeFromRoster(current.id) : board.setRetention(current.id, "entering_portal")) };
    }
  }
  if (mode === "past" && season) {
    target = {
      key: `${pid}-${season.year}`, name: season.name, season: seasonLabel(season.year), archetype: season.archetype, profile: season.profile, box: boxScore(season),
      meta: [season.team, seasonLabel(season.year), CLASSES[season.class_yr] ?? season.class_yr, season.height].filter(Boolean).join(", "),
      note: "Percentiles at the position that season, scored with today's formulas.",
    };
  }
  useEffect(() => { if (target) track("finder_search", { mode, target: target.key }); }, [target?.key]);

  // A past player who is still in college isn't their own next version.
  const matchPool = useMemo(() => (mode === "past" ? pool.filter(p => rows?.get(p.id)?.torvik_pid !== pid) : pool), [pool, mode, rows, pid]);

  const waiting = coachLoading || pastLoading;
  const picked = mode === "past" ? season : current;
  const notice = !picked ? (mode === "past" ? "Pick a player and a season to see who plays most like them now." : "Pick a player to see who is closest to them.")
    : board.boardStatus === "failed" || failed
      ? <>This season's players didn't load. <button type="button" className="finder-link" onClick={failed ? retry : () => board.loadPortalBoard()}>Try again</button></>
      : board.boardStatus === "loaded" && !players.length ? "There are no players on the board yet." : "Loading this season's players…";

  const optgroup = (label, list) => list.length > 0 && (
    <optgroup label={label}>
      {list.map(p => <option key={p.id} value={p.id}>{p.name} ({p.archetype || positionLabel(p)})</option>)}
    </optgroup>
  );

  return (
    <div className="finder">
      {roleIndex != null && (
        <p className="finder-from">Finding a {params.get("for") || "player"} for your Sandbox. Adding someone puts them in that role. <Link className="finder-link" to="/app">Back to the Sandbox</Link></p>
      )}
      {modes.length > 1 && (
        <div className="finder-modes">
          {modes.map(m => (
            <button key={m.key} type="button" aria-pressed={mode === m.key} onClick={() => update({ mode: m.key })}>
              <b>{m.label}</b><span className="finder-muted">{m.sub}</span>
            </button>
          ))}
        </div>
      )}

      <div className={"finder-cols" + (target?.profile ? " with-panel" : "")}>
        <section className="finder-side">
          {mode === "current" && (
            <div>
              <label className="finder-label" htmlFor="finder-current">Player to replace</label>
              <select id="finder-current" className="input" value={current ? replaceId : ""} onChange={e => update({ replace: e.target.value })}>
                <option value="">Select a player</option>
                {optgroup("Leaving", leaving)}
                {optgroup("Returning", staying)}
                {optgroup("Added to your roster", added)}
              </select>
              {!team && <p className="finder-muted">Pick your team first to see its players.</p>}
            </div>
          )}
          {mode === "past" && (
            <PastPlayerPicker team={team} pid={pid} seasons={seasons} season={season?.year}
              onPick={v => update({ past: v, season: null })} onSeason={v => update({ season: v })} />
          )}
          {mode === "past" && pid && past.pid !== pid && <p className="finder-muted">Loading their seasons…</p>}
          {mode === "past" && past.failed && <p className="finder-muted">Their seasons didn't load. Pick them again to retry.</p>}
          {mode === "past" && pid && past.pid === pid && !past.failed && !season && <p className="finder-muted">None of their seasons can be matched.</p>}
          {target && <TargetCard target={target} />}
        </section>
        {!(target && ((profiles && !waiting) || !target.profile)) && <section className="finder-main"><p className="finder-muted">{notice}</p></section>}
        {target?.profile && profiles && !waiting && (
          <FinderMatches board={board} pool={matchPool} profiles={profiles} rowsById={rows} target={target} replacing={replacing} addLabel={roleIndex != null ? "Add to this role" : undefined} onAdd={roleIndex != null ? addToRole : undefined} role={role} sport={sport} onOpenPlayer={setModal} />
        )}
      </div>

      {modal && <PlayerModal player={modal} sport={sport} onClose={() => setModal(null)} />}
    </div>
  );
}
