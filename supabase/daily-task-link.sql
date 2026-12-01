-- =====================================================================
-- Daily Report ↔ Team Task: an activity can be linked to a Team Task (ticket).
-- Run once in Supabase → SQL Editor, after daily.sql and tasks.sql. Safe to run again.
-- Until this is run, the Daily Report works as before and the "From Team Task" option stays hidden.
-- =====================================================================
alter table public.daily_reports add column if not exists task_id uuid references public.tasks (id) on delete set null;
create index if not exists daily_reports_task_idx on public.daily_reports (task_id) where task_id is not null;
notify pgrst, 'reload schema';
