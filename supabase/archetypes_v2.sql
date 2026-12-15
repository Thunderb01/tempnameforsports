-- ============================================================
-- Beyond the Portal — Player Archetypes v2 (Player Archetype Definitions, Draft v1)
-- Run this entire file in: Supabase dashboard → SQL Editor.
--
-- Infrastructure only. Adds:
--   1. Per-SEASON archetype columns on player_stats / w_player_stats
--      (the spec's unit is one row per player-season; players.archetype is
--      "current state" only and can't answer the coach-fit question, which
--      groups a coach's PAST player-seasons by archetype).
--   2. archetype_params / w_archetype_params — the spec's parameter table
--      (section 11): every cutoff tunable without a code change. Empty on
--      purpose: archetypes.DEFAULT_PARAMS is the single source of the
--      defaults; a row here OVERRIDES one key. Seed with
--        python assign_archetypes.py --seed-params [--womens]
--      if you'd rather edit every value in the Table Editor.
--
-- Written by assign_archetypes.py --write. Does NOT touch archetype_defs,
-- players.archetype, or anything the live board reads — the board keeps
-- showing whatever it shows today until assign_archetypes.py --sync-board
-- runs (which refuses while the old archetype_defs still has rows).
--
-- Safe to run more than once.
-- ============================================================

-- ── 1. Per-season results ────────────────────────────────────────────────────
do $$
declare t text;
begin
  foreach t in array array['player_stats','w_player_stats']
  loop
    execute format('alter table public.%I add column if not exists archetype          text', t);    -- display label, incl. "Elite " prefix
    execute format('alter table public.%I add column if not exists archetype_base     text', t);    -- base archetype, never prefixed (coach-fit groups on this)
    execute format('alter table public.%I add column if not exists archetype_elite    boolean', t);
    execute format('alter table public.%I add column if not exists archetype_group    text', t);    -- guard | wing | big (Forwards use big)
    execute format('alter table public.%I add column if not exists archetype_count95  smallint', t);
    execute format('alter table public.%I add column if not exists archetype_count90  smallint', t);
    execute format('alter table public.%I add column if not exists archetype_inputs   jsonb', t);   -- exact inputs the label was decided from
  end loop;
end $$;

-- ── 2. Parameter tables (fork model: one per sport) ──────────────────────────
create table if not exists public.archetype_params (
  key         text primary key,        -- e.g. 'guard.lead_creator.usg_gt' (see archetypes.py)
  value       numeric not null,
  note        text,
  updated_at  timestamp with time zone default now()
);

create table if not exists public.w_archetype_params (
  key         text primary key,
  value       numeric not null,
  note        text,
  updated_at  timestamp with time zone default now()
);

-- RLS: authenticated read, superadmin all (mirrors archetype_defs).
do $$
declare t text;
begin
  foreach t in array array['archetype_params','w_archetype_params']
  loop
    execute format('alter table public.%I enable row level security', t);

    execute format($f$
      drop policy if exists "Authenticated can read %1$s" on public.%1$I;
      create policy "Authenticated can read %1$s"
        on public.%1$I for select
        to authenticated
        using (true);
    $f$, t);

    execute format($f$
      drop policy if exists "Superadmin manages %1$s" on public.%1$I;
      create policy "Superadmin manages %1$s"
        on public.%1$I for all
        using      (exists (select 1 from public.coaches where coaches.user_id = auth.uid() and coaches.role = 'superadmin'))
        with check (exists (select 1 from public.coaches where coaches.user_id = auth.uid() and coaches.role = 'superadmin'));
    $f$, t);
  end loop;
end $$;

notify pgrst, 'reload schema';
