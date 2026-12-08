-- =====================================================================
-- Automatic calibration tickets.
-- Every morning (06:00 WIB) a Team Task in the Calibration section is created for each machine whose
-- next calibration (Machine List → "Next calibration") is due within DAYS_AHEAD days, or already
-- overdue, unless that machine already has a calibration ticket for this round.
--   * Work date of the ticket = the machine's next calibration date (red on the board when overdue)
--   * Not assigned to anyone yet: assign it on the board. The admins get the "new ticket" email.
--   * After the visit, update "Next calibration" on the machine: the next round gets its own ticket.
-- Run once in Supabase → SQL Editor, after tasks.sql and task-email.sql. Safe to run again.
-- =====================================================================

-- Which machine a ticket is about (filled for automatic calibration tickets)
alter table public.tasks add column if not exists machine_id uuid references public.machines (id) on delete set null;
create index if not exists tasks_machine_idx on public.tasks (machine_id) where machine_id is not null;

create or replace function public.create_calibration_tickets(days_ahead int default 30, max_overdue_days int default 60)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare m record; n int := 0;
begin
  for m in
    select * from public.machines x
    where x.next_cal is not null
      and coalesce(x.status, 'approved') = 'approved'
      and x.next_cal <= (now() at time zone 'Asia/Jakarta')::date + days_ahead
      and x.next_cal >= (now() at time zone 'Asia/Jakarta')::date - max_overdue_days
      -- one ticket per round: a calibration ticket made in the 90 days before this due date counts
      and not exists (select 1 from public.tasks t
                      where t.machine_id = x.id and t.category = 'Calibration'
                        and (t.status <> 'done' or t.created_at >= x.next_cal - interval '90 days'))
    order by x.next_cal
  loop
    insert into public.tasks (title, details, status, category, customer, due, machine_id, created_by, updated_by)
    values (
      left('Calibration ' || concat_ws(' ', nullif(m.brand, ''), nullif(m.kind, ''), nullif(m.model, ''))
           || coalesce(' · ' || nullif(m.line, ''), '') || ' · ' || m.customer, 160),
      left(concat_ws(E'\n',
        'Calibration due ' || to_char(m.next_cal, 'DD Mon YYYY') || '.',
        nullif('Machine: ' || concat_ws(' ', nullif(m.brand, ''), nullif(m.kind, ''), nullif(m.model, '')), 'Machine: '),
        'Serial number: ' || nullif(m.serial, ''),
        'Line: ' || nullif(m.line, ''),
        'Location: ' || nullif(m.location, ''),
        'Last calibration: ' || to_char(m.last_cal, 'DD Mon YYYY'),
        '',
        'Created automatically from the Machine List. Assign an engineer and set the work date of the visit.'), 4000),
      'todo', 'Calibration', left(m.customer, 120), m.next_cal, m.id, null, null);
    n := n + 1;
  end loop;
  return n;
end;
$$;
revoke all on function public.create_calibration_tickets(int, int) from public, anon, authenticated;

-- Every day at 06:00 WIB (23:00 UTC the day before)
create extension if not exists pg_cron;
select cron.unschedule('calibration-tickets') where exists (select 1 from cron.job where jobname = 'calibration-tickets');
select cron.schedule('calibration-tickets', '0 23 * * *', $job$ select public.create_calibration_tickets(30, 60); $job$);

notify pgrst, 'reload schema';

-- Preview which machines would get a ticket (nothing is created):
--   select customer, brand, model, line, serial, next_cal from public.machines
--   where next_cal between current_date - 60 and current_date + 30 and coalesce(status,'approved') = 'approved'
--   order by next_cal;
-- Create them now instead of waiting for tomorrow 06:00:
--   select public.create_calibration_tickets();
-- See the schedule:  select * from cron.job where jobname = 'calibration-tickets';
