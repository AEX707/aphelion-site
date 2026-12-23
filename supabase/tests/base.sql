-- A small local copy of what the live database already has before the booking migration
-- (only what bookings touch). For local tests only. Never run this on the live project.
do $$ begin create role anon; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
do $$ begin create role service_role bypassrls; exception when duplicate_object then null; end $$;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
create schema auth; grant usage on schema auth to anon, authenticated, service_role;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql stable as $$ select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub', '')::uuid $$;
create function auth.role() returns text language sql stable as $$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role' $$;
create schema net; create table net.calls (id bigserial, url text, body jsonb);
create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000)
  returns bigint language sql as $$ insert into net.calls (url, body) values (url, body) returning id $$;
create schema cron; create table cron.job (name text, sched text, cmd text);
create function cron.schedule(a text, b text, c text) returns bigint language sql as $$ insert into cron.job values (a, b, c); select 1::bigint $$;

create table public.admins (user_id uuid primary key references auth.users(id));
create table public.partners (id uuid primary key references auth.users(id), company_name text not null, contact_person text, email text not null, country text, message text,
  status text not null default 'pending', created_at timestamptz default now(), terms_version text, terms_accepted_at timestamptz, terms_notified_version text,
  founding_partner boolean not null default false, founding_since date);
create table public.agencies (id uuid primary key references auth.users(id), company_name text not null, contact_person text, email text, country text, website text,
  status text not null default 'pending', terms_accepted_at timestamptz, created_at timestamptz not null default now(), source text, booking_terms_version text);
create table public.partner_invites (id uuid primary key default gen_random_uuid(), company_name text not null, contact_person text, email text not null, note text,
  founding boolean default true, status text default 'invited', created_at timestamptz default now(), invited_email_at timestamptz, reminder_sent_at timestamptz,
  joined_at timestamptz, partner_id uuid, publish_reminder_at timestamptz);
create table public.tours (id bigint generated always as identity primary key, title text not null, location text not null default '', destination text not null default '',
  category text not null default '', duration text, group_size text, price numeric not null, tag text, image text, description text, created_at timestamptz default now(),
  partner_id uuid references auth.users(id), status text not null default 'approved', images text[] default '{}', translations jsonb, highlights text, included text,
  not_included text, meeting_point text, agency_notes text, edited_at timestamptz, tour_format text, start_time text, day_program jsonb default '[]', seasons text[] default '{}',
  plan_b text, child_price numeric, private_price numeric, min_travelers int, max_travelers int, invite_id uuid, awaiting_partner boolean not null default false,
  options jsonb not null default '[]', cancellation_policy text not null default 'standard');
create table public.bookings (id bigint generated always as identity primary key, tour_id bigint references public.tours(id), tour_name text not null, company text, email text not null,
  requested_date date, travelers text, details text, status text not null default 'pending', created_at timestamptz default now(), payment_status text default 'unpaid',
  payment_link_url text, square_order_id text, charge_amount numeric, option_name text, cancellation_policy text);
create table public.tour_reviews (id bigint generated always as identity primary key, tour_id bigint not null references public.tours(id), user_id uuid default auth.uid(), company text,
  rating int not null, comment text, created_at timestamptz not null default now());
create table public.tour_views (id bigserial primary key, tour_id bigint not null, viewed_at timestamptz not null default now());
create table public.partner_messages (id bigserial primary key, partner_id uuid, tour_id bigint, kind text, subject text, items text[], items_text text, note text, sent_to text,
  sent_at timestamptz default now(), resolved_at timestamptz, read_at timestamptz, items_text_ja text);
create table public.doc_requests (id bigint generated always as identity primary key, account_id uuid, account_type text, items text[], note text, status text default 'requested', created_at timestamptz default now(), submitted_at timestamptz);
create table public.search_log (id bigint generated always as identity primary key, query text, region text, category text, results int, created_at timestamptz default now());

create function public.is_admin() returns boolean language sql stable security definer set search_path = public as $$ select exists (select 1 from public.admins where user_id = auth.uid()) $$;
create function public.is_approved_agency() returns boolean language sql stable security definer set search_path = public as $$ select exists (select 1 from public.agencies where id = auth.uid() and status = 'approved') $$;
create function public.buyer_status() returns text language sql security definer set search_path = public as $$ select status from public.agencies where id = auth.uid() $$;
create function public.claim_partner_invite(p_token uuid default null) returns json language sql as $$ select '{"claimed": false}'::json $$;
create function public.mark_partner_messages_read() returns void language sql as $$ select $$;
create function public.log_tour_view(p_tour_id bigint) returns void language sql as $$ select $$;
create function public.catalog_tours() returns setof jsonb language sql stable security definer set search_path = public as $$
  select case when public.is_approved_agency() or public.is_admin() or t.partner_id::text = auth.uid()::text then to_jsonb(t)
    else (to_jsonb(t) - 'price' - 'child_price' - 'private_price') || jsonb_build_object('options',
      coalesce((select jsonb_agg(jsonb_build_object('name', o->>'name')) from jsonb_array_elements(t.options) o), '[]'::jsonb)) end
  from public.tours t where t.status = 'approved' order by t.id $$;
