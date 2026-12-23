-- Booking flow, from request to payout (Booking Terms 3-5, Partner Terms 6-8).
--
--   request -> partner accepts within 48 h -> invoice -> payment -> confirmed
--           -> completed -> monthly payout statement
--   with: declined, expired, change of date / guests, cancellation and refund, no-show.
--
-- Status changes happen only in the functions below, never by editing a row from the
-- browser. Every message (email / Telegram) is first written to booking_events and then
-- sent by the "booking-worker" Edge Function, so a message that failed stays visible.
--
-- SAFETY: booking_settings.mode starts as 'test'. While it is 'test', every booking is a
-- test booking: partners do not see it, and every email goes to our own address only.

create schema if not exists booking;             -- internal helpers, not reachable from the browser
revoke all on schema booking from public;

-- ===================== Settings =====================
create table public.booking_settings (
  id                  int primary key default 1 check (id = 1),
  mode                text not null default 'test' check (mode in ('test', 'live')),
  team_email          text not null default 'info@aphelionexpeditions.com',
  reply_hours         int not null default 48 check (reply_hours between 1 and 240),      -- Partner Terms 6
  pay_days            int not null default 7 check (pay_days between 1 and 60),           -- how long an accepted date is held
  deposit_percent     int not null default 30 check (deposit_percent between 1 and 100),  -- Booking Terms 3.3 (1)
  balance_days        int not null default 45 check (balance_days between 0 and 365),     -- Booking Terms 3.3 (1)
  notice_days         int not null default 3 check (notice_days between 0 and 365),       -- when the tour has no own limit
  standard_commission numeric not null default 0.18 check (standard_commission between 0 and 1), -- Partner Terms 5
  founding_commission numeric not null default 0.15 check (founding_commission between 0 and 1), -- Partner Terms, Appendix A
  issuer_name         text,
  issuer_address      text,
  registration_no     text,
  bank_details        text
);
insert into public.booking_settings default values;

-- ===================== Tables =====================
alter table public.tours add column if not exists min_notice_days int check (min_notice_days between 0 and 365);

-- Our own test partner account may see test bookings; real partners never do.
alter table public.partners add column if not exists sees_test_bookings boolean not null default false;

alter table public.bookings
  add column agency_id        uuid references auth.users(id) on delete set null,
  add column partner_id       uuid,
  add column is_test          boolean not null default true,
  add column trip_ref         text,
  add column children         int not null default 0,
  add column start_time       text,
  add column meeting_point    text,
  add column unit_price       numeric,
  add column child_unit_price numeric,
  add column total_amount     numeric not null default 0,
  add column commission_rate  numeric not null default 0,
  add column partner_due_at   timestamptz,
  add column partner_replied_at timestamptz,
  add column partner_note     text,
  add column payment_due_on   date,
  add column balance_due_on   date,
  add column paid_amount      numeric not null default 0,
  add column fee_amount       numeric not null default 0,   -- kept after a cancellation or fewer guests
  add column refund_due       numeric not null default 0,
  add column refunded_amount  numeric not null default 0,
  add column guest_info       text,
  add column confirmed_at     timestamptz,
  add column cancelled_at     timestamptz,
  add column cancelled_by     text check (cancelled_by in ('agency', 'partner', 'weather', 'aphelion', 'unpaid')),
  add column cancel_reason    text,
  add column change_from      jsonb,                        -- old values while the partner checks a change
  add column notices          jsonb not null default '{}',  -- reminders already sent
  add column payout_id        bigint,
  add constraint bookings_status_check check (status in
    ('pending', 'accepted', 'confirmed', 'completed', 'no_show', 'declined', 'expired', 'cancelled'));

create table public.booking_invoices (
  id          bigint generated always as identity primary key,
  number      text unique,
  kind        text not null check (kind in ('first', 'balance')),
  is_test     boolean not null,
  agency_id   uuid references auth.users(id) on delete set null,
  company     text,
  email       text not null,
  trip_ref    text,
  amount      numeric not null default 0,     -- to pay now
  full_amount numeric not null default 0,     -- everything still open, if the agency prefers one transfer
  paid_amount numeric not null default 0,
  due_on      date not null,
  status      text not null default 'open' check (status in ('open', 'paid', 'void')),
  created_at  timestamptz not null default now()
);
create table public.booking_invoice_items (
  invoice_id  bigint not null references public.booking_invoices(id) on delete cascade,
  booking_id  bigint not null references public.bookings(id) on delete cascade,
  amount      numeric not null,
  full_amount numeric not null,
  paid_amount numeric not null default 0,
  primary key (invoice_id, booking_id)
);
create table public.booking_payments (        -- money in (+) and refunds (-)
  id          bigint generated always as identity primary key,
  booking_id  bigint not null references public.bookings(id) on delete cascade,
  invoice_id  bigint references public.booking_invoices(id) on delete set null,
  amount      numeric not null check (amount <> 0),
  paid_on     date not null,
  note        text,
  created_at  timestamptz not null default now()
);
create table public.booking_payouts (         -- monthly statement per partner
  id          bigint generated always as identity primary key,
  partner_id  uuid not null,
  is_test     boolean not null,
  month       date not null,
  gross       numeric not null,
  commission  numeric not null,
  amount      numeric not null,
  lines       jsonb not null,
  due_on      date not null,
  status      text not null default 'open' check (status in ('open', 'paid')),
  paid_on     date,
  notices     jsonb not null default '{}',
  created_at  timestamptz not null default now(),
  unique (partner_id, month, is_test)
);
alter table public.bookings add constraint bookings_payout_id_fkey
  foreign key (payout_id) references public.booking_payouts(id) on delete set null;
create table public.partner_bank_accounts (   -- separate table: partner profile changes are posted to Telegram, this must not be
  partner_id  uuid primary key references public.partners(id) on delete cascade,
  details     text not null check (char_length(details) between 5 and 1000),
  updated_at  timestamptz not null default now()
);
create table public.booking_events (          -- history + outbox: one row = one message
  id          bigint generated always as identity primary key,
  booking_id  bigint references public.bookings(id) on delete cascade,
  invoice_id  bigint references public.booking_invoices(id) on delete cascade,
  payout_id   bigint references public.booking_payouts(id) on delete cascade,
  kind        text not null,
  audience    text not null check (audience in ('agency', 'partner', 'team')),
  data        jsonb not null default '{}',
  status      text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed')),
  attempts    int not null default 0,
  next_try_at timestamptz not null default now(),
  sent_to     text,
  sent_at     timestamptz,
  error       text,
  created_at  timestamptz not null default now()
);
create index booking_events_queue on public.booking_events (next_try_at) where status <> 'sent';
create index booking_events_booking on public.booking_events (booking_id);
create index bookings_partner on public.bookings (partner_id);
create index bookings_agency on public.bookings (agency_id);

alter table public.booking_settings      enable row level security;
alter table public.booking_invoices      enable row level security;
alter table public.booking_invoice_items enable row level security;
alter table public.booking_payments      enable row level security;
alter table public.booking_payouts       enable row level security;
alter table public.booking_events        enable row level security;
alter table public.partner_bank_accounts enable row level security;

-- The admin reads everything; changes go through the functions. Agencies and partners
-- read their own bookings only through my_bookings() / partner_bookings().
revoke all on public.booking_settings, public.booking_invoices, public.booking_invoice_items, public.booking_payments,
  public.booking_payouts, public.booking_events, public.partner_bank_accounts from anon, authenticated;
grant select, update on public.booking_settings to authenticated;
grant select on public.booking_invoices, public.booking_invoice_items, public.booking_payments, public.booking_payouts,
  public.booking_events to authenticated;
