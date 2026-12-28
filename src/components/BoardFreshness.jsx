import { agoLabel } from "@/lib/boardLoad";

/** "Player list updated 3 hours ago. Refresh players", and what to do when it didn't load. */
export function BoardFreshness({ status, updatedAt, onRefresh, style }) {
  if (status === "idle") return null;
  const refresh = label => <button type="button" className="board-refresh" onClick={() => onRefresh({ fresh: true })}>{label}</button>;
  return (
    <div className="board-freshness" role="status" style={style}>
      {status === "loading" ? "Loading players…"
        : status === "failed" ? <>{updatedAt ? "Couldn't get a newer player list." : "The player list didn't load."} {refresh("Try again")}</>
        : <>Player list updated {agoLabel(updatedAt)}. {refresh("Refresh players")}</>}
    </div>
  );
}
