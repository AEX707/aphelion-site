// Partner dashboard, tab "Bookings": answer requests within 48 hours, see confirmed
// bookings, monthly payout statements, bank account.
(function () {
  const { t, esc, yen, ref, day, moment, pill, rpc, ask } = window.BK;
  let D = null;

  const msg = (text, ok) => {
    const el = document.getElementById('bkMsg');
    el.textContent = text; el.className = 'status-msg ' + (ok ? 'ok' : 'err');
    clearTimeout(msg.t); msg.t = setTimeout(() => { el.className = 'status-msg'; }, 8000);
  };
  const guests = b => b.guests + ' ' + t(b.guests === 1 ? 'guest' : 'guests') + (b.children ? ' (' + t('children') + ': ' + b.children + ')' : '');

  async function load() {
    try { D = await rpc('partner_bookings'); } catch (e) { msg(t('Could not load your bookings.') + ' ' + e.message, false); return; }
    render();
  }
  window.loadPartnerBookings = load;

  function card(b) {
    const c = b.change_from, open = b.status === 'pending';
    return `<div class="bk-card">
      <div class="bk-top">${pill(b.status)}${b.is_test ? '<span class="bk-pill test">TEST</span>' : ''}<span>${ref(b.id)}</span></div>
      <h4>${esc(b.tour)}</h4>
      <div class="bk-facts"><span>📅 <b>${esc(day(b.date))}</b>${b.start_time ? ' ' + esc(b.start_time) : ''}</span><span>👥 <b>${esc(guests(b))}</b></span>
        <span>🏢 ${esc(b.agency || '')}</span><span>${esc(t('You receive'))}: <b>${yen(b.payout)}</b></span></div>
      ${b.meeting_point ? `<div class="bk-note">📍 ${esc(b.meeting_point)}</div>` : ''}
      ${b.notes ? `<div class="bk-note">💬 ${esc(b.notes)}</div>` : ''}
      ${b.guest_info ? `<div class="bk-note">🪪 ${esc(b.guest_info)}</div>` : ''}
      ${c ? `<div class="bk-next">${esc(t('The agency asks for a change. Present booking:'))} <b>${esc(day(c.requested_date))}${c.start_time ? ' ' + esc(c.start_time) : ''}, ${esc(c.travelers)} ${esc(t('guests'))}</b></div>` : ''}
      ${open ? `<div class="bk-next">⏳ ${esc(t('Please answer by'))} <b>${esc(moment(b.due_at))}</b></div>` : ''}
      <div class="bk-buttons">
        ${open ? `<button class="go" data-do="accept" data-id="${b.id}">✓ ${esc(t('Accept'))}</button><button class="stop" data-do="decline" data-id="${b.id}">${esc(t('Decline'))}</button>` : ''}
        ${b.status === 'confirmed' && !b.started ? `${b.has_plan_b ? `<button data-do="planb" data-id="${b.id}">☔ ${esc(t('Switch to Plan B'))}</button>` : ''}<button class="stop" data-do="cancel" data-id="${b.id}">${esc(t('I have to cancel'))}</button>` : ''}
        ${(b.status === 'confirmed' || b.status === 'completed') && b.started && !b.on_statement ? `<button data-do="noshow" data-id="${b.id}">${esc(t('Guests did not come'))}</button>` : ''}
      </div></div>`;
  }

  function render() {
    const b = D.bookings, by = (...s) => b.filter(x => s.includes(x.status));
    const wait = by('pending'), next = by('accepted', 'confirmed'), past = by('completed', 'no_show', 'cancelled', 'declined', 'expired').reverse();
    const badge = document.getElementById('bkBadge');
    if (badge) { badge.textContent = wait.length || ''; badge.style.display = wait.length ? '' : 'none'; }
    const block = (title, list, empty) => `<h3 style="margin:26px 0 12px;">${esc(t(title))} (${list.length})</h3>${list.map(card).join('') || `<p class="empty">${esc(t(empty))}</p>`}`;
    document.getElementById('partnerBookings').innerHTML =
      block('Requests to answer', wait, 'No open requests.') + block('Upcoming', next, 'No upcoming bookings yet.') +
      `<h3 style="margin:30px 0 12px;">${esc(t('Payouts'))}</h3>
       <div class="bk-card"><b>${esc(t('Your bank account'))}</b><div class="bk-note">${D.bank ? esc(D.bank) : '⚠️ ' + esc(t('Please add your bank account, so that we can pay you.'))}</div>
         <div class="bk-buttons"><button data-do="bank">${esc(t(D.bank ? 'Change' : 'Add bank account'))}</button></div></div>
       ${D.payouts.map(p => `<div class="bk-card"><div class="bk-top"><span class="bk-pill ${p.status === 'paid' ? 'confirmed' : 'pending'}">${esc(t(p.status === 'paid' ? 'Paid' : 'To be paid'))}</span>${p.is_test ? '<span class="bk-pill test">TEST</span>' : ''}<span>${esc(p.month.slice(0, 7))}</span></div>
         <h4>${yen(p.amount)}</h4><div class="bk-note">${p.status === 'paid' ? esc(t('Paid on')) + ' ' + esc(day(p.paid_on)) : esc(t('We pay by')) + ' ' + esc(day(p.due_on))}</div>
         <table class="bk-table"><tbody>${p.lines.map(l => `<tr><td>${ref(l.booking_id)}</td><td>${esc(l.date)}</td><td>${esc(l.tour)}</td><td class="r">${yen(l.gross)}</td><td class="r"><b>${yen(l.amount)}</b></td></tr>`).join('')}</tbody></table>
         ${p.invoice === 'returned' ? `<div class="bk-next">${esc(t('Please correct your invoice and send it again.'))}</div>` : ''}
         <div class="bk-buttons"><a href="partner-invoice.html?payout=${Number(p.id)}"${p.invoice === 'sent' ? '' : ' class="go"'}>${p.invoice === 'sent' ? '✓ ' : ''}${esc(t(p.invoice === 'sent' ? 'Invoice sent' : p.invoice === 'returned' ? 'Correct the invoice' : 'Create invoice'))}</a></div></div>`).join('') || `<p class="empty">${esc(t('No payouts yet. On the 1st of each month you get a statement here and can send us your invoice with one button. We pay by the end of the month.'))}</p>`}` +
      (past.length ? `<details style="margin-top:26px;"><summary style="cursor:pointer; font-weight:600;">${esc(t('Past and closed'))} (${past.length})</summary><div style="margin-top:12px;">${past.map(card).join('')}</div></details>` : '');
  }

  const DO = {
    async accept(b) {
      const fields = [];
      if (!b.start_time) fields.push({ name: 'time', label: t('Start time'), type: 'time', required: true });
      if (!b.meeting_point) fields.push({ name: 'place', label: t('Meeting point'), required: true });
      fields.push({ name: 'note', label: t('Message for the agency (optional)'), type: 'textarea' });
      const v = await ask({ title: t('Accept this booking?'), html: `<p><b>${esc(b.tour)}</b><br>${esc(day(b.date))} ${esc(b.start_time || '')} · ${esc(guests(b))}</p><p>${esc(t('We then send the invoice to the agency. The booking is confirmed when it is paid, and we write to you at once.'))}</p>`, fields, ok: t('Accept') });
      if (!v) return;
      await rpc('booking_reply', { p_id: b.id, p_accept: true, p_start_time: v.time || null, p_meeting_point: v.place || null, p_note: v.note || null });
      return t('Accepted. Thank you!');
    },
    async decline(b) {
      const v = await ask({ title: t('Decline this request?'), html: b.change_from ? `<p>${esc(t('The booking stays as it was before the change.'))}</p>` : '', fields: [{ name: 'note', label: t('Reason (optional)'), type: 'textarea' }], ok: t('Decline'), danger: true });
      if (!v) return;
      await rpc('booking_reply', { p_id: b.id, p_accept: false, p_note: v.note || null });
      return t('Declined. We will offer the agency something else.');
    },
    async cancel(b) {
      const v = await ask({ title: t('Cancel a confirmed booking?'), html: `<p>${esc(t('The agency gets a full refund and you receive no payout. Please cancel only for serious reasons.'))}</p>`, fields: [{ name: 'why', label: t('Reason'), type: 'textarea' }], ok: t('Cancel booking'), danger: true });
      if (!v) return;
      await rpc('booking_cancel', { p_id: b.id, p_reason: v.why || null });
      return t('The booking is cancelled.');
    },
    async planb(b) {
      if (!await ask({ title: t('Switch to Plan B'), html: `<p>${esc(t('Same price, same booking. We tell the agency at once.'))}</p>`, ok: t('Switch to Plan B') })) return;
      await rpc('booking_plan_b', { p_id: b.id });
      return t('The agency has been told about Plan B.');
    },
    async noshow(b) {
      if (!await ask({ title: t('Guests did not come'), html: `<p>${esc(t('The agency gets no refund and you receive your full payout.'))}</p>`, ok: t('Confirm no-show') })) return;
      await rpc('booking_no_show', { p_id: b.id });
      return t('Saved.');
    },
    async bank() {
      const v = await ask({ title: t('Your bank account'), html: `<p>${esc(t('Bank, branch, account type, account number, account holder (katakana).'))}</p>`, fields: [{ name: 'd', label: t('Bank account'), type: 'textarea', value: D.bank || '' }], ok: t('Save') });
      if (!v || !v.d) return;
      const { error } = await supabaseClient.from('partner_bank_accounts').upsert({ partner_id: currentUserId, details: v.d, updated_at: new Date().toISOString() });
      if (error) throw new Error(error.message);
      return t('Saved.');
    }
  };
  document.getElementById('partnerBookings').addEventListener('click', async e => {
    const btn = e.target.closest('[data-do]');
    if (!btn) return;
    try {
      const done = await DO[btn.dataset.do](D.bookings.find(x => x.id === Number(btn.dataset.id)));
      if (done) { msg(done, true); await load(); if (typeof loadStats === 'function') loadStats(); }
    } catch (err) { msg(err.message, false); load(); }
  });
})();
