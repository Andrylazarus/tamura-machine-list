-- =====================================================================
-- 5 pm phone notifications (Web Push).
-- Each phone/computer that turns on "Reminder at 5 pm" (Home page) is saved here. Every day Monday–Saturday
-- at 17:00 WIB Supabase starts the GitHub job "Push reminder" (scripts/push-reminder.mjs), which sends
-- each person one notification: today's Daily Report still empty, tickets with work date tomorrow,
-- tickets past their work date. Nothing to say = no notification.
-- Needs: task-email.sql already run (it stores the GitHub token in the Vault as github_dispatch_token),
--        and the GitHub secret VAPID_PRIVATE_KEY.
-- Run once in Supabase → SQL Editor. Safe to run again.
-- =====================================================================

create table if not exists public.push_subscriptions (
  endpoint   text primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  p256dh     text not null,
  auth       text not null,
  user_agent text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;

drop policy if exists "push: read own" on public.push_subscriptions;
create policy "push: read own" on public.push_subscriptions for select to authenticated using (user_id = auth.uid());
grant select on public.push_subscriptions to authenticated;

-- Save this device for the logged-in person (a shared phone moves to whoever turned it on last)
create or replace function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_ua text default '')
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or public.app_role() not in ('admin', 'viewer', 'sales') then raise exception 'not allowed'; end if;
  if p_endpoint !~ '^https://' or length(p_endpoint) > 1000 then raise exception 'bad endpoint'; end if;
  insert into public.push_subscriptions (endpoint, user_id, p256dh, auth, user_agent)
  values (p_endpoint, auth.uid(), left(p_p256dh, 200), left(p_auth, 100), left(coalesce(p_ua, ''), 200))
  on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
    user_agent = excluded.user_agent, created_at = now();
end;
$$;
create or replace function public.remove_push_subscription(p_endpoint text)
returns void
language sql
security definer
set search_path = public
as $$ delete from public.push_subscriptions where endpoint = p_endpoint and user_id = auth.uid(); $$;
revoke all on function public.save_push_subscription(text, text, text, text) from public, anon;
revoke all on function public.remove_push_subscription(text) from public, anon;
grant execute on function public.save_push_subscription(text, text, text, text) to authenticated;
grant execute on function public.remove_push_subscription(text) to authenticated;

-- Start the GitHub job (same token as the task emails)
create or replace function public.kick_push_reminder()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare tok text;
begin
  select decrypted_secret into tok from vault.decrypted_secrets where name = 'github_dispatch_token';
  if tok is null then return; end if;
  perform net.http_post(
    url := 'https://api.github.com/repos/Andrylazarus/tamura-machine-list/actions/workflows/push-reminder.yml/dispatches',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || tok,
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'tamura-supabase-push',
      'Content-Type', 'application/json'),
    body := '{"ref":"main"}'::jsonb);
exception when others then
  raise warning 'push reminder: could not start the GitHub job: %', sqlerrm;
end;
$$;
revoke all on function public.kick_push_reminder() from public, anon, authenticated;

-- 17:00 WIB = 10:00 UTC, Monday to Saturday
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.unschedule('push-reminder') where exists (select 1 from cron.job where jobname = 'push-reminder');
select cron.schedule('push-reminder', '0 10 * * 1-6', $job$ select public.kick_push_reminder(); $job$);

notify pgrst, 'reload schema';

-- Who has it on:  select p.email, s.user_agent, s.created_at from public.push_subscriptions s join public.profiles p on p.id = s.user_id;
