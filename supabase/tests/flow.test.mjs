// Booking rules, checked on a local Postgres with invented data (see base.sql).
// PGURL=postgres://postgres@127.0.0.1:5433/aex node --test supabase/tests/flow.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const ADMIN = 'a0000000-0000-0000-0000-000000000001', AG1 = 'b0000000-0000-0000-0000-000000000001', AG2 = 'b0000000-0000-0000-0000-000000000002',
  WAIT = 'b0000000-0000-0000-0000-000000000003', P1 = 'c0000000-0000-0000-0000-000000000001', P2 = 'c0000000-0000-0000-0000-000000000002';
const FOOD = 1, NINJA = 2, STRICT = 3, FLEX = 4, NONREF = 5, OWN = 6;
const db = new pg.Client({ connectionString: process.env.PGURL });
pg.types.setTypeParser(1700, Number); pg.types.setTypeParser(20, Number); pg.types.setTypeParser(1082, s => s);
let clock;                                                     // Japan time, moved by the tests
const at = s => { clock = s + ':00+09:00'; };

async function as(uid, sql, args = [], role = uid ? 'authenticated' : 'anon') {
  await db.query('begin');
  try {
    await db.query(`select set_config('booking.now', $1, true), set_config('request.jwt.claims', $2, true)`, [clock, JSON.stringify({ sub: uid || '', role })]);
    await db.query('set local role ' + role);
    const r = await db.query(sql, args);
    await db.query('commit');
    return r.rows;
  } catch (e) { await db.query('rollback'); throw e; }
}
const call = async (uid, fn, ...a) => (await as(uid, `select public.${fn}(${a.map((_, i) => '$' + (i + 1)).join(',')}) as r`, a))[0].r;
const root = async (sql, a) => (await db.query(sql, a)).rows;
const tick = async () => { await db.query('begin'); await db.query(`select set_config('booking.now', $1, true)`, [clock]); await db.query('select booking.tick()'); await db.query('commit'); };
const get = async id => (await root('select * from bookings where id = $1', [id]))[0];
const events = async id => (await root(`select kind || ':' || audience k from booking_events where booking_id = $1 order by id`, [id])).map(x => x.k);
async function book(uid, tour, date, guests, more = {}) {
  const row = { tour_id: tour, tour_name: 'x', email: 'x@y.zz', requested_date: date, travelers: String(guests), ...more };
  const k = Object.keys(row);
  await as(uid, `insert into bookings (${k}) values (${k.map((_, i) => '$' + (i + 1))})`, Object.values(row));
  return (await root('select max(id) id from bookings'))[0].id;
}
const invoiceOf = async id => (await root('select v.* from booking_invoices v join booking_invoice_items i on i.invoice_id = v.id where i.booking_id = $1 order by v.id desc limit 1', [id]))[0];
async function confirmed(tour, date, guests, more) {            // request -> accepted -> fully paid
  const id = await book(AG1, tour, date, guests, more);
  await call(ADMIN, 'booking_reply', id, true, '10:00', 'Here');
  const v = await invoiceOf(id);
  await call(ADMIN, 'booking_record_payment', v.id, v.full_amount);
  assert.equal((await get(id)).status, 'confirmed');
  return id;
}

before(async () => { await db.connect(); await root(`update partners set sees_test_bookings = true`); });
after(() => db.end());

