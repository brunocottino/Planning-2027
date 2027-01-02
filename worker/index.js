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
    if (TIME.test(v.time)) { o.time = v.time; if (TIME.test(v.tend) && (v.tend > v.time || o.end > o.start)) o.tend = v.tend; }
    if (s(v.place, 80).trim()) o.place = s(v.place, 80).trim();
    // allenamento: sport, minuti, km, com'è andata, fatto
    if (o.cat === "sport" && v.sport && typeof v.sport === "object") {
      const p = v.sport, n = (x, m, d) => (Number.isFinite(+x) && +x > 0 && +x <= m ? +(+x).toFixed(d) : 0);
      o.sport = { s: s(p.s, 20) || "altro" };
      if (p.ok) o.sport.ok = true;
      if (n(p.min, 1440, 0)) o.sport.min = n(p.min, 1440, 0);
      if (n(p.km, 2000, 2)) o.sport.km = n(p.km, 2000, 2);
      if (n(p.v, 3, 0)) o.sport.v = n(p.v, 3, 0);
      for (const [k, m] of Object.entries({ vas: 2000, lun: 100, dis: 9000, passi: 200000, pis: 200, buc: 54, colp: 300, bpm: 230, kcal: 9999 })) if (n(p[k], m, 0)) o.sport[k] = n(p[k], m, 0);
      if (n(p.esi, 2, 0)) o.sport.esi = n(p.esi, 2, 0);
      if (s(p.ris, 30).trim()) o.sport.ris = s(p.ris, 30).trim();
      // esercizi: nome, serie, ripetizioni, chili
      if (Array.isArray(p.ex)) {
        const ex = p.ex.slice(0, 30).map(x => ({ n: s(x?.n, 40).trim(), ...(n(x?.s, 99, 0) ? { s: n(x.s, 99, 0) } : {}), ...(n(x?.r, 999, 0) ? { r: n(x.r, 999, 0) } : {}), ...(n(x?.kg, 999, 1) ? { kg: n(x.kg, 999, 1) } : {}) })).filter(x => x.n);
        if (ex.length) o.sport.ex = ex;
      }
    }
    const g = v.geo;
    if (g && Number.isFinite(g.lat) && Number.isFinite(g.lon) && Math.abs(g.lat) <= 90 && Math.abs(g.lon) <= 180) o.geo = { lat: +g.lat.toFixed(4), lon: +g.lon.toFixed(4), cc: s(g.cc, 2), n: s(g.n, 60), q: s(g.q, 80) };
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

