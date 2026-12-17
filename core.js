/* Redbull Watcher – Kernlogik (rein, ohne DOM). Alle Beträge in ganzen Cent.
 * Der Zustand wird immer aus dem append-only Buchungslog neu berechnet (replay). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RBW = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var PFAND = 25;

  // Verteilt den Netto-Gesamtbetrag centgenau auf n Dosen.
  // r Dosen kosten 1 Cent mehr (diese werden zuerst verkauft).
  function batchTiers(n, netCents) {
    var base = Math.floor(netCents / n), r = netCents - base * n, t = [];
    if (r > 0) t.push({ cents: base + 1, rem: r, orig: r });
    if (n - r > 0) t.push({ cents: base, rem: n - r, orig: n - r });
    return t;
  }
  function netTotal(n, totalCents, includesPfand) {
    return includesPfand ? totalCents - n * PFAND : totalCents;
  }

  function createState() {
    return {
      persons: [], order: null, batches: [], balances: {}, info: {}, log: [],
      totals: { purchaseCents: 0, purchaseCans: 0, soldCans: 0, pfandCans: 0, fremdCans: 0, pfandFlaschen: 0,
        pfandLagerDosen: 0, pfandLagerFlaschen: 0, pfandAbgegebenDosen: 0, pfandAbgegebenFlaschen: 0, pfandReceivedCents: 0,
        barCashCents: 0, barListCents: 0,
        topupCents: 0, lossCents: 0, lossCans: 0 }
    };
  }
  function stock(st) { var s = 0; st.batches.forEach(function (b) { s += b.rem; }); return s; }
  function personById(st, id) { return st.persons.filter(function (p) { return p.id === id; })[0]; }
  // Das zuerst angelegte Konto ist der Betreiber (frisch: "Ich"), auch nach Umbenennung.
  function ownerId(st) { return st.persons.length ? st.persons[0].id : null; }
  // Anzeigereihenfolge: letzte nicht stornierte person_order, sonst Anlege-Reihenfolge.
  // Personen, die danach angelegt wurden, hängen hinten dran.
  function orderedPersons(st) {
    var out = [], seen = {};
    if (st.order) st.order.forEach(function (id) {
      var p = personById(st, id);
      if (p && !seen[p.id]) { out.push(p); seen[p.id] = true; }
    });
    st.persons.forEach(function (p) { if (!seen[p.id]) out.push(p); });
    return out;
  }
  function batchById(st, id) { return st.batches.filter(function (b) { return b.id === id; })[0]; }

  // Entnimmt n Dosen FIFO; liefert Zuteilung [{batchId, cents, n}]. mutate=false => nur Vorschau.
  function take(st, n, mutate) {
    var left = n, alloc = [];
    for (var i = 0; i < st.batches.length && left > 0; i++) {
      var b = st.batches[i];
      for (var j = 0; j < b.tiers.length && left > 0; j++) {
        var t = b.tiers[j], k = Math.min(t.rem, left);
        if (k > 0) {
          alloc.push({ batchId: b.id, cents: t.cents, n: k });
          if (mutate) { t.rem -= k; b.rem -= k; }
          left -= k;
        }
      }
    }
    if (left > 0) throw new Error('Nicht genug Lager (' + stock(st) + ' Dosen)');
    return alloc;
  }
  function giveBack(st, alloc) {
    alloc.forEach(function (a) {
      var b = batchById(st, a.batchId), t = b.tiers.filter(function (x) { return x.cents === a.cents; })[0];
      t.rem += a.n; b.rem += a.n;
    });
  }
  function allocCost(alloc) { return alloc.reduce(function (s, a) { return s + a.cents * a.n; }, 0); }

  // Vorschau eines Verkaufs: Dosenanzahl, Kosten netto, Pfand, gesamt.
  function quote(st, n) {
    var alloc = take(st, n, false), net = allocCost(alloc);
    return { alloc: alloc, netCents: net, pfandCents: n * PFAND, totalCents: net + n * PFAND };
  }
  // Wie viele Dosen kann man mit Guthaben noch kaufen (FIFO-Preisstufen, Lager-Deckel, 0 bei <= 0).
  function purchasable(st, balanceCents) {
    if (balanceCents <= 0) return 0;
    var left = balanceCents, count = 0;
    for (var i = 0; i < st.batches.length; i++) {
      var b = st.batches[i];
      for (var j = 0; j < b.tiers.length; j++) {
        var t = b.tiers[j]; if (t.rem <= 0) continue;
        var unit = t.cents + PFAND, k = Math.min(t.rem, Math.floor(left / unit));
        count += k; left -= k * unit;
        if (k < t.rem) return count;
      }
    }
    return count;
  }
  function nextPriceCents(st) {
    for (var i = 0; i < st.batches.length; i++) for (var j = 0; j < st.batches[i].tiers.length; j++)
      if (st.batches[i].tiers[j].rem > 0) return st.batches[i].tiers[j].cents + PFAND;
    return null;
  }

  function bal(st, pid, d) { st.balances[pid] = (st.balances[pid] || 0) + d; }
  function needPerson(st, e) {
    if (!personById(st, e.personId)) throw new Error('Person unbekannt');
  }
  function needN(e) { if (!(Number.isInteger(e.n) && e.n > 0)) throw new Error('Anzahl muss eine ganze Zahl > 0 sein'); }
  function needNonNeg(v, label) {
    if (!(Number.isInteger(v) && v >= 0)) throw new Error(label + ' muss eine ganze Zahl ≥ 0 sein');
  }
  // Alt: type pfand + n = Dosen, type fremdpfand + n = Flaschen.
  // Neu: type pfand mit dosen/flaschen (jeweils ≥ 0, Summe > 0). Bestehende Einträge werden nicht umgeschrieben.
  function pfandSplit(e) {
    if (e.type === 'fremdpfand') return { dosen: 0, flaschen: e.n };
    if (e.type === 'pfand_abgegeben') return { dosen: e.dosen, flaschen: e.flaschen };
    if (e.dosen != null || e.flaschen != null) return { dosen: e.dosen, flaschen: e.flaschen };
    return { dosen: e.n, flaschen: 0 };
  }
  function readPfandPair(e) {
    if (e.dosen == null && e.flaschen == null) {
      needN(e);
      return e.type === 'fremdpfand' ? { dosen: 0, flaschen: e.n } : { dosen: e.n, flaschen: 0 };
    }
    needNonNeg(e.dosen, 'Dosen'); needNonNeg(e.flaschen, 'Flaschen');
    if (e.dosen + e.flaschen <= 0) throw new Error('Mindestens eine Dose oder Flasche');
    return { dosen: e.dosen, flaschen: e.flaschen };
  }

  // Wendet einen Eintrag auf den Zustand an. Wirft bei Regelverstoß (Zustand dann ggf. unbrauchbar -> verwerfen).
  // opts.minLimitCents: Zahl (>=0) => Guthaben darf nicht unter -Limit fallen (nur für neue Verkäufe).
  function applyEntry(st, e, opts) {
    opts = opts || {};
    var inf = st.info[e.id] = { voided: false, voidedBy: null, amountCents: 0, alloc: null };
    var T = st.totals;
    switch (e.type) {
      case 'person':
        if (!e.name || !String(e.name).trim()) throw new Error('Name fehlt');
        st.persons.push({ id: e.id, name: String(e.name).trim() }); st.balances[e.id] = 0; break;
      case 'person_rename':
        needPerson(st, e); if (!e.name || !String(e.name).trim()) throw new Error('Name fehlt');
        personById(st, e.personId).name = String(e.name).trim(); break;
      case 'person_order': {
        if (!Array.isArray(e.ids) || !e.ids.length) throw new Error('Reihenfolge fehlt');
        var seen = {};
        for (var oi = 0; oi < e.ids.length; oi++) {
          if (!personById(st, e.ids[oi])) throw new Error('Person unbekannt');
          if (seen[e.ids[oi]]) throw new Error('Person doppelt in der Reihenfolge');
          seen[e.ids[oi]] = true;
        }
        st.order = e.ids.slice();
        break;
      }
      case 'purchase':
        needN(e);
        if (!Number.isInteger(e.totalCents) || e.totalCents < 0) throw new Error('Betrag ungültig');
        var net = netTotal(e.n, e.totalCents, e.includesPfand !== false);
        if (net < 0) throw new Error('Betrag ist kleiner als das Pfand (' + e.n + ' × 0,25 €)');
        st.batches.push({ id: e.id, ts: e.ts, date: e.date || e.ts, n: e.n, rem: e.n, totalCents: e.totalCents,
          netCents: net, includesPfand: e.includesPfand !== false, tiers: batchTiers(e.n, net) });
        T.purchaseCents += e.totalCents; T.purchaseCans += e.n; inf.amountCents = -e.totalCents; break;
      case 'sale':
        needPerson(st, e); needN(e);
        var q = quote(st, e.n);
        if (e.personId !== ownerId(st) && opts.minLimitCents != null && (st.balances[e.personId] || 0) - q.totalCents < -opts.minLimitCents)
          throw new Error('Minus-Limit überschritten');
        inf.alloc = take(st, e.n, true); inf.amountCents = -q.totalCents; inf.netCents = q.netCents;
        bal(st, e.personId, -q.totalCents); T.soldCans += e.n; break;
      case 'barverkauf': {
        needN(e);
        if (!Number.isInteger(e.cashCents) || e.cashCents < 0) throw new Error('Betrag ungültig');
        var bq = quote(st, e.n);
        inf.alloc = take(st, e.n, true);
        inf.netCents = bq.netCents; inf.pfandCents = bq.pfandCents; inf.listCents = bq.totalCents;
        inf.amountCents = e.cashCents; inf.gainCents = e.cashCents - bq.totalCents;
        T.soldCans += e.n; T.barCashCents += e.cashCents; T.barListCents += bq.totalCents;
        break;
      }
      case 'pfand_anon': {
        var anon = readPfandPair(e);
        inf.dosen = anon.dosen; inf.flaschen = anon.flaschen;
        inf.amountCents = (anon.dosen + anon.flaschen) * PFAND;
        T.pfandCans += anon.dosen; T.pfandFlaschen += anon.flaschen;
        T.pfandLagerDosen += anon.dosen; T.pfandLagerFlaschen += anon.flaschen;
        break;
      }
      case 'pfand': case 'fremdpfand': {
        needPerson(st, e);
        var parts = readPfandPair(e);
        inf.dosen = parts.dosen; inf.flaschen = parts.flaschen;
        inf.amountCents = (parts.dosen + parts.flaschen) * PFAND;
        bal(st, e.personId, inf.amountCents);
        T.pfandCans += parts.dosen; T.pfandFlaschen += parts.flaschen;
        if (e.type === 'fremdpfand') T.fremdCans += e.n;
        T.pfandLagerDosen += parts.dosen; T.pfandLagerFlaschen += parts.flaschen;
        break;
      }
      case 'pfand_abgegeben': {
        var ab = readPfandPair(e);
        if (ab.dosen > T.pfandLagerDosen || ab.flaschen > T.pfandLagerFlaschen)
          throw new Error('Nicht genug im Pfand-Lager (' + T.pfandLagerDosen + ' Dosen, ' + T.pfandLagerFlaschen + ' Flaschen)');
        inf.dosen = ab.dosen; inf.flaschen = ab.flaschen;
        inf.amountCents = (ab.dosen + ab.flaschen) * PFAND;
        T.pfandLagerDosen -= ab.dosen; T.pfandLagerFlaschen -= ab.flaschen;
        T.pfandAbgegebenDosen += ab.dosen; T.pfandAbgegebenFlaschen += ab.flaschen;
        T.pfandReceivedCents += inf.amountCents;
        break;
      }
      case 'topup':
        needPerson(st, e);
        if (!Number.isInteger(e.amountCents) || e.amountCents <= 0) throw new Error('Betrag ungültig');
        inf.amountCents = e.amountCents; bal(st, e.personId, e.amountCents); T.topupCents += e.amountCents; break;
      case 'schwund':
        needN(e); inf.alloc = take(st, e.n, true); inf.amountCents = -allocCost(inf.alloc);
        T.lossCents += allocCost(inf.alloc); T.lossCans += e.n; break;
      case 'storno':
        var tgt = st.log.filter(function (x) { return x.id === e.targetId; })[0], ti = tgt && st.info[tgt.id];
        if (!tgt) throw new Error('Buchung nicht gefunden');
        if (ti.voided) throw new Error('Bereits storniert');
        if (['purchase', 'sale', 'barverkauf', 'pfand', 'fremdpfand', 'pfand_anon', 'pfand_abgegeben', 'topup', 'schwund', 'person_order'].indexOf(tgt.type) < 0) throw new Error('Nicht stornierbar');
        if (tgt.type === 'purchase') {
          var b = batchById(st, tgt.id);
          if (b.rem !== b.n) throw new Error('Einkauf ist schon teilweise verkauft/ausgebucht – erst diese Buchungen stornieren');
          st.batches.splice(st.batches.indexOf(b), 1);
          T.purchaseCents -= tgt.totalCents; T.purchaseCans -= tgt.n;
        } else if (tgt.type === 'sale') {
          giveBack(st, ti.alloc); bal(st, tgt.personId, -ti.amountCents); T.soldCans -= tgt.n;
        } else if (tgt.type === 'barverkauf') {
          giveBack(st, ti.alloc); T.soldCans -= tgt.n;
          T.barCashCents -= ti.amountCents; T.barListCents -= ti.listCents;
        } else if (tgt.type === 'schwund') {
          giveBack(st, ti.alloc); T.lossCents += ti.amountCents; T.lossCans -= tgt.n;
        } else if (tgt.type === 'pfand' || tgt.type === 'fremdpfand') {
          if (T.pfandLagerDosen < ti.dosen || T.pfandLagerFlaschen < ti.flaschen)
            throw new Error('Pfand wurde schon abgegeben – erst die Abgabe stornieren');
          bal(st, tgt.personId, -ti.amountCents);
          T.pfandCans -= ti.dosen; T.pfandFlaschen -= ti.flaschen;
          T.pfandLagerDosen -= ti.dosen; T.pfandLagerFlaschen -= ti.flaschen;
          if (tgt.type === 'fremdpfand') T.fremdCans -= tgt.n;
        } else if (tgt.type === 'pfand_anon') {
          if (T.pfandLagerDosen < ti.dosen || T.pfandLagerFlaschen < ti.flaschen)
            throw new Error('Pfand wurde schon abgegeben – erst die Abgabe stornieren');
          T.pfandCans -= ti.dosen; T.pfandFlaschen -= ti.flaschen;
          T.pfandLagerDosen -= ti.dosen; T.pfandLagerFlaschen -= ti.flaschen;
        } else if (tgt.type === 'pfand_abgegeben') {
          T.pfandLagerDosen += ti.dosen; T.pfandLagerFlaschen += ti.flaschen;
          T.pfandAbgegebenDosen -= ti.dosen; T.pfandAbgegebenFlaschen -= ti.flaschen;
          T.pfandReceivedCents -= ti.amountCents;
        } else if (tgt.type === 'topup') { bal(st, tgt.personId, -ti.amountCents); T.topupCents -= ti.amountCents; }
        else if (tgt.type === 'person_order') {
          var prev = null;
          st.log.forEach(function (x) {
            if (x.type === 'person_order' && x.id !== tgt.id && !st.info[x.id].voided) prev = x.ids;
          });
          st.order = prev ? prev.slice() : null;
        }
        ti.voided = true; ti.voidedBy = e.id; inf.amountCents = -ti.amountCents; break;
      default: throw new Error('Unbekannter Buchungstyp: ' + e.type);
    }
    st.log.push(e);
    return st;
  }

  function replay(log, opts) {
    var st = createState();
    log.forEach(function (e) { applyEntry(st, e, opts); });
    return st;
  }
  // Versucht eine neue Buchung; liefert den neuen Zustand oder wirft.
  function tryBook(log, entry, opts) { var st = replay(log); applyEntry(st, entry, opts); return st; }

  function personStats(st, pid, now) {
    now = now || Date.now();
    var s = { cans: 0, cans7: 0, cans30: 0, spentCents: 0, doseNetCents: 0, pfandPaidCents: 0, pfandBackCents: 0,
      pfandBack: 0, fremd: 0, flaschen: 0, topupCents: 0 };
    st.log.forEach(function (e) {
      var inf = st.info[e.id]; if (inf.voided || e.personId !== pid) return;
      if (e.type === 'sale') {
        s.cans += e.n; s.spentCents += -inf.amountCents;
        s.doseNetCents += inf.netCents; s.pfandPaidCents += e.n * PFAND;
        if (now - e.ts <= 7 * 864e5) s.cans7 += e.n;
        if (now - e.ts <= 30 * 864e5) s.cans30 += e.n;
      } else if (e.type === 'pfand' || e.type === 'fremdpfand') {
        var parts = pfandSplit(e);
        s.pfandBack += parts.dosen; s.flaschen += parts.flaschen; s.pfandBackCents += inf.amountCents;
        if (e.type === 'fremdpfand') s.fremd += e.n;
      } else if (e.type === 'topup') s.topupCents += e.amountCents;
    });
    s.pfandOpen = s.cans - s.pfandBack;
    s.ausgegebenCents = s.doseNetCents + s.pfandPaidCents - s.pfandBackCents;
    return s;
  }
  function kasse(st) {
    var pos = 0, neg = 0, oid = ownerId(st);
    st.persons.forEach(function (p) {
      if (p.id === oid) return;
      var b = st.balances[p.id] || 0; if (b > 0) pos += b; else neg += -b;
    });
    var eigen = oid == null ? 0 : personStats(st, oid).ausgegebenCents;
    var stockValue = 0;
    st.batches.forEach(function (b) { b.tiers.forEach(function (t) { stockValue += t.cents * t.rem; }); });
    var L = pfandLager(st);
    return { purchaseCents: st.totals.purchaseCents, guthabenCents: pos, schuldenCents: neg,
      eigenverbrauchCents: eigen, ownerId: oid,
      pfandOpenCans: st.totals.soldCans - st.totals.pfandCans, pfandOpenCents: (st.totals.soldCans - st.totals.pfandCans) * PFAND,
      pfandLagerDosen: L.dosen, pfandLagerFlaschen: L.flaschen, pfandLagerCents: L.totalCents,
      pfandReceivedCents: L.receivedCents, pfandAbgegebenDosen: L.abgegebenDosen, pfandAbgegebenFlaschen: L.abgegebenFlaschen,
      barCashCents: st.totals.barCashCents, barListCents: st.totals.barListCents,
      barGainCents: st.totals.barCashCents - st.totals.barListCents,
      lossCents: st.totals.lossCents, lossCans: st.totals.lossCans, stock: stock(st), stockValueCents: stockValue };
  }
  function pfandLager(st) {
    var d = st.totals.pfandLagerDosen, f = st.totals.pfandLagerFlaschen;
    return { dosen: d, flaschen: f, dosenCents: d * PFAND, flaschenCents: f * PFAND, totalCents: (d + f) * PFAND,
      abgegebenDosen: st.totals.pfandAbgegebenDosen, abgegebenFlaschen: st.totals.pfandAbgegebenFlaschen,
      receivedCents: st.totals.pfandReceivedCents };
  }

  // ---- Geld-Helfer ----
  function fmt(c) {
    var neg = c < 0, a = Math.abs(c), s = Math.floor(a / 100) + ',' + ('0' + (a % 100)).slice(-2);
    return (neg ? '−' : '') + s + ' €';
  }
  function parseMoney(str) {
    var s = String(str).trim().replace(/€/g, '').replace(/\s/g, '');
    if (!/^\d+([.,]\d{1,2})?$/.test(s)) return null;
    var p = s.replace(',', '.').split('.');
    return parseInt(p[0], 10) * 100 + (p[1] ? parseInt((p[1] + '0').slice(0, 2), 10) : 0);
  }

  return { PFAND: PFAND, batchTiers: batchTiers, netTotal: netTotal, createState: createState, replay: replay, applyEntry: applyEntry,
    tryBook: tryBook, quote: quote, purchasable: purchasable, nextPriceCents: nextPriceCents, stock: stock, orderedPersons: orderedPersons, ownerId: ownerId, personStats: personStats,
    kasse: kasse, pfandLager: pfandLager, fmt: fmt, parseMoney: parseMoney, personById: personById };
});