grant select, insert, update on public.partner_bank_accounts to authenticated;
create policy "admin reads settings"  on public.booking_settings      for select to authenticated using (is_admin());
create policy "admin edits settings"  on public.booking_settings      for update to authenticated using (is_admin()) with check (is_admin());
create policy "admin reads invoices"  on public.booking_invoices      for select to authenticated using (is_admin());
create policy "admin reads items"     on public.booking_invoice_items for select to authenticated using (is_admin());
create policy "admin reads payments"  on public.booking_payments      for select to authenticated using (is_admin());
create policy "admin reads payouts"   on public.booking_payouts       for select to authenticated using (is_admin());
create policy "admin reads events"    on public.booking_events        for select to authenticated using (is_admin());
create policy "bank: own or admin reads" on public.partner_bank_accounts for select to authenticated using (partner_id = auth.uid() or is_admin());
create policy "bank: partner adds own"   on public.partner_bank_accounts for insert to authenticated with check (partner_id = auth.uid());
create policy "bank: partner edits own"  on public.partner_bank_accounts for update to authenticated using (partner_id = auth.uid()) with check (partner_id = auth.uid());

-- Requests: only approved agencies (and the admin, for tests). The trigger below fills in
-- prices and contact data itself, whatever the browser sent.
drop policy if exists "bookings: anyone can send a request" on public.bookings;
create policy "bookings: approved agencies send requests" on public.bookings
  for insert to authenticated with check (status = 'pending' and (is_admin() or is_approved_agency()));
-- Status and money are changed only by the functions below.
drop policy if exists "bookings: only admin can update" on public.bookings;
revoke insert, update on public.bookings from anon;
revoke update on public.bookings from authenticated;

-- The old messages for bookings are replaced by booking_events.
drop trigger if exists "new-booking" on public.bookings;
drop trigger if exists zz_notify_activity on public.bookings;

-- ===================== Helpers =====================
-- "Now", which the tests can move forward.
create function booking.now() returns timestamptz language sql stable as $$
  select coalesce(nullif(current_setting('booking.now', true), '')::timestamptz, pg_catalog.now()) $$;
create function booking.today() returns date language sql stable as $$
  select (booking.now() at time zone 'Asia/Tokyo')::date $$;
create function booking.settings() returns public.booking_settings language sql stable as $$
  select * from public.booking_settings where id = 1 $$;
create function booking.is_time(t text) returns boolean language sql immutable as $$
  select coalesce(t ~ '^([01]?\d|2[0-3]):[0-5]\d$', false) $$;
-- Start of the experience, Japan time (09:00 while the time is not known yet).
create function booking.start_at(d date, t text) returns timestamptz language sql stable as $$
  select (d + case when booking.is_time(t) then t::time else time '09:00' end) at time zone 'Asia/Tokyo' $$;
create function booking.guests(b public.bookings) returns int language sql immutable as $$
  select b.travelers::int $$;
create function booking.price(adult numeric, child numeric, guests int, children int) returns numeric language sql immutable as $$
  select adult * (guests - children) + child * children $$;
-- Our commission for a partner: 15% for Founding Partners during 24 months, otherwise the standard rate.
create function booking.commission(p uuid) returns numeric language sql stable as $$
  select case when p is null then 0
    when exists (select 1 from public.partners x where x.id = p and x.founding_partner
                 and booking.today() < coalesce(x.founding_since, booking.today()) + interval '24 months')
      then least(s.founding_commission, s.standard_commission)
    else s.standard_commission end
  from public.booking_settings s $$;
-- What the partner gets for a booking in its present state.
create function booking.partner_amount(b public.bookings) returns numeric language sql immutable as $$
  select case when b.partner_id is null then 0 else round(
    (b.fee_amount + case when b.status in ('cancelled', 'declined', 'expired') then 0 else b.total_amount end)
    * (1 - b.commission_rate)) end $$;

-- Money we hold for the present price: received, minus refunds and minus what was kept as a fee.
create function booking.net_paid(b public.bookings) returns numeric language sql immutable as $$
  select b.paid_amount - b.refunded_amount - b.refund_due - b.fee_amount $$;
create function booking.pay_state(b public.bookings) returns text language sql immutable as $$
  select case when b.refund_due > 0 then 'refund_due' when b.paid_amount <= 0 then 'unpaid'
    when booking.net_paid(b) >= b.total_amount then 'paid' else 'deposit' end $$;

create function booking.emit(p_booking bigint, p_kind text, p_to text[], p_data jsonb default '{}',
                             p_invoice bigint default null, p_payout bigint default null) returns void
language sql as $$
  insert into public.booking_events (booking_id, invoice_id, payout_id, kind, audience, data)
  select p_booking, p_invoice, p_payout, p_kind, a, coalesce(p_data, '{}') from unnest(p_to) a $$;

-- One trip = one lock, so two partners answering at the same moment cannot both think
-- the other answer is still missing. Then the booking row itself.
create function booking.lock(p_id bigint) returns public.bookings language plpgsql as $$
declare b public.bookings; k text;
begin
  select coalesce(trip_ref || ':' || email, 'b' || id) into k from public.bookings where id = p_id;
  if k is null then raise exception 'Booking not found.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(k, 0));
  select * into b from public.bookings where id = p_id for update;
  if not found then raise exception 'Booking not found.'; end if;
  return b;
end $$;

-- ===================== New request =====================
create function booking.before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare t public.tours; a public.agencies; o jsonb; n int; notice int; s public.booking_settings := booking.settings();
begin
  select * into t from public.tours where id = new.tour_id and status = 'approved' and not awaiting_partner;
  if not found then raise exception 'This experience is not available for booking.'; end if;

  select * into a from public.agencies where id = auth.uid() and status = 'approved';
  if found then
    if t.partner_id = a.id then raise exception 'This is your own experience.'; end if;
    new.agency_id := a.id; new.company := a.company_name; new.email := coalesce(a.email, new.email);
  else
    new.agency_id := null;                                -- test request made by the admin
  end if;
  if coalesce(new.email, '') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Please enter a valid email.'; end if;

  -- date
  notice := coalesce(t.min_notice_days, s.notice_days);
  if new.requested_date is null then raise exception 'Please choose a date.'; end if;
  if new.requested_date < booking.today() + notice then
    raise exception 'Please book at least % days ahead (earliest date: %).', notice, booking.today() + notice;
  end if;
  if new.requested_date > booking.today() + 730 then raise exception 'Please choose a date within the next two years.'; end if;

  -- guests
  if coalesce(new.travelers, '') !~ '^\d{1,3}$' or new.travelers::int < 1 then raise exception 'Please enter the number of guests.'; end if;
  n := new.travelers::int; new.travelers := n::text;
  new.children := coalesce(new.children, 0);
  if new.children < 0 or new.children > n then raise exception 'Please check the number of children.'; end if;
  if t.max_travelers is not null and n > t.max_travelers then raise exception 'This experience takes up to % guests.', t.max_travelers; end if;
  if t.min_travelers is not null and n < t.min_travelers then raise exception 'This experience needs at least % guests.', t.min_travelers; end if;

  -- price, from the listing and never from the browser
  if jsonb_array_length(coalesce(t.options, '[]')) > 0 then
    select x into o from jsonb_array_elements(t.options) x where x->>'name' = new.option_name limit 1;
    if o is null then raise exception 'Please choose an option.'; end if;
    new.unit_price := (o->>'price')::numeric;
    new.child_unit_price := coalesce((o->>'child_price')::numeric, new.unit_price);
  else
    new.option_name := null;
    new.unit_price := t.price;
    new.child_unit_price := coalesce(t.child_price, t.price);
  end if;
  new.unit_price := round(new.unit_price); new.child_unit_price := round(new.child_unit_price);
  if coalesce(new.unit_price, 0) <= 0 then raise exception 'This experience has no price yet.'; end if;
  new.total_amount := booking.price(new.unit_price, new.child_unit_price, n, new.children);
  new.charge_amount := new.total_amount;
  new.tour_name := btrim(t.title) || coalesce(' — ' || new.option_name, '');

  -- start time: fixed by the listing, or the agency's wish
  new.start_time := case when booking.is_time(t.start_time) then t.start_time
    when booking.is_time(t.day_program->0->>'time') then t.day_program->0->>'time'
    when booking.is_time(new.start_time) then new.start_time end;
  new.meeting_point := nullif(btrim(coalesce(t.meeting_point, '')), '');
  new.details := left(new.details, 2000);
  if coalesce(new.trip_ref, '') !~ '^T-[A-Z0-9]{4,10}$' then new.trip_ref := null; end if;

  new.partner_id := t.partner_id;
  new.commission_rate := booking.commission(t.partner_id);
  new.is_test := s.mode <> 'live' or new.agency_id is null;
  new.partner_due_at := booking.now() + make_interval(hours => s.reply_hours);
  new.created_at := booking.now();

  -- everything else starts empty
  new.status := 'pending'; new.payment_status := 'unpaid'; new.payment_link_url := null; new.square_order_id := null;
  new.partner_replied_at := null; new.partner_note := null; new.payment_due_on := null; new.balance_due_on := null;
  new.paid_amount := 0; new.fee_amount := 0; new.refund_due := 0; new.refunded_amount := 0; new.guest_info := null;
  new.confirmed_at := null; new.cancelled_at := null; new.cancelled_by := null; new.cancel_reason := null;
  new.change_from := null; new.notices := '{}'; new.payout_id := null;
  return new;
