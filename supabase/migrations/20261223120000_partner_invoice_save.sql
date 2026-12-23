-- The partner chooses whether we keep the name, address, registration number and bank account for the next invoice.
-- Not kept = the saved data is deleted. The invoice itself always keeps what was written on it.

-- The same as before, plus "save": how the checkbox starts (ticked, unless the partner chose not to save last time).
create or replace function public.partner_invoice(p_payout bigint) returns jsonb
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
    'save', a.partner_id is not null or not exists (select 1 from public.partner_invoices n join public.booking_payouts o on o.id = n.payout_id where o.partner_id = p.partner_id),
    'figures', coalesce(i.figures, booking.invoice_figures(p.id)));
end $$;

-- The same as before, plus p_save. Dropped first: two versions side by side would be ambiguous for the API.
drop function public.partner_invoice_send(bigint, text, text, text, text, text);
create function public.partner_invoice_send(p_payout bigint, p_number text, p_name text, p_address text, p_registration_no text, p_bank text, p_save boolean default true) returns text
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

  if p_save then
    insert into public.partner_bank_accounts as a (partner_id, details, invoice_name, invoice_address, registration_no)
    values (p.partner_id, p_bank, p_name, p_address, reg)
    on conflict (partner_id) do update set details = excluded.details, invoice_name = excluded.invoice_name, invoice_address = excluded.invoice_address,
      registration_no = excluded.registration_no, updated_at = now();
  else
    delete from public.partner_bank_accounts where partner_id = p.partner_id;
  end if;
  insert into public.partner_invoices (payout_id, number, issued_on, issuer_name, issuer_address, registration_no, bank_details, recipient, figures)
  values (p.id, p_number, booking.today(), p_name, p_address, reg, p_bank,
    jsonb_build_object('name', coalesce(s.issuer_name, 'Aphelion Expeditions'), 'address', s.issuer_address), booking.invoice_figures(p.id))
  on conflict (payout_id) do update set number = excluded.number, issued_on = excluded.issued_on, issuer_name = excluded.issuer_name, issuer_address = excluded.issuer_address,
    registration_no = excluded.registration_no, bank_details = excluded.bank_details, recipient = excluded.recipient, figures = excluded.figures,
    status = 'sent', return_reason = null, sent_at = now();
  perform booking.emit(null, 'partner_invoice', array['team'], jsonb_build_object('number', p_number, 'registered', reg is not null, 'again', old is not null), null, p.id);
  return 'sent';
end $$;
revoke execute on function public.partner_invoice_send(bigint, text, text, text, text, text, boolean) from public, anon;
grant execute on function public.partner_invoice_send(bigint, text, text, text, text, text, boolean) to authenticated;

-- The same as before, but a bank account written on the sent invoice counts too.
create or replace function public.booking_worker_claim(p_limit int default 20) returns setof jsonb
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
    'has_bank', exists (select 1 from public.partner_bank_accounts k where k.partner_id = p.id)
      or exists (select 1 from public.partner_invoices n where n.payout_id = o.id and n.status = 'sent'))
  from c cross join public.booking_settings s
  left join public.bookings b on b.id = c.booking_id
  left join public.tours t on t.id = b.tour_id
  left join public.booking_invoices v on v.id = c.invoice_id
  left join public.booking_payouts o on o.id = c.payout_id
  left join public.partners p on p.id = coalesce(o.partner_id, b.partner_id)
  cross join lateral (select s.mode <> 'live' or coalesce(b.is_test, o.is_test, v.is_test, true) as is_test) x
  order by c.id;
end $$;
