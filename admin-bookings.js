// Admin panel, tab "Bookings": the whole life of a booking. Every step is a function of the
// database (booking_reply, booking_record_payment, booking_cancel ...), which checks the rules,
// calculates the money and queues the emails and Telegram messages.
(function () {
  const { esc, yen, ref, day, moment, pill, rpc, ask } = window.BK;
  const list = document.getElementById('bookingList');
  let D = null, filter = 'open', loading = 0;

  const WHO = { agency: 'the agency', partner: 'the partner', weather: 'bad weather', aphelion: 'Aphelion', unpaid: 'not paid in time' };
  const OPEN = ['pending', 'accepted', 'confirmed'];
  const FILTERS = [
    ['open', 'Open', b => OPEN.includes(b.status) || Number(b.refund_due) > 0],
    ['action', 'Needs action', b => needs(b).length > 0],
    ['past', 'Past and closed', b => !OPEN.includes(b.status)],
    ['all', 'All', () => true]
  ];
  const guests = b => `${b.travelers} guest${Number(b.travelers) === 1 ? '' : 's'}${b.children ? ` (children: ${b.children})` : ''}`;
  const invoicesOf = b => D.items.filter(i => i.booking_id === b.id).map(i => D.invoices.find(v => v.id === i.invoice_id)).filter(Boolean);
  const partnerName = b => b.partner_id ? (D.partners[b.partner_id] || 'unknown partner') : 'Aphelion';
  const started = b => b.requested_date && new Date(`${b.requested_date}T${(b.start_time || '00:00').padStart(5, '0')}:00+09:00`) <= new Date();

  // What a person has to do for this booking.
  function needs(b) {
    const out = [];
    if (b.status === 'pending' && !b.partner_id) out.push('Our own tour: please accept or decline.');
    if (Number(b.refund_due) > 0) out.push(`Send the refund of ${yen(b.refund_due)} to ${b.company || b.email}, then press “Refund sent”.`);
    if ((b.status === 'declined' || b.status === 'expired') && Date.now() - new Date(b.partner_due_at) < 7 * 864e5) out.push('Offer the agency another date or tour.');
    if (D.events.some(e => e.booking_id === b.id && e.status === 'failed')) out.push('A message could not be delivered: see “Messages”.');
    return out;
  }

  async function read(table, cols, order) {
    let q = supabaseClient.from(table).select(cols || '*');
    if (order) q = q.order(order, { ascending: false });
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return data;
  }

  async function load() {
    const mine = ++loading;
    try {
      const [bookings, invoices, items, payments, payouts, events, partners, settings, banks, tours, partnerInvoices] = await Promise.all([
        read('bookings', '*', 'created_at'), read('booking_invoices', '*', 'id'), read('booking_invoice_items'), read('booking_payments', '*', 'id'),
        read('booking_payouts', '*', 'month'), read('booking_events', '*', 'id'), read('partners', 'id,company_name'), read('booking_settings'),
        read('partner_bank_accounts'), read('tours', 'id,plan_b'), read('partner_invoices')]);
      if (mine !== loading) return;
      D = { partnerInvoices: Object.fromEntries(partnerInvoices.map(i => [i.payout_id, i])), bookings, invoices, items, payments, payouts, events, settings: settings[0] || {},
        partners: Object.fromEntries(partners.map(p => [p.id, p.company_name])), banks: Object.fromEntries(banks.map(b => [b.partner_id, b.details])),
        planB: new Set(tours.filter(t => (t.plan_b || '').trim()).map(t => t.id)) };
      render();
    } catch (e) {
      if (mine === loading) list.innerHTML = `<p style="color:#b42318;">Could not load bookings: ${esc(e.message)}</p>`;
    }
  }
  window.loadBookings = load;
  if (adminUnlocked) load();

  function stateLine(b) {
    const inv = invoicesOf(b).find(v => v.status === 'open');
    if (b.status === 'pending') return `${b.change_from ? 'Change requested. ' : ''}${esc(partnerName(b))} has until <b>${esc(moment(b.partner_due_at))}</b> to answer.`;
    if (b.status === 'accepted') return inv ? `Waiting for payment of <b>${yen(inv.amount - inv.paid_amount)}</b> by <b>${esc(day(inv.due_on))}</b>.` : 'Accepted. Waiting for the other partners of this trip.';
    if (b.status === 'confirmed' && inv) return `Balance of <b>${yen(inv.amount - inv.paid_amount)}</b> due by <b>${esc(day(inv.due_on))}</b>.`;
    if (b.status === 'cancelled') return `Cancelled by ${esc(WHO[b.cancelled_by] || '—')}${b.cancel_reason ? ': ' + esc(b.cancel_reason) : '.'}`;
    return '';
  }

  function card(b) {
    const inv = invoicesOf(b), todo = needs(b), c = b.change_from, line = stateLine(b);
    const failed = D.events.filter(e => e.booking_id === b.id && e.status === 'failed').length;
    const btn = (act, label, cls) => `<button type="button"${cls ? ` class="${cls}"` : ''} data-do="${act}" data-id="${b.id}">${label}</button>`;
    return `<div class="bk-card">
      <div class="bk-top">${pill(b.status)}${b.is_test ? '<span class="bk-pill test">TEST</span>' : ''}<b>${ref(b.id)}</b>${b.trip_ref ? `<span>trip ${esc(b.trip_ref)}</span>` : ''}<span>received ${esc(moment(b.created_at))}</span></div>
      <h4>${esc(b.tour_name)}</h4>
      <div class="bk-facts"><span>📅 <b>${esc(day(b.requested_date))}</b> ${esc(b.start_time || '')}</span><span>👥 <b>${esc(guests(b))}</b></span><span>🏢 ${esc(b.company || '')} · ${esc(b.email)}</span><span>🤝 ${esc(partnerName(b))}</span></div>
      <div class="bk-facts" style="margin-top:6px;"><span>Price <b>${yen(b.total_amount)}</b></span><span>Received <b>${yen(b.paid_amount)}</b></span>${Number(b.refunded_amount) ? `<span>Refunded <b>${yen(b.refunded_amount)}</b></span>` : ''}${Number(b.fee_amount) ? `<span>Cancellation fee kept <b>${yen(b.fee_amount)}</b></span>` : ''}<span>Our commission <b>${Math.round(b.commission_rate * 1000) / 10}%</b></span></div>
      ${b.meeting_point ? `<div class="bk-note">📍 ${esc(b.meeting_point)}</div>` : ''}${b.details ? `<div class="bk-note">💬 ${esc(b.details)}</div>` : ''}${b.guest_info ? `<div class="bk-note">🪪 ${esc(b.guest_info)}</div>` : ''}${b.partner_note ? `<div class="bk-note">🤝 ${esc(b.partner_note)}</div>` : ''}
      ${c ? `<div class="bk-note">Before the change: ${esc(day(c.requested_date))} ${esc(c.start_time || '')}, ${esc(c.travelers)} guests, ${yen(c.total_amount)}</div>` : ''}
      ${line ? `<div class="bk-note">${line}</div>` : ''}
      ${todo.map(x => `<div class="bk-next">🟡 ${esc(x)}</div>`).join('')}
      <div class="bk-buttons">
        ${b.status === 'pending' ? btn('accept', b.partner_id ? 'Accept for the partner' : 'Accept', b.partner_id ? '' : 'go') + btn('decline', 'Decline', 'stop') : ''}
        ${inv.filter(v => v.status === 'open').map(v => `<button type="button" class="go" data-do="pay" data-id="${b.id}" data-invoice="${v.id}">Payment received · ${esc(v.number)}</button>`).join('')}
        ${Number(b.refund_due) > 0 ? btn('refund', 'Refund sent', 'go') : ''}
        ${inv.filter(v => v.status !== 'void').map(v => `<a href="invoice.html?id=${Number(v.id)}">Invoice ${esc(v.number)}</a>`).join('')}
        ${b.status === 'accepted' || b.status === 'confirmed' ? btn('change', 'Change') : ''}
        ${b.status === 'confirmed' && D.planB.has(b.tour_id) ? btn('planb', '☔ Plan B') : ''}
        ${(b.status === 'confirmed' || b.status === 'completed') && started(b) && !b.payout_id ? btn('noshow', 'No-show') : ''}
        ${btn('messages', `Messages${failed ? ` (${failed} failed)` : ''}`)}
        ${OPEN.includes(b.status) ? btn('cancel', 'Cancel booking', 'stop') : ''}
        ${b.is_test || !Number(b.paid_amount) ? btn('remove', 'Delete', 'stop') : ''}
      </div></div>`;
  }

  function payoutCard(p) {
    const inv = D.partnerInvoices[p.id];
    const bank = inv && inv.status === 'sent' ? inv.bank_details : D.banks[p.partner_id];
    return `<div class="bk-card"><div class="bk-top"><span class="bk-pill ${p.status === 'paid' ? 'confirmed' : 'accepted'}">${p.status === 'paid' ? 'Paid' : 'To pay'}</span>${p.is_test ? '<span class="bk-pill test">TEST</span>' : ''}<span>${esc(p.month.slice(0, 7))}</span></div>
      <h4>${esc(D.partners[p.partner_id] || 'partner')} · ${yen(p.amount)}</h4>
      <div class="bk-facts"><span>Bookings <b>${yen(p.gross)}</b></span><span>Our commission <b>${yen(p.commission)}</b></span><span>${p.status === 'paid' ? 'Paid on' : 'Pay by'} <b>${esc(day(p.status === 'paid' ? p.paid_on : p.due_on))}</b></span></div>
      <div class="bk-note">🏦 ${bank ? esc(bank) : 'No bank account yet. The partner writes it on the invoice or adds it in the dashboard, tab “Bookings”.'}</div>
      <table class="bk-table"><tbody>${p.lines.map(l => `<tr><td>${ref(l.booking_id)}</td><td>${esc(l.date)}</td><td>${esc(l.tour)}</td><td class="r">${yen(l.gross)}</td><td class="r"><b>${yen(l.amount)}</b></td></tr>`).join('')}</tbody></table>
      <div class="bk-note">🧾 ${!inv ? 'The partner has not sent an invoice yet.' : inv.status === 'sent' ? `Invoice <b>${esc(inv.number)}</b> received ${esc(moment(inv.sent_at))}${inv.registration_no ? ' · ' + esc(inv.registration_no) : ' · no registration number'}` : `Invoice sent back: ${esc(inv.return_reason)}`}</div>
      <div class="bk-buttons">${inv && inv.status === 'sent' ? `<a href="partner-invoice.html?payout=${Number(p.id)}">Partner invoice</a><button type="button" data-do="returnInvoice" data-payout="${p.id}">Send back for correction</button>` : ''}${p.status === 'open' ? `<button type="button" class="go" data-do="payout" data-payout="${p.id}">Payout sent</button>` : ''}</div></div>`;
  }

  function render() {
    const s = D.settings, f = FILTERS.find(x => x[0] === filter), rows = D.bookings.filter(f[2]);
    const failed = D.events.filter(e => e.status === 'failed'), openPayouts = D.payouts.filter(p => p.status === 'open'), paidPayouts = D.payouts.filter(p => p.status === 'paid');
    const missing = [!s.issuer_name && 'company name', !s.issuer_address && 'address', !s.bank_details && 'bank account'].filter(Boolean);
    list.innerHTML = `
      <div class="bk-card" style="border-width:2px;">
        <div class="bk-top">${s.mode === 'live' ? '<span class="bk-pill confirmed">LIVE</span>' : '<span class="bk-pill test">TEST MODE</span>'}</div>
        <div style="font-size:14px;">${s.mode === 'live' ? 'New bookings are real: agencies and partners receive the emails.' : `Every new booking is a test. All emails go only to <b>${esc(s.team_email)}</b>; agencies and partners receive nothing.`}</div>
        ${missing.length ? `<div class="bk-next">🟡 Missing on the invoices: ${missing.join(', ')}.</div>` : ''}
        <div class="bk-buttons"><button type="button" data-do="settings">Settings</button>${failed.length ? `<button type="button" class="stop" data-do="messages">${failed.length} failed message${failed.length === 1 ? '' : 's'}</button>` : ''}</div>
      </div>
      <div class="bk-buttons" style="margin:0 0 16px;">${FILTERS.map(([id, label, fn]) => `<button type="button" data-filter="${id}" aria-pressed="${id === filter}"${id === filter ? ' style="background:#15213D; color:#fff;"' : ''}>${label} (${D.bookings.filter(fn).length})</button>`).join('')}</div>
      ${rows.map(card).join('') || '<p style="color:var(--muted);">Nothing here.</p>'}
      <h2 style="font-size:24px; margin:34px 0 14px;">Payouts to partners</h2>
      ${openPayouts.map(payoutCard).join('') || '<p style="color:var(--muted);">Nothing to pay. Statements are made by themselves on the 1st of each month.</p>'}
      ${paidPayouts.length ? `<details><summary style="cursor:pointer; font-weight:600;">Paid (${paidPayouts.length})</summary><div style="margin-top:12px;">${paidPayouts.map(payoutCard).join('')}</div></details>` : ''}`;
    // the red number on the "Bookings" tab
    list.dataset.waiting = D.bookings.filter(b => needs(b).length).length + openPayouts.length;
  }

  const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
  const about = b => `<p><b>${esc(b.tour_name)}</b><br>${ref(b.id)} · ${esc(day(b.requested_date))} ${esc(b.start_time || '')} · ${esc(guests(b))}</p>`;

  const DO = {
    async accept(b) {
      const fields = [];
      if (!b.start_time) fields.push({ name: 'time', label: 'Start time', type: 'time', required: true });
      if (!b.meeting_point) fields.push({ name: 'place', label: 'Meeting point', required: true });
      fields.push({ name: 'note', label: 'Message for the agency (optional)', type: 'textarea' });
      const v = await ask({ title: 'Accept this booking?', html: about(b) + (b.partner_id ? '<p>Only when the partner has told you that the date is free.</p>' : ''), fields, ok: 'Accept' });
      if (!v) return;
      await rpc('booking_reply', { p_id: b.id, p_accept: true, p_start_time: v.time || null, p_meeting_point: v.place || null, p_note: v.note || null });
      return 'Accepted. The invoice goes to the agency by itself.';
    },
    async decline(b) {
      const v = await ask({ title: 'Decline this request?', html: about(b), fields: [{ name: 'note', label: 'Reason (optional)', type: 'textarea' }], ok: 'Decline', danger: true });
      if (!v) return;
      await rpc('booking_reply', { p_id: b.id, p_accept: false, p_note: v.note || null });
      return 'Declined.';
    },
    async pay(b, btn) {
      const inv = D.invoices.find(x => x.id === Number(btn.dataset.invoice)), rest = inv.amount - inv.paid_amount, all = inv.full_amount - inv.paid_amount;
      const v = await ask({ title: `Payment received · ${inv.number}`, html: `<p>${esc(inv.company || inv.email)}<br>To pay now: <b>${yen(rest)}</b>${all > rest ? `<br>Everything at once: <b>${yen(all)}</b>` : ''}</p>`,
        fields: [{ name: 'amount', label: 'Amount on our account (¥)', type: 'number', min: 1, max: all, value: rest, required: true }, { name: 'on', label: 'Received on', type: 'date', value: today(), max: today(), required: true },
          { name: 'short', label: 'The amount is a little short (bank charges): confirm the booking anyway', type: 'checkbox' }], ok: 'Save' });
      if (!v) return;
      const r = await rpc('booking_record_payment', { p_invoice: inv.id, p_amount: Number(v.amount), p_paid_on: v.on, p_accept_short: v.short });
      return parseInt(r, 10) ? 'Saved. The booking is confirmed; the agency and the partner get the confirmation.' : 'Saved.';
    },
    async refund(b) {
      const v = await ask({ title: 'Refund sent?', html: about(b) + `<p>Refund: <b>${yen(b.refund_due)}</b> to ${esc(b.company || b.email)}</p>`, fields: [{ name: 'on', label: 'Sent on', type: 'date', value: today(), max: today(), required: true }], ok: 'Refund sent' });
      if (!v) return;
      await rpc('booking_refund_sent', { p_id: b.id, p_paid_on: v.on });
      return 'Saved. The agency gets a message.';
    },
    async change(b) {
      const time = (b.start_time || '').padStart(5, '0');
      const v = await ask({ title: 'Change the booking', html: about(b) + '<p>Fewer guests: at once, under the cancellation policy. Anything else: the partner is asked first.</p>',
        fields: [{ name: 'date', label: 'Date', type: 'date', value: b.requested_date, required: true }, { name: 'time', label: 'Start time', type: 'time', value: b.start_time ? time : '' },
          { name: 'guests', label: 'Guests (with children)', type: 'number', min: 1, value: b.travelers, required: true }, { name: 'children', label: 'of these, children', type: 'number', min: 0, value: b.children }], ok: 'Send' });
      if (!v) return;
      const r = await rpc('booking_change', { p_id: b.id, p_date: v.date, p_start_time: v.time && v.time !== time ? v.time : null, p_guests: Number(v.guests), p_children: Number(v.children || 0) });
      return r === 'updated' ? 'Changed.' : 'The partner is asked now.';
    },
    async cancel(b) {
      const quotes = {};
      for (const by of ['agency', 'partner', 'weather', 'aphelion']) quotes[by] = await rpc('booking_cancel_quote', { p_id: b.id, p_by: by });
      const v = await ask({ title: 'Cancel this booking?', html: about(b) + '<p data-money></p>',
        fields: [{ name: 'by', label: 'Who cancels', type: 'select', options: [['agency', 'The agency'], ['partner', 'The partner'], ['weather', 'Bad weather'], ['aphelion', 'Aphelion']] }, { name: 'why', label: 'Reason (optional, the agency sees it)', type: 'textarea' }],
        ok: 'Cancel booking', cancel: 'Keep booking', danger: true,
        onChange: (x, body) => { const q = quotes[x.by]; body.querySelector('[data-money]').innerHTML = Number(b.paid_amount) > 0 ? `Refund to the agency: <b>${yen(q.refund)}</b><br>Kept as cancellation fee: <b>${yen(q.fee)}</b>` : 'Nothing has been paid yet, so there is nothing to refund.'; } });
      if (!v) return;
      const q = await rpc('booking_cancel', { p_id: b.id, p_by: v.by, p_reason: v.why || null });
      return 'Cancelled.' + (Number(q.refund) > 0 ? ` Please send the refund of ${yen(q.refund)}.` : '');
    },
    async planb(b) {
      if (!await ask({ title: 'Switch to Plan B?', html: about(b) + '<p>Same price. The agency and the partner get a message.</p>', ok: 'Switch' })) return;
      await rpc('booking_plan_b', { p_id: b.id });
      return 'The agency and the partner have been told.';
    },
    async noshow(b) {
      if (!await ask({ title: 'The guests did not come?', html: about(b) + '<p>No refund for the agency, full payout for the partner.</p>', ok: 'Confirm no-show' })) return;
      await rpc('booking_no_show', { p_id: b.id });
      return 'Saved.';
    },
    async remove(b) {
      if (!await ask({ title: 'Delete this booking?', html: about(b) + '<p>It disappears without any message. This cannot be undone.</p>', ok: 'Delete', danger: true })) return;
      const { data, error } = await supabaseClient.from('bookings').delete().eq('id', b.id).select('id');
      if (error) throw new Error(error.message);
      if (!data.length) throw new Error('This booking could not be deleted.');
      return 'Deleted.';
    },
    async payout(_, btn) {
      const p = D.payouts.find(x => x.id === Number(btn.dataset.payout));
      const v = await ask({ title: 'Payout sent?', html: `<p>${esc(D.partners[p.partner_id] || 'partner')} · ${esc(p.month.slice(0, 7))}<br><b>${yen(p.amount)}</b></p>`, fields: [{ name: 'on', label: 'Sent on', type: 'date', value: today(), max: today(), required: true }], ok: 'Payout sent' });
      if (!v) return;
      await rpc('booking_payout_paid', { p_id: p.id, p_paid_on: v.on });
      return 'Saved. The partner gets a message.';
    },
    async returnInvoice(_, btn) {
      const v = await ask({ title: 'Send the invoice back?', html: '<p>The partner corrects it and sends it again.</p>', fields: [{ name: 'why', label: 'What to correct (the partner sees it)', type: 'textarea', required: true }], ok: 'Send back' });
      if (!v) return;
      await rpc('partner_invoice_return', { p_payout: Number(btn.dataset.payout), p_reason: v.why });
      return 'Sent back to the partner.';
    },
    async messages(b) {
      const rows = D.events.filter(e => b ? e.booking_id === b.id || (e.invoice_id && invoicesOf(b).some(v => v.id === e.invoice_id)) : e.status === 'failed');
      const bad = rows.filter(e => e.status === 'failed');
      const v = await ask({ title: b ? `Messages · ${ref(b.id)}` : 'Failed messages',
        html: rows.length ? `<table class="bk-table"><tbody>${rows.map(e => `<tr><td>${esc(moment(e.created_at))}</td><td>${esc(e.kind.replace(/_/g, ' '))}<br><small>${esc(e.audience === 'team' ? 'Telegram / our email' : e.audience)}${e.sent_to ? ' · ' + esc(e.sent_to) : ''}</small></td><td>${{ sent: '✓ sent', failed: '⚠️ failed', queued: 'waiting', sending: 'sending' }[e.status]}${e.error ? `<br><small>${esc(e.error)}</small>` : ''}</td></tr>`).join('')}</tbody></table>` : '<p>No messages yet.</p>',
        ok: bad.length ? 'Send the failed ones again' : null });
      if (!v) return;
      for (const e of bad) await rpc('booking_event_retry', { p_id: e.id });
      return 'Sending again.';
    },
    async settings() {
      const s = D.settings;
      const v = await ask({ title: 'Booking settings', fields: [
        { name: 'issuer_name', label: 'Company name on the invoice', value: s.issuer_name },
        { name: 'issuer_address', label: 'Company address', type: 'textarea', value: s.issuer_address },
        { name: 'registration_no', label: 'Invoice registration number (T + 13 digits)', value: s.registration_no },
        { name: 'bank_details', label: 'Bank account for payments', type: 'textarea', value: s.bank_details, hint: 'Bank, SWIFT, branch, account number, account holder' },
        { name: 'team_email', label: 'Our email', type: 'email', value: s.team_email, required: true },
        { name: 'live', label: s.mode === 'live' ? 'Go back to test mode' : 'Go live: new bookings are real, and agencies and partners receive emails', type: 'checkbox' }], ok: 'Save' });
      if (!v) return;
      if (v.registration_no && !/^T\d{13}$/.test(v.registration_no)) throw new Error('The registration number is T and 13 digits.');
      const goLive = v.live && s.mode !== 'live';
      if (goLive) {
        if (!v.issuer_name || !v.bank_details) throw new Error('Please fill in the company name and the bank account before going live.');
        if (!await ask({ title: 'Go live?', html: '<p>From now on new bookings are <b>real</b>. Agencies and partners receive real emails.</p>', ok: 'Yes, go live', danger: true })) return;
      }
      const patch = { issuer_name: v.issuer_name || null, issuer_address: v.issuer_address || null, registration_no: v.registration_no || null, bank_details: v.bank_details || null, team_email: v.team_email };
      if (v.live) patch.mode = goLive ? 'live' : 'test';
      const { data, error } = await supabaseClient.from('booking_settings').update(patch).eq('id', 1).select('id');
      if (error) throw new Error(error.message);
      if (!data.length) throw new Error('The settings could not be saved.');
      return 'Saved.';
    }
  };

  list.addEventListener('click', async e => {
    const f = e.target.closest('[data-filter]');
    if (f) { filter = f.dataset.filter; render(); return; }
    const btn = e.target.closest('[data-do]');
    if (!btn) return;
    try {
      const done = await DO[btn.dataset.do](D.bookings.find(x => x.id === Number(btn.dataset.id)), btn);
      if (!done) return;
      showBookingStatus(done, true);
      await load();
      if (window.loadAnalytics) window.loadAnalytics();
    } catch (err) { showBookingStatus(err.message, false); load(); }
  });
})();
