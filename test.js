const assert = require('assert'); const R = require('./core.js');
let id = 0, ts = 1e12, log = [];
const add = (e, opts) => { e.id = ++id; e.ts = (ts += 1000); const st = R.tryBook(log, e, opts); log.push(e); return st; };
const reset = () => { id = 0; ts = 1e12; log = []; add({ type: 'person', name: 'Ich' }); add({ type: 'person', name: 'Anna' }); };
const ICH = 1, ANNA = 2;
const throws = (fn, re) => assert.throws(fn, re);
let n = 0; const t = (name, fn) => { reset(); fn(); n++; console.log('ok  ' + name); };

t('Rundung: 24 Dosen, 9,99 € brutto => Netto = 9,99 - 6,00 = 3,99 €, Summe exakt', () => {
  const tiers = R.batchTiers(24, R.netTotal(24, 999 + 600, true));
  assert.strictEqual(R.netTotal(24, 1599, true), 999);
  assert.strictEqual(tiers.reduce((s, x) => s + x.cents * x.orig, 0), 999);
  assert.strictEqual(tiers.reduce((s, x) => s + x.orig, 0), 24);
  assert.deepStrictEqual(tiers.map(x => x.cents), [42, 41]); // 999/24 = 41,625
  assert.deepStrictEqual(tiers.map(x => x.orig), [15, 9]);
});
t('Rundung: ohne Pfand im Beleg wird nichts abgezogen', () => assert.strictEqual(R.netTotal(10, 500, false), 500));
t('Rundung: Gesamtsumme aller Dosen im Lager = Nettobetrag (Zufallstest)', () => {
  for (let i = 0; i < 300; i++) {
    const n = 1 + Math.floor(Math.random() * 60), net = Math.floor(Math.random() * 5000);
    const tt = R.batchTiers(n, net); assert.strictEqual(tt.reduce((s, x) => s + x.cents * x.orig, 0), net);
    assert.strictEqual(tt.reduce((s, x) => s + x.orig, 0), n);
    assert(Math.max(...tt.map(x => x.cents)) - Math.min(...tt.map(x => x.cents)) <= 1);
  }
});
t('Einkauf: Betrag kleiner als Pfand wird abgelehnt', () =>
  throws(() => add({ type: 'purchase', n: 10, totalCents: 200, includesPfand: true }), /Pfand/));