// le cose di Bruno le vede solo Bruno, quelle di Daniela solo Daniela; Famiglia e Lea tutti
const ADULTI = ["Bruno", "Daniela"];
function perChi(items, chi) {
  if (!chi) return items || {};
  return Object.fromEntries(Object.entries(items || {}).filter(([, v]) => !ADULTI.includes(v.who) || v.who === chi));
}
const vedi = (all, chi) => ({ ...all, items: perChi(all.items, chi) });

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
  // obiettivo settimanale di sport, con la data di ogni cambio: la costanza si misura con l'obiettivo di allora
  async obiettivi(chi, n, oggi) {
    const o = (await this.ctx.storage.get("sport-obiettivi")) || {};
    if (chi) {
      const l = (o[chi] || []).filter(x => x.d !== oggi);
      l.push({ d: oggi, n }); o[chi] = l.slice(-60);
      await this.ctx.storage.put("sport-obiettivi", o);
    }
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
    const same = t => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim().split(" ").map(w => (w.length > 3 ? w.replace(/[aeiou]$/, "") : w)).join(" ");
    for (const o of Array.isArray(ops) ? ops.slice(0, 50) : []) {
      if (!o || typeof o !== "object") continue;
      const it = st.items.find(x => x.k === o.k);
      if (o.op === "add") {
        const t = s(o.t, 80); if (!t) continue;
        const dup = st.items.find(x => !x.d && same(x.t) === same(t));
        if (dup) { if (o.q) dup.q = s(o.q, 30); continue; }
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
  // spazio privato: chiavi "p:<persona>:<id>", fuori da all(), quindi mai nel calendario, nel widget o all'assistente
  async pinCheck(who, pin) {
    const rec = await this.ctx.storage.get("pin:" + who);
    if (!rec) return { set: false };
    const f = (await this.ctx.storage.get("pinfail:" + who)) || { n: 0, until: 0 };
    if (f.until > Date.now()) return { set: true, ok: false, wait: Math.ceil((f.until - Date.now()) / 60000) };
    if (!pin) return { set: true, ok: false, empty: true }; // nessun codice inviato: non conta come tentativo
    const ok = typeof pin === "string" && /^\d{4,8}$/.test(pin) && (await same(await pinHash(who, pin, rec.salt), rec.h));
    if (ok) { if (f.n) await this.ctx.storage.delete("pinfail:" + who); }
    else { f.n++; if (f.n >= 5) { f.until = Date.now() + 15 * 60000; f.n = 0; } await this.ctx.storage.put("pinfail:" + who, f); }
    return { set: true, ok };
  }
  async pinSet(who, pin, old) {
    if (!/^\d{4,8}$/.test(pin || "")) return { error: "Il codice va da 4 a 8 cifre." };
    const c = await this.pinCheck(who, old || "");
    if (c.set && !c.ok) return { error: c.wait ? `Troppi tentativi: riprova tra ${c.wait} min.` : "Codice attuale sbagliato." };
    const salt = [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, "0")).join("");
    await this.ctx.storage.put("pin:" + who, { salt, h: await pinHash(who, pin, salt) });
    return { ok: true };
  }
  async privAll(who) {
    const m = await this.ctx.storage.list({ prefix: "p:" + who + ":" });
    const items = {};
    for (const [k, v] of m) items[k.slice(who.length + 3)] = v;
    return items;
  }
  async privPut(who, id, v) {
    const o = clean(v, who);
    if (!o || !["lista", "nota"].includes(o.kind)) return null;
    const n = (await this.ctx.storage.list({ prefix: "p:" + who + ":" })).size;
    if (n >= 500 && !(await this.ctx.storage.get("p:" + who + ":" + id))) return null;
    await this.ctx.storage.put("p:" + who + ":" + id, o);
    return o;
  }
  async privDel(who, id) { await this.ctx.storage.delete("p:" + who + ":" + id); }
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
const PRIV = ["Bruno", "Daniela"];
async function pinHash(who, pin, salt) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("privato:" + who + ":" + salt + ":" + pin));
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, "0")).join("");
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
// scelto il 20/12/2026 dopo una prova su frasi vere: l'unico che azzecca tipo, giorni e periodi
const MODEL = "@cf/openai/gpt-oss-120b";
const GG = ["domenica", "lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato"];
function aiPrompt(today, me) {
  const t0 = Date.parse(today + "T12:00:00Z");
  const days = [];
  for (let i = 0; i < 15; i++) {
    const d = new Date(t0 + i * 864e5);
    days.push(`${d.toISOString().slice(0, 10)} ${GG[d.getUTCDay()]}${i === 0 ? " (oggi)" : i === 1 ? " (domani)" : i === 2 ? " (dopodomani)" : ""}`);
  }
  return `Sei l'assistente dell'agenda di una famiglia italiana di Vigevano: Bruno (papà), Daniela (mamma), Lea (la figlia, va a scuola). Chi parla adesso è ${me || "Bruno"}.
Trasforma la frase in UNA voce dell'agenda e rispondi solo con il JSON richiesto.
La frase arriva dalla dettatura vocale del telefono: può avere parole ripetute, punteggiatura assente, numeri scritti in lettere ("alle otto e mezza" = 08:30 o 20:30 secondo il contesto, "il quindici" = giorno 15), parole storpiate da nomi simili (es. "Leah", "le a", "lei" riferito alla figlia = Lea; "Danny", "Dani" = Daniela). Capisci il senso e correggi, non copiare gli errori nel titolo.
Calendario dei prossimi giorni:
${days.join("\n")}
L'agenda va dal 2026-12-01 al 2027-12-31: senza anno usa la prima data futura.

tipo:
- "evento": un appuntamento o qualcosa che succede (visita medica, dentista, parrucchiere, cena, festa, partita, viaggio, ferie, riunione, scuola).
- "scadenza": una cosa da fare, da spuntare quando è fatta: pagare, rinnovare, chiamare, e TUTTE le commissioni (farmacia, posta, banca, ritirare, portare, lavanderia, ferramenta, comune, negozi), anche con un'ora. Una parola sola come "farmacia" o "posta" è una commissione: titolo "Farmacia", "Posta".
- "spesa": cose da comprare al supermercato o in negozio; metti ogni prodotto in voci, con la quantità se detta ("2 litri di latte").
- "lista": un elenco che non è la spesa (valigia, regali, cose per la scuola), con le voci.
- "nota": un'informazione da ricordare senza nulla da fare (codici, idee, misure).
titolo: breve e chiaro, con la maiuscola, senza data, ora e persona se sono già nei campi (es. "Dentista", "Cena dai nonni", "Pagare il bollo"). Se dice solo "un appuntamento" senza dire con chi, il titolo è "Appuntamento".
chi: la persona interessata. "io", "devo", "ho" = ${me || "Bruno"}. "noi", "tutti", la casa = "Famiglia". Cene, pranzi, feste, viaggi e uscite dove va tutta la famiglia, senza un nome = "Famiglia". La spesa = "Famiglia". Visite, scuola, attività di Lea = "Lea".
categoria (solo evento): salute (medici, dentista, esami), lavoro, scuola (scuola e attività di Lea), sport, commissioni (negozi, uffici, banca, auto), viaggio, comp (compleanni e feste), ferie (ferie di Bruno), lea (Lea a casa da scuola), evento (tutto il resto).
giorno: YYYY-MM-DD. Per l'evento è il giorno in cui succede; per la scadenza è il giorno entro cui farla. Se la frase non dice quando, è per oggi: usa la data di oggi. giorno_fine solo per periodi di più giorni.
ora e ora_fine: HH:MM nel formato 24 ore. Le ore da 1 a 7 senza "di mattina" sono di pomeriggio (alle 5 = 17:00). "pranzo" = 13:00, "cena" = 20:00, "mattina" = 09:00, "pomeriggio" = 15:00, "sera" = 20:00, se non c'è un'ora precisa. Senza indicazioni lascia "".
ripeti: "settimana" se dice "ogni lunedì" o simili, "mese" per "ogni mese", altrimenti "".
dettagli: indirizzo o altro detto nella frase che non sta nel titolo, altrimenti "".
luogo: per viaggi, gite, trasferte o eventi fuori città, la città o il paese di destinazione come si scrive sulla mappa ("Monaco di Baviera", "Germania", "Torino"); altrimenti "".`;
}
const textOf = r => {
  if (!r) return null;
  if (r.response !== undefined) return r.response;
  if (r.output_text) return r.output_text;
  const msg = Array.isArray(r.output) && r.output.find(o => o.type === "message");
  return msg && msg.content && msg.content[0] && msg.content[0].text;
};
// voce: l'audio registrato sul telefono (WAV 16 kHz) diventa testo con Whisper
const WHISPER = "@cf/openai/whisper-large-v3-turbo";
function b64(buf) {
  const u = new Uint8Array(buf); let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}
