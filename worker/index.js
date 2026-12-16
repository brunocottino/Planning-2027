// Planning 2027: API per la pagina in web/. Tutto passa da un solo Durable Object ("Famiglia"),
// così Bruno e Daniela leggono e scrivono gli stessi dati senza ritardi.
import Anthropic from "@anthropic-ai/sdk";
import { DurableObject } from "cloudflare:workers";
import seed from "./seed.json";

const JSON_H = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: JSON_H });
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const DATE = /^\d{4}-\d\d-\d\d$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const KINDS = ["evento", "scadenza", "lista", "nota", "progetto"];
const REP = ["settimana", "mese", "trimestre", "anno"];

// tiene solo i campi noti, con lunghezze massime: i dati arrivano dal browser
function clean(v, by) {
  if (!v || typeof v !== "object" || typeof v.title !== "string" || !v.title.trim()) return null;
  const s = (x, n) => (typeof x === "string" ? x.slice(0, n) : "");
  const o = { kind: KINDS.includes(v.kind) ? v.kind : "evento", title: s(v.title, 100).trim(), who: s(v.who, 20) || "Famiglia", text: s(v.text, 4000) };
  if (o.kind === "evento") {
    if (!DATE.test(v.start) || !DATE.test(v.end)) return null;
    Object.assign(o, { start: v.start, end: v.end < v.start ? v.start : v.end, cat: s(v.cat, 20) || "evento" });
    if (TIME.test(v.time)) { o.time = v.time; if (TIME.test(v.tend) && v.tend > v.time) o.tend = v.tend; }
  } else o.date = DATE.test(v.date) ? v.date : "";
  if (o.kind === "scadenza") {
    o.done = !!v.done;
    if (REP.includes(v.rep)) o.rep = v.rep;
    if (v.nextMade) o.nextMade = true;
    if (TIME.test(v.time)) o.time = v.time;
  }
  if (o.kind === "nota") o.pin = !!v.pin;
  if (o.kind === "progetto") o.status = ["attivo", "pausa", "fatto"].includes(v.status) ? v.status : "attivo";
  if (o.kind === "progetto" || o.kind === "lista") {
    o.tasks = (Array.isArray(v.tasks) ? v.tasks : []).slice(0, 300).map(t => ({ t: s(t?.t, 200), d: !!t?.d })).filter(t => t.t);
  }
  o.at = Number.isFinite(v.at) ? v.at : Date.now();
  o.by = s(v.by, 20) || by || "";
  o.upd = Date.now();
  return o;
}