end $$;
create trigger aa_booking_before_insert before insert on public.bookings
  for each row execute function booking.before_insert();

create function booking.after_insert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- a trip of several experiences is one message for the agency and for us, one per partner
  insert into public.booking_events (booking_id, kind, audience)
  select min(id), 'request', a from new_rows, unnest(array['agency', 'team']) a
   group by coalesce(trip_ref, 'b' || id), a order by a desc;
  insert into public.booking_events (booking_id, kind, audience)
  select id, 'request', 'partner' from new_rows where partner_id is not null;
  return null;
end $$;
create trigger booking_after_insert after insert on public.bookings
  referencing new table as new_rows for each statement execute function booking.after_insert();

-- ===================== Invoices =====================
create function booking.make_invoice(p_kind text, p_ids bigint[]) returns bigint language plpgsql as $$
declare inv bigint; b public.bookings; s public.booking_settings := booking.settings(); due date; now_amount numeric; deposit boolean;
begin
  select * into b from public.bookings where id = p_ids[1];
  insert into public.booking_invoices (kind, is_test, agency_id, company, email, trip_ref, due_on)
  values (p_kind, b.is_test, b.agency_id, b.company, b.email, b.trip_ref, booking.today()) returning id into inv;
  for b in select * from public.bookings where id = any (p_ids) order by requested_date, id loop
    if p_kind = 'first' then
      -- more than 45 days ahead: 30% now, the rest 45 days before; otherwise everything now (Booking Terms 3.3)
      deposit := b.requested_date - booking.today() > s.balance_days;
      now_amount := case when deposit then ceil(b.total_amount * s.deposit_percent / 100) else b.total_amount end;
      due := greatest(booking.today(), least(coalesce(due, 'infinity'::date), booking.today() + s.pay_days, b.requested_date - 1));
      update public.bookings set balance_due_on = case when deposit then requested_date - s.balance_days end where id = b.id;
    else
      now_amount := b.total_amount - booking.net_paid(b);
      due := greatest(booking.today(), least(coalesce(due, 'infinity'::date),
        greatest(coalesce(b.balance_due_on, booking.today()), booking.today() + 3), b.requested_date - 1));
    end if;
    insert into public.booking_invoice_items (invoice_id, booking_id, amount, full_amount)
    values (inv, b.id, now_amount, b.total_amount - booking.net_paid(b));
  end loop;
  update public.booking_invoices i set due_on = due,
    number = case when i.is_test then 'TEST-' else 'AEX-INV-' end || lpad(i.id::text, 4, '0'),
    amount = x.a, full_amount = x.f
    from (select sum(amount) a, sum(full_amount) f from public.booking_invoice_items where invoice_id = inv) x where i.id = inv;
  if p_kind = 'first' then update public.bookings set payment_due_on = due where id = any (p_ids); end if;
  perform booking.emit(p_ids[1], 'invoice', array['agency'], jsonb_build_object('kind', p_kind), inv);
  return inv;
end $$;

-- When every partner of the trip has answered: one invoice for all accepted experiences.
create function booking.trip_ready(b public.bookings) returns void language plpgsql as $$
declare ids bigint[];
begin
  if exists (select 1 from public.bookings x where x.status = 'pending' and x.change_from is null
             and x.trip_ref = b.trip_ref and x.email = b.email) then return; end if;
  select array_agg(x.id order by x.requested_date, x.id) into ids from public.bookings x
   where x.status = 'accepted' and (x.id = b.id or (x.trip_ref = b.trip_ref and x.email = b.email))
     and not exists (select 1 from public.booking_invoice_items i join public.booking_invoices v on v.id = i.invoice_id
                     where i.booking_id = x.id and v.status <> 'void');
  if ids is not null then perform booking.make_invoice('first', ids); end if;
end $$;

-- A booking was cancelled or its price changed: take it out of unpaid invoices.
create function booking.fix_open_invoices(p_booking bigint, p_drop boolean) returns void language plpgsql as $$
declare i record; b public.bookings; left_open numeric;
begin
  select * into b from public.bookings where id = p_booking;
  for i in select it.*, v.kind from public.booking_invoice_items it join public.booking_invoices v on v.id = it.invoice_id
            where it.booking_id = p_booking and v.status = 'open' loop
    if p_drop then
      if i.paid_amount > 0 then
        update public.booking_invoice_items set amount = paid_amount, full_amount = paid_amount
         where invoice_id = i.invoice_id and booking_id = p_booking;
      else
        delete from public.booking_invoice_items where invoice_id = i.invoice_id and booking_id = p_booking;
      end if;
    else
      left_open := greatest(0, b.total_amount - booking.net_paid(b)) + i.paid_amount;
      update public.booking_invoice_items set full_amount = left_open,
        amount = case when i.kind = 'first' and b.balance_due_on is not null and i.amount < i.full_amount
                      then least(left_open, ceil(b.total_amount * (select deposit_percent from public.booking_settings) / 100))
                      else left_open end
       where invoice_id = i.invoice_id and booking_id = p_booking;
    end if;
    update public.booking_invoices v set
      amount = coalesce(x.a, 0), full_amount = coalesce(x.f, 0),
      status = case when x.a is null then 'void' when x.p >= x.a then 'paid' else 'open' end
      from (select sum(amount) a, sum(full_amount) f, sum(paid_amount) p from public.booking_invoice_items where invoice_id = i.invoice_id) x
     where v.id = i.invoice_id;
  end loop;
end $$;

-- ===================== Partner answers =====================
create function public.booking_reply(p_id bigint, p_accept boolean, p_start_time text default null,
                                     p_meeting_point text default null, p_note text default null) returns text
language plpgsql security definer set search_path = public as $$
declare b public.bookings; old jsonb; st text; mp text;
begin
  b := booking.lock(p_id);
  if not (is_admin() or (b.partner_id = auth.uid() and (not b.is_test or booking.sees_test(auth.uid())))) then raise exception 'Booking not found.'; end if;
  if b.status <> 'pending' then raise exception 'This request is already %.', b.status; end if;
  if b.partner_due_at <= booking.now() and not is_admin() then raise exception 'The time to answer this request has ended.'; end if;
  old := b.change_from;

  if not p_accept then
    if old is not null then return booking.undo_change(b, 'change_declined', p_note); end if;
    update public.bookings set status = 'declined', partner_replied_at = booking.now(), partner_note = left(p_note, 1000) where id = p_id returning * into b;
    perform booking.emit(p_id, 'declined', array['agency', 'team']);
    perform booking.trip_ready(b);
    return 'declined';
  end if;

  st := coalesce(case when booking.is_time(btrim(p_start_time)) then btrim(p_start_time) end, b.start_time);
  mp := coalesce(nullif(btrim(p_meeting_point), ''), b.meeting_point);
  if st is null then raise exception 'Please enter the start time.'; end if;
  if mp is null then raise exception 'Please enter the meeting point.'; end if;
  update public.bookings set status = 'accepted', start_time = st, meeting_point = left(mp, 500), change_from = null,
    partner_replied_at = booking.now(), partner_note = left(p_note, 1000) where id = p_id returning * into b;

  if old is not null then
    return booking.apply_change(b, old);
  end if;
  perform booking.emit(p_id, 'accepted', array['team']);
  perform booking.trip_ready(b);
  return 'accepted';
