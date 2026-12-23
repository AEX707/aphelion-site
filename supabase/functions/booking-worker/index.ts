// Edge Function booking-worker: takes waiting messages from booking_events and sends them.
// Emails go through Resend, team messages to one Telegram chat.
// Secrets: RESEND_API_KEY, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID (already set for the other functions).
import { createClient } from "npm:@supabase/supabase-js@2";
import { agencyMail, esc, type Mail, partnerMail, teamText, testMail } from "./messages.ts";

const env = (k: string) => Deno.env.get(k) || "";
const RESEND = env("RESEND_API_URL") || "https://api.resend.com";
const TELEGRAM = env("TELEGRAM_API_URL") || "https://api.telegram.org";
const FROM = env("NOTIFY_FROM") || "Aphelion Expeditions <partners@aphelionexpeditions.com>";

async function email(id: number, to: string, m: Mail) {
  const res = await fetch(RESEND + "/emails", {
    method: "POST",
    // the same key on a second try = Resend does not send the email twice
    headers: { Authorization: "Bearer " + env("RESEND_API_KEY"), "Content-Type": "application/json", "Idempotency-Key": "booking-event-" + id },
    body: JSON.stringify({ from: FROM, to: [to], reply_to: "info@aphelionexpeditions.com", subject: m.subject.replace(/\s+/g, " ").slice(0, 200), html: m.html }),
  });
  if (!res.ok) throw new Error(`email ${res.status}: ${(await res.text()).slice(0, 300)}`);
  await new Promise((r) => setTimeout(r, 600)); // Resend: at most two emails a second
}

async function telegram(text: string) {
  const res = await fetch(`${TELEGRAM}/bot${env("TELEGRAM_BOT_TOKEN")}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: env("TELEGRAM_CHAT_ID"), text, disable_web_page_preview: true }),
  });
  if (!res.ok) throw new Error(`telegram ${res.status}`);
}

// Returns whom it was sent to. Throws when nothing could be sent.
// deno-lint-ignore no-explicit-any
async function deliver(e: any): Promise<string> {
  if (e.audience === "team") {
    const t = teamText(e);
    const hasTelegram = env("TELEGRAM_BOT_TOKEN") && env("TELEGRAM_CHAT_ID");
    if (hasTelegram) await telegram(t.text);
    if (hasTelegram && !t.alsoEmail) return "Telegram";
    const lines = t.text.split("\n");
    try {
      await email(e.id, e.team_email, { subject: `${lines[0]}: ${lines.find((x, i) => i > 0 && x && !x.startsWith("🧪"))}`, html: `<div style="font:15px/1.6 Arial,sans-serif;">${esc(t.text).replace(/\n/g, "<br>")}</div>` });
    } catch (err) {
      if (!hasTelegram) throw err;
      return "Telegram"; // it did arrive there; a second try would repeat it
    }
    return hasTelegram ? "Telegram + " + e.team_email : e.team_email;
  }
  if (!e.is_test && e.kind === "invoice" && !(e.settings.bank_details && e.settings.issuer_name)) {
    throw new Error("Bank details are not filled in (Admin, Bookings, Settings)");
  }
  if (!e.to) throw new Error("No email address");
  const m = e.audience === "agency" ? agencyMail(e) : partnerMail(e);
  await email(e.id, e.to, e.is_test ? testMail(m, e) : m);
  return e.to;
}

Deno.serve(async () => {
  const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
  let sent = 0, failed = 0;
  for (let round = 0; round < 5; round++) {
    const { data, error } = await db.rpc("booking_worker_claim", { p_limit: 10 });
    if (error) return Response.json({ error: "queue" }, { status: 500 });
    if (!data || !data.length) break;
    for (const e of data) {
      let to: string | null = null, problem: string | null = null;
      try { to = await deliver(e); sent++; } catch (err) { problem = err instanceof Error ? err.message : String(err); failed++; }
      await db.rpc("booking_worker_done", { p_id: e.id, p_ok: !problem, p_to: to, p_error: problem });
    }
  }
  return Response.json({ sent, failed });
});
