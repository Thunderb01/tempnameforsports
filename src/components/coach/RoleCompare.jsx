import { useMemo, useState } from "react";
import { Comparison, lastName, score } from "@/components/finder/FinderMatches";
import { useFinderGroup, useRoleSeason } from "@/hooks/useFinderData";
import { METRICS, seasonLabel } from "@/lib/coachFit";
import { SKILL_TRAITS, keyTraits, liveProfiles } from "@/lib/playerMatch";

// The five skills only, from the coach profile: for a season or a player Find a Player can't match.
const skillsOnly = pct => ({ raw: {}, pct: Object.fromEntries(METRICS.map((k, i) => [k, pct?.[i] ?? null])) });
const isSkill = t => SKILL_TRAITS.includes(t);

/**
 * A player beside the one who held the role, built from Find a Player's comparison. It opens on the
 * things that player was best at, which is what the role asks for; everything else is a click away.
 */
export function RoleCompare({ player, role, plan, board }) {
  const [all, setAll] = useState(false);
  const past = useRoleSeason(role.id ? null : role.was, plan.t, plan.s);
  const players = board.state.board;
  const year = useMemo(() => players.reduce((y, p) => Math.max(y, p.stats?.calendar_year || 0), 0), [players]);
  const { rows, failed, retry } = useFinderGroup({ sport: "mens", year, group: player.bucket.toLowerCase() });
  // A role held by a current player is compared with his season so far.
  const holders = useFinderGroup({ sport: "mens", year, group: role.id ? role.bucket.toLowerCase() : null });
  const holder = useMemo(() => (role.id && holders.rows?.has(role.id) ? liveProfiles(players, holders.rows).get(role.id) : null), [holders.rows, players, role.id]);
  const now = useMemo(() => {
    const full = rows?.has(player.id) && liveProfiles(players, rows).get(player.id);
    return full || skillsOnly(player.pct);
  }, [rows, players, player]);

  if (failed || (role.id && holders.failed)) return <p className="coach-muted">The comparison didn't load. <button type="button" className="finder-link" onClick={failed ? retry : holders.retry}>Try again</button></p>;
  if (!(role.id ? holders.rows : past) || !rows) return <p className="coach-muted">Loading the comparison…</p>;
  const then = (role.id ? holder : past.season?.profile) ?? skillsOnly(role.pct);
  const target = { name: role.was, season: role.id ? "this season" : seasonLabel(plan.s), profile: then };
  const shown = (t, profile) => (isSkill(t) ? score(profile.pct[t.key]) : profile.raw[t.key] == null ? "—" : t.format(profile.raw[t.key]));
  const traits = keyTraits(then).filter(t => now.pct[t.key] != null);

  return (
    <div className="finder coach-compare">
      {all || !traits.length ? <Comparison target={target} player={player} profile={now} /> : (
        <>
          <div className="finder-legend">
            <span><i style={{ background: "#f2f4f8" }} />{role.was} {target.season}</span>
            <span><i style={{ background: "#5b9cf6" }} />{player.name}</span>
          </div>
          <div className="coach-muted">What {lastName(role.was)} {role.id ? "does best" : "did best in this role"}</div>
          {traits.map(t => (
            <div key={t.key} className="finder-bar double coach-trait">
              <span>{t.label}</span>
              <span>
                <i style={{ width: `${then.pct[t.key]}%`, background: "#f2f4f8" }} />
                <i style={{ width: `${now.pct[t.key]}%`, background: "#5b9cf6" }} />
              </span>
              <span>{shown(t, then)}<br /><b>{shown(t, now)}</b></span>
            </div>
          ))}
        </>
      )}
      <div className="coach-muted">Bars are percentiles at each player's position {role.id ? "this" : "that"} season.</div>
      {traits.length > 0 && <button type="button" className="finder-link" onClick={() => setAll(!all)}>{all ? "Show what matters for this role" : "Compare everything"}</button>}
    </div>
  );
}