async function trascrivi(env, buf, hint) {
  const r = await env.AI.run(WHISPER, {
    audio: b64(buf), language: "it", task: "transcribe", vad_filter: true,
    initial_prompt: hint || "Agenda di famiglia. Bruno, Daniela, Lea. Vigevano. Dentista, pediatra, farmacia, posta, spesa, scuola, piscina, compleanno.",
  });
  return String(r?.text || "").replace(/\s+/g, " ").trim();
}

// spesa a voce: dal testo detto, solo l'elenco dei prodotti
async function vociSpesa(env, text, ctx) {
  const c = ctx || { sp: [], abituali: [] };
  const sys = `Gestisci a voce la lista della spesa di una famiglia italiana.
Nella lista ora c'è: ${c.sp.join(", ") || "(vuota)"}.
Prodotti che comprano di solito: ${c.abituali.join(", ") || "(nessuno)"}.
Dalla frase detta capisci cosa aggiungere e cosa togliere.
- aggiungi: ogni prodotto è una voce, con la quantità davanti se è detta ("2 litri di latte", "6 uova", "1 kg di mele"). Numeri in cifre. Se cambia solo la quantità di un prodotto già in lista ("le uova sono 12"), aggiungilo con la quantità nuova.
- togli: i prodotti da togliere ("togli il latte", "il pane non serve più", "il pane c'è già"), scritti come nella lista.
- Se si corregge da solo ("latte, anzi no yogurt", "due, no tre bottiglie") vale l'ultima cosa detta: il prodotto scartato non va aggiunto.
- Ignora le parole di contorno: poi, e, anche, aggiungi, metti, mi serve, ci vuole, ehm, allora, ok, basta, fine.
- Correggi gli errori della dettatura: se una parola somiglia a un prodotto vero o a uno dei prodotti abituali, usa quello (es. "pane grattato" = "Pangrattato", "carta igenica" = "Carta igienica"). Nomi con la maiuscola iniziale.
Rispondi SOLO con JSON: {"aggiungi":["..."],"togli":["..."]}.`;
  let o = textOf(await env.AI.run(MODEL, { instructions: sys, input: text, reasoning: { effort: "low" } }));
  if (typeof o === "string") { const x = o.match(/\{[\s\S]*\}/); o = x ? JSON.parse(x[0]) : null; }
  const L = a => (Array.isArray(a) ? a.map(v => String(v).trim()).filter(Boolean).slice(0, 40) : []);
  return { aggiungi: L(o?.aggiungi), togli: L(o?.togli) };
}