end $$;

create function booking.sees_test(p uuid) returns boolean language sql stable as $$
  select coalesce((select sees_test_bookings from public.partners where id = p), false) $$;

-- The partner refused a change (or did not answer): the booking stays as it was.
create function booking.undo_change(b public.bookings, p_kind text, p_note text) returns text language plpgsql as $$
declare o jsonb := b.change_from;
begin
  update public.bookings set status = o->>'status', requested_date = (o->>'requested_date')::date, start_time = o->>'start_time',
    travelers = o->>'travelers', children = (o->>'children')::int, total_amount = (o->>'total_amount')::numeric,
    charge_amount = (o->>'total_amount')::numeric, change_from = null, partner_replied_at = booking.now(), partner_note = left(p_note, 1000)
   where id = b.id;
  perform booking.emit(b.id, p_kind, case when p_kind = 'change_expired' then array['agency', 'partner', 'team'] else array['agency', 'team'] end,
    jsonb_build_object('wanted', jsonb_build_object('requested_date', b.requested_date, 'start_time', b.start_time, 'travelers', b.travelers)));
  return p_kind;
end $$;

-- The partner accepted a change of a booking that already had a status.
create function booking.apply_change(b public.bookings, o jsonb) returns text language plpgsql as $$
declare s public.booking_settings := booking.settings();
begin
  if o->>'status' = 'confirmed' then
    update public.bookings x set status = 'confirmed', notices = '{}',
      refund_due = refund_due + greatest(0, booking.net_paid(x) - total_amount),
      balance_due_on = case when total_amount > booking.net_paid(x) then greatest(booking.today(), requested_date - s.balance_days) end
     where id = b.id returning * into b;
    update public.bookings x set payment_status = booking.pay_state(x) where id = b.id;
    perform booking.fix_open_invoices(b.id, false);
    perform booking.emit(b.id, 'changed', array['agency', 'partner', 'team'], jsonb_build_object('was', o));
    return 'confirmed';
  end if;
  -- nothing paid yet: the old invoice no longer fits, send a new one
  perform booking.fix_open_invoices(b.id, b.paid_amount = 0);
  perform booking.emit(b.id, 'changed', array['team'], jsonb_build_object('was', o));
  perform booking.trip_ready(b);
  return 'accepted';
end $$;

-- ===================== Payment =====================
create function public.booking_record_payment(p_invoice bigint, p_amount numeric, p_paid_on date default null,
                                              p_accept_short boolean default false, p_note text default null) returns text
language plpgsql security definer set search_path = public as $$
declare v public.booking_invoices; it record; b public.bookings; rest numeric := round(p_amount); part numeric; ids bigint[]; done int := 0; day date := coalesce(p_paid_on, booking.today());
begin
  if not is_admin() then raise exception 'not allowed'; end if;
  if rest is null or rest <= 0 then raise exception 'Please enter the amount received.'; end if;
  -- lock the trip first (same order as everywhere else), then the invoice
  select array_agg(booking_id order by booking_id) into ids from public.booking_invoice_items where invoice_id = p_invoice;
  if ids is null then raise exception 'Invoice not found.'; end if;
  perform booking.lock(x) from unnest(ids) x;
  select * into v from public.booking_invoices where id = p_invoice for update;
  if v.status <> 'open' then raise exception 'This invoice is already %.', v.status; end if;
  if rest > v.full_amount - v.paid_amount then
    raise exception 'The invoice is only ¥% in total (¥% already received). Please check the amount.', v.full_amount, v.paid_amount;
  end if;
  if p_accept_short and v.amount - v.paid_amount - rest > greatest(5000, v.amount * 0.1) then
    raise exception 'Too much is missing to accept it as a bank fee. Please record it as a part payment.';
  end if;

  -- first what is due now for each experience, then the rest of the price
  for it in select 1 as pass, i.* from public.booking_invoice_items i where i.invoice_id = p_invoice
            union all select 2, i.* from public.booking_invoice_items i where i.invoice_id = p_invoice order by 1, booking_id loop
    select least(rest, case when it.pass = 1 then i.amount else i.full_amount end - i.paid_amount) into part
      from public.booking_invoice_items i where i.invoice_id = p_invoice and i.booking_id = it.booking_id;
    if part > 0 then
      rest := rest - part;
      update public.booking_invoice_items set paid_amount = paid_amount + part where invoice_id = p_invoice and booking_id = it.booking_id;
      insert into public.booking_payments (booking_id, invoice_id, amount, paid_on, note) values (it.booking_id, p_invoice, part, day, left(p_note, 500));
      update public.bookings set paid_amount = paid_amount + part where id = it.booking_id;
    end if;
  end loop;

  update public.booking_invoices set paid_amount = paid_amount + round(p_amount) where id = p_invoice returning * into v;
  if v.paid_amount >= v.amount or p_accept_short then
    update public.booking_invoices set status = 'paid' where id = p_invoice;
  end if;

  -- 🟢 money first, then the confirmations it unlocked
  perform booking.emit(ids[1], 'payment', array['team'], jsonb_build_object('amount', round(p_amount), 'short', greatest(0, v.amount - v.paid_amount), 'accepted', v.paid_amount >= v.amount or p_accept_short), p_invoice);
  for it in select i.* from public.booking_invoice_items i where i.invoice_id = p_invoice order by booking_id loop
    select * into b from public.bookings where id = it.booking_id;
    update public.bookings x set payment_status = booking.pay_state(x),
      balance_due_on = case when booking.net_paid(x) >= total_amount or (p_accept_short and v.kind = 'balance') then null else balance_due_on end
     where id = b.id;
    -- a transfer that arrived a little short (bank fees) can be accepted: the difference goes to the next invoice (Booking Terms 3.4)
    if b.status = 'accepted' and (it.paid_amount >= it.amount or p_accept_short) then
      update public.bookings set status = 'confirmed', confirmed_at = booking.now() where id = b.id;
      perform booking.emit(b.id, 'confirmed', case when b.partner_id is null then array['agency'] else array['agency', 'partner'] end);
      done := done + 1;
    end if;
  end loop;
  if done = 0 then perform booking.emit(ids[1], 'payment', array['agency'], jsonb_build_object('amount', round(p_amount)), p_invoice); end if;
  return done || ' confirmed';
end $$;

-- ===================== Cancellation, fewer guests, no-show =====================
-- Share of the price that is refunded when the agency cancels now.
create function booking.refund_share(b public.bookings) returns numeric language plpgsql stable as $$
declare h numeric;
begin
  -- while a new date is being checked, the agreed date still counts
  h := extract(epoch from booking.start_at(coalesce((b.change_from->>'requested_date')::date, b.requested_date),
        case when b.change_from is null then b.start_time else b.change_from->>'start_time' end) - booking.now()) / 3600;
  return case coalesce(b.cancellation_policy, 'standard')
    when 'flexible'       then case when h >= 24 then 1 else 0 end
    when 'strict'         then case when h >= 168 then 1 when h >= 24 then 0.5 else 0 end
    when 'non_refundable' then 0
    else case when h > 72 then 1 when h >= 24 then 0.5 else 0 end end;
end $$;

create function booking.agreed_total(b public.bookings) returns numeric language sql immutable as $$
  select coalesce((b.change_from->>'total_amount')::numeric, b.total_amount) $$;

create function booking.quote(b public.bookings, p_by text) returns jsonb language plpgsql stable as $$
declare share numeric; fee numeric; committed boolean; held numeric := b.paid_amount - b.refunded_amount - b.fee_amount;
begin
  committed := coalesce(b.change_from->>'status', b.status) = 'confirmed';
  share := case when not committed or p_by in ('partner', 'weather', 'aphelion') then 1 else booking.refund_share(b) end;
  -- never keep more than was paid, never refund more than was paid
  fee := least(round(booking.agreed_total(b) * (1 - share)), greatest(0, held));
  return jsonb_build_object('share', share, 'fee', fee, 'refund', greatest(0, held - fee),
    'partner', case when b.partner_id is null then 0 else round((b.fee_amount + fee) * (1 - b.commission_rate)) end);
