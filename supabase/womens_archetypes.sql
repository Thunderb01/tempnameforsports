-- ============================================================
-- Women's archetypes: the last pieces the women's tables need. Run once in the
-- Supabase SQL Editor, before assign_archetypes.py --womens --write --sync-board.
-- No rows are changed or deleted. Safe to run more than once.
-- ============================================================

begin;

-- 1. The Admin page's manual archetype setting (the men's table has it).
alter table public.w_players
  add column if not exists archetype_override jsonb;

-- 2. So archived seasons keep the archetype.
alter table public.w_season_board_archive
  add column if not exists archetype_base  text,
  add column if not exists archetype_elite boolean,
  add column if not exists archetype_group text;

-- 3. The Full Board's archetype filter. Same view as womens_2027_season.sql,
--    with three columns added at the end.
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
    s.shot_difficulty,
    s.archetype_base,
    s.archetype_elite,
    s.archetype_group
   from public.w_players p
     left join lateral ( select ps.*
           from public.w_player_stats ps
          where ps.player_id = p.id
          order by ps.calendar_year desc nulls last
         limit 1) s on true
  where p.on_board = true;

commit;

notify pgrst, 'reload schema';