// quello che c'è già: serve per correggere i nomi e per "sposta", "cancella", "fatto", "togli"
// prodotti che la pagina non conosce (marche, novità): a quale reparto appartengono
async function repartiDi(env, voci, reparti) {
  const sys = `Sei un commesso di un supermercato italiano (Esselunga). Per ogni prodotto scegli il reparto in cui si trova, solo tra questi: ${reparti.join("; ")}.
Guarda che prodotto è davvero, anche se è una marca o è scritto male dalla dettatura. Usa "Altro" solo se non si capisce.
Rispondi SOLO con JSON: {"reparti":["..."]}, un reparto per prodotto, nello stesso ordine.`;
  let o = textOf(await env.AI.run(MODEL, { instructions: sys, input: voci.map((v, i) => i + 1 + ". " + v).join("\n"), reasoning: { effort: "low" } }));
  if (typeof o === "string") { const x = o.match(/\{[\s\S]*\}/); o = x ? JSON.parse(x[0]) : null; }
  const r = Array.isArray(o?.reparti) ? o.reparti : [];
  return r.length === voci.length ? r.map(x => (reparti.includes(x) ? x : "Altro")) : [];
}
function contesto(items, spesa, today) {
  const lim = new Date(Date.parse(today + "T12:00:00Z") + 75 * 864e5).toISOString().slice(0, 10);
  const from = new Date(Date.parse(today + "T12:00:00Z") - 7 * 864e5).toISOString().slice(0, 10);
  const righe = Object.entries(items)
    .filter(([, e]) => (e.kind === "evento" && e.cat !== "lea" && (e.end || e.start) >= from && e.start <= lim) || (e.kind === "scadenza" && !e.done && (!e.date || e.date <= lim)))
    .sort((a, b) => String(a[1].start || a[1].date || "9").localeCompare(String(b[1].start || b[1].date || "9")))
    .slice(0, 90)
    .map(([id, e]) => `${id} | ${e.kind === "evento" ? "evento" : "da fare"} | ${e.title} | ${e.who || ""} | ${e.kind === "evento" ? e.start + (e.end && e.end !== e.start ? "→" + e.end : "") : e.date || "senza data"}${e.time ? " " + e.time : ""}`);
  const sp = (spesa.items || []).filter(x => !x.d).map(x => x.t + (x.q ? " (" + x.q + ")" : ""));
  const abituali = Object.values(spesa.hist || {}).sort((a, b) => (b.n || 0) - (a.n || 0)).slice(0, 40).map(h => h.t);
  return { righe, sp, abituali };
}
function hintVoce(ctx) {
  const parole = [...new Set([...ctx.righe.map(r => r.split(" | ")[2]), ...ctx.sp, ...ctx.abituali])].join(", ");
  return ("Agenda di famiglia. Bruno, Daniela, Lea. Vigevano. " + parole).slice(0, 600);
}

