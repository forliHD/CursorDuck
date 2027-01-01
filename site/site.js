/* Cursor Duck website — (c) 2026 Lucas Reiser (forliHD). All rights reserved. See LICENSE. */
/* The page runs the real extension engine: the duck that follows the visitor is
 * the shipped code, not a video. Everything else here is glue: language toggle,
 * store detection, the trick bar, the try-it buttons on the feature cards, the
 * model gallery, the changelog, the folds that keep the page short on a phone
 * and a tiny procedural beat that the media-dance feature can react to. */
(function () {
  'use strict';

  var doc = document;
  var DATA = window.CD_DATA || {};
  var META = DATA.meta || {};
  var NAMES = DATA.names || { en: {}, de: {} };
  var DE = DATA.de || { dom: {}, js: {} };

  var STORES = {
    chrome: 'https://chromewebstore.google.com/detail/hohfcnokdpmjggmicebcjalgjcfpfblg',
    firefox: 'https://addons.mozilla.org/firefox/addon/cursor-duck/',
    edge: 'https://microsoftedge.microsoft.com/addons/detail/cursor-duck/bflhnhaiomokfncloblfonafkeomfabj'
  };

  // English strings used from JavaScript; the German ones live in site/de.json ("js")
  var STR_EN = {
    addTo: 'Add to {browser}',
    storeChrome: 'Chrome Web Store',
    storeFirefox: 'Firefox Add-ons',
    storeEdge: 'Edge Add-ons',
    chrome: 'Chrome',
    firefox: 'Firefox',
    edge: 'Edge',
    safariNote: 'Safari isn’t supported yet. Chrome, Firefox and Edge are.',
    otherNote: 'Chromium browsers like Brave, Opera and Vivaldi use the Chrome Web Store.',
    nowSwimming: 'Swimming right now:',
    moreTricks: 'More tricks',
    fewerTricks: 'Fewer tricks',
    moreDucks: 'Show all {n} ducks',
    fewerDucks: 'Show fewer ducks',
    moreIdeas: 'Show all {n} ideas',
    fewerIdeas: 'Show fewer ideas',
    olderReleases: 'Earlier versions ({n})',
    heroHintTouch: 'Psst, she’s already here. Tap anywhere and she comes over.',
    roamStop: '🏊 Follow me again',
    edgeStop: '🪟 Back to the middle',
    diveBack: '🫧 Come back up',
    wearing: 'Wearing: {what}',
    giftNew: '✨ New in your collection: {what}',
    giftAgain: '🎁 Another one: {what}',
    giftUnknown: 'Not found yet',
    focusAway: '🙈 She has stepped aside. Leave the field and she’s back.',
    another: 'Another duck',
    soundOn: 'Sound on',
    soundOff: 'Sound off',
    beatPlay: 'Play a beat',
    beatStop: 'Stop the beat',
    latest: 'Latest',
    whatsNew: 'What’s new',
    onGithub: 'Release on GitHub',
    season_1: 'January',
    season_2: 'February',
    season_10: 'October',
    season_12: 'December',
    season_easter: 'Easter',
    themeDay: 'Switch to day',
    themeNight: 'Switch to night',
    langSwitch: 'Auf Deutsch wechseln',
    menuOpen: 'Open menu',
    menuClose: 'Close menu',
    toTop: 'Back to top'
  };

  function $(sel, root) { return (root || doc).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || doc).querySelectorAll(sel)); }
  function el(tag, cls, text) {
    var e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function store(key, val) {
    try {
      if (val === undefined) return localStorage.getItem(key);
      if (val === null) localStorage.removeItem(key); else localStorage.setItem(key, val);
    } catch (e) { /* storage blocked: preferences simply don't persist */ }
    return null;
  }

  // ── Language: English lives in the markup, German in de.json ─────
  var lang = 'en';
  var EN = {};   // captured once so the toggle can switch back
  $$('[data-i18n]').forEach(function (e) { EN[e.getAttribute('data-i18n')] = e.textContent; });
  $$('[data-i18n-ph]').forEach(function (e) { EN['ph:' + e.getAttribute('data-i18n-ph')] = e.getAttribute('placeholder') || ''; });
  $$('[data-i18n-content]').forEach(function (e) { EN['content:' + e.getAttribute('data-i18n-content')] = e.getAttribute('content') || ''; });
  // /de/ is pre-rendered in German, so the start page's English comes from the build
  var EN_BUILT = (DATA.en && DATA.en.dom) || {};
  Object.keys(EN_BUILT).forEach(function (k) { EN[k] = EN_BUILT[k]; });

  function T(key) {
    if (lang === 'de' && DE.js && DE.js[key]) return DE.js[key];
    return STR_EN[key] || key;
  }
  function domText(key, prefix) {
    if (lang === 'de' && DE.dom && DE.dom[key] !== undefined) return DE.dom[key];
    return EN[(prefix || '') + key];
  }
  // What the site says exactly as the popup does (trick names, wardrobe, day
  // counter, family): the extension's own strings, handed over by the build
  function X(key) {
    var ext = DATA.ext || {};
    return (ext[lang] && ext[lang][key]) || (ext.en && ext.en[key]) || '';
  }
  function detectLang() {
    var q = /[?&]lang=(de|en)(?:&|$)/.exec(location.search);
    if (q) return q[1];
    if (/^\/de(\/|$)/.test(location.pathname)) return 'de';   // /de/ is the German start page
    var saved = store('cd-lang');
    if (saved === 'de' || saved === 'en') return saved;
    var nl = (navigator.languages && navigator.languages[0]) || navigator.language || '';
    return /^de/i.test(nl) ? 'de' : 'en';
  }
  function applyLang(next) {
    lang = next === 'de' ? 'de' : 'en';
    doc.documentElement.lang = lang;
    $$('[data-i18n]').forEach(function (e) {
      var v = domText(e.getAttribute('data-i18n'));
      if (v !== undefined) e.textContent = v;
    });
    $$('[data-i18n-ph]').forEach(function (e) {
      var v = domText(e.getAttribute('data-i18n-ph'), 'ph:');
      if (v !== undefined) e.setAttribute('placeholder', v);
    });
    $$('[data-i18n-content]').forEach(function (e) {
      var v = domText(e.getAttribute('data-i18n-content'), 'content:');
      if (v !== undefined) e.setAttribute('content', v);
    });
    $$('[data-lang-toggle]').forEach(function (b) {
      b.textContent = lang === 'de' ? 'EN' : 'DE';
      b.setAttribute('aria-label', T('langSwitch'));
    });
    renderInstall();
    renderHeroHint();
    renderTricks();
    renderTry();
    renderGallery();
    renderTimeline();
    renderBeatBtn();
    renderTheme();
    renderMenuLabels();
    renderPeeks();
    try { doc.dispatchEvent(new CustomEvent('cd:lang', { detail: lang })); } catch (e) { /* old browser */ }
  }

  // The start page exists as / (English) and /de/ (German, for search engines);
  // the address follows the language on screen (on load and after a switch),
  // so a reload or a shared link keeps it.
  // Privacy, imprint and 404 are one bilingual page and keep their address.
  function syncUrl() {
    var path = location.pathname;
    if (path !== '/' && !/^\/de\/?$/.test(path)) return;
    var target = lang === 'de' ? '/de/' : '/';
    var search = location.search.replace(/([?&])lang=(?:de|en)(&|$)/, '$1').replace(/[?&]$/, '');
    if (path === target && search === location.search) return;
    try { history.replaceState(null, '', target + search + location.hash); } catch (e) { /* stays put */ }
  }

  // ── Day / night ───────────────────────────────────────────────
  function effectiveTheme() {
    var t = doc.documentElement.getAttribute('data-theme');
    if (t === 'dark' || t === 'light') return t;
    try { return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; } catch (e) { return 'light'; }
  }
  function renderTheme() {
    var b = $('#themeBtn');
    if (!b) return;
    var dark = effectiveTheme() === 'dark';
    b.textContent = dark ? '☀️' : '🌙';
    var label = T(dark ? 'themeDay' : 'themeNight');
    b.setAttribute('title', label);
    b.setAttribute('aria-label', label);
  }
  function toggleTheme() {
    var next = effectiveTheme() === 'dark' ? 'light' : 'dark';
    doc.documentElement.setAttribute('data-theme', next);
    store('cd-theme', next);
    renderTheme();
  }

  // ── Install buttons: the visitor's browser goes first ─────────
  function browserKind() {
    var ua = navigator.userAgent || '';
    if (/Edg\//.test(ua)) return 'edge';
    if (/Firefox\//.test(ua)) return 'firefox';
    if (/Chrome\//.test(ua)) return 'chrome';
    if (/Safari\//.test(ua)) return 'safari';
    return 'other';
  }
  function renderInstall() {
    var cta = $('#cta');
    if (!cta) return;
    var kind = browserKind();
    var primary = STORES[kind] ? kind : 'chrome';
    var order = [primary].concat(['chrome', 'firefox', 'edge'].filter(function (k) { return k !== primary; }));
    cta.innerHTML = '';
    order.forEach(function (k, i) {
      var a = el('a', 'btn ' + (i === 0 ? 'btn-primary' : 'btn-ghost'));
      a.href = STORES[k];
      a.rel = 'noopener';
      a.textContent = (i === 0 && STORES[kind])
        ? T('addTo').replace('{browser}', T(k))
        : T('store' + k.charAt(0).toUpperCase() + k.slice(1));
      cta.appendChild(a);
    });
    $$('[data-install]').forEach(function (a) { a.href = STORES[primary]; });
    var note = $('#browserNote');
    if (note) note.textContent = kind === 'safari' ? T('safariNote') : (kind === 'other' ? T('otherNote') : '');
  }
  // "Move your mouse" means nothing on a phone
  function renderHeroHint() {
    var h = $('[data-i18n="heroHint"]');
    var touch = false;
    try { touch = window.matchMedia('(hover: none)').matches; } catch (e) { /* the mouse text stays */ }
    if (h && touch) h.textContent = T('heroHintTouch');
  }

  // ── The duck herself ──────────────────────────────────────────
  var engine = null;
  var soundOn = store('cd-sound') === '1';
  function reduceMotion() {
    try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
  }
  function mediaPlaying() {
    var els = doc.querySelectorAll('video, audio');
    for (var i = 0; i < els.length; i++) {
      var m = els[i];
      if (m.id === 'beat') continue;   // the beat reports itself
      if (!m.paused && !m.ended && !m.muted && m.volume > 0 && m.readyState >= 2) return true;
    }
    return false;
  }
  function bootDuck() {
    if (!window.CursorDuckEngine) return;
    engine = new window.CursorDuckEngine({
      model: 'mallard', size: 1.1, ducklings: 2, sound: soundOn, volume: 0.3,
      sleepAfter: 20, reduceMotion: reduceMotion()
    });
    engine.sound.base = '/audio/';
    try { engine.sound.preload(); } catch (e) { /* synth fallback */ }
    engine.mount(doc.body);
    engine.start();
    window.__duck = engine;
    engine.giftName = function (id) {
      var names = DATA.gifts && DATA.gifts[lang];
      return (names && names[id]) || '';
    };
    engine.stageName = function (id) {
      var names = DATA.stages && DATA.stages[lang];
      return (names && names[id]) || '';
    };
    engine.setBrood(pv.brood.ages);
    pv.days = DuckModels.countDay(null, DuckModels.dayKey(pv.date), 0);   // today counts: she is here
    var counted = false;
    engine.onStats = function () { counted = true; };
    try {
      var q = window.matchMedia('(prefers-reduced-motion: reduce)');
      var onChange = function () { applyDuck({ reduceMotion: !!q.matches }); };
      if (q.addEventListener) q.addEventListener('change', onChange);
      else if (q.addListener) q.addListener(onChange);
    } catch (e) { /* stays on the boot value */ }
    setInterval(function () {
      engine.setMedia(beat.playing || mediaPlaying());
      renderDive();   // Esc may have sent her under, or brought her back
      if (counted) { counted = false; renderBadges(); }
    }, 1000);
    setupFocusMode();
  }

  // ── Focus mode: the rule of the extension's content script ────
  // On a password field and a fullscreen video she steps aside, and reports back
  // with "!". Only watched from outside: no key is looked at, least of all Esc.
  var focusHold = false, focusTimer = 0;
  function focusHoldNow() {
    try {
      var fe = doc.fullscreenElement || doc.webkitFullscreenElement;
      if (fe) {
        var tag = (fe.tagName || '').toUpperCase();
        if (tag === 'VIDEO' || tag === 'IFRAME' || !!(fe.querySelector && fe.querySelector('video'))) return true;
      }
      var ae = doc.activeElement;
      return !!(ae && (ae.tagName || '').toUpperCase() === 'INPUT' && String(ae.type || '').toLowerCase() === 'password');
    } catch (e) { return false; }
  }
  function updateFocusHold() {
    var hold = focusHoldNow();
    if (hold !== focusHold) {
      focusHold = hold;
      if (hold) engine.stop(); else engine.start();
      if (!hold && engine.duck && !engine.submerged) {
        try { engine.duck.say('!', '#4a90d9'); } catch (e) { /* decoration */ }
      }
    }
    renderFocus();
  }
  // a tick later: between two password fields the focus is on nothing for a moment
  function scheduleFocusCheck() {
    if (focusTimer) return;
    focusTimer = setTimeout(function () { focusTimer = 0; updateFocusHold(); }, 0);
  }
  function setupFocusMode() {
    ['fullscreenchange', 'webkitfullscreenchange', 'focusin', 'focusout'].forEach(function (type) {
      doc.addEventListener(type, scheduleFocusCheck);
    });
    updateFocusHold();   // the focus may be in such a field already
  }
  // A new setting starts the engine: while she has stepped aside it must not
  function applyDuck(patch) {
    engine.apply(patch);
    if (focusHold) engine.stop();
  }
  function renderFocus() {
    var box = $('#focusState'), field = $('#focusField');
    if (box) setText(box, focusHold && doc.activeElement === field ? T('focusAway') : '');
  }
  function modelName(id) {
    var n = NAMES[lang] && NAMES[lang][id];
    if (n) return n;
    var m = window.DuckModels && DuckModels.get ? DuckModels.get(id) : null;
    return m ? m.name : id;
  }
  function renderCurrent() {
    var c = $('#curDuck');
    if (!c || !engine) return;
    c.textContent = '';
    c.appendChild(doc.createTextNode(T('nowSwimming') + ' '));
    c.appendChild(el('b', '', modelName(engine.modelId)));
  }
  function pickModel(id) {
    applyDuck({ model: id });
    renderCurrent();
    renderFamily();   // the ducklings take after her
    renderDive();     // and a new duck comes up if the old one was under
  }

  // The popup's trick buttons, every one of them: the build reads the list
  // from popup.js and the names from the locale files. The ones named here
  // show at once, the rest wait behind "More tricks".
  var FEATURED = ['quack', 'flap', 'crumbs', 'fish', 'visitor', 'waddle', 'disco', 'debug', 'gift', 'leaf', 'birds'];
  var TRICKS = DATA.tricks || FEATURED.map(function (id) { return [id, '']; });   // data.js missing: these, by their ids
  var allTricks = false;
  function trickButton(tr) {
    var name = X('trick_' + tr[0]) || tr[0].charAt(0).toUpperCase() + tr[0].slice(1);
    var b = el('button', 'btn btn-ghost btn-mini', (tr[1] ? tr[1] + ' ' : '') + name);
    b.type = 'button';
    b.onclick = function () {
      engine.trigger(tr[0], tr[0] === 'sleep' ? 8 : 2.4);   // the popup's durations
      renderDive();   // a trick brings her up
    };
    return b;
  }
  function renderTricks() {
    var box = $('#tricks');
    if (!box || !engine) return;
    box.innerHTML = '';
    var byId = {}, rest = [];
    TRICKS.forEach(function (tr) {
      byId[tr[0]] = tr;
      if (FEATURED.indexOf(tr[0]) < 0) rest.push(tr);
    });
    FEATURED.forEach(function (id) { if (byId[id]) box.appendChild(trickButton(byId[id])); });
    if (rest.length) {
      var more = el('button', 'btn btn-ghost btn-mini', (allTricks ? '− ' : '+ ') + T(allTricks ? 'fewerTricks' : 'moreTricks'));
      more.type = 'button';
      more.id = 'moreTricks';
      more.setAttribute('aria-expanded', allTricks ? 'true' : 'false');
      more.onclick = function () {
        allTricks = !allTricks;
        renderTricks();
        var again = $('#moreTricks');
        if (again) again.focus();   // the bar was rebuilt under the keyboard
      };
      box.appendChild(more);
    }
    // the rest opens right after its switch: that is where Tab goes next
    if (allTricks) rest.forEach(function (tr) { box.appendChild(trickButton(tr)); });
    var rnd = el('button', 'btn btn-ghost btn-mini', '🎲 ' + T('another'));
    rnd.type = 'button';
    rnd.onclick = function () {
      var id = DuckModels.randomId();
      for (var tries = 0; id === engine.modelId && tries < 5; tries++) id = DuckModels.randomId();
      pickModel(id);
    };
    box.appendChild(rnd);
    var snd = el('button', 'btn btn-ghost btn-mini' + (soundOn ? ' on' : ''),
      (soundOn ? '🔊 ' : '🔇 ') + T(soundOn ? 'soundOn' : 'soundOff'));
    snd.type = 'button';
    snd.onclick = function () {
      soundOn = !soundOn;
      applyDuck({ sound: soundOn });
      store('cd-sound', soundOn ? '1' : '0');
      renderTricks();
    };
    box.appendChild(snd);
    var cur = el('div', 'cur');
    cur.id = 'curDuck';
    box.appendChild(cur);
    renderCurrent();
  }

  // ── Try-it buttons on the feature cards ───────────────────────
  // She is the shipped engine, so a button here only asks her for what the
  // popup, the Esc key or a day in the extension would. The family and the
  // calendar belong to this visit: the site stores and counts nothing.
  var pv = {
    brood: { ages: [2, 16, 6, 11, 2, 16, 6, 11] },   // each a day or two short of the next step
    days: null,
    date: new Date(),
    gifts: { total: 0, counts: {}, lastKind: '', isNew: false },
    shownGift: ''   // the one the shelf tells about
  };
  // The next day she is met on a page (gap 2: a day was missed in between):
  // the same rules as in the extension, on a calendar that only exists here.
  function passDay(gap) {
    if (!engine) return;
    if (engine.submerged) engine.surface();
    // Somebody is here. A visitor at the keyboard never moves the mouse, and the
    // little ceremony waits for as long as the family is asleep in the nest.
    // (In free roam only a cursor close by wakes her.)
    if (engine.cfg.follow) engine.setPointer(engine.px, engine.py);
    else engine.setPointer(engine.duck.x, engine.duck.y);
    pv.date = new Date(pv.date.getFullYear(), pv.date.getMonth(), pv.date.getDate() + gap);
    pv.days = DuckModels.countDay(pv.days, DuckModels.dayKey(pv.date), 0) || pv.days;
    var grown = DuckModels.growBrood(pv.brood, engine.babies.length);
    pv.brood = grown.brood;
    engine.setBrood(pv.brood.ages, grown.news);
    renderFamily();
    renderStreak();
    renderBadges();
    renderDive();
  }
  // A gift by the extension's own draw (what is missing counts double), into a
  // collection that only exists here. Asked for, so she brings it right away.
  function bringGift() {
    var g = pv.gifts, id = DuckModels.rollGift(Math.random, g.counts);
    g.isNew = !g.counts[id];
    g.counts[id] = (g.counts[id] || 0) + 1;
    g.total += 1;
    g.lastKind = pv.shownGift = id;
    if (engine.drag) engine.endDrag(true);
    if (engine.submerged) engine.surface();
    engine.startGiftRun({ id: id, isNew: g.isNew });
    renderGifts();
    renderBadges();
    renderDive();
  }
  // The shelf, the way the popup shows it: found ones in full, the others as an outline
  function renderGifts() {
    var box = $('#gifts'), g = pv.gifts, found = 0;
    if (!box) return;
    if (!engine || !window.DuckRender || !DATA.ext) { $('#collection').hidden = true; return; }
    DuckModels.gifts.forEach(function (gift, i) {
      var n = g.counts[gift.id] || 0, b = box.children[i];
      if (n) found++;
      if (!b) {
        b = el('button');
        b.type = 'button';
        var c = el('canvas'), W = 60, H = 44, dpr = Math.min(2, window.devicePixelRatio || 1);
        c.width = W * dpr; c.height = H * dpr;
        var x = c.getContext('2d');
        x.setTransform(dpr, 0, 0, dpr, 0, 0);
        DuckRender.gift(x, gift.id, W / 2, H / 2, 15, 1);
        b.appendChild(c);
        b.appendChild(el('span'));
        b.appendChild(el('i'));
        b.onclick = function () { pv.shownGift = gift.id; renderGifts(); };
        box.appendChild(b);
      }
      b.className = 'g ' + gift.tier + (n ? '' : ' locked') + (g.lastKind === gift.id ? ' on' : '');
      b.disabled = !n;
      setText(b.childNodes[1], n ? engine.giftLabel(gift.id) : '???');
      setText(b.childNodes[2], n > 1 ? '×' + n : '');
      if (n) b.removeAttribute('aria-label'); else b.setAttribute('aria-label', T('giftUnknown'));
    });
    setText($('#giftCount'), found + '/' + DuckModels.gifts.length);
    setText($('#giftDesc'), pv.shownGift ? engine.giftLabel(pv.shownGift) + ': ' + X('giftD_' + pv.shownGift) : '');
    setText($('#giftNews'), g.lastKind ? T(g.isNew ? 'giftNew' : 'giftAgain').replace('{what}', engine.giftLabel(g.lastKind)) : '');
  }
  // The popup's badges, counted live: what the engine has seen on this page, the
  // pretend days, the collection and the ducklings that have left
  var BADGES = DATA.badges || [];
  function renderBadges() {
    var box = $('#badgeList'), earned = 0, stats = {};
    if (!box) return;
    if (!engine || !BADGES.length || !DATA.ext) { $('#badges').hidden = true; return; }
    [engine.stats, DuckModels.giftStats(pv.gifts), DuckModels.dayStats(pv.days), { fledged: pv.brood.fledged || 0 }].forEach(function (from) {
      for (var k in from) stats[k] = from[k];
    });
    BADGES.forEach(function (a, i) {
      var val = stats[a[0]] || 0, done = val >= a[1], d = box.children[i];
      if (done) earned++;
      if (!d) {
        d = el('details', 'ach ' + a[4]);
        d.setAttribute('name', 'badge');   // one explanation at a time, as in the popup
        var s = el('summary');
        s.appendChild(el('span', 'em', a[2])).setAttribute('aria-hidden', 'true');
        s.appendChild(el('span', 'tx'));
        s.appendChild(el('span', 'pr'));
        d.appendChild(s);
        var p = d.appendChild(el('p'));
        p.appendChild(el('b'));
        p.appendChild(el('span'));
        box.appendChild(d);
      }
      d.classList.toggle('done', done);
      setText($('.tx', d), X(a[3]));
      setText($('.pr', d), done ? '✓' : Math.min(val, a[1]) + '/' + a[1]);
      setText($('p b', d), X('tier' + a[4].charAt(0).toUpperCase() + a[4].slice(1)) + ' · ');
      setText($('p span', d), X(a[3] + 'D'));
    });
    setText($('#badgeCount'), earned + '/' + BADGES.length);
  }
  // The ducklings that are out, each at her stage, the way the popup shows them.
  // Only what changed is rewritten: the box is a live region, and a screen
  // reader should hear a day pass, not every new mama from the gallery.
  function setText(e, text) { if (e.textContent !== text) e.textContent = text; }
  function renderFamily() {
    var box = $('#family');
    if (!box || !engine || !window.DuckRender || !DATA.ext) return;
    var stages = DuckModels.broodStages, mama = DuckModels.get(engine.modelId);
    var kids = $$('.kid', box), gone = $('.gone', box), n = engine.babies.length;
    var W = 76, H = 50, dpr = Math.min(2, window.devicePixelRatio || 1);
    while (kids.length > n) box.removeChild(kids.pop());
    for (var i = 0; i < n; i++) {
      var age = pv.brood.ages[i], st = DuckModels.stageOf(age), S = stages[st];
      var left = (st + 1 < stages.length ? stages[st + 1].from : DuckModels.grownAt) - age;
      var kid = kids[i];
      if (!kid) {
        kid = el('div', 'kid');
        var c = el('canvas');
        c.width = W * dpr; c.height = H * dpr;
        c.style.width = W + 'px'; c.style.height = H + 'px';
        kid.appendChild(c);
        kid.appendChild(el('b'));
        kid.appendChild(el('span'));
        box.insertBefore(kid, gone);
      }
      var x = kid.firstChild.getContext('2d');
      x.setTransform(dpr, 0, 0, dpr, 0, 0);
      x.clearRect(0, 0, W, H);
      DuckRender.draw(x, DuckRender.babyOf(mama, S.grow), { x: W / 2, y: H - 10, r: 20 * S.size, t: 1.4, dir: 1, reflection: false });
      setText(kid.childNodes[1], S.emoji + ' ' + engine.stageLabel(S.id));
      setText(kid.childNodes[2], left === 1 ? X('broodNextOne') : X('broodNextMany').replace('{n}', left));
    }
    if (pv.brood.fledged) {
      if (!gone) gone = box.appendChild(el('p', 'gone'));
      setText(gone, X('broodFledged') + pv.brood.fledged);
    }
  }
  function renderStreak() {
    var box = $('#streak');
    if (!box || !engine || !DATA.ext) return;
    var d = pv.days;
    box.textContent = '';
    box.appendChild(el('b', '', '🔥 ' + d.streak));
    box.appendChild(doc.createTextNode(' '));
    box.appendChild(el('span', '', X(d.streak === 1 ? 'daysRowOne' : 'daysRowMany')));
    box.appendChild(doc.createTextNode(' '));
    box.appendChild(el('small', '', X('daysBest') + d.best + ' · ' + d.total + ' ' + X(d.total === 1 ? 'daysTotalOne' : 'daysTotalMany')));
  }
  // A few of the popup's settings, for this visit: its words, its ranges
  function renderTune() {
    var box = $('#settings');
    if (!box) return;
    if (!engine || !DATA.ext) { box.hidden = true; return; }
    $$('[data-tune]', box).forEach(function (input) {
      var key = input.getAttribute('data-tune'), v = engine.cfg[key];
      input.value = v;
      setText($('label[for="' + input.id + '"]', box), X(input.getAttribute('data-label')));
      setText($('output[for="' + input.id + '"]', box), key === 'ducklings' ? String(v) : v.toFixed(1) + '×');
    });
  }
  function tune(input) {
    var patch = {};
    patch[input.getAttribute('data-tune')] = Number(input.value);
    applyDuck(patch);
    renderTune();
    renderFamily();   // more ducklings, or fewer
  }
  function renderRoam() {
    var b = $('#roamBtn');
    if (!b || !engine) return;
    var roaming = !engine.cfg.follow;
    b.textContent = roaming ? T('roamStop') : domText('tryRoam');
    b.classList.toggle('on', roaming);
    var e = $('#edgeBtn');
    if (e) {
      e.textContent = engine.cfg.edge ? T('edgeStop') : domText('tryEdge');
      e.classList.toggle('on', !!engine.cfg.edge);
    }
  }
  function renderDive() {
    var b = $('#diveBtn');
    if (!b || !engine) return;
    var text = engine.submerged ? T('diveBack') : domText('tryDive');
    if (b.textContent !== text) b.textContent = text;
    b.classList.toggle('on', !!engine.submerged);
  }
  // One piece after the other, then back to what the model wears by itself
  function nextWear(kind) {
    var ids = [''];
    DuckModels.wardrobe.forEach(function (w) { if (w.kind === kind) ids.push(w.id); });
    var key = kind === 'hat' ? 'hat' : 'glasses', patch = {};
    patch[key] = ids[(ids.indexOf(engine.cfg[key] || '') + 1) % ids.length];
    applyDuck(patch);
    renderWearing();
    renderDive();   // she comes up to show it
  }
  function renderWearing() {
    var box = $('#wearing');
    if (!box || !engine) return;
    var what = [engine.cfg.hat, engine.cfg.glasses].filter(Boolean).map(function (id) { return X('wear_' + id) || id; });
    box.textContent = what.length ? T('wearing').replace('{what}', what.join(' · ')) : '';
  }
  function renderTry() {
    renderRoam();
    renderDive();
    renderFocus();
    renderWearing();
    renderFamily();
    renderStreak();
    renderGifts();
    renderBadges();
    renderTune();
  }
  function setupTry() {
    var field = $('#focusField');
    if (field) field.addEventListener('blur', function () { field.value = ''; });   // whatever it was, it stays nowhere
    if (!engine) {
      // the engine did not load: a button that does nothing is worse than a grey one
      $$('.feat .row button').forEach(function (b) { if (b.id !== 'beatBtn') b.disabled = true; });
      return;
    }
    function on(id, fn) { var b = doc.getElementById(id); if (b) b.onclick = fn; }
    on('roamBtn', function () { applyDuck({ follow: !engine.cfg.follow }); renderRoam(); });
    // the edge only matters on her own, so the button takes her off the cursor too
    on('edgeBtn', function () { var edge = !engine.cfg.edge; applyDuck(edge ? { edge: true, follow: false } : { edge: false }); renderRoam(); });
    on('diveBtn', function () { engine.trigger('hide'); renderDive(); });
    on('giftBtn', bringGift);
    on('leafBtn', function () { engine.trigger('leaf'); renderDive(); });
    on('birdsBtn', function () { engine.trigger('birds'); renderDive(); });
    on('hatBtn', function () { nextWear('hat'); });
    on('glassesBtn', function () { nextWear('glasses'); });
    $$('[data-tune]').forEach(function (input) { input.oninput = function () { tune(input); }; });
    $$('[data-day]').forEach(function (b) {
      b.onclick = function () { passDay(Number(b.getAttribute('data-day')) || 1); };
    });
  }

  // ── The flock: every model, drawn by the real renderer ────────
  var tiles = [], galleryLoop = false, visibleTiles = 0;
  function seasonLabel(m) {
    if (!m.season) return '';
    if (m.season.easter) return T('season_easter');
    return (m.season.months || []).map(function (mo) { return T('season_' + mo); }).join(', ');
  }
  function drawTile(it, t) {
    var x = it.ctx;
    x.setTransform(it.dpr, 0, 0, it.dpr, 0, 0);
    x.clearRect(0, 0, it.W, it.H);
    var cyc = (t + it.ph) % 6;
    DuckRender.draw(x, it.m, {
      x: it.W / 2, y: it.H - 13, r: 18, t: t + it.ph, dir: 1,
      bob: Math.sin(t * 2.3 + it.ph) * 1.3, paddle: t * 3 + it.ph,
      wingFlap: cyc > 5.5 ? Math.abs(Math.sin(t * 14)) : 0,
      beakOpen: (cyc > 2.6 && cyc < 2.9) ? 0.7 : 0,
      eyeOpen: (cyc > 4.2 && cyc < 4.32) ? 0.05 : 1,
      reflection: false
    });
  }
  function renderGallery() {
    var grid = $('#gallery');
    if (!grid || !window.DuckModels || !window.DuckRender) return;
    if (tiles.length) {   // language switch: only the labels change
      tiles.forEach(function (it) {
        it.label.textContent = modelName(it.m.id);
        it.el.title = modelName(it.m.id);
        if (it.when) it.when.textContent = seasonLabel(it.m);
      });
      return;
    }
    var io = ('IntersectionObserver' in window) ? new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        var it = en.target.__tile;
        if (!it || en.isIntersecting === it.vis) return;
        it.vis = en.isIntersecting;
        visibleTiles += it.vis ? 1 : -1;
      });
      if (visibleTiles > 0) startGalleryLoop();
    }, { rootMargin: '80px' }) : null;
    DuckModels.list.forEach(function (m, i) {
      var d = el('div', 'tile ' + m.tier + (DuckModels.isAvailable(m) ? '' : ' off'));
      d.setAttribute('role', 'button');
      d.tabIndex = 0;
      var c = el('canvas');
      var W = 100, H = 64, dpr = Math.min(2, window.devicePixelRatio || 1);
      c.width = W * dpr; c.height = H * dpr;
      c.style.width = W + 'px'; c.style.height = H + 'px';
      var s = el('span', '', modelName(m.id));
      d.appendChild(c);
      d.appendChild(s);
      var when = null;
      if (m.season) { when = el('em', '', seasonLabel(m)); d.appendChild(when); }
      d.title = modelName(m.id);
      var pick = function () { if (engine) pickModel(m.id); };
      d.onclick = pick;
      d.onkeydown = function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pick(); } };
      grid.appendChild(d);
      var it = { m: m, el: d, ctx: c.getContext('2d'), dpr: dpr, W: W, H: H, ph: i * 0.7, label: s, when: when, vis: !io };
      d.__tile = it;
      tiles.push(it);
      drawTile(it, 0);
      if (io) io.observe(d);
    });
    if (!io) { visibleTiles = tiles.length; startGalleryLoop(); }
  }
  function startGalleryLoop() {
    if (galleryLoop || reduceMotion()) return;
    galleryLoop = true;
    var t0 = performance.now();
    (function loop(ts) {
      if (visibleTiles <= 0 || doc.hidden) { galleryLoop = false; return; }
      var t = (ts - t0) / 1000;
      for (var i = 0; i < tiles.length; i++) if (tiles[i].vis) drawTile(tiles[i], t);
      requestAnimationFrame(loop);
    })(t0);
  }
  doc.addEventListener('visibilitychange', function () { if (!doc.hidden && visibleTiles > 0) startGalleryLoop(); });

  // ── Changelog from releases.json ──────────────────────────────
  var releases = null;
  function loadReleases() {
    if (!window.fetch || !$('#timeline')) return;
    fetch('/releases.json')
      .then(function (r) { return r.json(); })
      .then(function (j) { releases = j; renderTimeline(); landAgain(); })
      .catch(function () { /* the GitHub link in the markup stays */ });
  }
  function fmtDate(iso) {
    try {
      return new Intl.DateTimeFormat(lang === 'de' ? 'de-DE' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
        .format(new Date(iso + 'T12:00:00'));
    } catch (e) { return iso; }
  }
  function renderTimeline() {
    var box = $('#timeline');
    if (!box || !releases) return;
    box.innerHTML = '';
    // on a phone the newest entry's notes and everything before it fold away
    var older = fold('older-releases', T('olderReleases').replace('{n}', releases.length - 1));
    releases.forEach(function (r, i) {
      var art = el('article', 'release');
      var h = el('h3', '', 'v' + r.version + ' · ' + (r.title[lang] || r.title.en));
      if (i === 0) h.appendChild(el('span', 'badge', T('latest')));
      art.appendChild(h);
      var meta = el('p', 'meta', fmtDate(r.date));
      if (r.github) {
        meta.appendChild(doc.createTextNode(' · '));
        var a = el('a', '', T('onGithub'));
        a.href = 'https://github.com/forliHD/CursorDuck/releases/tag/v' + r.version;
        a.rel = 'noopener';
        // every entry has this link: the version keeps the names apart for screen readers
        a.setAttribute('aria-label', T('onGithub') + ' (v' + r.version + ')');
        meta.appendChild(a);
      }
      art.appendChild(meta);
      var ul = el('ul');
      (r.items[lang] || r.items.en).forEach(function (s) { ul.appendChild(el('li', '', s)); });
      var notes = null;
      if (i === 0) {
        notes = fold('latest-notes', T('whatsNew'));
      } else if (i > 1) {
        notes = el('details');
        notes.appendChild(el('summary', '', T('whatsNew')));
      }
      if (notes) notes.appendChild(ul);
      art.appendChild(notes || ul);
      (i === 0 ? box : older).appendChild(art);
    });
    if (releases.length > 1) box.appendChild(older);
  }

  // ── The copyright line runs from the first year to the current one ──
  function renderYear() {
    var year = new Date().getFullYear();
    $$('.year-to').forEach(function (e) { e.textContent = year > 2026 ? '–' + year : ''; });
  }

  // ── Numbers from the build (data.js) ──────────────────────────
  function renderStats() {
    var m = $('#statModels');
    if (m && window.DuckModels) m.textContent = DuckModels.list.length;
    if (META.achievements && $('#statAch')) $('#statAch').textContent = META.achievements;
    if (META.tricks && $('#statTricks')) $('#statTricks').textContent = META.tricks;
    var fv = $('#footVersion');
    if (fv && META.version) fv.textContent = 'Cursor Duck ' + META.version;
  }
  function drawLogo() {
    var c = $('#logo');
    if (!c || !window.DuckRender || !window.DuckModels) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1), W = 36, H = 30;
    c.width = W * dpr; c.height = H * dpr;
    var x = c.getContext('2d');
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    DuckRender.draw(x, DuckModels.get('mallard'), {
      x: 17, y: 20, r: 10, t: 0, dir: 1, bob: 0, paddle: 0, wingFlap: 0, beakOpen: 0, eyeOpen: 1, reflection: false
    });
  }

  // ── A tiny procedural beat: two bars of chiptune, routed through a real
  // <audio> element so it counts as "music playing on the page" ──────
  var beat = (function () {
    var ctx = null, master = null, dest = null, audioEl = null, noise = null;
    var timer = 0, next = 0, step = 0, playing = false;
    var BPM = 118, STEP = 60 / BPM / 2;   // eighth notes
    var LEAD = [72, 76, 79, 76, 81, 79, 76, 74, 72, 76, 79, 84, 83, 79, 76, 79,
                72, 76, 79, 76, 81, 79, 76, 74, 77, 76, 74, 72, 74, 0, 72, 0];
    var BASS = [48, 0, 55, 0, 45, 0, 52, 0, 53, 0, 48, 0, 55, 0, 55, 0,
                48, 0, 55, 0, 45, 0, 52, 0, 53, 0, 50, 0, 55, 0, 48, 0];
    function hz(n) { return 440 * Math.pow(2, (n - 69) / 12); }
    function tone(n, t, dur, type, vol) {
      if (!n) return;
      var o = ctx.createOscillator(), g = ctx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(hz(n), t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(master);
      o.start(t); o.stop(t + dur + 0.02);
    }
    function kick(t) {
      var o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(150, t);
      o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
      g.gain.setValueAtTime(0.5, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      o.connect(g); g.connect(master);
      o.start(t); o.stop(t + 0.2);
    }
    function hat(t, vol) {
      if (!noise) {
        noise = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.05), ctx.sampleRate);
        var d = noise.getChannelData(0);
        for (var i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      }
      var s = ctx.createBufferSource(), g = ctx.createGain(), f = ctx.createBiquadFilter();
      s.buffer = noise;
      f.type = 'highpass'; f.frequency.value = 6000;
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.04);
      s.connect(f); f.connect(g); g.connect(master);
      s.start(t);
    }
    function schedule() {
      while (next < ctx.currentTime + 0.12) {
        var i = step % 32;
        tone(LEAD[i], next, STEP * 0.9, 'square', 0.05);
        tone(BASS[i], next, STEP * 1.6, 'triangle', 0.16);
        if (i % 4 === 0) kick(next);
        hat(next, i % 2 ? 0.03 : 0.06);
        next += STEP;
        step++;
      }
    }
    function start() {
      if (playing) return;
      try {
        if (!ctx) {
          ctx = new (window.AudioContext || window.webkitAudioContext)();
          master = ctx.createGain();
          master.gain.value = 0.6;
          audioEl = doc.getElementById('beat');
          if (audioEl && ctx.createMediaStreamDestination) {
            dest = ctx.createMediaStreamDestination();
            master.connect(dest);
            audioEl.srcObject = dest.stream;
          } else {
            master.connect(ctx.destination);
          }
        }
        if (ctx.state === 'suspended') ctx.resume();
        if (audioEl && dest) {
          var p = audioEl.play();
          if (p && p.catch) p.catch(function () { master.disconnect(); master.connect(ctx.destination); });
        }
        next = ctx.currentTime + 0.05;
        step = 0;
        schedule();
        timer = setInterval(schedule, 40);
        playing = true;
      } catch (e) { playing = false; }
    }
    function stop() {
      if (!playing) return;
      clearInterval(timer);
      playing = false;
      if (audioEl && dest) audioEl.pause();
    }
    return { start: start, stop: stop, get playing() { return playing; } };
  })();
  function renderBeatBtn() {
    var b = $('#beatBtn');
    if (!b) return;
    b.textContent = (beat.playing ? '⏹ ' : '🎶 ') + T(beat.playing ? 'beatStop' : 'beatPlay');
    b.classList.toggle('on', beat.playing);
  }
  function toggleBeat() {
    if (beat.playing) beat.stop(); else beat.start();
    if (engine) engine.setMedia(beat.playing || mediaPlaying());
    renderBeatBtn();
  }

  // ── Folds: closed on a phone, open everywhere else ────────────
  // theme.js decides what a phone is (html.compact) and opens them before the
  // first paint where they belong open. Here the page remembers, for this visit,
  // what somebody opened or closed, on each kind of screen: a phone turned on its
  // side or a window pulled wide doesn't lose it.
  var compactQ = window.CD_COMPACT || null;
  var foldState = { compact: {}, wide: {} };
  function isCompact() { return !!(compactQ && compactQ.matches); }
  function foldOpen(id) {
    var s = foldState[isCompact() ? 'compact' : 'wide'][id];
    return s === undefined ? !isCompact() : s;
  }
  function setFold(d, open) {
    if (d.hasAttribute('data-fold')) foldState[isCompact() ? 'compact' : 'wide'][d.id] = open;
    d.open = open;
  }
  function applyFolds() {
    $$('details[data-fold]').forEach(function (d) { d.open = foldOpen(d.id); });
    renderPeeks();
  }
  // a fold built by the page itself (the changelog); on a wide screen it shows no handle
  function fold(id, label) {
    var d = el('details', 'quiet');
    d.id = id;
    d.setAttribute('data-fold', '');
    d.open = foldOpen(id);
    d.appendChild(el('summary', '', label));
    return d;
  }
  // Lists cut short on a phone (the ducks, the ideas): the first few, and a
  // button for the rest. On a wide screen the list is whole and the button gone.
  function isHeading(e) { return /^H[1-6]$/.test(e.tagName); }
  function peekButton(list) { return $('.peek-btn[aria-controls="' + list.id + '"]'); }
  function renderPeeks() {
    $$('[data-peek]').forEach(function (list) {
      var b = peekButton(list), max = Number(list.getAttribute('data-peek')), n = 0;
      if (!b) return;
      Array.prototype.forEach.call(list.children, function (e) {
        e.classList.toggle('beyond', n >= max);   // a heading goes with what stands below it
        if (!isHeading(e)) n++;
      });
      var all = !!foldState.compact[list.id];
      list.classList.toggle('all', all);
      b.hidden = n <= max;
      b.setAttribute('aria-expanded', all ? 'true' : 'false');
      setText(b, T(b.getAttribute(all ? 'data-fewer' : 'data-more')).replace('{n}', n));
    });
  }
  function navHeight() { var n = $('.nav'); return n ? n.offsetHeight : 0; }
  function togglePeek(list) {
    var all = !foldState.compact[list.id];
    var first = $('.beyond:not(h3)', list);
    foldState.compact[list.id] = all;
    renderPeeks();
    if (all) {
      // on to the first one that was hidden: that is where the keyboard goes next
      var f = first && (first.tabIndex >= 0 ? first : $('button, a[href]', first));
      if (f) f.focus({ preventScroll: true });
    } else if (list.getBoundingClientRect().top < navHeight()) {
      peekButton(list).scrollIntoView({ block: 'center', behavior: 'instant' });   // what was below the list came up
    }
  }
  // Whatever a link points at gets opened: the fold itself, every fold around it,
  // and the one a section is about (data-opens).
  function reveal(target) {
    for (var e = target; e && e.nodeType === 1; e = e.parentNode) {
      if (e.tagName === 'DETAILS' && !e.open) setFold(e, true);
    }
    var id = target.hasAttribute('data-peek') ? target.id : target.getAttribute('data-opens');
    if (!id || !isCompact()) return;
    foldState.compact[id] = true;   // also for one that isn't there yet: the changelog may still be on its way
    applyFolds();
  }
  function hashTarget(hash) {
    var id = '';
    try { id = decodeURIComponent(String(hash || '').replace(/^#/, '')); } catch (e) { /* not one of ours */ }
    return id ? doc.getElementById(id) : null;
  }
  function openHash(behavior) {
    var t = hashTarget(location.hash);
    if (!t) return;
    reveal(t);
    t.scrollIntoView({ behavior: behavior });
  }
  function setupFolds() {
    if (!$('details[data-fold]')) return;
    applyFolds();
    if (compactQ && compactQ.addEventListener) compactQ.addEventListener('change', applyFolds);
    else if (compactQ && compactQ.addListener) compactQ.addListener(applyFolds);
    // toggle doesn't bubble. It comes a moment after the change, so a fold that
    // applyFolds() opened only reports what it already is.
    doc.addEventListener('toggle', function (ev) {
      var d = ev.target;
      if (!d.hasAttribute || !d.hasAttribute('data-fold')) return;
      foldState[isCompact() ? 'compact' : 'wide'][d.id] = d.open;
      // closed by its handle at the top of the screen, from far down in it: stay with it
      if (!d.open && d.getBoundingClientRect().top < navHeight() - 1) d.scrollIntoView({ behavior: 'instant' });
    }, true);
    $$('[data-peek]').forEach(function (list) {
      var b = peekButton(list);
      if (b) b.onclick = function () { togglePeek(list); };
      // the ideas arrive later, and come again with every vote
      if (window.MutationObserver) new MutationObserver(renderPeeks).observe(list, { childList: true });
    });
    // before the browser scrolls to it: what is folded away has no place to scroll to
    doc.addEventListener('click', function (ev) {
      if (ev.button || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
      var a = ev.target.closest && ev.target.closest('a[href^="#"]');
      var t = a && hashTarget(a.getAttribute('href'));
      if (t) reveal(t);
    });
    window.addEventListener('hashchange', function () { openHash('auto'); });
  }
  // The release notes arrive after that first jump and push down all that follows
  // them (the pond, the questions): jump once more, unless the visitor has moved.
  var landing = false;
  function landAgain() {
    if (landing) openHash('instant');
    landing = false;
  }
  // A link from elsewhere. A reload or the way back keep the place they had.
  function openFirstHash() {
    var nav = null;
    try { nav = performance.getEntriesByType('navigation')[0]; } catch (e) { /* old browser */ }
    if (!nav || nav.type === 'navigate') {
      openHash('instant');
      landing = true;
      ['wheel', 'touchstart', 'pointerdown', 'keydown'].forEach(function (type) {
        window.addEventListener(type, function () { landing = false; }, { once: true, passive: true });
      });
      return;
    }
    var t = hashTarget(location.hash);
    if (t) reveal(t);
  }

  // ── Menu (hamburger), active section, back to top ─────────────
  var menuOpen = false;
  function setMenu(open) {
    var nav = $('.nav'), btn = $('#menuBtn');
    if (!nav || !btn) return;
    menuOpen = open;
    nav.classList.toggle('open', open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.textContent = open ? '✕' : '☰';
    renderMenuLabels();
  }
  function renderMenuLabels() {
    var btn = $('#menuBtn');
    if (btn) btn.setAttribute('aria-label', T(menuOpen ? 'menuClose' : 'menuOpen'));
    var top = $('#toTop');
    if (top) top.setAttribute('aria-label', T('toTop'));
  }
  function setupMenu() {
    var nav = $('.nav'), btn = $('#menuBtn'), links = $('#siteNav');
    if (!nav || !btn || !links) return;
    btn.onclick = function () { setMenu(!menuOpen); };
    links.addEventListener('click', function (ev) { if (ev.target.tagName === 'A') setMenu(false); });
    doc.addEventListener('click', function (ev) { if (menuOpen && !nav.contains(ev.target)) setMenu(false); });
    doc.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && menuOpen) { setMenu(false); btn.focus(); } });
    window.addEventListener('resize', function () { if (menuOpen && window.innerWidth > 900) setMenu(false); });
    setMenu(false);
  }
  function setupScrollSpy() {
    var links = $$('#siteNav a[href^="#"]');
    if (!links.length || !('IntersectionObserver' in window)) return;
    var byId = {};
    links.forEach(function (a) { byId[a.getAttribute('href').slice(1)] = a; });
    var order = ['top'].concat(Object.keys(byId));
    var visible = {};
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { visible[en.target.id] = en.isIntersecting; });
      var current = null;
      for (var i = 0; i < order.length; i++) if (visible[order[i]]) { current = order[i]; break; }
      links.forEach(function (a) { a.classList.toggle('active', byId[current] === a); });
    }, { rootMargin: '-45% 0px -50% 0px', threshold: 0 });
    order.forEach(function (id) { var s = doc.getElementById(id); if (s) io.observe(s); });   // the hero (top) lights nothing up
  }
  function setupToTop() {
    var b = $('#toTop');
    if (!b) return;
    var shown = false;
    function check() {
      var want = (window.scrollY || window.pageYOffset || 0) > 700;
      if (want !== shown) { shown = want; b.classList.toggle('show', want); }
    }
    window.addEventListener('scroll', check, { passive: true });
    b.onclick = function () { window.scrollTo(0, 0); };
    check();
  }

  // ── Boot ──────────────────────────────────────────────────────
  function init() {
    setupFolds();
    setupMenu();
    setupScrollSpy();
    setupToTop();
    lang = detectLang();
    drawLogo();
    bootDuck();
    setupTry();
    applyLang(lang);
    syncUrl();   // the address names the language on screen, / or /de/
    renderStats();
    renderYear();
    loadReleases();
    var lb = $('#langBtn');
    if (lb) lb.onclick = function () { var next = lang === 'de' ? 'en' : 'de'; store('cd-lang', next); applyLang(next); syncUrl(); };
    var tb = $('#themeBtn');
    if (tb) tb.onclick = toggleTheme;
    var bb = $('#beatBtn');
    if (bb) bb.onclick = toggleBeat;
    openFirstHash();
    try {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      if (mq.addEventListener) mq.addEventListener('change', renderTheme);
      else if (mq.addListener) mq.addListener(renderTheme);
    } catch (e) { /* no live theme updates */ }
  }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init);
  else init();
})();
