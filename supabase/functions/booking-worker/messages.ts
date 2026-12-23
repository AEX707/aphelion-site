// Texts of all booking messages. No network and no secrets here, so every text can be tested.
//   agency  -> email in English
//   partner -> email in Japanese and English
//   team    -> Telegram in Russian (one shared chat; colour + word on top), some also by email

// deno-lint-ignore-file no-explicit-any
export const SITE = "https://aphelionexpeditions.com";
export const PROJECT = "Aphelion";

export type Mail = { subject: string; html: string };
export type Team = { text: string; alsoEmail: boolean };

const C = { navy: "#15213D", gold: "#C9A961", text: "#1F2937", muted: "#6B7280", line: "#E7E2D6", bg: "#F5F3EC" };
export const esc = (v: unknown) =>
  String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
export const yen = (n: unknown) => "¥" + Math.round(Number(n) || 0).toLocaleString("ja-JP");
export const ref = (id: unknown) => "AEX-" + String(id).padStart(4, "0");
const TZ = "Asia/Tokyo";
const day = (d: string, loc = "en-GB") =>
  d ? new Date(d + "T00:00:00+09:00").toLocaleDateString(loc, { timeZone: TZ, weekday: "short", day: "numeric", month: "long", year: "numeric" }) : "—";
const moment = (d: string, loc = "en-GB") =>
  new Date(d).toLocaleString(loc, { timeZone: TZ, day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
const month = (d: string, loc = "en-GB") => new Date(d + "T00:00:00+09:00").toLocaleDateString(loc, { timeZone: TZ, month: "long", year: "numeric" });
const guests = (b: any) => `${b.travelers} ${Number(b.travelers) === 1 ? "guest" : "guests"}` + (Number(b.children) ? ` (incl. ${b.children} ${Number(b.children) === 1 ? "child" : "children"})` : "");
const guestsJa = (b: any) => `${b.travelers}名` + (Number(b.children) ? `（うちお子様${b.children}名）` : "");
const guestsRu = (b: any) => `${b.travelers} чел.` + (Number(b.children) ? ` (из них детей: ${b.children})` : "");
const when = (b: any) => day(b.requested_date) + (b.start_time ? `, ${b.start_time}` : "");
const whenJa = (b: any) => day(b.requested_date, "ja-JP") + (b.start_time ? ` ${b.start_time}` : "");
const whenRu = (b: any) => day(b.requested_date, "ru-RU") + (b.start_time ? `, ${b.start_time}` : "");

const row = (l: string, v: string) =>
  v ? `<tr><td style="padding:9px 0;color:${C.muted};font-size:13px;width:38%;vertical-align:top;border-bottom:1px solid ${C.line};">${l}</td><td style="padding:9px 0;color:${C.text};font-size:14px;font-weight:600;vertical-align:top;border-bottom:1px solid ${C.line};">${v}</td></tr>` : "";
const table = (...rows: string[]) => `<table role="presentation" width="100%" style="width:100%;border-collapse:collapse;margin-top:18px;">${rows.join("")}</table>`;
const button = (href: string, label: string) =>
  `<p style="margin:20px 0;"><a href="${href}" style="display:inline-block;background:${C.navy};color:#fff;text-decoration:none;padding:13px 24px;border-radius:24px;font-size:14px;font-weight:700;">${label}</a></p>`;
const section = (t: string, body: string) =>
  body ? `<h3 style="margin:26px 0 8px;font:600 15px Georgia,serif;color:${C.navy};">${t}</h3><div style="font-size:14px;line-height:1.6;">${body}</div>` : "";
const list = (v: unknown) => {
  const l = String(v || "").split(/\r?\n/).map((x) => x.replace(/^[-•*·]\s*/, "").trim()).filter(Boolean);
  return l.length ? `<ul style="margin:6px 0 0;padding-left:18px;">${l.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "";
};
const nl = (v: unknown) => esc(v).replace(/\n/g, "<br>");
function layout(badge: string, heading: string, body: string) {
  return `<div style="background:${C.bg};padding:24px 12px;font-family:Arial,Helvetica,sans-serif;"><div style="max-width:600px;margin:0 auto;background:#fff;border-radius:14px;overflow:hidden;border:1px solid ${C.line};">
<div style="background:${C.navy};padding:22px 28px;"><div style="font:600 20px Georgia,serif;letter-spacing:3px;color:#fff;">APHELION</div><div style="font-size:10px;letter-spacing:4px;color:${C.gold};">EXPEDITIONS</div></div>
<div style="padding:28px;font-size:14px;line-height:1.6;color:${C.text};"><div style="display:inline-block;font-size:12px;font-weight:700;letter-spacing:1px;color:${C.navy};background:${C.gold};padding:5px 12px;border-radius:20px;">${badge}</div>
<h2 style="margin:14px 0 10px;font:600 24px Georgia,serif;color:${C.navy};">${heading}</h2>${body}</div>
<div style="padding:18px 28px;background:${C.bg};font-size:12px;color:${C.muted};">Aphelion Expeditions · Tokyo, Japan<br><a href="mailto:info@aphelionexpeditions.com" style="color:${C.navy};">info@aphelionexpeditions.com</a> · <a href="${SITE}" style="color:${C.navy};">aphelionexpeditions.com</a></div></div></div>`;
}

const POLICY: Record<string, string[]> = {   // same texts as cancellation.js
  flexible: ["Full refund if cancelled at least 24 hours before the start", "No refund if cancelled less than 24 hours before the start, or no-show"],
  standard: ["Full refund if cancelled more than 72 hours before the start", "50% refund if cancelled 24–72 hours before the start", "No refund if cancelled less than 24 hours before the start, or no-show"],
  strict: ["Full refund if cancelled at least 7 days before the start", "50% refund if cancelled between 24 hours and 7 days before the start", "No refund if cancelled less than 24 hours before the start, or no-show"],
  non_refundable: ["Non-refundable: no refund once the booking is confirmed"],
};

// ============================ Agency ============================
export function agencyMail(e: any): Mail {
  const b = e.booking, v = e.invoice, d = e.data || {}, t = e.tour || {};
  const hi = `<p>Dear ${esc((b || v).company || "partner")},</p>`;
  const bye = `<p style="margin-top:22px;">Kind regards,<br><strong>Aphelion Expeditions</strong></p>`;
  const mine = button(`${SITE}/my-bookings.html`, "OPEN MY BOOKINGS");
  const r = b ? ref(b.id) : "";
  const name = b ? esc(b.tour_name) : "";
  const facts = b ? table(row("Booking reference", r), row("Experience", name), row("Date", esc(when(b))), row("Guests", guests(b)), row("Price", yen(b.total_amount) + " <span style=\"font-weight:400;\">incl. tax</span>")) : "";
  const refund = Number(d.refund) > 0
    ? `<p>We will refund <strong>${yen(d.refund)}</strong> by bank transfer within 14 days. Please reply with your bank details if we do not have them yet.</p>` : "";
  const invoiceBox = () => {
    const s = e.settings, dep = Number(v.full_amount) > Number(v.amount);
    return table(row("Invoice", esc(v.number)), row("To pay now", yen(v.amount - v.paid_amount)), row("Please pay by", day(v.due_on)),
      dep ? row("Or everything at once", `${yen(v.full_amount - v.paid_amount)}<div style="font-weight:400;font-size:12px;color:${C.muted};">one transfer instead of two</div>`) : "") +
      section("Experiences", `<ul style="margin:6px 0 0;padding-left:18px;">${(v.items || []).map((i: any) => `<li>${ref(i.booking_id)} · ${esc(i.tour)} · ${day(i.date)} · ${yen(i.amount)}${Number(i.full_amount) > Number(i.amount) ? ` of ${yen(i.full_amount)}` : ""}</li>`).join("")}</ul>`) +
      section("Bank transfer (JPY)", (s.bank_details ? nl(s.bank_details) : "<b>[bank details are not filled in yet]</b>") +
        `<p style="font-size:12px;color:${C.muted};">Please write ${esc(v.number)} as the reference. All bank charges are paid by the sender (OUR).</p>`) +
      button(`${SITE}/invoice.html?id=${v.id}`, "OPEN INVOICE");
  };

  switch (e.kind) {
    case "request": {
      const all = e.trip && e.trip.length > 1 ? e.trip : [b];
      return { subject: `Request received ${all.length > 1 ? b.trip_ref : r} — ${all.length > 1 ? all.length + " experiences" : b.tour_name}`,
        html: layout("REQUEST RECEIVED", "We have received your request", hi +
          `<p>Thank you. We have asked the local ${all.length > 1 ? "partners" : "partner"} to confirm. You will have an answer within <strong>${e.settings.reply_hours} hours</strong>.</p>` +
          all.map((x: any) => table(row("Booking reference", ref(x.id)), row("Experience", esc(x.tour_name)), row("Date", esc(when(x))), row("Guests", guests(x)), row("Price", yen(x.total_amount)))).join("") +
          `<p style="margin-top:18px;">There is nothing to pay yet. When the date is available, we send you an invoice, and the booking is confirmed when it is paid.</p>` + mine + bye) };
    }
    case "invoice": {
      const first = v.kind === "first";
      return { subject: `${first ? "Available — invoice" : "Balance invoice"} ${v.number}, ${yen(v.amount)} by ${day(v.due_on)}`,
        html: layout(first ? "AVAILABLE" : "BALANCE", first ? "Good news: your date is available" : "The balance is now due", hi +
          (first ? `<p>The date is held for you until <strong>${day(v.due_on)}</strong>. Your booking is confirmed as soon as the payment arrives. We then send you the meeting point and all details.</p>`
                 : `<p>Your booking is confirmed and the deposit is paid. This is the invoice for the rest.</p>`) + invoiceBox() + bye) };
    }
    case "payment_reminder": return { subject: `Reminder: invoice ${v.number} is due on ${day(v.due_on)}`, html: layout("REMINDER", "Your payment is due soon", hi + `<p>If you have already sent the transfer, please ignore this message.</p>` + invoiceBox() + bye) };
    case "payment_late": return { subject: `Invoice ${v.number} was due on ${day(v.due_on)}`, html: layout("PAYMENT", "We have not received your payment yet", hi + `<p>We can no longer hold the date without the payment. If the transfer is on its way, please reply and tell us, so that we do not release it.</p>` + invoiceBox() + bye) };
    case "payment": return { subject: `Payment received: ${yen(d.amount)} — ${v.number}`, html: layout("PAYMENT RECEIVED", "Thank you, your payment has arrived", hi + `<p>We have received <strong>${yen(d.amount)}</strong> for invoice ${esc(v.number)}.${Number(v.amount) > Number(v.paid_amount) && v.status === "open" ? ` Still open: <strong>${yen(v.amount - v.paid_amount)}</strong>.` : ""}</p>` + mine + bye) };
    case "confirmed": case "upcoming": case "changed": {
      const steps = (Array.isArray(t.day_program) ? t.day_program : []).filter((x: any) => x && x.activity);
      const head = e.kind === "confirmed" ? "Your booking is confirmed" : e.kind === "changed" ? "Your booking has been changed" : "Your guests' experience is coming up";
      const open = Number(b.total_amount) - (Number(b.paid_amount) - Number(b.refunded_amount) - Number(b.refund_due) - Number(b.fee_amount));
      return { subject: `${e.kind === "upcoming" ? "Coming up" : e.kind === "changed" ? "Changed and confirmed" : "Booking confirmed"} ${r} — ${b.tour_name}, ${when(b)}`,
        html: layout(e.kind === "upcoming" ? "COMING UP" : "CONFIRMED · " + r, head, hi +
          table(row("Booking reference", r), row("Experience", name), row("Date and start", esc(when(b)) + ` <span style="font-weight:400;">(Japan time)</span>`), row("Meeting point", nl(b.meeting_point)), row("Guests", guests(b)), row("Duration", esc(t.duration)),
            row("Price", `${yen(b.total_amount)}${open > 0 ? `<div style="font-weight:400;font-size:12px;color:${C.muted};">balance ${yen(open)}${b.balance_due_on ? " by " + day(b.balance_due_on) : ""}</div>` : ""}`),
            row("Message from the host", nl(b.partner_note)), row("Your notes", nl(b.details))) +
          section("Programme", steps.map((x: any) => `<div><b style="color:${C.gold};">${esc(x.time || "·")}</b> ${esc(x.activity)}</div>`).join("")) +
          section("Included", list(t.included)) + section("Not included", list(t.not_included)) + section("Plan B (bad weather)", nl(t.plan_b)) +
          (b.guest_info ? "" : section("Please send us", `<p>The participants' names and a phone number of the group leader for the day. You can add them in My bookings.</p>`)) +
          section("Cancellation policy", `<ul style="margin:6px 0 0;padding-left:18px;">${(POLICY[b.cancellation_policy] || POLICY.standard).map((x) => `<li>${x}</li>`).join("")}</ul>`) + mine + bye) };
    }
    case "declined": case "expired": return { subject: `${r} — ${b.tour_name}: not available`, html: layout("UPDATE · " + r, "We are sorry, this date is not available", hi +
      `<p>${e.kind === "declined" ? "The host cannot take this booking." : "The host did not answer in time, so we have closed this request."} There is nothing to pay.</p>` + facts + `<p style="margin-top:18px;">We will gladly suggest another date or a similar experience. Simply reply to this email or choose one here:</p>` + button(`${SITE}/tours.html`, "VIEW ALL EXPERIENCES") + bye) };
    case "change_request": return { subject: `Change requested ${r} — ${b.tour_name}`, html: layout("CHANGE REQUESTED · " + r, "We are asking the host about your change", hi + `<p>You will have an answer within ${e.settings.reply_hours} hours. Until then your booking stays as it was (${esc(when({ ...b, ...b.change_from }))}, ${guests({ ...b, ...b.change_from })}).</p><p>New details:</p>` + facts + mine + bye) };
    case "change_declined": case "change_expired": return { subject: `Change not possible ${r} — ${b.tour_name}`, html: layout("UPDATE · " + r, "The change is not possible", hi + `<p>The host cannot offer ${esc(when({ ...b, ...d.wanted }))}. Your booking stays as it was:</p>` + facts + mine + bye) };
    case "fewer_guests": return { subject: `Number of guests changed ${r} — ${b.tour_name}`, html: layout("UPDATED · " + r, "The number of guests has been changed", hi + `<p>From ${esc(d.was)} to ${guests(b)}.${Number(d.fee) > 0 ? ` Under the cancellation policy ${yen(d.fee)} cannot be refunded.` : ""}</p>` + refund + facts + mine + bye) };
    case "cancelled": {
      const why: Record<string, string> = { agency: "As you asked, we have cancelled this booking.", partner: "We are very sorry: the host had to cancel this booking.", weather: "We are sorry: because of the weather this experience cannot take place safely.", aphelion: "We are very sorry: we had to cancel this booking.", unpaid: "The payment has not arrived, so we have released the date." };
      return { subject: `Cancelled ${r} — ${b.tour_name}, ${day(b.requested_date)}`, html: layout("CANCELLED · " + r, "Your booking is cancelled", hi + `<p>${why[b.cancelled_by] || why.aphelion}</p>` + refund + (Number(d.fee) > 0 ? `<p>Under the cancellation policy ${yen(d.fee)} cannot be refunded.</p>` : Number(d.refund) > 0 ? "" : `<p>There is nothing to pay.</p>`) + facts + bye) };
    }
    case "no_show": return { subject: `No-show ${r} — ${b.tour_name}`, html: layout("NO-SHOW · " + r, "The guests did not arrive", hi + `<p>The host told us that the guests did not come. Under the Booking Terms a no-show is not refunded. If this is a mistake, please reply within 7 days.</p>` + facts + bye) };
    case "plan_b": return { subject: `Plan B ${r} — ${b.tour_name}, ${when(b)}`, html: layout("PLAN B · " + r, "Because of the weather: Plan B", hi + `<p>The original programme is not safe in this weather. The host offers Plan B at the same price, in the same booking:</p><p><strong>${nl(t.plan_b)}</strong></p><p>If your guests do not want it, please reply as soon as you can and we will refund the full price.</p>` + facts + bye) };
    case "refund_sent": return { subject: `Refund sent: ${yen(d.amount)} — ${r}`, html: layout("REFUND · " + r, "Your refund is on its way", hi + `<p>We have sent <strong>${yen(d.amount)}</strong> to your bank account. It can take a few days to arrive.</p>` + bye) };
  }
  throw new Error("No agency text for " + e.kind);
}