end $$;

create function booking.who(b public.bookings) returns text language sql stable as $$
  select case when is_admin() then 'admin'
    when b.agency_id = auth.uid() then 'agency'
    when b.partner_id = auth.uid() and (not b.is_test or booking.sees_test(auth.uid())) then 'partner' end $$;

create function public.booking_cancel_quote(p_id bigint, p_by text default 'agency') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare b public.bookings; w text;
begin
  select * into b from public.bookings where id = p_id;
  w := booking.who(b);
  if w is null then raise exception 'Booking not found.'; end if;
  return booking.quote(b, case when w = 'admin' then p_by else w end);
end $$;

create function booking.do_cancel(b public.bookings, p_by text, p_reason text) returns jsonb language plpgsql as $$
declare q jsonb := booking.quote(b, p_by); told boolean;
begin
  if p_by not in ('agency', 'partner', 'weather', 'aphelion', 'unpaid') then raise exception 'Unknown reason.'; end if;
  told := b.partner_id is not null and p_by <> 'partner';
  update public.bookings set status = 'cancelled', cancelled_at = booking.now(), cancelled_by = p_by, cancel_reason = left(p_reason, 1000),
    requested_date = coalesce((change_from->>'requested_date')::date, requested_date), total_amount = booking.agreed_total(b), charge_amount = booking.agreed_total(b),
    travelers = coalesce(change_from->>'travelers', travelers), children = coalesce((change_from->>'children')::int, children),
    start_time = case when change_from is null then start_time else change_from->>'start_time' end, change_from = null,
    fee_amount = fee_amount + (q->>'fee')::numeric, refund_due = (q->>'refund')::numeric,
    payment_status = case when (q->>'refund')::numeric > 0 then 'refund_due' else payment_status end
   where id = b.id returning * into b;
  perform booking.fix_open_invoices(b.id, true);
  perform booking.emit(b.id, 'cancelled', case when told then array['agency', 'partner', 'team'] else array['agency', 'team'] end, q);
  perform booking.trip_ready(b);
  return q;
end $$;

