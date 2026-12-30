import { useSearchParams } from "react-router-dom";
import { SiteHeader } from "@/components/SiteHeader";
import { TeamAutocomplete } from "@/components/TeamAutocomplete";
import { CoachProfile, jobsLine } from "@/components/coach/CoachProfile";
import { CoachPublic } from "@/components/coach/CoachPublic";
import { useAuth } from "@/hooks/useAuth";
import { useAdminTeam } from "@/hooks/useAdminTeam";
import { useCoachNames, useCoachProfile, useCoachPublic } from "@/hooks/useCoachProfile";

/**
 * A school's own staff see the full coach profile. Everyone else, and staff looking at
 * another school, get the simple page. The database decides which (row-level security on
 * coach_profiles), so this page only shows whatever came back.
 */
export function CoachPage() {
  const { profile: login } = useAuth();
  const { isAdmin, isNonAffiliate, activeTeam, selectedTeam, setSelectedTeam, allTeams } = useAdminTeam(login);
  const coaches = useCoachNames(isAdmin || isNonAffiliate);
  const [params, setParams] = useSearchParams();
  const staff = useCoachProfile(activeTeam, !!login && !isNonAffiliate);
  const fan = useCoachPublic(staff.loading || staff.profile ? null : activeTeam);
  const p = staff.profile, page = fan.page;

  let body;
  if (!activeTeam) body = <p className="coach-muted">Select a team to see its coach.</p>;
  else if (staff.loading || fan.loading) body = <div className="empty">Loading…</div>;
  else if (p) body = <CoachProfile key={p.coach} profile={p} tab={params.get("tab") ?? "types"} onTab={tab => setParams({ tab }, { replace: true })} />;
  else if (page) body = <CoachPublic stats={page.stats} />;
  else if (staff.failed || fan.failed) body = <p>This page didn't load. Refresh to try again.</p>;
  else body = <p className="coach-muted">There's no coach page for {activeTeam} yet.</p>;

  return (
    <>
      <SiteHeader />
      <div className="app-shell coach">
        <div className="app-top coach-top">
          <h1>{(p ?? page)?.coach ?? "Coach Profile"}</h1>
          {(isAdmin || isNonAffiliate) && (
            <TeamAutocomplete value={selectedTeam} onChange={setSelectedTeam} teams={allTeams} coaches={coaches} placeholder="Search team or coach…" />
          )}
        </div>
        {p && <p className="coach-muted">{p.team.replace(/\.$/, "")}. {jobsLine(p)}</p>}
        {!p && page && <p className="coach-muted">{page.team}</p>}
        {body}
      </div>
    </>
  );
}
