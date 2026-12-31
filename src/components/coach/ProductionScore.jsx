import { useRef } from "react";
import {
  PRODUCTION, PRODUCTION_ROLE, PRODUCTION_BEAT, ENOUGH_ROLE, NEED_SCORE, impactNote, lastName, productionScore, roleImpact, signed, skillMatch, typeName, wantedRole,
} from "@/lib/coachFit";

export const productionTone = score => (score >= 70 ? "coach-up" : score >= NEED_SCORE ? "" : "coach-open");

/**
 * A player's production score for a role. Pressing it opens the two parts it's made of. `player` is a
 * described player (useSandboxRoster); `note` is one more line to show, such as what they'd do for the lineup.
 */
export function ProductionScore({ player, role: wanted, note, small = false }) {
  const box = useRef(null);
  const role = wantedRole(player, wanted), s = productionScore(player, wanted), who = role.was ? lastName(role.was) : null;
  const skill = skillMatch(player, role), minutes = Math.round(role.minutes || 0);
  const same = player.bucket === role.bucket && (role.family === "Role" || player.family === role.family);
  const close = e => { e.stopPropagation(); box.current.close(); };
  return (
    <>
      <button type="button" className={`coach-production${small ? " small" : ""}`} aria-label={`${player.name}: ${PRODUCTION.toLowerCase()} ${s.score}. Show how it's made up`}
        onClick={() => box.current.showModal()}>
        <b className={productionTone(s.score)}>{s.score}</b>{!small && <span>{PRODUCTION.toLowerCase()}</span>}
      </button>
      <dialog className="coach-dialog" ref={box} aria-label={`${PRODUCTION} for ${player.name}`} onClick={e => { if (e.target === box.current) box.current.close(); }}>
        <div>
          <div className="coach-split"><h3>{player.name}</h3><b className={`coach-big ${productionTone(s.score)}`}>{s.score}</b></div>
          <p className="coach-muted">{PRODUCTION} out of 100, {who ? `for ${role.id ? `${role.was}'s spot` : `the role ${role.was} had`}` : "for this role"}.</p>

          <div className="coach-split"><h4>Fits the role</h4><b>{s.fits} of {s.beats == null ? 100 : PRODUCTION_ROLE}</b></div>
          <div className="coach-meter"><i style={{ width: `${100 * s.fits / (s.beats == null ? 100 : PRODUCTION_ROLE)}%` }} /></div>
          <p>Covers {Math.round(100 * s.covers)}% of the role. Covering {100 * ENOUGH_ROLE}% earns full marks.</p>
          <ul className="coach-muted">
            <li>Plays {Math.round(player.minutes || 0)} minutes now; the role plays {minutes}.</li>
            {skill != null && <li>Skills are {Math.round(100 * skill)}% of the way to {who ? `${who}'s` : "the role's"}.</li>}
            <li>{same ? "Same position and type." : `A different job: ${typeName(player.bucket, player.family).toLowerCase()}, where the role is ${typeName(role.bucket, role.family).toLowerCase()}.`}</li>
          </ul>

          {s.beats != null && <>
            <div className="coach-split"><h4>Likely to outperform</h4><b>{s.beats} of {PRODUCTION_BEAT}</b></div>
            <div className="coach-meter"><i style={{ width: `${100 * s.beats / PRODUCTION_BEAT}%` }} /></div>
            {s.chance == null ? <p>Too few minutes to project next season, so this part counts as 0.</p> : <>
              <p>{s.chance}% chance of more impact than {who ?? "the player who had it"}.</p>
              <ul className="coach-muted">
                <li>Projected impact {signed(player.proj, 1)}{player.moved < 0 ? `, after ${signed(player.moved, 1)} for coming down from a stronger level` : ""}.</li>
                <li>{who ? `${impactNote(role, who).replace(/^level/, "Level")}.` : `The role had ${signed(roleImpact(role), 1)}.`}</li>
              </ul></>}
          </>}
          {note && <p>{note}</p>}
          {player.fit != null && <p className="coach-muted">Style fit is {player.fit} out of 100. It's how closely they play to what has worked for this coach, and isn't part of the score.</p>}
          {s.beats != null && <p className="coach-muted">Outperforming counts for more because it said more about how past transfers went on to produce.</p>}
          <button type="button" className="btn btn-ghost coach-wide" onClick={close}>Close</button>
        </div>
      </dialog>
    </>
  );
}
