import { useEffect } from "react";
import { SiteHeader } from "@/components/SiteHeader";
import { PlayerFinder } from "@/components/PlayerFinder";
import { BoardFreshness } from "@/components/BoardFreshness";
import { TeamAutocomplete } from "@/components/TeamAutocomplete";
import { useAuth } from "@/hooks/useAuth";
import { useAdminTeam } from "@/hooks/useAdminTeam";
import { useCoachNames } from "@/hooks/useCoachProfile";
import { useRosterBoard } from "@/hooks/useRosterBoard";

export function PlayerFinderPage() {
  const { profile, user } = useAuth();
  const { isAdmin, activeTeam, selectedTeam, setSelectedTeam, allTeams } = useAdminTeam(profile);
  const coachNames = useCoachNames(isAdmin);
  const board = useRosterBoard(activeTeam, user?.id || "");

  useEffect(() => {
    board.loadPortalBoard();
    if (activeTeam) board.loadReturningRoster(activeTeam);
  }, [activeTeam, user?.id]);

  return (
    <>
      <SiteHeader />
      <div className="app-shell">
        <div className="app-top finder-top">
          <h1>Player Finder</h1>
          {isAdmin && <TeamAutocomplete value={selectedTeam} onChange={setSelectedTeam} teams={allTeams} coaches={coachNames} placeholder="Search team or coach…" />}
          <BoardFreshness status={board.boardStatus} updatedAt={board.boardUpdatedAt} onRefresh={board.loadPortalBoard} style={{ marginLeft: "auto" }} />
        </div>
        <PlayerFinder board={board} team={activeTeam} />
      </div>
    </>
  );
}
