-- ============================================================
-- Expose the shot metrics on vw_players (2026-12-23), so the Full Board,
-- roster builder, Player Finder and Compare show the same Adjusted Scoring
-- Efficiency as the player card:
--     adjusted_sei, shot_creation, shot_difficulty
--
-- They already exist on player_stats. This wraps the view's CURRENT
-- definition and adds the three columns at the end, from the same season as
-- the row's other stats, so no copying the definition by hand. The view's
-- options (e.g. security_invoker), owner and grants are kept.
--
-- Run once in the Supabase SQL Editor. Safe to run again (does nothing the
-- second time). Until it has run the site shows the original Scoring
-- Efficiency on the board. Men's only: w_player_stats has no such columns.
-- ============================================================

do $$
declare
  def  text;
  opts text;
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'vw_players' and column_name = 'adjusted_sei'
  ) then
    raise notice 'vw_players already has adjusted_sei, nothing to do';
    return;
  end if;

  def := regexp_replace(pg_get_viewdef('public.vw_players'::regclass, true), ';\s*$', '');
  select ' with (' || array_to_string(reloptions, ', ') || ')' into opts
    from pg_class where oid = 'public.vw_players'::regclass;

  execute 'create or replace view public.vw_players' || coalesce(opts, '') || ' as
    select v.*, s.adjusted_sei, s.shot_creation, s.shot_difficulty
    from (' || def || ') v
    left join lateral (
      select ps.adjusted_sei, ps.shot_creation, ps.shot_difficulty
      from public.player_stats ps
      where ps.player_id = v.id and ps.calendar_year = v.calendar_year
      limit 1
    ) s on true';
end $$;

notify pgrst, 'reload schema';