export class Famiglia extends DurableObject {
  async all() {
    if (!(await this.ctx.storage.get("seeded"))) {
      // primo avvio: i dati inseriti finora nel Planning su Claude
      const put = {};
      for (const [id, v] of Object.entries(seed)) { const o = clean({ ...v, text: v.text || v.note }, ""); if (o) put["i:" + id] = o; }
      const keys = Object.keys(put);
      for (let i = 0; i < keys.length; i += 100) await this.ctx.storage.put(Object.fromEntries(keys.slice(i, i + 100).map(k => [k, put[k]])));
      await this.ctx.storage.put("seeded", true);
    }
    if (!(await this.ctx.storage.get("v2"))) {
      // i weekend di Lea a casa ora sono automatici nella pagina: tolgo le vecchie voci "we-"
      const old = await this.ctx.storage.list({ prefix: "i:we-" });
      if (old.size) await this.ctx.storage.delete([...old.keys()]);
      await this.ctx.storage.put("v2", true);
    }
    const m = await this.ctx.storage.list({ prefix: "i:" });
    const items = {};
    for (const [k, v] of m) items[k.slice(2)] = v;
    return { items, rev: (await this.ctx.storage.get("rev")) || 0 };
  }
  async put(id, v, by) {
    const o = clean(v, by);
    if (!o) return null;
    await this.ctx.storage.put("i:" + id, o);
    await this.ctx.storage.put("rev", Date.now());
    return o;
  }
  async feedKey() {
    let k = await this.ctx.storage.get("feedKey");
    if (!k) {
      k = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, "0")).join("");
      await this.ctx.storage.put("feedKey", k);
    }
    return k;
  }
  // lista della spesa condivisa: ogni modifica è un'operazione applicata qui, così due telefoni insieme non si cancellano a vicenda
  async spesa(ops, by) {
    const st = (await this.ctx.storage.get("spesa")) || { items: [], hist: {} };
    const s = (x, n) => (typeof x === "string" ? x.replace(/\s+/g, " ").trim().slice(0, n) : "");
    const key = t => t.toLowerCase();
    for (const o of Array.isArray(ops) ? ops.slice(0, 50) : []) {
      if (!o || typeof o !== "object") continue;
      const it = st.items.find(x => x.k === o.k);
      if (o.op === "add") {
        const t = s(o.t, 80); if (!t) continue;
        const same = st.items.find(x => !x.d && key(x.t) === key(t));
        if (same) { if (o.q) same.q = s(o.q, 30); continue; }
        if (st.items.length >= 300) continue;
        st.items.push({ k: s(o.k, 20) || Math.random().toString(36).slice(2, 10), t, q: s(o.q, 30), c: s(o.c, 40), by: by || "", at: Date.now(), d: false });
      } else if (o.op === "check" && it) { it.d = !!o.d; it.dAt = Date.now(); it.dBy = by || ""; }
      else if (o.op === "edit" && it) { const t = s(o.t, 80); if (t) it.t = t; it.q = s(o.q, 30); if (o.c) it.c = s(o.c, 40); }
      else if (o.op === "del" && it) st.items = st.items.filter(x => x !== it);
      else if (o.op === "done" || o.op === "clear") {
        for (const x of st.items.filter(x => o.op === "clear" || x.d)) {
          const h = st.hist[key(x.t)] || { t: x.t, n: 0 };
          if (x.d) { h.n++; h.last = Date.now(); }
          h.c = x.c || h.c; st.hist[key(x.t)] = h;
        }
        st.items = o.op === "clear" ? [] : st.items.filter(x => !x.d);
        const hk = Object.keys(st.hist);
        if (hk.length > 150) for (const k of hk.sort((a, b) => (st.hist[a].last || 0) - (st.hist[b].last || 0)).slice(0, hk.length - 150)) delete st.hist[k];
      } else if (o.op === "forget") delete st.hist[key(s(o.t, 80))];
    }
    st.upd = Date.now();
    if (ops && ops.length) await this.ctx.storage.put("spesa", st);
    return st;
  }
  // chi accompagna e chi ritira Lea, giorno per giorno
  async turni(op, by) {
    const t = (await this.ctx.storage.get("turni")) || {};
    if (op && /^\d{4}-\d\d-\d\d$/.test(op.d) && ["porta", "prende"].includes(op.f)) {
      const v = typeof op.v === "string" ? op.v.slice(0, 20) : "";
      t[op.d] = { ...(t[op.d] || {}), [op.f]: v };
      const cut = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
      for (const d of Object.keys(t)) if (d < cut) delete t[d];
      await this.ctx.storage.put("turni", t);
    }
    return t;
  }
  async del(id) {
    await this.ctx.storage.delete("i:" + id);
    await this.ctx.storage.put("rev", Date.now());
  }
}