async function capisci(env, text, today, me, ctx, model) {
  // l'elenco di cosa c'è già serve solo per spostare, cancellare, spuntare o togliere: altrimenti si risparmia tempo
  const modifica = /\b(spost|anticip|posticip|rimand|cancell|elimin|togli|leva|annull|salt|fatt|pagat|finit|cambi|invece|corregg|ritirat|preso|comprat|non serv|non c'è|non ce|c'è già|è alle|e alle|è il|è di|è per|era|non è|diventa)/i.test(text);
  const c = modifica && ctx ? ctx : { righe: [], sp: [], abituali: [] };
  const sys = aiPrompt(today, me) + (!modifica ? `

azione: sempre "nuovo".
Correzioni dentro la frase: se si corregge da solo ("alle 10, anzi no alle 11", "martedì, no mercoledì", "latte, no yogurt") vale l'ultima cosa detta. Ignora esitazioni ("ehm", "aspetta", "allora").

Rispondi SOLO con un oggetto JSON con le chiavi: azione, id, tipo, titolo, chi, categoria, giorno, giorno_fine, ora, ora_fine, ripeti, voci, dettagli, luogo.` : "") + (!modifica ? "" : `

COSA C'È GIÀ IN AGENDA (id | tipo | titolo | chi | giorno ora):
${c.righe.join("\n") || "(niente)"}
NELLA LISTA DELLA SPESA: ${c.sp.join(", ") || "(vuota)"}

azione:
- "nuovo": una cosa nuova da inserire (è il caso normale).
- "modifica": se chiede di spostare, cambiare ora, giorno, titolo o persona di una cosa GIÀ in agenda ("sposta il dentista a giovedì", "la cena è alle 21", "il parrucchiere di Daniela è venerdì non giovedì"). Metti in id l'id esatto dalla lista e in tutti gli altri campi i valori COMPLETI come devono diventare (anche quelli che non cambiano).
- "elimina": se chiede di cancellare o togliere una cosa già in agenda ("cancella la cena con i Rossi", "il dentista è saltato"). Metti l'id.
- "fatto": se dice che una cosa da fare è fatta ("ho fatto la farmacia", "bollo pagato"). Metti l'id.
- Per la spesa: tipo "spesa", azione "nuovo" con le voci da aggiungere; azione "elimina" con in voci i prodotti da togliere ("togli il latte"). Se cambia la quantità ("le uova sono 12"), azione "nuovo" con la voce nuova.
Usa modifica, elimina o fatto SOLO se nella lista c'è chiaramente la cosa di cui parla; se ci sono dubbi tra due, scegli quella più vicina nel tempo. Altrimenti è "nuovo".

Correzioni dentro la frase: se si corregge da solo ("alle 10, anzi no alle 11", "martedì, no mercoledì", "latte, no yogurt") vale l'ultima cosa detta. Ignora esitazioni ("ehm", "aspetta", "allora").
Se una parola sembra storpiata dalla dettatura e somiglia a un titolo già in agenda o a un prodotto della spesa, usa quello.

Rispondi SOLO con un oggetto JSON con le chiavi: azione, id, tipo, titolo, chi, categoria, giorno, giorno_fine, ora, ora_fine, ripeti, voci, dettagli, luogo.`);
  let o = textOf(await env.AI.run(model || MODEL, { instructions: sys, input: text, reasoning: { effort: "low" } }));
  if (typeof o === "string") { const x = o.match(/\{[\s\S]*\}/); o = x ? JSON.parse(x[0]) : null; }
  if (!o || typeof o !== "object") return null;
  if (!["Bruno", "Daniela", "Lea", "Famiglia"].includes(o.chi)) o.chi = /^(io|me)$/i.test(String(o.chi || "").trim()) && me ? me : "Famiglia";
  return o;
}