create function public.booking_cancel(p_id bigint, p_by text default 'agency', p_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b public.bookings; w text;
begin
  b := booking.lock(p_id);
  w := booking.who(b);
  if w is null then raise exception 'Booking not found.'; end if;
  if b.status not in ('pending', 'accepted', 'confirmed') then raise exception 'This booking is already %.', b.status; end if;
  if w <> 'admin' and booking.start_at(b.requested_date, b.start_time) <= booking.now() then raise exception 'The experience has already started.'; end if;
  if w = 'partner' and b.status = 'pending' and b.change_from is null then raise exception 'Please decline the request instead.'; end if;
  return booking.do_cancel(b, case when w = 'admin' then p_by else w end, p_reason);
end $$;

-- New date, time or number of guests. Fewer guests = part cancellation, at once.
-- Anything else is a request: the partner has 48 hours, the old booking stays valid meanwhile.
create function public.booking_change(p_id bigint, p_date date default null, p_start_time text default null,
                                      p_guests int default null, p_children int default null) returns text
language plpgsql security definer set search_path = public as $$
declare b public.bookings; t public.tours; s public.booking_settings := booking.settings(); w text; d date; st text; n int; c int; new_total numeric; gone numeric; fee numeric; back numeric;
begin
  b := booking.lock(p_id);
  w := booking.who(b);
  if w is null or w = 'partner' then raise exception 'Booking not found.'; end if;
  if b.status not in ('accepted', 'confirmed') then raise exception 'A booking that is % cannot be changed.', b.status; end if;
  if booking.start_at(b.requested_date, b.start_time) <= booking.now() then raise exception 'The experience has already started.'; end if;
  select * into t from public.tours where id = b.tour_id;
  d := coalesce(p_date, b.requested_date);
  st := coalesce(nullif(btrim(p_start_time), ''), b.start_time);
  n := coalesce(p_guests, b.travelers::int);
  c := coalesce(p_children, least(b.children, n));
  if st is not null and not booking.is_time(st) then raise exception 'Please enter the time as 14:30.'; end if;
  if n < 1 or c < 0 or c > n then raise exception 'Please check the number of guests.'; end if;
  if t.max_travelers is not null and n > t.max_travelers then raise exception 'This experience takes up to % guests.', t.max_travelers; end if;
  if t.min_travelers is not null and n < t.min_travelers then raise exception 'This experience needs at least % guests.', t.min_travelers; end if;
  if d = b.requested_date and st is not distinct from b.start_time and n = b.travelers::int and c = b.children then raise exception 'Nothing has changed.'; end if;
  new_total := booking.price(b.unit_price, b.child_unit_price, n, c);

  if d = b.requested_date and st is not distinct from b.start_time and n <= b.travelers::int and c <= b.children and new_total <= b.total_amount
     and n - c <= b.travelers::int - b.children then
    gone := b.total_amount - new_total;
    fee := case when b.status = 'confirmed' then round(gone * (1 - booking.refund_share(b))) else 0 end;
    fee := least(fee, greatest(0, booking.net_paid(b)));
    -- money beyond the new price and the fee goes back
    back := greatest(0, booking.net_paid(b) - fee - new_total);
    update public.bookings set travelers = n::text, children = c, total_amount = new_total, charge_amount = new_total,
      fee_amount = fee_amount + fee, refund_due = refund_due + back where id = p_id;
    update public.bookings x set payment_status = booking.pay_state(x),
      balance_due_on = case when booking.net_paid(x) >= total_amount then null else balance_due_on end where id = p_id;
    perform booking.fix_open_invoices(p_id, false);
    perform booking.emit(p_id, 'fewer_guests', case when b.partner_id is null then array['agency', 'team'] else array['agency', 'partner', 'team'] end,
      jsonb_build_object('was', b.travelers::int, 'fee', fee, 'refund', back));
    return 'updated';
  end if;

  if n < b.travelers::int then raise exception 'Please change the number of guests first, then the date or time.'; end if;
  if d <> b.requested_date then
    if d < booking.today() + coalesce(t.min_notice_days, s.notice_days) then
      raise exception 'Please book at least % days ahead (earliest date: %).', coalesce(t.min_notice_days, s.notice_days), booking.today() + coalesce(t.min_notice_days, s.notice_days);
    end if;
  end if;
  update public.bookings set
    change_from = jsonb_build_object('status', b.status, 'requested_date', b.requested_date, 'start_time', b.start_time,
      'travelers', b.travelers, 'children', b.children, 'total_amount', b.total_amount),
    status = 'pending', requested_date = d, start_time = st, travelers = n::text, children = c, total_amount = new_total, charge_amount = new_total,
    -- never later than the start of the agreed booking
    partner_due_at = least(booking.now() + make_interval(hours => s.reply_hours), booking.start_at(b.requested_date, b.start_time)),
    notices = notices - 'partner_reminder'
   where id = p_id;
  perform booking.emit(p_id, 'change_request', case when b.partner_id is null then array['agency', 'team'] else array['agency', 'partner', 'team'] end);
  return 'waiting for partner';
end $$;

create function public.booking_no_show(p_id bigint) returns text
language plpgsql security definer set search_path = public as $$
declare b public.bookings;
begin
  b := booking.lock(p_id);
  if coalesce(booking.who(b), '') not in ('admin', 'partner') then raise exception 'Booking not found.'; end if;
  if b.status not in ('confirmed', 'completed') or b.payout_id is not null then raise exception 'This booking is already %.', b.status; end if;
  if booking.start_at(b.requested_date, b.start_time) > booking.now() then raise exception 'The experience has not started yet.'; end if;
  update public.bookings set status = 'no_show' where id = p_id;
  perform booking.emit(p_id, 'no_show', array['agency', 'team']);
  return 'no_show';
end $$;

-- Bad weather: the listed Plan B, same price, same booking (Partner Terms 8).
create function public.booking_plan_b(p_id bigint) returns text
language plpgsql security definer set search_path = public as $$
declare b public.bookings; plan text;
begin
  b := booking.lock(p_id);
  if coalesce(booking.who(b), '') not in ('admin', 'partner') then raise exception 'Booking not found.'; end if;
  if b.status <> 'confirmed' then raise exception 'Only a confirmed booking can switch to Plan B.'; end if;
  select nullif(btrim(plan_b), '') into plan from public.tours where id = b.tour_id;
  if plan is null then raise exception 'This experience has no Plan B. Please cancel because of the weather: the agency gets a full refund.'; end if;
  perform booking.emit(p_id, 'plan_b', case when b.partner_id is null then array['agency', 'team'] else array['agency', 'partner', 'team'] end);
  return 'plan_b';
end $$;

create function public.booking_refund_sent(p_id bigint, p_paid_on date default null) returns text
language plpgsql security definer set search_path = public as $$
declare b public.bookings;
begin
  if not is_admin() then raise exception 'not allowed'; end if;
  b := booking.lock(p_id);
  if b.refund_due <= 0 then raise exception 'Nothing to refund.'; end if;
  insert into public.booking_payments (booking_id, amount, paid_on, note) values (p_id, -b.refund_due, coalesce(p_paid_on, booking.today()), 'refund');
  update public.bookings set refunded_amount = refunded_amount + b.refund_due, refund_due = 0 where id = p_id;
  update public.bookings x set payment_status = case when status = 'cancelled' then 'refunded' else booking.pay_state(x) end where id = p_id;
  perform booking.emit(p_id, 'refund_sent', array['agency', 'team'], jsonb_build_object('amount', b.refund_due));
  return 'refunded';
end $$;

create function public.booking_guest_info(p_id bigint, p_text text) returns void
language plpgsql security definer set search_path = public as $$
declare b public.bookings;
begin
  b := booking.lock(p_id);
  if coalesce(booking.who(b), '') not in ('admin', 'agency') then raise exception 'Booking not found.'; end if;
  if b.status not in ('pending', 'accepted', 'confirmed') then raise exception 'This booking is already %.', b.status; end if;
  update public.bookings set guest_info = nullif(left(btrim(p_text), 3000), '') where id = p_id;
  if b.status = 'confirmed' and b.partner_id is not null and b.guest_info is distinct from nullif(left(btrim(p_text), 3000), '') then
    perform booking.emit(p_id, 'guest_info', array['partner']);
  end if;
end $$;

-- Deleting is for test bookings; a real booking that has money on it stays as a record.
create function booking.before_delete() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not old.is_test and old.paid_amount > 0 then raise exception 'This booking has payments. Please cancel it instead of deleting it.'; end if;
  perform booking.fix_open_invoices(old.id, true);
  return old;
end $$;
create trigger booking_before_delete before delete on public.bookings
  for each row execute function booking.before_delete();

-- ===================== Payouts =====================
-- Everything delivered up to the end of the month and not yet on a statement
-- (Partner Terms 6: paid by the end of the following month).
create function booking.make_payouts(p_month date) returns int language plpgsql as $$
declare r record; pid bigint; made int := 0; last_day date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
begin
  for r in
    select b.partner_id, b.is_test, array_agg(b.id) ids, sum(booking.partner_amount(b)) amount,
      sum(b.fee_amount + case when b.status = 'cancelled' then 0 else b.total_amount end) gross,
      jsonb_agg(jsonb_build_object('booking_id', b.id, 'tour', b.tour_name, 'date', b.requested_date, 'guests', b.travelers, 'status', b.status,
        'gross', b.fee_amount + case when b.status = 'cancelled' then 0 else b.total_amount end, 'rate', b.commission_rate,
        'amount', booking.partner_amount(b)) order by b.requested_date, b.id) lines
    from public.bookings b
    where b.payout_id is null and b.partner_id is not null and b.requested_date <= last_day
      and (b.status in ('completed', 'no_show') or (b.status = 'cancelled' and b.fee_amount > 0))
    group by b.partner_id, b.is_test
    having not exists (select 1 from public.booking_payouts p where p.partner_id = b.partner_id and p.is_test = b.is_test and p.month = date_trunc('month', p_month)::date)
  loop
    insert into public.booking_payouts (partner_id, is_test, month, gross, commission, amount, lines, due_on)
    values (r.partner_id, r.is_test, date_trunc('month', p_month)::date, r.gross, r.gross - r.amount, r.amount, r.lines,
            (date_trunc('month', p_month) + interval '2 months - 1 day')::date) returning id into pid;
    update public.bookings set payout_id = pid where id = any (r.ids);
    perform booking.emit(null, 'payout_ready', array['partner', 'team'], '{}', null, pid);
    made := made + 1;
  end loop;
  return made;
end $$;

create function public.booking_payout_paid(p_id bigint, p_paid_on date default null) returns text
language plpgsql security definer set search_path = public as $$
declare p public.booking_payouts;
begin
  if not is_admin() then raise exception 'not allowed'; end if;
  update public.booking_payouts set status = 'paid', paid_on = coalesce(p_paid_on, booking.today()) where id = p_id and status = 'open' returning * into p;
  if not found then raise exception 'This payout is already marked as paid.'; end if;
  perform booking.emit(null, 'payout_paid', array['partner', 'team'], '{}', null, p_id);
  return 'paid';
end $$;

-- ===================== The clock: every 15 minutes =====================
create function booking.once(p_id bigint, p_key text) returns boolean language plpgsql as $$
begin
  update public.bookings set notices = notices || jsonb_build_object(p_key, booking.now()) where id = p_id and not notices ? p_key;
  return found;
end $$;

create function booking.tick() returns void language plpgsql security definer set search_path = public as $$
declare b public.bookings; r record; today date := booking.today();
begin
  -- 1. partner did not answer in time
  for r in select id from public.bookings where status = 'pending' and partner_due_at <= booking.now() order by id loop
    b := booking.lock(r.id);
    continue when b.status <> 'pending' or b.partner_due_at > booking.now();
    if b.change_from is not null then perform booking.undo_change(b, 'change_expired', null); continue; end if;
    update public.bookings set status = 'expired' where id = b.id returning * into b;
    perform booking.emit(b.id, 'expired', case when b.partner_id is null then array['agency', 'team'] else array['agency', 'partner', 'team'] end);
    perform booking.trip_ready(b);
  end loop;
  -- 2. half of the time is gone: remind the partner, tell us
  for r in select x.id, x.partner_id from public.bookings x, public.booking_settings s where x.status = 'pending'
           and x.partner_due_at - make_interval(hours => s.reply_hours) / 2 <= booking.now() and not x.notices ? 'partner_reminder' loop
    if booking.once(r.id, 'partner_reminder') then
      perform booking.emit(r.id, 'reply_reminder', case when r.partner_id is null then array['team'] else array['partner', 'team'] end);
    end if;
  end loop;
  -- 3. first payment: reminder the day before, then our action when it is late
  for r in select v.id inv, v.due_on, min(i.booking_id) bid from public.booking_invoices v join public.booking_invoice_items i on i.invoice_id = v.id
           where v.status = 'open' and v.due_on <= today + 1 group by v.id loop
    if r.due_on < today then
      if booking.once(r.bid, 'late_' || r.inv) then perform booking.emit(r.bid, 'payment_late', array['agency', 'team'], '{}', r.inv); end if;
    elsif booking.once(r.bid, 'due_' || r.inv) then
      perform booking.emit(r.bid, 'payment_reminder', array['agency'], '{}', r.inv);
    end if;
  end loop;
  -- 4. balance invoice, 14 days before the balance is due (one per booking)
  for r in select x.id from public.bookings x where x.status = 'confirmed' and x.total_amount > booking.net_paid(x)
           and x.balance_due_on - 14 <= today
           and not exists (select 1 from public.booking_invoice_items i join public.booking_invoices v on v.id = i.invoice_id
                           where i.booking_id = x.id and v.status = 'open') loop
    perform booking.make_invoice('balance', array[r.id]);
  end loop;
  -- 5. three days before: details for both sides
  for r in select x.id, x.partner_id from public.bookings x where x.status = 'confirmed' and x.requested_date between today and today + 3 and not x.notices ? 'upcoming' loop
    if booking.once(r.id, 'upcoming') then
      perform booking.emit(r.id, 'upcoming', case when r.partner_id is null then array['agency'] else array['agency', 'partner'] end);
    end if;
  end loop;
  -- 6. the day after: completed
  update public.bookings set status = 'completed' where status = 'confirmed' and requested_date < today;
  -- 7. refunds should leave within 14 days (Booking Terms 5.5)
  for r in select id from public.bookings where refund_due > 0 and coalesce(cancelled_at, booking.now()) < booking.now() - interval '10 days' and not notices ? 'refund_late' loop
    if booking.once(r.id, 'refund_late') then perform booking.emit(r.id, 'refund_late', array['team']); end if;
  end loop;
  -- 8. last month's statements; five days before the payout date, a reminder
  perform booking.make_payouts((date_trunc('month', today) - interval '1 month')::date);
  for r in update public.booking_payouts set notices = notices || '{"due": true}' where status = 'open' and due_on <= today + 5 and not notices ? 'due' returning id loop
    perform booking.emit(null, 'payout_due', array['team'], '{}', null, r.id);
  end loop;
  -- 9. send whatever is still waiting
  if exists (select 1 from public.booking_events where status <> 'sent' and attempts < 5 and next_try_at <= now()) then perform booking.wake_worker(); end if;
end $$;

-- ===================== Sending =====================
create function booking.wake_worker() returns void language plpgsql security definer set search_path = public as $$
begin
  -- No secret needed: the call carries no data, it only says "look into the queue".
  perform net.http_post(
    url := 'https://agjmcokrlftutvnddohv.supabase.co/functions/v1/booking-worker',
    body := '{}'::jsonb, headers := '{"Content-Type": "application/json"}'::jsonb, timeout_milliseconds := 20000);
exception when others then null;                  -- the clock will try again
end $$;
create function booking.on_event() returns trigger language plpgsql security definer set search_path = public as $$
begin perform booking.wake_worker(); return null; end $$;
create trigger booking_events_wake after insert on public.booking_events
  for each statement execute function booking.on_event();

-- Everything the worker needs to write one message. In test mode the real address never leaves the database.
create function public.booking_worker_claim(p_limit int default 20) returns setof jsonb
language plpgsql security definer set search_path = public as $$
begin
  return query
  with c as (
    update public.booking_events e set status = 'sending', attempts = attempts + 1, next_try_at = now() + make_interval(mins => 5 * (attempts + 1))
     where e.id in (select id from public.booking_events where status <> 'sent' and attempts < 5 and next_try_at <= now()
                    order by id limit p_limit for update skip locked)
    returning e.*)
  select jsonb_build_object(
    'id', c.id, 'kind', c.kind, 'audience', c.audience, 'data', c.data, 'attempts', c.attempts,
    'is_test', x.is_test,
    'to', case when c.audience = 'team' or x.is_test then s.team_email when c.audience = 'agency' then coalesce(b.email, v.email) else p.email end,
    'meant_for', case c.audience when 'agency' then coalesce(b.email, v.email) when 'partner' then p.email end,
    'team_email', s.team_email, 'settings', to_jsonb(s) - 'id',
    'booking', to_jsonb(b) || jsonb_build_object('partner_amount', booking.partner_amount(b)),
    'trip', case when b.trip_ref is not null then (select jsonb_agg(to_jsonb(y) order by y.requested_date, y.id) from public.bookings y where y.trip_ref = b.trip_ref and y.email = b.email) end,
    'tour', jsonb_build_object('title', t.title, 'duration', t.duration, 'included', t.included, 'not_included', t.not_included,
       'plan_b', t.plan_b, 'day_program', t.day_program, 'location', t.location),
    'partner', case when p.id is not null then jsonb_build_object('company_name', p.company_name, 'contact_person', p.contact_person) end,
    'invoice', case when v.id is not null then to_jsonb(v) || jsonb_build_object('items', (select jsonb_agg(to_jsonb(i) || jsonb_build_object('tour', y.tour_name, 'date', y.requested_date, 'guests', y.travelers) order by y.requested_date, y.id)
       from public.booking_invoice_items i join public.bookings y on y.id = i.booking_id where i.invoice_id = v.id)) end,
    'payout', to_jsonb(o),
    'has_bank', exists (select 1 from public.partner_bank_accounts k where k.partner_id = p.id))
  from c cross join public.booking_settings s
  left join public.bookings b on b.id = c.booking_id
  left join public.tours t on t.id = b.tour_id
  left join public.booking_invoices v on v.id = c.invoice_id
  left join public.booking_payouts o on o.id = c.payout_id
  left join public.partners p on p.id = coalesce(o.partner_id, b.partner_id)
  cross join lateral (select s.mode <> 'live' or coalesce(b.is_test, o.is_test, v.is_test, true) as is_test) x
  order by c.id;
end $$;

create function public.booking_worker_done(p_id bigint, p_ok boolean, p_to text default null, p_error text default null) returns void
language plpgsql security definer set search_path = public as $$
declare e public.booking_events;
begin
  update public.booking_events set status = case when p_ok then 'sent' else 'failed' end, sent_at = case when p_ok then now() end,
    sent_to = p_to, error = left(p_error, 500) where id = p_id returning * into e;
  if not p_ok and e.attempts >= 5 and e.audience <> 'team' then
    perform booking.emit(e.booking_id, 'mail_failed', array['team'], jsonb_build_object('kind', e.kind, 'audience', e.audience, 'error', e.error), e.invoice_id, e.payout_id);
  end if;
end $$;

create function public.booking_event_retry(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'not allowed'; end if;
  update public.booking_events set status = 'queued', attempts = 0, next_try_at = now(), error = null where id = p_id and status <> 'sent';
  perform booking.wake_worker();
end $$;

-- ===================== What agencies and partners see =====================
create function public.my_bookings() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'bookings', coalesce((select jsonb_agg(jsonb_build_object(
      'id', b.id, 'tour_id', b.tour_id, 'tour', b.tour_name, 'date', b.requested_date, 'start_time', b.start_time, 'guests', b.travelers::int, 'children', b.children,
      'status', b.status, 'is_test', b.is_test, 'trip_ref', b.trip_ref, 'total', b.total_amount, 'paid', b.paid_amount, 'fee', b.fee_amount,
      'refund_due', b.refund_due, 'refunded', b.refunded_amount, 'payment_status', b.payment_status, 'payment_due_on', b.payment_due_on, 'balance_due_on', b.balance_due_on,
      'partner_due_at', b.partner_due_at, 'policy', b.cancellation_policy, 'guest_info', b.guest_info, 'notes', b.details, 'change_from', b.change_from,
      'cancelled_by', b.cancelled_by, 'created_at', b.created_at, 'image', t.image,
      'meeting_point', case when b.status in ('confirmed', 'completed') then b.meeting_point end) order by b.created_at desc, b.id desc)
      from public.bookings b left join public.tours t on t.id = b.tour_id where b.agency_id = auth.uid()), '[]'),
    'invoices', coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'number', v.number, 'kind', v.kind, 'amount', v.amount, 'full_amount', v.full_amount,
      'paid_amount', v.paid_amount, 'due_on', v.due_on, 'status', v.status, 'created_at', v.created_at,
      'bookings', (select jsonb_agg(i.booking_id) from public.booking_invoice_items i where i.invoice_id = v.id)) order by v.id desc)
      from public.booking_invoices v where v.agency_id = auth.uid() and v.status <> 'void'), '[]'))
  where auth.uid() is not null $$;