// indirizzo segreto del calendario in abbonamento: deriva dalla password, cambia se cambia la password
// senza CHIAVE la chiave del calendario è casuale, creata una volta e tenuta nel Durable Object
async function feedKey(env, store) {
  if (!env.CHIAVE) return store.feedKey();
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("ics:" + env.CHIAVE));
  return [...new Uint8Array(h)].slice(0, 16).map(b => b.toString(16).padStart(2, "0")).join("");
}
const icsText = s => String(s || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const icsDate = d => d.replace(/-/g, "");
const dayAfter = d => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + 1); return t.toISOString().slice(0, 10); };
function fold(line) { // righe al massimo di 75 byte, come vuole lo standard
  const out = []; let cur = "", n = 0;
  for (const ch of line) { const b = new TextEncoder().encode(ch).length; if (n + b > 74) { out.push(cur); cur = " "; n = 1; } cur += ch; n += b; }
  out.push(cur); return out.join("\r\n");
}
function ics(items) {
  const now = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
  const L = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Planning//IT", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "X-WR-CALNAME:Planning", "X-WR-TIMEZONE:Europe/Rome", "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H"];
  for (const [id, e] of Object.entries(items)) {
    if (id.startsWith("we-")) continue; // i weekend di Lea a casa riempirebbero il calendario
    let start, end, title = e.title;
    let timed = false;
    if (e.kind === "evento") {
      if (e.who && e.who !== "Famiglia") title = e.who + ": " + title;
      if (e.time && e.start === e.end) {
        // ora locale "fluttuante": il telefono la legge nel suo fuso (Italia)
        timed = true; start = icsDate(e.start) + "T" + e.time.replace(":", "") + "00";
        const fine = e.tend || String(Math.min(23, +e.time.slice(0, 2) + 1)).padStart(2, "0") + e.time.slice(2);
        end = icsDate(e.start) + "T" + fine.replace(":", "") + "00";
      } else { start = e.start; end = dayAfter(e.end); }
    }
    else if (e.kind === "scadenza" && e.date && !e.done) { start = e.date; end = dayAfter(e.date); title = "Scadenza: " + title; }
    else continue;
    L.push("BEGIN:VEVENT", "UID:" + id + "@planning-2027", "DTSTAMP:" + now, timed ? "DTSTART:" + start : "DTSTART;VALUE=DATE:" + icsDate(start), timed ? "DTEND:" + end : "DTEND;VALUE=DATE:" + icsDate(end),
      fold("SUMMARY:" + icsText(title)), timed ? "TRANSP:OPAQUE" : "TRANSP:TRANSPARENT");
    if (e.text) L.push(fold("DESCRIPTION:" + icsText(e.text)));
    if (e.kind === "scadenza") L.push("BEGIN:VALARM", "ACTION:DISPLAY", fold("DESCRIPTION:" + icsText(title)), "TRIGGER:-PT15H", "END:VALARM");
    L.push("END:VEVENT");
  }
  L.push("END:VCALENDAR");
  return L.join("\r\n") + "\r\n";
}

// confronto a tempo costante della password
async function same(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([a, b].map(s => crypto.subtle.digest("SHA-256", enc.encode(s))));
  return crypto.subtle.timingSafeEqual(x, y);
}

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["kind", "title", "who", "cat", "start", "end", "date", "rep", "text", "tasks"],
  properties: {
    kind: { type: "string", enum: KINDS },
    title: { type: "string" },
    who: { type: "string", enum: ["Bruno", "Daniela", "Lea", "Famiglia"] },
    cat: { type: "string", enum: ["ferie", "lea", "comp", "evento", "viaggio", "tbd"] },
    start: { type: "string" },
    end: { type: "string" },
    date: { type: "string" },
    rep: { type: "string", enum: ["", ...REP] },
    text: { type: "string" },
    tasks: { type: "array", items: { type: "string" } },
  },
};

const SYSTEM = `Trasformi una frase in una voce dell'agenda 2027 di una famiglia italiana: Bruno, la moglie Daniela, la figlia Lea.
kind: "evento" se accade in un giorno o periodo (ferie, vacanze, feste, viaggi, compleanni, appuntamenti); "scadenza" se va fatto o pagato entro una data (bollette, rinnovi, iscrizioni, documenti); "lista" se è un elenco di cose da comprare o preparare (spesa, valigia, regali), con le voci in tasks; "nota" se è un'informazione o un'idea da ricordare; "progetto" se è un obiettivo con più passi.
title: breve, in italiano. who: la persona interessata, "Famiglia" se riguarda tutti o non è chiaro.
cat (conta solo per evento): "ferie" ferie di Bruno, "lea" Lea a casa da scuola, "comp" compleanno, "viaggio" viaggi e desideri, "evento" il resto, "tbd" se non è chiaro.
start ed end (solo evento) e date (scadenza obbligatoria; nota e progetto se citata) nel formato YYYY-MM-DD, altrimenti "". end uguale a start per un giorno solo.
Se manca l'anno usa il 2027, tranne dicembre ancora da venire nel 2026. Una data vaga ("a luglio") diventa l'intero periodo per un evento o l'ultimo giorno per una scadenza, spiegato in text.
rep (solo scadenza): "settimana", "mese", "trimestre" o "anno" se si ripete (bollette, abbonamenti, rate), altrimenti "".
text: dettagli utili o "". tasks: per progetto le attività citate, per lista le voci citate, altrimenti [].`;

