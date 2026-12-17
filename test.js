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
t('Guthaben darf ins Minus (kein Limit); mit Limit blockiert andere, nicht Ich', () => {
  add({ type: 'purchase', n: 10, totalCents: 10 * 100 + 250 });
  let st = add({ type: 'sale', personId: ANNA, n: 2 }); assert.strictEqual(st.balances[ANNA], -250);
  throws(() => add({ type: 'sale', personId: ANNA, n: 1 }, { minLimitCents: 300 }), /Limit/);
  st = add({ type: 'sale', personId: ANNA, n: 1 }, { minLimitCents: 400 }); assert.strictEqual(st.balances[ANNA], -375);
  st = add({ type: 'sale', personId: ICH, n: 2 }, { minLimitCents: 0 }); assert.strictEqual(st.balances[ICH], -250);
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
  assert.strictEqual(k.schuldenCents, 0); assert.strictEqual(k.eigenverbrauchCents, 225); assert.strictEqual(k.ownerId, ICH);
  assert.strictEqual(k.pfandOpenCans, 4); assert.strictEqual(k.pfandOpenCents, 100);
  assert.strictEqual(k.lossCents, 50); assert.strictEqual(k.stock, 4);
});
t('Geld parsen/formatieren', () => {
  assert.strictEqual(R.parseMoney('1,5'), 150); assert.strictEqual(R.parseMoney('12.05 €'), 1205);
  assert.strictEqual(R.parseMoney('abc'), null); assert.strictEqual(R.parseMoney('1,234'), null);
  assert.strictEqual(R.fmt(-5), '−0,05 €'); assert.strictEqual(R.fmt(1999), '19,99 €');
});
t('Pfand zurück: Dosen und Flaschen in einer Buchung, auch auf Ich', () => {
  let st = add({ type: 'pfand', personId: ICH, dosen: 2, flaschen: 3 });
  assert.strictEqual(st.balances[ICH], (2 + 3) * 25);
  assert.strictEqual(st.info[st.log[st.log.length - 1].id].amountCents, 125);
  st = add({ type: 'pfand', personId: ANNA, dosen: 0, flaschen: 4 });
  assert.strictEqual(st.balances[ANNA], 100);
  assert.strictEqual(st.totals.pfandCans, 2);
  st = add({ type: 'pfand', personId: ANNA, dosen: 1, flaschen: 0 });
  assert.strictEqual(st.balances[ANNA], 125);
  throws(() => add({ type: 'pfand', personId: ICH, dosen: 0, flaschen: 0 }), /Dose oder Flasche/);
  throws(() => add({ type: 'pfand', personId: ICH, dosen: -1, flaschen: 1 }), /Dosen/);
  throws(() => add({ type: 'pfand', personId: ICH, dosen: 1.5, flaschen: 0 }), /Dosen/);
});
t('Pfand-Lager: Stand, Wert und Summe', () => {
  add({ type: 'pfand', personId: ANNA, dosen: 3, flaschen: 1 });
  add({ type: 'pfand', personId: ICH, dosen: 0, flaschen: 2 });
  const st = R.replay(log), L = R.pfandLager(st), k = R.kasse(st);
  assert.strictEqual(L.dosen, 3); assert.strictEqual(L.flaschen, 3);
  assert.strictEqual(L.dosenCents, 75); assert.strictEqual(L.flaschenCents, 75); assert.strictEqual(L.totalCents, 150);
  assert.strictEqual(k.pfandLagerDosen, 3); assert.strictEqual(k.pfandLagerFlaschen, 3); assert.strictEqual(k.pfandLagerCents, 150);
  assert.strictEqual(R.personStats(st, ANNA).pfandBack, 3); assert.strictEqual(R.personStats(st, ANNA).flaschen, 1);
  assert.strictEqual(R.personStats(st, ICH).flaschen, 2); assert.strictEqual(R.personStats(st, ICH).pfandBack, 0);
});
t('Pfand abgegeben: verringert das Lager, nicht über den Stand, keiner Person', () => {
  add({ type: 'pfand', personId: ICH, dosen: 4, flaschen: 2 });
  add({ type: 'pfand', personId: ANNA, dosen: 1, flaschen: 0 });
  const before = R.replay(log);
  assert.strictEqual(before.balances[ICH], 6 * 25); assert.strictEqual(before.balances[ANNA], 25);
  throws(() => add({ type: 'pfand_abgegeben', dosen: 6, flaschen: 0 }), /Pfand-Lager/);
  throws(() => add({ type: 'pfand_abgegeben', dosen: 0, flaschen: 3 }), /Pfand-Lager/);
  throws(() => add({ type: 'pfand_abgegeben', dosen: 0, flaschen: 0 }), /Dose oder Flasche/);
  let st = add({ type: 'pfand_abgegeben', dosen: 5, flaschen: 2 });
  const L = R.pfandLager(st), k = R.kasse(st);
  assert.strictEqual(L.dosen, 0); assert.strictEqual(L.flaschen, 0); assert.strictEqual(L.totalCents, 0);
  assert.strictEqual(L.abgegebenDosen, 5); assert.strictEqual(L.abgegebenFlaschen, 2); assert.strictEqual(L.receivedCents, 7 * 25);
  assert.strictEqual(k.pfandReceivedCents, 175);
  assert.strictEqual(st.balances[ICH], before.balances[ICH]); assert.strictEqual(st.balances[ANNA], before.balances[ANNA]);
  assert.strictEqual(st.log[st.log.length - 1].personId, undefined);
  assert.strictEqual(k.pfandOpenCans, 0 - 5); // keine Verkäufe, 5 Dosen zurück
});
t('Storno von Pfand zurück und Pfand abgegeben, Log bleibt', () => {
  const ret = id + 1; add({ type: 'pfand', personId: ANNA, dosen: 2, flaschen: 1 });
  let st = add({ type: 'storno', targetId: ret });
  assert.strictEqual(st.balances[ANNA], 0);
  assert.strictEqual(R.pfandLager(st).dosen, 0); assert.strictEqual(R.pfandLager(st).flaschen, 0);
  assert(st.info[ret].voided); assert.strictEqual(st.log.length, log.length);
  add({ type: 'pfand', personId: ICH, dosen: 3, flaschen: 2 });
  const ab = id + 1; add({ type: 'pfand_abgegeben', dosen: 3, flaschen: 1 });
  throws(() => add({ type: 'storno', targetId: ab - 1 }), /abgegeben/);
  st = add({ type: 'storno', targetId: ab });
  assert.strictEqual(R.pfandLager(st).dosen, 3); assert.strictEqual(R.pfandLager(st).flaschen, 2);
  assert.strictEqual(R.kasse(st).pfandReceivedCents, 0);
  assert(st.info[ab].voided); assert.strictEqual(st.balances[ICH], 5 * 25);
  const kept = log.map(e => e.type);
  assert(kept.indexOf('pfand') >= 0 && kept.indexOf('pfand_abgegeben') >= 0 && kept.filter(t => t === 'storno').length === 2);
  throws(() => add({ type: 'storno', targetId: ab }), /Bereits/);
  st = add({ type: 'storno', targetId: ab - 1 });
  assert.strictEqual(st.balances[ICH], 0); assert.strictEqual(R.pfandLager(st).dosen, 0);
  assert.deepStrictEqual(JSON.stringify(R.replay(log).balances), JSON.stringify(st.balances));
});
t('Alte Buchungen: Pfand zurück = Dosen, Fremdpfand = Flaschen, Log unverändert', () => {
  const raw = [
    { id: 1, ts: 1, type: 'person', name: 'Ich' },
    { id: 2, ts: 2, type: 'person', name: 'Anna' },
    { id: 3, ts: 3, type: 'purchase', n: 4, totalCents: 4 * 50 + 100, includesPfand: true },
    { id: 4, ts: 4, type: 'sale', personId: 2, n: 2 },
    { id: 5, ts: 5, type: 'pfand', personId: 2, n: 1 },
    { id: 6, ts: 6, type: 'fremdpfand', personId: 1, n: 3 }
  ];
  const snapshot = JSON.stringify(raw);
  const st = R.replay(raw);
  assert.strictEqual(snapshot, JSON.stringify(raw));
  assert.strictEqual(raw[4].n, 1); assert.ok(!('dosen' in raw[4])); assert.ok(!('flaschen' in raw[5]));
  const L = R.pfandLager(st);
  assert.strictEqual(L.dosen, 1); assert.strictEqual(L.flaschen, 3);
  assert.strictEqual(L.dosenCents, 25); assert.strictEqual(L.flaschenCents, 75); assert.strictEqual(L.totalCents, 100);
  assert.strictEqual(st.totals.pfandCans, 1); assert.strictEqual(st.totals.fremdCans, 3); assert.strictEqual(st.totals.pfandFlaschen, 3);
  assert.strictEqual(st.balances[2], -2 * (50 + 25) + 25); assert.strictEqual(st.balances[1], 75);
  assert.strictEqual(R.personStats(st, 2).pfandBack, 1); assert.strictEqual(R.personStats(st, 2).flaschen, 0);
  assert.strictEqual(R.personStats(st, 1).flaschen, 3); assert.strictEqual(R.personStats(st, 1).fremd, 3);
  const k = R.kasse(st);
  assert.strictEqual(k.pfandOpenCans, 2 - 1); assert.strictEqual(k.pfandOpenCents, 25);
  assert.strictEqual(k.pfandLagerCents, 100); assert.strictEqual(k.pfandReceivedCents, 0);
  const st2 = R.tryBook(raw, { id: 7, ts: 7, type: 'pfand_abgegeben', dosen: 1, flaschen: 3 });
  assert.strictEqual(R.pfandLager(st2).totalCents, 0); assert.strictEqual(R.kasse(st2).pfandReceivedCents, 100);
  assert.strictEqual(R.kasse(st2).pfandOpenCans, 1);
  assert.strictEqual(snapshot, JSON.stringify(raw));
});
t('Ich: Ausgegeben statt Schulden, Limit gilt nicht, Pfand bleibt im Lager', () => {
  assert.strictEqual(R.ownerId(R.replay(log)), ICH);
  add({ type: 'purchase', n: 10, totalCents: 10 * 40 + 250 }); // netto 0,40, Verkauf 0,65
  let st = add({ type: 'sale', personId: ICH, n: 4 });
  const saleTs = st.log[st.log.length - 1].ts;
  st = add({ type: 'pfand', personId: ICH, dosen: 1, flaschen: 2 });
  st = add({ type: 'person_rename', personId: ICH, name: 'Holger' });
  assert.strictEqual(R.ownerId(st), ICH);
  const S = R.personStats(st, ICH, saleTs + 1000);
  assert.strictEqual(S.cans, 4); assert.strictEqual(S.cans7, 4); assert.strictEqual(S.cans30, 4);
  assert.strictEqual(S.doseNetCents, 160); assert.strictEqual(S.pfandPaidCents, 100); assert.strictEqual(S.pfandBackCents, 75);
  assert.strictEqual(S.ausgegebenCents, 160 + 100 - 75);
  assert.strictEqual(R.pfandLager(st).dosen, 1); assert.strictEqual(R.pfandLager(st).flaschen, 2);
  st = add({ type: 'sale', personId: ANNA, n: 1 });
  assert.strictEqual(st.balances[ANNA], -65);
  const k = R.kasse(st);
  assert.strictEqual(k.schuldenCents, 65);
  assert.strictEqual(k.eigenverbrauchCents, 185);
  assert.strictEqual(k.guthabenCents, 0);
  throws(() => add({ type: 'sale', personId: ANNA, n: 1 }, { minLimitCents: 50 }), /Limit/);
  st = add({ type: 'sale', personId: ICH, n: 1 }, { minLimitCents: 0 });
  assert.strictEqual(st.balances[ICH], -185 - 65);
  const old = [
    { id: 1, ts: 5e12, type: 'person', name: 'Ich' },
    { id: 2, ts: 5e12 + 1, type: 'person', name: 'Anna' },
    { id: 3, ts: 5e12 + 2, type: 'purchase', n: 2, totalCents: 2 * 50 + 50, includesPfand: true },
    { id: 4, ts: 5e12 + 3, type: 'sale', personId: 1, n: 2 },
    { id: 5, ts: 5e12 + 4, type: 'pfand', personId: 1, n: 1 }
  ];
  const snap = JSON.stringify(old);
  const legacy = R.replay(old);
  assert.strictEqual(snap, JSON.stringify(old));
  const LS = R.personStats(legacy, 1, 5e12 + 5);
  assert.strictEqual(LS.cans, 2); assert.strictEqual(LS.doseNetCents, 100); assert.strictEqual(LS.pfandPaidCents, 50);
  assert.strictEqual(LS.pfandBackCents, 25); assert.strictEqual(LS.ausgegebenCents, 125);
  assert.strictEqual(R.kasse(legacy).eigenverbrauchCents, 125); assert.strictEqual(R.kasse(legacy).schuldenCents, 0);
  assert.strictEqual(R.pfandLager(legacy).dosen, 1);
});
t('Reihenfolge bleibt im Log und im JSON-Backup, alte Backups ohne Reihenfolge', () => {
  assert.deepStrictEqual(R.orderedPersons(R.replay(log)).map(p => p.name), ['Ich', 'Anna']);
  let st = add({ type: 'person_order', ids: [ANNA, ICH] });
  const orderId = st.log[st.log.length - 1].id;
  assert.deepStrictEqual(R.orderedPersons(st).map(p => p.name), ['Anna', 'Ich']);
  st = add({ type: 'person', name: 'Ben' });
  const ben = st.persons[st.persons.length - 1].id;
  assert.deepStrictEqual(R.orderedPersons(st).map(p => p.name), ['Anna', 'Ich', 'Ben']);
  const snapshot = JSON.stringify(log);
  R.replay(JSON.parse(snapshot));
  assert.strictEqual(JSON.stringify(log), snapshot);
  const backup = JSON.parse(JSON.stringify({ app: 'redbull-watcher', version: 1, settings: { minLimitCents: null }, log: log }));
  assert.deepStrictEqual(R.orderedPersons(R.replay(backup.log)).map(p => p.name), ['Anna', 'Ich', 'Ben']);
  const oldLog = backup.log.filter(e => e.type !== 'person_order');
  assert.ok(!oldLog.some(e => e.type === 'person_order'));
  assert.deepStrictEqual(R.orderedPersons(R.replay(oldLog)).map(p => p.name), ['Ich', 'Anna', 'Ben']);
  st = add({ type: 'person_order', ids: [ICH, ben, ANNA] });
  const second = st.log[st.log.length - 1].id;
  assert.deepStrictEqual(R.orderedPersons(st).map(p => p.name), ['Ich', 'Ben', 'Anna']);
  st = add({ type: 'storno', targetId: second });
  assert(st.info[second].voided);
  assert.deepStrictEqual(R.orderedPersons(st).map(p => p.name), ['Anna', 'Ich', 'Ben']);
  st = add({ type: 'storno', targetId: orderId });
  assert.strictEqual(st.order, null);
  assert.deepStrictEqual(R.orderedPersons(st).map(p => p.name), ['Ich', 'Anna', 'Ben']);
  throws(() => add({ type: 'person_order', ids: [ICH, ICH] }), /doppelt/);
  throws(() => add({ type: 'person_order', ids: [99] }), /unbekannt/);
  throws(() => add({ type: 'person_order', ids: [] }), /fehlt/);
});
t('Barverkauf: FIFO wie Verkauf, Bargeld in die Kasse, kein Konto, Storno', () => {
  add({ type: 'purchase', n: 2, totalCents: 2 * 40 + 50 }); // Verkauf 0,65
  add({ type: 'purchase', n: 2, totalCents: 2 * 59 + 50 }); // Verkauf 0,84
  const old = JSON.parse(JSON.stringify(log));
  assert.strictEqual(R.kasse(R.replay(old)).barCashCents, 0);
  assert.strictEqual(R.stock(R.replay(old)), 4);
  const balA = R.replay(log).balances[ANNA], balI = R.replay(log).balances[ICH];
  let st = add({ type: 'barverkauf', n: 3, cashCents: 300, note: 'Gast' });
  const bar = st.log[st.log.length - 1], inf = st.info[bar.id];
  assert.strictEqual(bar.note, 'Gast');
  assert.deepStrictEqual(inf.alloc.map(a => [a.cents, a.n]), [[40, 2], [59, 1]]);
  assert.strictEqual(inf.listCents, 65 * 2 + 84);
  assert.strictEqual(inf.pfandCents, 75);
  assert.strictEqual(inf.gainCents, 300 - (65 * 2 + 84));
  assert.strictEqual(R.stock(st), 1);
  assert.strictEqual(st.balances[ANNA], balA); assert.strictEqual(st.balances[ICH], balI);
  assert.strictEqual(st.totals.soldCans, 3);
  let k = R.kasse(st);
  assert.strictEqual(k.barCashCents, 300); assert.strictEqual(k.barListCents, 214); assert.strictEqual(k.barGainCents, 86);
  assert.strictEqual(k.pfandOpenCans, 3);
  st = add({ type: 'barverkauf', n: 1, cashCents: 50 });
  const loss = st.log[st.log.length - 1].id;
  k = R.kasse(st);
  assert.strictEqual(k.barCashCents, 350); assert.strictEqual(k.barGainCents, 86 + (50 - 84));
  assert.strictEqual(R.stock(st), 0);
  throws(() => add({ type: 'barverkauf', n: 1, cashCents: 100 }), /Lager/);
  throws(() => add({ type: 'barverkauf', n: 1, cashCents: -5 }), /Betrag/);
  st = add({ type: 'storno', targetId: loss });
  assert.strictEqual(R.stock(st), 1);
  assert.strictEqual(R.kasse(st).barCashCents, 300); assert.strictEqual(R.kasse(st).barGainCents, 86);
  assert.strictEqual(st.balances[ANNA], balA);
  st = add({ type: 'storno', targetId: bar.id });
  assert(st.info[bar.id].voided);
  assert.strictEqual(R.stock(st), 4); assert.strictEqual(R.kasse(st).barCashCents, 0); assert.strictEqual(st.totals.soldCans, 0);
  assert.strictEqual(JSON.stringify(R.replay(old).balances), JSON.stringify(R.replay(old).balances));
});
t('Sammel-Pfand: eine Buchung pro Person, Ohne Konto nur ins Lager', () => {
  const batch = 9001;
  let st = add({ type: 'pfand', personId: ANNA, dosen: 2, flaschen: 1, batchId: batch });
  const annaId = st.log[st.log.length - 1].id;
  st = add({ type: 'pfand', personId: ICH, dosen: 1, flaschen: 0, batchId: batch });
  st = add({ type: 'pfand_anon', dosen: 3, flaschen: 4, batchId: batch });
  const anonId = st.log[st.log.length - 1].id;
  assert.strictEqual(st.persons.length, 2);
  assert.strictEqual(st.balances[ANNA], 3 * 25); assert.strictEqual(st.balances[ICH], 25);
  assert.strictEqual(R.pfandLager(st).dosen, 6); assert.strictEqual(R.pfandLager(st).flaschen, 5);
  assert.strictEqual(st.totals.pfandCans, 6);
  assert.strictEqual(log.filter(e => e.batchId === batch).length, 3);
  st = add({ type: 'storno', targetId: annaId });
  assert(st.info[annaId].voided);
  assert.strictEqual(st.balances[ANNA], 0); assert.strictEqual(st.balances[ICH], 25);
  assert.strictEqual(R.pfandLager(st).dosen, 4); assert.strictEqual(R.pfandLager(st).flaschen, 4);
  st = add({ type: 'storno', targetId: anonId });
  assert.strictEqual(R.pfandLager(st).dosen, 1); assert.strictEqual(R.pfandLager(st).flaschen, 0);
  assert.strictEqual(st.balances[ICH], 25); assert.strictEqual(st.balances[ANNA], 0);
  assert.strictEqual(log.filter(e => e.type === 'pfand' || e.type === 'pfand_anon').length, 3);
  throws(() => add({ type: 'pfand_anon', dosen: 0, flaschen: 0 }), /Dose oder Flasche/);
  const legacy = JSON.parse(JSON.stringify(log.filter(e => e.type !== 'pfand_anon' && e.type !== 'pfand' && e.type !== 'storno')));
  assert.strictEqual(R.pfandLager(R.replay(legacy)).dosen, 0);
});
console.log('\n' + n + ' Tests bestanden');
