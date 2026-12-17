/* Redbull Watcher – UI. Alle Daten: append-only Buchungslog in IndexedDB (Fallback localStorage). */
(function () {
  'use strict';
  var R = window.RBW, $ = function (s) { return document.querySelector(s); };
  var log = [], settings = { minLimitCents: null, lastBackup: null }, st = R.createState();
  var ui = { qty: 1, filter: 'all', histMax: 100, query: '', orderEdit: false, busy: false, barEdited: false, sammel: {}, sammelQuery: '' }, toastTimer = null;

  // ---------- Speicher ----------
  var store = (function () {
    var db = null;
    function open() {
      return new Promise(function (res) {
        if (!window.indexedDB) return res(null);
        var rq = indexedDB.open('redbull-watcher', 1);
        rq.onupgradeneeded = function () { var d = rq.result; d.createObjectStore('log', { keyPath: 'id' }); d.createObjectStore('meta', { keyPath: 'k' }); };
        rq.onsuccess = function () { res(rq.result); };
        rq.onerror = function () { res(null); };
      });
    }
    function all(name) { return new Promise(function (res, rej) { var r = db.transaction(name).objectStore(name).getAll(); r.onsuccess = function () { res(r.result); }; r.onerror = rej; }); }
    function tx(name, fn) { return new Promise(function (res, rej) { var t = db.transaction(name, 'readwrite'); fn(t.objectStore(name)); t.oncomplete = res; t.onerror = function () { rej(t.error); }; t.onabort = function () { rej(t.error); }; }); }
    return {
      init: function () { return open().then(function (d) { db = d; }); },
      load: function () {
        if (db) return Promise.all([all('log'), all('meta')]).then(function (r) {
          var s = {}; r[1].forEach(function (m) { s[m.k] = m.v; });
          return { log: r[0].sort(function (a, b) { return a.id - b.id; }), settings: s };
        });
        try { return Promise.resolve({ log: JSON.parse(localStorage.getItem('rbw_log') || '[]'), settings: JSON.parse(localStorage.getItem('rbw_settings') || '{}') }); }
        catch (e) { return Promise.resolve({ log: [], settings: {} }); }
      },
      addEntry: function (e) {
        if (db) return tx('log', function (s) { s.put(e); });
        localStorage.setItem('rbw_log', JSON.stringify(log.concat([e]))); return Promise.resolve();
      },
      addEntries: function (list) {
        if (db) return tx('log', function (s) { list.forEach(function (e) { s.put(e); }); });
        localStorage.setItem('rbw_log', JSON.stringify(log.concat(list))); return Promise.resolve();
      },
      saveSettings: function () {
        if (db) return tx('meta', function (s) { Object.keys(settings).forEach(function (k) { s.put({ k: k, v: settings[k] }); }); });
        localStorage.setItem('rbw_settings', JSON.stringify(settings)); return Promise.resolve();
      },
      replaceAll: function (newLog) {
        if (db) return tx('log', function (s) { s.clear(); newLog.forEach(function (e) { s.put(e); }); });
        localStorage.setItem('rbw_log', JSON.stringify(newLog)); return Promise.resolve();
      }
    };
  })();

  // ---------- Helfer ----------
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function pl(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function cans(n) { return pl(n, 'Dose', 'Dosen'); }
  function bottles(n) { return pl(n, 'Flasche', 'Flaschen'); }
  function pfandBits(dosen, flaschen) {
    var bits = [];
    if (dosen) bits.push(cans(dosen));
    if (flaschen) bits.push(bottles(flaschen));
    return bits.join(', ') || '0';
  }
  function cls(c) { return c < 0 ? 'neg' : c > 0 ? 'pos' : ''; }
  function when(ts) { return new Date(ts).toLocaleString('de-AT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); }
  function dateStr(d) { if (typeof d === 'string') { var p = d.split('-'); return p[2] + '.' + p[1] + '.' + p[0]; } return new Date(d).toLocaleDateString('de-AT'); }
  function today() { var d = new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function nextId() { return log.length ? log[log.length - 1].id + 1 : 1; }
  function pname(id) { var p = R.personById(st, id); return p ? p.name : '?'; }
  function people() { return R.orderedPersons(st); }
  function sameIds(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  function saveOrder(ids) {
    if (ui.busy || sameIds(ids, people().map(function (p) { return p.id; }))) return;
    ui.busy = true;
    book({ type: 'person_order', ids: ids }).then(function () { ui.busy = false; render(); });
  }

  function toast(msg, opt) {
    opt = opt || {}; var t = $('#toast'); clearTimeout(toastTimer);
    t.className = opt.err ? 'err' : '';
    var undoBtn = (opt.undo || opt.undoBatch) ? '<button data-act="undo"' + (opt.undo ? ' data-id="' + opt.undo + '"' : '') + (opt.undoBatch ? ' data-batch="' + opt.undoBatch + '"' : '') + '>Rückgängig</button>' : '';
    t.innerHTML = '<span>' + esc(msg) + '</span>' + undoBtn;
    t.hidden = false; toastTimer = setTimeout(function () { t.hidden = true; }, opt.err ? 4500 : 4000);
  }

  // ---------- Buchen ----------
  function book(entry) {
    entry.id = nextId(); entry.ts = Date.now();
    var ns;
    try { ns = R.tryBook(log, entry, { minLimitCents: settings.minLimitCents }); } catch (e) { toast(e.message, { err: true }); return Promise.resolve(null); }
    return store.addEntry(entry).then(function () { log.push(entry); st = ns; return entry; },
      function () { toast('Speichern fehlgeschlagen!', { err: true }); return null; });
  }
  function bookMany(entries) {
    var opts = { minLimitCents: settings.minLimitCents }, ns;
    try {
      ns = R.replay(log, opts);
      entries.forEach(function (e) {
        e.id = ns.log.length ? ns.log[ns.log.length - 1].id + 1 : 1;
        e.ts = Date.now();
        R.applyEntry(ns, e, opts);
      });
    } catch (err) { toast(err.message, { err: true }); return Promise.resolve(null); }
    return store.addEntries(entries).then(function () { entries.forEach(function (e) { log.push(e); }); st = ns; return entries; },
      function () { toast('Speichern fehlgeschlagen!', { err: true }); return null; });
  }
  function centsInput(c) { return Math.floor(Math.abs(c) / 100) + ',' + ('0' + (Math.abs(c) % 100)).slice(-2); }
  // ---------- Beschreibung von Buchungen ----------
  function allocText(alloc) { return alloc.map(function (a) { return a.n + '× ' + R.fmt(a.cents); }).join(' + '); }
  function describe(e) {
    var inf = st.info[e.id], t = e.type, o = { t: '', s: '', a: '', c: '' };
    var who = e.personId ? pname(e.personId) : '';
    if (t === 'purchase') { o.t = 'Einkauf · ' + cans(e.n); o.s = 'Beleg ' + R.fmt(e.totalCents) + (e.includesPfand === false ? ' (ohne Pfand)' : ' inkl. Pfand') + ' · netto ' + R.fmt(R.netTotal(e.n, e.totalCents, e.includesPfand !== false)) + ' · Datum ' + dateStr(e.date || e.ts); o.a = R.fmt(-e.totalCents); }
    else if (t === 'sale') { o.t = who + ' · ' + cans(e.n); o.s = allocText(inf.alloc) + ' + ' + R.fmt(e.n * R.PFAND) + ' Pfand'; o.a = R.fmt(inf.amountCents); o.c = 'neg'; }
    else if (t === 'pfand' || t === 'fremdpfand') {
      o.t = who + ' · ' + (t === 'fremdpfand' ? 'Fremdpfand' : 'Pfand zurück') + ' · ' + pfandBits(inf.dosen, inf.flaschen);
      o.s = (e.batchId ? 'Sammelbuchung' : '') + (t === 'fremdpfand' ? (e.batchId ? ' · ' : '') + 'zählt als Flaschen im Pfand-Lager' : '');
      o.a = '+' + R.fmt(inf.amountCents); o.c = 'pos';
    }
    else if (t === 'pfand_abgegeben') {
      o.t = 'Pfand abgegeben · ' + pfandBits(inf.dosen, inf.flaschen);
      o.s = 'an den Laden, keiner Person zugeordnet';
      o.a = '+' + R.fmt(inf.amountCents); o.c = 'pos';
    }
    else if (t === 'pfand_anon') {
      o.t = 'Pfand zurück · Ohne Konto · ' + pfandBits(inf.dosen, inf.flaschen);
      o.s = (e.batchId ? 'Sammelbuchung · ' : '') + 'niemandem gutgeschrieben, nur Pfand-Lager';
      o.a = '+' + R.fmt(inf.amountCents); o.c = 'pos';
    }
    else if (t === 'barverkauf') {
      var gain = inf.gainCents || 0;
      o.t = 'Barverkauf · ' + cans(e.n);
      o.s = (e.note ? e.note + ' · ' : '') + 'Soll ' + R.fmt(inf.listCents) + (gain ? ' · ' + (gain > 0 ? 'Gewinn ' : 'Verlust ') + R.fmt(Math.abs(gain)) : '');
      o.a = '+' + R.fmt(inf.amountCents); o.c = 'pos';
    }
    else if (t === 'topup') { o.t = who + ' · Aufgeladen (' + (e.method || '?') + ')'; o.a = '+' + R.fmt(e.amountCents); o.c = 'pos'; }
    else if (t === 'schwund') { o.t = 'Schwund · ' + cans(e.n); o.s = (e.note ? e.note + ' · ' : '') + 'Verlust ' + R.fmt(-inf.amountCents) + ' (' + allocText(inf.alloc) + ')'; o.a = R.fmt(inf.amountCents); o.c = 'neg'; }
    else if (t === 'person_order') { o.t = 'Reihenfolge'; }
    else if (t === 'storno') {
      var tg = log.filter(function (x) { return x.id === e.targetId; })[0];
      o.t = 'Storno von #' + e.targetId; o.s = tg ? describe(tg).t : '';
      o.a = tg && inf.amountCents ? (inf.amountCents > 0 ? '+' : '') + R.fmt(inf.amountCents) : '';
      o.c = cls(inf.amountCents);
    }
    return o;
  }
  function entryHtml(e, canStorno) {
    var inf = st.info[e.id], d = describe(e), isVoid = inf.voided;
    return '<div class="item' + (isVoid ? ' void' : '') + '"><div class="l"><div class="t">' + esc(d.t) + (isVoid ? '<span class="badge">storniert</span>' : '') + '</div>' +
      '<div class="s">' + when(e.ts) + ' · #' + e.id + (d.s ? ' · ' + esc(d.s) : '') + '</div>' +
      (canStorno && !isVoid && e.type !== 'storno' ? '<button class="sbtn" data-act="storno" data-id="' + e.id + '">Stornieren</button>' : '') +
      '</div><div class="a ' + d.c + '">' + esc(d.a) + '</div></div>';
  }
  function visibleEntries(pid) {
    return log.filter(function (e) {
      if (e.type === 'person' || e.type === 'person_rename' || e.type === 'person_order') return false;
      if (e.type === 'storno') {
        var tg = log.filter(function (x) { return x.id === e.targetId; })[0];
        if (tg && tg.type === 'person_order') return false;
        if (!pid) return true;
        return tg && tg.personId === pid;
      }
      if (!pid) return true;
      return e.personId === pid;
    }).reverse();
  }

  // ---------- Views ----------
  function setTop(title, back) {
    $('#top').innerHTML = (back ? '<button class="back" data-act="back" aria-label="Zurück">‹</button>' : '') + '<h1>' + title + '</h1>';
  }
  function route() { var h = location.hash.replace(/^#\/?/, '').split('/'); return { name: h[0] || 'home', arg: h[1] }; }
  function go(h) { location.hash = h; }

  function stockChip() {
    var s = R.stock(st), np = R.nextPriceCents(st);
    if (!s) return '<div class="chip warn"><b>Lager leer</b><span>Neue besorgen!</span></div>';
    return '<div class="chip"><span>Lager: <b>' + cans(s) + '</b></span><span class="mut">nächste Dose ' + R.fmt(np) + '</span></div>';
  }
  function pfandChip() {
    var L = R.pfandLager(st);
    return '<a class="chip" href="#/stock"><span>Pfand-Lager: <b>' + cans(L.dosen) + ' · ' + bottles(L.flaschen) + '</b></span><span class="mut">' + R.fmt(L.totalCents) + '</span></a>';
  }
  function viewHome() {
    setTop('Red<span>bull</span> Watcher');
    var list = people(), q = (ui.query || '').trim().toLowerCase();
    var h = stockChip() + pfandChip();
    h += '<div class="row homeacts"><button type="button" class="big-btn" data-act="sheet" data-k="bar">Barverkauf</button><button type="button" class="big-btn sec" data-act="go" data-h="sammel">Pfand zurück</button></div>';
    if (list.length > 8) h += '<input type="search" id="pfind" placeholder="Name suchen" autocomplete="off" enterkeyhint="search" value="' + esc(ui.query || '') + '">';
    h += '<div class="grid">';
    list.forEach(function (p) {
      if (q && p.name.toLowerCase().indexOf(q) < 0) return;
      h += '<button class="pbtn nam" data-act="person" data-id="' + p.id + '"><span class="nm">' + esc(p.name) + '</span></button>';
    });
    if (q && h.indexOf('data-act="person"') < 0) h += '<div class="empty">Niemand mit diesem Namen</div>';
    h += '<button class="pbtn add" data-act="newperson">＋ Person</button></div>';
    return h;
  }
  function isOwner(pid) { return R.ownerId(st) === pid; }
  function buyInfo(pid, qty) {
    var s = R.stock(st), b = st.balances[pid] || 0, own = isOwner(pid);
    if (!s) return { label: 'Lager leer', dis: true, warn: 'Warten, bis wieder Dosen im Lager sind.' };
    if (qty > s) return { label: 'Nur ' + cans(s) + ' im Lager', dis: true, warn: '' };
    var q = R.quote(st, qty), warn = '';
    if (!own && b - q.totalCents < 0) warn = 'Guthaben reicht nicht – danach ' + R.fmt(b - q.totalCents);
    if (!own && settings.minLimitCents != null && b - q.totalCents < -settings.minLimitCents) return { label: 'Minus-Limit erreicht', dis: true, warn: 'Limit −' + R.fmt(settings.minLimitCents).replace('−', '') };
    return { label: cans(qty) + ' holen · ' + R.fmt(q.totalCents), dis: false, warn: warn };
  }
  function viewPerson(pid) {
    var p = R.personById(st, pid); if (!p) { go('home'); return ''; }
    setTop(esc(p.name), true);
    var own = isOwner(pid), b = st.balances[pid] || 0, n = R.purchasable(st, b), s = R.stock(st), S = R.personStats(st, pid);
    ui.qty = Math.max(1, Math.min(ui.qty || 1, Math.max(s, 1)));
    var bi = buyInfo(pid, ui.qty);
    var h;
    if (own) {
      h = '<div class="hero"><div class="sm">Dosen getrunken</div><div class="big" id="drunk">' + S.cans + '</div><div class="sm">7 Tage <b>' + S.cans7 + '</b> · 30 Tage <b>' + S.cans30 + '</b>' + (s ? ' · Lager ' + s : ' · Lager leer') + '</div></div>';
    } else {
      h = '<div class="hero"><div class="sm">Guthaben</div><div class="big ' + cls(b) + '" id="bal">' + R.fmt(b) + '</div><div class="sm">kann noch <b>' + cans(n) + '</b> kaufen' + (s ? ' (Lager: ' + s + ')' : ' · Lager leer') + '</div></div>';
    }
    h += '<div class="stepper"><button data-act="step" data-d="-1" aria-label="weniger">−</button><input id="qty" type="number" inputmode="numeric" min="1" value="' + ui.qty + '"><button data-act="step" data-d="1" aria-label="mehr">+</button></div>';
    h += '<button class="big-btn" id="buy" data-act="buy" data-id="' + pid + '"' + (bi.dis ? ' disabled' : '') + '>' + esc(bi.label) + '</button><div class="warn-t" id="buywarn">' + esc(bi.warn) + '</div>';
    h += own
      ? '<button class="big-btn sec" data-act="sheet" data-k="pfand" data-id="' + pid + '">♻ Pfand zurück</button>'
      : '<div class="row"><button class="big-btn sec" data-act="sheet" data-k="pfand" data-id="' + pid + '">♻ Pfand zurück</button><button class="big-btn yel" data-act="sheet" data-k="topup" data-id="' + pid + '">＋ Aufladen</button></div>';
    if (own) {
      h += '<div class="card"><h3>Ausgegeben</h3>' + kv('Ausgegeben', R.fmt(S.ausgegebenCents)) + kv('Dosenpreis', R.fmt(S.doseNetCents)) + kv('Pfand bezahlt', R.fmt(S.pfandPaidCents)) + kv('Pfand zurück', R.fmt(S.pfandBackCents)) + '</div>';
      h += '<div class="card"><h3>Dosen</h3>' + kv('Gesamt', S.cans) + kv('Letzte 7 Tage', S.cans7) + kv('Letzte 30 Tage', S.cans30) + kv('Pfand zurück (Dosen)', S.pfandBack) + kv('Pfand zurück (Flaschen)', S.flaschen) + '</div>';
    } else {
      h += '<div class="card"><h3>Statistik</h3>' + kv('Dosen gesamt', S.cans) + kv('Letzte 7 Tage', S.cans7) + kv('Letzte 30 Tage', S.cans30) + kv('Bezahlt (inkl. Pfand)', R.fmt(S.spentCents)) +
        kv('Pfand offen (Dosen)', S.pfandOpen) + kv('Pfand zurück (Dosen)', S.pfandBack) + kv('Pfand zurück (Flaschen)', S.flaschen) + kv('Aufgeladen gesamt', R.fmt(S.topupCents)) + '</div>';
    }
    var es = visibleEntries(pid).slice(0, 8);
    h += '<div class="card" style="background:none;padding:0"><h3 style="padding:0 4px">Letzte Buchungen</h3>' + (es.length ? es.map(function (e) { return entryHtml(e, true); }).join('') : '<div class="empty">Noch nichts gebucht</div>') + '</div>';
    h += '<button class="sbtn" data-act="sheet" data-k="rename" data-id="' + pid + '">Name ändern</button>';
    return h;
  }
  function kv(k, v) { return '<div class="kv"><span>' + k + '</span><b>' + v + '</b></div>'; }
  function viewHistory() {
    setTop('Verlauf');
    var pid = ui.filter === 'all' ? null : parseInt(ui.filter, 10);
    var h = '<select data-change="filter"><option value="all">Alle Personen</option>' + people().map(function (p) { return '<option value="' + p.id + '"' + (p.id === pid ? ' selected' : '') + '>' + esc(p.name) + '</option>'; }).join('') + '</select>';
    var es = visibleEntries(pid);
    h += es.slice(0, ui.histMax).map(function (e) { return entryHtml(e, true); }).join('') || '<div class="empty">Keine Buchungen</div>';
    if (es.length > ui.histMax) h += '<button class="big-btn sec" data-act="more">Mehr anzeigen (' + (es.length - ui.histMax) + ')</button>';
    return h;
  }
  function viewStock() {
    setTop('Lager');
    var s = R.stock(st), k = R.kasse(st);
    var L = R.pfandLager(st);
    var h = '<div class="hero"><div class="sm">Im Lager</div><div class="big">' + cans(s) + '</div><div class="sm">Wert (Einkaufspreis) ' + R.fmt(k.stockValueCents) + '</div></div>';
    h += '<div class="card"><h3>Pfand-Lager</h3>' + kv('Dosen', cans(L.dosen) + ' = ' + R.fmt(L.dosenCents)) + kv('Flaschen', bottles(L.flaschen) + ' = ' + R.fmt(L.flaschenCents)) + kv('Gesamt', R.fmt(L.totalCents)) + '</div>';
    h += '<button class="big-btn sec" data-act="sheet" data-k="pfandabgabe">Pfand abgegeben</button>';
    h += '<div class="row"><button class="big-btn" data-act="sheet" data-k="purchase">＋ Einkauf</button><button class="big-btn sec" data-act="sheet" data-k="schwund">Schwund</button></div>';
    h += '<div class="card" style="background:none;padding:0"><h3 style="padding:0 4px">Einkäufe (FIFO: oben wird zuerst verkauft)</h3>';
    var bs = st.batches.slice().reverse(), act = st.batches.filter(function (b) { return b.rem > 0; });
    h += (act.length ? act : []).map(batchHtml).join('') || '<div class="empty">Kein Bestand</div>';
    var done = bs.filter(function (b) { return b.rem === 0; }).slice(0, 5);
    if (done.length) h += '<h3 style="padding:0 4px;margin-top:16px">Aufgebraucht</h3>' + done.map(batchHtml).join('');
    return h + '</div>';
  }
  function batchHtml(b) {
    var prices = b.tiers.map(function (t) { return R.fmt(t.cents); }).filter(function (x, i, a) { return a.indexOf(x) === i; }).join(' / ');
    return '<div class="item"><div class="l"><div class="t">' + dateStr(b.date) + ' · ' + b.rem + ' von ' + b.n + ' Dosen</div><div class="s">netto ' + prices + ' pro Dose · Beleg ' + R.fmt(b.totalCents) + ' · #' + b.id + '</div></div></div>';
  }
  function viewKasse() {
    setTop('Kasse');
    var k = R.kasse(st);
    var owner = R.personById(st, k.ownerId);
    var h = '<div class="card"><h3>Übersicht</h3>' + kv('Ausgaben Einkäufe (Beleg)', R.fmt(k.purchaseCents)) + kv('Guthaben der Personen', '<span class="pos">' + R.fmt(k.guthabenCents) + '</span>') +
      kv('Offene Schulden<br><span class="small">andere Personen, ohne ' + esc(owner ? owner.name : 'Ich') + '</span>', '<span class="neg">' + R.fmt(-k.schuldenCents) + '</span>') +
      kv('Eigenverbrauch<br><span class="small">' + esc(owner ? owner.name : '') + ' · Dosenpreis + Pfand − Pfand zurück</span>', R.fmt(k.eigenverbrauchCents)) +
      kv('Barverkauf<br><span class="small">Bargeld, ohne Personenkonto</span>', R.fmt(k.barCashCents)) +
      kv('Gewinn/Verlust Barverkauf<br><span class="small">Bargeld minus Einkaufspreis und Pfand</span>', '<span class="' + cls(k.barGainCents) + '">' + R.fmt(k.barGainCents) + '</span>') +
      kv('Pfand offen<br><span class="small">verkaufte Dosen minus zurückgebrachte Dosen</span>', cans(k.pfandOpenCans) + ' = ' + R.fmt(k.pfandOpenCents)) +
      kv('Pfand-Lager', cans(k.pfandLagerDosen) + ' + ' + bottles(k.pfandLagerFlaschen) + ' = ' + R.fmt(k.pfandLagerCents)) +
      kv('Pfand vom Laden erhalten', R.fmt(k.pfandReceivedCents) + '<br><span class="small">' + pfandBits(k.pfandAbgegebenDosen, k.pfandAbgegebenFlaschen) + ' abgegeben</span>') +
      kv('Verlust durch Schwund', cans(k.lossCans) + ' = ' + R.fmt(k.lossCents)) + kv('Lager', cans(k.stock) + ' = ' + R.fmt(k.stockValueCents)) + '</div>';
    h += '<div class="card"><h3>Verbrauch pro Person</h3>' + people().map(function (p) {
      var S = R.personStats(st, p.id), b = st.balances[p.id] || 0, own = p.id === k.ownerId;
      var figure = own ? R.fmt(S.ausgegebenCents) : '<span class="' + cls(b) + '">' + R.fmt(b) + '</span>';
      return '<div class="kv"><span>' + esc(p.name) + '<br><span class="small">' + cans(S.cans) + ' gesamt · ' + S.cans30 + ' in 30 Tagen' + (own ? ' · Eigenverbrauch' : '') + '</span></span><b>' + figure + '</b></div>';
    }).join('') + '</div>';
    return h;
  }
  function sammelCount(id) { return ui.sammel[id] || { d: 0, f: 0 }; }
  function pfandRow(id, name) {
    var c = sammelCount(id);
    return '<div class="card pfandrow"><h3>' + esc(name) + '</h3><label class="f">Dosen</label>' + stepper(c.d, 'd-' + id, 0) + '<label class="f">Flaschen</label>' + stepper(c.f, 'f-' + id, 0) + '</div>';
  }
  function updateSammelSum() {
    var d = 0, f = 0;
    Object.keys(ui.sammel).forEach(function (k) { d += ui.sammel[k].d || 0; f += ui.sammel[k].f || 0; });
    var el = $('#sammelsum'); if (el) el.textContent = cans(d) + ' · ' + bottles(f) + ' · ' + R.fmt((d + f) * R.PFAND);
    var btn = $('#sammelgo'); if (btn) btn.disabled = d + f <= 0;
  }
  function viewSammel() {
    setTop('Pfand zurück', true);
    var list = people(), q = (ui.sammelQuery || '').trim().toLowerCase();
    var h = '<div class="small">Mehrere Leute auf einmal. Leere Zeilen bleiben ungebucht. Ohne Konto füllt nur das Pfand-Lager.</div>';
    if (list.length > 8) h += '<input type="search" id="sfind" placeholder="Name suchen" autocomplete="off" enterkeyhint="search" value="' + esc(ui.sammelQuery || '') + '">';
    list.forEach(function (p) {
      if (q && p.name.toLowerCase().indexOf(q) < 0) return;
      h += pfandRow(p.id, p.name);
    });
    h += pfandRow('anon', 'Ohne Konto / Unbekannt');
    h += '<div class="dock"><div class="mut" id="sammelsum"></div><button type="button" class="big-btn" id="sammelgo" data-act="sammelbook">Buchen</button></div>';
    return h;
  }
  function viewPersonen() {
    setTop('Personen', true);
    var list = people();
    var h = '<div class="small" style="margin-bottom:10px">Nur Namen. Guthaben siehst du erst nach dem Antippen einer Person.</div>';
    h += '<button class="big-btn sec" data-act="reorder">' + (ui.orderEdit ? 'Fertig' : 'Reihenfolge bearbeiten') + '</button>';
    if (!ui.orderEdit) {
      h += list.map(function (p) { return '<div class="orow"><span class="nm">' + esc(p.name) + '</span></div>'; }).join('');
      h += '<button class="big-btn" data-act="newperson">＋ Person</button>';
      return h;
    }
    h += '<div class="small">Pfeile oder am Griff ziehen. Die Reihenfolge wird gespeichert und mit dem Backup exportiert.</div><div id="orderlist">';
    list.forEach(function (p, i) {
      h += '<div class="orow" data-id="' + p.id + '"><button type="button" class="drag" aria-label="Ziehen">☰</button><span class="nm">' + esc(p.name) + '</span>' +
        '<button type="button" data-act="move" data-d="-1" data-id="' + p.id + '"' + (i === 0 ? ' disabled' : '') + ' aria-label="nach oben">↑</button>' +
        '<button type="button" data-act="move" data-d="1" data-id="' + p.id + '"' + (i === list.length - 1 ? ' disabled' : '') + ' aria-label="nach unten">↓</button></div>';
    });
    return h + '</div>';
  }
  function viewMore() {
    setTop('Mehr');
    var lb = settings.lastBackup ? new Date(settings.lastBackup).toLocaleString('de-AT') : 'noch nie';
    var h = '<div class="card"><h3>Personen</h3><div class="small">Namen sortieren. Guthaben steht auf diesem Bildschirm nicht.</div><button class="big-btn sec" style="min-height:60px" data-act="go" data-h="personen">Personen verwalten</button></div>';
    h += '<div class="card"><h3>Minus-Limit</h3><label class="f">Maximal erlaubtes Minus pro Person in € (leer = kein Limit)</label><input type="text" inputmode="decimal" id="limit" value="' +
      (settings.minLimitCents != null ? (settings.minLimitCents / 100).toFixed(2).replace('.', ',') : '') + '" placeholder="kein Limit"><button class="big-btn sec" style="min-height:56px" data-act="savelimit">Speichern</button></div>';
    h += '<div class="card"><h3>Backup</h3><div class="small">Letztes Backup: ' + lb + '. Die Daten liegen nur auf diesem Handy – regelmäßig sichern!</div>' +
      '<button class="big-btn yel" style="min-height:60px" data-act="export">Backup herunterladen</button>' +
      (navigator.canShare ? '<button class="big-btn sec" style="min-height:56px" data-act="share">Backup teilen…</button>' : '') +
      '<button class="big-btn sec" style="min-height:56px" data-act="import">Backup einspielen</button><input type="file" id="file" accept="application/json,.json" hidden></div>';
    h += '<div class="card"><h3>Info</h3><div class="small">Pfand 0,25 € je Dose oder Flasche. Zurückgebrachtes Pfand liegt im Pfand-Lager, bis es an den Laden abgegeben wird. Verkauf zum Einkaufspreis (FIFO) + Pfand. Buchungen werden nie gelöscht, nur storniert. ' + log.length + ' Einträge gespeichert.</div></div>';
    return h;
  }

  // ---------- Sheets ----------
  var sheetCtx = null;
  function stepper(val, id, min, max) {
    var mn = min == null ? 1 : min, mx = max == null ? '' : String(max);
    return '<div class="stepper"><button type="button" data-act="step" data-d="-1" aria-label="weniger">−</button><input id="' + (id || 'sq') + '" type="number" inputmode="numeric" min="' + mn + '"' + (mx !== '' ? ' max="' + mx + '"' : '') + ' value="' + val + '"><button type="button" data-act="step" data-d="1" aria-label="mehr">+</button></div>';
  }
  function openSheet(k, pid) {
    sheetCtx = { k: k, pid: pid }; var h = '', p = pid ? R.personById(st, pid) : null;
    if (k === 'bar') {
      ui.barEdited = false;
      var stockN = R.stock(st);
      h = '<h2>Barverkauf</h2>';
      if (!stockN) h += '<div class="warn-t">Lager leer</div><button type="button" class="big-btn" disabled>Buchen</button>';
      else {
        var sug0 = R.quote(st, 1).totalCents;
        h += '<div class="small">Ohne Konto. Lager: ' + cans(stockN) + '. Vorschlag ist der Einkaufspreis plus 0,25 € Pfand je Dose. Der Betrag lässt sich frei ändern.</div>' +
          '<label class="f">Dosen</label>' + stepper(1, 'barn', 1, stockN) +
          '<label class="f">Erhaltenes Bargeld in €</label><input type="text" inputmode="decimal" id="cash" value="' + centsInput(sug0) + '">' +
          '<label class="f">Name oder Notiz (optional)</label><input type="text" id="barnote" placeholder="z. B. Gast" autocomplete="off">' +
          '<div class="mut" id="barsum" style="text-align:center"></div><button type="button" class="big-btn" data-act="confirm">Buchen</button>';
      }
    } else if (k === 'pfand') {
      h = '<h2>Pfand zurück · ' + esc(p.name) + '</h2><div class="small">Dosen und Flaschen, je 0,25 €. Beides darf 0 sein, aber nicht beides zugleich. Ob das Pfand von hier stammt, ist egal.</div>' +
        '<label class="f">Dosen</label>' + stepper(0, 'dosen', 0) + '<label class="f">Flaschen</label>' + stepper(0, 'flaschen', 0) +
        '<div class="mut" style="text-align:center" id="sum">+0,00 €</div><button class="big-btn" data-act="confirm">Gutschreiben</button>';
    } else if (k === 'pfandabgabe') {
      var L = R.pfandLager(st);
      h = '<h2>Pfand abgegeben</h2><div class="small">Alles, was du zum Laden bringst. Zählt für niemanden persönlich und verringert das Pfand-Lager. Höchstens so viel, wie gerade drin liegt.</div>' +
        '<label class="f">Dosen</label>' + stepper(L.dosen, 'dosen', 0, L.dosen) + '<label class="f">Flaschen</label>' + stepper(L.flaschen, 'flaschen', 0, L.flaschen) +
        '<div class="mut" style="text-align:center" id="sum"></div><div class="warn-t" id="abwarn"></div><button class="big-btn" data-act="confirm">Abgeben</button>';
    } else if (k === 'topup') {
      h = '<h2>Aufladen · ' + esc(p.name) + '</h2><div class="quick">' + [5, 10, 20, 50].map(function (v) { return '<button data-act="quickamt" data-v="' + v + '">' + v + ' €</button>'; }).join('') + '</div>' +
        '<label class="f">Betrag in €</label><input type="text" inputmode="decimal" id="amt" placeholder="0,00"><label class="f">Wie bezahlt?</label>' +
        '<div class="seg"><label><input type="radio" name="m" value="Bar" checked><span>Bar</span></label><label><input type="radio" name="m" value="Überweisung"><span>Überweisung</span></label></div>' +
        '<button class="big-btn yel" data-act="confirm">Aufladen</button>';
    } else if (k === 'schwund') {
      h = '<h2>Schwund</h2><div class="small">Dosen aus dem Lager nehmen, niemand wird belastet (älteste zuerst).</div>' + stepper(1) + '<label class="f">Notiz (optional)</label><input type="text" id="note" placeholder="z. B. kaputt"><button class="big-btn" data-act="confirm">Ausbuchen</button>';
    } else if (k === 'purchase') {
      h = '<h2>Einkauf erfassen</h2><label class="f">Anzahl Dosen</label><input type="number" inputmode="numeric" id="pn" min="1" placeholder="z. B. 24"><label class="f">Gesamtbetrag auf dem Beleg in €</label><input type="text" inputmode="decimal" id="pt" placeholder="0,00">' +
        '<label class="chk"><input type="checkbox" id="pp" checked><span>Beleg enthält Pfand (0,25 € je Dose wird abgezogen)</span></label><label class="f">Datum</label><input type="date" id="pd" value="' + today() + '">' +
        '<div class="card" id="pprev">Anzahl und Betrag eingeben</div><button class="big-btn" data-act="confirm">Einkauf speichern</button>';
    } else if (k === 'newperson') {
      h = '<h2>Neue Person</h2><input type="text" id="nm" placeholder="Name" autocomplete="off"><button class="big-btn" data-act="confirm">Anlegen</button>';
    } else if (k === 'rename') {
      h = '<h2>Name ändern</h2><input type="text" id="nm" value="' + esc(p.name) + '"><button class="big-btn" data-act="confirm">Speichern</button>';
    }
    h += '<button class="big-btn sec" style="min-height:52px;font-size:16px" data-act="closesheet">Abbrechen</button>';
    var sh = $('#sheet'); sh.innerHTML = '<div class="in">' + h + '</div>'; sh.hidden = false;
    var f = sh.querySelector('#nm,#amt,#pn'); if (f) setTimeout(function () { f.focus(); }, 50);
    updateSheet();
  }
  function closeSheet() { $('#sheet').hidden = true; $('#sheet').innerHTML = ''; sheetCtx = null; }
  function updateSheet() {
    if (!sheetCtx) return;
    if (sheetCtx.k === 'bar' && $('#barn')) {
      var bn = parseInt($('#barn').value, 10) || 1, sug = null;
      try { sug = R.quote(st, bn).totalCents; } catch (err) { sug = null; }
      if (!ui.barEdited && sug != null && $('#cash')) $('#cash').value = centsInput(sug);
      var got = $('#cash') ? R.parseMoney($('#cash').value) : null, sum = $('#barsum');
      if (sum) {
        if (sug == null) sum.textContent = 'Nicht genug im Lager';
        else if (got == null) sum.textContent = 'Vorschlag ' + R.fmt(sug);
        else {
          var diff = got - sug;
          sum.textContent = 'Vorschlag ' + R.fmt(sug) + (diff === 0 ? '' : ' · ' + (diff > 0 ? 'Gewinn ' : 'Verlust ') + R.fmt(Math.abs(diff)));
        }
      }
    }
    if (sheetCtx.k === 'pfand' || sheetCtx.k === 'pfandabgabe') {
      var d = parseInt($('#dosen').value, 10), f = parseInt($('#flaschen').value, 10);
      if (!Number.isInteger(d) || d < 0) d = 0; if (!Number.isInteger(f) || f < 0) f = 0;
      var btn = $('#sheet [data-act=confirm]'), L = R.pfandLager(st), over = sheetCtx.k === 'pfandabgabe' && (d > L.dosen || f > L.flaschen), empty = d + f <= 0;
      $('#sum').textContent = (sheetCtx.k === 'pfand' ? '+' : '') + R.fmt((d + f) * R.PFAND);
      if (sheetCtx.k === 'pfandabgabe') $('#abwarn').textContent = over ? 'Mehr als im Pfand-Lager (' + cans(L.dosen) + ', ' + bottles(L.flaschen) + ')' : (empty ? 'Mindestens eine Dose oder Flasche' : '');
      if (btn) btn.disabled = over || empty;
    }
    if (sheetCtx.k === 'purchase') {
      var n2 = parseInt($('#pn').value, 10), t = R.parseMoney($('#pt').value), pf = $('#pp').checked, el = $('#pprev');
      if (!(n2 > 0) || t == null) { el.textContent = 'Anzahl und Betrag eingeben'; return; }
      var net = R.netTotal(n2, t, pf); if (net < 0) { el.innerHTML = '<span class="neg">Betrag kleiner als Pfand (' + R.fmt(n2 * R.PFAND) + ')</span>'; return; }
      var tr = R.batchTiers(n2, net), pr = tr.map(function (x) { return R.fmt(x.cents); }).join(' / ');
      el.innerHTML = 'Netto <b>' + R.fmt(net) + '</b> → je Dose <b>' + pr + '</b><br><span class="small">' + tr.map(function (x) { return x.orig + '× ' + R.fmt(x.cents); }).join(' + ') + ' = ' + R.fmt(net) + '<br>Verkauf je Dose: ' + tr.map(function (x) { return R.fmt(x.cents + R.PFAND); }).join(' / ') + '</span>';
    }
  }
  function confirmSheet() {
    var c = sheetCtx, e, p;
    if (!c) return;
    if (c.k === 'bar') {
      var bn2 = parseInt($('#barn').value, 10), cash = R.parseMoney($('#cash').value), note = $('#barnote').value.trim();
      if (!(bn2 > 0) || cash == null) return toast('Anzahl und Betrag eingeben', { err: true });
      e = { type: 'barverkauf', n: bn2, cashCents: cash };
      if (note) e.note = note;
    } else if (c.k === 'pfand' || c.k === 'pfandabgabe') {
      var dosen = parseInt($('#dosen').value, 10), flaschen = parseInt($('#flaschen').value, 10);
      if (!Number.isInteger(dosen) || !Number.isInteger(flaschen)) return toast('Bitte ganze Zahlen eingeben', { err: true });
      e = c.k === 'pfand' ? { type: 'pfand', personId: c.pid, dosen: dosen, flaschen: flaschen } : { type: 'pfand_abgegeben', dosen: dosen, flaschen: flaschen };
    } else if (c.k === 'topup') {
      var a = R.parseMoney($('#amt').value); if (!a) return toast('Bitte gültigen Betrag eingeben', { err: true });
      e = { type: 'topup', personId: c.pid, amountCents: a, method: document.querySelector('input[name=m]:checked').value };
    } else if (c.k === 'schwund') e = { type: 'schwund', n: parseInt($('#sq').value, 10), note: $('#note').value.trim() };
    else if (c.k === 'purchase') {
      var t = R.parseMoney($('#pt').value), n = parseInt($('#pn').value, 10);
      if (!(n > 0) || t == null) return toast('Anzahl und Betrag eingeben', { err: true });
      e = { type: 'purchase', n: n, totalCents: t, includesPfand: $('#pp').checked, date: $('#pd').value || today() };
    } else if (c.k === 'newperson') {
      var nm = $('#nm').value.trim(); if (!nm) return toast('Name eingeben', { err: true });
      if (st.persons.some(function (x) { return x.name.toLowerCase() === nm.toLowerCase(); })) return toast('Name gibt es schon', { err: true });
      e = { type: 'person', name: nm };
    } else if (c.k === 'rename') e = { type: 'person_rename', personId: c.pid, name: $('#nm').value.trim() };
    book(e).then(function (en) {
      if (!en) return; closeSheet();
      if (en.personId && (en.type === 'pfand' || en.type === 'fremdpfand' || en.type === 'topup')) {
        toast(describe(en).t, { undo: en.id }); go('home');
      } else if (en.type === 'pfand_abgegeben') toast('Pfand abgegeben · ' + R.fmt(st.info[en.id].amountCents) + ' vom Laden', { undo: en.id });
      else if (en.type === 'barverkauf') toast('Barverkauf · ' + cans(en.n) + ' · ' + R.fmt(en.cashCents), { undo: en.id });
      else if (en.type === 'purchase') toast('Einkauf gespeichert', { undo: en.id });
      else if (en.type === 'schwund') toast('Schwund gebucht', { undo: en.id });
      else if (en.type === 'person') toast(en.name + ' angelegt');
      render();
    });
  }

  // ---------- Render ----------
  function render() {
    var r = route(), h;
    if (r.name === 'person') h = viewPerson(parseInt(r.arg, 10));
    else if (r.name === 'history') h = viewHistory();
    else if (r.name === 'stock') h = viewStock();
    else if (r.name === 'kasse') h = viewKasse();
    else if (r.name === 'sammel') h = viewSammel();
    else if (r.name === 'personen') h = viewPersonen();
    else if (r.name === 'more') h = viewMore();
    else h = viewHome();
    $('#app').innerHTML = h;
    if (r.name === 'sammel') updateSammelSum();
    var cur = r.name === 'person' || r.name === 'sammel' ? 'home' : (r.name === 'personen' ? 'more' : r.name);
    $('#nav').innerHTML = [['home', '🏠', 'Start'], ['history', '📜', 'Verlauf'], ['stock', '📦', 'Lager'], ['kasse', '💶', 'Kasse'], ['more', '⚙', 'Mehr']].map(function (x) {
      return '<a href="#/' + x[0] + '"' + (cur === x[0] ? ' class="on"' : '') + '><b>' + x[1] + '</b>' + x[2] + '</a>';
    }).join('');
  }
  function updateBuy() {
    var pid = parseInt(route().arg, 10), q = parseInt($('#qty').value, 10);
    if (!(q > 0)) q = 1; ui.qty = q; var bi = buyInfo(pid, q), b = $('#buy');
    b.textContent = bi.label; b.disabled = bi.dis; $('#buywarn').textContent = bi.warn;
  }
  function download(name, text, type) {
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: type })); a.download = name;
    document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  function backupJson() { return JSON.stringify({ app: 'redbull-watcher', version: 1, exportedAt: new Date().toISOString(), settings: { minLimitCents: settings.minLimitCents }, log: log }, null, 1); }
  function markBackup() { settings.lastBackup = Date.now(); store.saveSettings(); }
  function fname() { return 'redbull-watcher-backup-' + today() + '.json'; }

  function doImport(text) {
    var d; try { d = JSON.parse(text); } catch (e) { return toast('Datei ist kein gültiges JSON', { err: true }); }
    if (!d || d.app !== 'redbull-watcher' || !Array.isArray(d.log)) return toast('Das ist kein Redbull-Watcher-Backup', { err: true });
    var ns; try { ns = R.replay(d.log); } catch (e) { return toast('Backup fehlerhaft: ' + e.message, { err: true }); }
    if (!confirm('Backup einspielen? Alle aktuellen Daten (' + log.length + ' Einträge) werden ersetzt durch ' + d.log.length + ' Einträge.')) return;
    store.replaceAll(d.log).then(function () {
      log = d.log; st = ns; settings.minLimitCents = d.settings && d.settings.minLimitCents != null ? d.settings.minLimitCents : null; return store.saveSettings();
    }).then(function () { toast('Backup eingespielt'); go('home'); render(); });
  }

  // ---------- Events ----------
  document.addEventListener('click', function (ev) {
    var el = ev.target.closest('[data-act]'); if (!el) return;
    var act = el.dataset.act, id = parseInt(el.dataset.id, 10);
    switch (act) {
      case 'person': ui.qty = 1; go('person/' + id); break;
      case 'back': go(route().name === 'personen' ? 'more' : 'home'); break;
      case 'go': go(el.dataset.h); break;
      case 'reorder': ui.orderEdit = !ui.orderEdit; render(); break;
      case 'move': movePerson(id, parseInt(el.dataset.d, 10)); break;
      case 'newperson': openSheet('newperson'); break;
      case 'sheet': openSheet(el.dataset.k, id || undefined); break;
      case 'closesheet': closeSheet(); break;
      case 'confirm': confirmSheet(); break;
      case 'step': var inp = el.parentNode.querySelector('input'), min = inp.min === '' ? 0 : parseInt(inp.min, 10);
        var v = (parseInt(inp.value, 10) || 0) + parseInt(el.dataset.d, 10);
        if (inp.max !== '') v = Math.min(parseInt(inp.max, 10), v);
        inp.value = Math.max(isNaN(min) ? 0 : min, v); inp.dispatchEvent(new Event('input', { bubbles: true })); break;
      case 'quickamt': $('#amt').value = el.dataset.v; break;
      case 'buy':
        var q = parseInt($('#qty').value, 10) || 1;
        book({ type: 'sale', personId: id, n: q }).then(function (en) {
          if (!en) return render();
          ui.qty = 1;
          toast(pname(id) + ': ' + cans(q), { undo: en.id }); go('home'); render();
        }); break;
      case 'undo': $('#toast').hidden = true; clearTimeout(toastTimer);
        if (el.dataset.batch) {
          var bid = Number(el.dataset.batch);
          var stos = log.filter(function (x) { return x.batchId === bid && x.type !== 'storno' && st.info[x.id] && !st.info[x.id].voided; }).reverse().map(function (x) { return { type: 'storno', targetId: x.id }; });
          bookMany(stos).then(function (made) { if (made) toast('Rückgängig gemacht'); render(); });
        } else book({ type: 'storno', targetId: id }).then(function (en) { if (en) toast('Rückgängig gemacht'); render(); });
        break;
      case 'sammelbook':
        var batchId = Date.now(), rows = [];
        people().forEach(function (p) {
          var c = sammelCount(p.id);
          if ((c.d || 0) + (c.f || 0) > 0) rows.push({ type: 'pfand', personId: p.id, dosen: c.d || 0, flaschen: c.f || 0, batchId: batchId });
        });
        var anonC = sammelCount('anon');
        if ((anonC.d || 0) + (anonC.f || 0) > 0) rows.push({ type: 'pfand_anon', dosen: anonC.d || 0, flaschen: anonC.f || 0, batchId: batchId });
        if (!rows.length) return toast('Nichts ausgewählt', { err: true });
        bookMany(rows).then(function (made) {
          if (!made) return;
          var sd = 0, sf = 0;
          made.forEach(function (en) { sd += en.dosen || 0; sf += en.flaschen || 0; });
          ui.sammel = {}; ui.sammelQuery = '';
          toast('Pfand zurück · ' + pfandBits(sd, sf), { undoBatch: batchId });
          go('home'); render();
        });
        break;
      case 'storno':
        if (confirm('Buchung #' + id + ' wirklich stornieren?\n' + describe(log.filter(function (x) { return x.id === id; })[0]).t))
          book({ type: 'storno', targetId: id }).then(function (en) { if (en) toast('Storniert'); render(); });
        break;
      case 'more': ui.histMax += 100; render(); break;
      case 'savelimit':
        var raw = $('#limit').value.trim(), lim = raw === '' ? null : R.parseMoney(raw);
        if (raw !== '' && lim == null) return toast('Ungültiger Betrag', { err: true });
        settings.minLimitCents = lim; store.saveSettings().then(function () { toast(lim == null ? 'Kein Minus-Limit' : 'Limit −' + R.fmt(lim).replace('−', '')); }); break;
      case 'export': download(fname(), backupJson(), 'application/json'); markBackup(); toast('Backup heruntergeladen'); setTimeout(render, 50); break;
      case 'share':
        var file = new File([backupJson()], fname(), { type: 'application/json' });
        if (navigator.canShare({ files: [file] })) navigator.share({ files: [file], title: 'Redbull Watcher Backup' }).then(function () { markBackup(); render(); }).catch(function () { });
        else toast('Teilen nicht möglich – bitte herunterladen', { err: true }); break;
      case 'import': $('#file').click(); break;
    }
  });
  function movePerson(id, dir) {
    var ids = people().map(function (p) { return p.id; });
    var i = ids.indexOf(id), j = i + dir;
    if (i < 0 || j < 0 || j >= ids.length) return;
    var tmp = ids[i]; ids[i] = ids[j]; ids[j] = tmp;
    saveOrder(ids);
  }
  document.addEventListener('input', function (ev) {
    if (ev.target.id === 'cash') ui.barEdited = true;
    var sm = /^([df])-(.+)$/.exec(ev.target.id || '');
    if (sm && route().name === 'sammel') {
      ui.sammel[sm[2]] = ui.sammel[sm[2]] || { d: 0, f: 0 };
      ui.sammel[sm[2]][sm[1]] = Math.max(0, parseInt(ev.target.value, 10) || 0);
      updateSammelSum();
    }
    if (ev.target.id === 'sfind') {
      ui.sammelQuery = ev.target.value;
      var sp = ev.target.selectionStart;
      render();
      var sf = $('#sfind');
      if (sf) { sf.focus(); try { sf.setSelectionRange(sp, sp); } catch (e2) { } }
    } else if (ev.target.id === 'pfind') {
      ui.query = ev.target.value;
      var pos = ev.target.selectionStart;
      render();
      var el = $('#pfind');
      if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch (e) { } }
    } else if (ev.target.id === 'qty') updateBuy();
    else if (sheetCtx) updateSheet();
  });
  document.addEventListener('change', function (ev) {
    if (ev.target.id === 'file' && ev.target.files[0]) { var f = ev.target.files[0], rd = new FileReader(); rd.onload = function () { doImport(rd.result); }; rd.readAsText(f); }
    else if (ev.target.dataset.change === 'filter') { ui.filter = ev.target.value; ui.histMax = 100; render(); }
    else if (sheetCtx) updateSheet();
  });
  $('#sheet').addEventListener('click', function (ev) { if (ev.target.id === 'sheet') closeSheet(); });
  var drag = null;
  function dragOver(y) {
    var row = drag.row, prev = row.previousElementSibling, next = row.nextElementSibling;
    if (prev && prev.classList.contains('orow')) {
      var b = prev.getBoundingClientRect();
      if (y < b.top + b.height * 0.5) { row.parentNode.insertBefore(row, prev); return; }
    }
    if (next && next.classList.contains('orow')) {
      var b2 = next.getBoundingClientRect();
      if (y > b2.top + b2.height * 0.5) row.parentNode.insertBefore(next, row);
    }
  }
  function endDrag(ev) {
    if (!drag || (ev && ev.pointerId != null && ev.pointerId !== drag.pointerId)) return;
    var list = drag.row.parentNode;
    drag.row.classList.remove('dragging');
    drag = null;
    if (!list) return;
    var ids = [].map.call(list.querySelectorAll('.orow'), function (r) { return parseInt(r.dataset.id, 10); });
    saveOrder(ids);
  }
  document.addEventListener('pointerdown', function (ev) {
    var handle = ev.target.closest('.drag');
    if (!handle) return;
    var row = handle.closest('.orow');
    if (!row) return;
    drag = { pointerId: ev.pointerId, row: row };
    row.classList.add('dragging');
    if (handle.setPointerCapture) handle.setPointerCapture(ev.pointerId);
    ev.preventDefault();
  }, { passive: false });
  document.addEventListener('pointermove', function (ev) {
    if (!drag || ev.pointerId !== drag.pointerId) return;
    ev.preventDefault();
    dragOver(ev.clientY);
  }, { passive: false });
  document.addEventListener('pointerup', endDrag);
  document.addEventListener('pointercancel', endDrag);
  window.addEventListener('hashchange', function () {
    if (route().name !== 'personen') ui.orderEdit = false;
    if (route().name !== 'sammel') { ui.sammel = {}; ui.sammelQuery = ''; }
    closeSheet(); render(); window.scrollTo(0, 0);
  });

  // ---------- Start ----------
  store.init().then(store.load).then(function (d) {
    log = d.log; Object.keys(d.settings).forEach(function (k) { settings[k] = d.settings[k]; });
    if (!log.length) { var me = { id: 1, ts: Date.now(), type: 'person', name: 'Ich' }; return store.addEntry(me).then(function () { log.push(me); }); }
  }).then(function () {
    try { st = R.replay(log); } catch (e) { document.body.insertAdjacentHTML('afterbegin', '<p style="padding:20px;color:#ff5c6c">Datenfehler im Log: ' + esc(e.message) + '. Bitte Backup einspielen.</p>'); st = R.createState(); }
    render();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  });
  if ('serviceWorker' in navigator) window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () { }); });
})();
