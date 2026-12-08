-- =====================================================================
-- Team Task (Calibration) ↔ Machine List.
-- A calibration ticket lists the machines of the visit (picked by customer, line or serial number).
-- When the ticket moves to Done (or a Done ticket gets machines or a new work date), every machine on it gets:
--   Last calibration = the ticket's work date (or the day it was marked Done if no work date)
--   Next calibration = last calibration + the machine's usual interval
--                      (the months between its previous last and next calibration; 12 months if unknown)
-- Nothing changes in the Machine List before the ticket is Done. Only AOI and SPI machines are included (never review stations).
-- Run once in Supabase → SQL Editor, after tasks.sql. Safe to run again.
-- =====================================================================

alter table public.tasks add column if not exists machine_ids uuid[] not null default '{}';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'tasks_machine_ids_check') then
    alter table public.tasks add constraint tasks_machine_ids_check check (cardinality(machine_ids) <= 50);
  end if;
end;
$$;

create or replace function public.task_done_calibration()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare d date;
begin
  -- when the ticket becomes Done, and also when a Done ticket gets machines added or its work date changed
  if new.status = 'done' and new.category = 'Calibration' and cardinality(new.machine_ids) > 0
     and (tg_op = 'INSERT' or old.status is distinct from 'done'
          or old.machine_ids is distinct from new.machine_ids or old.due is distinct from new.due
          or old.category is distinct from new.category) then
    d := coalesce(new.due, (now() at time zone 'Asia/Jakarta')::date);
    update public.machines m
       set last_cal = d,
           next_cal = (d + make_interval(months => case
                         when m.last_cal is not null and m.next_cal is not null and m.next_cal > m.last_cal
                           then least(36, greatest(1, round((m.next_cal - m.last_cal) / 30.44)::int))
                         else 12 end))::date
     where m.id = any (new.machine_ids)
       -- only AOI and SPI machines are calibrated (by Kind; by Model if Kind is empty), never review stations
       and coalesce(nullif(m.kind, ''), m.model, '') ~* '\m(aoi|spi)\M'
       and coalesce(nullif(m.kind, ''), m.model, '') !~* 'review';
  end if;
  return new;
end;
$$;
revoke all on function public.task_done_calibration() from public, anon, authenticated;

drop trigger if exists tasks_done_calibration on public.tasks;
create trigger tasks_done_calibration after insert or update on public.tasks
  for each row execute function public.task_done_calibration();

notify pgrst, 'reload schema';
