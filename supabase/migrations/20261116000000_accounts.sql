-- Accounts and usage for Slide Drill.
-- profiles: one row per signed-in user; plan is changed only by the server (payment webhook).
-- usage: one row per generation call; the server writes it and uses it for the free and Pro limits.

create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  plan text not null default 'free' check (plan in ('free', 'pro')),
  pro_until timestamptz,
  stripe_customer_id text,
  stripe_subscription_id text,
  created_at timestamptz not null default now()
);

create table public.usage (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade,
  created_at timestamptz not null default now(),
  plan text not null,
  model text not null,
  status text not null default 'started',
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  cache_read_tokens integer not null default 0,
  cache_write_tokens integer not null default 0,
  cost_usd numeric(10, 5) not null default 0
);
create index usage_user_time on public.usage (user_id, created_at desc);

alter table public.profiles enable row level security;
alter table public.usage enable row level security;

-- Signed-in users can read their own rows. Nobody but the server (service role) can write.
create policy "read own profile" on public.profiles for select to authenticated using ((select auth.uid()) = id);
create policy "read own usage" on public.usage for select to authenticated using ((select auth.uid()) = user_id);
revoke insert, update, delete on public.profiles, public.usage from anon, authenticated;

create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id) values (new.id) on conflict do nothing;
  return new;
end $$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;

create trigger on_auth_user_created after insert on auth.users
for each row execute function public.handle_new_user();
