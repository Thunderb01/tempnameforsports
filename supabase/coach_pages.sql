-- Beyond the Portal: tables for the coach pages (men's).
-- Safe to run more than once. It adds three tables and changes nothing that exists.
-- Run the whole file in Supabase: SQL Editor > New query > paste > Run.

begin;

-- 1. Who coached where, one row per coach, school and season.
--    This is the only table you edit by hand (for example to add 2025-26 jobs).
create table if not exists public.coach_seasons (
  id         bigint generated always as identity primary key,
  coach      text not null,
  team       text not null,
  season     int  not null check (season between 2000 and 2100),  -- year the season ends: 2025-26 = 2026
  role       text not null default 'Head coach' check (role in ('Head coach', 'Assistant')),
  created_at timestamptz not null default now(),
  unique (coach, team, season)
);

-- 2. The staff-only profile: player types, skills, lineups, development, misses, needs.
--    One row per school. The app works out each player's fit from this row.
create table if not exists public.coach_profiles (
  team            text primary key,
  team_names      text[] not null,          -- every spelling used on logins, e.g. {"Michigan St.","Michigan State"}
  coach           text not null,
  confidence      text not null check (confidence in ('High', 'Medium', 'Low', 'None')),
  seasons_counted numeric not null default 0,
  profile         jsonb not null default '{}'::jsonb,
  updated_at      timestamptz not null default now()
);

-- 3. The fan page numbers. Nothing here is staff-only.
create table if not exists public.coach_public (
  team       text primary key,
  coach      text not null,
  stats      jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.coach_seasons  enable row level security;
alter table public.coach_profiles enable row level security;
alter table public.coach_public   enable row level security;

-- Logins with the role "coach" or "admin" see their own school's profile only.
-- "nonaffiliate" logins and signed-out visitors see none of them.
drop policy if exists "Staff read own coach profile" on public.coach_profiles;
create policy "Staff read own coach profile" on public.coach_profiles
  for select to authenticated
  using (exists (
    select 1 from public.coaches c
    where c.user_id = (select auth.uid())
      and btrim(c.role, E' \n\r\t') in ('coach', 'admin')
      and btrim(c.team) = any (coach_profiles.team_names)
  ));

drop policy if exists "Superadmin manages coach profiles" on public.coach_profiles;
create policy "Superadmin manages coach profiles" on public.coach_profiles
  for all to authenticated
  using ((select public.is_superadmin())) with check ((select public.is_superadmin()));

drop policy if exists "Superadmin manages coach seasons" on public.coach_seasons;
create policy "Superadmin manages coach seasons" on public.coach_seasons
  for all to authenticated
  using ((select public.is_superadmin())) with check ((select public.is_superadmin()));

drop policy if exists "Anyone reads fan coach pages" on public.coach_public;
create policy "Anyone reads fan coach pages" on public.coach_public
  for select to anon, authenticated using (true);

drop policy if exists "Superadmin manages fan coach pages" on public.coach_public;
create policy "Superadmin manages fan coach pages" on public.coach_public
  for all to authenticated
  using ((select public.is_superadmin())) with check ((select public.is_superadmin()));

grant select on public.coach_public to anon;
grant select, insert, update, delete on public.coach_public, public.coach_profiles, public.coach_seasons to authenticated;
grant all on public.coach_public, public.coach_profiles, public.coach_seasons to service_role;
revoke all on public.coach_profiles, public.coach_seasons from anon;

commit;

-- Tell the website's API about the new tables right away.
notify pgrst, 'reload schema';

-- Check: this should list three tables, all with rowsecurity = true.
select tablename, rowsecurity from pg_tables
where schemaname = 'public' and tablename in ('coach_seasons', 'coach_profiles', 'coach_public')
order by tablename;