create function public.booking_invoice(p_id bigint) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(v) || jsonb_build_object(
    'items', (select jsonb_agg(to_jsonb(i) || jsonb_build_object('tour', b.tour_name, 'date', b.requested_date, 'guests', b.travelers::int, 'children', b.children,
      'unit_price', b.unit_price, 'child_unit_price', b.child_unit_price, 'total', b.total_amount, 'balance_due_on', b.balance_due_on) order by b.requested_date, b.id)
      from public.booking_invoice_items i join public.bookings b on b.id = i.booking_id where i.invoice_id = v.id),
    'issuer', jsonb_build_object('name', s.issuer_name, 'address', s.issuer_address, 'registration_no', s.registration_no, 'bank', s.bank_details))
  from public.booking_invoices v cross join public.booking_settings s
  where v.id = p_id and (v.agency_id = auth.uid() or is_admin()) $$;

create function public.partner_bookings() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'bookings', coalesce((select jsonb_agg(jsonb_build_object(
      'id', b.id, 'tour_id', b.tour_id, 'tour', b.tour_name, 'date', b.requested_date, 'start_time', b.start_time, 'meeting_point', b.meeting_point,
      'guests', b.travelers::int, 'children', b.children, 'status', b.status, 'is_test', b.is_test, 'agency', b.company, 'notes', b.details,
      'due_at', b.partner_due_at, 'change_from', b.change_from, 'payout', booking.partner_amount(b), 'rate', b.commission_rate, 'cancelled_by', b.cancelled_by,
      'has_plan_b', coalesce(btrim(t.plan_b), '') <> '', 'started', booking.start_at(b.requested_date, b.start_time) <= booking.now(), 'on_statement', b.payout_id is not null,
      'guest_info', case when b.status in ('confirmed', 'completed') or b.change_from->>'status' = 'confirmed' then b.guest_info end) order by b.requested_date, b.id)
      from public.bookings b left join public.tours t on t.id = b.tour_id
      where b.partner_id = auth.uid() and (not b.is_test or booking.sees_test(auth.uid()))), '[]'),
    'payouts', coalesce((select jsonb_agg(to_jsonb(p) - 'notices' order by p.month desc) from public.booking_payouts p
      where p.partner_id = auth.uid() and (not p.is_test or booking.sees_test(auth.uid()))), '[]'),
    'bank', (select details from public.partner_bank_accounts where partner_id = auth.uid()))
  where auth.uid() is not null $$;

