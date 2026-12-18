// Katie booking webhook for Cloudflare Workers. Holds no secrets in code.
// Secrets (set in the Cloudflare dashboard): CAL_API_KEY, TOOL_TOKEN, RESEND_API_KEY, ELEVEN_WEBHOOK_SECRET
// Variables: CAL_USERNAME, CAL_EVENT_SLUG (wrangler.toml); NOTIFY_EMAIL (set in the dashboard, keeps the address out of the repo)
// Status: written 2026-12-18, UNTESTED. Test against a real Cal.com account before use.

const CAL = "https://api.cal.com/v2";
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });

// Hour (0-23) and weekday of an ISO instant in Eastern time.
function eastern(iso) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hour12: false, weekday: "short" }).formatToParts(new Date(iso));
  return { hour: +p.find(x => x.type === "hour").value % 24, day: p.find(x => x.type === "weekday").value };
}
const inHours = iso => { const e = eastern(iso); return !["Sat", "Sun"].includes(e.day) && e.hour >= 9 && e.hour < 17; };


const esc = t => String(t ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// ElevenLabs signs post-call webhooks: header "ElevenLabs-Signature: t=<ts>,v0=<hmac>" over `${ts}.${rawBody}`.
async function validSignature(raw, header, secret) {
  const m = /t=(\d+),v0=([0-9a-f]+)/.exec(header || "");
  if (!m || Math.abs(Date.now() / 1000 - +m[1]) > 1800) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${m[1]}.${raw}`));
  const hex = [...new Uint8Array(sig)].map(x => x.toString(16).padStart(2, "0")).join("");
  return hex === m[2];
}

async function emailSummary(env, ev) {
  const d = ev.data || {};
  const a = d.analysis || {};
  const got = Object.entries(a.data_collection_results || {}).map(([k, v]) => `<li><b>${esc(k)}:</b> ${esc(v && v.value)}</li>`).join("");
  const lines = (d.transcript || []).map(t => `<p><b>${t.role === "agent" ? "Katie" : "Caller"}:</b> ${esc(t.message)}</p>`).join("");
  const html = `<h2>Katie call summary</h2><p>${esc(a.transcript_summary || "No summary.")}</p>` +
    (got ? `<h3>Details collected</h3><ul>${got}</ul>` : "") +
    `<p><b>Call result:</b> ${esc(a.call_successful || "unknown")}</p><h3>Transcript</h3>${lines}`;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ from: "Katie <onboarding@resend.dev>", to: [env.NOTIFY_EMAIL], subject: "Katie call: " + (a.call_summary_title || "new call"), html }),
  });
  if (!r.ok) console.log("resend failed", r.status, await r.text());
  return r.ok;
}

export default {
  async fetch(req, env) {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (new URL(req.url).pathname === "/call-summary") {
      const raw = await req.text();
      if (!(await validSignature(raw, req.headers.get("elevenlabs-signature"), env.ELEVEN_WEBHOOK_SECRET))) return json({ error: "bad signature" }, 401);
      const ev = JSON.parse(raw);
      if (ev.type === "post_call_transcription") await emailSummary(env, ev);
      return json({ ok: true });
    }
    if (req.headers.get("authorization") !== `Bearer ${env.TOOL_TOKEN}`) return json({ error: "unauthorized" }, 401);
    const url = new URL(req.url);
    const b = await req.json().catch(() => ({}));
    console.log("katie request", url.pathname, "fields:", Object.keys(b).join(","), "start:", b.start || "-"); // no personal data logged

    if (url.pathname === "/slots") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || "")) return json({ error: "date must be YYYY-MM-DD" }, 400);
      const q = new URLSearchParams({
        username: env.CAL_USERNAME, eventTypeSlug: env.CAL_EVENT_SLUG,
        start: b.date, end: b.date, timeZone: b.timezone || "America/New_York",
      });
      const r = await fetch(`${CAL}/slots?${q}`, { headers: { Authorization: `Bearer ${env.CAL_API_KEY}`, "cal-api-version": "2024-09-04" } });
      const d = await r.json();
      const day = Object.values(d.data || {}).flat().map(s => s.start).filter(inHours);
      return json({ date: b.date, times: day.slice(0, 8) });
    }

    if (url.pathname === "/book") {
      for (const k of ["start", "name", "email", "phone", "timezone"]) if (!b[k]) { console.log("book rejected: missing", k); return json({ error: `missing ${k}` }, 400); }
      if (!inHours(b.start)) { console.log("book rejected: outside hours", b.start); return json({ error: "outside business hours" }, 400); }
      // Phone must be E.164 for Cal.com; assume US if 10 digits.
      const digits = String(b.phone).replace(/\D/g, "");
      const phone = digits.length === 10 ? `+1${digits}` : digits.length === 11 && digits[0] === "1" ? `+${digits}` : `+${digits}`;
      const base = {
        start: new Date(b.start).toISOString(),
        username: env.CAL_USERNAME, eventTypeSlug: env.CAL_EVENT_SLUG,
      };
      const attempts = [
        { ...base, attendee: { name: b.name, email: b.email, timeZone: b.timezone, phoneNumber: phone, language: "en" },
          bookingFieldsResponses: { notes: `Topic: ${String(b.topic || "").slice(0, 300)}. Phone: ${phone}. Booked by Katie.` } },
        { ...base, attendee: { name: b.name, email: b.email, timeZone: b.timezone, language: "en" } }, // fallback: no phone/notes
      ];
      let last;
      for (const body of attempts) {
        const r = await fetch(`${CAL}/bookings`, {
          method: "POST",
          headers: { Authorization: `Bearer ${env.CAL_API_KEY}`, "cal-api-version": "2024-08-13", "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        const d = await r.json().catch(() => ({}));
        if (r.ok) return json({ booked: true, start: b.start });
        last = { status: r.status, detail: d };
        console.log("cal booking failed", JSON.stringify(last)); // visible in Cloudflare Logs
      }
      return json({ booked: false, error: last }, 502);
    }
    return json({ error: "not found" }, 404);
  },
};
