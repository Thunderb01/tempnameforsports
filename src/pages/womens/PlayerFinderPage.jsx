import { useEffect, useState } from "react";
import { SiteHeader } from "@/components/SiteHeader";
import { PlayerFinder } from "@/components/PlayerFinder";
import { TeamAutocomplete } from "@/components/TeamAutocomplete";
import { useAuth } from "@/hooks/useAuth";
import { useAdminTeam } from "@/hooks/useAdminTeam";
import { useWomensRosterBoard } from "@/hooks/useWomensRosterBoard";

export function WomensPlayerFinderPage() {
  const { profile, user } = useAuth();
  const { isAdmin, activeTeam, selectedTeam, setSelectedTeam, allTeams } = useAdminTeam(profile);
  const board = useWomensRosterBoard(activeTeam, user?.id || "");

  const [boardStatus, setBoardStatus] = useState("loading");   // "loading" | "loaded" | "failed"
  function loadBoard() {
    setBoardStatus("loading");
    board.loadPortalBoard().then(ok => setBoardStatus(ok ? "loaded" : "failed"));
  }
  useEffect(() => {
    loadBoard();
    if (activeTeam) board.loadReturningRoster(activeTeam);
  }, [activeTeam, user?.id]);

  return (
    <>
      <SiteHeader />
      <div className="app-shell">
        <div className="app-top finder-top">
          <h1>Player Finder</h1>
          {isAdmin && <TeamAutocomplete value={selectedTeam} onChange={setSelectedTeam} teams={allTeams} placeholder="Select team…" />}
        </div>
        <PlayerFinder board={board} team={activeTeam} boardStatus={boardStatus} onReloadBoard={loadBoard} sport="womens" />
      </div>
    </>
  );
}
