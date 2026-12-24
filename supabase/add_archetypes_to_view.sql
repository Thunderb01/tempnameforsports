-- ============================================================
-- Expose each player's archetype on vw_players (men's), for the Full Board
-- filter. Run once in the Supabase SQL Editor, after archetypes_v2.sql.
-- Safe to run again.
--
-- Deliberately does NOT expose the plain `archetype` label: pages already
-- read that name and would start showing it in the old pill style before the
-- new card is ready. Label = "Elite " (if archetype_elite) + archetype_base.
-- ============================================================

-- So archived seasons keep them too (archive_season.py).
alter table public.season_board_archive
  add column if not exists archetype_base  text,
  add column if not exists archetype_elite boolean,
  add column if not exists archetype_group text;

do $$
declare
  def  text;
  opts text;
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'vw_players' and column_name = 'archetype_base'
  ) then
    raise notice 'vw_players already has archetype_base, nothing to do';
    return;
  end if;

  def := regexp_replace(pg_get_viewdef('public.vw_players'::regclass, true), ';\s*$', '');
  select ' with (' || array_to_string(reloptions, ', ') || ')' into opts
    from pg_class where oid = 'public.vw_players'::regclass;

  execute 'create or replace view public.vw_players' || coalesce(opts, '') || ' as
    select v.*, a.archetype_base, a.archetype_elite, a.archetype_group
    from (' || def || ') v
    left join lateral (
      select ps.archetype_base, ps.archetype_elite, ps.archetype_group
      from public.player_stats ps
      where ps.player_id = v.id and ps.calendar_year = v.calendar_year
      limit 1
    ) a on true';
end $$;

notify pgrst, 'reload schema';
