import { memo } from "react";
import { nilRange, overallFor, overallColor } from "@/lib/display";
import { HM_RATING_CEILING } from "@/lib/nilBudget";
import { positionLabel } from "@/lib/positions";
import { ArchetypeLabel } from "@/components/ArchetypeLabel";
import { useNilVisible } from "@/hooks/useNilVisible";

export const PlayerCard = memo(function PlayerCard({ player, inRoster, inShortlist, onRoster, onShortlist, onClick, valueCeiling = HM_RATING_CEILING, fit = null }) {
  const [nilVisible] = useNilVisible();
  const overall = overallFor(player, valueCeiling);
  const s = player.stats || {};
  const stat = (val, label) => val != null && val !== "" && String(val) !== "NaN"
    ? `${label} ${Number(val).toFixed(1)}`
    : null;
  const statLine = [
    stat(s.usg,  "USG"),
    stat(s.ppg,  "PPG"),
    stat(s.rpg,  "RPG"),
    stat(s.apg,  "APG"),
  ].filter(Boolean).join("  ·  ");

  return (
    <div className="row row-click" onClick={e => { if (!e.target.closest("button,select")) onClick?.(player); }}>
      <div className="row-main">
        <div className="row-title">{player.name}</div>
        <div className="row-sub">{player.team} · {positionLabel(player)} · {player.year}</div>
        {/* valueCeiling={null} = a board with no NIL (women's), so no OVR line */}
        <div className="row-sub" style={{ display: valueCeiling === null ? "none" : undefined }}>
          <span style={{ fontWeight: 700, color: overallColor(overall) }}>
            {overall != null ? `${overall} OVR` : "Unrated"}
          </span>
          {nilVisible && (player.marketLow > 0 || player.marketHigh > 0) && (
            <span style={{ opacity: .6 }}>{"  ·  "}{nilRange(player.marketLow, player.marketHigh)}</span>
          )}
        </div>
        {fit != null && <div className="row-sub"><b style={{ color: "#fff" }}>Fit {fit}</b> with your coach</div>}
        {statLine && <div className="row-sub" style={{ opacity: .75 }}>{statLine}</div>}
        <ArchetypeLabel label={player.archetype} style={{ marginTop: 7 }} />
      </div>

      <div className="row-actions">
        <button
          className="btn btn-ghost"
          disabled={inShortlist || inRoster}
          onClick={e => { e.stopPropagation(); onShortlist?.(player.id); }}
        >
          Shortlist
        </button>
        <button
          className="btn btn-primary"
          disabled={inRoster}
          onClick={e => { e.stopPropagation(); onRoster?.(player.id); }}
        >
          Roster
        </button>
      </div>
    </div>
  );
});