// ============================ Partner (日本語 + English) ============================
export function partnerMail(e: any): Mail {
  const b = e.booking, d = e.data || {}, p = e.payout, t = e.tour || {}, partner = e.partner || {};
  const who = esc(partner.contact_person || partner.company_name || "");
  const dash = (hash: string, ja: string, en: string) => button(`${SITE}/partner-dashboard.html#${hash}`, `${ja} / ${en}`);
  const facts = b ? table(row("予約番号 / Reference", ref(b.id)), row("体験 / Experience", esc(b.tour_name)), row("日時 / Date", `${esc(whenJa(b))}<div style="font-weight:400;">${esc(when(b))}</div>`),
    row("人数 / Guests", `${guestsJa(b)} / ${guests(b)}`), row("旅行会社 / Agency", esc(b.company)), row("ご要望 / Notes", nl(b.details)),
    row("お支払額 / Your payout", Number(b.partner_amount) > 0 ? yen(b.partner_amount) : "")) : "";
  const mail = (badge: string, ja: string, en: string, jaText: string, enText: string, rest: string): Mail => ({
    subject: `【Aphelion】${ja} / ${en}${b ? " " + ref(b.id) : ""}`,
    html: layout(badge, `${ja}<br><span style="font-size:16px;">${en}</span>`, `<p>${who} 様</p><p>${jaText}</p><p style="color:${C.muted};">${enText}</p>` + rest + `<p style="margin-top:22px;">Aphelion Expeditions<br>パートナーサポートチーム / Partner Support Team</p>`) });
  const due = b && b.partner_due_at;
  switch (e.kind) {
    case "request": return mail("NEW REQUEST ・ 新規リクエスト", "新しい予約リクエスト", "New booking request",
      `旅行会社から予約リクエストが届きました。<b>${moment(due, "ja-JP")}まで</b>に、管理画面で「承諾」または「辞退」をお選びください。`, `Please accept or decline in your dashboard by ${moment(due)} (Japan time).`, facts + dash("bookings", "回答する", "ANSWER"));
    case "reply_reminder": return mail("REMINDER ・ ご確認ください", "予約リクエストへのご回答をお願いします", "Please answer this request",
      `回答期限は<b>${moment(due, "ja-JP")}</b>です。期限を過ぎると、リクエストは自動的に取り消されます。`, `The time to answer ends on ${moment(due)} (Japan time). After that the request is closed automatically.`, facts + dash("bookings", "回答する", "ANSWER"));
    case "expired": return mail("CLOSED ・ 期限切れ", "予約リクエストの期限が切れました", "Request closed", "期限までにご回答がなかったため、このリクエストは終了しました。ご対応は不要です。", "There was no answer in time, so this request is closed. You do not need to do anything.", facts);
    case "confirmed": return mail("CONFIRMED ・ 予約確定", "予約が確定しました", "Booking confirmed", "お支払いが確認でき、予約が確定しました。当日のご対応をよろしくお願いいたします。", "The agency has paid. The booking is confirmed, please keep this date.",
      facts + table(row("集合場所 / Meeting point", nl(b.meeting_point)), row("参加者 / Guests", nl(b.guest_info))) + (b.guest_info ? "" : "<p>参加者名と当日の連絡先は、届き次第お知らせします。</p>") + dash("bookings", "予約を見る", "OPEN"));
    case "upcoming": return mail("COMING UP ・ まもなく開催", "まもなく開催日です", "Coming up soon", "ご予約の内容をご確認ください。", "Please check the details of this booking.", facts + table(row("集合場所 / Meeting point", nl(b.meeting_point)), row("参加者 / Guests", nl(b.guest_info))) + dash("bookings", "予約を見る", "OPEN"));
    case "guest_info": return mail("GUESTS ・ 参加者情報", "参加者の情報が届きました", "Guest names received", "参加者名・当日の連絡先は以下のとおりです。", "Names and contact for the day:", facts + table(row("参加者 / Guests", nl(b.guest_info))));
    case "change_request": {
      const o = { ...b, ...b.change_from };
      return mail("CHANGE ・ 変更のご相談", "予約変更のご相談", "Change requested", `旅行会社から変更の希望が届きました。<b>${moment(due, "ja-JP")}まで</b>にご回答ください。それまで、現在の予約（${esc(whenJa(o))}・${guestsJa(o)}）は有効です。`,
        `The agency would like to change this booking. Please answer by ${moment(due)}. Until then the present booking (${esc(when(o))}, ${guests(o)}) stays valid.`, "<p><b>変更後の内容 / New details</b></p>" + facts + dash("bookings", "回答する", "ANSWER"));
    }
    case "change_expired": return mail("UPDATE ・ 変更なし", "変更は行われませんでした", "No change", "ご回答がなかったため、予約は元の内容のままです。", "There was no answer, so the booking stays as it was.", facts);
    case "changed": return mail("CHANGED ・ 変更確定", "予約の変更が確定しました", "Change confirmed", "新しい内容で予約が確定しました。", "The booking is confirmed with the new details.", facts);
    case "fewer_guests": return mail("UPDATED ・ 人数変更", "人数が変更されました", "Number of guests changed", `人数が${esc(d.was)}名から${esc(b.travelers)}名に変更されました。`, `From ${esc(d.was)} to ${guests(b)}.`, facts);
    case "cancelled": return mail("CANCELLED ・ 取消", "予約が取り消されました", "Booking cancelled",
      `この予約は取り消されました。${Number(d.partner) > 0 ? `キャンセル規定により、<b>${yen(d.partner)}</b>をお支払いします（月末締め翌月末払い）。` : "お支払いはありません。"}`,
      `This booking is cancelled. ${Number(d.partner) > 0 ? `Under the cancellation policy you receive ${yen(d.partner)} with the monthly payout.` : "There is no payout."}`, facts);
    case "plan_b": return mail("PLAN B ・ 代替プラン", "代替プランで実施します", "Plan B", "旅行会社に代替プランをご案内しました。", "We have told the agency about Plan B.", facts + table(row("Plan B", nl(t.plan_b))));
    case "payout_ready": case "payout_paid": {
      const paid = e.kind === "payout_paid";
      const lines = table(...(p.lines || []).map((l: any) => row(`${ref(l.booking_id)}<br>${esc(l.date)}`, `${esc(l.tour)}<br>${yen(l.gross)} → <b>${yen(l.amount)}</b>`)), row("合計 / Total", yen(p.amount)));
      return mail(paid ? "PAID ・ お振込済み" : "STATEMENT ・ お支払明細", paid ? "お振込みのお知らせ" : `${month(p.month, "ja-JP")}分のお支払明細`, paid ? "Payout sent" : `Payout statement, ${month(p.month)}`,
        paid ? `<b>${yen(p.amount)}</b>をお振込みしました。` : `<b>${yen(p.amount)}</b>を${day(p.due_on, "ja-JP")}までにお振込みします。誤りがある場合は、30日以内にご連絡ください。${e.has_bank ? "" : "<br><b>お振込先が未登録です。管理画面でご登録ください。</b>"}`,
        paid ? `We have sent ${yen(p.amount)} to your bank account.` : `We will transfer ${yen(p.amount)} by ${day(p.due_on)}. Please report any error within 30 days.${e.has_bank ? "" : " <b>Your bank account is missing: please add it in your dashboard.</b>"}`,
        lines + (paid ? "" : "<p>管理画面の「請求書を作成」から、この明細をもとに請求書をお送りください。<br>Please send us your invoice for this statement: press “Create invoice” in your dashboard.</p>") + dash("bookings", "明細を見る", "OPEN STATEMENT"));
    }
    case "partner_invoice_returned": return mail("INVOICE ・ 請求書", "請求書の修正をお願いします", "Please correct your invoice",
      `${month(p.month, "ja-JP")}分の請求書について、修正をお願いいたします。管理画面で修正のうえ、再度お送りください。`, `Please correct your invoice for ${month(p.month)} in your dashboard and send it again.`,
      table(row("修正内容 / What to correct", nl(d.reason))) + dash("bookings", "請求書を修正", "OPEN INVOICE"));
  }
  throw new Error("No partner text for " + e.kind);
}

