/*
 * (c) 2026 Lucas Reiser (forliHD) — Alle Rechte vorbehalten. Siehe LICENSE.
 *
 * CursorDuck — Content-Script-Bootstrap
 * Top frame only. Sub-frames relay the cursor from src/frame.js so the
 * engine (and its canvas) is not created once per iframe.
 */
(function () {
  'use strict';

  if (window.top !== window.self) return;

  var isExt = typeof chrome !== 'undefined' && chrome.storage && chrome.runtime && chrome.runtime.id;

  // Is a video/audio with sound playing in this document? Muted autoplay
  // hero videos don't count — nobody dances to those. Live collections,
  // so this doesn't re-run a selector query every tick.
  function mediaPlayingHere() {
    var lists = [document.getElementsByTagName('video'), document.getElementsByTagName('audio')];
    for (var n = 0; n < lists.length; n++) {
      var els = lists[n];
      for (var i = 0; i < els.length; i++) {
        var m = els[i];
        if (!m.paused && !m.ended && !m.muted && m.volume > 0 && m.readyState >= 2) return true;
      }
    }
    return false;
  }

  // Rectangles of the videos that are playing in this document (muted ones too:
  // the picture is what she must not swim over). Small and off-screen ones don't count.
  function playingVideoRects() {
    var out = [], vids = document.getElementsByTagName('video');
    var vw = window.innerWidth || 0, vh = window.innerHeight || 0;
    for (var i = 0; i < vids.length && out.length < 4; i++) {
      var m = vids[i];
      if (m.paused || m.ended || m.readyState < 2) continue;
      var r = m.getBoundingClientRect();
      var x0 = Math.max(0, r.left), y0 = Math.max(0, r.top);
      var x1 = Math.min(vw, r.right), y1 = Math.min(vh, r.bottom);
      if (x1 - x0 < 160 || y1 - y0 < 90) continue;
      out.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
    }
    return out;
  }

  if (!isExt) return; // Demo-Seite bootet selbst

  var DEFAULTS = window.CursorDuckDefaults;
  var engine = null;
  var host = location.hostname;
  var blocked = false;   // Seite über das Popup pausiert?
  var focusHold = false; // Fokus-Modus: Fullscreen-Video oder Passwortfeld?

  // Einzige Stelle, die über Laufen/Nicht-Laufen entscheidet.
  function sync() {
    if (!engine) return;
    if (engine.cfg.enabled && !blocked && !focusHold) engine.start();
    else engine.stop();
  }

  function readAll(cb) {
    var keys = {};
    for (var k in DEFAULTS) keys[k] = DEFAULTS[k];
    keys.disabledHosts = [];
    chrome.storage.sync.get(keys, function (cfg) {
      chrome.storage.local.get({ stats: { pets: 0, pecks: 0 }, gifts: null, days: null, brood: null }, function (loc) {
        cb(cfg, loc.stats, loc);
      });
    });
  }

  // "example.com" pauses the whole site: www., subdomains, any case.
  // (Exact matching used to leave www./non-www. twins unpaused.)
  function normHost(h) { return String(h || '').toLowerCase().replace(/^www\./, ''); }
  function hostBlocked(list) {
    var nh = normHost(host);
    for (var i = 0; i < (list || []).length; i++) {
      var e = normHost(list[i]);
      if (e && (nh === e || nh.slice(-e.length - 1) === '.' + e)) return true;
    }
    return false;
  }
  function siteAllowed(cfg) {
    return !hostBlocked(cfg.disabledHosts);
  }

  // Fokus-Modus: Bei Fullscreen-Video oder Fokus in einem Passwortfeld
  // tritt die Ente ab — danach meldet sie sich mit "!" zurück.
  function focusHoldNow() {
    try {
      var fe = document.fullscreenElement || document.webkitFullscreenElement;
      if (fe) {
        var tag = (fe.tagName || '').toUpperCase();
        // IFRAME: embedded players (YouTube & Co.) go fullscreen as the
        // frame element — cross-origin, so assume video and stand down.
        if (tag === 'VIDEO' || tag === 'IFRAME' ||
            !!(fe.querySelector && fe.querySelector('video'))) return true;
      }
      var ae = document.activeElement;
      return !!(ae && (ae.tagName || '').toUpperCase() === 'INPUT' &&
        String(ae.type || '').toLowerCase() === 'password');
    } catch (e) { return false; }
  }
  function updateFocusHold() {
    var hold = focusHoldNow();
    if (hold === focusHold) return;
    focusHold = hold;
    sync();
    if (!hold && engine && engine.duck && engine.cfg.enabled && !blocked && !engine.submerged) {
      try { engine.duck.say('!', '#4a90d9'); } catch (e) { /* Deko */ }
    }
  }
  // Deferred by a tick: when focus jumps from one password field to the
  // next, focusout (activeElement = body) precedes focusin — evaluated
  // immediately, the duck briefly popped back up in between.
  var focusTimer = 0;
  function scheduleFocusCheck() {
    if (focusTimer) return;
    focusTimer = setTimeout(function () { focusTimer = 0; updateFocusHold(); }, 0);
  }
  document.addEventListener('fullscreenchange', scheduleFocusCheck);
  document.addEventListener('webkitfullscreenchange', scheduleFocusCheck);
  document.addEventListener('focusin', scheduleFocusCheck);
  document.addEventListener('focusout', scheduleFocusCheck);

  // Reduced motion: the OS setting is the source of truth (no popup
  // toggle) — read at boot, then follow live changes below.
  function osReduceMotion() {
    try {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) { return false; }
  }

  function boot() {
    readAll(function (cfg, stats, loc) {
      // today is counted and its gift is out already: no need to ask
      if (loc.days && loc.days.last) daySeen = loc.days.last;
      if (loc.gifts && loc.gifts.last) giftSeen = loc.gifts.last;
      var opts = {};
      for (var k in DEFAULTS) opts[k] = cfg[k];
      opts.reduceMotion = osReduceMotion();
      engine = new window.CursorDuckEngine(opts);
      // sound samples live in the extension package (web_accessible_resources)
      try {
        engine.sound.base = chrome.runtime.getURL('audio/');
        engine.sound.preload();
      } catch (e) { /* keeps the synth fallback */ }
      engine.stats = stats || { pets: 0, pecks: 0 };
      // engine.stats, not the argument: a delayed write has to carry what other
      // tabs reported in the meantime, not the object from when it was scheduled
      engine.onStats = throttle(function () {
        try {
          var s = engine.stats, snap = {};
          for (var k in s) snap[k] = s[k] || 0;
          chrome.storage.local.set({ stats: snap });
        } catch (e) {}
      }, 2000);
      engine.giftName = function (id) {
        try { return chrome.i18n.getMessage('gift_' + id) || ''; } catch (e) { return ''; }
      };
      engine.stageName = function (id) {
        try { return chrome.i18n.getMessage('stage_' + id) || ''; } catch (e) { return ''; }
      };
      if (loc.brood) engine.setBrood(loc.brood.ages);
      engine.mount(document.documentElement);
      window.__cursorDuck = engine;   // Debug-Handle
      blocked = !siteAllowed(cfg);
      focusHold = focusHoldNow();     // login page with an autofocused password field
      sync();
    });
  }

  // ── A day together ──────────────────────────────────────────
  // The first page she is actually on each day: a few seconds in view, with
  // somebody at the mouse (a tab left open overnight waits for its owner).
  // That visit counts the day, lets the ducklings grow and brings the gift.
  // The background page settles all three, so several tabs can't each do it.
  var daySeen = '';     // the last day storage has counted…
  var giftSeen = '';    // …and the day of the last gift
  var dayAsked = '';
  var claiming = 0;     // claims of ours that are out (the test switch can overlap the real one)
  var broodHeld = null; // a brood change that arrived meanwhile
  var seenFor = 0;
  function dayTick() {
    if (!engine.running || engine.halted || engine.submerged || blocked || focusHold) {
      seenFor = 0;
      return;
    }
    if (++seenFor < 3 || engine.pointerIdle > 30) return;
    var day = window.DuckModels.dayKey(new Date());
    if (day === dayAsked || (day === daySeen && day === giftSeen)) return;
    dayAsked = day;
    claimDay(day, false);
  }

  function claimDay(day, force) {
    claiming++;
    try {
      chrome.runtime.sendMessage({ type: 'duck:day', day: day, at: Date.now(), force: !!force }, function (res) {
        var held = broodHeld;
        claiming--;
        if (!claiming) broodHeld = null;
        if (chrome.runtime.lastError) { res = null; if (!force) dayAsked = ''; }
        if (!engine) return;
        // the ducklings first, with what happened to them today, then the gift.
        // Without news of our own, whatever another tab reported meanwhile.
        if (res && res.ages) engine.setBrood(res.ages, res.news);
        else if (held && !claiming) engine.setBrood(held);
        if (res && res.gift) engine.giveGift(res.gift, { isNew: res.isNew });
      });
    } catch (e) { claiming--; /* extension was reloaded: this tab keeps its duck, the next page asks again */ }
  }

  // ── Media watch: own document + sub-frame heartbeats → engine.setMedia ──
  var frameMedia = [];   // [{ win, t }] sub-frames that reported playing media
  var frameVideo = [];   // [{ win, rects, vw, vh, t }] playing videos inside sub-frames, in frame pixels
  window.addEventListener('message', function (ev) {
    var d = ev.data;
    if (d && d.__cursorDuck === 1 && d.vrects !== undefined) {
      for (var j = frameVideo.length - 1; j >= 0; j--) if (frameVideo[j].win === ev.source) frameVideo.splice(j, 1);
      if (d.vrects && d.vrects.length && frameVideo.length < 6 && d.vw > 0 && d.vh > 0) {
        frameVideo.push({ win: ev.source, rects: d.vrects.slice(0, 4), vw: +d.vw, vh: +d.vh, t: Date.now() });
      }
      return;
    }
    if (!d || d.__cursorDuck !== 1 || d.media === undefined) return;
    for (var i = frameMedia.length - 1; i >= 0; i--) {
      if (frameMedia[i].win === ev.source) frameMedia.splice(i, 1);
    }
    if (d.media) frameMedia.push({ win: ev.source, t: Date.now() });
  }, false);

  // Where the playing videos are right now, own document and sub-frames, handed to the
  // engine as keep-out areas. Costs nothing while no video plays (the one-second tick
  // below finds the first one); while one plays it follows scrolling at 4 Hz.
  var blockSig = '';
  function frameElementOf(win) {
    var fr = document.getElementsByTagName('iframe');
    for (var i = 0; i < fr.length; i++) if (fr[i].contentWindow === win) return fr[i];
    return null;
  }
  function updateBlocks() {
    if (!engine) return;
    var rects = playingVideoRects(), now = Date.now();
    for (var i = frameVideo.length - 1; i >= 0; i--) {
      var f = frameVideo[i];
      if (now - f.t > 2500) { frameVideo.splice(i, 1); continue; }
      var el = frameElementOf(f.win);
      if (!el) continue;   // a frame inside a frame: its top-level frame reports for it
      var fb = el.getBoundingClientRect();
      var sx = fb.width / f.vw, sy = fb.height / f.vh;
      for (var j = 0; j < f.rects.length; j++) {
        var q = f.rects[j];
        rects.push({ x: fb.left + q.x * sx, y: fb.top + q.y * sy, w: q.w * sx, h: q.h * sy });
      }
    }
    var sig = rects.map(function (q) { return Math.round(q.x) + ',' + Math.round(q.y) + ',' + Math.round(q.w) + ',' + Math.round(q.h); }).join(';');
    if (sig === blockSig) return;
    blockSig = sig;
    engine.setBlocks(rects);
  }
  var blockTimer = 0;
  function blockWatch() {
    var any = frameVideo.length > 0 || playingVideoRects().length > 0;
    if (any && !blockTimer) blockTimer = setInterval(function () {
      if (document.hidden) return;
      updateBlocks();
      if (!blockSig && !frameVideo.length) { clearInterval(blockTimer); blockTimer = 0; }
    }, 250);
    if (!any && blockSig) updateBlocks();
  }
  setInterval(function () {
    if (document.hidden || !engine) return;
    blockWatch();
    var now = Date.now(), any = mediaPlayingHere();
    for (var i = frameMedia.length - 1; i >= 0; i--) {
      if (now - frameMedia[i].t > 2500) frameMedia.splice(i, 1);   // stale heartbeat
      else any = true;
    }
    engine.setMedia(any);
    dayTick();
  }, 1000);

  // Follow OS reduced-motion changes live (Settings → Accessibility
  // while the tab is open). Guarded: engine may not be booted yet.
  try {
    var rmQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    if (rmQuery) {
      var rmUpdate = function () {
        if (engine) { engine.apply({ reduceMotion: !!rmQuery.matches }); sync(); }   // apply() alone would revive a paused site
      };
      if (rmQuery.addEventListener) rmQuery.addEventListener('change', rmUpdate);
      else if (rmQuery.addListener) rmQuery.addListener(rmUpdate);
    }
  } catch (e) { /* old browser: stays on the boot value */ }

  // Trailing write included: the last count before she goes quiet (a dive
  // parks the engine, nothing saves after that) used to be lost.
  function throttle(fn, ms) {
    var t = 0, timer = 0;
    return function () {
      var now = Date.now();
      if (now - t >= ms) {
        t = now;
        fn();
      } else if (!timer) {
        timer = setTimeout(function () {
          timer = 0;
          t = Date.now();
          fn();
        }, ms - (now - t));
      }
    };
  }

  // Live-Updates aus dem Popup
  chrome.storage.onChanged.addListener(function (changes, area) {
    if (!engine || (area !== 'sync' && area !== 'local')) return;
    var patch = {};
    for (var k in changes) {
      if (k === 'disabledHosts') {
        blocked = hostBlocked(changes[k].newValue);
        continue;
      }
      if (k === 'stats') { engine.stats = changes[k].newValue || engine.stats; continue; }
      if (k === 'gifts') {           // the popup's shelf; another tab may have claimed today's
        var gv = changes[k].newValue;
        giftSeen = (gv && gv.last) || '';
        continue;
      }
      if (k === 'days') {            // another tab may have counted today
        var dv = changes[k].newValue;
        daySeen = (dv && dv.last) || '';
        continue;
      }
      if (k === 'brood') {           // they grew in another tab: the same ducklings here, without the fuss
        var bv = changes[k].newValue;
        if (claiming) broodHeld = bv ? bv.ages : null;
        else engine.setBrood(bv ? bv.ages : null);
        continue;
      }
      if (k === 'reduceMotion') continue;   // comes from the OS, never from storage
      patch[k] = changes[k].newValue;
    }
    if (Object.keys(patch).length) engine.apply(patch);
    sync();
  });

  // Direkte Kommandos aus dem Popup (Vorschau-Aktionen)
  chrome.runtime.onMessage.addListener(function (msg, sender, respond) {
    if (!msg || !engine) return;
    if (msg.type === 'duck:trigger') engine.trigger(msg.action, msg.dur);
    if (msg.type === 'duck:model') engine.setModel(msg.model);
    // the popup's test switch: one more day together, on this page's ducklings
    if (msg.type === 'duck:nextday') {
      claimDay(window.DuckModels.dayKey(new Date()), true);
      respond({ ok: true });
    }
    if (msg.type === 'duck:ping') respond({ ok: true, model: engine.modelId, stats: engine.stats });
    return true;
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
