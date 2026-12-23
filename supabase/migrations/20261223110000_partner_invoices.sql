-- Partner invoices (請求書): the partner turns the monthly payout statement into an invoice
-- to us with one button. One invoice per statement (Partner Terms 6: 月末締め翌月末払い).
-- The money always comes from the statement; the partner only fills in who they are.
--
-- Tax (National Tax Agency): the qualified invoice needs the items of Q&A 01-09, the tax is rounded
-- once per invoice (Q&A 57), and cancellation fees that make up for lost income are not
-- taxable (Tax Answer 6253), so they stand on their own line.

alter table public.partner_bank_accounts
  add column invoice_name    text check (char_length(invoice_name) <= 200),
  add column invoice_address text check (char_length(invoice_address) <= 500),
  add column registration_no text check (registration_no ~ '^T\d{13}$');

create table public.partner_invoices (
  payout_id       bigint primary key references public.booking_payouts(id) on delete cascade,
  number          text not null check (char_length(number) between 1 and 40),
  issued_on       date not null,
  issuer_name     text not null,
  issuer_address  text not null,
  registration_no text,                       -- null = not registered for 適格請求書
  bank_details    text not null,
  recipient       jsonb not null,             -- our name and address on that day
  figures         jsonb not null,             -- see booking.invoice_figures
  status          text not null default 'sent' check (status in ('sent', 'returned')),
  return_reason   text,
  sent_at         timestamptz not null default now()
);
alter table public.partner_invoices enable row level security;
revoke all on public.partner_invoices from anon, authenticated;
grant select on public.partner_invoices to authenticated;
create policy "admin reads partner invoices" on public.partner_invoices for select to authenticated using (is_admin());

-- The statement as invoice lines: delivered (10% tax inside) and cancellation fees / no-shows (no tax) apart.
create function booking.invoice_figures(p_payout bigint) returns jsonb language sql stable as $$
  with l as (
    select b.id, b.tour_name, b.requested_date, b.travelers, b.status,
      case when b.status = 'completed' then b.total_amount else 0 end taxed,
      b.fee_amount + case when b.status = 'no_show' then b.total_amount else 0 end untaxed
    from public.bookings b where b.payout_id = p_payout)
  select jsonb_build_object(
    'lines', (select jsonb_agg(x order by x->>'date', (x->>'booking_id')::bigint, x->>'taxed' desc) from (
       select jsonb_build_object('booking_id', id, 'tour', tour_name, 'date', requested_date, 'guests', travelers, 'taxed', true, 'amount', taxed) x from l where taxed > 0
       union all
       select jsonb_build_object('booking_id', id, 'tour', tour_name, 'date', requested_date, 'guests', travelers, 'taxed', false, 'amount', untaxed,
         'no_show', status = 'no_show') from l where untaxed > 0) y),
    'taxed', coalesce(sum(taxed), 0), 'tax', floor(coalesce(sum(taxed), 0) * 10 / 110), 'untaxed', coalesce(sum(untaxed), 0),
    'commission', (select commission from public.booking_payouts where id = p_payout),
    'amount', (select amount from public.booking_payouts where id = p_payout))
  from l $$;

-- One statement of the caller (or any, for the admin); null when it is not theirs.
create function booking.payout_for(p_payout bigint) returns public.booking_payouts language sql stable as $$
  select p from public.booking_payouts p where p.id = p_payout
    and (public.is_admin() or (p.partner_id = auth.uid() and (not p.is_test or booking.sees_test(auth.uid())))) $$;

-- The invoice as sent, or a draft from the statement and the partner's saved data.
create function public.partner_invoice(p_payout bigint) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare p public.booking_payouts := booking.payout_for(p_payout); i public.partner_invoices; a public.partner_bank_accounts; s public.booking_settings := booking.settings();
begin
  if p.id is null then return null; end if;
  select * into i from public.partner_invoices where payout_id = p.id;
  select * into a from public.partner_bank_accounts where partner_id = p.partner_id;
  return jsonb_build_object('payout_id', p.id, 'month', p.month, 'due_on', p.due_on, 'paid_on', p.paid_on, 'is_test', p.is_test, 'mine', p.partner_id = auth.uid(),
    'status', coalesce(i.status, 'draft'), 'return_reason', i.return_reason,
    'number', coalesce(i.number, 'AEX-' || to_char(p.month, 'YYYYMM')), 'issued_on', case when i.status = 'sent' then i.issued_on else booking.today() end,
    'issuer_name', coalesce(i.issuer_name, a.invoice_name, (select company_name from public.partners where id = p.partner_id)),
    'issuer_address', coalesce(i.issuer_address, a.invoice_address), 'registration_no', case when i.payout_id is null then a.registration_no else i.registration_no end,
    'bank_details', coalesce(i.bank_details, a.details),
    'recipient', case when i.status = 'sent' then i.recipient else jsonb_build_object('name', coalesce(s.issuer_name, 'Aphelion Expeditions'), 'address', s.issuer_address) end,
    'figures', coalesce(i.figures, booking.invoice_figures(p.id)));