test('who may send a request', async () => {
  at('2027-01-10T10:00');
  await assert.rejects(book(null, FOOD, '2027-02-01', 2));
  await assert.rejects(book(WAIT, FOOD, '2027-02-01', 2), /row-level security/);
  await assert.rejects(book(P1, FOOD, '2027-02-01', 2), /row-level security/);
  assert.ok(await book(AG1, FOOD, '2027-02-01', 2));
});
test('price, contact and state never come from the browser', async () => {
  const id = await book(AG1, FOOD, '2027-02-01', 3, { children: 1, unit_price: 1, total_amount: 1, paid_amount: 999, is_test: false, company: 'Fake', email: 'fake@x.yy', partner_id: P2, commission_rate: 1, payment_status: 'paid' });
  const b = await get(id);
  assert.deepEqual([b.total_amount, b.paid_amount, b.is_test, b.company, b.email, b.partner_id, b.commission_rate, b.payment_status],
    [28000, 0, true, 'Test Agency One', 'agency1@test.invalid', P1, 0.15, 'unpaid']);
});
test('chosen option and its child price', async () => {
  const b = await get(await book(AG1, NINJA, '2027-02-01', 3, { option_name: 'Full', children: 2 }));
  assert.equal(b.total_amount, 6600 + 2 * 6200); assert.equal(b.commission_rate, 0.18);
  assert.equal(b.tour_name, 'Test Ninja Class — Full'); assert.equal(b.start_time, null);
  await assert.rejects(book(AG1, NINJA, '2027-02-01', 1), /choose an option/);
  await assert.rejects(book(AG1, NINJA, '2027-02-01', 1, { option_name: 'Hack' }), /choose an option/);
});
test('limits: group size, past date, 3 days ahead, own limit of the tour', async () => {
  await assert.rejects(book(AG1, STRICT, '2027-02-01', 5), /up to 4/);
  await assert.rejects(book(AG1, STRICT, '2027-02-01', 1), /at least 2/);
  await assert.rejects(book(AG1, FOOD, '2027-01-09', 2), /at least 3 days/);
  await assert.rejects(book(AG1, FOOD, '2027-01-12', 2), /at least 3 days/);
  assert.ok(await book(AG1, FOOD, '2027-01-13', 2));
  await root('update tours set min_notice_days = 10 where id = $1', [FLEX]);
  await assert.rejects(book(AG1, FLEX, '2027-01-15', 2), /at least 10 days/);
  await root('update tours set min_notice_days = null where id = $1', [FLEX]);
  await assert.rejects(book(AG1, FOOD, '2027-02-01', 'abc'), /number of guests/);
  await assert.rejects(book(AG1, FOOD, '2027-02-01', 0), /number of guests/);
  await assert.rejects(book(AG1, FOOD, '2027-02-01', 2, { children: 3 }), /children/);
});
test('nobody can change status or money directly, internals are closed', async () => {
  const id = await book(AG1, FOOD, '2027-02-01', 2);
  for (const u of [AG1, P1, ADMIN]) await assert.rejects(as(u, `update bookings set status = 'confirmed' where id = ${id}`), /permission denied/);
  for (const u of [null, AG1, P1, ADMIN]) {
    await assert.rejects(as(u, 'select booking.tick()'), /permission denied/);
    await assert.rejects(as(u, 'select public.booking_worker_claim(5)'), /permission denied/);
    await assert.rejects(as(u, `select public.booking_worker_done(1, true)`), /permission denied/);
  }
  for (const t of ['bookings', 'booking_events', 'booking_invoices', 'booking_payments', 'booking_payouts', 'booking_settings'])
    for (const u of [AG1, P1]) assert.equal((await as(u, `select * from ${t}`)).length, 0, t);
  for (const u of [AG1, P1]) {
    await assert.rejects(call(u, 'booking_refund_sent', id), /not allowed/);
    await assert.rejects(call(u, 'booking_record_payment', 1, 100), /not allowed/);
    await assert.rejects(call(u, 'booking_payout_paid', 1), /not allowed/);
    await assert.rejects(call(u, 'booking_event_retry', 1), /not allowed/);
  }
  await assert.rejects(call(null, 'my_bookings'), /permission denied/);
});
test('one agency or partner cannot touch the bookings of another', async () => {
  const id = await book(AG1, FOOD, '2027-02-01', 2);
  await assert.rejects(call(P2, 'booking_reply', id, true), /not found/);
  await assert.rejects(call(AG1, 'booking_reply', id, true), /not found/);
  await assert.rejects(call(AG2, 'booking_cancel', id), /not found/);
  await assert.rejects(call(AG2, 'booking_cancel_quote', id), /not found/);
  await assert.rejects(call(AG2, 'booking_change', id, '2027-02-05'), /not found/);
  await assert.rejects(call(AG2, 'booking_guest_info', id, 'x'), /not found/);
  assert.ok(!(await call(AG2, 'my_bookings')).bookings.some(b => b.id === id));
  assert.ok(!(await call(P2, 'partner_bookings')).bookings.some(b => b.id === id));
  await call(P1, 'booking_reply', id, true);
  assert.equal(await call(AG2, 'booking_invoice', (await invoiceOf(id)).id), null);
});
test('a real partner does not see test bookings and gets no event with an address', async () => {
  await root('update partners set sees_test_bookings = false where id = $1', [P1]);
  const id = await book(AG1, FOOD, '2027-02-01', 2);
  assert.equal((await call(P1, 'partner_bookings')).bookings.length, 0);
  assert.equal((await call(P1, 'partner_stats')).bookings_total, 0);
  await assert.rejects(call(P1, 'booking_reply', id, true), /not found/);
  await as(P1, `update partners set sees_test_bookings = true where id = '${P1}'`);
  assert.equal((await root('select sees_test_bookings s from partners where id = $1', [P1]))[0].s, false);
  await root('update partners set sees_test_bookings = true where id = $1', [P1]);
});
test('partner accepts: missing time and place are required, full price inside 45 days, held 7 days', async () => {
  const id = await book(AG1, NINJA, '2027-02-01', 2, { option_name: 'Basic' });
  await assert.rejects(call(P2, 'booking_reply', id, true), /start time/);
  await assert.rejects(call(P2, 'booking_reply', id, true, '14:00'), /meeting point/);
  assert.equal(await call(P2, 'booking_reply', id, true, '14:00', 'Cafe door'), 'accepted');
  const v = await invoiceOf(id);
  assert.deepEqual([v.amount, v.full_amount, v.due_on, v.status], [7800, 7800, '2027-01-17', 'open']);
  await assert.rejects(call(P2, 'booking_reply', id, false), /already accepted/);
  assert.equal((await call(AG1, 'my_bookings')).bookings.find(b => b.id === id).meeting_point, null);   // address only after payment
  await call(ADMIN, 'booking_record_payment', v.id, 7800);
  const b = await get(id);
  assert.deepEqual([b.status, b.payment_status], ['confirmed', 'paid']);
  assert.equal((await call(AG1, 'my_bookings')).bookings.find(x => x.id === id).meeting_point, 'Cafe door');
  assert.deepEqual(await events(id), ['request:team', 'request:agency', 'request:partner', 'accepted:team', 'invoice:agency', 'payment:team', 'confirmed:agency', 'confirmed:partner']);
});
test('30% deposit, balance invoice 14 days before the due date, late reminder', async () => {
  at('2027-01-10T10:00');
  const id = await book(AG1, FOOD, '2027-04-30', 3);
  await call(P1, 'booking_reply', id, true);
  let v = await invoiceOf(id);
  assert.deepEqual([v.amount, v.full_amount], [9000, 30000]);
  await call(ADMIN, 'booking_record_payment', v.id, 9000);
  let b = await get(id);
  assert.deepEqual([b.status, b.payment_status, b.balance_due_on], ['confirmed', 'deposit', '2027-03-16']);
  at('2027-03-01T10:00'); await tick(); assert.equal((await invoiceOf(id)).kind, 'first');
  at('2027-03-02T10:00'); await tick(); await tick();
  v = await invoiceOf(id);
  assert.deepEqual([v.kind, v.amount, v.due_on], ['balance', 21000, '2027-03-16']);
  at('2027-03-15T10:00'); await tick();
  at('2027-03-17T10:00'); await tick(); await tick();
  const e = await events(id);
  assert.equal(e.filter(x => x === 'payment_reminder:agency').length, 1);
  assert.equal(e.filter(x => x === 'payment_late:team').length, 1);
  await call(ADMIN, 'booking_record_payment', v.id, 21000);
  assert.equal((await get(id)).payment_status, 'paid');
  at('2027-01-10T10:00');
});
test('exactly 45 days ahead is full price, 46 days is a deposit', async () => {
  for (const [d, now] of [['2027-02-24', 10000], ['2027-02-25', 3000]]) {
    const id = await book(AG1, FOOD, d, 1); await call(P1, 'booking_reply', id, true);
    assert.equal((await invoiceOf(id)).amount, now, d);
  }
});
test('agency may pay everything instead of the deposit; too much is refused', async () => {
  const id = await book(AG1, FOOD, '2027-04-30', 3); await call(P1, 'booking_reply', id, true);
  const v = await invoiceOf(id);
  await assert.rejects(call(ADMIN, 'booking_record_payment', v.id, 30001), /only ¥30000/);
  await call(ADMIN, 'booking_record_payment', v.id, 30000);
  const b = await get(id); assert.deepEqual([b.payment_status, b.balance_due_on], ['paid', null]);
  await assert.rejects(call(ADMIN, 'booking_record_payment', v.id, 1), /already paid/);
});
test('short transfer: part payment waits, bank-fee difference can be accepted', async () => {
  const id = await book(AG1, FOOD, '2027-02-01', 3); await call(P1, 'booking_reply', id, true);
  const v = await invoiceOf(id);
  await call(ADMIN, 'booking_record_payment', v.id, 10000);
  assert.deepEqual([(await get(id)).status, (await get(id)).payment_status], ['accepted', 'deposit']);
  await assert.rejects(call(ADMIN, 'booking_record_payment', v.id, 10000, null, true), /Too much is missing/);
  await call(ADMIN, 'booking_record_payment', v.id, 17500, null, true);
  const b = await get(id); assert.deepEqual([b.status, b.paid_amount], ['confirmed', 27500]);
  await tick(); assert.equal((await invoiceOf(id)).id, v.id);     // no new invoice for ¥2,500
});
test('48 hours: reminder at 24 h, then expired, partner is too late', async () => {
  at('2027-01-10T10:00'); const id = await book(AG1, FOOD, '2027-02-01', 2);
  at('2027-01-11T09:59'); await tick(); assert.ok(!(await events(id)).includes('reply_reminder:partner'));
  at('2027-01-11T10:00'); await tick(); await tick(); assert.equal((await events(id)).filter(x => x === 'reply_reminder:partner').length, 1);
  at('2027-01-12T10:00'); await assert.rejects(call(P1, 'booking_reply', id, true), /time to answer/);
  await tick(); assert.equal((await get(id)).status, 'expired');
  assert.ok((await events(id)).includes('expired:agency')); at('2027-01-10T10:00');
});
test('trip of three: one invoice after the last answer, only for accepted parts', async () => {
  const T = { trip_ref: 'T-ABC12' };
  await as(AG1, `insert into bookings (tour_id, tour_name, email, requested_date, travelers, trip_ref, option_name) values
    (${FOOD}, 'x', 'x@y.zz', '2027-02-01', '2', 'T-ABC12', null), (${NINJA}, 'x', 'x@y.zz', '2027-02-02', '2', 'T-ABC12', 'Basic'), (${FLEX}, 'x', 'x@y.zz', '2027-02-03', '2', 'T-ABC12', null)`);
  const ids = (await root(`select id from bookings where trip_ref = 'T-ABC12' order by id`)).map(x => x.id);
  assert.equal((await root(`select count(*) c from booking_events where kind = 'request' and audience = 'agency' and booking_id = any($1)`, [ids]))[0].c, 1);
  await call(P1, 'booking_reply', ids[0], true); assert.equal(await invoiceOf(ids[0]), undefined);
  await call(P2, 'booking_reply', ids[1], false); assert.equal(await invoiceOf(ids[0]), undefined);
  await call(P1, 'booking_reply', ids[2], true);
  const v = await invoiceOf(ids[0]);
  assert.deepEqual([v.amount, v.id, await invoiceOf(ids[1])], [30000, (await invoiceOf(ids[2])).id, undefined]);
  await call(ADMIN, 'booking_record_payment', v.id, 20000);       // covers the first part only
  assert.deepEqual([(await get(ids[0])).status, (await get(ids[2])).status], ['confirmed', 'accepted']);
  await call(AG1, 'booking_cancel', ids[2]);                       // unpaid part leaves the invoice
  assert.deepEqual([(await invoiceOf(ids[0])).amount, (await invoiceOf(ids[0])).status], [20000, 'paid']);
});
for (const [tour, name, cases] of [
  [FOOD, 'standard', [['2027-01-28T18:29', 1], ['2027-01-29T18:30', .5], ['2027-01-31T18:30', .5], ['2027-01-31T18:31', 0]]],
  [STRICT, 'strict', [['2027-01-25T10:00', 1], ['2027-01-25T10:01', .5], ['2027-01-31T10:00', .5], ['2027-01-31T10:01', 0]]],
  [FLEX, 'flexible', [['2027-01-31T10:00', 1], ['2027-01-31T10:01', 0]]],
  [NONREF, 'non-refundable', [['2027-01-15T10:00', 0]]]])
  test('refund by policy: ' + name, async () => {
    for (const [when, share] of cases) {
      at('2027-01-10T10:00');
      const id = await book(AG1, tour, '2027-02-01', 2); await call(P1, 'booking_reply', id, true);
      const v = await invoiceOf(id); await call(ADMIN, 'booking_record_payment', v.id, v.full_amount);
      at(when);
      const total = v.full_amount, q = await call(AG1, 'booking_cancel_quote', id, 'partner');   // the agency cannot pretend to be the partner
      assert.deepEqual([q.refund, q.partner], [total * share, Math.round(total * (1 - share) * .85)], when);
      await call(AG1, 'booking_cancel', id, 'weather', 'changed plans');
      const b = await get(id);
      assert.deepEqual([b.status, b.cancelled_by, b.refund_due, b.fee_amount], ['cancelled', 'agency', total * share, total * (1 - share)], when);
      if (share) { await call(ADMIN, 'booking_refund_sent', id); assert.equal((await get(id)).payment_status, 'refunded'); await assert.rejects(call(ADMIN, 'booking_refund_sent', id), /Nothing/); }
      await assert.rejects(call(AG1, 'booking_cancel', id), /already cancelled/);
    }
    at('2027-01-10T10:00');
  });
