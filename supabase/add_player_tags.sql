-- ============================================================
-- Player tags + the stats behind them (men's), stored per season.
-- Run this whole file once in the Supabase SQL Editor. Safe to run again.
--
--   1. player_stats          the tags, plus the tag stats it doesn't have yet
--   2. season_board_archive  the same, so archived seasons keep them
--   3. vw_players            exposes them to the card, board and filters
--
-- Only creates empty columns; a pipeline step has to fill them.
--
-- The per-40 columns are deliberately NEW names. player_stats already has
-- stl_40 / blk_40 / orb_40 / drb_40, but torvik_metrics.py reads those when
-- computing RIS and ATH, so filling them in would change every rating.
-- ============================================================

-- 1 + 2. Columns
do $$
declare t text;
begin
  foreach t in array array['player_stats', 'season_board_archive']
  loop
    execute format('alter table public.%I
      add column if not exists tags           text[],
      add column if not exists three_pa_pg    numeric,
      add column if not exists to_pg          numeric,
      add column if not exists stl_per40      numeric,
      add column if not exists blk_per40      numeric,
      add column if not exists orb_per40      numeric,
      add column if not exists drb_per40      numeric', t);
  end loop;
end $$;

comment on column public.player_stats.tags is
  'Every tag earned that season, e.g. {"Elite Shooter","Rim Protector"}. NULL = not computed, {} = computed, none earned.';

-- Already on player_stats, but missing from the archive.
alter table public.season_board_archive
  add column if not exists torvik_3p_pct    numeric,   -- 0-1
  add column if not exists torvik_rim_pct   numeric,   -- rim FG%, 0-1
  add column if not exists assisted_pct_rim numeric,   -- share of rim makes assisted
  add column if not exists torvik_min_pct   numeric,   -- 0-100
  add column if not exists torvik_pfr       numeric;   -- fouls per 40

-- 3. View: wrap its current definition and add the columns at the end.
do $$
declare
  def  text;
  opts text;
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'vw_players' and column_name = 'tags'
  ) then
    raise notice 'vw_players already has tags, nothing to do';
    return;
  end if;

  def := regexp_replace(pg_get_viewdef('public.vw_players'::regclass, true), ';\s*$', '');
  select ' with (' || array_to_string(reloptions, ', ') || ')' into opts
    from pg_class where oid = 'public.vw_players'::regclass;

  execute 'create or replace view public.vw_players' || coalesce(opts, '') || ' as
    select v.*, t.tags, t.three_pa_pg, t.to_pg,
           t.stl_per40, t.blk_per40, t.orb_per40, t.drb_per40,
           t.torvik_3p_pct, t.torvik_rim_pct, t.assisted_pct_rim,
           t.torvik_min_pct, t.torvik_pfr
    from (' || def || ') v
    left join lateral (
      select ps.tags, ps.three_pa_pg, ps.to_pg,
             ps.stl_per40, ps.blk_per40, ps.orb_per40, ps.drb_per40,
             ps.torvik_3p_pct, ps.torvik_rim_pct, ps.assisted_pct_rim,
             ps.torvik_min_pct, ps.torvik_pfr
      from public.player_stats ps
      where ps.player_id = v.id and ps.calendar_year = v.calendar_year
      limit 1
    ) t on true';
end $$;

notify pgrst, 'reload schema';
