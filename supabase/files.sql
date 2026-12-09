-- =====================================================================
-- File attachments (service reports, certificates, documents)
-- Run once in Supabase → SQL Editor, AFTER schema.sql, tasks.sql and task-email.sql. Safe to run again.
--
--   • Team Task: files on a task (tasks.files) and on each ticket update (task_notes.files).
--     Adding files to a task, or an update with files, sends the ticket email with the files attached.
--   • Calibration / Machine List: service report archive per machine (table machine_files).
--   Files live in the PRIVATE storage bucket "service-files": only signed-in, approved accounts can
--   open them (through short-lived links). Up to 20 MB per file.
-- =====================================================================

-- ---------- Storage bucket (private) ----------
insert into storage.buckets (id, name, public, file_size_limit)
values ('service-files', 'service-files', false, 20971520)
on conflict (id) do update set public = false, file_size_limit = 20971520;

drop policy if exists "service files: approved read" on storage.objects;
create policy "service files: approved read" on storage.objects
  for select to authenticated
  using (bucket_id = 'service-files' and public.app_role() in ('admin', 'viewer', 'sales'));

drop policy if exists "service files: upload own folder" on storage.objects;
create policy "service files: upload own folder" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'service-files' and public.app_role() in ('admin', 'viewer', 'sales')
              and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "service files: delete own or admin" on storage.objects;
create policy "service files: delete own or admin" on storage.objects
  for delete to authenticated
  using (bucket_id = 'service-files'
         and (public.app_role() = 'admin' or (storage.foldername(name))[1] = auth.uid()::text));

-- ---------- Team Task ----------
-- Each entry: {"path": "...", "name": "Service report.pdf", "size": 123456, "type": "application/pdf"}
alter table public.tasks      add column if not exists files jsonb not null default '[]'::jsonb;
alter table public.task_notes add column if not exists files jsonb not null default '[]'::jsonb;

-- Ticket email when files are added to a task (extends the trigger from task-email.sql)
create or replace function public.queue_task_email()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare ch jsonb := '{}'::jsonb; added jsonb;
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
  select coalesce(jsonb_agg(f), '[]'::jsonb) into added
    from jsonb_array_elements(coalesce(new.files, '[]'::jsonb)) f
    where not (coalesce(old.files, '[]'::jsonb) @> jsonb_build_array(f));
  if jsonb_array_length(added) > 0 then ch := ch || jsonb_build_object('files', added); end if;
  if ch <> '{}'::jsonb then
    insert into public.task_email_queue (task_id, event, actor, changes) values (new.id, 'updated', auth.uid(), ch);
    perform public.kick_task_email();
  end if;
  return new;
end;
$$;

-- ---------- Service report archive per machine ----------
create table if not exists public.machine_files (
  id         uuid primary key default gen_random_uuid(),
  machine_id uuid not null references public.machines (id) on delete cascade,
  path       text not null unique,                  -- object in bucket "service-files"
  name       text not null,
  size       bigint not null default 0,
  mime       text not null default '',
  kind       text not null default 'Service report', -- Service report, Calibration certificate, Other
  doc_date   date,                                  -- date of the visit / report
  note       text not null default '',
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists machine_files_machine_idx on public.machine_files (machine_id, doc_date desc);
alter table public.machine_files enable row level security;

drop policy if exists "machine files: approved read" on public.machine_files;
create policy "machine files: approved read" on public.machine_files
  for select to authenticated using (public.app_role() in ('admin', 'viewer'));

drop policy if exists "machine files: approved insert" on public.machine_files;
create policy "machine files: approved insert" on public.machine_files
  for insert to authenticated
  with check (public.app_role() in ('admin', 'viewer') and created_by = auth.uid());

drop policy if exists "machine files: admin or uploader update" on public.machine_files;
create policy "machine files: admin or uploader update" on public.machine_files
  for update to authenticated
  using (public.app_role() = 'admin' or created_by = auth.uid())
  with check (public.app_role() = 'admin' or created_by = auth.uid());

drop policy if exists "machine files: admin or uploader delete" on public.machine_files;
create policy "machine files: admin or uploader delete" on public.machine_files
  for delete to authenticated
  using (public.app_role() = 'admin' or created_by = auth.uid());

notify pgrst, 'reload schema';