test('72 hours exactly is still 50%, a minute more is 100% (standard)', async () => {
  const id = await confirmed(FOOD, '2027-02-01', 2, {}); await root(`update bookings set start_time = '18:30' where id = $1`, [id]);
  at('2027-01-29T18:30'); assert.equal((await call(AG1, 'booking_cancel_quote', id)).share, .5);
  at('2027-01-29T18:29'); assert.equal((await call(AG1, 'booking_cancel_quote', id)).share, 1);
  at('2027-01-10T10:00');
});
test('partner or weather cancels: 100% back, partner gets nothing', async () => {
  for (const [who, by] of [[P1, 'agency'], [ADMIN, 'weather']]) {
    const id = await confirmed(FOOD, '2027-02-01', 2); at('2027-02-01T09:00');
    await call(who, 'booking_cancel', id, by);
    const b = await get(id); assert.deepEqual([b.refund_due, b.fee_amount, b.cancelled_by], [20000, 0, who === P1 ? 'partner' : 'weather']);
    at('2027-01-10T10:00');
  }
});
test('cancel before payment costs nothing and closes the invoice', async () => {
  const id = await book(AG1, FOOD, '2027-02-01', 2); await call(P1, 'booking_reply', id, true); const v = await invoiceOf(id);
  await call(AG1, 'booking_cancel', id);
  assert.deepEqual([(await get(id)).refund_due, (await root('select status from booking_invoices where id = $1', [v.id]))[0].status], [0, 'void']);
});
test('only the deposit was paid: never refund more than was paid', async () => {
  const id = await book(AG1, NONREF, '2027-04-30', 2); await call(P1, 'booking_reply', id, true); const v = await invoiceOf(id);
  await call(ADMIN, 'booking_record_payment', v.id, v.amount);
  const q = await call(AG1, 'booking_cancel_quote', id); assert.deepEqual([q.refund, q.fee], [0, 3000]);
  const i2 = await book(AG1, FOOD, '2027-04-30', 2); await call(P1, 'booking_reply', i2, true); const v2 = await invoiceOf(i2);
  await call(ADMIN, 'booking_record_payment', v2.id, v2.amount);
  assert.equal((await call(AG1, 'booking_cancel_quote', i2)).refund, 6000);
});
test('fewer guests: at once, by the same policy; then the rest cancelled', async () => {
  const id = await confirmed(FOOD, '2027-02-01', 4); await root(`update bookings set start_time = '18:30' where id = $1`, [id]);
  at('2027-01-30T18:30');                                          // 48 h: 50%
  assert.equal(await call(AG1, 'booking_change', id, null, null, 3), 'updated');
  let b = await get(id); assert.deepEqual([b.total_amount, b.fee_amount, b.refund_due, b.status], [30000, 5000, 5000, 'confirmed']);
  await call(ADMIN, 'booking_refund_sent', id);
  b = await get(id); assert.deepEqual([b.payment_status, b.refunded_amount], ['paid', 5000]);
  await call(AG1, 'booking_cancel', id);
  b = await get(id); assert.deepEqual([b.refund_due, b.fee_amount], [15000, 20000]);
  assert.equal(b.paid_amount - b.refunded_amount - b.refund_due, b.fee_amount);
  at('2027-01-10T10:00');
});
test('fewer guests before payment: the invoice follows', async () => {
  const id = await book(AG1, FOOD, '2027-02-01', 4); await call(P1, 'booking_reply', id, true);
  await call(AG1, 'booking_change', id, null, null, 3);
  assert.equal((await invoiceOf(id)).amount, 30000); assert.equal((await get(id)).refund_due, 0);
});
test('new date: partner is asked, the old booking stays until then', async () => {
  const id = await confirmed(FOOD, '2027-02-01', 2);
  assert.equal(await call(AG1, 'booking_change', id, '2027-02-10'), 'waiting for partner');
  assert.equal((await get(id)).status, 'pending');
  await call(P1, 'booking_reply', id, false);
  let b = await get(id); assert.deepEqual([b.status, b.requested_date, b.change_from], ['confirmed', '2027-02-01', null]);
  await call(AG1, 'booking_change', id, '2027-02-10');
  assert.equal(await call(P1, 'booking_reply', id, true), 'confirmed');
  b = await get(id); assert.deepEqual([b.status, b.requested_date, b.payment_status], ['confirmed', '2027-02-10', 'paid']);
  await call(AG1, 'booking_change', id, '2027-02-12'); at('2027-01-12T10:00'); await tick();
  b = await get(id); assert.deepEqual([b.status, b.requested_date], ['confirmed', '2027-02-10']);
  at('2027-01-10T10:00');
});
test('moving the date and cancelling does not avoid the fee', async () => {
  const id = await confirmed(FOOD, '2027-02-01', 2); at('2027-01-31T19:00');
  await call(AG1, 'booking_change', id, '2027-04-01');
  assert.equal((await call(AG1, 'booking_cancel_quote', id)).refund, 0);
  await call(AG1, 'booking_cancel', id);
  const b = await get(id); assert.deepEqual([b.refund_due, b.requested_date], [0, '2027-02-01']);
  at('2027-01-10T10:00');
});
test('more guests: partner agrees, the difference is invoiced', async () => {
  const id = await confirmed(FOOD, '2027-02-01', 2);
  await call(AG1, 'booking_change', id, null, null, 3); await call(P1, 'booking_reply', id, true); await tick();
  const v = await invoiceOf(id); assert.deepEqual([v.kind, v.amount], ['balance', 10000]);
  await assert.rejects(call(AG1, 'booking_change', id, null, null, 13), /up to 12/);
  await assert.rejects(call(AG1, 'booking_change', id, '2027-02-05', null, 1), /guests first/);
});
test('new date before payment: old invoice void, new one sent', async () => {
  const id = await book(AG1, FOOD, '2027-02-01', 2); await call(P1, 'booking_reply', id, true); const v = await invoiceOf(id);
  await call(AG1, 'booking_change', id, '2027-04-20'); await call(P1, 'booking_reply', id, true);
  const n = await invoiceOf(id); assert.notEqual(n.id, v.id); assert.equal(n.amount, 6000);
  assert.equal((await root('select status from booking_invoices where id = $1', [v.id]))[0].status, 'void');
});
test('Plan B', async () => {
  assert.equal(await call(P1, 'booking_plan_b', await confirmed(FOOD, '2027-02-01', 2)), 'plan_b');
  await assert.rejects(call(P1, 'booking_plan_b', (await confirmed(FLEX, '2027-02-01', 2))), /no Plan B/);
});
test('own experience without a partner: no partner messages, no payout', async () => {
  const id = await confirmed(OWN, '2027-02-01', 2);
  assert.ok(!(await events(id)).some(x => x.endsWith(':partner')));
});
test('guest names: partner sees them only after confirmation', async () => {
  const id = await book(AG1, FOOD, '2027-02-01', 2); await call(AG1, 'booking_guest_info', id, 'Ann, Bob, +00 000');
  const seen = async () => (await call(P1, 'partner_bookings')).bookings.find(b => b.id === id).guest_info;
  assert.equal(await seen(), null);
  await call(P1, 'booking_reply', id, true); const v = await invoiceOf(id); await call(ADMIN, 'booking_record_payment', v.id, v.amount);
  assert.equal(await seen(), 'Ann, Bob, +00 000');
  assert.ok(!JSON.stringify(await call(P1, 'partner_bookings')).includes('agency1@test.invalid'));
});
test('month end: completed, no-show, late cancellation -> statement 85% / 82%, once', async () => {
  await root('delete from bookings'); await root('delete from booking_payouts');
  at('2027-01-10T10:00');
  const done = await confirmed(FOOD, '2027-02-01', 2), noshow = await confirmed(FLEX, '2027-02-03', 2), late = await confirmed(FOOD, '2027-02-05', 2),
    free = await confirmed(FOOD, '2027-02-20', 1), ninja = await confirmed(NINJA, '2027-02-06', 1, { option_name: 'Basic' });
  await assert.rejects(call(P1, 'booking_no_show', noshow), /not started/);
  at('2027-02-03T11:00'); await call(P1, 'booking_no_show', noshow);
  assert.equal((await get(noshow)).refund_due, 0);
  await call(AG1, 'booking_cancel', free);
  at('2027-02-04T10:00'); await call(AG1, 'booking_cancel', late);  // 24-72 h
  at('2027-02-28T23:00'); await tick();
  assert.equal((await get(done)).status, 'completed');
  assert.equal((await root(`select count(*) c from booking_payouts`))[0].c, 0);
  at('2027-03-01T00:10'); await tick(); await tick();
  const p = await root('select * from booking_payouts order by partner_id');
  assert.equal(p.length, 2);
  assert.deepEqual([p[0].amount, p[0].gross, p[0].commission, p[0].due_on], [(20000 + 10000 + 10000) * .85, 40000, 6000, '2027-03-31']);
  assert.equal(p[1].amount, 3198); assert.equal(p[0].lines.length, 3);
  const mine = await call(P1, 'partner_bookings'); assert.equal(mine.payouts.length, 1); assert.equal(mine.payouts[0].amount, 34000);
  const s = await call(P1, 'partner_stats'); assert.deepEqual([s.payout_confirmed, s.payout_paid], [34000, 0]);
  await call(ADMIN, 'booking_payout_paid', p[0].id, '2027-03-30');
  await assert.rejects(call(ADMIN, 'booking_payout_paid', p[0].id), /already/);
  assert.equal((await call(P1, 'partner_stats')).payout_paid, 34000);
  await assert.rejects(call(ADMIN, 'booking_no_show', done), /already/);
  assert.ok(late && ninja);
});
test('worker: in test mode every address is ours; live real booking goes to the real one', async () => {
  const claim = () => as(null, 'select public.booking_worker_claim(500) j', [], 'service_role').then(r => r.map(x => x.j));
  let q; let n = 0;
  while ((q = await claim()).length) { n += q.length; for (const e of q) { assert.equal(e.to, 'info@aphelionexpeditions.com'); assert.equal(e.is_test, true); await as(null, `select public.booking_worker_done(${e.id}, true, 'x')`, [], 'service_role'); } }
  assert.ok(n > 5);
  await root(`update booking_settings set mode = 'live'`); at('2027-01-10T10:00');
  const real = await book(AG1, FOOD, '2027-02-01', 2), mine = await book(ADMIN, FOOD, '2027-02-01', 2, { email: 'me@test.invalid' });
  q = await claim();
  assert.deepEqual(q.filter(e => e.booking.id === real).map(e => e.to).sort(), ['agency1@test.invalid', 'info@aphelionexpeditions.com', 'partner1@test.invalid']);
  assert.ok(q.filter(e => e.booking.id === mine).every(e => e.to === 'info@aphelionexpeditions.com' && e.is_test));
  await root(`update booking_settings set mode = 'test'`);
  // a failing email: five tries, then we are told; a claimed message is not handed out twice
  assert.equal((await claim()).length, 0);
  const bad = q.find(e => e.audience === 'agency').id;
  for (const e of q) if (e.id !== bad) await as(null, `select public.booking_worker_done(${e.id}, true, 'x')`, [], 'service_role');
  for (let i = 0; i < 5; i++) { await as(null, `select public.booking_worker_done(${bad}, false, 'x', 'bounced')`, [], 'service_role'); await root('update booking_events set next_try_at = now() where id = $1', [bad]); q = await claim(); }
  assert.ok(q.some(e => e.kind === 'mail_failed' && e.audience === 'team'));
  await call(ADMIN, 'booking_event_retry', bad); assert.equal((await claim())[0].id, bad);
});
test('money always adds up', async () => {
  const bad = await root(`select id from bookings where paid_amount - refunded_amount < 0 or fee_amount < 0 or refund_due < 0 or fee_amount + refund_due + refunded_amount > paid_amount
    or (status = 'cancelled' and fee_amount + refund_due + refunded_amount <> paid_amount)`);
  assert.deepEqual(bad, []);
  assert.deepEqual(await root(`select b.id from bookings b left join booking_payments p on p.booking_id = b.id group by b.id having coalesce(sum(p.amount), 0) <> b.paid_amount - b.refunded_amount`), []);
});
test('two partners answer at the same second: still one invoice', async () => {
  at('2027-01-10T10:00');
  for (let k = 0; k < 10; k++) {
    const ref = 'T-RACE' + k;
    await as(AG1, `insert into bookings (tour_id, tour_name, email, requested_date, travelers, trip_ref, option_name) values (${FOOD}, 'x', 'x@y.zz', '2027-02-01', '2', '${ref}', null), (${NINJA}, 'x', 'x@y.zz', '2027-02-02', '2', '${ref}', 'Basic')`);
    const ids = (await root('select id from bookings where trip_ref = $1 order by id', [ref])).map(x => x.id);
    const c = [P1, P2].map(() => new pg.Client({ connectionString: process.env.PGURL }));
    await Promise.all(c.map(async (x, i) => { await x.connect(); await x.query(`select set_config('booking.now', $1, false), set_config('request.jwt.claims', $2, false)`, [clock, JSON.stringify({ sub: [P1, P2][i], role: 'authenticated' })]); await x.query('set role authenticated'); }));
    await Promise.all(c.map((x, i) => x.query(`select public.booking_reply(${ids[i]}, true, '14:00', 'Door')`)));
    await Promise.all(c.map(x => x.end()));
    const inv = await root('select distinct invoice_id from booking_invoice_items where booking_id = any($1)', [ids]);
    assert.equal(inv.length, 1); assert.equal((await root('select count(*) c from booking_invoice_items where invoice_id = $1', [inv[0].invoice_id]))[0].c, 2);
  }
});
test('partner invoice: one button per statement, figures from the statement, right owner, correction', async () => {
  await root('delete from bookings'); await root('delete from booking_payouts');
  at('2027-01-01T10:00');
  const ids = []; for (const g of [3, 3, 2]) ids.push(await book(AG1, FOOD, '2027-02-10', g));
  // 1 = delivered, 2 = no-show, 3 = cancelled 48 hours before (half is kept)
  await root(`update bookings set status = 'confirmed', paid_amount = total_amount where id = any($1)`, [ids]);
  at('2027-02-08T18:30'); await call(AG1, 'booking_cancel', ids[2]);
  at('2027-02-11T01:00'); await tick(); await call(ADMIN, 'booking_no_show', ids[1]);
  at('2027-03-01T09:00'); await tick();
  const p = (await root('select * from booking_payouts'))[0];
  const d = await call(P1, 'partner_invoice', p.id), f = d.figures;
  assert.deepEqual([f.taxed, f.tax, f.untaxed, f.commission, f.amount], [30000, 2727, 40000, 10500, 59500]);
  assert.equal(f.taxed + f.untaxed - f.commission, f.amount); assert.equal(f.lines.reduce((s, l) => s + l.amount, 0), p.gross);
  assert.equal(d.status, 'draft');
  const send = (u, o = {}) => { const x = { n: 'A-1', name: 'Test KK', addr: 'Tokyo', reg: 'Ｔ１２３４-5678 90123', bank: 'Bank 123', save: true, ...o }; return call(u, 'partner_invoice_send', p.id, x.n, x.name, x.addr, x.reg, x.bank, x.save); };
  assert.equal(await call(P2, 'partner_invoice', p.id), null); assert.equal(await call(AG1, 'partner_invoice', p.id), null);
  for (const u of [P2, AG1, ADMIN]) await assert.rejects(send(u), /not found/);
  await assert.rejects(call(null, 'partner_invoice', p.id), /permission denied/);
  await assert.rejects(send(P1, { reg: 'T123' }), /13 digits/); await assert.rejects(send(P1, { addr: ' ' }), /fill in/); await assert.rejects(send(P1, { bank: '' }), /bank/);
  await send(P1); await assert.rejects(send(P1), /already been sent/);
  assert.equal((await call(P1, 'partner_invoice', p.id)).registration_no, 'T1234567890123');
  assert.equal((await call(P1, 'partner_bookings')).payouts[0].invoice, 'sent');
  assert.deepEqual(await as(P1, 'select * from partner_invoices'), []);
  await assert.rejects(call(P1, 'partner_invoice_return', p.id, 'x'), /not allowed/); await assert.rejects(call(ADMIN, 'partner_invoice_return', p.id, ''), /correct/);
  await call(ADMIN, 'partner_invoice_return', p.id, 'Wrong address'); assert.equal((await call(P1, 'partner_invoice', p.id)).return_reason, 'Wrong address');
  await send(P1, { reg: null, addr: 'Kyoto' }); const again = await call(P1, 'partner_invoice', p.id);
  assert.deepEqual([again.status, again.registration_no, again.issuer_address, again.return_reason], ['sent', null, 'Kyoto', null]);
  // the partner decides whether the details are kept
  const kept = () => root('select details, invoice_address from partner_bank_accounts where partner_id = $1', [P1]);
  assert.equal(d.save, true); assert.deepEqual(await kept(), [{ details: 'Bank 123', invoice_address: 'Kyoto' }]); assert.equal(again.save, true);
  await call(ADMIN, 'partner_invoice_return', p.id, 'Once more'); await send(P1, { addr: 'Osaka', save: false });
  const last = await call(P1, 'partner_invoice', p.id);
  assert.deepEqual([await kept(), last.save, last.issuer_address, last.bank_details], [[], false, 'Osaka', 'Bank 123']);
  assert.deepEqual((await root(`select audience from booking_events where kind like 'partner_invoice%' order by id`)).map(x => x.audience), ['team', 'partner', 'team', 'partner', 'team']);
});