-- Dashboard numbers: real amounts (chosen option, children, cancellations) instead of "lowest price x guests".
create or replace function public.partner_stats() returns json
language sql stable security definer set search_path = public as $$
with my_tours as (
  select id, title, price, status from public.tours where partner_id = auth.uid()
),
b as (
  select bk.id, bk.tour_id, bk.status, bk.created_at, bk.requested_date::text as requested_date, coalesce(mt.title, bk.tour_name) as tour_title,
         bk.travelers::int as pax, booking.partner_amount(bk) as payout, coalesce(po.status = 'paid', false) as paid_out
  from public.bookings bk left join my_tours mt on mt.id = bk.tour_id left join public.booking_payouts po on po.id = bk.payout_id
  where bk.partner_id = auth.uid() and (not bk.is_test or booking.sees_test(auth.uid()))
),
r as (
  select rv.tour_id, rv.rating, rv.comment, rv.company, rv.created_at from public.tour_reviews rv join my_tours mt on mt.id = rv.tour_id
),
v as (
  select tv.tour_id, tv.viewed_at from public.tour_views tv join my_tours mt on mt.id = tv.tour_id
)
select json_build_object(
  'tours_total',        (select count(*) from my_tours),
  'tours_live',         (select count(*) from my_tours where status = 'approved'),
  'views_30d',          (select count(*) from v where viewed_at > now() - interval '30 days'),
  'views_total',        (select count(*) from v),
  'bookings_total',     (select count(*) from b),
  'bookings_30d',       (select count(*) from b where created_at > now() - interval '30 days'),
  'bookings_confirmed', (select count(*) from b where status in ('confirmed', 'completed', 'no_show')),
  'bookings_pending',   (select count(*) from b where status = 'pending'),
  'guests_confirmed',   (select coalesce(sum(pax), 0) from b where status in ('confirmed', 'completed')),
  'payout_confirmed',   (select coalesce(sum(payout), 0) from b where status in ('confirmed', 'completed', 'no_show', 'cancelled')),
  'payout_paid',        (select coalesce(sum(payout), 0) from b where paid_out),
  'reviews_count',      (select count(*) from r),
  'rating_avg',         (select round(avg(rating)::numeric, 1) from r),
  'monthly', (
    select coalesce(json_agg(m order by m.month), '[]'::json) from (
      select to_char(gs, 'YYYY-MM') as month,
             (select count(*) from b where date_trunc('month', b.created_at) = gs) as bookings,
             (select count(*) from v where date_trunc('month', v.viewed_at) = gs) as views
      from generate_series(date_trunc('month', now()) - interval '5 months', date_trunc('month', now()), interval '1 month') gs
    ) m
  ),
  'per_tour', (
    select coalesce(json_agg(x order by x.bookings desc, x.views desc), '[]'::json) from (
      select mt.id, mt.title, mt.status,
             (select count(*) from v where v.tour_id = mt.id and v.viewed_at > now() - interval '30 days') as views,
             (select count(*) from b where b.tour_id = mt.id) as bookings,
             (select count(*) from b where b.tour_id = mt.id and b.status in ('confirmed', 'completed', 'no_show')) as confirmed,
             (select round(avg(rating)::numeric, 1) from r where r.tour_id = mt.id) as rating,
             (select count(*) from r where r.tour_id = mt.id) as reviews
      from my_tours mt
    ) x
  ),
  'upcoming', (
    select coalesce(json_agg(u order by u.requested_date), '[]'::json) from (
      select tour_title as tour, requested_date, pax as travelers, status from b
      where status in ('confirmed', 'accepted', 'pending') and requested_date >= to_char(current_date, 'YYYY-MM-DD')
      order by requested_date limit 10
    ) u
  ),
  'recent_reviews', (
    select coalesce(json_agg(rr order by rr.created_at desc), '[]'::json) from (
      select r.rating, r.comment, r.company, r.created_at, mt.title from r join my_tours mt on mt.id = r.tour_id
      order by r.created_at desc limit 5
    ) rr
  )
) $$;

-- Partners must not switch the test flag on themselves.
create or replace function public.partners_protect_status() returns trigger
language plpgsql set search_path = public as $$
begin
  if coalesce(auth.role(), '') in ('anon', 'authenticated') and not public.is_admin() then
    new.sees_test_bookings := case when tg_op = 'INSERT' then false else old.sees_test_bookings end;
  end if;
  if coalesce(current_setting('aex.trusted_claim', true), '') = 'on' then
    return new; -- the invite-claim function approves the partner on purpose
  end if;
  if coalesce(auth.role(), '') in ('anon', 'authenticated') and not public.is_admin() then
    if tg_op = 'INSERT' then
      new.status := 'pending';
      new.founding_partner := false;
      new.founding_since := null;
    else
      new.status := old.status;
      new.founding_partner := old.founding_partner;
      new.founding_since := old.founding_since;
    end if;
  end if;
  return new;
end $$;

-- ===================== Who may call what =====================
revoke execute on all functions in schema booking from public;
do $$ declare f text; begin
  foreach f in array array['booking_reply(bigint,boolean,text,text,text)', 'booking_record_payment(bigint,numeric,date,boolean,text)',
    'booking_cancel_quote(bigint,text)', 'booking_cancel(bigint,text,text)', 'booking_change(bigint,date,text,int,int)', 'booking_no_show(bigint)',
    'booking_plan_b(bigint)', 'booking_refund_sent(bigint,date)', 'booking_guest_info(bigint,text)', 'booking_payout_paid(bigint,date)',
    'booking_event_retry(bigint)', 'my_bookings()', 'booking_invoice(bigint)', 'partner_bookings()'] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  foreach f in array array['booking_worker_claim(int)', 'booking_worker_done(bigint,boolean,text,text)'] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- ===================== Schedule =====================
create extension if not exists pg_cron;
select cron.schedule('booking-clock', '*/15 * * * *', 'select booking.tick()');
