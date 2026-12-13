// Planning 2027: API per la pagina in web/. Tutto passa da un solo Durable Object ("Famiglia"),
// così Bruno e Daniela leggono e scrivono gli stessi dati senza ritardi.
import Anthropic from "@anthropic-ai/sdk";
import { DurableObject } from "cloudflare:workers";
import seed from "./seed.json";

const JSON_H = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: JSON_H });
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const DATE = /^\d{4}-\d\d-\d\d$/;
const KINDS = ["evento", "scadenza", "nota", "progetto"];

// tiene solo i campi noti, con lunghezze massime: i dati arrivano dal browser
function clean(v, by) {
  if (!v || typeof v !== "object" || typeof v.title !== "string" || !v.title.trim()) return null;
  const s = (x, n) => (typeof x === "string" ? x.slice(0, n) : "");
  const o = { kind: KINDS.includes(v.kind) ? v.kind : "evento", title: s(v.title, 100).trim(), who: s(v.who, 20) || "Famiglia", text: s(v.text, 4000) };
  if (o.kind === "evento") {
    if (!DATE.test(v.start) || !DATE.test(v.end)) return null;
    Object.assign(o, { start: v.start, end: v.end < v.start ? v.start : v.end, cat: s(v.cat, 20) || "evento" });
  } else o.date = DATE.test(v.date) ? v.date : "";
  if (o.kind === "scadenza") o.done = !!v.done;
  if (o.kind === "nota") o.pin = !!v.pin;
  if (o.kind === "progetto") {
    o.status = ["attivo", "pausa", "fatto"].includes(v.status) ? v.status : "attivo";
    o.tasks = (Array.isArray(v.tasks) ? v.tasks : []).slice(0, 100).map(t => ({ t: s(t?.t, 200), d: !!t?.d })).filter(t => t.t);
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
  async del(id) {
    await this.ctx.storage.delete("i:" + id);
    await this.ctx.storage.put("rev", Date.now());
  }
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
  required: ["kind", "title", "who", "cat", "start", "end", "date", "text", "tasks"],
  properties: {
    kind: { type: "string", enum: KINDS },
    title: { type: "string" },
    who: { type: "string", enum: ["Bruno", "Daniela", "Lea", "Famiglia"] },
    cat: { type: "string", enum: ["ferie", "lea", "comp", "evento", "viaggio", "tbd"] },
    start: { type: "string" },
    end: { type: "string" },
    date: { type: "string" },
    text: { type: "string" },
    tasks: { type: "array", items: { type: "string" } },
  },
};

const SYSTEM = `Trasformi una frase in una voce dell'agenda 2027 di una famiglia italiana: Bruno, la moglie Daniela, la figlia Lea.
kind: "evento" se accade in un giorno o periodo (ferie, vacanze, feste, viaggi, compleanni, appuntamenti); "scadenza" se va fatto o pagato entro una data (bollette, rinnovi, iscrizioni, documenti); "nota" se è un'informazione o un'idea da ricordare; "progetto" se è un obiettivo con più passi.
title: breve, in italiano. who: la persona interessata, "Famiglia" se riguarda tutti o non è chiaro.
cat (conta solo per evento): "ferie" ferie di Bruno, "lea" Lea a casa da scuola, "comp" compleanno, "viaggio" viaggi e desideri, "evento" il resto, "tbd" se non è chiaro.
start ed end (solo evento) e date (scadenza obbligatoria; nota e progetto se citata) nel formato YYYY-MM-DD, altrimenti "". end uguale a start per un giorno solo.
Se manca l'anno usa il 2027. Una data vaga ("a luglio") diventa l'intero periodo per un evento o l'ultimo giorno per una scadenza, spiegato in text.
text: dettagli utili o "". tasks: solo per progetto, le attività citate nella frase, altrimenti [].`;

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
    if (u.pathname === "/api/stato") return json({ password: !!env.PASSWORD, ai: !!env.ANTHROPIC_API_KEY });
    if (!env.PASSWORD) return json({ error: "Manca la variabile PASSWORD nel pannello Cloudflare." }, 503);
    const auth = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    if (!auth || !(await same(auth, env.PASSWORD))) return json({ error: "Password sbagliata." }, 401);
    const by = (request.headers.get("x-chi") || "").slice(0, 20);
    const store = env.STORE.get(env.STORE.idFromName("famiglia"));

    if (u.pathname === "/api/items" && request.method === "GET") return json(await store.all());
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
