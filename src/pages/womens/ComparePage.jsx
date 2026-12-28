import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { SiteHeader }       from "@/components/SiteHeader";
import { PlayerComparison } from "@/components/PlayerComparison";
import { BoardFreshness } from "@/components/BoardFreshness";
import { useBoardList, loadBoard } from "@/hooks/useWomensRosterBoard";

export function WomensComparePage() {
  const [searchParams] = useSearchParams();
  const { players: allPlayers, status, updatedAt } = useBoardList();

  // Pre-fill up to 4 slots from URL: ?p0=<id>&p1=<id>&p2=<id>&p3=<id>
  const initialIds = [0, 1, 2, 3].map(i => searchParams.get(`p${i}`) ?? "");

  useEffect(() => { loadBoard(); }, []);

  return (
    <>
      <SiteHeader />
      <div className="app-shell">
        <div className="app-top">
          <h1 style={{ margin: 0 }}>Player Comparison</h1>
          <p className="muted" style={{ margin: "4px 0 0" }}>Compare up to 4 players side by side</p>
        </div>

        <div style={{ marginTop: 24 }}>
          <BoardFreshness status={status} updatedAt={updatedAt} onRefresh={loadBoard} style={{ marginBottom: 16 }} />
          {(status === "loaded" || allPlayers.length > 0) && <PlayerComparison initialIds={initialIds} allPlayers={allPlayers} sport="womens" />}
        </div>
      </div>
    </>
  );
}