t('FIFO: erst alter Preis, dann neuer, Mehrfachkauf über Chargen', () => {
  add({ type: 'purchase', n: 20, totalCents: 20 * 40 + 20 * 25 });   // 0,40 netto
  add({ type: 'purchase', n: 20, totalCents: 20 * 59 + 20 * 25 });   // 0,59 netto
  add({ type: 'topup', personId: ANNA, amountCents: 10000, method: 'Bar' });
  let st = add({ type: 'sale', personId: ANNA, n: 1 });
  assert.strictEqual(st.info[st.log[st.log.length - 1].id].amountCents, -65);
  add({ type: 'sale', personId: ANNA, n: 18 }); // 19 verkauft, 1 alte Dose übrig
  st = R.replay(log); assert.strictEqual(R.stock(st), 21);
  const q = R.quote(st, 3); // 1×0,65 + 2×0,84
  assert.strictEqual(q.totalCents, 65 + 84 * 2);
  assert.deepStrictEqual(q.alloc.map(a => [a.cents, a.n]), [[40, 1], [59, 2]]);
  st = add({ type: 'sale', personId: ANNA, n: 3 });
  assert.strictEqual(st.balances[ANNA], 10000 - 65 * 19 - (65 + 168));
});
t('Lager: nicht mehr verkaufen als vorhanden; bei Lager 0 blockiert', () => {
  throws(() => add({ type: 'sale', personId: ICH, n: 1 }), /Lager/);
  add({ type: 'purchase', n: 2, totalCents: 2 * 100 + 50 });
  throws(() => add({ type: 'sale', personId: ICH, n: 3 }), /Lager/);
  add({ type: 'sale', personId: ICH, n: 2 });
  throws(() => add({ type: 'sale', personId: ICH, n: 1 }), /Lager/);
  assert.strictEqual(R.stock(R.replay(log)), 0);
});
t('Guthaben darf ins Minus (kein Limit); mit Limit blockiert', () => {
  add({ type: 'purchase', n: 10, totalCents: 10 * 100 + 250 });
  let st = add({ type: 'sale', personId: ICH, n: 2 }); assert.strictEqual(st.balances[ICH], -250);
  throws(() => add({ type: 'sale', personId: ICH, n: 1 }, { minLimitCents: 300 }), /Limit/);
  st = add({ type: 'sale', personId: ICH, n: 1 }, { minLimitCents: 400 }); assert.strictEqual(st.balances[ICH], -375);
});
t('Pfand zurück / Fremdpfand / Aufladen buchen Guthaben', () => {
  add({ type: 'pfand', personId: ANNA, n: 4 }); add({ type: 'fremdpfand', personId: ANNA, n: 2 });
  let st = add({ type: 'topup', personId: ANNA, amountCents: 500, method: 'Überweisung' });
  assert.strictEqual(st.balances[ANNA], 4 * 25 + 2 * 25 + 500);
  assert.strictEqual(st.totals.fremdCans, 2); assert.strictEqual(st.totals.pfandCans, 4);
});
t('Kaufbare Anzahl über Preisstufen, Lager-Deckel, 0 bei Minus', () => {
  add({ type: 'purchase', n: 2, totalCents: 2 * 40 + 50 });    // 2 × 0,65
  add({ type: 'purchase', n: 3, totalCents: 3 * 59 + 75 });    // 3 × 0,84
  const st = R.replay(log);
  assert.strictEqual(R.purchasable(st, 0), 0);
  assert.strictEqual(R.purchasable(st, -500), 0);
  assert.strictEqual(R.purchasable(st, 64), 0);
  assert.strictEqual(R.purchasable(st, 65), 1);
  assert.strictEqual(R.purchasable(st, 130), 2);
  assert.strictEqual(R.purchasable(st, 130 + 83), 2);
  assert.strictEqual(R.purchasable(st, 130 + 84), 3);
  assert.strictEqual(R.purchasable(st, 130 + 84 * 3), 5);
  assert.strictEqual(R.purchasable(st, 100000), 5); // Lager-Deckel
  assert.strictEqual(R.nextPriceCents(st), 65);
});
t('Storno Verkauf gibt Dosen in die richtigen Chargen zurück (auch bei späteren Verkäufen)', () => {
  add({ type: 'purchase', n: 2, totalCents: 2 * 40 + 50 });
  add({ type: 'purchase', n: 5, totalCents: 5 * 59 + 125 });
  add({ type: 'topup', personId: ICH, amountCents: 5000, method: 'Bar' });
  add({ type: 'topup', personId: ANNA, amountCents: 5000, method: 'Bar' });
  const s1 = id + 1; add({ type: 'sale', personId: ICH, n: 3 });    // 2×alt + 1×neu
  add({ type: 'sale', personId: ANNA, n: 1 });                       // 1×neu
  let st = add({ type: 'storno', targetId: s1 });
  assert.strictEqual(st.batches[0].rem, 2); assert.strictEqual(st.batches[1].rem, 4);
  assert.strictEqual(st.balances[ICH], 5000);
  assert.strictEqual(R.stock(st), 6);
  assert(st.info[s1].voided);
  assert.strictEqual(R.quote(st, 1).totalCents, 65); // nächste Dose wieder alter Preis
  assert.strictEqual(st.totals.soldCans, 1);
  throws(() => add({ type: 'storno', targetId: s1 }), /Bereits/);
  assert.strictEqual(R.personStats(st, ICH).cans, 0);
  assert.strictEqual(R.personStats(st, ANNA).cans, 1);
  // Log bleibt vollständig und Replay ist deterministisch
  assert.deepStrictEqual(JSON.stringify(R.replay(log).balances), JSON.stringify(st.balances));
});
t('Storno: Einkauf nur, wenn unangetastet; Aufladen/Pfand reversierbar', () => {
  const p = id + 1; add({ type: 'purchase', n: 5, totalCents: 5 * 50 + 125 });
  const s = id + 1; add({ type: 'sale', personId: ICH, n: 1 });
  throws(() => add({ type: 'storno', targetId: p }), /teilweise/);
  add({ type: 'storno', targetId: s });
  let st = add({ type: 'storno', targetId: p });
  assert.strictEqual(R.stock(st), 0); assert.strictEqual(st.totals.purchaseCents, 0);
  const tp = id + 1; add({ type: 'topup', personId: ANNA, amountCents: 700, method: 'Bar' });
  const pf = id + 1; add({ type: 'pfand', personId: ANNA, n: 3 });
  st = add({ type: 'storno', targetId: tp }); assert.strictEqual(st.balances[ANNA], 75);
  st = add({ type: 'storno', targetId: pf }); assert.strictEqual(st.balances[ANNA], 0);
  const stornoId = id; throws(() => add({ type: 'storno', targetId: stornoId }), /Nicht stornierbar/);
});
t('Schwund: FIFO ohne Belastung, als Verlust verbucht, stornierbar', () => {
  add({ type: 'purchase', n: 2, totalCents: 2 * 40 + 50 }); add({ type: 'purchase', n: 2, totalCents: 2 * 59 + 50 });
  const sw = id + 1; let st = add({ type: 'schwund', n: 3, note: 'kaputt' });
  assert.strictEqual(st.totals.lossCents, 40 * 2 + 59); assert.strictEqual(R.kasse(st).lossCans, 3);
  assert.strictEqual(R.stock(st), 1); assert.strictEqual(st.balances[ICH], 0); assert.strictEqual(st.balances[ANNA], 0);
  assert.strictEqual(R.quote(st, 1).totalCents, 84);
  throws(() => add({ type: 'schwund', n: 2 }), /Lager/);
  st = add({ type: 'storno', targetId: sw });
  assert.strictEqual(R.stock(st), 4); assert.strictEqual(st.totals.lossCents, 0);
  assert.strictEqual(R.quote(st, 1).totalCents, 65);
});
t('Kasse: Ausgaben, Guthaben, Schulden, Pfand offen', () => {
  add({ type: 'purchase', n: 10, totalCents: 10 * 50 + 250 });
  add({ type: 'topup', personId: ANNA, amountCents: 1000, method: 'Bar' });
  add({ type: 'sale', personId: ANNA, n: 2 }); add({ type: 'sale', personId: ICH, n: 3 });
  add({ type: 'pfand', personId: ANNA, n: 1 }); add({ type: 'schwund', n: 1 });
  const k = R.kasse(R.replay(log));
  assert.strictEqual(k.purchaseCents, 750); assert.strictEqual(k.guthabenCents, 1000 - 150 + 25);
  assert.strictEqual(k.schuldenCents, 225); assert.strictEqual(k.pfandOpenCans, 4); assert.strictEqual(k.pfandOpenCents, 100);
  assert.strictEqual(k.lossCents, 50); assert.strictEqual(k.stock, 4);
});
t('Geld parsen/formatieren', () => {
  assert.strictEqual(R.parseMoney('1,5'), 150); assert.strictEqual(R.parseMoney('12.05 €'), 1205);
  assert.strictEqual(R.parseMoney('abc'), null); assert.strictEqual(R.parseMoney('1,234'), null);
  assert.strictEqual(R.fmt(-5), '−0,05 €'); assert.strictEqual(R.fmt(1999), '19,99 €');
});
console.log('\n' + n + ' Tests bestanden');
