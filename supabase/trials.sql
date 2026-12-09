-- =====================================================================
-- Product Trial (MIPOX trial & sales tracking).
-- One row per customer × product, with its status, follow-up date and history.
--   Status: pending → sample → running → good / ng → quotation → po  (or lost)
--   Monthly need: how much of the product the customer uses per month (quantity + unit)
-- Admin, viewer and sales accounts (supabase/sales.sql) can read, add and update trials; only admins delete.
-- Every change of status, remarks or next action is written to product_trial_log automatically.
-- At the end, the trials of the 30 Nov 2026 report are added once (only when the table is empty).
-- Run once in Supabase → SQL Editor. Safe to run again.
-- =====================================================================

create table if not exists public.product_trials (
  id             uuid primary key default gen_random_uuid(),
  customer       text not null check (length(customer) between 1 and 120),
  product        text not null check (length(product) between 1 and 60),
  status         text not null default 'pending'
                 check (status in ('pending', 'sample', 'running', 'good', 'ng', 'quotation', 'po', 'lost')),
  remarks        text not null default '' check (length(remarks) <= 2000),
  next_action    text not null default '' check (length(next_action) <= 1000),
  customer_pic   text not null default '' check (length(customer_pic) <= 120),
  owner          uuid references auth.users (id) on delete set null,
  follow_up      date,
  price_concern  boolean not null default false,
  reason         text not null default '' check (length(reason) <= 120),   -- why NG / lost
  po_qty         text not null default '' check (length(po_qty) <= 60),
  created_by     uuid default auth.uid() references auth.users (id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_by     uuid references auth.users (id) on delete set null,
  updated_at     timestamptz not null default now(),
  unique (customer, product)
);
-- Customer's monthly need of this product (e.g. 20 pcs / month); added later, so also for tables made before
alter table public.product_trials add column if not exists monthly_qty numeric check (monthly_qty is null or monthly_qty >= 0);
alter table public.product_trials add column if not exists monthly_unit text not null default '' check (length(monthly_unit) <= 20);
create index if not exists product_trials_follow_idx on public.product_trials (follow_up) where follow_up is not null;

create table if not exists public.product_trial_log (
  id          bigint generated always as identity primary key,
  trial_id    uuid not null references public.product_trials (id) on delete cascade,
  kind        text not null check (kind in ('created', 'status', 'note', 'change')),
  body        text not null default '' check (length(body) <= 2000),
  old_status  text,
  new_status  text,
  created_by  uuid default auth.uid() references auth.users (id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists product_trial_log_trial_idx on public.product_trial_log (trial_id, created_at desc);

alter table public.product_trials enable row level security;
alter table public.product_trial_log enable row level security;
revoke all on public.product_trials, public.product_trial_log from anon;

drop policy if exists "trials: read" on public.product_trials;
drop policy if exists "trials: add" on public.product_trials;
drop policy if exists "trials: update" on public.product_trials;
drop policy if exists "trials: delete" on public.product_trials;
create policy "trials: read"   on public.product_trials for select to authenticated using (public.app_role() in ('admin', 'viewer', 'sales'));
create policy "trials: add"    on public.product_trials for insert to authenticated with check (public.app_role() in ('admin', 'viewer', 'sales'));
create policy "trials: update" on public.product_trials for update to authenticated using (public.app_role() in ('admin', 'viewer', 'sales')) with check (public.app_role() in ('admin', 'viewer', 'sales'));
create policy "trials: delete" on public.product_trials for delete to authenticated using (public.app_role() = 'admin');
grant select, insert, update, delete on public.product_trials to authenticated;

drop policy if exists "trial log: read" on public.product_trial_log;
drop policy if exists "trial log: add note" on public.product_trial_log;
drop policy if exists "trial log: delete own note" on public.product_trial_log;
create policy "trial log: read" on public.product_trial_log for select to authenticated using (public.app_role() in ('admin', 'viewer', 'sales'));
create policy "trial log: add note" on public.product_trial_log for insert to authenticated
  with check (public.app_role() in ('admin', 'viewer', 'sales') and kind = 'note' and created_by = auth.uid());
create policy "trial log: delete own note" on public.product_trial_log for delete to authenticated
  using (kind = 'note' and (created_by = auth.uid() or public.app_role() = 'admin'));
grant select, insert, delete on public.product_trial_log to authenticated;

-- updated_at / updated_by, and the history of status, remarks and next action
create or replace function public.product_trial_touch()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' then
    new.updated_at := now();
    new.updated_by := coalesce(auth.uid(), new.updated_by);
    new.created_by := old.created_by; new.created_at := old.created_at;
  end if;
  return new;
end;
$$;
create or replace function public.product_trial_history()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.product_trial_log (trial_id, kind, body, new_status, created_by)
    values (new.id, 'created', nullif(new.remarks, ''), new.status, auth.uid());
    return new;
  end if;
  if new.status is distinct from old.status then
    insert into public.product_trial_log (trial_id, kind, body, old_status, new_status, created_by)
    values (new.id, 'status', case when new.reason <> '' and new.status in ('ng', 'lost') then 'Reason: ' || new.reason else '' end, old.status, new.status, auth.uid());
  end if;
  if new.remarks is distinct from old.remarks and new.remarks <> '' then
    insert into public.product_trial_log (trial_id, kind, body, created_by) values (new.id, 'change', 'Remarks: ' || new.remarks, auth.uid());
  end if;
  if (new.monthly_qty is distinct from old.monthly_qty or new.monthly_unit is distinct from old.monthly_unit) and new.monthly_qty is not null then
    insert into public.product_trial_log (trial_id, kind, body, created_by)
    values (new.id, 'change', 'Monthly need: ' || rtrim(to_char(new.monthly_qty, 'FM999999990.##'), '.') || ' ' || new.monthly_unit || ' / month', auth.uid());
  end if;
  if new.next_action is distinct from old.next_action and new.next_action <> '' then
    insert into public.product_trial_log (trial_id, kind, body, created_by) values (new.id, 'change', 'Next action: ' || new.next_action, auth.uid());
  end if;
  return new;
end;
$$;
revoke all on function public.product_trial_touch() from public, anon, authenticated;
revoke all on function public.product_trial_history() from public, anon, authenticated;
drop trigger if exists product_trials_touch on public.product_trials;
create trigger product_trials_touch before update on public.product_trials for each row execute function public.product_trial_touch();
drop trigger if exists product_trials_history on public.product_trials;
create trigger product_trials_history after insert or update on public.product_trials for each row execute function public.product_trial_history();

-- Live updates on the page
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'product_trials') then
    alter publication supabase_realtime add table public.product_trials;
  end if;
end;
$$;

-- ---------- Starting data: the MIPOX report of 30 Nov 2026 (only when the table is still empty) ----------
insert into public.product_trials (customer, product, status, remarks, next_action, customer_pic, price_concern, reason, po_qty, created_by)
select v.customer, v.product, v.status, v.remarks, v.next_action, v.pic, v.price, v.reason, v.qty, null
from (values
  ('SMT', 'RF', 'po', 'PO closed for reflow oven maintenance.', '', '', false, '', ''),
  ('SMT', 'PL', 'ng', 'Insufficient cleaning result on PCB; customer uses manual PCB wash, water-based chemical not suitable.', 'Evaluate ultrasonic cleaning machine compatibility.', '', false, 'Cleaning method not suitable', ''),
  ('SMT', 'Eco Cleaner', 'po', 'PO closed to replace Magic Cleaner.', 'Feedback: customer needs bubble spray.', '', false, '', ''),
  ('SIIX EMS Indonesia', 'RF', 'po', 'PO closed for reflow oven maintenance.', '', '', false, '', ''),
  ('SIIX EMS Indonesia', 'PL', 'po', 'PO closed for pallet cleaning.', 'Target replacement of existing stencil cleaner.', '', false, '', ''),
  ('SIIX EMS Indonesia', 'Eco Cleaner', 'pending', 'Sample / trial not yet initiated.', 'Coordinate trial schedule with SIIX engineering.', '', false, '', ''),
  ('VS Indonesia', 'RF', 'po', 'PO closed for reflow oven maintenance.', '', '', false, '', ''),
  ('VS Indonesia', 'PL', 'good', 'Trial OK using PL6210.', '', '', false, '', ''),
  ('VS Indonesia', 'Eco Cleaner', 'pending', 'Sample / trial not yet initiated.', 'Follow up on customer trial timeline.', '', false, '', ''),
  ('Chao Long', 'RF', 'po', 'PO closed for reflow oven maintenance; customer noted price is on the higher side.', 'Monitor volume pricing / long-term contract.', '', true, '', ''),
  ('Chao Long', 'PL', 'po', 'PO closed for stencil cleaner using ultrasonic machine.', '', '', false, '', ''),
  ('Chao Long', 'Eco Cleaner', 'pending', 'Sample / trial not yet initiated.', 'Follow up on potential trial schedule.', '', false, '', ''),
  ('PHC Indonesia', 'RF', 'pending', 'Awaiting initial discussion.', 'Hold alignment meeting with Mr. Andik.', 'Mr. Andik', false, '', ''),
  ('PHC Indonesia', 'PL', 'po', 'PO closed for stencil cleaner using ultrasonic machine.', 'Conduct verification trial run with Mr. Satrio.', 'Mr. Satrio', false, '', ''),
  ('PHC Indonesia', 'Eco Cleaner', 'pending', 'Awaiting initial discussion.', 'Hold alignment meeting with Mr. Andik.', 'Mr. Andik', false, '', ''),
  ('Smart Meter Indonesia', 'RF', 'pending', 'Awaiting product introduction.', 'Schedule introductory meeting with Mr. Johan.', 'Mr. Johan', false, '', ''),
  ('Smart Meter Indonesia', 'PL', 'pending', 'Awaiting product introduction.', 'Schedule introductory meeting with Mr. Johan.', 'Mr. Johan', false, '', ''),
  ('Smart Meter Indonesia', 'Eco Cleaner', 'pending', 'Awaiting product introduction.', 'Schedule introductory meeting with Mr. Johan.', 'Mr. Johan', false, '', ''),
  ('Shinsei', 'RF', 'pending', 'Trial sample preparation in progress.', 'Coordinate trial schedule with Mr. Rachmad.', 'Mr. Rachmad', false, '', ''),
  ('Shinsei', 'PL', 'pending', 'Trial sample preparation in progress.', 'Coordinate trial schedule with Mr. Rachmad.', 'Mr. Rachmad', false, '', ''),
  ('Shinsei', 'Eco Cleaner', 'po', 'Sample evaluated by Mr. Rachmad & Mr. Narwoto (Maintenance Team).', '', 'Mr. Rachmad', false, '', '20 pcs'),
  ('YEMI', 'RF', 'sample', 'Trial sample prepared.', '', '', false, '', ''),
  ('YEMI', 'PL', 'sample', 'Trial sample prepared.', '', '', false, '', ''),
  ('YEMI', 'Eco Cleaner', 'sample', 'Trial sample prepared.', '', '', false, '', ''),
  ('KATOLEC', 'RF', 'pending', 'Introducing products to Kamada san.', 'Follow up progress with Kamada san.', 'Kamada san', false, '', ''),
  ('KATOLEC', 'PL', 'pending', 'Introducing products to Kamada san.', 'Follow up progress with Kamada san.', 'Kamada san', false, '', ''),
  ('KATOLEC', 'Eco Cleaner', 'pending', 'Introducing products to Kamada san.', 'Follow up progress with Kamada san.', 'Kamada san', false, '', ''),
  ('JVC', 'RF', 'good', 'Trial result OK; customer said price is too high.', 'Still discussing pricing with customer.', '', true, '', ''),
  ('JVC', 'PL', 'good', 'Trial result OK; customer said price is too high.', 'Still discussing pricing with customer.', '', true, '', ''),
  ('JVC', 'Eco Cleaner', 'good', 'Trial result OK; customer said price is too high.', 'Still discussing pricing with customer.', '', true, '', '')
) as v(customer, product, status, remarks, next_action, pic, price, reason, qty)
where not exists (select 1 from public.product_trials);

notify pgrst, 'reload schema';