// registro dello sport di una persona: sedute, settimane, costanza. Si ricava ogni volta dall'agenda, così non esistono due copie diverse
function registroSport(items, chi, obiettivi, oggi) {
  const N = d => Math.round(Date.parse(d + "T00:00:00Z") / 864e5), S = n => new Date(n * 864e5).toISOString().slice(0, 10), lun = n => n - ((n + 3) % 7);
  const mio = Object.values(items).filter(e => e.kind === "evento" && e.cat === "sport" && (e.who === chi || (e.who || "Famiglia") === "Famiglia")).sort((a, b) => a.start.localeCompare(b.start));
  const fatte = mio.filter(e => e.sport?.ok), saltate = mio.filter(e => !e.sport?.ok && e.end < oggi);
  const ob = obiettivi[chi] || [], obAl = n => { let r = ob[0]?.n || 3; for (const x of ob) if (N(x.d) <= n) r = x.n; return r; };
  const t0 = N(oggi), settimane = [], r2 = x => Math.round(x * 100) / 100;
  const primo = Math.min(...[...fatte, ...saltate].map(e => N(e.start)), t0);
  for (let a = lun(primo); a <= t0; a += 7) {
    const in_ = l => l.filter(e => N(e.start) >= a && N(e.start) < a + 7), f = in_(fatte), o = obAl(a + 6);
    settimane.push({ da: S(a), volte: f.length, min: f.reduce((t, e) => t + (e.sport.min || 0), 0), km: r2(f.reduce((t, e) => t + (e.sport.km || 0), 0)), saltate: in_(saltate).length, obiettivo: o, raggiunto: f.length >= o, inCorso: a + 7 > t0 });
  }
  let serie = 0;
  for (const w of [...settimane].reverse()) { if (w.raggiunto) serie++; else if (!w.inCorso) break; }
  return { chi, oggi, obiettivo: obAl(t0), scelto: ob.length > 0, serieSettimane: serie, settimane,
    sedute: fatte.map(e => ({ data: e.start, titolo: e.title, chi: e.who, luogo: e.place || "", note: e.text || "", ...e.sport })),
    saltate: saltate.map(e => ({ data: e.start, titolo: e.title })), inProgramma: mio.filter(e => !e.sport?.ok && e.end >= oggi).map(e => ({ data: e.start, ora: e.time || "", titolo: e.title, ...e.sport })) };
}

