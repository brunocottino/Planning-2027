// Planning — widget per la Home dell'iPhone (app gratuita Scriptable)
// Piccolo: prossima cosa di oggi e contatori. Medio e grande: oggi, domani e contatori.
const SITO = "https://planning-2027.cottinob.workers.dev";
const fam = config.widgetFamily || "medium";
let d;
const CHI = (args.widgetParameter || "").trim(); // scrivi Bruno o Daniela nel Parametro del widget
try { d = await new Request(SITO + "/api/riepilogo" + (CHI ? "?chi=" + encodeURIComponent(CHI) : "")).loadJSON(); } catch (e) { d = null; }

const w = new ListWidget();
const g = new LinearGradient();
g.colors = [new Color("#0b1f5c"), new Color("#1450a8"), new Color("#0f7fa8")];
g.locations = [0, 0.55, 1];
g.startPoint = new Point(0, 0); g.endPoint = new Point(1, 1);
w.backgroundGradient = g;
w.url = SITO + "/#oggi";
w.setPadding(14, 15, 12, 15);
w.refreshAfterDate = new Date(Date.now() + 15 * 60 * 1000);
const W = Color.white(), SOFT = new Color("#ffffff", 0.72);
const txt = (st, s, f, c = W) => { const t = st.addText(s); t.font = f; t.textColor = c; t.lineLimit = 1; t.minimumScaleFactor = 0.8; return t; };

const GG = ["domenica", "lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato"];
const MM = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"];
const oggi = new Date();

const head = w.addStack(); head.centerAlignContent();
txt(head, GG[oggi.getDay()].toUpperCase() + " " + oggi.getDate(), Font.boldRoundedSystemFont(12), SOFT);
head.addSpacer();
txt(head, "Planning", Font.semiboldRoundedSystemFont(12), SOFT);
w.addSpacer(6);

if (!d) {
  txt(w, "Non raggiungibile", Font.boldRoundedSystemFont(16));
  txt(w, "Riprovo tra poco", Font.systemFont(12), SOFT);
} else {
  const ora = oggi.toTimeString().slice(0, 5);
  // via le cose di oggi già passate (tranne le giornate intere e le cose da fare)
  const restano = d.eventiOggi.filter(e => !e.h || e.fare || e.h >= ora);
  const riga = (st, e, big) => {
    const r = st.addStack(); r.centerAlignContent();
    const bar = r.addStack(); bar.size = new Size(4, big ? 30 : 16); bar.backgroundColor = new Color(e.c); bar.cornerRadius = 2;
    r.addSpacer(7);
    const col = r.addStack(); col.layoutVertically();
    txt(col, e.t, big ? Font.boldRoundedSystemFont(17) : Font.semiboldSystemFont(13));
    const sub = [e.fare ? "da fare" : e.h || (e.fino ? "fino al " + +e.fino.slice(8) + " " + MM[+e.fino.slice(5, 7) - 1].slice(0, 3) : "tutto il giorno"), e.chi].filter(Boolean).join(" · ");
    if (big) txt(col, sub, Font.mediumSystemFont(12), SOFT);
    else { r.addSpacer(); txt(r, e.fare ? "☐" : e.h || "", Font.mediumMonospacedSystemFont(12), SOFT); }
  };
  const conta = st => {
    const c = st.addStack(); c.centerAlignContent();
    const pill = (s, bg) => { const p = c.addStack(); p.backgroundColor = new Color(bg, 0.28); p.cornerRadius = 9; p.setPadding(3, 8, 3, 8); txt(p, s, Font.semiboldRoundedSystemFont(11)); c.addSpacer(6); };
    pill("✓ " + d.daFare + " da fare", "#ffffff");
    if (d.ritardo) pill(d.ritardo + " in ritardo", "#ff453a");
    pill("🛒 " + d.spesa, "#ffffff");
  };
  if (fam === "small") {
    if (restano.length) { riga(w, restano[0], true); if (restano.length > 1) { w.addSpacer(4); txt(w, "+" + (restano.length - 1) + " oggi", Font.mediumSystemFont(12), SOFT); } }
    else { txt(w, "Giornata libera", Font.boldRoundedSystemFont(17)); if (d.eventiDomani[0]) txt(w, "Domani: " + d.eventiDomani[0].t, Font.mediumSystemFont(12), SOFT); }
    w.addSpacer();
    txt(w, "✓ " + d.daFare + (d.ritardo ? " · " + d.ritardo + " in ritardo" : "") + "   🛒 " + d.spesa, Font.semiboldRoundedSystemFont(11), SOFT);
  } else {
    const max = fam === "large" ? 6 : 3;
    txt(w, "Oggi", Font.boldRoundedSystemFont(15)); w.addSpacer(3);
    if (restano.length) restano.slice(0, max).forEach(e => { riga(w, e, false); w.addSpacer(3); });
    else txt(w, "Niente altro in programma", Font.mediumSystemFont(13), SOFT);
    if (restano.length > max) txt(w, "+" + (restano.length - max) + " altre", Font.mediumSystemFont(11), SOFT);
    if (fam === "large" || restano.length < 3) {
      w.addSpacer(6); txt(w, "Domani", Font.boldRoundedSystemFont(15)); w.addSpacer(3);
      if (d.eventiDomani.length) d.eventiDomani.slice(0, fam === "large" ? 5 : 2).forEach(e => { riga(w, e, false); w.addSpacer(3); });
      else txt(w, "Libero", Font.mediumSystemFont(13), SOFT);
    }
    w.addSpacer();
    conta(w);
  }
}
if (config.runsInWidget) Script.setWidget(w); else await w.presentMedium();
Script.complete();