create function public.bookings_snapshot_cancellation_policy() returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.cancellation_policy := null;
  if new.tour_id is not null then select t.cancellation_policy into new.cancellation_policy from public.tours t where t.id = new.tour_id; end if;
  if new.cancellation_policy is null then new.cancellation_policy := 'standard'; end if;
  return new;
end $$;
create trigger trg_bookings_cancellation_policy before insert on public.bookings for each row execute function bookings_snapshot_cancellation_policy();
create function public.partners_protect_status() returns trigger language plpgsql as $$ begin return new; end $$;
create trigger partners_protect_status before insert or update on public.partners for each row execute function partners_protect_status();

do $$ declare t text; begin
  foreach t in array array['admins','partners','agencies','partner_invites','tours','bookings','tour_reviews','tour_views','partner_messages','doc_requests','search_log'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy "admin %s" on public.%I for all using (is_admin()) with check (is_admin())', t, t);
  end loop; end $$;
drop policy "admin bookings" on public.bookings;
create policy "bookings: anyone can send a request" on public.bookings for insert to anon, authenticated with check (status = 'pending' and charge_amount is null);
create policy "bookings: only admin can view" on public.bookings for select using (is_admin());
create policy "bookings: only admin can update" on public.bookings for update using (is_admin()) with check (is_admin());
create policy "bookings: only admin can delete" on public.bookings for delete using (is_admin());
create policy "own" on public.partners for select using (id = auth.uid());
create policy "own edit" on public.partners for update using (id = auth.uid());
create policy "own agency" on public.agencies for select using (id = auth.uid());
create policy "own tours" on public.tours for select using (partner_id = auth.uid() or status = 'approved');
create policy "own docs" on public.doc_requests for select using (account_id = auth.uid());

-- people and tours, all invented
insert into auth.users (id, email) values
 ('a0000000-0000-0000-0000-000000000001', 'admin@test.invalid'),  ('b0000000-0000-0000-0000-000000000001', 'agency1@test.invalid'),
 ('b0000000-0000-0000-0000-000000000002', 'agency2@test.invalid'), ('c0000000-0000-0000-0000-000000000001', 'partner1@test.invalid'),
 ('c0000000-0000-0000-0000-000000000002', 'partner2@test.invalid'), ('b0000000-0000-0000-0000-000000000003', 'waiting@test.invalid');
insert into public.admins values ('a0000000-0000-0000-0000-000000000001');
insert into public.agencies (id, company_name, email, status) values ('b0000000-0000-0000-0000-000000000001', 'Test Agency One', 'agency1@test.invalid', 'approved'),
 ('b0000000-0000-0000-0000-000000000002', 'Test Agency Two', 'agency2@test.invalid', 'approved'), ('b0000000-0000-0000-0000-000000000003', 'Not Approved', 'waiting@test.invalid', 'pending');
insert into public.partners (id, company_name, contact_person, email, status, founding_partner, founding_since, terms_version) values
 ('c0000000-0000-0000-0000-000000000001', 'Test Partner One', 'Hanako Test', 'partner1@test.invalid', 'approved', true, '2026-12-04', '2.2'),
 ('c0000000-0000-0000-0000-000000000002', 'Test Partner Two', null, 'partner2@test.invalid', 'approved', false, null, '2.2');
insert into public.tours (title, location, price, child_price, partner_id, start_time, meeting_point, options, max_travelers, min_travelers, plan_b, cancellation_policy, duration, included) values
 ('Test Food Walk', 'Tokyo', 10000, 8000, 'c0000000-0000-0000-0000-000000000001', '18:30', 'Station East Exit', '[]', 12, 1, 'Indoor tasting', 'standard', '3 hours', E'Guide\nTasting'),
 ('Test Ninja Class', 'Kyoto', 3900, null, 'c0000000-0000-0000-0000-000000000002', 'Flexible, around 10:00–21:00', '', '[{"name":"Basic","price":3900,"child_price":3500},{"name":"Full","price":6600,"child_price":6200}]', 15, 1, null, 'standard', '1 hour', null),
 ('Test Strict Tour', 'Osaka', 20000, null, 'c0000000-0000-0000-0000-000000000001', '10:00', 'Osaka gate', '[]', 4, 2, null, 'strict', null, null),
 ('Test Flexible Tour', 'Nara', 5000, null, 'c0000000-0000-0000-0000-000000000001', '10:00', 'Nara gate', '[]', null, null, null, 'flexible', null, null),
 ('Test Non-refundable', 'Nara', 5000, null, 'c0000000-0000-0000-0000-000000000001', '10:00', 'Nara gate', '[]', null, null, null, 'non_refundable', null, null),
 ('Test Own Tour', 'Tokyo', 7000, null, null, '10:00', 'Our office', '[]', null, null, null, 'standard', null, null);