// riepilogo compatto per il widget della Home (app Scriptable)
const CCOL = { ferie: "#3b82f6", comp: "#ff2d78", evento: "#00b39f", salute: "#e5484d", lavoro: "#8e9bb3", scuola: "#e0a100", sport: "#6fbf2a", commissioni: "#16a7cc", viaggio: "#8b5cf6", tbd: "#8e8e93" };
function riepilogo(items, spesa) {
  const fmt = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Rome" });
  const oggi = fmt.format(new Date()), dom = fmt.format(new Date(Date.now() + 864e5));
  const L = Object.values(items);
  const giorno = d => {
    const ev = L.filter(e => e.kind === "evento" && e.cat !== "lea" && e.start <= d && (e.end || e.start) >= d)
      .map(e => ({ t: e.title, h: e.start === d ? e.time || "" : "", fino: e.start !== (e.end || e.start) ? e.end : "", c: CCOL[e.cat] || CCOL.evento, chi: e.who && e.who !== "Famiglia" ? e.who : "" }));
    const sc = L.filter(e => e.kind === "scadenza" && !e.done && e.date === d).map(e => ({ t: e.title, h: e.time || "", c: "#ff453a", fare: true, chi: e.who && e.who !== "Famiglia" ? e.who : "" }));
    return [...ev, ...sc].sort((a, b) => (a.h || "00").localeCompare(b.h || "00"));
  };
  const aperte = L.filter(e => e.kind === "scadenza" && !e.done);
  return { oggi, domani: dom, eventiOggi: giorno(oggi), eventiDomani: giorno(dom), daFare: aperte.length, ritardo: aperte.filter(e => e.date && e.date < oggi).length, spesa: spesa.filter(x => !x.d).length };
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
      const chi = (u.searchParams.get("chi") || "").slice(0, 20);
      const { items } = await store.all();
      return new Response(ics(perChi(items, chi)), { headers: { "content-type": "text/calendar; charset=utf-8", "cache-control": "private, max-age=900", "x-robots-tag": "noindex" } });
    }
    // con il lucchetto attivo la pagina manda la CHIAVE ricevuta una volta dal link di famiglia ?k=...
    if (lock) {
      const k = request.headers.get("x-chiave") || "";
      if (!k || !(await same(k, env.CHIAVE))) return json({ error: "Link di famiglia mancante o sbagliato." }, 401);
    }
    const by = decodeURIComponent(request.headers.get("x-chi") || u.searchParams.get("chi") || "").slice(0, 20);

    if (u.pathname === "/api/items" && request.method === "GET") { const a = await store.all(); return json({ ...vedi(a, by), rev: (a.rev || 0) + ":" + by }); }
    if (u.pathname === "/api/turni") {
      const body = request.method === "POST" ? await request.json().catch(() => null) : null;
      return json(await store.turni(body, by));
    }
    if (u.pathname === "/api/spesa") {
      if (request.method === "GET") return json(await store.spesa([], by));
      if (request.method === "POST") { const body = await request.json().catch(() => ({})); return json(await store.spesa(body.ops, by)); }
    }
    if (u.pathname === "/api/ascolta" && request.method === "POST") {
      if (!env.AI) return json({ error: "non attivo" }, 501);
      const buf = await request.arrayBuffer();
      if (buf.byteLength < 2000) return json({ error: "audio vuoto" }, 400);
      if (buf.byteLength > 3e6) return json({ error: "audio troppo lungo" }, 413);
      const today = DATE.test(u.searchParams.get("today")) ? u.searchParams.get("today") : new Date().toISOString().slice(0, 10);
      try {
        const ctx = contesto(perChi((await store.all()).items, by), await store.spesa([], by), today);
        const testo = await Promise.race([trascrivi(env, buf, hintVoce(ctx)), new Promise((_, no) => setTimeout(() => no(new Error("lento")), 15000))]);
        if (!testo) return json({ testo: "" });
        if (u.searchParams.get("modo") === "spesa") {
          let voci = null;
          try { voci = await Promise.race([vociSpesa(env, testo, ctx), new Promise((_, no) => setTimeout(() => no(new Error("lento")), 10000))]); } catch {}
          return json({ testo, voci: voci ? voci.aggiungi : null, togli: voci ? voci.togli : [] });
        }
        let ai = null;
        try { ai = await Promise.race([capisci(env, testo, today, by, ctx), new Promise((_, no) => setTimeout(() => no(new Error("lento")), 12000))]); } catch {}
        return json({ testo, ai });
      } catch (e) {
        return json({ error: "non disponibile" }, 503);
      }
    }
    if (u.pathname === "/api/reparti" && request.method === "POST") {
      if (!env.AI) return json({ error: "non disponibile" }, 501);
      const b = await request.json().catch(() => ({})), L = (a, n, m) => (Array.isArray(a) ? a.slice(0, n).map(v => String(v).replace(/\s+/g, " ").slice(0, m)) : []);
      const voci = L(b.voci, 20, 80), reparti = L(b.reparti, 25, 40);
      if (!voci.length || !reparti.length) return json({ reparti: [] });
      try { return json({ reparti: await Promise.race([repartiDi(env, voci, reparti), new Promise((_, no) => setTimeout(() => no(new Error("lento")), 15000))]) }); }
      catch { return json({ error: "non disponibile" }, 503); }
    }
    if (u.pathname === "/api/capisci" && request.method === "POST") {
      if (!env.AI) return json({ error: "non attivo" }, 501);
      const b = await request.json().catch(() => ({}));
      const text = typeof b.text === "string" ? b.text.slice(0, 500).trim() : "";
      const today = DATE.test(b.today) ? b.today : new Date().toISOString().slice(0, 10);
      if (!text) return json({ error: "frase vuota" }, 400);
      try {
        const ctx = contesto(perChi((await store.all()).items, by), await store.spesa([], by), today);
        const prova = ["@cf/openai/gpt-oss-20b", "@cf/openai/gpt-oss-120b"].includes(b.modello) ? b.modello : null; // solo per confronti
        const r = await Promise.race([capisci(env, text, today, by, ctx, prova), new Promise((_, no) => setTimeout(() => no(new Error("lento")), 12000))]);
        return r ? json(r) : json({ error: "non capita" }, 422);
      } catch (e) {
        return json({ error: "non disponibile" }, 503);
      }
    }
    if (u.pathname === "/api/riepilogo") return json(riepilogo(perChi((await store.all()).items, by), (await store.spesa([], by)).items || []));
    if (u.pathname === "/api/sport") {
      const oggi = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Rome" }).format(new Date());
      if (!["Bruno", "Daniela", "Lea"].includes(by)) return json({ error: "di chi?" }, 400);
      if (request.method === "GET") return json(registroSport(perChi((await store.all()).items, by), by, await store.obiettivi(), oggi));
      if (request.method === "PUT") {
        // ognuno cambia il suo; quello di Lea lo cambiano tutti e due
        const b = await request.json().catch(() => ({})), chi = b.chi === "Lea" ? "Lea" : by, n = Math.round(+b.n);
        if (!(n >= 1 && n <= 7)) return json({ error: "obiettivo non valido" }, 400);
        await store.obiettivi(chi, n, oggi);
        return json({ ok: true, chi, n });
      }
    }
    if (u.pathname === "/api/feed") return json({ url: `${u.origin}/api/calendario.ics?k=${await feedKey(env, store)}${by ? "&chi=" + encodeURIComponent(by) : ""}` });
    if (u.pathname.startsWith("/api/privato")) {
      if (!PRIV.includes(by)) return json({ error: "Lo spazio privato è per Bruno e Daniela." }, 403);
      const pin = request.headers.get("x-pin") || "";
      if (u.pathname === "/api/privato/pin" && request.method === "POST") {
        const b = await request.json().catch(() => ({}));
        const r = await store.pinSet(by, String(b.pin || ""), String(b.old || ""));
        return r.ok ? json(r) : json(r, 403);
      }
      // senza codice (scelta di Bruno, dicembre 2026): basta il profilo
      if (u.pathname === "/api/privato" && request.method === "GET") return json({ set: true, items: await store.privAll(by) });
      const pm = u.pathname.match(/^\/api\/privato\/([^/]+)$/);
      if (pm) {
        const id = decodeURIComponent(pm[1]);
        if (!ID.test(id)) return json({ error: "id non valido" }, 400);
        if (request.method === "PUT") { const o = await store.privPut(by, id, await request.json().catch(() => null)); return o ? json({ ok: true, item: o }) : json({ error: "dati non validi" }, 400); }
        if (request.method === "DELETE") { await store.privDel(by, id); return json({ ok: true }); }
      }
      return json({ error: "non trovato" }, 404);
    }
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