async function parse(env, text, today) {
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const r = await client.beta.messages.create({
    model: "claude-opus-5-5",
    max_tokens: 2000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
    system: SYSTEM,
    messages: [{ role: "user", content: `Oggi è ${today}.\nFrase: ${text}` }],
  });
  if (r.stop_reason === "refusal" || r.stop_reason === "max_tokens") return null;
  const t = r.content.find(b => b.type === "text");
  return t ? JSON.parse(t.text) : null;
}

export default {
  async fetch(request, env) {
    const u = new URL(request.url);
    if (!u.pathname.startsWith("/api/")) {
      const r = await env.ASSETS.fetch(request);
      const h = new Headers(r.headers);
      h.set("x-robots-tag", "noindex");
      return new Response(r.body, { status: r.status, headers: h });
    }
    if (u.pathname === "/api/stato") return json({ protetto: !!env.CHIAVE, ai: !!env.ANTHROPIC_API_KEY });
    const store = env.STORE.get(env.STORE.idFromName("famiglia"));
    if (u.pathname === "/api/calendario.ics") {
      const k = u.searchParams.get("k") || "";
      if (!(await same(k, await feedKey(env, store)))) return new Response("Non autorizzato", { status: 401 });
      const { items } = await store.all();
      return new Response(ics(items), { headers: { "content-type": "text/calendar; charset=utf-8", "cache-control": "private, max-age=900", "x-robots-tag": "noindex" } });
    }
    // CHIAVE (pannello Cloudflare) protegge i dati: la pagina la riceve una volta dal link di famiglia ?k=...
    if (env.CHIAVE) {
      const k = request.headers.get("x-chiave") || "";
      if (!k || !(await same(k, env.CHIAVE))) return json({ error: "Link di famiglia mancante o sbagliato." }, 401);
    }
    const by = decodeURIComponent(request.headers.get("x-chi") || "").slice(0, 20);

    if (u.pathname === "/api/items" && request.method === "GET") return json(await store.all());
    if (u.pathname === "/api/turni") {
      const body = request.method === "POST" ? await request.json().catch(() => null) : null;
      return json(await store.turni(body, by));
    }
    if (u.pathname === "/api/spesa") {
      if (request.method === "GET") return json(await store.spesa([], by));
      if (request.method === "POST") { const body = await request.json().catch(() => ({})); return json(await store.spesa(body.ops, by)); }
    }
    if (u.pathname === "/api/feed") return json({ url: `${u.origin}/api/calendario.ics?k=${await feedKey(env, store)}` });
    const m = u.pathname.match(/^\/api\/items\/([^/]+)$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      if (!ID.test(id)) return json({ error: "id non valido" }, 400);
      if (request.method === "PUT") {
        const body = await request.json().catch(() => null);
        const o = await store.put(id, body, by);
        return o ? json({ ok: true, item: o }) : json({ error: "dati non validi" }, 400);
      }
      if (request.method === "DELETE") { await store.del(id); return json({ ok: true }); }
    }
    if (u.pathname === "/api/parse" && request.method === "POST") {
      if (!env.ANTHROPIC_API_KEY) return json({ error: "Interpretazione non attiva" }, 501);
      const b = await request.json().catch(() => ({}));
      const text = typeof b.text === "string" ? b.text.slice(0, 1000).trim() : "";
      const today = DATE.test(b.today) ? b.today : new Date().toISOString().slice(0, 10);
      if (!text) return json({ error: "frase vuota" }, 400);
      try {
        const r = await parse(env, text, today);
        return r ? json(r) : json({ error: "non interpretata" }, 422);
      } catch (e) {
        if (e instanceof Anthropic.RateLimitError) return json({ error: "Troppe richieste, riprova tra poco." }, 429);
        if (e instanceof Anthropic.AuthenticationError) return json({ error: "Chiave Anthropic non valida." }, 502);
        if (e instanceof Anthropic.APIError) return json({ error: "Servizio di interpretazione non disponibile." }, 502);
        return json({ error: "non interpretata" }, 422);
      }
    }
    return json({ error: "non trovato" }, 404);
  },
};
