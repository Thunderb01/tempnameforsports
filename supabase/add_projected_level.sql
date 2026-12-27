-- ============================================================
-- Projected level and ceiling (men's), e.g. "HM Starter" / "HM All-Conference".
-- Written by assign_player_levels.py. Run once in the Supabase SQL Editor,
-- BEFORE that script. Safe to run again. Until it has run, the site keeps
-- showing the old tier label.
-- ============================================================

alter table public.player_stats
  add column if not exists projected_level         text,
  add column if not exists projected_level_ceiling text;

-- So an archived season keeps the labels it had live (archive_season.py).
alter table public.season_board_archive
  add column if not exists projected_level         text,
  add column if not exists projected_level_ceiling text;

do $$
declare
  def  text;
  opts text;
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'vw_players' and column_name = 'projected_level'
  ) then
    raise notice 'vw_players already has projected_level, nothing to do';
    return;
  end if;

  def := regexp_replace(pg_get_viewdef('public.vw_players'::regclass, true), ';\s*$', '');
  select ' with (' || array_to_string(reloptions, ', ') || ')' into opts
    from pg_class where oid = 'public.vw_players'::regclass;

  execute 'create or replace view public.vw_players' || coalesce(opts, '') || ' as
    select v.*, l.projected_level, l.projected_level_ceiling
    from (' || def || ') v
    left join lateral (
      select ps.projected_level, ps.projected_level_ceiling
      from public.player_stats ps
      where ps.player_id = v.id and ps.calendar_year = v.calendar_year
      limit 1
    ) l on true';
end $$;

notify pgrst, 'reload schema';
