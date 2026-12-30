-- ============================================================
-- Women's 2026-27 season: get w_player_stats / vw_w_players ready for a
-- second season and for play-by-play shot data. Run BEFORE the women's
-- pipeline. No new tables, and no rows are changed or deleted.
-- Safe to run more than once.
-- ============================================================

begin;

-- 1. Shot data and the three metrics built from it (the men's table has these).
alter table public.w_player_stats
  add column if not exists assisted_pct_rim         double precision,
  add column if not exists assisted_pct_mid         double precision,
  add column if not exists assisted_pct_three       double precision,
  add column if not exists shot_difficulty          double precision,
  add column if not exists shot_difficulty_modifier double precision,
  add column if not exists adjusted_sei             double precision,
  add column if not exists sei_diff                 double precision,
  add column if not exists shot_creation            double precision;

-- 2. One row per player per SEASON. The old rule was one row per player per
--    CLASS ("Junior"), which rejects anyone listed in the same class twice.
--    Found by its columns, not its name, since the name can vary.
do $$
declare r record;
begin
  for r in
    select i.indexrelid::regclass as idx, c.conname
    from pg_index i
    left join pg_constraint c on c.conindid = i.indexrelid and c.contype = 'u'
    where i.indrelid = 'public.w_player_stats'::regclass
      and i.indisunique and not i.indisprimary
      and (select array_agg(a.attname::text order by a.attname::text)
             from pg_attribute a
            where a.attrelid = i.indrelid and a.attnum = any (i.indkey::int2[]))
          = array['player_id', 'year']
  loop
    if r.conname is not null then
      execute format('alter table public.w_player_stats drop constraint %I', r.conname);
    else
      execute format('drop index %s', r.idx);
    end if;
  end loop;
end $$;

create unique index if not exists w_player_stats_player_id_calendar_year_key
  on public.w_player_stats (player_id, calendar_year);

-- 3. The board view picked each player's row by class name, alphabetically, so
--    a junior would show their sophomore season. Pick the newest season, and
--    return the season in calendar_year (it held the class; still text, since a
--    view column can't change type in place). Same columns in the same order,
--    with the three shot metrics added at the end.
create or replace view public.vw_w_players as
 select p.id,
    p.name,
    p.current_team,
    p.primary_position,
    p.year,
    p.height,
    p.hometown,
    p.source,
    p.espn_id,
    p.eligibility_years,
    p.archetype,
    p.nil_valuation,
    p.open_market_low,
    p.open_market_high,
    s.calendar_year::text as calendar_year,
    s.ppg,
    s.rpg,
    s.apg,
    s.usg,
    s.ast_tov,
    s.fg_pct,
    s."3p_pct",
    s.ft_pct,
    s.sei,
    s.ath,
    s.ris,
    s.dds,
    s.cdi,
    s.school,
    s.conference,
    p.archetype_overwrite,
    p.player_status,
    p.transfer_status,
    p.transfer_from_team,
    p.transfer_to_team,
    p.transfer_season_year,
    p.transfer_api_id,
    p.positions,
    p.on_board,
    p.cdi_overall,
    p.dds_overall,
    p.sei_overall,
    p.ath_overall,
    p.ris_overall,
    p.nil_valuation_overall,
    s.nil_valuation as nil_valuation_season,
    s.adjusted_sei,
    s.shot_creation,
    s.shot_difficulty
   from public.w_players p
     left join lateral ( select ps.*
           from public.w_player_stats ps
          where ps.player_id = p.id
          order by ps.calendar_year desc nulls last
         limit 1) s on true
  where p.on_board = true;

commit;

notify pgrst, 'reload schema';
