-- =====================================================================
-- Sales accounts.
-- A role "sales" (set by the admin under Machine List → Users). In the database a sales account has the
-- same rights as a viewer: Machine List, Stock, Daily Report, Team Task and Product trials, each with the
-- viewer rules (e.g. edit only what you added yourself, admin approves new machines).
-- What differs is the website: sales gets its own Home (product trials first) and no Calibration report,
-- Transport claim, Schedule or Attendance pages.
-- Run once in Supabase → SQL Editor. Safe to run again.
-- =====================================================================

-- 1. Allow the new role
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check check (role in ('admin', 'viewer', 'sales', 'pending'));

-- 2. Every security rule asks app_role(): for a sales account it answers "viewer"
--    (the website itself still reads the real role from profiles)
create or replace function public.app_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case role when 'sales' then 'viewer' else role end from public.profiles where id = auth.uid();
$$;

-- 3. Sales accounts can be assigned tickets and follow up trials
create or replace function public.team_members()
returns table (id uuid, email text)
language sql
stable
security definer
set search_path = public
as $$
  select p.id, p.email from public.profiles p
  where p.role in ('admin', 'viewer', 'sales')
    and public.app_role() in ('admin', 'viewer', 'sales')
  order by p.email;
$$;
revoke all on function public.team_members() from public, anon;
grant execute on function public.team_members() to authenticated;

create or replace function public.trial_members()
returns table (id uuid, email text, name text, role text)
language sql
stable
security definer
set search_path = public
as $$
  select p.id, p.email, coalesce(nullif(trim(to_jsonb(p) ->> 'name'), ''), ''), p.role
  from public.profiles p
  where p.role in ('admin', 'viewer', 'sales')
    and public.app_role() in ('admin', 'viewer', 'sales')
  order by p.email;
$$;
revoke all on function public.trial_members() from public, anon;
grant execute on function public.trial_members() to authenticated;

-- 4. Stock: viewers and sales may delete the stock items they added themselves (admin: all)
do $$
begin
  if to_regclass('public.stock_items') is null then return; end if;
  execute 'drop policy if exists "stock: admin delete" on public.stock_items';
  execute $p$create policy "stock: admin delete" on public.stock_items for delete to authenticated
    using (public.app_role() = 'admin' or (public.app_role() = 'viewer' and created_by = auth.uid()))$p$;
end;
$$;

notify pgrst, 'reload schema';

-- Who is sales:  select email, role from public.profiles where role = 'sales';