// ============================ Our team: Telegram ============================
export const COLOURS = { booking: "🔵 БРОНЬ", sale: "🟢 ПРОДАЖА", payout: "🔴 ВЫПЛАТА", refund: "🔴 ВОЗВРАТ ДЕНЕГ", action: "🟡 НУЖНО ДЕЙСТВИЕ" };

export function teamText(e: any): Team {
  const b = e.booking, v = e.invoice, d = e.data || {}, p = e.payout;
  const partner = (e.partner && e.partner.company_name) || "Aphelion (свой тур)";
  const admin = `${SITE}/admin.html#bookings`;
  const facts = b ? [`${ref(b.id)} · ${b.tour_name}`, `Дата: ${whenRu(b)}`, `Гости: ${guestsRu(b)}`, `Агентство: ${b.company || "—"}`, `Партнёр: ${partner}`] : [];
  const make = (colour: string, title: string, lines: string[], alsoEmail = false): Team => ({ alsoEmail,
    text: [`${colour} · ${PROJECT}`, ...(e.is_test ? ["🧪 ТЕСТ, не настоящая бронь"] : []), "", title, "", ...lines.filter(Boolean), "", admin].join("\n").slice(0, 3900) });
  const act = (title: string, lines: string[]) => make(COLOURS.action, title, lines, true);
  switch (e.kind) {
    case "request": {
      const all = e.trip && e.trip.length > 1 ? e.trip : null;
      const sum = all ? all.reduce((s: number, x: any) => s + Number(x.total_amount), 0) : b.total_amount;
      return make(COLOURS.booking, all ? `Новая заявка: поездка ${b.trip_ref}, туров: ${all.length}` : "Новая заявка",
        [...(all ? [...all.map((x: any) => `• ${ref(x.id)} · ${x.tour_name} · ${whenRu(x)} · ${guestsRu(x)}`), `Агентство: ${b.company || "—"}`] : facts), `Сумма: ${yen(sum)}`, b.details ? `Пожелания: ${b.details}` : "",
          b.partner_id ? `Партнёр должен ответить до ${moment(b.partner_due_at, "ru-RU")} (Токио)` : "Это наш тур: ответь на заявку в админке"], true);
    }
    case "accepted": return make(COLOURS.booking, "Партнёр принял заявку", [...facts, `Сумма: ${yen(b.total_amount)}`, "Счёт агентству уйдёт сам."]);
    case "payment": return make(COLOURS.sale, `Пришла оплата ${yen(d.amount)}`, [`Счёт: ${v.number}`, `Агентство: ${v.company || "—"}`, ...(v.items || []).map((i: any) => `• ${ref(i.booking_id)} · ${i.tour}`),
      v.status === "open" && !d.accepted ? `Ещё не хватает: ${yen(v.amount - v.paid_amount)}` : d.accepted && Number(d.short) > 0 ? `Не дошло ${yen(d.short)} (комиссия банка), приняли так` : "Счёт оплачен"]);
    case "declined": return act("Партнёр отказал", [...facts, b.partner_note ? `Причина: ${b.partner_note}` : "", "Предложи агентству замену."]);
    case "expired": return act("Партнёр не ответил вовремя, заявка закрыта", [...facts, "Предложи агентству замену."]);
    case "reply_reminder": return act(b.partner_id ? "Партнёр пока молчит" : "Ответь на заявку по нашему туру", [...facts, `Крайний срок: ${moment(b.partner_due_at, "ru-RU")} (Токио)`, b.partner_id ? "Напоминание ему отправлено. Можно позвонить." : ""]);
    case "payment_late": return act(`Не оплачен счёт ${v.number}`, [`Агентство: ${v.company || "—"}`, `Сумма: ${yen(v.amount - v.paid_amount)}`, `Срок был: ${day(v.due_on, "ru-RU")}`, "Напоминание отправлено. Подожди перевод или отмени бронь в админке."]);
    case "change_request": return make(COLOURS.booking, "Агентство просит изменить бронь", [...facts, `Было: ${whenRu({ ...b, ...b.change_from })}, ${guestsRu({ ...b, ...b.change_from })}`, "Ждём ответа партнёра."]);
    case "change_declined": case "change_expired": return act("Изменить бронь не получилось, она остаётся как была", facts);
    case "changed": return make(COLOURS.booking, "Бронь изменена, партнёр согласен", facts);
    case "fewer_guests": return Number(d.refund) > 0 ? act(`Стало меньше гостей, верни агентству ${yen(d.refund)}`, [...facts, `Было гостей: ${d.was}`]) : make(COLOURS.booking, "Стало меньше гостей", [...facts, `Было гостей: ${d.was}`]);
    case "cancelled": {
      const by: Record<string, string> = { agency: "агентство", partner: "партнёр", weather: "погода", aphelion: "мы", unpaid: "нет оплаты" };
      const lines = [...facts, `Кто отменил: ${by[b.cancelled_by] || "—"}`, b.cancel_reason ? `Причина: ${b.cancel_reason}` : "", Number(d.partner) > 0 ? `Партнёру положено: ${yen(d.partner)}` : ""];
      return Number(d.refund) > 0 ? act(`Бронь отменена, верни агентству ${yen(d.refund)}`, [...lines, "Срок возврата: 14 дней."]) : make(COLOURS.booking, "Бронь отменена, возвращать нечего", lines);
    }
    case "no_show": return make(COLOURS.booking, "Гости не пришли", [...facts, "Возврата нет, партнёр получает всю свою долю."]);
    case "plan_b": return make(COLOURS.booking, "Погода: переходим на план Б", facts);
    case "refund_sent": return make(COLOURS.refund, `Возврат агентству ${yen(d.amount)}`, facts);
    case "refund_late": return act(`Возврат ${yen(b.refund_due)} ещё не отправлен`, [...facts, "Осталось меньше 4 дней."]);
    case "partner_invoice": return make(COLOURS.payout, `Партнёр прислал ${d.again ? "исправленный " : ""}счёт на ${yen(p.amount)}`, [`Партнёр: ${partner}`, `За месяц: ${month(p.month, "ru-RU")}`, `Счёт №: ${d.number}`,
      d.registered ? "Номер 登録番号 есть" : "Без номера 登録番号", p.status === "paid" ? "Эта выплата уже отправлена" : `Перевести до: ${day(p.due_on, "ru-RU")}`], true);
    case "payout_ready": case "payout_due": case "payout_paid": {
      const lines = [`Партнёр: ${partner}`, `За месяц: ${month(p.month, "ru-RU")}`, `Броней: ${(p.lines || []).length}`, `Оборот: ${yen(p.gross)}, наша доля: ${yen(p.commission)}`, `Перевести до: ${day(p.due_on, "ru-RU")}`, e.has_bank || e.kind === "payout_paid" ? "" : "⚠️ Партнёр ещё не указал банковский счёт"];
      return make(COLOURS.payout, e.kind === "payout_paid" ? `Выплачено партнёру ${yen(p.amount)}` : e.kind === "payout_due" ? `Скоро срок: переведи партнёру ${yen(p.amount)}` : `К выплате партнёру ${yen(p.amount)}`, lines, e.kind !== "payout_paid");
    }
    case "mail_failed": return act("Письмо не ушло", [...facts, v ? `Счёт: ${v.number}` : "", `Кому: ${d.audience === "agency" ? "агентству" : "партнёру"} (${d.kind})`, `Ошибка: ${d.error || "—"}`, "В админке есть кнопка «Send again»."]);
  }
  throw new Error("No team text for " + e.kind);
}

// A test message shows whom it would have gone to.
export function testMail(m: Mail, e: any): Mail {
  const to = `${e.audience === "agency" ? "агентству" : "партнёру"} ${e.meant_for || ""}`.trim();
  return { subject: `[ТЕСТ → ${e.audience === "agency" ? "агентство" : "партнёр"}] ${m.subject}`,
    html: `<div style="background:#FDE68A;color:#15213D;padding:12px 16px;font:600 14px Arial,sans-serif;text-align:center;">🧪 ТЕСТ. В настоящей работе это письмо ушло бы ${esc(to)}. Сейчас его получили только мы.</div>${m.html}` };
}
