// Katie booking webhook for Cloudflare Workers. Holds no secrets in code.
// Secrets (set in the Cloudflare dashboard): CAL_API_KEY, TOOL_TOKEN
// Variables (wrangler.toml): CAL_USERNAME, CAL_EVENT_SLUG
// Status: written 2026-12-18, UNTESTED. Test against a real Cal.com account before use.

const CAL = "https://api.cal.com/v2";
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });

// Hour (0-23) and weekday of an ISO instant in Eastern time.
function eastern(iso) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hour12: false, weekday: "short" }).formatToParts(new Date(iso));
  return { hour: +p.find(x => x.type === "hour").value % 24, day: p.find(x => x.type === "weekday").value };
}
const inHours = iso => { const e = eastern(iso); return !["Sat", "Sun"].includes(e.day) && e.hour >= 9 && e.hour < 17; };

export default {
  async fetch(req, env) {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (req.headers.get("authorization") !== `Bearer ${env.TOOL_TOKEN}`) return json({ error: "unauthorized" }, 401);
    const url = new URL(req.url);
    const b = await req.json().catch(() => ({}));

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
      for (const k of ["start", "name", "email", "phone", "timezone"]) if (!b[k]) return json({ error: `missing ${k}` }, 400);
      if (!inHours(b.start)) return json({ error: "outside business hours" }, 400);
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
