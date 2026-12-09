-- =====================================================================
-- Orders: purchase orders to suppliers (PO beli) and sales orders from customers (PO jual), linked to Stocks.
--   PO beli : draft → ordered → partial → received   (Receive adds the quantities to stock)
--   PO jual : draft → confirmed → partial → delivered → invoiced → paid   (Deliver takes them out of stock)
--   Either can be cancelled while nothing has been received / delivered yet.
-- Every change of a stock quantity is written to stock_moves (orders, and edits on the Stocks page).
-- Who: admin and sales create and change orders and see prices; viewers see orders without prices.
-- Also adds the stock type "product" (e.g. MIPOX RF, PL, Eco Cleaner) next to machine and spare part.
-- Run once in Supabase → SQL Editor, after stock.sql (and sales.sql). Safe to run again.
-- =====================================================================

-- The real role (app_role() answers "viewer" for sales; orders need to tell them apart)
create or replace function public.app_real_role()
returns text
language sql
stable
security definer
set search_path = public
as $$ select role from public.profiles where id = auth.uid(); $$;
revoke all on function public.app_real_role() from public, anon;
grant execute on function public.app_real_role() to authenticated;

-- Stock type "product"
alter table public.stock_items drop constraint if exists stock_items_kind_check;
alter table public.stock_items add constraint stock_items_kind_check check (kind in ('machine', 'part', 'product'));