end $$;

create function public.partner_invoice_send(p_payout bigint, p_number text, p_name text, p_address text, p_registration_no text, p_bank text) returns text
language plpgsql security definer set search_path = public as $$
declare p public.booking_payouts; s public.booking_settings := booking.settings(); reg text; old text;
begin
  perform 1 from public.booking_payouts where id = p_payout for update;
  p := booking.payout_for(p_payout);
  if p.id is null or p.partner_id is distinct from auth.uid() then raise exception 'Statement not found.'; end if;
  select status into old from public.partner_invoices where payout_id = p.id;
  if old = 'sent' then raise exception 'This invoice has already been sent.'; end if;
  p_number := btrim(coalesce(p_number, '')); p_name := btrim(coalesce(p_name, '')); p_address := btrim(coalesce(p_address, '')); p_bank := btrim(coalesce(p_bank, ''));
  if p_name = '' or p_address = '' or p_number = '' then raise exception 'Please fill in the invoice number, your name and your address.'; end if;
  if char_length(p_number) > 40 or char_length(p_name) > 200 or char_length(p_address) > 500 or char_length(p_bank) > 1000 then raise exception 'The text is too long.'; end if;
  if char_length(p_bank) < 5 then raise exception 'Please fill in your bank account.'; end if;
  -- full-width characters and hyphens are common here
  reg := nullif(upper(regexp_replace(translate(coalesce(p_registration_no, ''), 'Ｔｔ０１２３４５６７８９', 'TT0123456789'), '[\s\-－ー‐]', '', 'g')), '');
  if reg is not null and reg !~ '^T\d{13}$' then raise exception 'The registration number is T and 13 digits.'; end if;
  if exists (select 1 from public.partner_invoices i join public.booking_payouts o on o.id = i.payout_id
             where o.partner_id = p.partner_id and o.is_test = p.is_test and i.number = p_number and i.payout_id <> p.id) then
    raise exception 'You have already used this invoice number.';
  end if;

  insert into public.partner_bank_accounts as a (partner_id, details, invoice_name, invoice_address, registration_no)
  values (p.partner_id, p_bank, p_name, p_address, reg)
  on conflict (partner_id) do update set details = excluded.details, invoice_name = excluded.invoice_name, invoice_address = excluded.invoice_address,
    registration_no = excluded.registration_no, updated_at = now();
  insert into public.partner_invoices (payout_id, number, issued_on, issuer_name, issuer_address, registration_no, bank_details, recipient, figures)
  values (p.id, p_number, booking.today(), p_name, p_address, reg, p_bank,
    jsonb_build_object('name', coalesce(s.issuer_name, 'Aphelion Expeditions'), 'address', s.issuer_address), booking.invoice_figures(p.id))
  on conflict (payout_id) do update set number = excluded.number, issued_on = excluded.issued_on, issuer_name = excluded.issuer_name, issuer_address = excluded.issuer_address,
    registration_no = excluded.registration_no, bank_details = excluded.bank_details, recipient = excluded.recipient, figures = excluded.figures,
    status = 'sent', return_reason = null, sent_at = now();
  perform booking.emit(null, 'partner_invoice', array['team'], jsonb_build_object('number', p_number, 'registered', reg is not null, 'again', old is not null), null, p.id);
  return 'sent';
end $$;

-- Something is wrong on it: back to the partner, who corrects it and sends it again.
create function public.partner_invoice_return(p_payout bigint, p_reason text) returns text
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'not allowed'; end if;
  if btrim(coalesce(p_reason, '')) = '' then raise exception 'Please write what the partner should correct.'; end if;
  update public.partner_invoices set status = 'returned', return_reason = left(btrim(p_reason), 1000) where payout_id = p_payout and status = 'sent';
  if not found then raise exception 'There is no sent invoice for this statement.'; end if;
  perform booking.emit(null, 'partner_invoice_returned', array['partner'], jsonb_build_object('reason', left(btrim(p_reason), 1000)), null, p_payout);
  return 'returned';
end $$;

-- partner_bookings(): the same as before, plus the state of the invoice on each statement.
create or replace function public.partner_bookings() returns jsonb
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
    'payouts', coalesce((select jsonb_agg(to_jsonb(p) - 'notices' || jsonb_build_object('invoice', v.status) order by p.month desc) from public.booking_payouts p
      left join public.partner_invoices v on v.payout_id = p.id
      where p.partner_id = auth.uid() and (not p.is_test or booking.sees_test(auth.uid()))), '[]'),
    'bank', (select details from public.partner_bank_accounts where partner_id = auth.uid()))
  where auth.uid() is not null $$;

revoke execute on all functions in schema booking from public;
do $$ declare f text; begin
  foreach f in array array['partner_invoice(bigint)', 'partner_invoice_send(bigint,text,text,text,text,text)', 'partner_invoice_return(bigint,text)'] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
