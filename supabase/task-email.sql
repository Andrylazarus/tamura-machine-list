-- =====================================================================
-- Team Task: ticket-style emails, CC addresses and photos in the discussion
-- Run once in Supabase → SQL Editor, AFTER tasks.sql and daily-email-cron.sql. Safe to run again.
--
-- What it does
--   1. Each task gets a CC list (up to 10 email addresses, also people without a login).
--   2. Discussion messages can carry up to 3 photos (bucket "task-photos", compressed in the browser).
--   3. Every change worth telling people about goes into task_email_queue:
--        new task · status / priority / due date / assignee change · CC added · new discussion message
--      and Supabase starts the GitHub job "Task email" (.github/workflows/task-email.yml), which sends
--      one email per task to the assignee, the creator, everyone who wrote in the discussion, and the CC list.
--      All emails of one task land in one thread in the mailbox, like a ticket.
--   It uses the same GitHub token that daily-email-cron.sql stored in Vault ("github_dispatch_token").
-- =====================================================================

-- ---------- 1. CC list on tasks ----------
alter table public.tasks add column if not exists cc_emails text[] not null default '{}';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'tasks_cc_emails_check') then
    alter table public.tasks add constraint tasks_cc_emails_check check (cardinality(cc_emails) <= 10);
  end if;
end;
$$;

-- ---------- 2. Photos on discussion messages ----------
alter table public.task_notes add column if not exists photos jsonb not null default '[]'::jsonb;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('task-photos', 'task-photos', true, 3145728, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = 3145728, allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

drop policy if exists "task photos: approved read" on storage.objects;
create policy "task photos: approved read" on storage.objects
  for select to authenticated
  using (bucket_id = 'task-photos' and public.app_role() in ('admin', 'viewer', 'sales'));

drop policy if exists "task photos: upload own folder" on storage.objects;
create policy "task photos: upload own folder" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'task-photos' and public.app_role() in ('admin', 'viewer', 'sales')
              and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "task photos: delete own or admin" on storage.objects;
create policy "task photos: delete own or admin" on storage.objects
  for delete to authenticated
  using (bucket_id = 'task-photos'
         and (public.app_role() = 'admin' or (storage.foldername(name))[1] = auth.uid()::text));

-- ---------- 3. Email queue ----------
create table if not exists public.task_email_queue (
  id         bigint generated always as identity primary key,
  task_id    uuid not null,
  event      text not null check (event in ('created', 'updated', 'note')),
  actor      uuid,
  changes    jsonb not null default '{}'::jsonb,   -- {"status": ["todo","progress"], ...}
  note_id    uuid,
  created_at timestamptz not null default now(),
  sent_at    timestamptz,
  tries      int not null default 0,
  last_error text
);
create index if not exists task_email_queue_unsent_idx on public.task_email_queue (id) where sent_at is null;
alter table public.task_email_queue enable row level security;
revoke all on public.task_email_queue from anon, authenticated;

-- Start the GitHub job. Never blocks or breaks saving a task: if it fails, the retry timer below catches up.
create or replace function public.kick_task_email()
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
    url := 'https://api.github.com/repos/Andrylazarus/tamura-machine-list/actions/workflows/task-email.yml/dispatches',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || tok,
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'tamura-supabase-task-email',
      'Content-Type', 'application/json'),
    body := '{"ref":"main"}'::jsonb);
exception when others then
  raise warning 'task email: could not start the GitHub job: %', sqlerrm;
end;
$$;
revoke all on function public.kick_task_email() from public, anon, authenticated;

create or replace function public.queue_task_email()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare ch jsonb := '{}'::jsonb;
begin
  if tg_table_name = 'task_notes' then
    if exists (select 1 from public.tasks t where t.id = new.task_id and coalesce(t.kind, 'task') = 'task') then
      insert into public.task_email_queue (task_id, event, actor, note_id) values (new.task_id, 'note', new.created_by, new.id);
      perform public.kick_task_email();
    end if;
    return new;
  end if;

  if coalesce(new.kind, 'task') <> 'task' then return new; end if;   -- schedule activities: no emails

  if tg_op = 'INSERT' then
    insert into public.task_email_queue (task_id, event, actor) values (new.id, 'created', new.created_by);
    perform public.kick_task_email();
    return new;
  end if;

  if new.status   is distinct from old.status   then ch := ch || jsonb_build_object('status',   jsonb_build_array(old.status, new.status)); end if;
  if new.priority is distinct from old.priority then ch := ch || jsonb_build_object('priority', jsonb_build_array(old.priority, new.priority)); end if;
  if new.due      is distinct from old.due      then ch := ch || jsonb_build_object('due',      jsonb_build_array(old.due, new.due)); end if;
  if new.title    is distinct from old.title    then ch := ch || jsonb_build_object('title',    jsonb_build_array(old.title, new.title)); end if;
  if new.assignee is distinct from old.assignee or new.assignee_label is distinct from old.assignee_label then
    ch := ch || jsonb_build_object('assignee', jsonb_build_array(
      coalesce(old.assignee::text, nullif(old.assignee_label, '')), coalesce(new.assignee::text, nullif(new.assignee_label, ''))));
  end if;
  if exists (select 1 from unnest(new.cc_emails) e where lower(e) <> all (select lower(x) from unnest(old.cc_emails) x)) then
    ch := ch || jsonb_build_object('cc', jsonb_build_array(to_jsonb(old.cc_emails), to_jsonb(new.cc_emails)));
  end if;
  if ch <> '{}'::jsonb then
    insert into public.task_email_queue (task_id, event, actor, changes) values (new.id, 'updated', auth.uid(), ch);
    perform public.kick_task_email();
  end if;
  return new;
end;
$$;

drop trigger if exists tasks_email on public.tasks;
create trigger tasks_email after insert or update on public.tasks
  for each row execute function public.queue_task_email();

drop trigger if exists task_notes_email on public.task_notes;
create trigger task_notes_email after insert on public.task_notes
  for each row execute function public.queue_task_email();

-- Safety net: every 10 minutes, if something is still waiting (GitHub was down, a send failed), start the job again.
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.unschedule('task-email-retry') where exists (select 1 from cron.job where jobname = 'task-email-retry');
select cron.schedule('task-email-retry', '*/10 * * * *', $job$
  select public.kick_task_email()
  where exists (select 1 from public.task_email_queue
                where sent_at is null and tries < 3 and created_at < now() - interval '5 minutes');
$job$);

notify pgrst, 'reload schema';

-- Check:  select * from public.task_email_queue order by id desc limit 20;
--         (sent_at filled = emailed; last_error shows why a send failed)
