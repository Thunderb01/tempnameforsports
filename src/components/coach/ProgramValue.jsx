import { Popup } from "@/components/coach/Popup";
import { money } from "@/lib/display";
import { MAX_FIT_PCT, PROGRAM_VALUE, signed } from "@/lib/coachFit";

const near = (v, to) => money(Math.round(v / to) * to);

/** Market price beside Program Value, which opens what it means and the steps behind it. `worth` = valueToProgram(), or null when unknown. `player` is a described player (useSandboxRoster). */
export function ProgramValue({ player, worth }) {
  const { name, nilValuation: market, proj, fit, moved = 0 } = player;
  if (!worth) return <div className="coach-muted"><b>{money(market)}</b> on the market</div>;
  const minutes = Math.round(worth.minutes);
  return (
    <Popup className="coach-muted coach-worth" title={`${PROGRAM_VALUE} for ${name}`} label={`${name}: ${money(market)} on the market, ${money(worth.value)} ${PROGRAM_VALUE}. Show what that means`}
      button={<><b>{money(market)}</b> on the market, <u><b className={worth.value > market * 1.1 ? "coach-up" : ""}>{money(worth.value)}</b> {PROGRAM_VALUE}</u></>}>
      <div className="coach-split"><h3>{name}</h3><b className="coach-big">{money(worth.value)}</b></div>
      <p className="coach-muted">{PROGRAM_VALUE} is what this player should be worth to your team: how much better they'd make you, over the minutes of the role, adjusted for how their style fits this coach.
        {" "}The market price, {money(market)}, is what any team should expect to pay.</p>

      <div className="coach-split"><h4>How much they add</h4><b>{signed(worth.above, 1)} points</b></div>
      <p>Projected impact is {signed(proj, 1)} per 100 possessions{moved < 0 && `, after ${signed(moved, 1)} for coming down from a stronger level`}. A deep-bench player at your level is {signed(worth.bench, 1)}.</p>

      {worth.above > 0 && <>
        <div className="coach-split"><h4>Minutes in the role</h4><b>{minutes} a game</b></div>
        <p>Your level pays about {near(worth.rate, 10)} for each point, per minute. {worth.above.toFixed(1)} points x {minutes} minutes x {near(worth.rate, 10)} is about {near(worth.base, 1000)}.</p>

        {fit != null && <>
          <div className="coach-split"><h4>Style fit</h4><b>{worth.fit ? `${signed(worth.fit, 1)}%` : "No change"}</b></div>
          <p>{fit} out of 100 for playing the way that has worked for this coach, whatever their talent. It moves the value {MAX_FIT_PCT}% at most.</p>
        </>}
      </>}
      {worth.floored && <p>Raised to about {near(worth.floor, 1000)}, what your level usually pays a deep-bench player.</p>}
      {worth.capped && <p>Held to the most your settings allow for one player.</p>}
    </Popup>
  );
}
