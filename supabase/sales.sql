-- =====================================================================
-- Sales accounts.
-- A new role "sales" (set by the admin under Users) that only sees Home and Product trials.
-- The database enforces it: every other table only lets admin and viewer read, so a sales
-- account gets nothing from machines, tasks, daily report, stock, etc. even by typing a page address.
-- Sales can read, add and update product trials and their history, and turn on the 5 pm reminder.
-- Run once in Supabase → SQL Editor, after trials.sql (and push.sql if you use the reminder). Safe to run again.
-- =====================================================================

-- 1. Allow the new role
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check check (role in ('admin', 'viewer', 'sales', 'pending'));

-- 2. People who can follow up a trial (admin, viewer and sales), with display names
create or replace function public.trial_members()
returns table (id uuid, email text, name text, role text)
language sql
stable
security definer
set search_path = public
as $$
  select p.id, p.email, coalesce(nullif(trim(p.name), ''), ''), p.role
  from public.profiles p
  where p.role in ('admin', 'viewer', 'sales')
    and public.app_role() in ('admin', 'viewer', 'sales')
  order by p.email;
$$;
revoke all on function public.trial_members() from public, anon;
grant execute on function public.trial_members() to authenticated;

-- 3. Product trials: sales can read, add and update (only admins delete)
do $$
begin
  if to_regclass('public.product_trials') is null then
    raise notice 'Run supabase/trials.sql first, then this file again.';
    return;
  end if;
  execute 'drop policy if exists "trials: read" on public.product_trials';
  execute 'drop policy if exists "trials: add" on public.product_trials';
  execute 'drop policy if exists "trials: update" on public.product_trials';
  execute $p$create policy "trials: read" on public.product_trials for select to authenticated using (public.app_role() in ('admin', 'viewer', 'sales'))$p$;
  execute $p$create policy "trials: add" on public.product_trials for insert to authenticated with check (public.app_role() in ('admin', 'viewer', 'sales'))$p$;
  execute $p$create policy "trials: update" on public.product_trials for update to authenticated using (public.app_role() in ('admin', 'viewer', 'sales')) with check (public.app_role() in ('admin', 'viewer', 'sales'))$p$;
  execute 'drop policy if exists "trial log: read" on public.product_trial_log';
  execute 'drop policy if exists "trial log: add note" on public.product_trial_log';
  execute $p$create policy "trial log: read" on public.product_trial_log for select to authenticated using (public.app_role() in ('admin', 'viewer', 'sales'))$p$;
  execute $p$create policy "trial log: add note" on public.product_trial_log for insert to authenticated with check (public.app_role() in ('admin', 'viewer', 'sales') and kind = 'note' and created_by = auth.uid())$p$;
end;
$$;

-- 4. 5 pm reminder: sales may turn it on too
do $$
begin
  if to_regclass('public.push_subscriptions') is null then return; end if;
  execute $f$
    create or replace function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_ua text default '')
    returns void language plpgsql security definer set search_path = public as $b$
    begin
      if auth.uid() is null or public.app_role() not in ('admin', 'viewer', 'sales') then raise exception 'not allowed'; end if;
      if p_endpoint !~ '^https://' or length(p_endpoint) > 1000 then raise exception 'bad endpoint'; end if;
      insert into public.push_subscriptions (endpoint, user_id, p256dh, auth, user_agent)
      values (p_endpoint, auth.uid(), left(p_p256dh, 200), left(p_auth, 100), left(coalesce(p_ua, ''), 200))
      on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
        user_agent = excluded.user_agent, created_at = now();
    end;
    $b$;
  $f$;
end;
$$;

notify pgrst, 'reload schema';
