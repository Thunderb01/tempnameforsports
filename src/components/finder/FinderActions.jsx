import { useState } from "react";

/**
 * Shortlist and roster buttons for one result. `replacing` = { name, remove } when the
 * search is for someone still on the roster: adding a player then asks what happens to them.
 * `onAdd(player)` takes over adding (the Sandbox puts them in a role).
 */
export function FinderActions({ board, player, replacing = null, addLabel = "+ Roster", onAdd = null, children }) {
  const [asking, setAsking] = useState(false);
  const onRoster = board.inRoster(player.id);

  function add(alsoRemove) {
    board.addToRoster(player.id);
    if (alsoRemove) replacing.remove();
    setAsking(false);
  }

  if (asking && replacing && !onRoster) {
    return (
      <div className="finder-ask" role="group" aria-label={`Add ${player.name}`}>
        <div>Add {player.name}. Is {replacing.name} leaving?</div>
        <div className="finder-actions">
          <button type="button" autoFocus className="btn btn-primary finder-btn" onClick={() => add(true)}>Yes, mark as leaving</button>
          <button type="button" className="btn btn-ghost finder-btn" onClick={() => add(false)}>No, keep both</button>
          <button type="button" className="btn btn-ghost finder-btn" onClick={() => setAsking(false)}>Cancel</button>
        </div>
      </div>
    );
  }
  return (
    <div className="finder-actions">
      {children}
      {onRoster ? <span className="finder-muted">On your roster</span> : (
        <>
          <button type="button" className="btn btn-ghost finder-btn" disabled={board.inShort(player.id)} onClick={() => board.addToShortlist(player.id)}>
            {board.inShort(player.id) ? "Shortlisted" : "+ Shortlist"}
          </button>
          <button type="button" className="btn btn-primary finder-btn" onClick={() => (onAdd ? onAdd(player) : replacing ? setAsking(true) : add(false))}>{addLabel}</button>
        </>
      )}
    </div>
  );
}
