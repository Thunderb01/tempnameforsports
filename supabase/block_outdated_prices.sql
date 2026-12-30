-- Rejects men's prices written on an old team budget (2026-12-30).
--
-- Every price is a share of a team budget: nil_valuation / nil_cap_share = the budget it was
-- priced on. No budget is above $15M, so a higher one means outdated code is writing. That
-- happened on 2026-12-29, when an old checkout brought the $20M high-major budget back.
-- The outdated run now stops with this error at the first high-major player.
--
-- If data/nil_budget_tiers.json ever gets a team_budget above $15M, change max_budget here
-- and run this file again BEFORE the pipeline. Safe to run more than once.

create or replace function public.block_outdated_prices() returns trigger
language plpgsql set search_path = '' as $$
declare
  max_budget constant numeric := 15000000;
begin
  -- + $50: nil_cap_share is stored to six decimals.
  if new.nil_valuation > new.nil_cap_share * max_budget + 50 then
    raise exception 'Price for % uses a team budget of about $%M. The highest allowed is $%M. This code is out of date: run git pull origin main.',
      new.name, coalesce(round((new.nil_valuation / nullif(new.nil_cap_share, 0) / 1000000)::numeric, 1)::text, '?'), round(max_budget / 1000000);
  end if;
  return new;
end $$;

-- Only fires when a price is written, so other edits to a player are never blocked.
drop trigger if exists block_outdated_prices on public.players;
create trigger block_outdated_prices
  before insert or update of nil_valuation, nil_cap_share on public.players
  for each row execute function public.block_outdated_prices();

-- Undo:
--   drop trigger block_outdated_prices on public.players;
--   drop function public.block_outdated_prices();
