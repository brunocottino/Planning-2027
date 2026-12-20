// Planning 2027: API per la pagina in web/. Tutto passa da un solo Durable Object ("Famiglia"),
// così Bruno e Daniela leggono e scrivono gli stessi dati senza ritardi.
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

/* ---------- "capisci": la frase detta diventa una voce, con l'IA gratuita di Cloudflare (Workers AI) ----------
   Sul piano gratuito c'è una quota al giorno; finita quella la chiamata fallisce e la pagina usa il suo interprete locale. */
const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const GG = ["domenica", "lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato"];
const CATS_AI = ["evento", "salute", "lavoro", "scuola", "sport", "commissioni", "viaggio", "comp", "ferie", "lea"];
const AI_SCHEMA = {
  type: "object",
  properties: {
    tipo: { type: "string", enum: ["evento", "scadenza", "nota", "lista", "spesa"] },
    titolo: { type: "string" },
    chi: { type: "string", enum: ["Bruno", "Daniela", "Lea", "Famiglia"] },
    categoria: { type: "string", enum: CATS_AI },
    giorno: { type: "string" },
    giorno_fine: { type: "string" },
    ora: { type: "string" },
    ora_fine: { type: "string" },
    ripeti: { type: "string", enum: ["", "settimana", "mese", "trimestre", "anno"] },
    voci: { type: "array", items: { type: "string" } },
    dettagli: { type: "string" },
  },
  required: ["tipo", "titolo", "chi"],
};
function aiPrompt(today, me) {
  const t0 = Date.parse(today + "T12:00:00Z");
  const days = [];
  for (let i = 0; i < 15; i++) {
    const d = new Date(t0 + i * 864e5);
    days.push(`${d.toISOString().slice(0, 10)} ${GG[d.getUTCDay()]}${i === 0 ? " (oggi)" : i === 1 ? " (domani)" : i === 2 ? " (dopodomani)" : ""}`);
  }
  return `Sei l'assistente dell'agenda di una famiglia italiana di Vigevano: Bruno (papà), Daniela (mamma), Lea (la figlia, va a scuola). Chi parla adesso è ${me || "Bruno"}.
Trasforma la frase in UNA voce dell'agenda e rispondi solo con il JSON richiesto.
Calendario dei prossimi giorni:
${days.join("\n")}
L'agenda va dal 2026-12-01 al 2027-12-31: senza anno usa la prima data futura.

tipo:
- "evento": succede in un giorno o un periodo (appuntamento, visita, cena, festa, partita, viaggio, ferie, riunione, telefonata a un'ora).
- "scadenza": una cosa da fare o pagare, con o senza data ("ricordami di", "devo", "pagare", "rinnovare", "chiamare" senza un'ora precisa).
- "spesa": cose da comprare al supermercato o in negozio; metti ogni prodotto in voci, con la quantità se detta ("2 litri di latte").
- "lista": un elenco che non è la spesa (valigia, regali, cose per la scuola), con le voci.
- "nota": un'informazione da ricordare senza nulla da fare (codici, idee, misure).
titolo: breve e chiaro, con la maiuscola, senza data, ora e persona se sono già nei campi (es. "Dentista", "Cena dai nonni", "Pagare il bollo"). Se dice solo "un appuntamento" senza dire con chi, il titolo è "Appuntamento".
chi: la persona interessata. "io", "devo", "ho" = ${me || "Bruno"}. "noi", "tutti", la casa = "Famiglia". Visite, scuola, attività di Lea = "Lea".
categoria (solo evento): salute (medici, dentista, esami), lavoro, scuola (scuola e attività di Lea), sport, commissioni (negozi, uffici, banca, auto), viaggio, comp (compleanni e feste), ferie (ferie di Bruno), lea (Lea a casa da scuola), evento (tutto il resto).
giorno: YYYY-MM-DD. Per l'evento è il giorno in cui succede; per la scadenza è il giorno entro cui farla. Lascia "" se la frase non dice quando. giorno_fine solo per periodi di più giorni.
ora e ora_fine: HH:MM nel formato 24 ore. Le ore da 1 a 7 senza "di mattina" sono di pomeriggio (alle 5 = 17:00). "pranzo" = 13:00, "cena" = 20:00, "mattina" = 09:00, "pomeriggio" = 15:00, "sera" = 20:00, se non c'è un'ora precisa. Senza indicazioni lascia "".
ripeti: "settimana" se dice "ogni lunedì" o simili, "mese" per "ogni mese", altrimenti "".
dettagli: luogo, indirizzo o altro detto nella frase che non sta nel titolo, altrimenti "".`;
}
// modelli provati (solo per la scelta, poi resta MODEL)
const PROVA = { llama: MODEL, oss: "@cf/openai/gpt-oss-120b", qwen: "@cf/qwen/qwen3-30b-a3b-fp8", mistral: "@cf/mistralai/mistral-small-3.1-24b-instruct", scout: "@cf/meta/llama-4-scout-17b-16e-instruct" };
const textOf = r => {
  if (!r) return null;
  if (r.response !== undefined) return r.response;
  if (r.output_text) return r.output_text;
  const ch = r.choices && r.choices[0] && r.choices[0].message && r.choices[0].message.content;
  if (ch) return ch;
  const msg = Array.isArray(r.output) && r.output.find(o => o.type === "message");
  return msg && msg.content && msg.content[0] && msg.content[0].text;
};
async function capisci(env, text, today, me, m, fmt) {
  const model = PROVA[m] || MODEL;
  const sys = aiPrompt(today, me) + "\nRispondi SOLO con un oggetto JSON con le chiavi: tipo, titolo, chi, categoria, giorno, giorno_fine, ora, ora_fine, ripeti, voci, dettagli.";
  const opt = m === "oss"
    ? { instructions: sys, input: text, reasoning: { effort: "low" } }
    : { messages: [{ role: "system", content: sys }, { role: "user", content: text }], max_tokens: 400, temperature: 0 };
  if (fmt && m !== "oss") opt.response_format = { type: "json_schema", json_schema: AI_SCHEMA };
  let o = textOf(await env.AI.run(model, opt));
  if (typeof o === "string") { const x = o.replace(/<think>[\s\S]*?<\/think>/g, "").match(/\{[\s\S]*\}/); o = x ? JSON.parse(x[0]) : null; }
  return o && typeof o === "object" ? o : null;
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
    // Accesso libero (scelta di Bruno, dicembre 2026). Per rimettere il lucchetto: variabile PROTEZIONE = "si" su Cloudflare.
    const lock = env.PROTEZIONE === "si" && !!env.CHIAVE;
    if (u.pathname === "/api/stato") return json({ protetto: lock });
    const store = env.STORE.get(env.STORE.idFromName("famiglia"));
    if (u.pathname === "/api/calendario.ics") {
      const k = u.searchParams.get("k") || "";
      if (!(await same(k, await feedKey(env, store)))) return new Response("Non autorizzato", { status: 401 });
      const { items } = await store.all();
      return new Response(ics(items), { headers: { "content-type": "text/calendar; charset=utf-8", "cache-control": "private, max-age=900", "x-robots-tag": "noindex" } });
    }
    // con il lucchetto attivo la pagina manda la CHIAVE ricevuta una volta dal link di famiglia ?k=...
    if (lock) {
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
    if (u.pathname === "/api/capisci" && request.method === "POST") {
      if (!env.AI) return json({ error: "non attivo" }, 501);
      const b = await request.json().catch(() => ({}));
      const text = typeof b.text === "string" ? b.text.slice(0, 500).trim() : "";
      const today = DATE.test(b.today) ? b.today : new Date().toISOString().slice(0, 10);
      if (!text) return json({ error: "frase vuota" }, 400);
      try {
        const r = await Promise.race([capisci(env, text, today, by, b.m, b.fmt), new Promise((_, no) => setTimeout(() => no(new Error("lento")), 20000))]);
        return r ? json(r) : json({ error: "non capita" }, 422);
      } catch (e) {
        return json({ error: "non disponibile", d: String(e && e.message || e).slice(0, 200) }, 503);
      }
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
    return json({ error: "non trovato" }, 404);
  },
};