-- ---------- tables ----------
create table if not exists public.orders (
  id            uuid primary key default gen_random_uuid(),
  kind          text not null check (kind in ('buy', 'sell')),
  number        text not null default '' check (length(number) <= 60),        -- PO number (ours for buy, the customer's for sell)
  party         text not null check (length(party) between 1 and 120),        -- supplier or customer
  order_date    date not null default (now() at time zone 'Asia/Jakarta')::date,
  expected_date date,                                                         -- expected arrival / delivery
  status        text not null default 'draft'
                check (status in ('draft', 'ordered', 'confirmed', 'partial', 'received', 'delivered', 'invoiced', 'paid', 'cancelled')),
  invoice_no    text not null default '' check (length(invoice_no) <= 60),
  notes         text not null default '' check (length(notes) <= 2000),
  trial_id      uuid,                                                         -- the product trial it came from (sales)
  created_by    uuid default auth.uid() references auth.users (id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_by    uuid references auth.users (id) on delete set null,
  updated_at    timestamptz not null default now()
);
create index if not exists orders_kind_idx on public.orders (kind, order_date desc);

create table if not exists public.order_lines (
  id        uuid primary key default gen_random_uuid(),
  order_id  uuid not null references public.orders (id) on delete cascade,
  stock_id  uuid not null references public.stock_items (id) on delete restrict,
  qty       integer not null check (qty > 0 and qty <= 1000000),
  done_qty  integer not null default 0 check (done_qty >= 0),               -- received (buy) or delivered (sell) so far
  note      text not null default '' check (length(note) <= 300),
  sort      integer not null default 0,
  check (done_qty <= qty)
);
create index if not exists order_lines_order_idx on public.order_lines (order_id);
create index if not exists order_lines_stock_idx on public.order_lines (stock_id);

-- Prices in their own table, so viewers can see orders but not prices
create table if not exists public.order_prices (
  line_id     uuid primary key references public.order_lines (id) on delete cascade,
  unit_price  numeric(16, 2) not null default 0 check (unit_price >= 0),
  currency    text not null default 'IDR' check (length(currency) <= 5)
);

create table if not exists public.stock_moves (
  id          bigint generated always as identity primary key,
  stock_id    uuid not null references public.stock_items (id) on delete cascade,
  change      integer not null,                                             -- + in, − out
  qty_after   integer not null,
  reason      text not null check (reason in ('received', 'delivered', 'manual', 'added')),
  order_id    uuid references public.orders (id) on delete set null,
  note        text not null default '' check (length(note) <= 300),
  created_by  uuid default auth.uid() references auth.users (id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists stock_moves_stock_idx on public.stock_moves (stock_id, created_at desc);

-- ---------- security ----------
alter table public.orders enable row level security;
alter table public.order_lines enable row level security;
alter table public.order_prices enable row level security;
alter table public.stock_moves enable row level security;
revoke all on public.orders, public.order_lines, public.order_prices, public.stock_moves from anon;

drop policy if exists "orders: read" on public.orders;
drop policy if exists "orders: add" on public.orders;
drop policy if exists "orders: change" on public.orders;
drop policy if exists "orders: delete draft" on public.orders;
create policy "orders: read"   on public.orders for select to authenticated using (public.app_role() in ('admin', 'viewer'));
create policy "orders: add"    on public.orders for insert to authenticated with check (public.app_real_role() in ('admin', 'sales'));
create policy "orders: change" on public.orders for update to authenticated using (public.app_real_role() in ('admin', 'sales')) with check (public.app_real_role() in ('admin', 'sales'));
create policy "orders: delete draft" on public.orders for delete to authenticated
  using (public.app_real_role() in ('admin', 'sales') and not exists (select 1 from public.order_lines l where l.order_id = orders.id and l.done_qty > 0));
grant select, insert, update, delete on public.orders to authenticated;

drop policy if exists "order lines: read" on public.order_lines;
drop policy if exists "order lines: write" on public.order_lines;
create policy "order lines: read"  on public.order_lines for select to authenticated using (public.app_role() in ('admin', 'viewer'));
create policy "order lines: write" on public.order_lines for all to authenticated
  using (public.app_real_role() in ('admin', 'sales')) with check (public.app_real_role() in ('admin', 'sales'));
grant select, insert, update, delete on public.order_lines to authenticated;

drop policy if exists "order prices: admin and sales" on public.order_prices;
create policy "order prices: admin and sales" on public.order_prices for all to authenticated
  using (public.app_real_role() in ('admin', 'sales')) with check (public.app_real_role() in ('admin', 'sales'));
grant select, insert, update, delete on public.order_prices to authenticated;

drop policy if exists "stock moves: read" on public.stock_moves;
create policy "stock moves: read" on public.stock_moves for select to authenticated using (public.app_role() in ('admin', 'viewer'));
grant select on public.stock_moves to authenticated;

-- A line that was already received / delivered keeps its item and cannot go below what was done
create or replace function public.order_line_guard()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'UPDATE' then
    if current_setting('app.order_move', true) is distinct from 'on' then new.done_qty := old.done_qty; end if;   -- only order_move() changes it
    if old.done_qty > 0 and new.stock_id <> old.stock_id then raise exception 'This line was already received / delivered: its item cannot change.'; end if;
    if new.qty < old.done_qty then raise exception 'Quantity cannot be less than what was already received / delivered (%).', old.done_qty; end if;
  elsif tg_op = 'DELETE' then
    if old.done_qty > 0 and current_setting('app.order_move', true) is distinct from 'on' then
      raise exception 'This line was already received / delivered and cannot be removed.';
    end if;
    return old;
  else
    new.done_qty := 0;
  end if;
  return new;
end;
$$;
drop trigger if exists order_lines_guard on public.order_lines;
create trigger order_lines_guard before insert or update or delete on public.order_lines for each row execute function public.order_line_guard();

create or replace function public.order_touch()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now(); new.updated_by := coalesce(auth.uid(), new.updated_by);
  new.created_by := old.created_by; new.created_at := old.created_at; new.kind := old.kind;
  return new;
end;
$$;
drop trigger if exists orders_touch on public.orders;
create trigger orders_touch before update on public.orders for each row execute function public.order_touch();

-- ---------- receive (buy) / deliver (sell) ----------
-- p_lines: [{"line": "<order_lines.id>", "qty": 5}, ...]. Changes stock, logs stock_moves, updates the order status.
create or replace function public.order_move(p_order uuid, p_lines jsonb, p_note text default '')
returns text
language plpgsql
security definer
set search_path = public
as $$
declare o public.orders; l public.order_lines; it record; q int; s public.stock_items; left_ int;
begin
  if public.app_real_role() not in ('admin', 'sales') then raise exception 'Only admin and sales can receive or deliver.'; end if;
  select * into o from public.orders where id = p_order for update;
  if o.id is null then raise exception 'Order not found.'; end if;
  if o.status in ('draft', 'cancelled') then raise exception 'Confirm the order first (it is %).', o.status; end if;
  perform set_config('app.order_move', 'on', true);
  for it in select * from jsonb_to_recordset(p_lines) as x(line uuid, qty int) loop
    q := coalesce(it.qty, 0);
    if q = 0 then continue; end if;
    select * into l from public.order_lines where id = it.line and order_id = o.id for update;
    if l.id is null then raise exception 'Line not on this order.'; end if;
    if q < 0 or q > l.qty - l.done_qty then raise exception 'Quantity for a line must be between 1 and %.', l.qty - l.done_qty; end if;
    select * into s from public.stock_items where id = l.stock_id for update;
    if o.kind = 'sell' and s.qty < q then raise exception 'Not enough stock of "%": % in stock, % needed.', s.name, s.qty, q; end if;
    update public.stock_items set qty = qty + case when o.kind = 'buy' then q else -q end where id = s.id returning qty into left_;
    insert into public.stock_moves (stock_id, change, qty_after, reason, order_id, note)
    values (s.id, case when o.kind = 'buy' then q else -q end, left_, case when o.kind = 'buy' then 'received' else 'delivered' end, o.id, left(coalesce(p_note, ''), 300));
    update public.order_lines set done_qty = done_qty + q where id = l.id;
  end loop;
  if not exists (select 1 from public.order_lines where order_id = o.id and done_qty < qty) then
    update public.orders set status = case when o.kind = 'buy' then 'received' else 'delivered' end where id = o.id and status in ('ordered', 'confirmed', 'partial');
  else
    update public.orders set status = 'partial' where id = o.id and status in ('ordered', 'confirmed');
  end if;
  return (select status from public.orders where id = o.id);
end;
$$;
revoke all on function public.order_move(uuid, jsonb, text) from public, anon;
grant execute on function public.order_move(uuid, jsonb, text) to authenticated;

-- ---------- stock history for edits on the Stocks page ----------
create or replace function public.stock_item_moves()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_setting('app.order_move', true) = 'on' then return new; end if;   -- order_move() logs its own
  if tg_op = 'INSERT' and new.qty <> 0 then
    insert into public.stock_moves (stock_id, change, qty_after, reason, created_by) values (new.id, new.qty, new.qty, 'added', auth.uid());
  elsif tg_op = 'UPDATE' and new.qty is distinct from old.qty then
    insert into public.stock_moves (stock_id, change, qty_after, reason, created_by) values (new.id, new.qty - old.qty, new.qty, 'manual', auth.uid());
  end if;
  return new;
end;
$$;
revoke all on function public.stock_item_moves() from public, anon, authenticated;
drop trigger if exists stock_items_moves on public.stock_items;
create trigger stock_items_moves after insert or update of qty on public.stock_items for each row execute function public.stock_item_moves();

notify pgrst, 'reload schema';
