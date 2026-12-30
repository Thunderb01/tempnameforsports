import { money } from "@/lib/display";
import { PROGRAM_VALUE, signed } from "@/lib/coachFit";

const near = (v, to) => money(Math.round(v / to) * to);

/** Market price beside Program Value, and the steps behind it when opened. `worth` = valueToProgram(), or null when unknown. */
export function ProgramValue({ market, worth, proj, fit, moved = 0 }) {
  if (!worth) return <div className="coach-muted"><b>{money(market)}</b> on the market</div>;
  const minutes = Math.round(worth.minutes);
  const after = moved < 0 ? `, after ${signed(moved, 1)} for coming down from a stronger level` : "";
  return (
    <details className="coach-worth">
      <summary className="coach-muted"><b>{money(market)}</b> on the market, <b className={worth.value > market * 1.1 ? "coach-up" : ""}>{money(worth.value)}</b> {PROGRAM_VALUE}</summary>
      {worth.above === 0 ? (
        <p className="coach-muted">Projected impact {signed(proj, 1)}{after}. That's no better than a deep-bench player at your level ({signed(worth.bench, 1)}), so they get the least your level usually pays: about {near(worth.floor, 1000)}. Style fit doesn't change that.</p>
      ) : <ol className="coach-muted">
        <li>Projected impact {signed(proj, 1)}{after}. A deep-bench player at your level is {signed(worth.bench, 1)}, so they add {worth.above.toFixed(1)} points more.</li>
        <li>This role plays {minutes} minutes. Your level pays about {near(worth.rate, 10)} for each point, per minute.</li>
        <li>{worth.above.toFixed(1)} points x {minutes} minutes x {near(worth.rate, 10)} = about {near(worth.base, 1000)}.</li>
        {fit != null && <li>Style fit {fit} out of 100: {worth.fit ? `${signed(worth.fit, 1)}%` : "no change"}.</li>}
        {worth.floored && <li>Raised to about {near(worth.floor, 1000)}, what your level usually pays a deep-bench player.</li>}
        {worth.capped && <li>Held to the most your settings allow for one player.</li>}
      </ol>}
    </details>
  );
}
