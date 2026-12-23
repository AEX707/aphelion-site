// Shared by my-bookings.html (agency), partner-dashboard.html (partner) and admin.html:
// calling the booking functions of the database, small dialogs, dates and labels.
// Needs supabaseClient on the page.
(function () {
  const t = s => (window.AEX_t ? window.AEX_t(s) : s);
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const yen = n => '¥' + Math.round(Number(n) || 0).toLocaleString('ja-JP');
  const ref = id => 'AEX-' + String(id).padStart(4, '0');
  const locale = () => { const l = window.AEX_getLanguage ? window.AEX_getLanguage() : 'en'; return l === 'en' ? 'en-GB' : l; };
  const day = d => d ? new Date(d + 'T00:00:00+09:00').toLocaleDateString(locale(), { timeZone: 'Asia/Tokyo', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : '—';
  const moment = d => new Date(d).toLocaleString(locale(), { timeZone: 'Asia/Tokyo', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const LABELS = {
    pending: 'Waiting for partner', accepted: 'Awaiting payment', confirmed: 'Confirmed', completed: 'Completed',
    no_show: 'No-show', declined: 'Declined', expired: 'No answer', cancelled: 'Cancelled'
  };
  const pill = s => `<span class="bk-pill ${esc(s)}">${esc(t(LABELS[s] || s))}</span>`;

  async function rpc(fn, args) {
    const { data, error } = await supabaseClient.rpc(fn, args || {});
    if (error) throw new Error(t(error.message));
    return data;
  }

  // Small dialog. fields: [{ name, label, type, value, min, max, required, options, hint }]
  // Resolves with the values, or null when closed.
  function ask({ title, html, fields, ok, cancel, danger, onChange }) {
    return new Promise(resolve => {
      const dlg = document.createElement('dialog');
      dlg.className = 'bk-dialog';
      dlg.innerHTML = `<form method="dialog"><h3>${esc(title)}</h3><div class="bk-body">${html || ''}</div>
        ${(fields || []).map(f => f.type === 'checkbox'
          ? `<label class="bk-check"><input type="checkbox" name="${esc(f.name)}"> <span>${esc(f.label)}</span></label>`
          : `<label>${esc(f.label)}${f.type === 'textarea' ? `<textarea name="${esc(f.name)}" rows="3">${esc(f.value)}</textarea>`
            : f.type === 'select' ? `<select name="${esc(f.name)}">${f.options.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('')}</select>`
            : `<input type="${esc(f.type || 'text')}" name="${esc(f.name)}" value="${esc(f.value)}"${f.min != null ? ` min="${esc(f.min)}"` : ''}${f.max != null ? ` max="${esc(f.max)}"` : ''}${f.required ? ' required' : ''}>`}${f.hint ? `<small>${esc(f.hint)}</small>` : ''}</label>`).join('')}
        <div class="bk-actions"><button type="button" class="btn btn-outline" data-x>${esc(cancel || t('Close'))}</button>${ok ? `<button type="submit" class="btn btn-primary${danger ? ' bk-danger' : ''}">${esc(ok)}</button>` : ''}</div></form>`;
      document.body.appendChild(dlg);
      const form = dlg.querySelector('form');
      const read = () => { const v = {}; (fields || []).forEach(f => { const el = form.elements[f.name]; v[f.name] = f.type === 'checkbox' ? el.checked : el.value.trim(); }); return v; };
      const done = v => { resolve(v); dlg.remove(); };
      dlg.querySelector('[data-x]').addEventListener('click', () => done(null));
      dlg.addEventListener('cancel', e => { e.preventDefault(); done(null); });
      form.addEventListener('submit', e => { e.preventDefault(); done(read()); });
      if (onChange) { const run = () => onChange(read(), dlg.querySelector('.bk-body')); form.addEventListener('change', run); run(); }
      dlg.showModal();
    });
  }

  const css = document.createElement('style');
  css.textContent = `
    .bk-pill { display:inline-block; padding:4px 12px; border-radius:20px; font-size:11px; font-weight:700; letter-spacing:.3px; background:#E5E7EB; color:#374151; white-space:nowrap; }
    .bk-pill.pending { background:#fde68a; color:#6b4e00; } .bk-pill.accepted { background:#fed7aa; color:#7c2d12; }
    .bk-pill.confirmed { background:#bbf7d0; color:#14532d; } .bk-pill.completed { background:#dbeafe; color:#1e3a8a; }
    .bk-pill.declined, .bk-pill.expired, .bk-pill.cancelled, .bk-pill.no_show { background:#fecaca; color:#7f1d1d; }
    .bk-pill.test { background:#ede9fe; color:#4c1d95; }
    .bk-card { background:var(--panel, #fff); border:1px solid var(--border-soft, #ddd); border-radius:16px; padding:18px 20px; margin:0 0 14px; }
    .bk-card h4 { margin:0 0 6px; font-size:17px; color:var(--wood, #15213D); } .bk-top { display:flex; gap:8px; flex-wrap:wrap; align-items:center; margin-bottom:8px; font-size:12px; color:var(--muted, #6B7280); }
    .bk-facts { display:flex; flex-wrap:wrap; gap:4px 18px; font-size:14px; } .bk-facts b { font-weight:600; }
    .bk-note { font-size:13px; color:var(--muted, #6B7280); margin-top:8px; white-space:pre-line; overflow-wrap:anywhere; }
    .bk-next { margin-top:10px; padding:10px 14px; border-radius:10px; background:#FBF6EA; border:1px solid rgba(201,169,97,.55); font-size:14px; color:#1F2937; }
    .bk-buttons { display:flex; flex-wrap:wrap; gap:8px; margin-top:12px; }
    .bk-buttons button, .bk-buttons a { border:1px solid rgba(21,33,61,.3); background:#fff; color:#15213D; border-radius:20px; padding:9px 16px; font:600 13px var(--sans, system-ui); cursor:pointer; text-decoration:none; }
    .bk-buttons .go { background:#1f7a4d; border-color:#1f7a4d; color:#fff; } .bk-buttons .stop { color:#b42318; border-color:rgba(180,35,24,.5); }
    .bk-dialog { margin:auto; border:0; border-radius:18px; padding:24px; width:min(480px, calc(100vw - 32px)); max-height:88vh; overflow:auto; color:#1F2937; background:#fff; box-shadow:0 30px 80px rgba(0,0,0,.35); }
    .bk-dialog::backdrop { background:rgba(8,12,24,.6); } .bk-dialog h3 { margin:0 0 10px; font-size:22px; color:#15213D; }
    .bk-dialog .bk-body { font-size:14px; line-height:1.55; } .bk-dialog label { display:block; margin:14px 0 0; font-size:13px; font-weight:600; text-transform:none; letter-spacing:0; color:#374151; }
    .bk-dialog input:not([type=checkbox]), .bk-dialog select, .bk-dialog textarea { width:100%; margin-top:6px; } .bk-dialog small { display:block; font-weight:400; color:#6B7280; margin-top:4px; }
    .bk-dialog .bk-check { display:flex; gap:8px; align-items:flex-start; font-weight:400; } .bk-dialog .bk-check input { width:auto; margin-top:3px; }
    .bk-actions { display:flex; gap:10px; justify-content:flex-end; flex-wrap:wrap; margin-top:20px; } .bk-danger { background:#b42318 !important; border-color:#b42318 !important; color:#fff !important; }
    .bk-table { width:100%; border-collapse:collapse; font-size:13px; margin-top:8px; } .bk-table td, .bk-table th { text-align:left; padding:7px 6px; border-bottom:1px solid var(--border-soft, #ddd); vertical-align:top; }
    .bk-table .r { text-align:right; white-space:nowrap; font-variant-numeric:tabular-nums; }`;
  document.head.appendChild(css);

  window.BK = { t, esc, yen, ref, day, moment, pill, LABELS, rpc, ask };
})();
