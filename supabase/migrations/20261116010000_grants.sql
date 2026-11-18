-- New Supabase projects give the API roles no access to tables unless it is granted.
-- Signed-in users may read (row-level security narrows this to their own rows); only the server writes.
grant select on public.profiles, public.usage to authenticated;
grant select, insert, update, delete on public.profiles, public.usage to service_role;
