/*
 * (c) 2026 Lucas Reiser (forliHD) — Alle Rechte vorbehalten. Siehe LICENSE.
 *
 * CursorDuck — Engine 🦆
 * Schwimmphysik, Verhaltens-Automat, Streicheln, Picken, Füttern,
 * Fisch-Jagd, Schwindel, Küken, Sound.
 */
(function (root) {
  'use strict';

  var TAU = Math.PI * 2;
  var clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };
  var rand = function (a, b) { return a + Math.random() * (b - a); };
  var pick = function (arr) { return arr[Math.floor(Math.random() * arr.length)]; };
  // Frameraten-unabhängiges Annähern
  function approach(cur, tgt, rate, dt) {
    return cur + (tgt - cur) * (1 - Math.exp(-rate * dt));
  }
  // party palette for the disco ball, its spots and the colored notes
  var DISCO_COLS = ['#ff5fa2', '#59d7ff', '#ffe066', '#7cf29a', '#c58bff', '#ff9f43'];
  // syntax colours on the techie's laptop screen (keyword, string, text, comment, name, number)
  var CODE_COLS = ['#c792ea', '#c3e88d', '#e6e6e6', '#6b7a8f', '#82aaff', '#f78c6c'];

  function rrect(ctx, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  var DEFAULTS = {
    enabled: true,
    model: 'mallard',
    size: 1.0,          // 0.5 – 2.0
    speed: 1.0,         // 0.4 – 2.0
    distance: 1.0,      // 1 – 3: how far she keeps from the cursor (text stays readable)
    ducklings: 0,       // 0 – 6
    playfulness: 1.0,   // wie oft Idle-Aktionen kommen
    sound: false,
    volume: 0.35,
    effects: true,
    reflection: true,
    opacity: 1.0,
    reduceMotion: false, // OS prefers-reduced-motion: calm auto-tricks, no auto disco
    peck: true,
    feed: true,         // Brotkrumen per Doppelklick
    sleepAfter: 15,     // Sekunden Cursor-Stillstand bis zum Nickerchen
    duckName: '',       // Taufname, wird bei voller Streichel-Leiste gesagt
    hat: '',            // wardrobe: '' = the model's own, 'none' = bare, else a hat kind
    glasses: '',        // same for glasses
    follow: true,       // off = free roam: she lives on the page instead of trailing the cursor
    escHide: true,      // Esc near her: the family dives out of sight, Esc again brings them back
    edge: false         // free roam and naps stay near the edges of the page, away from the middle
  };

  // ── Sound ─────────────────────────────────────────────────────
  // The voices are real CC0 recordings shipped in audio/ (see
  // audio/SOURCES.md), played through Web Audio; the synthesized versions
  // below survive only as a fallback when the files cannot be fetched
  // (e.g. the demo opened via file://). All voices feed one master bus:
  // master gain (user volume) → soft compressor (acts as a limiter, so
  // overlapping voices never clip) → speakers. The AudioContext can only
  // start after a user gesture (browser autoplay policy); until then play
  // calls are DROPPED instead of scheduled — Web Audio freezes currentTime
  // while suspended, so queued sounds would all fire at once on the first
  // click.
  var SAMPLE_FILES = {
    quack: 'quack.wav',
    quackAlt1: 'quack-alt1.wav',   // real-duck quacks, mixed in for variety
    quackAlt2: 'quack-alt2.wav',
    splash: 'splash.wav', peck: 'peck.wav',
    pop: 'pop.wav', coinsBig: 'coins-big.wav', coinsSmall: 'coins-small.wav'
  };

  function Sound() {
    this.ac = null; this.master = null;
    this.vol = 0.35; this.on = false;
    this._noise = null;
    this.base = null;       // URL prefix for the sample files (host sets it)
    this.buffers = {};      // decoded samples by voice name
    this._raw = null;       // fetched-but-not-yet-decoded ArrayBuffers
    this._state = {};       // per voice: 'pending' | 'failed'
    this._fetched = false;
  }

  // Fetch the sample files (no AudioContext needed yet). Safe to call
  // often — runs once. Voices whose file fails fall back to synthesis;
  // while a file is merely still loading the voice stays silent instead
  // (better one missed quack than one synthesized one).
  Sound.prototype.preload = function () {
    if (!this.on || !this.base || this._fetched || typeof fetch !== 'function') return;
    this._fetched = true;
    this._raw = {};
    var self = this;
    for (var name in SAMPLE_FILES) {
      (function (n) {
        self._state[n] = 'pending';
        fetch(self.base + SAMPLE_FILES[n]).then(function (r) {
          if (!r.ok) throw new Error('http ' + r.status);
          return r.arrayBuffer();
        }).then(function (ab) {
          self._raw[n] = ab;
          self._decodeOne(n);
        }).catch(function () { self._state[n] = 'failed'; });
      })(name);
    }
  };

  Sound.prototype._decodeOne = function (n) {
    if (!this.ac || !this._raw || !this._raw[n] || this.buffers[n]) return;
    var self = this;
    var ab = this._raw[n];
    this._raw[n] = null;                  // decodeAudioData detaches it
    try {
      this.ac.decodeAudioData(ab, function (buf) { self.buffers[n] = buf; },
        function () { self._state[n] = 'failed'; });
    } catch (e) { this._state[n] = 'failed'; }
  };

  // May this voice use the synth fallback? Only when no sample was
  // requested at all or its load definitively failed.
  Sound.prototype._canSynth = function (n) {
    return this._state[n] !== 'pending';
  };

  Sound.prototype._decodeAll = function () {
    for (var n in SAMPLE_FILES) this._decodeOne(n);
  };

  // Play one decoded sample through the master bus.
  Sound.prototype._play = function (name, rate, gain, at) {
    var buf = this.buffers[name];
    if (!buf) return false;
    var ac = this.ac;
    var src = ac.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate || 1;
    var g = ac.createGain();
    g.gain.value = gain == null ? 1 : gain;
    src.connect(g); g.connect(this.master);
    src.start(at || ac.currentTime);
    return true;
  };

  // Called from real user gestures (mousedown/keydown) and lazily before
  // each play. Creating the context inside a gesture starts it running.
  Sound.prototype.unlock = function () {
    if (!this.on) return;
    this.preload();
    if (this.ac) {
      if (this.ac.state === 'suspended') this.ac.resume();
      return;
    }
    try {
      var AC = root.AudioContext || root.webkitAudioContext;
      if (!AC) return;
      this.ac = new AC();
      var comp = this.ac.createDynamicsCompressor();
      comp.threshold.value = -16; comp.knee.value = 18; comp.ratio.value = 5;
      comp.attack.value = 0.002; comp.release.value = 0.16;
      this.master = this.ac.createGain();
      this.master.gain.value = this.vol;
      this.master.connect(comp);
      comp.connect(this.ac.destination);
      if (this.ac.state === 'suspended') this.ac.resume();
      this._decodeAll();
    } catch (e) { this.ac = null; this.master = null; }
  };

  // Gatekeeper: returns a running context or null (→ skip this sound)
  Sound.prototype._ready = function () {
    if (!this.on) return null;
    this.unlock();
    var ac = this.ac;
    if (!ac || ac.state !== 'running') return null;
    this.master.gain.setTargetAtTime(this.vol, ac.currentTime, 0.04);
    return ac;
  };

  Sound.prototype._env = function (g, t0, peak, dur, attack) {
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t0 + (attack || 0.008));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  };

  // One shared noise buffer (0.5 s), sliced by the voices below
  Sound.prototype._noiseSrc = function () {
    var ac = this.ac;
    if (!this._noise) {
      var len = Math.floor(ac.sampleRate * 0.5);
      this._noise = ac.createBuffer(1, len, ac.sampleRate);
      var d = this._noise.getChannelData(0);
      for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    var src = ac.createBufferSource();
    src.buffer = this._noise;
    src.loop = true;
    src.loopStart = 0; src.loopEnd = 0.5;
    return src;
  };

  // One quack syllable. The recipe: two softly detuned sawtooths plus a
  // warm sub-triangle, a "qua-ack" pitch bend (up, settle, drop), a gentle
  // ~90 Hz amplitude rasp (the syrinx grain), a nasal ~950 Hz formant with
  // a quieter ~2.4 kHz bite — everything rolled off by a lowpass so it
  // stays round instead of buzzy — and a tiny breathy "k" noise onset.
  Sound.prototype._syllable = function (t0, p, dur, joy, loud) {
    var ac = this.ac;
    var out = ac.createGain();
    this._env(out, t0, 2.3 * (loud || 1), dur + 0.08, 0.014);
    out.connect(this.master);

    // Warmth: everything passes a mild lowpass before the output
    var lp = ac.createBiquadFilter();
    lp.type = 'lowpass'; lp.Q.value = 0.7;
    lp.frequency.setValueAtTime(1900 * Math.sqrt(p), t0);
    lp.frequency.exponentialRampToValueAtTime(1100 * Math.sqrt(p), t0 + dur);
    lp.connect(out);

    // Formants: nasal body + a much quieter bite on top
    var f1 = ac.createBiquadFilter();
    f1.type = 'bandpass'; f1.Q.value = 4.5;
    f1.frequency.setValueAtTime(1000 * p, t0);
    f1.frequency.exponentialRampToValueAtTime(680 * p, t0 + dur * 0.9);
    var f1g = ac.createGain(); f1g.gain.value = 0.85;
    f1.connect(f1g); f1g.connect(lp);
    var f2 = ac.createBiquadFilter();
    f2.type = 'bandpass'; f2.Q.value = 6;
    f2.frequency.value = 2400 * p;
    var f2g = ac.createGain(); f2g.gain.value = 0.16;
    f2.connect(f2g); f2g.connect(lp);

    // Direct (pre-formant) path keeps the fundamental audible
    var body = ac.createGain(); body.gain.value = 0.5;
    body.connect(lp);

    // Gentle rasp: LFO wobbles the carrier level at ~90 Hz
    var am = ac.createGain(); am.gain.value = 0.62;
    var rasp = ac.createOscillator(); rasp.type = 'triangle';
    rasp.frequency.setValueAtTime(88 * Math.sqrt(p), t0);
    var raspG = ac.createGain(); raspG.gain.value = 0.30;
    rasp.connect(raspG); raspG.connect(am.gain);
    am.connect(f1); am.connect(f2); am.connect(body);
    rasp.start(t0); rasp.stop(t0 + dur + 0.06);

    // Vibrato shared by all carriers — the "cute" wobble
    var vib = ac.createOscillator(); vib.frequency.value = 6.2;
    var vibG = ac.createGain(); vibG.gain.value = 265 * p * 0.018;
    vib.connect(vibG);
    vib.start(t0); vib.stop(t0 + dur + 0.06);

    var f0 = (joy ? 292 : 262) * p;
    for (var i = 0; i < 3; i++) {
      var o = ac.createOscillator();
      o.type = i === 2 ? 'triangle' : 'sawtooth';
      var base = i === 2 ? f0 * 0.5 : f0 * (i ? 1.007 : 0.995);
      o.frequency.setValueAtTime(base * 1.18, t0);
      o.frequency.exponentialRampToValueAtTime(base, t0 + 0.05);
      o.frequency.setValueAtTime(base, t0 + Math.max(0.05, dur * 0.55));
      o.frequency.exponentialRampToValueAtTime(base * 0.68, t0 + dur);
      if (i !== 2) vibG.connect(o.frequency);
      var og = ac.createGain();
      og.gain.value = i === 2 ? 0.5 : (i ? 0.42 : 0.7);
      o.connect(og); og.connect(am);
      o.start(t0); o.stop(t0 + dur + 0.05);
    }

    // Breathy "k" onset, highpassed so it reads as consonant, not hiss
    var ns = this._noiseSrc();
    var nf = ac.createBiquadFilter();
    nf.type = 'highpass'; nf.frequency.value = 1600;
    var ng = ac.createGain();
    this._env(ng, t0, 0.18, 0.05, 0.003);
    ns.connect(nf); nf.connect(ng); ng.connect(lp);
    ns.start(t0, Math.random() * 0.3); ns.stop(t0 + 0.06);
  };

  // `soft` = muttering under her breath (rubber-duck debugging): the same
  // voice at less than half the volume
  Sound.prototype.quack = function (pitch, joy, soft) {
    var ac = this._ready(); if (!ac) return;
    var p = pitch || 1;
    var loud = soft ? 0.45 : 1;
    if (this.buffers.quack) {
      // mostly the main quack, sometimes one of the real-duck variants
      var name = 'quack';
      if (Math.random() < 0.35) {
        var alts = [];
        if (this.buffers.quackAlt1) alts.push('quackAlt1');
        if (this.buffers.quackAlt2) alts.push('quackAlt2');
        if (alts.length) name = alts[(Math.random() * alts.length) | 0];
      }
      // model pitch = playback rate; a little jitter keeps her lively
      var qr = p * rand(0.96, 1.05);
      this._play(name, qr, loud);
      if (joy) {
        // joy quacks twice, the second one a touch higher and quicker
        var gap = Math.max(0.1, this.buffers[name].duration / qr * 0.82);
        this._play(name, qr * 1.12, 0.85 * loud, ac.currentTime + gap);
      }
      return;
    }
    if (!this._canSynth('quack')) return;   // sample still loading
    var t0 = ac.currentTime + 0.01;
    if (joy) {
      // Joy quacks in two syllables: "quack-quack!", second one higher
      this._syllable(t0, p, 0.16, true, 0.95 * loud);
      this._syllable(t0 + 0.155, p * 1.09, 0.14, true, 0.8 * loud);
    } else {
      this._syllable(t0, p, 0.21, false, loud);
    }
  };

  // Keystroke on the techie's laptop: the beak "tok" played short, quick
  // and quiet — `heavy` is the face-plant onto the keys (slower, louder).
  // Synth fallback: a tiny sine tick.
  Sound.prototype.key = function (heavy) {
    var ac = this._ready(); if (!ac) return;
    var rate = heavy ? rand(0.62, 0.7) : rand(1.55, 1.95);
    var gain = heavy ? 0.9 : 0.22;
    if (this.buffers.peck) { this._play('peck', rate, gain); return; }
    if (!this._canSynth('peck')) return;
    var t0 = ac.currentTime + 0.005;
    var o = ac.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(heavy ? 700 : 1900, t0);
    o.frequency.exponentialRampToValueAtTime(heavy ? 420 : 1300, t0 + 0.03);
    var g = ac.createGain();
    this._env(g, t0, gain * 1.6, heavy ? 0.06 : 0.025, 0.002);
    o.connect(g); g.connect(this.master);
    o.start(t0); o.stop(t0 + 0.08);
  };

  // Water splash. Sample path: bigger splashes play slower (deeper) and
  // louder, small ones faster and softer. Synth fallback: a deep "bloop"
  // body, a soft spray tail and a couple of high droplet plips.
  Sound.prototype.splash = function (power) {
    var ac = this._ready(); if (!ac) return;
    var pw = power || 1;
    if (this.buffers.splash) {
      this._play('splash', clamp(1.26 - pw * 0.26, 0.82, 1.2) * rand(0.96, 1.04),
        clamp(0.4 + pw * 0.5, 0.35, 1.05));
      return;
    }
    if (!this._canSynth('splash')) return;
    var t0 = ac.currentTime + 0.01;

    var body = this._noiseSrc();
    var blp = ac.createBiquadFilter();
    blp.type = 'lowpass'; blp.Q.value = 1.1;
    blp.frequency.setValueAtTime(780, t0);
    blp.frequency.exponentialRampToValueAtTime(260, t0 + 0.22);
    var bg = ac.createGain();
    this._env(bg, t0, 1.3 * Math.pow(pw, 0.8), 0.24, 0.006);
    body.connect(blp); blp.connect(bg); bg.connect(this.master);
    body.start(t0, Math.random() * 0.3); body.stop(t0 + 0.3);

    var spray = this._noiseSrc();
    var sf = ac.createBiquadFilter();
    sf.type = 'bandpass'; sf.Q.value = 1.0;
    sf.frequency.setValueAtTime(3000, t0);
    sf.frequency.exponentialRampToValueAtTime(1300, t0 + 0.3);
    var sg = ac.createGain();
    this._env(sg, t0 + 0.01, 0.36 * pw, 0.32, 0.02);
    spray.connect(sf); sf.connect(sg); sg.connect(this.master);
    spray.start(t0, Math.random() * 0.3); spray.stop(t0 + 0.38);

    var nPlip = 2 + Math.round(pw * 2);
    for (var i = 0; i < nPlip; i++) {
      var pt = t0 + 0.05 + Math.random() * 0.22;
      var o = ac.createOscillator(); o.type = 'sine';
      var pf = 1300 + Math.random() * 1100;
      o.frequency.setValueAtTime(pf, pt);
      o.frequency.exponentialRampToValueAtTime(pf * 0.5, pt + 0.06);
      var og = ac.createGain();
      this._env(og, pt, 0.26 * pw, 0.07, 0.003);
      o.connect(og); og.connect(this.master);
      o.start(pt); o.stop(pt + 0.09);
    }
  };

  // Beak tap on the cursor: a small dry "tok"
  Sound.prototype.peck = function () {
    var ac = this._ready(); if (!ac) return;
    if (this.buffers.peck) {
      this._play('peck', rand(0.92, 1.1), 0.8);
      return;
    }
    if (!this._canSynth('peck')) return;
    var t0 = ac.currentTime + 0.005;
    var o1 = ac.createOscillator(); o1.type = 'sine';
    o1.frequency.setValueAtTime(1150, t0);
    o1.frequency.exponentialRampToValueAtTime(820, t0 + 0.04);
    var g1 = ac.createGain();
    this._env(g1, t0, 1.6, 0.055, 0.002);
    o1.connect(g1); g1.connect(this.master);
    o1.start(t0); o1.stop(t0 + 0.08);
    var o2 = ac.createOscillator(); o2.type = 'sine';
    o2.frequency.value = 2320;
    var g2 = ac.createGain();
    this._env(g2, t0, 0.5, 0.03, 0.002);
    o2.connect(g2); g2.connect(this.master);
    o2.start(t0); o2.stop(t0 + 0.05);
    var ns = this._noiseSrc();
    var nf = ac.createBiquadFilter(); nf.type = 'highpass'; nf.frequency.value = 2800;
    var ng = ac.createGain();
    this._env(ng, t0, 0.4, 0.015, 0.001);
    ns.connect(nf); nf.connect(ng); ng.connect(this.master);
    ns.start(t0, Math.random() * 0.3); ns.stop(t0 + 0.03);
  };

  // Cartoon pop (bursting after overfeeding)
  Sound.prototype.pop = function () {
    var ac = this._ready(); if (!ac) return;
    if (this.buffers.pop) {
      this._play('pop', rand(0.97, 1.04), 1);
      return;
    }
    if (!this._canSynth('pop')) return;
    var t0 = ac.currentTime + 0.005;
    var o = ac.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(330, t0);
    o.frequency.exponentialRampToValueAtTime(72, t0 + 0.12);
    var g = ac.createGain();
    this._env(g, t0, 2.6, 0.15, 0.003);
    o.connect(g); g.connect(this.master);
    o.start(t0); o.stop(t0 + 0.18);
    var ns = this._noiseSrc();
    var nf = ac.createBiquadFilter();
    nf.type = 'bandpass'; nf.frequency.value = 900; nf.Q.value = 1.6;
    var ng = ac.createGain();
    this._env(ng, t0, 0.8, 0.03, 0.001);
    ns.connect(nf); nf.connect(ng); ng.connect(this.master);
    ns.start(t0, Math.random() * 0.3); ns.stop(t0 + 0.05);
  };

  // Coin jingle for the gold-hoard dive: the big bag-shake for the dive,
  // a single clink for the hop out. Synth fallback: thump + sine clinks.
  Sound.prototype.coins = function (power) {
    var ac = this._ready(); if (!ac) return;
    var pw = power || 1;
    var name = pw >= 0.9 ? 'coinsBig' : 'coinsSmall';
    if (!this.buffers[name]) name = pw >= 0.9 ? 'coinsSmall' : 'coinsBig';
    if (this.buffers[name]) {
      this._play(name, rand(0.96, 1.06), clamp(pw * 0.8, 0.35, 1));
      return;
    }
    if (!this._canSynth(name)) return;
    var t0 = ac.currentTime + 0.005;
    if (pw >= 0.9) {
      var th = ac.createOscillator(); th.type = 'sine';
      th.frequency.setValueAtTime(190, t0);
      th.frequency.exponentialRampToValueAtTime(110, t0 + 0.08);
      var tg = ac.createGain();
      this._env(tg, t0, 0.9, 0.1, 0.003);
      th.connect(tg); tg.connect(this.master);
      th.start(t0); th.stop(t0 + 0.12);
    }
    var n = 3 + Math.round(pw * 4);
    for (var i = 0; i < n; i++) {
      var ct = t0 + (i === 0 ? 0.01 : 0.02 + Math.random() * 0.34);
      var base = 3400 + Math.random() * 2600;
      for (var k = 0; k < 2; k++) {
        var o = ac.createOscillator(); o.type = 'sine';
        o.frequency.value = k ? base * 1.503 : base;
        var og = ac.createGain();
        this._env(og, ct, (k ? 0.14 : 0.3) * Math.min(1.2, pw), 0.1 + Math.random() * 0.06, 0.002);
        o.connect(og); og.connect(this.master);
        o.start(ct); o.stop(ct + 0.18);
      }
    }
  };

  // ── Verhaltens-Katalog ────────────────────────────────────────
  // w = Gewicht in der Zufallsauswahl
  var IDLE_ACTIONS = [
    { id: 'look', w: 3.0, dur: [1.4, 2.4] },
    { id: 'preen', w: 2.6, dur: [1.8, 3.0] },
    { id: 'flap', w: 2.2, dur: [1.1, 1.5] },
    { id: 'shake', w: 1.8, dur: [0.9, 1.2] },
    { id: 'quack', w: 2.0, dur: [0.9, 1.3] },
    { id: 'dabble', w: 2.0, dur: [2.0, 3.2] },
    { id: 'dive', w: 1.1, dur: [2.4, 3.0] },
    { id: 'spin', w: 1.2, dur: [2.0, 2.8] },
    { id: 'bathe', w: 1.2, dur: [2.2, 3.0] },
    { id: 'bob', w: 2.4, dur: [1.2, 2.2] },
    { id: 'dance', w: 0.8, dur: [2.6, 3.4] },
    { id: 'waddle', w: 0.8, dur: [6.15, 6.15] },  // Landgang: feste Choreo-Länge
    { id: 'debug', w: 1.4, dur: [5.5, 7.0], only: 'debugDuck' }   // rubber-duck debugging (techie)
  ];

  // High-motion idle actions skipped when the OS asks for reduced
  // motion. Only filters what she starts on her own — manually triggered
  // tricks (popup buttons) always play.
  var CALM_SKIP = { shake: 1, spin: 1, dance: 1, bathe: 1 };

  // `only` names a model flag: such actions are exclusive to models that
  // carry it (the trick buttons may still start them for everybody).
  function weightedAction(calm, model) {
    var total = 0, i, act;
    for (i = 0; i < IDLE_ACTIONS.length; i++) {
      act = IDLE_ACTIONS[i];
      if ((calm && CALM_SKIP[act.id]) || (act.only && !(model && model[act.only]))) continue;
      total += act.w;
    }
    var r = Math.random() * total;
    for (i = 0; i < IDLE_ACTIONS.length; i++) {
      act = IDLE_ACTIONS[i];
      if ((calm && CALM_SKIP[act.id]) || (act.only && !(model && model[act.only]))) continue;
      r -= act.w;
      if (r <= 0) return act;
    }
    return IDLE_ACTIONS[0];
  }

  // Diese Zustände darf ein davonziehender Cursor sofort abbrechen —
  // sonst putzt sie sich seelenruhig fertig und wirkt abgehängt.
  var INTERRUPTIBLE = {
    look: 1, preen: 1, flap: 1, shake: 1, quack: 1,
    dabble: 1, spin: 1, bathe: 1, bob: 1, dance: 1, leafnudge: 1, birdwatch: 1
  };

  // Set pieces a click or a petting cursor must not break into.
  var NO_CLICK = {
    dive: 1, waddle: 1, roamwalk: 1, burst: 1,
    dragged: 1, dragback: 1, gift: 1, hide: 1, surface: 1
  };

  // Calm enough to start something new (a gift, a leaf, a fish…).
  var AT_LEISURE = { idle: 1, swim: 1, bob: 1, look: 1 };

  // ── Ente ──────────────────────────────────────────────────────
  function Duck(engine, model, isBaby) {
    this.e = engine;
    this.model = model;
    this.baby = !!isBaby;
    this.kid = 0.55;          // a duckling's size against mama's; grows with her stage
    this.x = 0; this.y = 0; this.vx = 0; this.vy = 0;
    this.dirF = 1;            // -1..1 → x-Skalierung, erlaubt echtes Drehen
    this.face = 1;            // Zielrichtung (Vorzeichen + Verkürzung bei steilem Kurs)
    this.tilt = 0;            // Neigung des Rumpfs in Schwimmrichtung
    this.spinAcc = 0;         // Cursor-Umkreisungen (Schwindel)
    this.lastAng = null;
    this.state = 'swim'; this.stTime = 0; this.stDur = 0;
    this.phase = Math.random() * TAU;
    this.paddle = Math.random() * TAU;
    this.a = {                // Animationswerte
      headDip: 0, headSide: 0, headRot: 0, eyeOpen: 1, eyeHappy: 0,
      wingFlap: 0, wingLift: 0, lean: 0, squash: 1, submerge: 0,
      blush: 0, sleep: 0, wobble: 0, beakOpen: 0, walk: 0
    };
    this.tgt = {};
    for (var k in this.a) this.tgt[k] = this.a[k];
    this.hopY = 0;            // Sprung-Offset (Landgang, Platzen)
    this.vanish = 0;          // 1 = kurz unsichtbar (geplatzt)
    this.fullness = 0;        // wie vollgefressen (Brotkrumen am Stück)
    this.pet = 0;
    this.petHold = 0;
    this.blinkIn = rand(1.5, 5);
    this.nextIdle = rand(1.5, 4);
    this.peckCd = rand(3, 7);
    this.rippleCd = 0;
    this.actionTick = 0;
    this.trail = [];
  }

  Duck.prototype.radius = function () {
    return 26 * this.e.cfg.size * (this.baby ? this.kid : 1);
  };

  Duck.prototype.setState = function (s, dur) {
    if (this.state === s) return;
    if (this.state === 'goldnap') this.gnInit = false;   // leaving mid-dive
    if (this.state === 'codenap') this.cnInit = false;   // leaving mid-typing
    if (this.state === 'roamwalk') this.rwInit = false;  // leaving mid-walk (follow switched on)
    if (this.state === 'waddle') this.wadInit = this.wadQuacked = this.wadSplash = false;   // picked up mid-walk
    if (this.state === 'leafnudge') this.nudged = false;
    // a popup button during the PLOPP used to leave her invisible for good
    if (this.state === 'burst') { this.vanish = 0; this.burstOh = this.burstPop = this.burstBack = false; }
    if (this.state === 'gift') this.e.finishGiftRun();   // interrupted: the gift still lands
    // free roam keeps its own nap rhythm: how long she sleeps, how long she stays up
    if (this.e.roam && !this.baby && !this.wild) {
      if (s === 'sleep') this.e.roam.wakeIn = rand(45, 120);
      else if (this.state === 'sleep') { this.e.roam.napIn = rand(180, 300); this.e.roam.restT = 60; }
    }
    this.state = s;
    this.stTime = 0;
    this.stDur = dur || 1;
    this.actionTick = 0;
  };

  // Does the cursor disturb her nap or bedtime ritual? Following the cursor,
  // any movement does; in free roam only a cursor that moves close by.
  Duck.prototype.disturbed = function (cdist) {
    if (this.e.pointerIdle >= 0.2) return false;
    return this.e.cfg.follow || this.baby || cdist < this.radius() * 4;
  };

  // The startled bit of waking up, shared by every wake-up path (cursor,
  // scroll, music): a hop out of the gold hoard with coins flying, or a
  // jolt up from the laptop keyboard.
  Duck.prototype.wakeJolt = function () {
    var e = this.e, r = this.radius();
    if (this.hoardNap && e.hoard) {
      this.hopY = r * 0.8;
      e.fx.coinBurst(this.x, this.y - r * 0.5, 6, 0.7);
      e.sound.coins(0.6);
    } else if (this.codeNap && e.laptop) {
      this.hopY = r * 0.45;
      this.a.headDip = 0;               // head snaps up off the keys
      e.sound.key(true);
      e.laptop.jolt = 1;                // the held key lets go
    }
  };

  // Everything a trick remembers about its own progress. Grabbing her or
  // sending her under can cut any of them short.
  Duck.prototype.resetActionFlags = function () {
    this.quacked = this.peckDone = this.dove = this.surfaced = this.dabbleUp = false;
    this.splashed = this.gulped = this.pkbDove = this.pkbUp = this.nudged = false;
    this.tuckKiss = this.tuckHeart = this.dbgAha = this.dbgThanks = false;
    this.burstOh = this.burstPop = this.burstBack = this.cnPuzzled = this.mediaDance = false;
    this.watchT = 0; this.hoverT = 0; this.spinAcc = 0; this.lastAng = null;
    this.bwCalls = 0; this.bwBeak = 0;
  };

  // Can the cursor pick her up right now? Not while she is under water.
  Duck.prototype.grabbable = function () {
    var st = this.state;
    return !this.vanish && this.a.submerge < 0.5 &&
      st !== 'burst' && st !== 'hide' && st !== 'surface' && st !== 'dragged';
  };

  // The water shake-off that ends dabbling, diving, peekaboo & Co. Under
  // reduced motion she simply settles instead of rattling at 5 Hz — the
  // idle picker alone skipped 'shake', but these chained ones slipped through.
  Duck.prototype.shakeOff = function (dur) {
    this.setState(this.e.cfg.reduceMotion ? 'idle' : 'shake', dur);
  };

  // Some models take the scenic route into bed: the tycoon dives into her
  // gold first, the techie falls asleep at her laptop
  Duck.prototype.sleepState = function () {
    if (this.baby) return 'sleep';
    if (this.model.goldNap) return 'goldnap';
    if (this.model.codeNap) return 'codenap';
    return 'sleep';
  };

  Duck.prototype.say = function (txt, color) {
    var h = this.headWorld();
    this.e.fx.exclaim(h.x, h.y - this.radius() * 0.9, txt, color);
  };

  Duck.prototype.headWorld = function () {
    return DuckRender.headWorld(this.model, this.pose());
  };

  Duck.prototype.pose = function () {
    var a = this.a;
    var speed = Math.sqrt(this.vx * this.vx + this.vy * this.vy);
    var bobAmp = this.radius() * (0.055 + Math.min(0.05, speed * 0.00016));
    var dir = this.dirF >= 0 ? Math.max(0.14, this.dirF) : Math.min(-0.14, this.dirF);
    return {
      x: this.x, y: this.y, r: this.radius(), dir: dir, t: this.e.time,
      bob: Math.sin(this.e.time * 2.4 + this.phase) * bobAmp + (a.squash - 1) * this.radius() * 0.3,
      lean: a.lean + this.tilt + Math.sin(this.e.time * 1.9 + this.phase) * 0.018,
      headDip: a.headDip, headSide: a.headSide, headRot: a.headRot,
      eyeOpen: a.eyeOpen, eyeHappy: a.eyeHappy,
      wingFlap: a.wingFlap, wingLift: a.wingLift,
      paddle: this.paddle, squash: a.squash, submerge: a.submerge,
      alpha: this.e.cfg.opacity * (1 - (this.vanish || 0)),
      blush: a.blush, sleep: a.sleep,
      wobble: a.wobble, beakOpen: a.beakOpen,
      walk: a.walk, hop: this.hopY,
      // no own waterline while tucked into the nest or the gold hoard, or
      // while she dangles from the cursor
      water: !this.nesting && !this.hoardNap && this.state !== 'dragged',
      reflection: this.e.cfg.reflection && !this.baby && !this.hoardNap && !this.codeNap &&
        this.state !== 'dragged'
    };
  };

  // Trefferfläche zum Streicheln
  Duck.prototype.hit = function (px, py) {
    var r = this.radius() * (this.model.scale || 1);
    var cx = this.x, cy = this.y - r * 0.75;
    var rx = r * 1.35, ry = r * 1.25;
    var dx = (px - cx) / rx, dy = (py - cy) / ry;
    return dx * dx + dy * dy <= 1;
  };

  // ── Bewegung ──────────────────────────────────────────────────
  Duck.prototype.swim = function (dt, tx, ty, stopDist, boost) {
    var dx = tx - this.x, dy = ty - this.y;
    var dist = Math.sqrt(dx * dx + dy * dy) || 0.0001;
    var cfg = this.e.cfg;
    // Zuschau-Modus: wackelnder Cursor → stehenbleiben und gucken
    if (this.watchT > 0 && !this.baby) {
      this.vx = approach(this.vx, 0, 6, dt);
      this.vy = approach(this.vy, 0, 6, dt);
      return;
    }
    // Nach einem Cursor-Sprung (Fenster/iframe gewechselt) kurz extra flott
    var alert = this.e.alertT > 0 ? 1.3 : 1;
    var maxSpeed = (this.baby ? 520 : 430) * cfg.speed * (boost || 1) * alert;
    if (dist > stopDist) {
      var want = clamp((dist - stopDist) * 3.4, 0, maxSpeed);
      // Sprint, wenn die Ente weit abgehängt wurde — in free roam she takes
      // her wander legs at a leisurely pace instead
      if (dist > 420 && (cfg.follow || this.baby || this.wild ||
          (this.state !== 'swim' && this.state !== 'idle'))) {
        want = Math.min(maxSpeed * 1.9, want * 1.5);
      }
      var ux = dx / dist, uy = dy / dist;
      // Enten schlängeln beim Paddeln leicht seitlich (sanfter bei Reduced Motion)
      var wobAmp = cfg.reduceMotion ? 0.04 : 0.10;
      var wob = Math.sin(this.e.time * 5.5 + this.phase) * wobAmp * Math.min(1, dist / 220);
      var wx = ux * Math.cos(wob) - uy * Math.sin(wob);
      var wy = ux * Math.sin(wob) + uy * Math.cos(wob);
      this.vx = approach(this.vx, wx * want, 5.5 * alert, dt);
      this.vy = approach(this.vy, wy * want, 5.5 * alert, dt);
    } else {
      this.vx = approach(this.vx, 0, 3.2, dt);
      this.vy = approach(this.vy, 0, 3.2, dt);
    }
  };

  Duck.prototype.integrate = function (dt) {
    this.x += this.vx * dt;
    this.y += this.vy * dt;
    if (this.e.blocks.length) {
      // the picture of a playing video is off limits: slide out of it
      var pad = this.radius() * 0.9;
      if (this.e.blocked(this.x, this.y, pad)) {
        var out = this.e.clearOf(this.x, this.y, pad);
        var k = Math.min(1, dt * 9);
        this.x += (out.x - this.x) * k; this.y += (out.y - this.y) * k;
      }
    }
    var speed = Math.sqrt(this.vx * this.vx + this.vy * this.vy);

    // Blickrichtung: die Ente richtet sich nach ihrem echten Kurs.
    // Bei steilem Kurs (fast senkrecht) wird der Körper leicht verkürzt,
    // als sähe man sie von vorn/hinten — wirkt wie echtes Eindrehen.
    if (Math.abs(this.vx) > 16 && speed > 24) {
      var horiz = Math.abs(this.vx) / speed;
      // Nur milde Verkürzung — die Richtung erzählt jetzt die Rumpf-Rotation
      this.face = (this.vx > 0 ? 1 : -1) * (0.72 + 0.28 * Math.min(1, horiz * 1.2));
    } else if (speed < 30) {
      this.face = this.face >= 0 ? 1 : -1;   // im Stand zurück ins volle Profil
    }
    // Bei Tempo dreht sie schneller ein
    this.dirF = approach(this.dirF, this.face, 8 + Math.min(6, speed * 0.01), dt);

    // Kehrtwende bei Fahrt → kleiner Drift-Schwall
    var sgn = this.face >= 0 ? 1 : -1;
    if (this._faceSgn === undefined) this._faceSgn = sgn;
    if (sgn !== this._faceSgn) {
      this._faceSgn = sgn;
      if (speed > 170 && this.e.cfg.effects && !this.baby) {
        var r0 = this.radius();
        this.e.fx.ripple(this.x, this.y, r0 * 0.3, r0 * 1.7, 1.0, 'rgba(255,255,255,0.5)', 1.8);
        for (var wd = 0; wd < 3; wd++) {
          this.e.fx.droplet(this.x - sgn * r0 * 0.6, this.y - 2,
            -sgn * rand(40, 140), -rand(40, 120), rand(1.0, 1.8));
        }
      }
    }

    // Voller Kurs: der ganze Rumpf dreht sich in die Schwimmrichtung.
    // Senkrecht nach oben/unten = Schnabel voraus (bis ~72°), im Stand
    // pendelt sie zurück in die Waagerechte.
    var tgtTilt = 0;
    if (speed > 26) {
      tgtTilt = Math.atan2(this.vy, Math.abs(this.vx)) * clamp((speed - 26) / 110, 0, 1);
    }
    this.tilt = approach(this.tilt, clamp(tgtTilt, -1.25, 1.25), 8, dt);

    // Paddeln schneller bei Tempo
    this.paddle += dt * (2.2 + speed * 0.022);

    // Am Rand bleiben — wilde Enten dürfen raus, sie ziehen ja weiter
    if (!this.wild) {
      var m = this.radius() * 1.2;
      this.x = clamp(this.x, -m, this.e.w + m);
      this.y = clamp(this.y, m * 0.6, this.e.h + m);
    }
    return speed;
  };

  // ── Verhalten ─────────────────────────────────────────────────
  Duck.prototype.update = function (dt) {
    var e = this.e, cfg = e.cfg, a = this.a, t = this.tgt;
    var px = e.px, py = e.py;
    this.stTime += dt;

    // Zielwerte je Frame neu setzen (Standard = entspannt schwimmen)
    t.headDip = 0; t.headSide = 0; t.headRot = 0; t.eyeHappy = 0;
    t.wingFlap = 0; t.wingLift = 0; t.lean = 0; t.squash = 1;
    t.submerge = 0; t.blush = 0; t.sleep = 0; t.wobble = 0;
    t.beakOpen = 0; t.eyeOpen = 1; t.walk = 0;
    // Sprung-Offset klingt ab, falls ihn kein Zustand setzt
    this.hopY *= Math.max(0, 1 - dt * 14);
    // Bäuchlein leert sich mit der Zeit von selbst
    this.fullness = Math.max(0, this.fullness - dt * 0.22);

    // Movement goal: the cursor — or, in free roam, her own wander goal.
    // `dist` is the distance to that goal; reactions that need real
    // closeness (petting, pecking, dizziness, dance) use `cdist`, the
    // distance to the true cursor, which is the same thing when following.
    var roam = (!cfg.follow && !this.baby && e.roam) ? e.roam : null;
    var gx = roam ? roam.x : px, gy = roam ? roam.y : py;
    if (e.blocks.length) {
      // a video in the way: she waits at its rim (and watches the cursor)
      var cl = e.clearOf(gx, gy, this.radius() * 0.9, this.x, this.y);
      gx = cl.x; gy = cl.y;
    }
    var dx = gx - this.x, dy = gy - this.y;
    var dist = Math.sqrt(dx * dx + dy * dy);
    var cdx = px - this.x, cdy = py - this.y;
    var cdist = roam ? Math.sqrt(cdx * cdx + cdy * cdy) : dist;
    var r = this.radius();
    // user-set keep-away distance so she doesn't sit on the text being read
    var stopDist = r * 1.9 * (this.baby ? 1 : clamp(cfg.distance || 1, 1, 3));
    // in free roam she goes all the way to her goal
    var goalStop = roam ? r * 0.35 : stopDist;
    var st = this.state;

    // ── Streicheln erkennen ─────────────────────────────────
    // (nicht beim Tauchen, an Land oder mitten im Platzen)
    var inside = this.hit(px, py);
    var petting = inside && e.pointerSpeed > 55 && !NO_CLICK[st];
    if (petting) {
      if (e.pointerSpeed > 2100 && this.pet < 0.15 && st !== 'startle') {
        this.setState('startle', 0.8);
        this.vx += (this.x - px) * 2.4; this.vy += (this.y - py) * 2.4 - 60;
        e.fx.feather(this.x, this.y - r, this.model.belly);
        e.fx.feather(this.x + 6, this.y - r * 1.2, this.model.body);
        e.fx.splash(this.x, this.y, 0.7);
        this.say('!', '#ff6b4a');
        e.sound.quack(this.model.quackPitch * 1.5);
        e.stats.startles = (e.stats.startles || 0) + 1;
        e.saveStats();
      } else if (st !== 'startle') {
        this.setState('pet', 99);
        this.pet = clamp(this.pet + dt * 0.85, 0, 1.0001);
        this.petHold = 0.35;
        if (Math.random() < dt * 2.2) {
          e.fx.heart(this.x + rand(-r * 0.7, r * 0.7), this.y - r * 1.6, rand(4.5, 7) * cfg.size);
        }
        if (this.pet >= 1) {
          this.pet = 0.25;
          if (cfg.duckName) this.say(String(cfg.duckName).slice(0, 24), '#e04b7a');
          e.stats.pets++;
          e.saveStats();
          for (var i = 0; i < 5; i++) e.fx.heart(this.x + rand(-r, r), this.y - r * 1.4, rand(6, 9) * cfg.size);
          e.fx.sparkle(this.x, this.y - r * 1.4, '#ffd6e4', 8);
          e.sound.quack(this.model.quackPitch * 1.15, true);
          if (this.model.confetti) e.fx.confetti(this.x, this.y - r * 1.5);
        }
      }
    } else {
      this.petHold -= dt;
      this.pet = Math.max(0, this.pet - dt * (this.petHold > 0 ? 0.12 : 0.7));
      if (st === 'pet' && this.petHold <= 0) this.setState(dist > (roam ? r : stopDist * 1.4) ? 'swim' : 'idle', 1);
    }

    // ── Aufmerksamer Blick: Kopfwinkel zum Cursor ──────────
    // Im lokalen Rahmen der Ente (+x = Blickrichtung): deutlich sichtbare
    // Kopfneigung zum Cursor. Zustände dürfen das überschreiben.
    // Beim Tippen/Markieren guckt sie stattdessen zum Text (nur Mama).
    // Roaming, a far-away cursor is not worth a look: she watches her way.
    var farCursor = roam && cdist > 420;
    var lx = (e.typeT > 0 && !this.baby) ? e.typeX : (farCursor ? gx : px);
    var ly = (e.typeT > 0 && !this.baby) ? e.typeY : (farCursor ? gy : py);
    var lookX = (lx - this.x) * (this.dirF >= 0 ? 1 : -1);
    var lookY = ly - (this.y - r * 1.55);
    this.lookAng = clamp(Math.atan2(lookY, Math.max(lookX, r * 0.8)), -0.55, 0.6);

    // ── Abgehängt? Spielerei abbrechen und hinterher ───────
    st = this.state;
    // In aufmerksamen Zuständen dreht sie sich immer zum Cursor
    // (roaming only to a cursor nearby — otherwise she keeps her heading)
    var turnDx = farCursor ? 0 : cdx;
    if ((st === 'idle' || st === 'look' || st === 'bob' || st === 'quack') &&
        Math.abs(turnDx) > r * 0.55) {
      this.face = turnDx > 0 ? 1 : -1;
    }
    if (!roam && INTERRUPTIBLE[st] && dist > stopDist * 3 && e.pointerSpeed > 60) {
      this.quacked = false; this.peckDone = false; this.dove = false;
      this.surfaced = false; this.dabbleUp = false; this.splashed = false;
      this.setState('swim', 1);
      st = 'swim';
    }
    // Cursor macht einen großen Sprung (Fenster/iframe gewechselt) → kurz aufmerken
    if (!this.baby && !roam && e.alertPing && dist > 260 && !NO_CLICK[st] &&
        st !== 'sleep' && st !== 'goldnap' && st !== 'codenap' && st !== 'pet' &&
        st !== 'startle' && st !== 'burst') {
      this.say('!', '#4a90d9');
    }

    // ── Schwindel: Cursor kreist um die Ente ───────────────
    if (!this.baby) {
      var circleable = st === 'idle' || st === 'swim' || st === 'bob' || st === 'look';
      if (circleable && cdist > r * 0.8 && cdist < r * 7 && e.pointerSpeed > 140) {
        var ang = Math.atan2(cdy, cdx);
        if (this.lastAng != null) {
          var dAng = ang - this.lastAng;
          if (dAng > Math.PI) dAng -= TAU; else if (dAng < -Math.PI) dAng += TAU;
          if (Math.abs(dAng) < 1.0) this.spinAcc += dAng;
        }
        this.lastAng = ang;
      } else {
        this.lastAng = null;
      }
      this.spinAcc *= Math.max(0, 1 - dt * 0.55);   // verklingt von selbst
      if (circleable && Math.abs(this.spinAcc) > TAU * 1.7) {
        this.dizzyDir = this.spinAcc >= 0 ? 1 : -1;
        this.spinAcc = 0;
        this.setState('dizzy', 2.4);
        e.sound.quack(this.model.quackPitch * 0.75);
        st = 'dizzy';
      }

      var attentive = st === 'idle' || st === 'swim' || st === 'bob' || st === 'look' || st === 'quack';
      // Wackelnder Cursor: erst mal innehalten und zuschauen (Vorfreude) —
      // sonst schwimmt sie mitten ins Gewackel und landet beim Streicheln.
      if ((st === 'idle' || st === 'swim') && e.wiggleN >= 2 && !inside && cdist < 340) {
        this.watchT = 0.45;
      }
      this.watchT = Math.max(0, (this.watchT || 0) - dt);
      // Tanz-Aufforderung: Cursor wackelt schnell hin und her in ihrer Nähe.
      // spinAcc-Guard: wer kreist, will den Schwindel, kein Tänzchen.
      if (attentive && e.wiggleN >= 4 && !inside && cdist < 420 &&
          Math.abs(this.spinAcc) < TAU * 0.5) {
        e.wiggleN = 0;
        this.setState('dance', rand(2.6, 3.4));
        e.sound.quack(this.model.quackPitch * 1.2, true);
        st = 'dance';
      }
      // Kuckuck: Cursor ruht auf ihr (ohne Streichel-Gewackel) → kurz abtauchen.
      // Ein zwischenzeitliches Picken setzt den Zähler nicht zurück.
      if (inside && e.pointerSpeed < 40 && (attentive || st === 'peck')) {
        this.hoverT = (this.hoverT || 0) + dt;
      } else {
        this.hoverT = 0;
      }
      if (this.hoverT > 1.2 && attentive) {
        this.hoverT = 0;
        this.pkbDove = false; this.pkbUp = false;
        this.setState('peekaboo', 2.4);
        st = 'peekaboo';
      }

      // Ziemlich vollgefressen? Hicks als Vorwarnung vorm Platzen.
      if (this.fullness >= 5 && (st === 'idle' || st === 'swim' || st === 'feed')) {
        this.hicCd = (this.hicCd || 0) - dt;
        if (this.hicCd <= 0) {
          this.hicCd = rand(1.6, 2.8);
          a.squash = 1.12;
          a.beakOpen = 0.5;
          this.say('hicks!', '#c98a2e');
          e.fx.bubble(this.x + rand(-6, 6), this.y - r * 0.4);
          e.sound.quack(this.model.quackPitch * 1.5);
        }
      }
    }

    // ── Page media playing → she grooves along ───────────────
    // Dances in rounds with short breathers; the first beat even wakes
    // her, and when the music stops so does she.
    if (!this.baby) {
      if (e.musicOn) {
        if (e.mediaPing) {
          e.mediaPing = false;
          if (st === 'sleep' || st === 'goldnap' || st === 'codenap' || st === 'tuckin') {
            this.wakeJolt();
            this.setState('wake', 0.7);
            this.say('♪', '#4a90d9');
            st = 'wake';
          }
          this.grooveCd = 0.8;
        }
        this.grooveCd = (this.grooveCd || 0) - dt;
        // music beats preening & co.: any interruptible pastime gives way
        var groovy = st === 'idle' || (INTERRUPTIBLE[st] && st !== 'dance') ||
          (st === 'swim' && (roam || dist < stopDist * 2.5));
        if (groovy && this.grooveCd <= 0) {
          this.mediaDance = true;
          this.setState('dance', rand(3.2, 4.6));
          st = 'dance';
        }
      } else if (this.mediaDance && st === 'dance') {
        this.mediaDance = false;
        this.setState('idle', 1);
        st = 'idle';
      }
      if (st !== 'dance') this.mediaDance = false;
    }

    switch (st) {
      case 'dragged': {
        // Picked up by the scruff: she dangles from the cursor, legs going,
        // wings going, and tells you exactly what she thinks of this.
        var grab = e.drag;
        if (!grab || !grab.active) { this.setState('swim', 1); break; }
        // the legs lift the body by walk * 0.9 r; compensate so the spot you
        // grabbed stays under the cursor. Through vx/vy, so heading still works.
        var calmDrag = cfg.reduceMotion;
        this.vx = (px + grab.offX - this.x) * 20;
        this.vy = (py + grab.offY + a.walk * r * 0.9 - this.y) * 20;
        this.hopY = 0;
        t.walk = 1;
        this.paddle += dt * (calmDrag ? 6 : 15);
        t.wingFlap = calmDrag ? 0.3 : Math.abs(Math.sin(e.time * 17));
        t.wobble = calmDrag ? 0 : Math.sin(e.time * 21) * 0.4;
        t.lean = Math.sin(e.time * 3.1) * (calmDrag ? 0.03 : 0.12);
        t.headRot = -0.3 + Math.sin(e.time * 7) * 0.08;
        this.actionTick -= dt;
        if (this.actionTick <= 0) {
          this.actionTick = rand(0.75, 1.3);
          this.dragBeak = 0.3;
          e.sound.quack(this.model.quackPitch * rand(1.25, 1.5));
          this.say(pick(['!!', '?!', '#@!', '!']), '#ff6b4a');
          if (cfg.effects) e.fx.feather(this.x + rand(-r, r) * 0.6, this.y - r * rand(0.4, 1.2), this.model.belly);
        }
        this.dragBeak = Math.max(0, (this.dragBeak || 0) - dt);
        t.beakOpen = this.dragBeak > 0 ? 0.95 : 0.12;
        if (cfg.effects && !calmDrag && Math.random() < dt * 5) {
          e.fx.droplet(this.x + rand(-r, r) * 0.5, this.y + rand(-2, 4), rand(-14, 14), rand(30, 80), rand(0.9, 1.6));
        }
        break;
      }

      case 'dragback': {
        // Set down again: nose in the air, straight back to her old spot —
        // only then does she take notice of the cursor again.
        var home = this.dragHome;
        if (!home) { this.setState('idle', 1); break; }
        var hm = r * 1.2;
        var homeX = clamp(home.x, hm, Math.max(hm, e.w - hm));
        var homeY = clamp(home.y, hm, Math.max(hm, e.h - hm));
        this.swim(dt, homeX, homeY, r * 0.15, 1.25);
        t.headRot = -0.2; t.eyeOpen = 0.72;
        t.wingLift = clamp(this.stTime < 0.5 ? 0.5 - this.stTime : 0, 0, 0.5);
        if (!this.dragHmpf && this.stTime > 0.4) {
          this.dragHmpf = true;
          this.say('hmpf', '#c0392b');
          e.sound.quack(this.model.quackPitch * 0.9);
        }
        if (Math.hypot(homeX - this.x, homeY - this.y) < r * 0.5 || this.stTime > this.stDur) {
          this.dragHome = null; this.dragHmpf = false;
          this.shakeOff(0.8);
        }
        break;
      }

      case 'hide':
        // Esc: down she goes. Engine.step() parks the whole scene once it is empty.
        t.submerge = 1; t.lean = 0.3;
        this.vx = approach(this.vx, 0, 5, dt);
        this.vy = approach(this.vy, 0, 5, dt);
        this.actionTick -= dt;
        if (this.actionTick <= 0 && !this.vanish) {
          this.actionTick = 0.12;
          e.fx.bubble(this.x + rand(-r * 0.6, r * 0.6), this.y - rand(0, 6));
        }
        if (this.stTime > 0.55) this.vanish = 1;
        break;

      case 'surface':
        // Esc again: back up beside the cursor
        t.eyeHappy = 1; t.headRot = -0.12;
        this.vx = approach(this.vx, 0, 4, dt);
        this.vy = approach(this.vy, 0, 4, dt);
        if (!this.surfaced) {
          this.surfaced = true;
          e.fx.splash(this.x, this.y, 1.1);
          e.sound.splash(0.9);
          e.sound.quack(this.model.quackPitch * 1.2, true);
          this.say('!', '#59b6f7');
        }
        if (this.stTime > this.stDur) { this.surfaced = false; this.shakeOff(0.7); }
        break;

      case 'gift': {
        // First visit of the day: down she goes and comes up beside the
        // cursor with something in her beak, shows it off and sets it on the
        // water. Under reduced motion she skips the dive.
        var job = this.giftRun;
        if (!job) { this.setState('idle', 1); break; }
        job.t += dt;
        if (job.phase === 'down') {
          t.submerge = 1; t.lean = 0.4;
          this.vx = approach(this.vx, 0, 4, dt);
          this.vy = approach(this.vy, 0, 4, dt);
          if (!job.splashed) {
            job.splashed = true;
            e.fx.splash(this.x, this.y, 1);
            e.sound.splash(0.8);
          }
          if (job.t > 0.7) {
            var gSide = px > e.w - r * 5 ? -1 : (px < r * 5 ? 1 : (this.x < px ? -1 : 1));
            var gKeep = stopDist * 1.1;
            this.x = clamp(px + gSide * gKeep, r * 1.5, Math.max(r * 1.5, e.w - r * 1.5));
            this.y = clamp(py + r * 0.5, r * 2.2, Math.max(r * 2.2, e.h - r * 1.2));
            this.vx = 0; this.vy = 0;
            this.carry = job.id;
            e.fx.splash(this.x, this.y, 1.1);
            e.sound.splash(0.9);
            job.phase = 'up'; job.t = 0;
          }
        } else if (job.phase === 'up') {
          t.eyeHappy = 1; t.headRot = -0.25;
          this.vx = approach(this.vx, 0, 4, dt);
          this.vy = approach(this.vy, 0, 4, dt);
          if (job.t > 0.55) { job.phase = 'show'; job.t = 0; }
        } else if (job.phase === 'show') {
          // beak up, proud as anything
          if (Math.abs(cdx) > r * 0.4) this.face = cdx > 0 ? 1 : -1;
          t.headRot = -0.42; t.wingLift = 0.45; t.eyeHappy = 1;
          t.squash = 1 + Math.sin(job.t * 9) * 0.03;
          this.vx = approach(this.vx, 0, 4, dt);
          this.vy = approach(this.vy, 0, 4, dt);
          if (cfg.effects && Math.random() < dt * 7) {
            var hg = this.headWorld();
            e.fx.sparkle(hg.x + this.dirF * r * 0.9 + rand(-8, 8), hg.y + rand(-8, 8), '#fff3b0', rand(3, 5));
          }
          if (job.t > 0.85) { job.phase = 'place'; job.t = 0; }
        } else {
          // a bow toward the cursor, and there it floats
          var pk2 = clamp(job.t / 0.55, 0, 1);
          t.headDip = Math.sin(pk2 * Math.PI) * 0.6; t.lean = Math.sin(pk2 * Math.PI) * 0.16;
          t.eyeHappy = 1;
          if (pk2 > 0.55 && this.carry) e.placeGift();
          if (pk2 >= 1) { this.giftRun = null; this.setState('idle', 1); }
        }
        break;
      }

      case 'leafnudge': {
        // A leaf drifting past gets a good-natured tap with the beak.
        var nl = e.leaf;
        if (!nl || nl.on) { this.nudged = false; this.setState('idle', 1); break; }
        var nSide = nl.x >= this.x ? 1 : -1;
        this.face = nSide;
        this.swim(dt, nl.x - nSide * r * 1.05, nl.y, r * 0.2, 0.5);
        var lk = this.stTime / this.stDur;
        var tap = Math.sin(clamp(lk * 1.6, 0, 1) * Math.PI);
        t.headDip = tap * 0.55; t.lean = tap * 0.12; t.headRot = 0.08;
        if (!this.nudged && lk > 0.3) {
          this.nudged = true;
          nl.vx += nSide * rand(20, 34);
          nl.vy += rand(-9, 9);
          if (!cfg.reduceMotion) nl.spin += nSide * rand(0.8, 1.6);
          nl.cd = 6;
          e.fx.ripple(nl.x, nl.y, 2, 18, 0.7, 'rgba(255,255,255,0.5)', 1.4);
          e.sound.peck();
          e.stats.leaves = (e.stats.leaves || 0) + 1;
          e.saveStats();
          if (Math.random() < 0.4) this.say('♪', '#c98a2e');
        }
        if (this.stTime > this.stDur) { this.nudged = false; this.setState('idle', 1); }
        break;
      }

      case 'birdwatch': {
        // Birds overhead: she stops, follows them with her beak and, once they
        // have passed, calls after them. Twice, the second time with feeling.
        var flk = e.flock;
        if (!flk || this.stTime > this.stDur) { this.bwCalls = 0; this.setState('idle', 1); break; }
        this.vx = approach(this.vx, 0, 4, dt);
        this.vy = approach(this.vy, 0, 4, dt);
        var bdx = flk.x - this.x;
        if (Math.abs(bdx) > r * 0.6) this.face = bdx > 0 ? 1 : -1;
        var upAng = Math.atan2(flk.y - (this.y - r * 1.55), Math.max(Math.abs(bdx), r * 0.8));
        t.headRot = clamp(upAng, -0.62, 0.1);
        t.wingLift = 0.15;
        this.bwNext = Math.max(0, (this.bwNext || 0) - dt);
        var away = bdx * flk.dir > r * 2 || flk.prog > 0.7;
        if (away && this.bwCalls < 2 && this.bwNext <= 0) {
          this.bwCalls = (this.bwCalls || 0) + 1;
          this.bwBeak = 0.5;
          this.bwNext = 1.25;
          var second = this.bwCalls === 2;
          e.sound.quack(this.model.quackPitch * (second ? 1.1 : 1), second);
          var hb = this.headWorld();
          e.fx.note(hb.x + this.dirF * r * 0.5, hb.y - r * 0.4);
          if (second && this.model.confetti) e.fx.confetti(hb.x, hb.y);
          if (this.bwCalls === 1) {
            flk.called = true;
            e.stats.flocks = (e.stats.flocks || 0) + 1;
            e.saveStats();
          }
        }
        this.bwBeak = Math.max(0, (this.bwBeak || 0) - dt);
        if (this.bwBeak > 0) {
          var call = Math.sin((1 - this.bwBeak / 0.5) * Math.PI);
          t.beakOpen = call * 0.9;
          t.headRot -= call * 0.12;
          t.squash = 1 + call * 0.05;
          // the second call comes with a wave (not under reduced motion)
          if (this.bwCalls === 2 && !cfg.reduceMotion) t.wingFlap = Math.abs(Math.sin(e.time * 15)) * call;
        }
        break;
      }

      case 'pet':
        t.eyeHappy = 1; t.blush = clamp(this.pet * 1.6, 0, 1);
        t.wobble = Math.sin(e.time * 15) * 0.55 * clamp(this.pet * 2, 0, 1);
        t.squash = 1 + Math.sin(e.time * 15) * 0.05;
        t.wingLift = 0.25 + this.pet * 0.35;
        t.headRot = -0.18;
        this.swim(dt, px, py, r * 1.2, 0.35);
        break;

      case 'startle':
        t.eyeOpen = 1; t.wingFlap = 1 - this.stTime / this.stDur;
        t.headRot = -0.45; t.beakOpen = clamp(1 - this.stTime * 2.2, 0, 1);
        t.squash = 1 + Math.max(0, 0.16 - this.stTime * 0.3);
        this.vx = approach(this.vx, 0, 2.2, dt);
        this.vy = approach(this.vy, 0, 2.2, dt);
        if (this.stTime > this.stDur) this.setState('swim', 1);
        break;

      case 'peck':
        // Erst zum Cursor hindrehen, sonst pickt sie ins Leere
        if (Math.abs(dx) > r * 0.4) this.face = dx > 0 ? 1 : -1;
        // Kopf schnellt zum Cursor
        var k = this.stTime / this.stDur;
        var dip = k < 0.28 ? (k / 0.28) : k < 0.5 ? 1 : clamp(1 - (k - 0.5) / 0.5, 0, 1);
        t.headDip = dip;
        t.lean = dip * 0.13;
        t.beakOpen = k < 0.3 ? 0.5 * (k / 0.3) : 0.1;
        if (!this.peckDone && k >= 0.28) {
          this.peckDone = true;
          var h = this.headWorld();
          e.fx.ripple(px, py + 2, 3, 26, 0.6, 'rgba(255,255,255,0.7)', 2);
          for (var s = 0; s < 4; s++) e.fx.sparkle(px + rand(-6, 6), py + rand(-6, 6), '#fff3b0', rand(3, 6));
          e.fx.droplet(h.x, h.y, rand(-40, 40), -rand(40, 90), 2, 'rgba(200,235,255,0.9)');
          e.sound.peck();
          e.stats.pecks++;
          e.saveStats();
          if (Math.random() < 0.25) this.say(pick(['nom', 'quak', '♪']), '#4a90d9');
        }
        this.swim(dt, px, py, r * 1.5, 0.5);
        if (this.stTime > this.stDur) { this.setState('idle', 1); this.peckCd = rand(4, 9) / cfg.playfulness; }
        break;

      case 'sleep':
        t.sleep = 1; t.eyeOpen = 0; t.headRot = 0.12;
        t.squash = 1 + Math.sin(e.time * 1.2) * 0.03;
        this.actionTick -= dt;
        if (this.actionTick <= 0) {
          this.actionTick = 1.6;
          var hz = this.headWorld();
          e.fx.zzz(hz.x + r * 0.3, hz.y - r * 0.5);
          if (this.hoardNap && e.hoard) {
            // bedded in gold: she dreams in glitter
            e.fx.sparkle(e.hoard.x + rand(-0.7, 0.7) * e.hoard.r,
              e.hoard.y - rand(0.15, 0.8) * e.hoard.r, '#ffe9a8', rand(3, 6));
          } else if (this.codeNap && e.laptop) {
            // the screen keeps her company (the glow is drawn with the laptop)
          } else if (e.isNight()) {
            // nachts träumt sie in Sternchen
            e.fx.sparkle(hz.x - r * rand(0.1, 0.6), hz.y - r * rand(0.6, 1.2), '#b9c8ff', rand(3, 5));
          }
          // und wenn die Küken im Nest liegen, träumt sie von ihnen
          if (e.nest && !e.nest.sink && Math.random() < 0.4) {
            e.fx.heart(e.nest.x + rand(-8, 8), e.nest.y - e.nest.r * 0.85, rand(4, 6) * cfg.size);
          }
        }
        if (this.hoardNap && e.hoard) {
          // stay snuggled into the hoard's crater
          this.vx = 0; this.vy = 0;
          this.x = approach(this.x, e.hoard.x, 6, dt);
          this.y = approach(this.y, e.hoard.y + 1, 6, dt);
        } else if (this.codeNap && e.laptop) {
          // face on the keys: stays seated, the head resting on the near end
          // of the keyboard (low enough to lie on it, never below the deck)
          var lpS = e.laptop;
          this.vx = 0; this.vy = 0;
          this.x = approach(this.x, lpS.x + lpS.side * (lpS.r * 0.95 + r * 0.4), 6, dt);
          this.y = approach(this.y, lpS.y + lpS.r * 0.06, 6, dt);
          this.face = lpS.x > this.x ? 1 : -1;
          t.headDip = 0.55; t.headRot = 0.3; t.sleep = 0.35;
        } else {
          this.vx = approach(this.vx, 0, 1.5, dt);
          this.vy = approach(this.vy, 0, 1.5, dt);
        }
        // Following: any cursor movement wakes her (or drifting far off).
        // Roaming: only a cursor moving close by, or her own alarm clock.
        var woken = roam
          ? (this.disturbed(cdist) || roam.wakeIn <= 0)
          : (e.pointerIdle < 0.2 || (!this.hoardNap && !this.codeNap && dist > Math.max(r * 4, stopDist * 1.3)));
        if (woken) {
          if (this.hoardNap && e.hoard) this.vx = (px > this.x ? 1 : -1) * 90;
          this.wakeJolt();
          this.setState('wake', 0.7);
          this.say('!', '#ffb03d');
          e.sound.quack(this.model.quackPitch * 0.9);
        }
        break;

      case 'goldnap': {
        // Tycoon bedtime: a gold hoard rises beside her, she paddles over,
        // takes a gleeful leap and dives in — Scrooge style — then sleeps
        // buried in coins (the 'sleep' state with hoardNap set).
        if (!this.gnInit) { this.gnInit = true; this.gnPhase = 'go'; this.gnSide = 0; }
        if (this.disturbed(cdist)) {   // cursor moved → bedtime cancelled
          this.setState('swim', 1);
          break;
        }
        var hd = e.hoard;
        if (!hd) {
          // hoard spawns in the next engine step — drift until it's there
          this.vx = approach(this.vx, 0, 3, dt);
          this.vy = approach(this.vy, 0, 3, dt);
          break;
        }
        if (!this.gnSide) this.gnSide = this.x < hd.x ? -1 : 1;
        if (this.gnPhase === 'go') {
          var gx = hd.x + this.gnSide * (hd.r * 1.08 + r * 0.5);
          this.swim(dt, gx, hd.y, 5, 0.85);
          if (Math.abs(hd.x - this.x) > r * 0.3) this.face = hd.x > this.x ? 1 : -1;
          t.eyeHappy = hd.appear;        // she can hardly wait
          t.headRot = -0.08;
          if (hd.appear > 0.85 && Math.hypot(gx - this.x, hd.y - this.y) < r * 0.6) {
            this.gnPhase = 'leap';
            this.gnT = 0;
            this.gnX0 = this.x; this.gnY0 = this.y;
            this.vx = 0; this.vy = 0;
            this.say('$', '#d9a316');
            e.sound.quack(this.model.quackPitch * 1.2, true);
          }
        } else {
          // ballistic little arc from the rim into the crater
          var LT = 0.6;
          this.gnT += dt;
          var gk = clamp(this.gnT / LT, 0, 1);
          var ge = gk * gk * (3 - 2 * gk);   // smoothstep
          this.x = this.gnX0 + (hd.x - this.gnX0) * ge;
          this.y = this.gnY0 + (hd.y + 1 - this.gnY0) * ge;
          this.hopY = Math.sin(gk * Math.PI) * (r * 1.1 + hd.r * 0.45);
          this.vx = 0; this.vy = 0;
          t.walk = 1;                       // legs out, wings spread — wheee
          t.wingFlap = Math.sin(gk * Math.PI);
          t.eyeHappy = 1;
          t.beakOpen = 0.4 * Math.sin(gk * Math.PI);
          t.lean = -this.gnSide * 0.35 * Math.sin(gk * Math.PI);
          if (gk >= 1) {
            this.gnInit = false;
            this.hoardNap = true;
            this.hopY = 0;
            this.a.squash = 1.16;           // landing squish
            e.fx.coinBurst(hd.x, hd.y - hd.r * 0.35, 12, 1);
            e.fx.ripple(hd.x, hd.y + hd.r * 0.2, 6, hd.r * 1.5, 1.0, 'rgba(255,255,255,0.45)', 1.8);
            e.sound.coins(1.2);
            e.stats.goldNaps = (e.stats.goldNaps || 0) + 1;
            e.saveStats();
            this.setState('sleep', 99);
          }
        }
        break;
      }

      case 'codenap': {
        // Techie bedtime: her laptop rises beside her, she paddles over,
        // types a few more lines with drooping eyes, nods off and lands
        // face first on the keyboard — then sleeps there (the 'sleep'
        // state with codeNap set) while the screen runs its screensaver.
        if (!this.cnInit) {
          this.cnInit = true; this.cnPhase = 'go'; this.cnT = 0;
          this.cnBuilt = this.cnGrumbled = this.cnNodSaid = false;
        }
        if (this.disturbed(cdist)) {   // cursor came by → bedtime cancelled
          this.setState('swim', 1);
          break;
        }
        var lp = e.laptop;
        if (!lp) {
          // laptop rises in the next engine step — drift until it's there
          this.vx = approach(this.vx, 0, 3, dt);
          this.vy = approach(this.vy, 0, 3, dt);
          break;
        }
        var seatX = lp.x + lp.side * (lp.r * 0.95 + r * 0.4);
        var seatY = lp.y + lp.r * 0.06;
        if (this.cnPhase === 'go') {
          this.swim(dt, seatX, seatY, 5, 0.85);
          if (Math.abs(lp.x - this.x) > r * 0.3) this.face = lp.x > this.x ? 1 : -1;
          t.eyeOpen = 0.7; t.headRot = -0.05;
          if (lp.appear > 0.85 && Math.hypot(seatX - this.x, seatY - this.y) < r * 0.6) {
            this.cnPhase = 'type'; this.cnT = 0; this.cnDur = rand(4.2, 6);
            this.vx = 0; this.vy = 0;
          }
          break;
        }
        // seated: stay put, face the screen
        this.vx = 0; this.vy = 0;
        this.x = approach(this.x, seatX, 8, dt);
        this.y = approach(this.y, seatY, 8, dt);
        this.face = lp.x > this.x ? 1 : -1;
        this.cnT += dt;
        if (this.cnPhase === 'type') {
          var tk = clamp(this.cnT / this.cnDur, 0, 1);
          var tired = tk * tk;   // she fades faster toward the end
          // keystrokes in little bursts: the head bobs and a wing taps along
          this.keyCd = (this.keyCd || 0) - dt;
          if (this.keyCd <= 0) {
            this.keyCd = (0.1 + tired * 0.25) * rand(0.6, 1.5);
            e.sound.key();
            lp.keyPulse = 1;
            e.laptopType(lp);
          }
          t.headDip = 0.3 + lp.keyPulse * 0.12 + tired * 0.28;
          t.headRot = 0.08;
          t.wingLift = 0.3; t.wingFlap = lp.keyPulse * 0.22;
          t.eyeOpen = 1 - tired * 0.7;
          // the build in the middle: a bar sweeps, then a tick or a cross
          if (!this.cnBuilt && tk > 0.45) { this.cnBuilt = true; e.laptopBuild(lp); }
          if (lp.badge > 0 && !lp.badgeOk && !this.cnGrumbled) {
            this.cnGrumbled = true;
            this.say('hmpf', '#c0392b');
          }
          if (tk >= 1) { this.cnPhase = 'doze'; this.cnT = 0; }
        } else {
          // doze: the head sinks in three nods, jerking back up each time,
          // then the face lands on the keys
          var NOD = 0.5;
          if (this.cnT < NOD * 3) {
            var nk = (this.cnT % NOD) / NOD, nn = Math.floor(this.cnT / NOD);
            t.headDip = 0.35 + nn * 0.08 + nk * nk * 0.25;
            t.eyeOpen = 0.35 - nk * 0.3;
            t.headRot = 0.1;
            t.wingLift = 0.25;
            if (nk < 0.1) this.cnNodSaid = false;
            if (nk > 0.92 && !this.cnNodSaid) {
              this.cnNodSaid = true;
              if (nn === 1) this.say('!', '#ffb03d');
            }
          } else {
            // face-plant: a held key floods the screen, key caps fly
            this.a.headDip = 0.8; this.a.squash = 1.14; this.a.eyeOpen = 0;
            e.sound.key(true);
            lp.flood = 0.001;
            lp.keyPulse = 1;
            if (cfg.effects) {
              var hk = this.headWorld();
              for (var kc = 0; kc < 4; kc++) e.fx.keycap(hk.x + rand(-10, 10), hk.y + 4);
            }
            e.stats.codeNaps = (e.stats.codeNaps || 0) + 1;
            e.saveStats();
            this.cnInit = false;
            this.codeNap = true;
            this.setState('sleep', 99);
          }
        }
        break;
      }

      case 'debug': {
        // Rubber-duck debugging: a little rubber duck rises in front of
        // her, she explains the bug (nodding, muttering, … ? !), the duck
        // squeaks, she gets it (💡) and the duck sinks away again.
        var bd = e.buddy;
        if (!bd) {
          this.vx = approach(this.vx, 0, 4, dt);
          this.vy = approach(this.vy, 0, 4, dt);
          break;
        }
        this.vx = approach(this.vx, 0, 4, dt);
        this.vy = approach(this.vy, 0, 4, dt);
        if (Math.abs(bd.x - this.x) > r * 0.3) this.face = bd.x > this.x ? 1 : -1;
        var dgk = this.stTime / this.stDur;
        if (dgk < 0.7) {
          // explaining, with pauses for thought
          var talk = Math.sin(this.stTime * 1.7) > -0.2 ? 1 : 0.15;
          t.headRot = -0.1 + Math.sin(this.stTime * 5.5) * 0.14 * talk;
          t.beakOpen = Math.max(0, Math.sin(this.stTime * 11)) * 0.35 * talk;
          t.wingLift = 0.35 + Math.max(0, Math.sin(this.stTime * 2.7)) * 0.3;
          this.actionTick -= dt;
          if (this.actionTick <= 0) {
            this.actionTick = 1.25;
            this.say(['…', '?', '!'][(this.dbgN || 0) % 3], '#6b7d92');
            this.dbgN = (this.dbgN || 0) + 1;
            e.sound.quack(this.model.quackPitch * 0.9, false, true);
          }
        } else {
          if (!this.dbgAha) {
            this.dbgAha = true;
            bd.squeak = 0.5;
            e.sound.quack(1.45);   // the rubber duck has spoken
            this.say('💡', '#ffd23d');
            this.a.squash = 1.12;
            this.hopY = r * 0.3;
          }
          t.eyeHappy = 1; t.headRot = -0.2;
          if (!this.dbgThanks && dgk > 0.85) {
            this.dbgThanks = true;
            e.sound.quack(this.model.quackPitch * 1.2, true);
          }
        }
        if (this.stTime > this.stDur) {
          this.dbgAha = this.dbgThanks = false; this.dbgN = 0;
          this.setState('idle', 1);
        }
        break;
      }

      case 'wake':
        t.eyeOpen = 1; t.wingFlap = clamp(1 - this.stTime * 2, 0, 1);
        t.beakOpen = clamp(0.7 - this.stTime * 1.6, 0, 1);
        t.squash = 1 + Math.max(0, 0.12 - this.stTime * 0.4);
        // up from the keyboard: a puzzled look at what she typed in her sleep
        if (this.codeNap && e.laptop && !this.cnPuzzled && this.stTime > 0.3) {
          this.cnPuzzled = true;
          this.say('?', '#59b6f7');
        }
        if (this.stTime > this.stDur) { this.cnPuzzled = false; this.setState('swim', 1); }
        break;

      // ── Idle-Aktionen ────────────────────────────────────
      case 'look':
        t.headRot = Math.sin(this.stTime * 2.6) * 0.36;
        t.eyeOpen = 1;
        if (this.stTime > this.stDur) this.setState('idle', 1);
        break;

      case 'preen':
        var pk = this.stTime / this.stDur;
        t.headSide = Math.sin(clamp(pk, 0, 1) * Math.PI) * (0.75 + Math.sin(this.stTime * 9) * 0.2);
        t.eyeOpen = 0.25;
        t.wingLift = 0.3;
        this.actionTick -= dt;
        if (this.actionTick <= 0 && pk > 0.15 && pk < 0.9) {
          this.actionTick = 0.42;
          var hp = this.headWorld();
          e.fx.droplet(hp.x, hp.y, rand(-50, 50), -rand(20, 70), rand(0.9, 1.7));
          if (Math.random() < 0.4) e.fx.feather(hp.x, hp.y, this.model.belly);
        }
        if (this.stTime > this.stDur) this.setState('idle', 1);
        break;

      case 'flap':
      case 'bathe':
        var fk = this.stTime / this.stDur;
        var beat = Math.sin(this.stTime * (st === 'bathe' ? 16 : 12));
        t.wingFlap = clamp(Math.abs(beat) * (1 - Math.pow(fk, 3)), 0, 1);
        t.squash = 1 + beat * 0.06;
        t.headRot = -0.2;
        t.beakOpen = st === 'bathe' ? 0.25 + beat * 0.2 : 0;
        this.actionTick -= dt;
        if (this.actionTick <= 0 && fk < 0.85) {
          this.actionTick = st === 'bathe' ? 0.06 : 0.1;
          var n = st === 'bathe' ? 3 : 2;
          for (var f = 0; f < n; f++) {
            e.fx.droplet(this.x + rand(-r, r), this.y - r * rand(0.2, 1.2),
              rand(-190, 190), -rand(60, 230), rand(1.0, 2.1));
          }
          if (Math.random() < 0.35) e.fx.ripple(this.x, this.y, 6, 40 + Math.random() * 30, 0.9, 'rgba(255,255,255,0.45)', 1.8);
        }
        if (!this.splashed && st === 'bathe' && fk > 0.1) { this.splashed = true; e.sound.splash(0.8); }
        if (this.stTime > this.stDur) { this.splashed = false; this.setState('idle', 1); }
        break;

      case 'shake':
        var sk = this.stTime / this.stDur;
        var amp = Math.sin(clamp(sk, 0, 1) * Math.PI);
        t.wobble = Math.sin(this.stTime * 34) * amp * 1.1;
        t.squash = 1 + Math.sin(this.stTime * 34) * 0.05 * amp;
        t.wingLift = amp * 0.5;
        this.actionTick -= dt;
        if (this.actionTick <= 0 && amp > 0.3) {
          this.actionTick = 0.05;
          e.fx.droplet(this.x + rand(-r * 0.8, r * 0.8), this.y - r * rand(0.4, 1.4),
            rand(-230, 230), -rand(30, 150), rand(0.9, 1.7));
        }
        if (this.stTime > this.stDur) this.setState('idle', 1);
        break;

      case 'quack':
        var qk = this.stTime / this.stDur;
        t.beakOpen = Math.max(0, Math.sin(qk * Math.PI * 2.4)) * 0.9;
        t.headRot = -0.28 - Math.max(0, Math.sin(qk * Math.PI * 2.4)) * 0.2;
        t.squash = 1 + Math.max(0, Math.sin(qk * Math.PI * 2.4)) * 0.05;
        if (!this.quacked) {
          this.quacked = true;
          e.sound.quack(this.model.quackPitch);
          var hq = this.headWorld();
          for (var q = 0; q < 3; q++) e.fx.note(hq.x + r * 0.5, hq.y - r * 0.2 - q * 6);
          e.fx.ripple(this.x, this.y, 8, 60, 1.0, 'rgba(255,255,255,0.4)', 1.6);
          if (this.model.confetti) e.fx.confetti(hq.x, hq.y);
          // Manche Modelle haben was zu sagen (Visionärs-Ente!) —
          // aber nicht, während sie unsichtbar ist (Burst-Fenster)
          if (this.model.sayings && !this.baby && !this.vanish && Math.random() < 0.55) {
            this.say(pick(this.model.sayings), '#9aa2ad');
            e.stats.quotes = (e.stats.quotes || 0) + 1;
            e.saveStats();
          }
        }
        if (this.stTime > this.stDur) { this.quacked = false; this.setState('idle', 1); }
        break;

      case 'dabble':  // Gründeln: Kopf ins Wasser, Popo hoch
        var dk = this.stTime / this.stDur;
        var inW = clamp(dk * 4, 0, 1) * clamp((1 - dk) * 4, 0, 1);
        t.lean = inW * 0.92;
        t.headDip = inW * 0.42;
        t.submerge = inW * 0.10;
        t.wobble = Math.sin(this.stTime * 11) * 0.3 * inW;
        this.actionTick -= dt;
        if (this.actionTick <= 0 && inW > 0.6) {
          this.actionTick = 0.18;
          e.fx.bubble(this.x + r * this.dirF * 0.9 + rand(-6, 6), this.y + rand(2, 10));
          e.fx.ripple(this.x + r * this.dirF * 0.8, this.y, 4, 22, 0.7, 'rgba(255,255,255,0.4)', 1.4);
        }
        if (dk > 0.86 && !this.dabbleUp) {
          this.dabbleUp = true;
          e.fx.splash(this.x + r * this.dirF * 0.7, this.y, 0.7);
          e.sound.splash(0.5);
        }
        if (this.stTime > this.stDur) { this.dabbleUp = false; this.shakeOff(1.0); }
        break;

      case 'dive':
        var vk = this.stTime / this.stDur;
        t.submerge = clamp(vk * 3.2, 0, 1) * clamp((1 - vk) * 3.2, 0, 1);
        t.lean = t.submerge * 0.5;
        if (!this.dove && vk > 0.08) {
          this.dove = true;
          e.fx.splash(this.x, this.y, 1.1);
          e.sound.splash(0.9);
        }
        this.actionTick -= dt;
        if (this.actionTick <= 0 && t.submerge > 0.7) {
          this.actionTick = 0.14;
          e.fx.bubble(this.x + rand(-r * 0.6, r * 0.6), this.y - rand(0, 6));
        }
        // Unterwasser bewegt sie sich Richtung Cursor (bzw. Ziel)
        if (t.submerge > 0.6) this.swim(dt, gx, gy, r, 0.9);
        if (vk > 0.78 && !this.surfaced) {
          this.surfaced = true;
          e.fx.splash(this.x, this.y, 1.4);
          e.sound.splash(1.1);
          for (var b = 0; b < 5; b++) e.fx.droplet(this.x + rand(-r, r), this.y - r, rand(-160, 160), -rand(120, 260), rand(1.3, 2.4));
        }
        if (this.stTime > this.stDur) { this.dove = false; this.surfaced = false; this.shakeOff(1.0); }
        break;

      case 'spin':
        var spk = this.stTime / this.stDur;
        this.face = Math.cos(this.stTime * 3.4) > 0 ? 1 : -1;
        this.dirF = Math.cos(this.stTime * 3.4);
        t.headRot = -0.15;
        t.wingLift = 0.4;
        this.actionTick -= dt;
        if (this.actionTick <= 0 && spk < 0.9) {
          this.actionTick = 0.16;
          e.fx.ripple(this.x, this.y, 5, 34, 0.8, 'rgba(255,255,255,0.4)', 1.5);
        }
        if (this.stTime > this.stDur) this.setState('idle', 1);
        break;

      case 'bob':
        t.squash = 1 + Math.sin(this.stTime * 4.2) * 0.05;
        t.headRot = Math.sin(this.stTime * 4.2) * 0.12;
        if (this.stTime > this.stDur) this.setState('idle', 1);
        break;

      case 'dizzy': {
        // Taumeln nach zu viel Cursor-Karussell: dreht sich immer langsamer aus
        var zk = this.stTime / this.stDur;
        var slow = 1 - zk;
        this.dirF = Math.cos(this.stTime * (9 - zk * 6)) * (0.2 + slow * 0.8) * (this.dizzyDir || 1);
        this.face = this.dirF >= 0 ? 1 : -1;
        t.wobble = Math.sin(this.stTime * 12) * 0.7 * slow;
        t.eyeOpen = 0.35;
        t.headRot = Math.sin(this.stTime * 8) * 0.32 * slow;
        t.squash = 1 + Math.sin(this.stTime * 12) * 0.04 * slow;
        this.vx = approach(this.vx, 0, 3, dt);
        this.vy = approach(this.vy, 0, 3, dt);
        this.actionTick -= dt;
        if (this.actionTick <= 0) {
          this.actionTick = 0.22;
          var hd = this.headWorld();
          var oa = this.stTime * 7;
          e.fx.sparkle(hd.x + Math.cos(oa) * r * 0.95, hd.y - r * 0.35 + Math.sin(oa) * r * 0.3, '#ffd23d', 4.5);
        }
        if (this.stTime > this.stDur) {
          e.stats.dizzy = (e.stats.dizzy || 0) + 1;
          e.saveStats();
          this.shakeOff(0.9);
        }
        break;
      }

      case 'dance': {
        // Tänzchen: wippen, wackeln, Nötchen — und im Takt umdrehen.
        // Under the disco ball it turns wild: faster beat, hops, wing
        // flaps, colored notes and confetti — and it keeps going while
        // the ball is down.
        var wild = e.discoOn ? 1 : 0;
        if (wild && this.stTime > this.stDur - 0.6) this.stDur += 1.5;
        var dbeat = this.stTime * (7.5 + wild * 3.5);
        var denv = Math.min(1, this.stTime * 3) * clamp((this.stDur - this.stTime) * 2, 0, 1);
        t.squash = 1 + Math.sin(dbeat) * (0.07 + wild * 0.05) * denv;
        t.wobble = Math.sin(dbeat * 0.5) * (0.55 + wild * 0.3) * denv;
        t.wingLift = 0.3 + Math.max(0, Math.sin(dbeat)) * 0.4 * denv;
        t.headRot = -0.12 + Math.sin(dbeat + 1.2) * 0.16 * denv;
        t.beakOpen = Math.max(0, Math.sin(dbeat)) * 0.2 * denv;
        t.eyeHappy = 1;
        if (wild) {
          t.wingFlap = Math.max(0, Math.sin(dbeat)) * 0.9 * denv;
          this.hopY = Math.max(0, Math.sin(dbeat)) * r * 0.32 * denv;
        }
        this.face = Math.sin(this.stTime * (2.6 + wild * 2.2)) >= 0 ? 1 : -1;
        this.vx = approach(this.vx, 0, 3, dt);
        this.vy = approach(this.vy, 0, 3, dt);
        this.actionTick -= dt;
        if (this.actionTick <= 0) {
          this.actionTick = wild ? 0.2 : 0.42;
          var hn = this.headWorld();
          e.fx.note(hn.x + rand(-r * 0.4, r * 0.4), hn.y - r * 0.5, wild ? pick(DISCO_COLS) : undefined);
          if (Math.random() < 0.4) e.fx.ripple(this.x, this.y, 4, 30, 0.8, 'rgba(255,255,255,0.4)', 1.5);
          if (wild && Math.random() < 0.22) e.fx.confetti(hn.x, hn.y - r * 0.4);
        }
        if (this.stTime > this.stDur) {
          e.sound.quack(this.model.quackPitch * 1.15, true);
          e.stats.dances = (e.stats.dances || 0) + 1;
          e.saveStats();
          if (this.mediaDance) this.grooveCd = e.discoOn ? 0.05 : rand(1.2, 3.5);   // breather before the next round
          this.setState('idle', 1);
        }
        break;
      }

      case 'peekaboo': {
        // Kuckuck! Kurz abtauchen und neben dem Cursor wieder auftauchen
        var bk = this.stTime / this.stDur;
        t.submerge = clamp(bk * 3.6, 0, 1) * clamp((1 - bk) * 3.6, 0, 1);
        t.eyeHappy = 1;
        if (!this.pkbDove && bk > 0.05) {
          this.pkbDove = true;
          this.pkbSide = this.x < 200 ? 1 : this.x > e.w - 200 ? -1 : (Math.random() < 0.5 ? -1 : 1);
          e.fx.splash(this.x, this.y, 0.8);
          e.sound.splash(0.6);
        }
        this.actionTick -= dt;
        if (this.actionTick <= 0 && t.submerge > 0.5) {
          this.actionTick = 0.15;
          e.fx.bubble(this.x + rand(-r * 0.5, r * 0.5), this.y - rand(0, 6));
        }
        if (t.submerge > 0.5) this.swim(dt, px + this.pkbSide * 130, py + 26, r * 0.5, 1.2);
        if (bk > 0.8 && !this.pkbUp) {
          this.pkbUp = true;
          e.fx.splash(this.x, this.y, 1.1);
          e.sound.splash(0.9);
          this.say('!', '#59b6f7');
          e.sound.quack(this.model.quackPitch * 1.25, true);
        }
        if (this.stTime > this.stDur) {
          this.pkbDove = false; this.pkbUp = false;
          e.stats.peekaboos = (e.stats.peekaboos || 0) + 1;
          e.saveStats();
          this.shakeOff(0.8);
        }
        break;
      }

      case 'tuckin': {
        // Gute-Nacht-Ritual: Mama schwimmt ans Nest, wartet bis alle
        // Küken drin liegen, stupst ihnen ein Küsschen zu — dann schläft
        // sie selbst ein. Bewegt sich der Cursor, ist die Nacht vorbei.
        if (this.disturbed(cdist)) {
          this.tuckKiss = this.tuckHeart = false;
          this.setState('swim', 1);
          break;
        }
        var tn = e.nest;
        if (!tn || !e.babies.length) {
          // Nest entsteht erst im nächsten Engine-Schritt — kurz treiben
          this.vx = approach(this.vx, 0, 3, dt);
          this.vy = approach(this.vy, 0, 3, dt);
          if (!e.babies.length) this.setState(this.sleepState(), 99);
          break;
        }
        var tSide = this.x < tn.x ? -1 : 1;
        this.swim(dt, tn.x + tSide * (tn.r + r * 1.15), tn.y, 8, 0.7);
        if (Math.abs(tn.x - this.x) > r * 0.3) this.face = tn.x > this.x ? 1 : -1;
        t.headRot = 0.08;
        t.eyeHappy = this.stTime > 0.8 ? 1 : 0;
        var allIn = true;
        for (var ti = 0; ti < e.babies.length; ti++) {
          if (!e.babies[ti].nesting) { allIn = false; break; }
        }
        if (!this.tuckKiss && (allIn || this.stTime > 8)) {
          this.tuckKiss = true;
          this.tuckT = 0;
        }
        if (this.tuckKiss) {
          this.tuckT += dt;
          // Stupserchen Richtung Nest
          t.headDip = Math.sin(clamp(this.tuckT / 0.6, 0, 1) * Math.PI) * 0.5;
          t.headRot = 0.16;
          if (!this.tuckHeart && this.tuckT > 0.28) {
            this.tuckHeart = true;
            e.fx.heart(tn.x, tn.y - tn.r * 0.85, 6 * cfg.size);
            e.sound.quack(this.model.quackPitch * 0.85);
          }
          if (this.tuckT > 1.2) {
            this.tuckKiss = this.tuckHeart = false;
            e.stats.sleeps = (e.stats.sleeps || 0) + 1;
            e.stats.nests = (e.stats.nests || 0) + 1;
            e.saveStats();
            this.setState(this.sleepState(), 99);
          }
        }
        break;
      }

      case 'waddle': {
        // Landgang: aus dem Wasser hüpfen, einmal stolz im Kreis watscheln,
        // dann genau an derselben Stelle wieder reinspringen.
        var W_OUT = 0.7, W_WALK = 4.6, W_IN = 0.8;
        if (!this.wadInit) {
          this.wadInit = true;
          this.wadDir = Math.random() < 0.5 ? -1 : 1;
          this.wadR = Math.max(46, r * 1.5);
          // Der Kreis liegt komplett auf der wadDir-Seite des Startpunkts —
          // Startpunkt so verschieben, dass alles im Fenster bleibt.
          var wx0 = this.wadDir > 0
            ? clamp(this.x, r * 1.4, e.w - this.wadR * 2 - r * 1.4)
            : clamp(this.x, this.wadR * 2 + r * 1.4, e.w - r * 1.4);
          var wy0 = clamp(this.y, r * 2 + this.wadR * 0.45, e.h - r - this.wadR * 0.45);
          this.wadX0 = wx0; this.wadY0 = wy0;
          this.x = wx0; this.y = wy0;
          e.fx.splash(wx0, wy0, 0.9);
          e.sound.splash(0.7);
          for (var wd2 = 0; wd2 < 6; wd2++) {
            e.fx.droplet(wx0 + rand(-r, r), wy0 - r * rand(0.2, 1),
              rand(-80, 80), -rand(30, 120), rand(1, 1.9));
          }
        }
        var wt = this.stTime;
        this.vx = 0; this.vy = 0;
        t.walk = 1;
        if (wt < W_OUT) {
          // Raufhüpfen auf die Oberfläche
          var ok = wt / W_OUT;
          this.hopY = Math.sin(ok * Math.PI) * r * 0.55;
          t.wingFlap = (1 - ok) * 0.5;
        } else if (wt < W_OUT + W_WALK) {
          // Einmal im Kreis (der Kreis geht durch den Startpunkt)
          var k3 = (wt - W_OUT) / W_WALK;
          var wang = k3 * TAU;
          var wpx = this.wadX0 + this.wadDir * this.wadR * (1 - Math.cos(wang));
          var wpy = this.wadY0 + this.wadR * 0.42 * Math.sin(wang);
          var ddx = wpx - this.x;
          if (Math.abs(ddx) > 0.4) this.face = ddx > 0 ? 1 : -1;
          this.x = wpx; this.y = wpy;
          // Watschel-Gang: Trippel-Schritte, Kippeln von Bein zu Bein
          this.paddle += dt * 9;
          t.lean = Math.sin(this.paddle) * 0.09;
          t.wobble = Math.sin(this.paddle) * 0.3;
          this.hopY = Math.abs(Math.sin(this.paddle)) * r * 0.07;
          t.headRot = -0.06 + Math.sin(this.paddle * 0.5) * 0.05;
          this.actionTick -= dt;
          if (this.actionTick <= 0) {
            this.actionTick = 0.3;
            // Schrittchen kräuseln die Oberfläche, frisch raus tropft sie noch
            e.fx.ripple(this.x + rand(-r * 0.3, r * 0.3), this.y, 2, 13, 0.55, 'rgba(255,255,255,0.4)', 1.2);
            if (wt < W_OUT + 1.6) {
              e.fx.droplet(this.x + rand(-r * 0.5, r * 0.5), this.y - r * 0.5,
                rand(-30, 30), rand(10, 60), rand(0.8, 1.4));
            }
          }
          if (!this.wadQuacked && k3 > 0.45) {
            this.wadQuacked = true;
            e.sound.quack(this.model.quackPitch * 1.05, true);
            var hw2 = this.headWorld();
            e.fx.note(hw2.x + this.dirF * 8, hw2.y - r * 0.3);
          }
        } else {
          // Absprung — genau dort rein, wo sie rausgeklettert ist
          var k4 = clamp((wt - W_OUT - W_WALK) / W_IN, 0, 1);
          this.x = this.wadX0; this.y = this.wadY0;
          this.hopY = Math.sin(k4 * Math.PI) * r * 0.95;
          t.wingFlap = 0.5;
          t.walk = k4 > 0.55 ? 0 : 1;
          t.eyeHappy = 1;
          if (!this.wadSplash && k4 > 0.82) {
            this.wadSplash = true;
            e.fx.splash(this.x, this.y, 1.5);
            e.sound.splash(1.2);
            for (var ws = 0; ws < 6; ws++) {
              e.fx.droplet(this.x + rand(-r, r), this.y - 2,
                rand(-170, 170), -rand(80, 240), rand(1.2, 2.2));
            }
          }
        }
        if (wt > W_OUT + W_WALK + W_IN) {
          this.wadInit = this.wadQuacked = this.wadSplash = false;
          e.stats.waddles = (e.stats.waddles || 0) + 1;
          e.saveStats();
          this.setState('bob', 1.2);
        }
        break;
      }

      case 'burst': {
        // Zu viel gefuttert: aufplustern, PLOPP, Federwolke — und gleich
        // wieder auftauchen, als wäre (fast) nichts gewesen.
        var bkT = this.stTime;
        this.vx = approach(this.vx, 0, 4, dt);
        this.vy = approach(this.vy, 0, 4, dt);
        if (bkT < 0.62) {
          var inf = bkT / 0.62;
          t.squash = 1 + inf * 0.55;
          t.wobble = Math.sin(bkT * 30) * 0.25 * inf;
          t.beakOpen = inf * 0.5;
          t.wingLift = inf * 0.8;
          t.blush = 1;
          t.eyeOpen = 1;
          if (!this.burstOh && bkT > 0.12) {
            this.burstOh = true;
            this.say('oh-oh', '#ff9d2e');
          }
        } else if (!this.burstPop) {
          this.burstPop = true;
          var br = this.radius();
          for (var fi = 0; fi < 16; fi++) {
            e.fx.feather(this.x + rand(-br, br) * 0.6, this.y - br * rand(0.2, 1.4),
              fi % 3 === 0 ? this.model.body : (fi % 3 === 1 ? this.model.belly : this.model.wing));
          }
          e.fx.splash(this.x, this.y, 1.5);
          e.fx.puff(this.x, this.y - br * 0.6, 'rgba(255,244,214,0.75)');
          e.fx.exclaim(this.x, this.y - br * 1.9, 'PLOPP!', '#ff6b4a');
          e.sound.pop();
          e.sound.splash(1.2);
          this.vanish = 1;
          this.fullness = 0;
          e.stats.bursts = (e.stats.bursts || 0) + 1;
          e.saveStats();
        } else if (bkT > 1.7 && !this.burstBack) {
          this.burstBack = true;
          this.vanish = 0;
          a.submerge = 1;      // von unten wieder auftauchen
          a.squash = 0.92;
          e.fx.splash(this.x, this.y, 1.1);
          e.sound.splash(0.9);
          e.sound.quack(this.model.quackPitch * 1.3, true);
          this.say('puh!', '#59b6f7');
        } else if (this.burstBack) {
          t.eyeHappy = 1;
          t.blush = 0.8;       // ein bisschen verlegen
        }
        // solange sie weg ist, blubbert es an der Stelle
        if (this.vanish && Math.random() < dt * 8) {
          e.fx.bubble(this.x + rand(-14, 14), this.y + rand(-4, 6));
        }
        if (bkT > this.stDur) {
          this.burstOh = this.burstPop = this.burstBack = false;
          this.shakeOff(1.0);
        }
        break;
      }

      case 'greet': {
        // Besuch! Erst Quak-Duett, dann synchrones Tänzchen mit Pirouette.
        var vg = e.visitor;
        if (!vg) { this.setState('idle', 1); break; }
        this.vx = approach(this.vx, 0, 3, dt);
        this.vy = approach(this.vy, 0, 3, dt);
        if (vg.wildPhase === 'dance') {
          // Beide tanzen zum selben Takt (e.time), gespiegelt zueinander
          var gb = e.time * 7.5;
          var gdk = vg.stTime;
          var genv = Math.min(1, gdk * 3) * clamp((3.6 - gdk) * 2, 0, 1);
          t.eyeHappy = 1;
          t.squash = 1 + Math.sin(gb) * 0.07 * genv;
          t.wobble = Math.sin(gb * 0.5) * 0.5 * genv;
          t.wingLift = 0.25 + Math.max(0, Math.sin(gb)) * 0.4 * genv;
          t.headRot = -0.12 + Math.sin(gb + 1.2) * 0.15 * genv;
          t.beakOpen = Math.max(0, Math.sin(gb)) * 0.22 * genv;
          if (gdk > 1.55 && gdk < 2.35) {
            // Pirouette in der Mitte — gegenläufig zum Besuch
            this.dirF = Math.cos((gdk - 1.55) * 7.85) * (vg.wildSide >= 0 ? -1 : 1);
            this.face = this.dirF >= 0 ? 1 : -1;
          } else if (Math.abs(vg.x - this.x) > r * 0.4) {
            this.face = vg.x > this.x ? 1 : -1;
          }
          this.actionTick -= dt;
          if (this.actionTick <= 0) {
            this.actionTick = 0.55;
            var hgd = this.headWorld();
            e.fx.note(hgd.x + rand(-6, 6), hgd.y - r * 0.4);
          }
        } else {
          // Begrüßung: zur wilden Ente drehen und im Wechsel zurückquaken
          if (Math.abs(vg.x - this.x) > r * 0.4) this.face = vg.x > this.x ? 1 : -1;
          t.headRot = -0.1;
          t.eyeHappy = this.stTime > 1 ? 1 : 0;
          this.actionTick -= dt;
          if (this.actionTick <= 0) {
            this.actionTick = 1.8;
            e.sound.quack(this.model.quackPitch, true);
            var hgr = this.headWorld();
            e.fx.note(hgr.x + this.dirF * 6, hgr.y - r * 0.3);
            this.greetQuackT = 0.5;
          }
          this.greetQuackT = Math.max(0, (this.greetQuackT || 0) - dt);
          if (this.greetQuackT > 0) t.beakOpen = Math.sin(this.greetQuackT * Math.PI * 2) * 0.55 + 0.2;
        }
        if (this.stTime > this.stDur || vg.wildPhase === 'leave' && this.stTime > 1) {
          this.setState('idle', 1);
        }
        break;
      }

      case 'hunt': {
        // Fisch jagen: hinterher, und wenn er nah genug ist → zuschnappen
        var f = e.fish;
        if (!f) { this.setState('look', 1.0); break; }
        var hdx = f.x - this.x, hdy = f.y - this.y;
        var hdist = Math.sqrt(hdx * hdx + hdy * hdy);
        t.headRot = clamp(hdy * 0.002, -0.3, 0.35);
        t.eyeOpen = 1;
        var htx = f.x + f.vx * 0.22, hty = f.y + f.vy * 0.22;
        if (hdist > 200) {
          this.swim(dt, htx, hty, r * 0.55, 1.35);
        } else {
          // Endspurt: volle Fahrt aufs Ziel — der Proportionalregler von
          // swim() würde hier ausrollen und langsamer werden als der Fisch.
          var hd0 = Math.sqrt((htx - this.x) * (htx - this.x) + (hty - this.y) * (hty - this.y)) || 1;
          var chase = 470 * cfg.speed;
          this.vx = approach(this.vx, (htx - this.x) / hd0 * chase, 6, dt);
          this.vy = approach(this.vy, (hty - this.y) / hd0 * chase, 6, dt);
        }
        this.snapCd = Math.max(0, (this.snapCd || 0) - dt);
        // Zuschnappen ist ein Ausfall mit dem Hals, kein Punkttreffer:
        // großzügige, größenunabhängige Reichweite. Ein enges Fenster kann
        // eine kleine Ente kinematisch nie treffen (Wenderadius > Fenster),
        // sie orbitiert dann ewig um den Fisch.
        if (hdist < Math.max(95, r * 1.4) && this.snapCd <= 0 && this.stTime > 0.3) {
          this.snapCd = 0.75;
          a.headDip = 0.9; a.beakOpen = 0.9;   // Schnapp-Ruck ohne Einblenden
          e.fx.splash(f.x, f.y, 0.8);
          e.sound.splash(0.6);
          if (Math.random() < 0.65) {
            e.fish = null;
            e.stats.fish = (e.stats.fish || 0) + 1;
            e.saveStats();
            e.fx.sparkle(this.x + this.dirF * r, this.y - r, '#ffe066', 6);
            this.say('nom', '#4a90d9');
            e.sound.peck();
            this.gulped = false;
            this.setState('gulp', 1.15);
          } else {
            // Daneben! Der Fisch bekommt ein echtes Fluchtfenster:
            // sie verliert Schwung und braucht länger bis zum nächsten Schnapp.
            f.scared = 2.2;
            this.snapCd = 1.4;
            this.vx *= 0.25; this.vy *= 0.25;
            if (Math.random() < 0.5) this.say('!', '#ff9d2e');
          }
        }
        if (this.stTime > 8) this.shakeOff(1.0);   // irgendwann aufgeben
        break;
      }

      case 'gulp':
        // Fisch runterschlucken: Kopf in den Nacken
        var gk = this.stTime / this.stDur;
        t.headRot = gk < 0.4 ? -0.55 : -0.15;
        t.beakOpen = gk < 0.35 ? 0.7 : 0;
        t.squash = 1 + Math.sin(gk * Math.PI) * 0.06;
        this.vx = approach(this.vx, 0, 3, dt);
        this.vy = approach(this.vy, 0, 3, dt);
        if (!this.gulped && gk > 0.5) {
          this.gulped = true;
          e.fx.heart(this.x, this.y - r * 1.7, 6 * cfg.size);
          e.sound.quack(this.model.quackPitch * 1.1, true);
        }
        if (this.stTime > this.stDur) { this.gulped = false; this.setState('idle', 1); }
        break;

      case 'feed': {
        // Brotkrumen aufsammeln, eine nach der anderen — nur die im Fenster;
        // der Rest liegt auf der Seite und wartet
        var crumbs = e.crumbs;
        var best = e.nearestCrumb(this.x, this.y);
        if (!best) { this.setState('idle', 1); break; }
        var bd = Math.hypot(best.x - this.x, best.y - this.y);
        this.swim(dt, best.x, best.y, r * 0.85, 1.15);
        if (bd < r * 1.5) {
          var nib = Math.sin(e.time * 13);
          t.headDip = 0.55 + nib * 0.3;
          t.headRot = 0.1;
          t.beakOpen = Math.max(0, nib) * 0.5;
          t.lean = 0.14;
          this.actionTick -= dt;
          if (this.actionTick <= 0) {
            this.actionTick = 0.34;
            best.size -= 1.1;
            e.fx.ripple(best.x, best.y, 2, 16, 0.6, 'rgba(255,255,255,0.5)', 1.4);
            e.sound.peck();
            if (best.size <= 1.2) {
              crumbs.splice(crumbs.indexOf(best), 1);
              e.fx.sparkle(best.x, best.y - 6, '#ffe9b8', 5);
              e.stats.crumbs = (e.stats.crumbs || 0) + 1;
              e.saveStats();
              this.fullness += 1;
              if (Math.random() < 0.4) this.say('nom', '#c98a2e');
              // Zu viel am Stück? Dann macht es gleich PLOPP.
              if (this.fullness >= 9) {
                this.burstOh = this.burstPop = this.burstBack = false;
                this.setState('burst', 3.2);
                break;
              }
              if (!e.crumbsInView()) {
                if (!crumbs.length) {   // all gone, not just out of view
                  e.fx.heart(this.x, this.y - r * 1.8, 6 * cfg.size);
                  e.sound.quack(this.model.quackPitch * 1.1, true);
                }
                this.setState('idle', 1);
              }
            }
          }
        }
        break;
      }

      case 'idle':
        // Kopf folgt dem Cursor (Drehen übernimmt der Block vor dem Automaten)
        t.headRot = this.lookAng;
        if (cfg.distance > 1.05 && cdist < stopDist * 0.7) {
          // keep-away distance set: after a peck (or a cursor stop right on
          // her) she backs off again instead of parking on the text
          var bx = (this.x - px) / (cdist || 1), by = (this.y - py) / (cdist || 1);
          this.swim(dt, px + bx * stopDist, py + by * stopDist, 4, 0.5);
        } else {
          this.swim(dt, gx, gy, goalStop, 0.6);
        }
        this.nextIdle -= dt * cfg.playfulness;
        this.peckCd -= dt;

        // Brotkrumen schlagen alles. (Bewusst ohne cfg.feed-Check: das Setting
        // gated nur das Werfen per Doppelklick — liegen Krumen da, etwa vom
        // Popup-Knopf, werden sie immer gefressen, sonst verwaisen sie.)
        if (e.crumbsInView()) { this.setState('feed', 99); break; }
        // Fisch entdeckt?
        if (e.fish && e.fish.alpha > 0.5 && !e.fish.caught) {
          var fdx0 = e.fish.x - this.x, fdy0 = e.fish.y - this.y;
          if (fdx0 * fdx0 + fdy0 * fdy0 < 320 * 320) {
            this.say('!', '#4a90d9');
            this.setState('hunt', 99);
            break;
          }
        }
        // a new goal (roaming) or a cursor that moved on → off she goes,
        // in free roam sometimes on foot
        if (dist > (roam ? r * 1.2 : stopDist * 1.6)) {
          this.setState(roam && roam.walk ? 'roamwalk' : 'swim', 1);
          break;
        }
        // bedtime: the cursor has been resting for a while — or, roaming,
        // her own clock says so. Roaming she first settles down (no dozing
        // off mid-glide) and stays up a minimum after each nap, else a
        // resting cursor would put her straight back to sleep.
        var cursorRests = e.pointerIdle > cfg.sleepAfter * (e.isNight() ? 0.5 : 1);
        var sleepy = roam
          ? ((cursorRests && roam.restT <= 0) || roam.napIn <= 0) &&
            Math.hypot(this.vx, this.vy) < 30
          : cursorRests;
        if (sleepy && !e.musicOn && e.typeT <= 0) {
          if (e.babies.length) {
            // Erst die Küken ins Nest bringen, dann selbst schlafen
            this.tuckKiss = this.tuckHeart = false;
            this.setState('tuckin', 99);
          } else {
            e.stats.sleeps = (e.stats.sleeps || 0) + 1;
            e.saveStats();
            this.setState(this.sleepState(), 99);
          }
          break;
        }
        // A leaf drifting by: a tap with the beak or, with the cursor at
        // rest, she settles down for a doze under it
        var dl = e.leaf;
        if (dl && !dl.on && dl.z <= 0 && dl.cd <= 0 && Math.hypot(dl.x - this.x, dl.y - this.y) < r * 2.8) {
          dl.cd = 6;
          // not sooner than half the nap setting, and whoever has a bedtime ritual
          // (ducklings, gold hoard, laptop) keeps it: those get a nudge
          if (e.pointerIdle > cfg.sleepAfter * 0.5 && !e.babies.length && this.sleepState() === 'sleep' &&
              !e.musicOn && e.typeT <= 0 && Math.random() < 0.5) {
            this.setState('sleep', 99);
          } else {
            this.nudged = false;
            this.setState('leafnudge', 1.15);
          }
          break;
        }
        // peck reach grows with the keep-away distance, else she'd never get a turn
        if (cfg.peck && this.peckCd <= 0 && cdist < Math.max(r * 3.4, stopDist * 1.8) && e.pointerIdle > 0.6) {
          this.peckDone = false;
          this.setState('peck', 0.62);
          break;
        }
        if (this.nextIdle <= 0) {
          var act = weightedAction(cfg.reduceMotion, this.model);
          this.nextIdle = rand(2.2, 6.5) / cfg.playfulness;
          this.setState(act.id, rand(act.dur[0], act.dur[1]));
        }
        break;

      case 'roamwalk': {
        // Free roam on foot: hop out of the water, waddle to the goal on
        // her little legs (the shore-leave gait), plop back in on arrival.
        var RW_OUT = 0.7, RW_IN = 0.8;
        var ro = e.roam;
        if (!ro) { this.rwInit = false; this.setState('idle', 1); break; }
        if (!this.rwInit) {
          this.rwInit = true; this.rwPhase = 'out'; this.rwT = 0; this.rwSplash = false;
          e.fx.splash(this.x, this.y, 0.9);
          e.sound.splash(0.7);
          for (var rw0 = 0; rw0 < 6; rw0++) {
            e.fx.droplet(this.x + rand(-r, r), this.y - r * rand(0.2, 1),
              rand(-80, 80), -rand(30, 120), rand(1, 1.9));
          }
        }
        this.rwT += dt;
        this.vx = 0; this.vy = 0;
        t.walk = 1;
        if (this.rwPhase === 'out') {
          var rwk = this.rwT / RW_OUT;
          this.hopY = Math.sin(clamp(rwk, 0, 1) * Math.PI) * r * 0.55;
          t.wingFlap = (1 - rwk) * 0.5;
          if (this.rwT >= RW_OUT) { this.rwPhase = 'walk'; this.rwT = 0; }
        } else if (this.rwPhase === 'walk') {
          var wdx = ro.x - this.x, wdy = ro.y - this.y;
          var wdist = Math.sqrt(wdx * wdx + wdy * wdy) || 0.001;
          var stepLen = Math.min(wdist, 95 * cfg.speed * dt);
          this.x += wdx / wdist * stepLen;
          this.y += wdy / wdist * stepLen;
          if (Math.abs(wdx) > 0.4) this.face = wdx > 0 ? 1 : -1;
          // Watschel-Gang wie beim Landgang: Trippel-Schritte, Kippeln
          this.paddle += dt * 9;
          t.lean = Math.sin(this.paddle) * 0.09;
          t.wobble = Math.sin(this.paddle) * 0.3;
          this.hopY = Math.abs(Math.sin(this.paddle)) * r * 0.07;
          t.headRot = -0.06 + Math.sin(this.paddle * 0.5) * 0.05;
          this.actionTick -= dt;
          if (this.actionTick <= 0) {
            this.actionTick = 0.3;
            e.fx.ripple(this.x + rand(-r * 0.3, r * 0.3), this.y, 2, 13, 0.55, 'rgba(255,255,255,0.4)', 1.2);
            if (this.rwT < 1.6) {
              e.fx.droplet(this.x + rand(-r * 0.5, r * 0.5), this.y - r * 0.5,
                rand(-30, 30), rand(10, 60), rand(0.8, 1.4));
            }
          }
          if (wdist < 2 || this.rwT > 12) { this.rwPhase = 'in'; this.rwT = 0; }
        } else {
          var rwk2 = clamp(this.rwT / RW_IN, 0, 1);
          this.hopY = Math.sin(rwk2 * Math.PI) * r * 0.95;
          t.wingFlap = 0.5;
          t.walk = rwk2 > 0.55 ? 0 : 1;
          t.eyeHappy = 1;
          if (!this.rwSplash && rwk2 > 0.82) {
            this.rwSplash = true;
            e.fx.splash(this.x, this.y, 1.5);
            e.sound.splash(1.2);
            for (var rws = 0; rws < 6; rws++) {
              e.fx.droplet(this.x + rand(-r, r), this.y - 2,
                rand(-170, 170), -rand(80, 240), rand(1.2, 2.2));
            }
          }
          if (this.rwT > RW_IN) {
            this.rwInit = false;
            // a shore leave for the badges, but at most one a minute — else
            // free roam hands out the waddle marathon for free
            if (e.time - (e.roamWaddleT || -99) > 60) {
              e.roamWaddleT = e.time;
              e.stats.waddles = (e.stats.waddles || 0) + 1;
              e.saveStats();
            }
            this.setState('bob', 1.2);
          }
        }
        break;
      }

      case 'swim':
      default:
        if (e.crumbsInView() && !this.baby) { this.setState('feed', 99); break; }
        this.swim(dt, gx, gy, goalStop, roam ? 0.55 : 1);
        var spd0 = Math.sqrt(this.vx * this.vx + this.vy * this.vy);
        t.lean = clamp(-spd0 * 0.00022 - (dist > 420 ? 0.06 : 0), -0.14, 0);
        // Blick zum Ziel, überlagert vom Planing-Nicken bei Tempo
        t.headRot = clamp(this.lookAng * 0.55 - spd0 * 0.00025, -0.5, 0.45);
        t.wingLift = clamp((spd0 - 300) / 500, 0, 0.5);
        if (dist < (roam ? r * 0.6 : stopDist * 1.15)) this.setState('idle', 1);
        break;
    }

    // Voller Bauch macht sichtbar pummelig — bis es irgendwann PLOPP macht
    if (this.fullness > 0 && this.state !== 'burst') {
      t.squash *= 1 + Math.min(1, this.fullness / 9) * 0.15;
    }

    // A press on her that hasn't lifted her yet: she holds still under the finger
    // (a long press takes half a second, and a glide would carry her out from under it)
    if (e.drag && !e.drag.active) {
      this.vx = approach(this.vx, 0, 12, dt);
      this.vy = approach(this.vy, 0, 12, dt);
    }

    // ── Physik & Animation ──────────────────────────────────
    var speed = this.integrate(dt);

    // Blinzeln
    this.blinkIn -= dt;
    if (this.blinkIn <= 0) { this.blinkIn = rand(2.2, 6.5); this.blinkT = 0.16; }
    if (this.blinkT > 0) { this.blinkT -= dt; t.eyeOpen = Math.min(t.eyeOpen, 0.05); }

    var rate = 12;
    a.headDip = approach(a.headDip, t.headDip, 22, dt);
    a.headSide = approach(a.headSide, t.headSide, 10, dt);
    a.headRot = approach(a.headRot, t.headRot, 8, dt);
    a.eyeOpen = approach(a.eyeOpen, t.eyeOpen, 26, dt);
    a.eyeHappy = approach(a.eyeHappy, t.eyeHappy, 14, dt);
    a.wingFlap = approach(a.wingFlap, t.wingFlap, 20, dt);
    a.wingLift = approach(a.wingLift, t.wingLift, 8, dt);
    a.lean = approach(a.lean, t.lean, 7, dt);
    a.squash = approach(a.squash, t.squash, rate, dt);
    a.submerge = approach(a.submerge, t.submerge, 7, dt);
    a.blush = approach(a.blush, t.blush, 6, dt);
    a.sleep = approach(a.sleep, t.sleep, 4, dt);
    a.wobble = approach(a.wobble, t.wobble, 26, dt);
    a.beakOpen = approach(a.beakOpen, t.beakOpen, 24, dt);
    a.walk = approach(a.walk, t.walk, 6, dt);

    // ── Wasserspur ──────────────────────────────────────────
    if (cfg.effects && a.submerge < 0.7 && this.state !== 'dragged') {
      this.rippleCd -= dt;
      if (this.rippleCd <= 0 && speed > 26) {
        this.rippleCd = clamp(0.36 - speed * 0.00035, 0.08, 0.36);
        var back = -this.dirF;
        e.fx.ripple(this.x + back * r * 0.5, this.y + rand(-2, 3),
          r * 0.25, r * (1.1 + speed * 0.0016), 1.3,
          'rgba(255,255,255,' + clamp(0.22 + speed * 0.0007, 0.22, 0.55).toFixed(2) + ')',
          1.4);
        if (speed > 240 && Math.random() < 0.5) {
          e.fx.droplet(this.x + this.dirF * r * 0.9, this.y - r * 0.1,
            this.vx * 0.12 + rand(-30, 30), -rand(40, 110), rand(0.9, 1.6));
        }
        if (this.model.trail) {
          e.fx.ripple(this.x, this.y, r * 0.2, r * 1.6, 1.1, this.model.trail, 3);
        }
      }
      // Funkel-Modelle
      if (this.model.sparkle && Math.random() < dt * 6 * this.model.sparkle) {
        e.fx.sparkle(this.x + rand(-r, r), this.y - r * rand(0.2, 2.0),
          this.model.glow || '#fff3b0', rand(3, 7) * cfg.size);
      }
    }

    // Trail-Punkte für die Küken
    if (!this.baby) {
      var last = this.trail[0];
      if (!last || Math.abs(last.x - this.x) + Math.abs(last.y - this.y) > 3) {
        this.trail.unshift({ x: this.x, y: this.y });
        if (this.trail.length > 400) this.trail.pop();
      }
    }
  };

  // Position entlang der Spur (Bogenlänge) – für die Küken-Reihe
  Duck.prototype.sampleTrail = function (distWanted) {
    var tr = this.trail;
    if (!tr.length) return { x: this.x, y: this.y };
    var acc = 0;
    for (var i = 1; i < tr.length; i++) {
      var dx = tr[i].x - tr[i - 1].x, dy = tr[i].y - tr[i - 1].y;
      var seg = Math.sqrt(dx * dx + dy * dy);
      if (acc + seg >= distWanted) {
        var f = seg ? (distWanted - acc) / seg : 0;
        return { x: tr[i - 1].x + dx * f, y: tr[i - 1].y + dy * f };
      }
      acc += seg;
    }
    var lastP = tr[tr.length - 1];
    return { x: lastP.x, y: lastP.y };
  };

  // ── Küken ─────────────────────────────────────────────────────
  var babyOf = DuckRender.babyOf;   // Modell-Variante lebt im Renderer
  // An egg's seconds above water: it bobs up, cracks from CRACK on, the top
  // lifts off at OPEN, and at HATCH she is out.
  var EGG_CRACK = 0.8, EGG_OPEN = 1.95, EGG_HATCH = 2.25;
  var RUBBER = DuckModels.get('rubber');   // the techie's debugging buddy

  // ── Engine ────────────────────────────────────────────────────
  function Engine(opts) {
    this.cfg = {};
    for (var k in DEFAULTS) this.cfg[k] = DEFAULTS[k];
    if (opts) for (var k2 in opts) this.cfg[k2] = opts[k2];

    this.time = 0;
    this.w = root.innerWidth || 800; this.h = root.innerHeight || 600;
    this.px = this.w * 0.5; this.py = this.h * 0.5;
    this.ppx = this.px; this.ppy = this.py;
    this.pointerSpeed = 0;
    this.pointerIdle = 0;
    this.typeT = 0;           // Mitlesen: Blickziel, solange getippt wird
    this.typeX = 0; this.typeY = 0;
    this._typeEl = null;      // the text field last measured for the look target
    this._selCd = 0;          // Knabber-Cooldown für Textselektionen
    this._selTimer = 0;       // debounced selectionchange
    this._lastTap = 0; this._lastTapX = 0; this._lastTapY = 0;   // Doppel-Tap
    this._touchAt = 0;        // last touchstart: the browser's mouse replay after it is ignored
    this.alertT = 0;          // kurz erhöhtes Tempo nach Cursor-Sprung
    this.alertPing = false;   // Ein-Frame-Signal für die "!"-Reaktion
    this.fx = new DuckFX();
    this.sound = new Sound();
    this.sound.on = !!this.cfg.sound;
    this.sound.vol = this.cfg.volume;
    this.stats = { pets: 0, pecks: 0 };
    this.running = false;
    this.babies = [];
    this.crumbs = [];         // Brotkrumen auf dem Wasser
    this.fish = null;         // höchstens ein Fisch zur Zeit
    this.fishCd = rand(20, 45);
    this.visitor = null;      // wilde Ente auf der Durchreise
    this.visitorCd = rand(120, 300);
    this.nest = null;         // Küken-Nest, taucht auf wenn Mama schläft
    this.hoard = null;        // gold pile for the tycoon's bedtime dive
    this.laptop = null;       // the techie's laptop, out while she codes and naps on it
    this.buddy = null;        // rubber duck she explains her bugs to
    this.roam = null;         // free-roam planner state (cfg.follow off)
    this.blocks = [];         // keep-out rectangles in viewport pixels: videos that are playing (host-provided)
    this.mediaOn = false;     // page plays video/audio with sound → she grooves
    this.musicOn = false;     // mediaOn minus reduced motion (manual disco still counts)
    this.mediaPing = false;   // one-frame rising-edge signal for the duck
    this.mediaReal = false;   // what the host page last reported
    this.mediaHoldT = 0;      // trigger('disco') pretends music for a while
    this.disco = null;        // the disco ball, while it hangs over the party
    this.discoOn = false;     // true while the ball is down → everybody goes wild
    this.discoCd = 0;         // seconds of music until the next ball drops
    this.drag = null;         // press or long-press on her: { x0, y0, offX, offY, homeX, homeY, active, touch }
    this.submerged = false;   // Esc: the family is under water
    this.subT = 0;            // seconds since the dive
    this._parked = false;     // submerged and the scene is empty: no frames at all
    this.giftQ = null;        // a gift waiting for a calm moment
    this.giftObj = null;      // the gift floating on the water
    this.giftName = null;     // host-provided localized gift name
    this.leaf = null;         // at most one drifting leaf
    this.leafCd = rand(25, 70);
    this.flock = null;        // autumn: a V of birds crossing the top of the page
    this.flockCd = rand(90, 240);
    this.sky = null;          // the flock's own little layer, there only while it flies
    this.broodAges = DuckModels.normBrood(null).ages;   // days together per duckling slot (the host knows)
    this.broodShown = this.broodAges.slice();           // …and the age each one looks right now
    this.broodQ = [];         // growth news waiting for their little ceremony
    this.broodCd = 0;
    this.fledge = null;       // a duckling that is grown up and on her way out into the world
    this.stageName = null;    // host-provided localized stage name
    this._bound = {};
    this.setModel(this.cfg.model);
    if (!this.cfg.follow) this.planRoam(true);
  }

  // ── Free roam ─────────────────────────────────────────────────
  // With cfg.follow off she lives on the page instead of trailing the
  // cursor: this planner hands her wander goals (some of them on foot),
  // she naps on her own rhythm, and a cursor that rests nearby gets a
  // curious visit. Everything that needs real closeness (petting, pecking,
  // dizziness, dance, peekaboo) keeps working on the true pointer.
  Engine.prototype.planRoam = function (first) {
    var d = this.duck, r = d.radius(), cfg = this.cfg;
    var m = r * 2;
    var maxX = Math.max(m, this.w - m), maxY = Math.max(m, this.h - m);
    // she stays out of your way: no goals near the cursor (the distance slider sets how near)
    var keep = r * 1.9 * clamp(cfg.distance || 1, 1, 3) * 2.2;
    var x = d.x, y = d.y, tries = 0;
    var edge = !!cfg.edge, band = m + r * 1.2;
    do {
      if (edge) {
        // along the rim of the page: pick a side, then a spot on it
        var side = Math.floor(Math.random() * 4);
        if (side < 2) { x = rand(m, maxX); y = side === 0 ? rand(m, band) : rand(Math.max(m, maxY - r * 1.2), maxY); }
        else { y = rand(m, maxY); x = side === 2 ? rand(m, band) : rand(Math.max(m, maxX - r * 1.2), maxX); }
      } else if (Math.random() < 0.65) {
        // mostly short hops, now and then a trip across the page
        var ang = Math.random() * TAU, len = rand(120, 360);
        x = d.x + Math.cos(ang) * len; y = d.y + Math.sin(ang) * len;
      } else {
        x = rand(m, maxX); y = rand(m, maxY);
      }
      x = clamp(x, m, maxX); y = clamp(y, m, maxY);
      tries++;
    } while (tries < 8 && (Math.hypot(x - this.px, y - this.py) < keep || this.blocked(x, y, r)));
    var ro = this.roam || (this.roam = {
      napIn: rand(180, 300), wakeIn: 0, restT: 0, visitIn: rand(40, 90)
    });
    ro.x = x; ro.y = y;
    ro.walk = !first && Math.random() < 0.25 && Math.hypot(x - d.x, y - d.y) < 420;
    ro.arrived = false; ro.goT = 0; ro.visit = false;
    return ro;
  };

  Engine.prototype.tickRoam = function (dt) {
    var ro = this.roam, d = this.duck, r = d.radius();
    var st = d.state;
    if (st === 'sleep') { ro.wakeIn -= dt; return; }
    ro.napIn -= dt;
    ro.restT = Math.max(0, (ro.restT || 0) - dt);
    // only calm moments count: hunting, feeding, greeting own the movement
    if (st !== 'idle' && st !== 'bob' && st !== 'look') return;
    if (!ro.arrived) {
      ro.goT += dt;
      if (Math.hypot(ro.x - d.x, ro.y - d.y) < r * 1.2) {
        ro.arrived = true;
        ro.pauseT = rand(1.5, 6) / this.cfg.playfulness;   // how long she lingers
      } else if (ro.goT > 20) {
        this.planRoam();   // unreachable somehow — pick another spot
      }
      return;
    }
    ro.pauseT -= dt;
    ro.visitIn -= dt;
    // curiosity: a cursor resting nearby gets a visit — a look, and a peck
    // if pecking is on — before she wanders off again
    if (ro.visitIn <= 0 && this.pointerIdle > 2 && Math.hypot(this.px - d.x, this.py - d.y) < 600) {
      ro.visitIn = rand(40, 90);
      var keep = r * 1.9 * clamp(this.cfg.distance || 1, 1, 3);
      var vdx = d.x - this.px, vdy = d.y - this.py, vd = Math.hypot(vdx, vdy) || 1;
      var m = r * 2;
      var vp = this.clearOf(clamp(this.px + vdx / vd * keep, m, Math.max(m, this.w - m)),
        clamp(this.py + vdy / vd * keep, m, Math.max(m, this.h - m)), r, d.x, d.y);
      ro.x = vp.x; ro.y = vp.y;
      ro.walk = false; ro.arrived = false; ro.goT = 0; ro.visit = true;
      return;
    }
    if (ro.pauseT <= 0) this.planRoam();
  };

  // Keep-out areas: the host hands over the rectangles of videos that are
  // playing (viewport pixels), so she does not swim in front of the picture.
  // She is pushed out of them, goals are moved to their rim, and in follow
  // mode she waits there and watches the cursor.
  Engine.prototype.setBlocks = function (rects) {
    var out = [];
    for (var i = 0; i < (rects || []).length && out.length < 8; i++) {
      var q = rects[i];
      if (q && isFinite(q.x) && isFinite(q.y) && q.w > 0 && q.h > 0) out.push({ x: +q.x, y: +q.y, w: +q.w, h: +q.h });
    }
    var had = this.blocks.length;
    this.blocks = out;
    if (out.length || had) this.wake();
  };

  // Is the point inside one of the keep-out areas (grown by `pad`)?
  Engine.prototype.blocked = function (x, y, pad) {
    for (var i = 0; i < this.blocks.length; i++) {
      var b = this.blocks[i];
      if (x > b.x - pad && x < b.x + b.w + pad && y > b.y - pad && y < b.y + b.h + pad) return true;
    }
    return false;
  };

  // The nearest point outside all keep-out areas (the point itself if it is outside).
  // With a reference (where she is), the rim on her own side wins, so a goal in the middle
  // of a video does not send her straight across the picture.
  Engine.prototype.clearOf = function (x, y, pad, rx, ry) {
    for (var pass = 0; pass < 3 && this.blocks.length; pass++) {
      var moved = false;
      for (var i = 0; i < this.blocks.length; i++) {
        var b = this.blocks[i];
        var l = b.x - pad, t = b.y - pad, rr = b.x + b.w + pad, bb = b.y + b.h + pad;
        if (x <= l || x >= rr || y <= t || y >= bb) continue;
        var dl = x - l, dr = rr - x, dt = y - t, db = bb - y, m = Math.min(dl, dr, dt, db);
        if (rx !== undefined) {
          var c = [[l, y], [rr, y], [x, t], [x, bb]], best = 1e9, k = 0;
          for (var s = 0; s < 4; s++) {
            var dd = Math.hypot(c[s][0] - rx, c[s][1] - ry);
            if (dd < best) { best = dd; k = s; }
          }
          x = c[k][0]; y = c[k][1];
        } else if (m === dl) x = l; else if (m === dr) x = rr; else if (m === dt) y = t; else y = bb;
        moved = true;
      }
      if (!moved) break;
    }
    return { x: clamp(x, 0, Math.max(0, this.w)), y: clamp(y, 0, Math.max(0, this.h)) };
  };

  // Page media (video/audio with sound) started or stopped — reported by
  // the host page, which knows the DOM; the duck dances while it plays.
  // trigger('disco') can hold "music on" for a while without real media.
  Engine.prototype.setMedia = function (on) {
    this.mediaReal = !!on;
    var want = this.mediaReal || this.mediaHoldT > 0;
    if (want && !this.mediaOn) {
      this.mediaPing = true;
      this.discoCd = rand(6, 12);   // first ball drops soon after the music starts
      this.wake();
    }
    this.mediaOn = want;
  };

  // Reading along: while keys are typed she looks at the text field instead
  // of the cursor (and doesn't doze off — typing is activity). The field is
  // measured once per typing phase or when the field changes, not per
  // keystroke; password fields are excluded (focus mode). Keys without a
  // text field (Esc, arrows, shortcuts) don't count as typing — she used to
  // stare at a stale target or the top-left corner for 2 s.
  Engine.prototype.pokeTyping = function () {
    var ae = null, editable = false;
    try {
      ae = document.activeElement;
      if (ae) {
        var tag = (ae.tagName || '').toUpperCase();
        editable = (tag === 'INPUT' || tag === 'TEXTAREA' || ae.isContentEditable === true) &&
          String(ae.type || '').toLowerCase() !== 'password';
      }
    } catch (e) { ae = null; }
    if (!editable) { this._typeEl = null; return; }
    if (this.typeT <= 0 || ae !== this._typeEl) {
      this._typeEl = ae;
      var r = null;
      try { r = ae.getBoundingClientRect ? ae.getBoundingClientRect() : null; } catch (e2) { r = null; }
      if (r && r.width > 0) {
        this.typeX = r.left + r.width / 2;
        this.typeY = r.top + r.height / 2;
      } else {
        this.typeX = this.px; this.typeY = this.py;   // invisible field: keep looking at the cursor
      }
    }
    this.typeT = 2.2;
  };

  // Selektions-Snack: Markiert der Nutzer Text in ihrer Nähe, knabbert sie
  // virtuell am Rand (Partikel + "nom"). Nur Geometrie — der markierte
  // Text selbst wird nie gelesen.
  Engine.prototype.pokeSelection = function () {
    if (!this.running || this._selCd > 0) return;
    var d = this.duck;
    if (!d) return;
    try {
      var sel = document.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount < 1) return;
      var r = sel.getRangeAt(0).getBoundingClientRect();
      if (!r || r.width < 4) return;
      var x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (Math.hypot(x - d.x, y - d.y) > 420) return;
      if (NO_CLICK[d.state] || d.state === 'sleep' || d.state === 'goldnap' || d.state === 'codenap') return;
      this._selCd = 4;
      d.face = d.x <= x ? 1 : -1;
      this.typeX = x; this.typeY = y; this.typeT = 1.6;   // kurz hingucken
      d.say('nom', '#c98a2e');
      this.sound.peck();
      if (this.cfg.effects) {
        var step = Math.min(30, r.width / 3);
        for (var i = -1; i <= 1; i++) {
          this.fx.sparkle(x + i * step, y - 4, '#ffffff', 4);
        }
      }
    } catch (e) { /* Deko darf nie stören */ }
  };

  // The disco ball: sinks in on a string above the family, throws colored
  // spots on the water and turns the groove into a proper party for a
  // few seconds, then lifts out again.
  Engine.prototype.spawnDisco = function () {
    var d = this.duck, r = d.radius();
    this.disco = {
      x: d.x, y: Math.max(r * 0.8 + 20, d.y - r * 4.6),
      appear: 0, spin: 0, t: 0, dur: rand(7, 9.5)
    };
    this.discoOn = false;
    if (this.cfg.effects) this.fx.sparkle(d.x, this.disco.y, '#ffffff', 8);
    d.say('🪩', '#c58bff');
    this.sound.quack(d.model.quackPitch * 1.2, true);
    return this.disco;
  };

  // colored spots wandering over the water around the dancers (under the ducks)
  Engine.prototype.drawDiscoLights = function (ctx) {
    var d = this.disco;
    if (!d || d.appear < 0.02) return;
    var duck = this.duck, r = duck.radius();
    var cx = d.x, cy = duck.y + r * 0.1;
    ctx.save();
    ctx.globalAlpha = 0.42 * d.appear * this.cfg.opacity;
    for (var i = 0; i < 8; i++) {
      var a = d.spin * 0.9 + i * TAU / 8;
      var rad = r * (2.7 + 0.7 * Math.sin(d.spin * 1.7 + i));
      var sx = cx + Math.cos(a) * rad, sy = cy + Math.sin(a) * rad * 0.45;
      ctx.fillStyle = DISCO_COLS[i % DISCO_COLS.length];
      ctx.beginPath();
      ctx.ellipse(sx, sy, r * 0.5, r * 0.18, 0, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  };

  // the mirror ball itself, hanging from the top edge (over the ducks)
  Engine.prototype.drawDiscoBall = function (ctx) {
    var d = this.disco;
    if (!d || d.appear < 0.02) return;
    var R = Math.max(9, this.duck.radius() * 0.42);
    var by = d.y - (1 - d.appear) * 160;   // drops in from above, lifts out again
    ctx.save();
    ctx.globalAlpha *= Math.min(1, d.appear * 1.6) * this.cfg.opacity;
    ctx.strokeStyle = 'rgba(60,70,90,0.55)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    // The string used to run off the top of the page. The canvas was the
    // viewport, so that part was clipped anyway — start at the top edge.
    ctx.moveTo(d.x, Math.max(0, Math.min(by - 400, by - R)));
    ctx.lineTo(d.x, by - R);
    ctx.stroke();
    var g = ctx.createRadialGradient(d.x - R * 0.35, by - R * 0.35, R * 0.1, d.x, by, R);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.5, '#cfd6e0');
    g.addColorStop(1, '#6d7889');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(d.x, by, R, 0, TAU); ctx.fill();
    // mirror facets scroll around the ball; a few of them catch a color
    ctx.save();
    ctx.beginPath(); ctx.arc(d.x, by, R, 0, TAU); ctx.clip();
    var tile = R * 0.34;
    var scroll = (d.spin * 1.5) % 1;
    for (var row = -3; row <= 3; row++) {
      var yy = by + row * tile;
      var sc = Math.cos(row / 3.4);
      for (var col = -5; col <= 5; col++) {
        var xx = d.x + (col + scroll) * tile * sc;
        var bright = 0.3 + 0.7 * Math.abs(Math.sin(col * 0.9 + row * 0.6 + d.spin * 4));
        ctx.fillStyle = ((col + row + 9) % 4 === 0)
          ? DISCO_COLS[(col + row + 9) % DISCO_COLS.length]
          : 'rgba(255,255,255,' + (bright * 0.6).toFixed(2) + ')';
        ctx.globalAlpha = ((col + row + 9) % 4 === 0) ? 0.55 : 1;
        ctx.fillRect(xx - tile * 0.45 * sc, yy - tile * 0.45, tile * 0.9 * sc, tile * 0.9);
      }
    }
    ctx.restore();
    ctx.strokeStyle = 'rgba(70,80,100,0.5)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(d.x, by, R, 0, TAU); ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    DuckRender.star(ctx, d.x + Math.cos(d.spin * 2) * R * 0.5, by + Math.sin(d.spin * 2) * R * 0.5, R * 0.28);
    ctx.restore();
  };

  // Wardrobe: cfg.hat / cfg.glasses override the model's own accessory
  // ('' = as the model, 'none' = bare, else a kind drawn by render.js).
  Engine.prototype.dress = function (m) {
    var hat = this.cfg.hat, gl = this.cfg.glasses;
    if (!hat && !gl) return m;
    var d = {};
    for (var k in m) d[k] = m[k];
    if (hat) d.hat = hat === 'none' ? null : hat;
    if (gl) d.glasses = gl === 'none' ? null : gl;
    return d;
  };

  Engine.prototype.setModel = function (id) {
    var mid = (id === 'random' || !id) ? DuckModels.randomId() : id;
    var prev = this.modelId;
    this.modelId = mid;
    var m = DuckModels.get(mid);
    // Erfolgs-Zähler: Modenschau & Legendäre (nicht beim ersten Boot)
    if (this.duck && mid !== prev) {
      this.stats.modelSwitches = (this.stats.modelSwitches || 0) + 1;
      if (m.tier === 'legendary') this.stats.legendary = 1;
      this.saveStats();
    }
    if (this.duck) {
      this.duck.model = this.dress(m);
    } else {
      this.duck = new Duck(this, this.dress(m), false);
      this.duck.x = this.px - 80;
      this.duck.y = this.py + 40;
    }
    this.rebuildBabies();
  };

  Engine.prototype.rebuildBabies = function () {
    var want = Math.max(0, Math.min(8, this.cfg.ducklings | 0));
    this.babyModels = {};   // one per growth stage, built from this mama
    this.babies.length = 0;
    for (var i = 0; i < want; i++) {
      var b = new Duck(this, this.duck.model, true);
      b.x = this.duck.x - (i + 1) * 24;
      b.y = this.duck.y + 6;
      if (this.submerged) { b.vanish = 1; b.a.submerge = 1; b.diving = true; }
      this.babies.push(b);
    }
    this.styleBabies();
  };

  // ── Ducklings that grow up ────────────────────────────────────
  // How old each duckling is, in days together, is the host's business (the
  // extension counts the days in its background page). Here they get the
  // look of their age, and on the day one of them reaches a new stage or is
  // grown up there is a little ceremony. `news` is what
  // DuckModels.growBrood() reported; those ducklings keep yesterday's look
  // until their turn has come.
  Engine.prototype.setBrood = function (ages, news) {
    var i, n, k;
    this.broodAges = DuckModels.normBrood({ ages: ages }).ages;
    for (i = 0; news && i < news.length; i++) {
      n = news[i];
      if (!n || !(n.slot >= 0 && n.slot < this.broodAges.length)) continue;
      // one ceremony per duckling: leaving home outranks a growth spurt
      for (k = 0; k < this.broodQ.length && this.broodQ[k].slot !== (n.slot | 0); k++) { /* find */ }
      if (k === this.broodQ.length) this.broodQ.push({ slot: n.slot | 0, kind: 'grow' });
      if (n.kind === 'fledge') this.broodQ[k].kind = 'fledge';
      this.broodCd = Math.max(this.broodCd, 1.2);
    }
    for (i = 0; i < this.broodAges.length; i++) {
      for (k = 0; k < this.broodQ.length && this.broodQ[k].slot !== i; k++) { /* find */ }
      if (k === this.broodQ.length) this.broodShown[i] = this.broodAges[i];
    }
    this.styleBabies();
    this.wake();
  };

  Engine.prototype.babyModel = function (stage) {
    return this.babyModels[stage] ||
      (this.babyModels[stage] = babyOf(this.duck.model, DuckModels.broodStages[stage].grow));
  };

  // Look, size and place in the row for every duckling that is out.
  Engine.prototype.styleBabies = function () {
    var gap = 0;
    for (var i = 0; i < this.babies.length; i++) {
      var b = this.babies[i];
      b.stage = DuckModels.stageOf(this.broodShown[i] || 0);
      b.kid = DuckModels.broodStages[b.stage].size;
      b.model = this.babyModel(b.stage);
      gap += 34 * this.cfg.size * b.kid / 0.55;   // the big ones need more room in the row
      b.gap = gap;
    }
  };

  Engine.prototype.stageLabel = function (id) {
    var n = this.stageName ? this.stageName(id) : '';
    if (n) return n;
    if (id === DuckModels.grown.id) return DuckModels.grown.name;
    for (var i = 0; i < DuckModels.broodStages.length; i++) {
      if (DuckModels.broodStages[i].id === id) return DuckModels.broodStages[i].name;
    }
    return '';
  };

  // The stage's name, floating up over her head (`r`: how tall she is right now).
  Engine.prototype.babyTag = function (b, emoji, id, r) {
    var label = this.stageLabel(id);
    var tag = this.fx.exclaim(b.x, b.y - (r || b.radius()) * 2.9, emoji + (label ? ' ' + label : ''), '#c98a2e');
    tag.life = 2.4;
    tag.vy = -12;
  };

  Engine.prototype.tickBrood = function (dt) {
    var f = this.fledge, q = this.broodQ, d = this.duck;
    if (f) this.tickFledge(f, dt);
    if (!q.length) return;
    this.broodCd = Math.max(0, this.broodCd - dt);
    // one at a time and after the gift; never under water, in the air or in the nest
    if (this.broodCd > 0 || this.fledge || this.submerged || this.drag || this.nest ||
        this.giftQ || this.giftObj || d.state === 'gift' || d.state === 'surface' || d.vanish) return;
    var n = q[0], b = this.babies[n.slot];
    // back from a dive they come up one after the other: her turn waits until she is up
    if (b && (b.vanish || b.diving || b.a.submerge > 0.3)) return;
    q.shift();
    this.broodShown[n.slot] = this.broodAges[n.slot];
    this.broodCd = 0.9;
    if (!b) return;   // that one stays at home today (the slider was turned down)
    if (n.kind === 'fledge') this.fledgeBaby(b);
    else this.growBaby(b);
    this.wake();
  };

  // A new stage: a hop, a proud peep, and she looks the part.
  Engine.prototype.growBaby = function (b) {
    this.styleBabies();
    var r = b.radius(), S = DuckModels.broodStages[b.stage];
    b.popT = 0.7;
    b.hopY = this.cfg.reduceMotion ? 0 : r * 0.55;
    if (this.cfg.effects) {
      for (var i = 0; i < 6; i++) this.fx.sparkle(b.x + rand(-r, r), b.y - r * rand(0.3, 1.8), '#fff3b0', rand(3, 6));
      this.fx.ripple(b.x, b.y, 3, r * 1.6, 0.8, 'rgba(255,255,255,0.5)', 1.5);
    }
    this.sound.quack(b.model.quackPitch, true);
    this.babyTag(b, S.emoji, S.id);
  };

  // Grown up: she becomes a duck where she swims, says goodbye and takes
  // off into the world. An egg bobs up in her place in the row.
  Engine.prototype.fledgeBaby = function (b) {
    var calm = this.cfg.reduceMotion;
    this.fledge = {
      x: b.x, y: b.y, dir: b.dirF >= 0 ? 1 : -1, t: 0, dur: calm ? 1.9 : 2.9,
      r0: b.radius(), phase: b.phase, model: babyOf(this.duck.model, 1),
      called: false, waved: false
    };
    b.egg = { t: calm ? -1.3 : -2.1 };   // waits below the surface until she has left
    this.styleBabies();                  // the one who hatches gets the look of her own age
    if (this.cfg.effects) {
      for (var i = 0; i < 8; i++) {
        this.fx.sparkle(b.x + rand(-1, 1) * b.radius() * 1.4, b.y - b.radius() * rand(0.3, 2.2), '#fff3b0', rand(3, 7));
      }
    }
    this.babyTag(b, DuckModels.grown.emoji, DuckModels.grown.id, this.duck.radius());
  };

  Engine.prototype.tickFledge = function (f, dt) {
    var d = this.duck, calm = this.cfg.reduceMotion;
    f.t += dt;
    var R = d.radius() * 0.92;
    f.r = f.r0 + (R - f.r0) * clamp(f.t / 0.7, 0, 1);
    if (!f.called && f.t > 0.55) {
      f.called = true;
      this.sound.quack(f.model.quackPitch, true);
      this.fx.note(f.x + f.dir * f.r * 0.6, f.y - f.r * 1.9);
    }
    if (!f.waved && f.t > 1.0) {
      // mama sees her off, if she has a moment
      f.waved = true;
      if (AT_LEISURE[d.state] && !d.vanish) {
        d.face = f.x >= d.x ? 1 : -1;
        this.fx.heart(d.x, d.y - d.radius() * 1.8, 6 * this.cfg.size);
        this.sound.quack(d.model.quackPitch * 1.1, true);
      }
      if (this.cfg.effects && !calm) {
        this.fx.splash(f.x, f.y, 0.9);
        for (var i = 0; i < 4; i++) this.fx.droplet(f.x + rand(-f.r, f.r), f.y - f.r * 0.4, rand(-90, 90), -rand(40, 140), rand(1, 1.8));
        this.fx.feather(f.x, f.y - f.r, f.model.belly);
      }
      this.sound.splash(0.6);
    }
    // up and away: a climb that gets steeper, fading as she goes
    var k = clamp((f.t - 1.0) / (f.dur - 1.0), 0, 1);
    f.k = k;
    f.rise = calm ? 0 : k * k * R * 5.2;
    f.drift = calm ? 0 : f.dir * k * k * R * 4.2;
    f.alpha = 1 - clamp((k - (calm ? 0.2 : 0.55)) / (calm ? 0.8 : 0.45), 0, 1);
    if (f.t >= f.dur) this.fledge = null;
  };

  Engine.prototype.drawFledge = function (ctx) {
    var f = this.fledge;
    if (!f) return;
    var k = f.k || 0, calm = this.cfg.reduceMotion;
    var pulse = f.t < 0.7 ? Math.sin(f.t / 0.7 * Math.PI) * 0.08 : 0;
    DuckRender.draw(ctx, f.model, {
      x: f.x + (f.drift || 0), y: f.y, r: f.r || f.r0, dir: f.dir, t: this.time + f.phase,
      bob: k > 0 ? 0 : Math.sin(this.time * 2.4 + f.phase) * f.r0 * 0.06,
      hop: f.rise || 0, lean: calm ? 0 : -0.32 * k, squash: 1 + pulse,
      wingFlap: k > 0 && !calm ? Math.abs(Math.sin(this.time * 17)) : (f.t > 0.55 && f.t < 1.0 ? 0.6 : 0),
      wingLift: 0.3, eyeHappy: 1, headRot: -0.15 - 0.2 * k,
      beakOpen: f.t > 0.55 && f.t < 0.85 ? 0.7 : 0,
      alpha: this.cfg.opacity * (f.alpha == null ? 1 : f.alpha),
      water: k <= 0, reflection: false
    });
  };

  Engine.prototype.hatch = function (b) {
    var r = b.radius(), S = DuckModels.broodStages[b.stage || 0];
    b.egg = null;
    b.popT = 0.8;
    b.hopY = this.cfg.reduceMotion ? 0 : r * 0.7;
    if (this.cfg.effects) {
      // bits of shell and a puff of down
      for (var i = 0; i < 4; i++) this.fx.feather(b.x + rand(-r, r) * 0.6, b.y - r * rand(0.4, 1.3), '#fff6e0');
      for (var j = 0; j < 5; j++) this.fx.sparkle(b.x + rand(-r, r), b.y - r * rand(0.3, 1.6), '#fff3b0', rand(3, 6));
      this.fx.ripple(b.x, b.y, 3, r * 1.8, 0.8, 'rgba(255,255,255,0.5)', 1.5);
    }
    this.sound.peck();
    this.sound.quack(b.model.quackPitch, true);
    this.babyTag(b, S.emoji, S.id);
    this.wake();
  };

  // A duckling as she is right now: herself, or the egg she is about to
  // hatch from (it waits below the surface until its sister has left).
  Engine.prototype.drawBaby = function (ctx, b) {
    if (!b.egg) { DuckRender.draw(ctx, b.model, b.pose()); return; }
    var g = b.egg, r = b.radius();
    if (g.t < 0 || b.vanish) return;
    var up = clamp(g.t / 0.45, 0, 1);
    var crack = clamp((g.t - EGG_CRACK) / 1.0, 0, 1);
    var open = clamp((g.t - EGG_OPEN) / (EGG_HATCH - EGG_OPEN), 0, 1);
    var rock = this.cfg.reduceMotion ? 0 : Math.sin(g.t * 15) * 0.2 * crack * (1 - open);
    var s = r * 1.55;
    var y = b.y + r * 0.16 + (1 - up) * s * 0.9 + Math.sin(this.time * 2.4 + b.phase) * 1.2;
    ctx.save();
    ctx.globalAlpha *= up * this.cfg.opacity * (1 - b.a.submerge);
    ctx.strokeStyle = 'rgba(255,255,255,0.4)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.ellipse(b.x, b.y + r * 0.1, s * 0.6, s * 0.17, 0, 0, TAU);
    ctx.stroke();
    DuckRender.egg(ctx, b.x, y, s, rock, crack, open);
    ctx.restore();
  };

  Engine.prototype.apply = function (cfg) {
    var modelChanged = cfg.model !== undefined && cfg.model !== this.cfg.model;
    var wardrobeChanged = cfg.hat !== undefined || cfg.glasses !== undefined;
    var followChanged = cfg.follow !== undefined && !!cfg.follow !== !!this.cfg.follow;
    var edgeChanged = cfg.edge !== undefined && !!cfg.edge !== !!this.cfg.edge;
    for (var k in cfg) if (cfg[k] !== undefined) this.cfg[k] = cfg[k];
    // Hidden with Esc, then turned off, re-dressed or Esc switched off: there
    // has to be a way back that doesn't involve a key that no longer works.
    if (this.submerged && (!this.cfg.enabled || !this.cfg.escHide)) this.surface(true);
    else if (this.submerged && (modelChanged || wardrobeChanged)) this.surface();
    if (followChanged) {
      // free roam on: first wander goal right away; off: back to the cursor
      if (this.cfg.follow) this.roam = null; else this.planRoam(true);
    } else if (edgeChanged && this.roam && this.duck) {
      this.planRoam(true);   // the new rule applies to her next goal right away
    }
    this.sound.on = !!this.cfg.sound;
    this.sound.vol = this.cfg.volume;
    if (this.sound.on) this.sound.preload();   // fetch samples early
    if (modelChanged) {
      this.setModel(this.cfg.model);
    } else {
      if (wardrobeChanged && this.duck) this.duck.model = this.dress(DuckModels.get(this.modelId));
      this.rebuildBabies();
    }
    if (!this.cfg.enabled) this.stop(); else this.start();
  };

  Engine.prototype.saveStats = function () {
    if (this.onStats) this.onStats(this.stats);
  };

  // Nachts (22–6 Uhr) wird sie schneller müde und träumt mit Sternchen
  Engine.prototype.isNight = function () {
    var h = new Date().getHours();
    return h >= 22 || h < 6;
  };

  // ── Fisch ─────────────────────────────────────────────────────
  Engine.prototype.spawnFish = function () {
    var d = this.duck;
    var side = Math.random() < 0.5 ? -1 : 1;
    var y = clamp(d.y + rand(-120, 160), 40, this.h - 30);
    var x = clamp(d.x + side * rand(240, 400), -40, this.w + 40);
    this.fish = {
      x: x, y: y,
      vx: -side * rand(45, 75) * this.cfg.speed,   // zieht gemütlich an der Ente vorbei
      vy: 0,
      phase: Math.random() * TAU,
      scared: 0, life: 22, alpha: 0
    };
    return this.fish;
  };

  Engine.prototype.updateFish = function (dt) {
    var f = this.fish;
    if (!f) {
      // Nur nachlegen, wenn die Ente gerade Muße hat
      var st = this.duck.state;
      var calm = st === 'idle' || st === 'swim' || st === 'bob' || st === 'look';
      if (calm && this.cfg.playfulness > 0.25) {
        this.fishCd -= dt * this.cfg.playfulness;
        if (this.fishCd <= 0) { this.fishCd = rand(26, 55); this.spawnFish(); }
      }
      return;
    }

    f.life -= dt;
    f.alpha = Math.min(1, f.alpha + dt * 2);
    f.scared = Math.max(0, f.scared - dt);
    var d = this.duck;
    var fdx = f.x - d.x, fdy = f.y - d.y;
    var fdist = Math.sqrt(fdx * fdx + fdy * fdy) || 0.001;
    var hunted = d.state === 'hunt';

    // Kleine Enten pirschen leiser — der Fisch bemerkt sie später
    var panicDist = 190 * clamp(this.cfg.size, 0.55, 1);
    if ((hunted && fdist < panicDist) || f.scared > 0) {
      // Flucht: weg von der Ente, aber langsamer als eine sprintende Ente
      var fmax = (f.scared > 0 ? 340 : 300) * this.cfg.speed;
      f.vx = approach(f.vx, fdx / fdist * fmax, 3.5, dt);
      f.vy = approach(f.vy, fdy / fdist * fmax * 0.6, 3.5, dt);
    } else {
      f.vy = Math.sin(this.time * 1.7 + f.phase) * 26;
    }
    f.x += f.vx * dt;
    f.y += f.vy * dt;
    f.y = clamp(f.y, 30, this.h - 20);
    if (this.cfg.effects && Math.random() < dt * 1.3) {
      this.fx.ripple(f.x, f.y, 2, 15, 0.8, 'rgba(255,255,255,0.30)', 1.2);
    }

    var out = f.x < -60 || f.x > this.w + 60;
    if (out || f.life <= 0) {
      if (!out) {
        // taucht ab statt zu verpuffen
        if (this.cfg.effects) this.fx.splash(f.x, f.y, 0.5);
        for (var b = 0; b < 3; b++) this.fx.bubble(f.x + rand(-8, 8), f.y + rand(0, 6));
      }
      this.fish = null;
      if (hunted) {
        d.say('?', '#4a90d9');
        d.setState('look', 1.2);
        // Der Angler-Klassiker: der Entkommene wird immer größer erzählt
        this.stats.fishEscaped = (this.stats.fishEscaped || 0) + 1;
        this.saveStats();
      }
    }
  };

  // ── Wilde Ente (Besuch) ───────────────────────────────────────
  Engine.prototype.spawnVisitor = function () {
    var pool = ['mallard', 'mallard-hen', 'teal', 'mandarin', 'wood', 'tufted', 'pekin']
      .filter(function (id) { return id !== this.modelId; }, this);
    var v = new Duck(this, DuckModels.get(pick(pool)), false);
    v.wild = true;
    v.wildPhase = 'enter';
    // von der Seite mit mehr Platz hereinschwimmen
    v.wildSide = this.duck.x < this.w / 2 ? 1 : -1;
    v.x = v.wildSide > 0 ? this.w + 70 : -70;
    v.y = clamp(this.duck.y + rand(-110, 110), 60, this.h - 40);
    v.wildY0 = v.y;
    this.visitor = v;
    return v;
  };

  Duck.prototype.updateWild = function (dt) {
    var e = this.e, t = this.tgt, a = this.a, d = e.duck;
    this.stTime += dt;
    t.wingFlap = 0; t.squash = 1; t.eyeOpen = 1; t.beakOpen = 0;
    t.headRot = 0; t.wingLift = 0; t.lean = 0; t.headDip = 0;
    t.wobble = 0; t.eyeHappy = 0;

    if (this.wildPhase === 'enter') {
      // Treffpunkt: seitlich neben der Haupt-Ente warten
      var mx = d.x + this.wildSide * Math.max(130, d.radius() * 2.8);
      this.swim(dt, mx, d.y, 26, 0.8);
      if (Math.hypot(mx - this.x, d.y - this.y) < 70 || this.stTime > 12) {
        this.wildPhase = 'greet';
        this.stTime = 0;
        this.greetTick = 0.2;
        this.wildQuack = false;
        // Für Besuch unterbricht sie auch Putzen & Co. — nur Schlafen,
        // Streicheln, Jagen und Fressen gehen vor.
        var st0 = d.state;
        if (st0 === 'idle' || st0 === 'swim' || INTERRUPTIBLE[st0]) {
          d.setState('greet', 12);   // lang genug für Duett + Tänzchen
          d.actionTick = 0.9;        // antwortet versetzt zum Besuch
        }
      }
    } else if (this.wildPhase === 'greet') {
      this.face = d.x > this.x ? 1 : -1;
      this.vx = approach(this.vx, 0, 3, dt);
      this.vy = approach(this.vy, 0, 3, dt);
      t.headRot = -0.12;
      this.greetTick -= dt;
      if (this.greetTick <= 0) {
        this.greetTick = 1.8;
        e.sound.quack(this.model.quackPitch * 1.02);
        var hw = this.headWorld();
        e.fx.note(hw.x + this.dirF * 6, hw.y - 8);
        this.wildQuackT = 0.5;
      }
      this.wildQuackT = Math.max(0, (this.wildQuackT || 0) - dt);
      if (this.wildQuackT > 0) t.beakOpen = Math.sin(this.wildQuackT * Math.PI * 2) * 0.6 + 0.2;
      if (this.stTime > 3.6) {
        // Nach dem Duett wird getanzt!
        this.wildPhase = 'dance';
        this.stTime = 0;
        this.danceNoteT = 0.25;
        e.sound.quack(this.model.quackPitch * 1.2, true);
      }
    } else if (this.wildPhase === 'dance') {
      // Synchrones Tänzchen: gleicher Takt wie die Haupt-Ente (e.time),
      // aber spiegelbildlich — mit gemeinsamer Pirouette in der Mitte.
      var beat = e.time * 7.5;
      var dk2 = this.stTime;
      var denv2 = Math.min(1, dk2 * 3) * clamp((3.6 - dk2) * 2, 0, 1);
      this.vx = approach(this.vx, 0, 4, dt);
      this.vy = approach(this.vy, 0, 4, dt);
      t.eyeHappy = 1;
      t.squash = 1 + Math.sin(beat) * 0.07 * denv2;
      t.wobble = Math.sin(beat * 0.5 + Math.PI) * 0.5 * denv2;
      t.wingLift = 0.25 + Math.max(0, Math.sin(beat)) * 0.4 * denv2;
      t.headRot = -0.1 + Math.sin(beat + 1.2) * 0.15 * denv2;
      t.beakOpen = Math.max(0, Math.sin(beat)) * 0.25 * denv2;
      if (dk2 > 1.55 && dk2 < 2.35) {
        this.dirF = Math.cos((dk2 - 1.55) * 7.85) * (this.wildSide >= 0 ? 1 : -1);
        this.face = this.dirF >= 0 ? 1 : -1;
      } else {
        this.face = d.x > this.x ? 1 : -1;
      }
      this.danceNoteT -= dt;
      if (this.danceNoteT <= 0) {
        this.danceNoteT = 0.55;
        var hw3 = this.headWorld();
        e.fx.note(hw3.x + rand(-6, 6), hw3.y - 10);
        if (Math.random() < 0.4) e.sound.quack(this.model.quackPitch * rand(1.0, 1.25), true);
      }
      if (dk2 > 3.6) {
        this.wildPhase = 'leave';
        this.stTime = 0;
        e.stats.visits = (e.stats.visits || 0) + 1;
        e.saveStats();
        e.fx.heart((this.x + d.x) / 2, Math.min(this.y, d.y) - this.radius() * 1.9, 8);
        e.fx.heart(this.x, this.y - this.radius() * 1.8, 6);
        e.fx.heart(d.x, d.y - d.radius() * 1.8, 6);
        e.sound.quack(this.model.quackPitch * 1.3, true);
      }
    } else {
      // weiterziehen und verschwinden
      var ex = this.wildSide > 0 ? e.w + this.radius() * 4 : -this.radius() * 4;
      this.swim(dt, ex, this.wildY0, 10, 0.85);
      if (this.x < -this.radius() * 3 || this.x > e.w + this.radius() * 3 || this.stTime > 14) {
        e.visitor = null;
      }
    }

    this.blinkIn -= dt;
    if (this.blinkIn <= 0) { this.blinkIn = rand(2.2, 6); this.blinkT = 0.15; }
    if (this.blinkT > 0) { this.blinkT -= dt; t.eyeOpen = 0.05; }

    a.wingFlap = approach(a.wingFlap, t.wingFlap, 20, dt);
    a.squash = approach(a.squash, t.squash, 12, dt);
    a.eyeOpen = approach(a.eyeOpen, t.eyeOpen, 24, dt);
    a.beakOpen = approach(a.beakOpen, t.beakOpen, 22, dt);
    a.headRot = approach(a.headRot, t.headRot, 8, dt);
    a.headDip = approach(a.headDip, t.headDip, 18, dt);
    a.wobble = approach(a.wobble, t.wobble, 26, dt);
    a.wingLift = approach(a.wingLift, t.wingLift, 8, dt);
    a.eyeHappy = approach(a.eyeHappy, t.eyeHappy, 14, dt);
    a.lean = approach(a.lean, t.lean, 7, dt);
    this.integrate(dt);
  };

  // ── Brotkrumen ────────────────────────────────────────────────
  Engine.prototype.throwCrumbs = function (x, y) {
    var n = 3 + Math.floor(Math.random() * 3);
    // Krumen passen zur Entengröße — einer Riesenente winzige Krümel
    // hinzuwerfen sah verloren aus
    var k = clamp(this.cfg.size, 0.6, 2);
    for (var i = 0; i < n && this.crumbs.length < 14; i++) {
      var cx = clamp(x + rand(-26, 26), 10, this.w - 10);
      var cy = clamp(y + rand(-16, 16), 10, this.h - 10);
      this.crumbs.push({ x: cx, y: cy, size: rand(3.4, 5.4) * k, phase: Math.random() * TAU });
      if (this.cfg.effects) {
        this.fx.ripple(cx, cy, 2, 18, 0.7, 'rgba(255,255,255,0.55)', 1.6);
        this.fx.droplet(cx, cy - 4, rand(-20, 20), -rand(30, 70), 1.2);
      }
    }
    this.sound.splash(0.35);
  };

  // Crumbs stay where they were thrown on the page: scrolling moves them with
  // the content, and anything more than two screens away is forgotten.
  Engine.prototype.shiftCrumbs = function (dx, dy) {
    var far = 2 * Math.max(this.w, this.h);
    for (var i = this.crumbs.length - 1; i >= 0; i--) {
      var c = this.crumbs[i];
      c.x += dx; c.y += dy;
      if (c.x < -far || c.x > this.w + far || c.y < -far || c.y > this.h + far) this.crumbs.splice(i, 1);
    }
  };
  // The ducks live on the glass, so only crumbs inside the viewport can be
  // eaten; the rest waits on the page until it is scrolled back into view.
  Engine.prototype.crumbVisible = function (c) {
    return c.x >= 0 && c.x <= this.w && c.y >= 0 && c.y <= this.h;
  };
  Engine.prototype.nearestCrumb = function (x, y) {
    var best = null, bd = 1e18;
    for (var i = 0; i < this.crumbs.length; i++) {
      var c = this.crumbs[i];
      if (!this.crumbVisible(c)) continue;
      var dx = c.x - x, dy = c.y - y, d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = c; }
    }
    return best;
  };
  Engine.prototype.crumbsInView = function () {
    for (var i = 0; i < this.crumbs.length; i++) if (this.crumbVisible(this.crumbs[i])) return true;
    return false;
  };

  // Fisch & Krumen liegen "im Wasser" — also unter den Enten zeichnen
  Engine.prototype.drawExtras = function (ctx) {
    var t = this.time, i;

    if (this.fish) {
      var f = this.fish;
      var fr = 12 * clamp(this.cfg.size, 0.7, 1.6);
      var ang = Math.atan2(f.vy, f.vx);
      var wig = Math.sin(t * 9 + f.phase) * 0.35;
      ctx.save();
      ctx.globalAlpha = 0.5 * f.alpha;
      ctx.translate(f.x, f.y + 6);   // knapp unter der Oberfläche
      ctx.rotate(ang * 0.8);
      ctx.fillStyle = 'rgba(38,86,128,0.85)';
      // Körper
      ctx.beginPath();
      ctx.ellipse(0, 0, fr, fr * 0.42, 0, 0, TAU);
      ctx.fill();
      // Schwanzflosse wedelt
      ctx.save();
      ctx.translate(-fr * 0.9, 0);
      ctx.rotate(wig);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(-fr * 0.62, -fr * 0.42);
      ctx.lineTo(-fr * 0.62, fr * 0.42);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      // Rückenflosse
      ctx.beginPath();
      ctx.moveTo(-fr * 0.15, -fr * 0.36);
      ctx.quadraticCurveTo(fr * 0.12, -fr * 0.85, fr * 0.34, -fr * 0.34);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    if (this.leaf && !this.leaf.on && this.leaf.z <= 0) this.drawLeafObj(ctx);
    if (this.giftObj) this.drawGiftObj(ctx);

    for (i = 0; i < this.crumbs.length; i++) {
      var c = this.crumbs[i];
      var bob = Math.sin(t * 2.1 + c.phase) * 1.3;
      ctx.save();
      // kleiner Kontaktring auf dem Wasser
      ctx.strokeStyle = 'rgba(255,255,255,0.38)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(c.x, c.y + c.size * 0.55, c.size * 1.7, c.size * 0.55, 0, 0, TAU);
      ctx.stroke();
      // die Krume selbst: unregelmäßiger Brocken
      ctx.fillStyle = '#e0b073';
      ctx.strokeStyle = 'rgba(140,95,45,0.75)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(c.x + c.size, c.y + bob * 0.3);
      for (var k2 = 1; k2 <= 6; k2++) {
        var ca = k2 / 6 * TAU;
        var cr = c.size * (0.82 + 0.24 * Math.sin(c.phase * 3 + k2 * 2.4));
        ctx.lineTo(c.x + Math.cos(ca) * cr, c.y + bob * 0.3 + Math.sin(ca) * cr * 0.8);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,238,200,0.8)';
      ctx.beginPath();
      ctx.arc(c.x - c.size * 0.3, c.y + bob * 0.3 - c.size * 0.3, c.size * 0.32, 0, TAU);
      ctx.fill();
      ctx.restore();
    }
  };

  // ── Canvas ────────────────────────────────────────────────────
  // A fixed, click-through box on top of the page with a canvas in its own
  // shadow root: her stage, and the layer the autumn birds fly on.
  function overlay(attr) {
    var host = document.createElement('div');
    host.setAttribute(attr, '');
    var s = host.style;
    // The host is only as big as the ducks. A viewport-sized canvas is a
    // full-screen transparent layer, and clearing it every frame forces the
    // compositor (and the window server) to blend the whole page at 60 Hz
    // even while she is just bobbing in one spot.
    s.setProperty('position', 'fixed', 'important');
    s.setProperty('left', '0', 'important');
    s.setProperty('top', '0', 'important');
    s.setProperty('width', '1px', 'important');
    s.setProperty('height', '1px', 'important');
    s.setProperty('transform-origin', '0 0', 'important');
    s.setProperty('transform', 'translate3d(0,0,0)', 'important');
    s.setProperty('will-change', 'transform', 'important');
    s.setProperty('pointer-events', 'none', 'important');
    s.setProperty('z-index', '2147483647', 'important');
    s.setProperty('border', '0', 'important');
    s.setProperty('margin', '0', 'important');
    s.setProperty('padding', '0', 'important');
    s.setProperty('background', 'transparent', 'important');
    // paint/layout isolation: the overlay never invalidates the page's own
    // layout or paint, and the page can't affect ours
    s.setProperty('contain', 'layout paint style', 'important');

    var shadow = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    var canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:absolute;left:0;top:0;display:block;pointer-events:none;';
    shadow.appendChild(canvas);
    return { host: host, canvas: canvas };
  }

  Engine.prototype.mount = function (parent) {
    var layer = overlay('data-cursor-duck');
    (parent || document.documentElement).appendChild(layer.host);

    this.host = layer.host;
    this.canvas = layer.canvas;
    this.ctx = layer.canvas.getContext('2d');
    this.resize();
    this.bindInput();
    return this;
  };

  Engine.prototype.resize = function () {
    // visualViewport tracks the layout viewport, scrollbar included the same
    // way clientX is. Reading it does not force a page layout. A hidden tab
    // reports 0×0 — keep the last real size so she doesn't jump to the corner.
    var vv = root.visualViewport;
    var w = vv && vv.width ? vv.width : root.innerWidth;
    var h = vv && vv.height ? vv.height : root.innerHeight;
    if (!w || !h) return;
    var dprBase = Math.min(2, root.devicePixelRatio || 1);
    if (dprBase !== this.dprBase) this.stage = null;
    this.dprBase = dprBase;
    if (Math.abs(w - this.w) < 0.5 && Math.abs(h - this.h) < 0.5) return;
    this.w = w;
    this.h = h;
    // a wander goal outside the new viewport would strand her at the edge
    if (this.roam && this.duck) {
      var rm = this.duck.radius() * 2;
      this.roam.x = clamp(this.roam.x, rm, Math.max(rm, this.w - rm));
      this.roam.y = clamp(this.roam.y, rm, Math.max(rm, this.h - rm));
    }
  };

  Engine.prototype.setPointer = function (x, y) {
    this.px = x; this.py = y;
    this.pointerIdle = 0;
    // A resting duck is drawn at a low rate. A real pointer update has to
    // wake that loop on the next frame, or she would lag the cursor.
    this.wake();
  };

  // Back to full frame rate until the scene is calm again.
  Engine.prototype.wake = function () {
    this._busy = true;
    if (this.running && !this._inFrame) this._ensureLoop();
  };

  Engine.prototype.bindInput = function () {
    var self = this;
    var b = this._bound;

    b.move = function (ev) {
      if (ev.clientX === undefined) return;
      self.setPointer(ev.clientX, ev.clientY);
    };
    b.resize = function () { self.resize(); };
    b.down = function (ev) {
      self.wake();
      self.sound.unlock();
      // browsers replay a tap as mousedown/click/dblclick right after
      // touchend — the touch path below has already handled it
      if (ev.isTrusted && self._touchAt && Date.now() - self._touchAt < 700) return;
      var d = self.duck;
      if (!d || self.submerged) return;
      var dist = Math.hypot(ev.clientX - d.x, ev.clientY - d.y);
      if (self.cfg.effects) self.fx.ripple(ev.clientX, ev.clientY, 4, 34, 0.7, 'rgba(255,255,255,0.5)', 2);
      if (dist < d.radius() * 2.6 && !NO_CLICK[d.state]) {
        // Ente direkt angeklickt → sie quakt zurück
        d.setState('quack', 1.0);
        d.quacked = false;
      }
      // the touch path calls this without a button and arms its own long press
      // (ev.detail: the second press of a double-click belongs to the page's word selection)
      if (ev.button === 0 && ev.detail < 2 && !ev.ctrlKey && !ev.shiftKey && !ev.metaKey && !ev.altKey) self.armDrag(ev, false);
    };
    b.dbl = function (ev) {
      if (ev.isTrusted && self._touchAt && Date.now() - self._touchAt < 700) return;
      var d = self.duck;
      if (!d || self.submerged) return;
      var dist = ev.clientX !== undefined ? Math.hypot(ev.clientX - d.x, ev.clientY - d.y) : 0;
      if (dist < d.radius() * 2.6) {
        // Doppelklick auf die Ente → Flügelschlagen (wie gehabt)
        if (!NO_CLICK[d.state]) d.setState('flap', 1.3);
      } else if (self.cfg.feed) {
        // Doppelklick ins Wasser → Brotkrumen werfen
        self.throwCrumbs(ev.clientX, ev.clientY);
      }
    };
    b.vis = function () {
      if (document.hidden) self.pause(); else self.resume();
    };
    // Tippen (Mitlesen) und Markieren (Selektions-Snack)
    b.key = function (ev) {
      self.wake();
      self.sound.unlock();
      self.pokeTyping();
      // judged before the page's own handlers can close the dialog it belongs to
      if (ev && (ev.key === 'Escape' || ev.key === 'Esc')) self._escBlocked = self.escBlocked(ev);
    };
    // Esc: bubble phase, so a page that handled the key (stopPropagation or
    // preventDefault) simply keeps it. Never prevents or stops anything itself.
    b.esc = function (ev) {
      if (ev.key !== 'Escape' && ev.key !== 'Esc') return;
      if (self.drag) { self.endDrag(true); return; }   // mid-drag it just lets her go
      if (ev.repeat || ev.isComposing || ev.defaultPrevented || self._escBlocked) return;
      if (ev.ctrlKey || ev.shiftKey || ev.metaKey || ev.altKey) return;
      self.pressEsc();
    };
    // ── Picking her up ─────────────────────────────────────────
    // Only armed by a press on her. A press that doesn't travel stays an
    // ordinary click on whatever is underneath; these listeners exist only
    // between press and release, so the page pays nothing the rest of the time.
    b.dragMove = function (ev) {
      var g = self.drag;
      if (!g || g.touch || ev.pointerType === 'touch') return;
      if (ev.buttons === 0) { self.endDrag(); return; }   // the release went missing
      if (!g.active && Math.hypot(ev.clientX - g.x0, ev.clientY - g.y0) >= 5) self.beginDrag();
      // the page saw the press, so it also gets the release — but no drag
      if (g.active) ev.stopImmediatePropagation();
    };
    b.dragUp = function () { self.endDrag(); };
    b.dragLost = function () { self.endDrag(); };
    b.dragBlock = function (ev) { ev.preventDefault(); };
    b.dragTouchMove = function (ev) {
      var g = self.drag;
      if (!g || !g.touch) return;
      if (ev.touches && ev.touches.length > 1) { self.endDrag(); return; }
      var t = ev.changedTouches && ev.changedTouches[0];
      if (!g.active) {
        // the finger set off before the long press was up: that's a scroll
        if (t && Math.hypot(t.clientX - g.x0, t.clientY - g.y0) > 10) self.endDrag();
        return;
      }
      if (ev.cancelable) ev.preventDefault();
    };
    // debounced: selectionchange fires for every mouse move of a drag
    // selection — one geometry read once the selection has settled is enough
    b.sel = function () {
      if (self._selTimer) clearTimeout(self._selTimer);
      self._selTimer = setTimeout(function () { self._selTimer = 0; self.pokeSelection(); }, 250);
    };
    // Touch: Position folgen, Tap = Quaken, Doppel-Tap = Flattern/Füttern —
    // läuft bewusst über die Maus-Pfade, damit Taps exakt wie Klicks wirken.
    b.touch = function (ev) {
      self.sound.unlock();
      var t = ev.changedTouches && ev.changedTouches[0];
      if (!t || t.clientX === undefined) return;
      self.setPointer(t.clientX, t.clientY);
      // The finger lands out of nowhere: no pointer speed from that jump, or
      // the tap reads as petting/startling instead of a click on the duck
      self.ppx = self.px; self.ppy = self.py; self.pointerSpeed = 0;
      self._touchAt = Date.now();
      if (ev.touches && ev.touches.length > 1) return;   // Pinch & Co.: nur Position
      var now = self._touchAt;
      var dbl = now - self._lastTap < 350 &&
        Math.hypot(t.clientX - self._lastTapX, t.clientY - self._lastTapY) < 40;
      self._lastTap = now; self._lastTapX = t.clientX; self._lastTapY = t.clientY;
      b.down({ clientX: t.clientX, clientY: t.clientY });
      if (dbl) b.dbl({ clientX: t.clientX, clientY: t.clientY });
      else self.armDrag({ clientX: t.clientX, clientY: t.clientY, target: ev.target }, true);
    };
    b.touchMove = function (ev) {
      var t = ev.changedTouches && ev.changedTouches[0];
      if (t && t.clientX !== undefined) self.setPointer(t.clientX, t.clientY);
    };
    // Scroll-Strömung: Scrollen erzeugt eine kurze "Strömung", die die
    // Enten mitzieht (Seite runter → Wasser zieht nach oben und umgekehrt).
    b.pageScroll = function () {
      self.wake();
      var y = root.scrollY || root.pageYOffset || 0;
      var x = root.scrollX || root.pageXOffset || 0;
      if (self._scrollY == null) { self._scrollY = y; self._scrollX = x; return; }
      var d = y - self._scrollY, dx = x - (self._scrollX || 0);
      self._scrollY = y; self._scrollX = x;
      // crumbs lie on the page, not on the glass: they scroll with the content
      if (d || dx) self.shiftCrumbs(-dx, -d);
      if (!self.running || self.submerged || Math.abs(d) < 3) return;
      var kick = clamp(-d * 0.9, -240, 240);
      if (self.leaf && !self.leaf.on) self.leaf.vy += kick * 0.12;
      var dk = self.duck;
      if (dk) {
        if (dk.state === 'sleep' && Math.abs(kick) > 150) {
          dk.wakeJolt();
          dk.setState('wake', 0.7);
          dk.say('!', '#ffb03d');
        } else if ((dk.state === 'goldnap' || dk.state === 'codenap') && Math.abs(kick) > 150) {
          dk.setState('swim', 1);   // bedtime plans cancelled by the earthquake
        }
        dk.vy += kick * 0.55;
        if (self.cfg.effects && Math.abs(kick) > 100 && Math.random() < 0.4) {
          self.fx.ripple(dk.x, dk.y, 4, dk.radius() * 1.3, 0.8, 'rgba(255,255,255,0.35)', 1.4);
        }
      }
      for (var bi = 0; bi < self.babies.length; bi++) self.babies[bi].vy += kick * 0.45;
      if (self.fish) self.fish.y += kick * 0.02;
      // Wellenreiten zählt — aber höchstens alle 1,5s, sonst füllt ein
      // einziger Scrollrausch den Zähler
      if (Math.abs(kick) > 180 && self.time - (self._surfT || -9) > 1.5) {
        self._surfT = self.time;
        self.stats.surfs = (self.stats.surfs || 0) + 1;
        self.saveStats();
      }
    };
    // Cursor-Position aus iframes einsammeln
    b.msg = function (ev) {
      var data = ev.data;
      // Esc pressed with the focus inside a sub-frame (frame.js checked its own fields)
      if (data && data.__cursorDuck === 1 && data.esc) {
        var inside = false;
        try { inside = ev.source !== root && ev.source.top === root; } catch (e) { /* not one of ours */ }
        if (!inside) return;
        if (self.drag) self.endDrag(true);
        else if (!self.escBlocked()) self.pressEsc();
        return;
      }
      // media reports from sub-frames carry no coordinates — the host handles those
      if (!data || data.__cursorDuck !== 1 || data.x === undefined) return;
      var frames = document.getElementsByTagName('iframe');
      for (var i = 0; i < frames.length; i++) {
        if (frames[i].contentWindow === ev.source) {
          var r = frames[i].getBoundingClientRect();
          self.setPointer(r.left + data.x, r.top + data.y);
          return;
        }
      }
    };

    root.addEventListener('mousemove', b.move, { passive: true, capture: true });
    root.addEventListener('pointermove', b.move, { passive: true, capture: true });
    root.addEventListener('mousedown', b.down, { passive: true, capture: true });
    root.addEventListener('dblclick', b.dbl, { passive: true, capture: true });
    root.addEventListener('touchstart', b.touch, { passive: true, capture: true });
    root.addEventListener('touchmove', b.touchMove, { passive: true, capture: true });
    root.addEventListener('keydown', b.key, { passive: true, capture: true });
    root.addEventListener('keydown', b.esc, { passive: true });
    document.addEventListener('selectionchange', b.sel, false);
    root.addEventListener('resize', b.resize, { passive: true });
    if (root.visualViewport) root.visualViewport.addEventListener('resize', b.resize, { passive: true });
    root.addEventListener('scroll', b.pageScroll, { passive: true });
    root.addEventListener('message', b.msg, false);
    document.addEventListener('visibilitychange', b.vis, false);
    // bfcache (pagehide) does not always pair with visibilitychange
    b.hide = function () { self.pause(); };
    b.show = function () { if (!document.hidden) self.resume(); };
    root.addEventListener('pagehide', b.hide, false);
    root.addEventListener('pageshow', b.show, false);
  };

  Engine.prototype.unbindInput = function () {
    var b = this._bound;
    if (!b.move) return;
    root.removeEventListener('mousemove', b.move, true);
    root.removeEventListener('pointermove', b.move, true);
    root.removeEventListener('mousedown', b.down, true);
    root.removeEventListener('dblclick', b.dbl, true);
    root.removeEventListener('touchstart', b.touch, true);
    root.removeEventListener('touchmove', b.touchMove, true);
    root.removeEventListener('keydown', b.key, true);
    root.removeEventListener('keydown', b.esc);
    this.endDrag();
    document.removeEventListener('selectionchange', b.sel);
    if (this._selTimer) { clearTimeout(this._selTimer); this._selTimer = 0; }
    root.removeEventListener('resize', b.resize);
    if (root.visualViewport) root.visualViewport.removeEventListener('resize', b.resize);
    root.removeEventListener('scroll', b.pageScroll);
    root.removeEventListener('message', b.msg);
    document.removeEventListener('visibilitychange', b.vis);
    root.removeEventListener('pagehide', b.hide);
    root.removeEventListener('pageshow', b.show);
  };

  // ── Loop ──────────────────────────────────────────────────────
  // Calm scenes (bobbing in place, asleep, a leftover ripple) are drawn at
  // ~30 fps. The bob is about a pixel and a half tall, so the extra frames
  // only repainted the same picture. Cursor, swimming, fish and disco stay
  // on the display refresh. Particles ride along at the scene's rate.
  Engine.prototype._ensureLoop = function () {
    if (!this.running || this._loopQueued || this._inFrame || this._parked) return;
    if (this._calmTimer) { clearTimeout(this._calmTimer); this._calmTimer = 0; }
    this._loopQueued = true;
    var self = this;
    this.raf = requestAnimationFrame(function (ts) { self._onFrame(ts); });
  };

  Engine.prototype._armCalm = function (ms) {
    if (!this.running || this._calmTimer || this._loopQueued) return;
    var self = this;
    this._calmTimer = setTimeout(function () {
      self._calmTimer = 0;
      self._ensureLoop();
    }, ms);
  };

  Engine.prototype._onFrame = function (ts) {
    this._loopQueued = false;
    if (!this.running) return;
    if (!this.last) { this.last = ts; this._ensureLoop(); return; }
    var gap = ts - this.last;
    var hot = this._busy || (this.cfg.follow && this.pointerIdle < 0.08);
    // 32 ms ≈ 30 fps. Arriving early (a pointer wake during the wait) holds
    // the calm cadence instead of chaining another full-rate frame.
    if (!hot && gap < 32) { this._armCalm(Math.max(4, 32 - gap)); return; }
    var dt = Math.min(hot ? 0.05 : 0.1, gap / 1000);
    this.last = ts;
    this._inFrame = true;
    this.step(dt);
    this._busy = this.sceneBusy();
    this.render();
    this._inFrame = false;
    if (!this.running) return;
    if (this._wantPark) { this.park(); return; }
    hot = this._busy || (this.cfg.follow && this.pointerIdle < 0.08);
    if (hot) this._ensureLoop();
    else this._armCalm(20);
  };

  Engine.prototype.start = function () {
    this.halted = false;
    if (this.running) return;
    // A background tab must not start the loop. visibilitychange resumes it.
    // rAF in a hidden tab is throttled, not stopped, and each tick still
    // used to repaint the canvas.
    if (typeof document !== 'undefined' && document.hidden) return;
    if (this.host) this.host.style.setProperty('display', this._parked ? 'none' : 'block', 'important');
    this.running = true;
    this.last = 0;
    this._busy = true;
    this._ensureLoop();
  };

  // pause/resume follow tab visibility; stop() is the user-level off switch
  // (disabled or site paused). A stopped engine must survive tab switches —
  // resume() used to restart it, which un-paused sites after every switch.
  Engine.prototype.pause = function () {
    if (this.drag) this.endDrag(true);
    this.running = false;
    this._loopQueued = false;
    this._inFrame = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    if (this._calmTimer) { clearTimeout(this._calmTimer); this._calmTimer = 0; }
  };
  Engine.prototype.resume = function () {
    if (this.cfg.enabled && !this.halted) { this.last = 0; this.start(); }
  };
  Engine.prototype.stop = function () {
    this.pause();
    this.halted = true;
    this.dropFlock();
    if (this.host) this.host.style.setProperty('display', 'none', 'important');
  };
  Engine.prototype.destroy = function () {
    this.stop();
    this.unbindInput();
    if (this.host && this.host.parentNode) this.host.parentNode.removeChild(this.host);
  };

  Engine.prototype.step = function (dt) {
    this.time += dt;

    // Scrollbars can show up without a window resize. visualViewport is a
    // viewport property, not a layout read — clientWidth on the page would
    // force a synchronous layout of the whole document.
    this.sizeCheck = (this.sizeCheck || 0) + 1;
    if (this.sizeCheck >= 30) {
      this.sizeCheck = 0;
      this.resize();
    }

    // Zeigergeschwindigkeit
    var dx = this.px - this.ppx, dy = this.py - this.ppy;
    var jump = Math.sqrt(dx * dx + dy * dy);
    var inst = jump / Math.max(0.001, dt);
    this.pointerSpeed = this.pointerSpeed * 0.6 + inst * 0.4;
    this.ppx = this.px; this.ppy = this.py;
    if (inst < 6) this.pointerIdle += dt; else this.pointerIdle = 0;
    this.typeT = Math.max(0, this.typeT - dt);
    this._selCd = Math.max(0, this._selCd - dt);

    // Cursor teleportiert (anderes Fenster, unskriptbares iframe, Randwechsel):
    // kurz "Alert" — die Ente merkt auf und holt schneller auf.
    this.alertPing = jump > 260 && this.alertT <= 0;
    this.alertT = jump > 260 ? 1.5 : Math.max(0, this.alertT - dt);

    // Wackel-Erkennung: schnelle Richtungswechsel (egal welche Achse)
    // = Tanz-Aufforderung. Kreisende Bewegungen zählen nicht — die gehören
    // dem Schwindel (dizzy) und flippen die Achsen nur langsam.
    var mvSgnX = dx > 2 ? 1 : dx < -2 ? -1 : 0;
    var mvSgnY = dy > 2 ? 1 : dy < -2 ? -1 : 0;
    var flipped = (mvSgnX && this._mvSgnX && mvSgnX !== this._mvSgnX) ||
                  (mvSgnY && this._mvSgnY && mvSgnY !== this._mvSgnY);
    if (flipped) {
      this.wiggleN = (this.wiggleN || 0) + 1;
      this.wiggleT = 1.4;
    }
    if (mvSgnX) this._mvSgnX = mvSgnX;
    if (mvSgnY) this._mvSgnY = mvSgnY;
    this.wiggleT = Math.max(0, (this.wiggleT || 0) - dt);
    if (!this.wiggleT) this.wiggleN = 0;

    this.updateFish(dt);
    this.updateLeaf(dt);
    this.updateFlock(dt);
    this.tickGift(dt);
    this.tickBrood(dt);

    // Wilde Ente: Besuch abwickeln bzw. gelegentlich einen ankündigen
    if (this.visitor) {
      this.visitor.updateWild(dt);
    } else {
      var vst = this.duck.state;
      var vCalm = vst === 'idle' || vst === 'swim' || vst === 'bob' || vst === 'look';
      if (vCalm && !this.fish && !this.crumbsInView() && this.cfg.playfulness > 0.25) {
        this.visitorCd -= dt * this.cfg.playfulness;
        if (this.visitorCd <= 0) {
          this.visitorCd = rand(150, 360);
          this.spawnVisitor();
        }
      }
    }

    // ── Disco ball: drops in now and then while the music plays ──
    if (this.mediaHoldT > 0) {
      this.mediaHoldT -= dt;
      if (this.mediaHoldT <= 0) this.setMedia(this.mediaReal);
    }
    // Reduced motion: no dancing to page media — only the popup's 🪩 button
    // (mediaHoldT) may still throw a party on request
    this.musicOn = this.mediaOn && (!this.cfg.reduceMotion || this.mediaHoldT > 0);
    if (this.mediaOn && !this.disco && this.cfg.effects && !this.cfg.reduceMotion && !this.submerged) {
      this.discoCd -= dt;
      if (this.discoCd <= 0) this.spawnDisco();
    }
    if (this.disco) {
      var dsc = this.disco, dk1 = this.duck, dr1 = dk1.radius();
      dsc.t += dt;
      dsc.spin += dt * 1.4;
      var ending = !this.mediaOn || dsc.t > dsc.dur || this.submerged ||
        dk1.state === 'sleep' || dk1.state === 'pet' || dk1.state === 'burst';
      dsc.appear = approach(dsc.appear, ending ? 0 : 1, ending ? 3 : 3.5, dt);
      dsc.x = approach(dsc.x, dk1.x, 2.5, dt);
      dsc.y = approach(dsc.y, Math.max(dr1 * 0.8 + 20, dk1.y - dr1 * 4.6), 2.5, dt);
      this.discoOn = !ending && dsc.appear > 0.5;
      if (this.discoOn && Math.random() < dt * 2.5) {
        this.fx.sparkle(dsc.x + rand(-2.5, 2.5) * dr1, dk1.y - rand(0.5, 3) * dr1,
          pick(DISCO_COLS), rand(3, 6));
      }
      if (ending && dsc.appear < 0.03) {
        this.disco = null;
        this.discoCd = rand(22, 45);
      }
    } else {
      this.discoOn = false;
    }

    if (this.roam) this.tickRoam(dt);
    this.duck.update(dt);

    // ── Küken-Nest: taucht auf, wenn Mama schläft (oder zudeckt) ──
    // ('goldnap' counts too: the nest must not sink while mama is still
    // busy diving into her gold next door)
    var mamaSleeps = this.duck.state === 'sleep' || this.duck.state === 'tuckin' ||
      this.duck.state === 'goldnap' || this.duck.state === 'codenap';
    if (mamaSleeps && this.babies.length && !this.nest) {
      var d0 = this.duck, nr0 = d0.radius();
      var nSide = d0.x > this.w / 2 ? -1 : 1;
      // Nest wächst mit Kükenzahl UND Entengröße: der Slot-Ring (bei
      // r*0.38) muss allen Küken Platz nebeneinander bieten.
      var rB = 0;
      for (var nr = 0; nr < this.babies.length; nr++) rB = Math.max(rB, this.babies[nr].radius());
      var nCount = Math.min(8, this.babies.length);
      var need = nCount >= 2
        ? (rB * 1.15) / (2 * Math.sin(Math.PI / nCount) * 0.38)
        : rB * 1.7;
      this.nest = {
        x: clamp(d0.x + nSide * nr0 * 3.1, 70, this.w - 70),
        y: clamp(d0.y + nr0 * 0.15, 70, this.h - 50),
        r: Math.max(30 * this.cfg.size, rB * 2.0, need),
        appear: 0, sink: false
      };
      if (this.cfg.effects) {
        this.fx.ripple(this.nest.x, this.nest.y, 6, this.nest.r * 1.4, 1.2, 'rgba(255,255,255,0.4)', 1.6);
      }
    }
    if (this.nest) {
      var nst = this.nest;
      if ((!mamaSleeps || !this.babies.length) && !nst.sink) {
        // Mama ist wach → das Nest versinkt blubbernd; die Küken stehen
        // sofort auf (sonst schwimmen sie 0,7 s in Schlafpose davon)
        nst.sink = true;
        for (var nw = 0; nw < this.babies.length; nw++) {
          this.babies[nw].nesting = false;
          this.babies[nw].nestTry = 0;
        }
        if (this.cfg.effects) {
          for (var nb = 0; nb < 4; nb++) {
            this.fx.bubble(nst.x + rand(-nst.r, nst.r) * 0.5, nst.y + rand(-4, 4));
          }
        }
      }
      nst.appear = approach(nst.appear, nst.sink ? 0 : 1, nst.sink ? 5 : 2.2, dt);
      if (nst.sink && nst.appear < 0.03) {
        this.nest = null;
        for (var nbi = 0; nbi < this.babies.length; nbi++) {
          this.babies[nbi].nesting = false;
          this.babies[nbi].nestTry = 0;
        }
      }
    }

    // ── Gold hoard: rises for the dive, sinks when the nap is over ──
    var dk0 = this.duck;
    var wantsHoard = !!(dk0.model.goldNap &&
      (dk0.state === 'goldnap' || (dk0.state === 'sleep' && dk0.hoardNap)));
    if (wantsHoard && !this.hoard) this.spawnHoard();
    if (this.hoard) {
      var hrd = this.hoard;
      if (!wantsHoard && !hrd.sink) {
        hrd.sink = true;
        dk0.hoardNap = false;
        if (this.cfg.effects) {
          for (var hb = 0; hb < 4; hb++) {
            this.fx.bubble(hrd.x + rand(-hrd.r, hrd.r) * 0.5, hrd.y + rand(-4, 4));
          }
          this.fx.sparkle(hrd.x, hrd.y - hrd.r * 0.4, '#ffe9a8', 5);
        }
      }
      hrd.appear = approach(hrd.appear, hrd.sink ? 0 : 1, hrd.sink ? 5 : 2.6, dt);
      // the pile glints while it is out
      if (!hrd.sink && hrd.appear > 0.5 && this.cfg.effects && Math.random() < dt * 1.1) {
        this.fx.sparkle(hrd.x + rand(-0.75, 0.75) * hrd.r,
          hrd.y - rand(0.1, 0.85) * hrd.r, '#fff3c8', rand(2.5, 5));
      }
      if (hrd.sink && hrd.appear < 0.03) this.hoard = null;
    }

    // ── Laptop: out while the techie codes and naps on it (through the
    //    wake-up, so she can look puzzled at the screen first) ──
    var wantsLaptop = !!(dk0.model.codeNap &&
      (dk0.state === 'codenap' || ((dk0.state === 'sleep' || dk0.state === 'wake') && dk0.codeNap)));
    if (wantsLaptop && !this.laptop) this.spawnLaptop();
    if (this.laptop) this.tickLaptop(dt, wantsLaptop);

    // ── Rubber duck: out while she explains her bug to it ──
    var wantsBuddy = dk0.state === 'debug';
    if (wantsBuddy && !this.buddy) this.spawnBuddy();
    if (this.buddy) this.tickBuddy(dt, wantsBuddy);

    // Küken folgen der Spur der Mama — außer das Nest ruft oder es
    // liegen Krumen im Wasser.
    var nestOpen = this.nest && !this.nest.sink ? this.nest : null;
    for (var i = 0; i < this.babies.length; i++) {
      var b = this.babies[i];
      var crumb = (this.crumbs.length && !nestOpen) ? this.nearestCrumb(b.x, b.y) : null;
      if (nestOpen) {
        // Jedes Küken hat seinen festen Kuschel-Platz im Nest
        b.eating = false;
        var slotA = (i / Math.max(1, this.babies.length)) * TAU + 0.7;
        var sx = nestOpen.x + Math.cos(slotA) * nestOpen.r * 0.38;
        var sy = nestOpen.y + Math.sin(slotA) * nestOpen.r * 0.17 - nestOpen.r * 0.05;
        if (!b.nesting) {
          b.swim(dt, sx, sy, 3, 1.0);
          b.nestTry = (b.nestTry || 0) + dt;
          // Angekommen, sobald Slot ODER Nestrand erreicht ist. Fallback:
          // nach 4 s Anflug wird eingekuschelt — sonst kann in schmalen
          // Fenstern die Mama-Kollision den Slot dauerhaft versperren.
          if (Math.hypot(sx - b.x, sy - b.y) < 12 ||
              Math.hypot(nestOpen.x - b.x, nestOpen.y - b.y) < nestOpen.r * 0.7 ||
              b.nestTry > 4) {
            b.nesting = true;
            b.vx = 0; b.vy = 0;
          }
        } else {
          b.x = approach(b.x, sx, 6, dt);
          b.y = approach(b.y, sy, 6, dt);
          b.vx = 0; b.vy = 0;
        }
      } else if (crumb) {
        b.swim(dt, crumb.x, crumb.y, b.radius() * 0.9, 1.1);
        var cdist = Math.hypot(crumb.x - b.x, crumb.y - b.y);
        b.eating = cdist < b.radius() * 1.8;
        if (b.eating) {
          b.nibbleT = (b.nibbleT || 0) - dt;
          if (b.nibbleT <= 0) {
            b.nibbleT = 0.4;
            crumb.size -= 0.7;   // Küken knabbern kleinere Happen
            if (this.cfg.effects) this.fx.ripple(crumb.x, crumb.y, 2, 12, 0.5, 'rgba(255,255,255,0.45)', 1.2);
            this.sound.peck();
            if (crumb.size <= 1.2) {
              this.crumbs.splice(this.crumbs.indexOf(crumb), 1);
              this.fx.sparkle(crumb.x, crumb.y - 5, '#ffe9b8', 4);
              this.stats.crumbs = (this.stats.crumbs || 0) + 1;
              this.saveStats();
            }
          }
        }
      } else {
        b.eating = false;
        var p = this.duck.sampleTrail(b.gap);
        var side = Math.sin(this.time * 2.4 + i * 1.7) * 5;
        b.swim(dt, p.x, p.y + side, 3, 1.15);
      }
      b.updateBaby(dt);
    }

    this.resolveOverlaps(dt);
    this.fx.update(dt);
    if (this.submerged) this.tickSubmerged(dt);
  };

  // Anti-Overlap: die Familie auseinanderhalten, damit kein Küken hinter
  // der Mama (oder einem Geschwister) verschwindet. Fast-harte Positions-
  // Projektion (zwei Iterationen), sonst gewinnt das Spur-Folgen den
  // Dauerkampf und drückt die Küken doch wieder in die Mama.
  Engine.prototype.resolveOverlaps = function (dt) {
    if (!this.babies.length) return;
    var group = [this.duck].concat(this.babies);
    var k = 1 - Math.exp(-30 * dt);
    var dState = this.duck.state;
    // Wenn Mama abgetaucht/geplatzt ist, gibt es nichts zu verdecken
    // (im Goldhaufen ebenso — sonst schieben die Küken sie wieder raus)
    var duckSolid = dState !== 'dive' && dState !== 'peekaboo' &&
      dState !== 'burst' && !this.duck.vanish && !this.duck.hoardNap && !this.duck.codeNap;
    for (var pass = 0; pass < 2; pass++) {
      for (var i = 0; i < group.length; i++) {
        for (var j = i + 1; j < group.length; j++) {
          var A = group[i], B = group[j];
          if (A.nesting || B.nesting) continue;
          if (A === this.duck && !duckSolid) continue;
          var minD = (A.radius() + B.radius()) * 0.92;
          if (A.eating || B.eating) minD *= 0.72;   // am Futter wird gedrängelt
          var ddx = B.x - A.x, ddy = B.y - A.y;
          var d2 = ddx * ddx + ddy * ddy;
          if (d2 >= minD * minD) continue;
          var d = Math.sqrt(d2);
          var ux, uy;
          if (d < 0.01) { ux = Math.cos(j * 2.4); uy = Math.sin(j * 2.4); d = 0.01; }
          else { ux = ddx / d; uy = ddy / d; }
          var push = (minD - d) * k;
          if (A === this.duck) {
            // Mama bleibt wo sie ist, das Küken weicht aus
            B.x += ux * push; B.y += uy * push;
          } else {
            A.x -= ux * push * 0.5; A.y -= uy * push * 0.5;
            B.x += ux * push * 0.5; B.y += uy * push * 0.5;
          }
          // aufeinander zulaufende Geschwindigkeit wegdämpfen (nur beim
          // Küken — Mamas Kurs gehört dem Cursor)
          var bvr = B.vx * ux + B.vy * uy;
          if (bvr < 0) { B.vx -= ux * bvr; B.vy -= uy * bvr; }
          if (A !== this.duck) {
            var avr = A.vx * ux + A.vy * uy;
            if (avr > 0) { A.vx -= ux * avr; A.vy -= uy * avr; }
          }
        }
      }
    }
    // Die Pushes laufen nach dem Rand-Clamp von integrate() — Küken danach
    // wieder einfangen, sonst schiebt eine Mama am Rand sie aus dem Bild
    for (var ci2 = 1; ci2 < group.length; ci2++) {
      var C = group[ci2];
      var cm = C.radius() * 1.2;
      C.x = clamp(C.x, -cm, this.w + cm);
      C.y = clamp(C.y, cm * 0.6, this.h + cm);
    }
  };

  // Küken: einfache Version des Verhaltens
  Duck.prototype.updateBaby = function (dt) {
    var a = this.a, t = this.tgt, e = this.e;
    this.stTime += dt;
    t.wingFlap = 0; t.squash = 1; t.eyeOpen = 1; t.beakOpen = 0; t.headRot = 0; t.headDip = 0;

    this.actionTick -= dt;
    if (this.actionTick <= 0) {
      this.actionTick = rand(2.5, 7);
      if (this.nesting) {
        // im Nest: nur ab und zu ein kleines Zzz
        if (Math.random() < 0.6) {
          var hn2 = this.headWorld();
          e.fx.zzz(hn2.x + 4, hn2.y - 6);
        }
      } else {
        this.babyAct = pick(['flap', 'bob', 'quack', 'look', 'doze', 'none']);
        this.babyActT = this.babyAct === 'doze' ? rand(2.5, 4.5) : rand(0.7, 1.3);
        if (this.babyAct === 'quack') {
          e.sound.quack(this.model.quackPitch);
          var hb = this.headWorld();
          e.fx.note(hb.x, hb.y - 4, 'rgba(90,110,150,0.6)');
        }
        if (this.babyAct === 'doze') {
          var hd2 = this.headWorld();
          e.fx.zzz(hd2.x + 3, hd2.y - 5);
        }
      }
    }
    if (this.nesting) {
      // Kuschelschlaf im Nest: Augen zu, Köpfchen ins Gefieder, ruhiges Atmen
      t.eyeOpen = 0;
      t.headRot = 0.14;
      t.squash = 1 + Math.sin(e.time * 1.3 + this.phase) * 0.025;
      this.babyActT = 0;
    } else if (this.eating) {
      // Krumen picken: Köpfchen nickt im Knabber-Takt
      var nib = Math.sin(e.time * 12 + this.phase);
      t.headDip = 0.5 + nib * 0.25;
      t.beakOpen = Math.max(0, nib) * 0.5;
    } else if (this.babyActT > 0) {
      this.babyActT -= dt;
      var k = this.babyActT;
      if (this.babyAct === 'flap') { t.wingFlap = Math.abs(Math.sin(e.time * 16)); t.squash = 1 + Math.sin(e.time * 16) * 0.05; }
      else if (this.babyAct === 'bob') { t.squash = 1 + Math.sin(e.time * 6) * 0.06; }
      else if (this.babyAct === 'quack') { t.beakOpen = Math.max(0, Math.sin(k * 12)) * 0.8; }
      else if (this.babyAct === 'look') { t.headRot = Math.sin(e.time * 3) * 0.3; }
      else if (this.babyAct === 'doze') { t.eyeOpen = 0.05; t.headRot = 0.15; }
    }

    // a new stage, or fresh out of the egg: a proud little wriggle
    if (this.popT > 0) {
      this.popT -= dt;
      t.beakOpen = Math.max(0, Math.sin(this.popT * 18)) * 0.6;
      if (!e.cfg.reduceMotion) {
        t.squash = 1 + Math.sin(this.popT * 22) * 0.09;
        t.wingFlap = Math.abs(Math.sin(e.time * 16));
      }
    }
    // still in the egg: it bobs up, rocks, cracks, and out she comes. Under
    // water (Esc) it simply waits.
    if (this.egg && !e.submerged && !this.diving) {
      this.egg.t += dt;
      if (this.egg.t >= EGG_HATCH) e.hatch(this);
    }
    // birds overhead: the little ones look up with her
    if (e.flock && e.duck.state === 'birdwatch' && !this.nesting && !this.eating) {
      this.face = e.flock.x >= this.x ? 1 : -1;
      t.headRot = -0.45;
      this.babyActT = 0;
    }

    // mama in the air: everybody flaps in sympathy
    if (e.drag && e.drag.active && !this.nesting) {
      t.wingFlap = Math.abs(Math.sin(e.time * 15 + this.phase));
      t.beakOpen = Math.max(0, Math.sin(e.time * 9 + this.phase)) * 0.5;
    }

    // Esc: one after the other under the surface, and back up the same way
    this.holdT = Math.max(0, (this.holdT || 0) - dt);
    var under = (e.submerged && e.subT >= (this.hideAt || 0)) || this.holdT > 0;
    if (under !== !!this.diving) {
      this.diving = under;
      if (under) { e.fx.splash(this.x, this.y, 0.45); e.sound.splash(0.3); }
      else { this.vanish = 0; e.fx.splash(this.x, this.y, 0.5); e.sound.splash(0.35); }
    }
    a.submerge = approach(a.submerge, under ? 1 : 0, 9, dt);
    if (under && a.submerge > 0.95) this.vanish = 1;

    // page media playing: the little ones bob to the beat, too — and under
    // the disco ball each one hops on its own beat (a wave through the row)
    var br = this.radius();
    if (e.discoOn && !this.nesting && !this.eating) {
      var db = e.time * 11 + this.phase * 2;
      t.wingFlap = Math.abs(Math.sin(db));
      t.squash = 1 + Math.sin(db) * 0.08;
      t.headRot = Math.sin(db * 0.5) * 0.25;
      this.hopY = Math.max(0, Math.sin(db)) * br * 0.5;
      this.babyActT = 0;
      if (Math.random() < dt * 1.2) e.fx.note(this.x + rand(-6, 6), this.y - br * 1.6, pick(DISCO_COLS));
      if (Math.random() < dt * 0.12) e.sound.quack(this.model.quackPitch);
    } else if (e.musicOn && !this.nesting && !this.eating) {
      t.squash = 1 + Math.sin(e.time * 7.5 + this.phase) * 0.06;
      t.headRot = Math.sin(e.time * 3.75 + this.phase) * 0.14;
      t.wingFlap = Math.max(0, Math.sin(e.time * 3.75 + this.phase)) * 0.25;
      this.hopY *= Math.max(0, 1 - dt * 14);
    } else {
      this.hopY *= Math.max(0, 1 - dt * 14);
    }

    // sanftes Ein-/Ausblenden der Schlafpose (Kopf rutscht ins Gefieder)
    a.sleep = approach(a.sleep, this.nesting ? 1 : 0, 3, dt);

    this.blinkIn -= dt;
    if (this.blinkIn <= 0) { this.blinkIn = rand(2, 6); this.blinkT = 0.14; }
    if (this.blinkT > 0 && !this.nesting) { this.blinkT -= dt; t.eyeOpen = 0.05; }

    a.wingFlap = approach(a.wingFlap, t.wingFlap, 20, dt);
    a.squash = approach(a.squash, t.squash, 12, dt);
    a.eyeOpen = approach(a.eyeOpen, t.eyeOpen, 24, dt);
    a.beakOpen = approach(a.beakOpen, t.beakOpen, 22, dt);
    a.headRot = approach(a.headRot, t.headRot, 8, dt);
    a.headDip = approach(a.headDip, t.headDip, 18, dt);

    var speed = this.integrate(dt);
    if (e.cfg.effects) {
      this.rippleCd -= dt;
      if (this.rippleCd <= 0 && speed > 24) {
        this.rippleCd = 0.34;
        e.fx.ripple(this.x, this.y, this.radius() * 0.2, this.radius() * 1.2, 1.0, 'rgba(255,255,255,0.28)', 1.1);
      }
    }
  };

  // States whose pose only breathes. Everything else (dance, peck, dive…)
  // wants the display refresh.
  var CALM_STATE = { idle: 1, bob: 1, look: 1, swim: 1, sleep: 1 };

  Engine.prototype.sceneBusy = function () {
    var d = this.duck;
    if (!d) return false;
    if (this.cfg.follow && this.pointerIdle < 0.2) return true;
    // Real swimming is hundreds of px/s. A few dozen is the idle sway of a
    // duckling holding station, which the slow frame rate still shows.
    if (Math.abs(d.vx) + Math.abs(d.vy) > 48) return true;
    if (!CALM_STATE[d.state]) return true;
    if (d.hopY > 0.6) return true;
    // Particles ride along at whatever rate the scene is already on. A ripple
    // left over from stopping must not pin the whole page at 60 fps.
    if (this.fish || this.visitor || this.disco || this.flock || this.fledge) return true;
    if (this.giftObj && (this.giftObj.t < 0.5 || this.giftObj.life < 0.5)) return true;
    var babies = this.babies, i, b;
    for (i = 0; i < babies.length; i++) {
      b = babies[i];
      if (Math.abs(b.vx) + Math.abs(b.vy) > 48) return true;
      if (!b.nesting && b.babyActT > 0) return true;
      if (b.egg || b.popT > 0) return true;
    }
    if (this.nest && (this.nest.sink || this.nest.appear < 0.98)) return true;
    if (this.hoard && (this.hoard.sink || this.hoard.appear < 0.98)) return true;
    if (this.laptop) return true;
    if (this.buddy && (this.buddy.sink || this.buddy.appear < 0.98 || this.buddy.squeak > 0)) return true;
    return false;
  };

  function growBox(b, x0, y0, x1, y1) {
    if (x0 < b.x0) b.x0 = x0;
    if (y0 < b.y0) b.y0 = y0;
    if (x1 > b.x1) b.x1 = x1;
    if (y1 > b.y1) b.y1 = y1;
  }

  // Generous sprite box: hats, reflection, wing-flap, glow shadow and hop.
  Engine.prototype.addDuckBounds = function (b, d) {
    if (!d) return;
    var sc = (d.model && d.model.scale) || 1;
    var r = d.radius() * sc;
    var glow = (d.model && d.model.glow) ? r * 2.4 : 0;
    var hop = Math.abs(d.hopY || 0);
    growBox(b, d.x - r * 3.8 - glow, d.y - r * 5.4 - hop - glow,
      d.x + r * 3.8 + glow, d.y + r * 2.8 + glow);
  };

  Engine.prototype.sceneBounds = function () {
    var b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    var i, far = 320;
    this.addDuckBounds(b, this.duck);
    this.addDuckBounds(b, this.visitor);
    for (i = 0; i < this.babies.length; i++) this.addDuckBounds(b, this.babies[i]);
    if (this.nest && this.nest.appear > 0.02) {
      var n = this.nest;
      growBox(b, n.x - n.r * 1.7, n.y - n.r * 1.4, n.x + n.r * 1.7, n.y + n.r * 1.2);
    }
    if (this.hoard && this.hoard.appear > 0.02) {
      var h = this.hoard;
      growBox(b, h.x - h.r * 1.8, h.y - h.r * 1.6, h.x + h.r * 1.8, h.y + h.r * 1.0);
    }
    if (this.laptop && this.laptop.appear > 0.02) {
      var lp = this.laptop, R = lp.r;
      growBox(b, lp.x - R * 2.9, lp.y - R * 3.4, lp.x + R * 2.9, lp.y + R * 1.4);
    }
    if (this.buddy && this.buddy.appear > 0.02) {
      var br = this.duck.radius() * 0.7;
      growBox(b, this.buddy.x - br * 3.2, this.buddy.y - br * 4.2,
        this.buddy.x + br * 3.2, this.buddy.y + br * 2.4);
    }
    if (this.fish && this.fish.alpha > 0.02) {
      var f = this.fish, fr = 18 * clamp(this.cfg.size, 0.7, 1.6);
      growBox(b, f.x - fr * 2.4, f.y - fr * 1.8, f.x + fr * 2.4, f.y + fr * 1.6);
    }
    for (i = 0; i < this.crumbs.length; i++) {
      var c = this.crumbs[i];
      if (c.x < -far || c.y < -far || c.x > this.w + far || c.y > this.h + far) continue;
      growBox(b, c.x - c.size * 2.4, c.y - c.size * 2.4, c.x + c.size * 2.4, c.y + c.size * 2.4);
    }
    if (this.disco && this.disco.appear > 0.02) {
      var dsc = this.disco, dr = this.duck.radius();
      var ball = Math.max(9, dr * 0.42);
      var by = dsc.y - (1 - dsc.appear) * 160;
      // spots travel out to ~3.4 radii and the ellipse adds another half;
      // the string starts at the top of the viewport, not hundreds of px above it
      var reach = dr * 6;
      var stringTop = Math.max(0, Math.min(by - 400, by - ball));
      growBox(b, dsc.x - reach, stringTop - 4, dsc.x + reach, this.duck.y + dr * 2.2);
      growBox(b, dsc.x - ball - 8, by - ball - 8, dsc.x + ball + 8, by + ball + 8);
    }
    if (this.leaf) {
      var lf = this.leaf, ls = lf.s * 1.5;
      growBox(b, lf.x - ls, lf.y - lf.z - ls, lf.x + ls, lf.y + ls);
    }
    if (this.giftObj) {
      var go = this.giftObj, gs = go.s * 2.6;
      growBox(b, go.x - gs, go.y - gs, go.x + gs, go.y + gs);
    }
    if (this.fledge) {
      // grown to mama's size, and on her way up and out
      var fg = this.fledge, fgr = this.duck.radius() * (fg.model.scale || 1);
      var fgx = fg.x + (fg.drift || 0);
      growBox(b, fgx - fgr * 3.8, fg.y - fgr * 5.4 - (fg.rise || 0), fgx + fgr * 3.8, fg.y + fgr * 2.8);
    }
    if (this.fx && this.fx.expandBounds) this.fx.expandBounds(b);
    if (!(b.x1 > b.x0) || !(b.y1 > b.y0)) {
      b.x0 = 0; b.y0 = 0; b.x1 = 1; b.y1 = 1;
    }
    // Off-screen pixels were never visible: the previous canvas was exactly
    // the viewport. A short margin lets a sprite cross the edge without the
    // 64px snap cutting it, and stops a disco string from allocating a tall
    // bitmap above the page.
    var margin = 24;
    if (b.x0 < -margin) b.x0 = -margin;
    if (b.y0 < -margin) b.y0 = -margin;
    if (b.x1 > this.w + margin) b.x1 = this.w + margin;
    if (b.y1 > this.h + margin) b.y1 = this.h + margin;
    return b;
  };

  Engine.prototype.fitStage = function (b) {
    var pad = 16;
    var x0 = b.x0 - pad, y0 = b.y0 - pad, x1 = b.x1 + pad, y1 = b.y1 + pad;
    var SNAP = 64;
    var x = Math.floor(x0 / SNAP) * SNAP;
    var y = Math.floor(y0 / SNAP) * SNAP;
    var w = Math.max(SNAP, Math.ceil(x1 / SNAP) * SNAP - x);
    var h = Math.max(SNAP, Math.ceil(y1 / SNAP) * SNAP - y);
    // Scattered crumbs or a disco string can cover the page. Past that,
    // one viewport-sized layer is the old ceiling — never bigger.
    if (w * h > this.w * this.h * 0.85) {
      x = 0; y = 0;
      w = Math.max(1, Math.ceil(this.w));
      h = Math.max(1, Math.ceil(this.h));
    }
    var s = this.stage;
    if (s && x0 >= s.x && y0 >= s.y && x1 <= s.x + s.w && y1 <= s.y + s.h) {
      // Keep the allocation while the duck swims inside it, but don't hold
      // onto a stage left over from a splash or a long swim.
      if (s.w < w * 1.45 && s.h < h * 1.45) return;
    }
    this.stage = { x: x, y: y, w: w, h: h };
    this.applyStage();
  };

  Engine.prototype.applyStage = function () {
    var s = this.stage, canvas = this.canvas, host = this.host;
    if (!s || !canvas) return;
    // Same pixel cap as before, but it now applies to the stage. A duck-sized
    // stage stays at full device scale; only a viewport-sized one scales down.
    var base = this.dprBase || Math.min(2, root.devicePixelRatio || 1);
    var cap = Math.sqrt(6e6 / Math.max(1, s.w * s.h));
    var dpr = Math.max(1, Math.min(base, cap));
    this.dpr = dpr;
    var bw = Math.max(1, Math.round(s.w * dpr));
    var bh = Math.max(1, Math.round(s.h * dpr));
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    canvas.style.width = s.w + 'px';
    canvas.style.height = s.h + 'px';
    if (host) {
      host.style.setProperty('width', s.w + 'px', 'important');
      host.style.setProperty('height', s.h + 'px', 'important');
      host.style.setProperty('transform', 'translate3d(' + s.x + 'px,' + s.y + 'px,0)', 'important');
    }
  };

  Engine.prototype.render = function () {
    var ctx = this.ctx;
    if (!ctx) return;
    var box = this.sceneBounds();
    this.fitStage(box);
    var s = this.stage;
    if (!s) return;
    var dpr = this.dpr || 1;
    // Device pixels, so a fractional dpr can't leave a dirty sliver.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, -s.x * dpr, -s.y * dpr);

    // Fisch & Brotkrumen liegen im/auf dem Wasser → unter die Enten
    if (this.fish || this.crumbs.length || this.leaf || this.giftObj) this.drawExtras(ctx);
    if (this.disco) this.drawDiscoLights(ctx);

    // Tiefensortierung: wer weiter unten schwimmt, ist weiter vorn —
    // so verdeckt nie die falsche Ente die andere. Das Nest bildet mit
    // seinen schlafenden Küken eine Einheit (Rückwand → Küken → Rand).
    var order = [];
    if (this.visitor) order.push({ y: this.visitor.y, k: 'v' });
    for (var i = 0; i < this.babies.length; i++) {
      var b = this.babies[i];
      if (!b.nesting) order.push({ y: b.y, k: 'b', o: b });
    }
    if (this.fledge) order.push({ y: this.fledge.y, k: 'f' });
    // Im Goldhaufen bildet die Ente mit dem Haufen eine Einheit
    // (Rückwand → Ente → Vorderrand), genau wie die Küken im Nest — und
    // ebenso am Laptop (Bildschirm → Ente → Tastaturkante).
    var inProp = (this.duck.hoardNap && this.hoard) || (this.duck.codeNap && this.laptop);
    if (!inProp) order.push({ y: this.duck.y, k: 'd' });
    if (this.nest) order.push({ y: this.nest.y, k: 'n' });
    if (this.hoard) order.push({ y: this.hoard.y, k: 'g' });
    if (this.laptop) order.push({ y: this.laptop.y, k: 'l' });
    if (this.buddy) order.push({ y: this.buddy.y, k: 'u' });
    order.sort(function (p, q) { return p.y - q.y; });

    for (var oi = 0; oi < order.length; oi++) {
      var it = order[oi];
      if (it.k === 'v') DuckRender.draw(ctx, this.visitor.model, this.visitor.pose());
      else if (it.k === 'b') this.drawBaby(ctx, it.o);
      else if (it.k === 'f') this.drawFledge(ctx);
      else if (it.k === 'd') DuckRender.draw(ctx, this.duck.model, this.duck.pose());
      else if (it.k === 'g') this.drawHoard(ctx);
      else if (it.k === 'l') this.drawLaptop(ctx);
      else if (it.k === 'u') this.drawBuddy(ctx);
      else this.drawNest(ctx);
    }
    if (this.duck.carry) this.drawCarry(ctx);
    if (this.leaf && (this.leaf.on || this.leaf.z > 0)) this.drawLeafObj(ctx);   // on her head, or still falling
    if (this.cfg.effects) this.fx.draw(ctx);
    if (this.disco) this.drawDiscoBall(ctx);   // hangs above everything
    if (this.flock || this.sky) this.renderSky();
  };

  // ── Küken-Nest zeichnen ───────────────────────────────────────
  Engine.prototype.drawNest = function (ctx) {
    var n = this.nest;
    if (!n || n.appear < 0.02) return;
    this.drawNestRing(ctx, true);
    var ns = [];
    for (var i = 0; i < this.babies.length; i++) {
      if (this.babies[i].nesting) ns.push(this.babies[i]);
    }
    ns.sort(function (a, b) { return a.y - b.y; });
    for (var j = 0; j < ns.length; j++) this.drawBaby(ctx, ns[j]);
    this.drawNestRing(ctx, false);
  };

  Engine.prototype.drawNestRing = function (ctx, back) {
    var n = this.nest, ap = n.appear;
    var r = n.r * (0.72 + 0.28 * ap);
    var ry = r * 0.42;
    var y = n.y + (1 - ap) * n.r * 0.9;   // taucht von unten auf / sinkt ab
    var browns = ['#8a6a42', '#6d5232', '#a3835c'];
    ctx.save();
    ctx.globalAlpha *= Math.min(1, ap * 1.5) * this.cfg.opacity;
    if (back) {
      // Kontaktring auf dem Wasser
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(n.x, y + ry * 0.5, r * 1.2, ry * 0.62, 0, 0, TAU);
      ctx.stroke();
      // Stroh-Innenfläche
      var sg = ctx.createLinearGradient(0, y - ry, 0, y + ry);
      sg.addColorStop(0, '#e8cd9a');
      sg.addColorStop(1, '#c8a26b');
      ctx.fillStyle = sg;
      ctx.beginPath();
      ctx.ellipse(n.x, y, r * 0.94, ry * 0.94, 0, 0, TAU);
      ctx.fill();
      // ein paar Strohhalme
      ctx.strokeStyle = 'rgba(140,105,60,0.5)';
      ctx.lineWidth = 1.2;
      for (var s = 0; s < 5; s++) {
        var sa = s * 1.7 + 0.4;
        ctx.beginPath();
        ctx.moveTo(n.x + Math.cos(sa) * r * 0.55, y + Math.sin(sa) * ry * 0.5);
        ctx.quadraticCurveTo(n.x + Math.cos(sa + 1) * r * 0.3, y,
          n.x + Math.cos(sa + 2.2) * r * 0.5, y + Math.sin(sa + 2.2) * ry * 0.45);
        ctx.stroke();
      }
      // hinterer Rand (obere Ellipsenhälfte)
      for (var b1 = 0; b1 < 3; b1++) {
        ctx.strokeStyle = browns[b1];
        ctx.lineWidth = r * (0.14 - b1 * 0.03);
        ctx.beginPath();
        ctx.ellipse(n.x, y - b1 * 1.5, r * (1 - b1 * 0.05), ry * (1 - b1 * 0.06), 0, Math.PI, TAU);
        ctx.stroke();
      }
    } else {
      // vorderer Rand (untere Hälfte, dicker — dahinter kuscheln die Küken)
      for (var b2 = 0; b2 < 3; b2++) {
        ctx.strokeStyle = browns[b2];
        ctx.lineWidth = r * (0.17 - b2 * 0.035);
        ctx.beginPath();
        ctx.ellipse(n.x, y + b2 * 1.2, r * (1 - b2 * 0.06), ry * (1 - b2 * 0.07), 0, 0, Math.PI);
        ctx.stroke();
      }
      // Zweig-Textur: kurze schräge Striche auf dem Vorderrand
      ctx.strokeStyle = 'rgba(60,42,22,0.35)';
      ctx.lineWidth = 1.3;
      for (var t2 = 0; t2 < 7; t2++) {
        var ta = 0.25 + (t2 / 7) * (Math.PI - 0.5);
        var tx = n.x + Math.cos(ta) * r, ty = y + Math.sin(ta) * ry;
        ctx.beginPath();
        ctx.moveTo(tx - 4, ty - 3);
        ctx.lineTo(tx + 4, ty + 3);
        ctx.stroke();
      }
    }
    ctx.restore();
  };

  // ── Gold hoard (tycoon bedtime) ───────────────────────────────
  Engine.prototype.spawnHoard = function () {
    var d = this.duck, r = d.radius();
    var side = d.x > this.w / 2 ? -1 : 1;
    // keep clear of the nest so the pile never buries the ducklings
    if (this.nest && !this.nest.sink) side = this.nest.x > d.x ? -1 : 1;
    var hr = Math.max(30 * this.cfg.size, r * 1.55);
    this.hoard = {
      x: clamp(d.x + side * (r * 2.7 + hr * 0.5), hr + 24, this.w - hr - 24),
      y: clamp(d.y, 80, this.h - 40),
      r: hr, appear: 0, sink: false,
      coins: [], front: []
    };
    // scatter the coins once at spawn so the pile doesn't shimmer
    for (var i = 0; i < 15; i++) {
      var u = rand(-1, 1);
      var surf = Math.cos(u * Math.PI / 2);   // mound height at u (0..1)
      this.hoard.coins.push({
        dx: u * 1.12, dy: -surf * rand(0.25, 0.88),
        s: rand(0.15, 0.23), rot: rand(-0.5, 0.5), tone: (Math.random() * 3) | 0
      });
    }
    for (var j = 0; j < 8; j++) {
      this.hoard.front.push({
        dx: rand(-1.05, 1.05), dy: rand(-0.24, 0.1),
        s: rand(0.17, 0.26), rot: rand(-0.5, 0.5), tone: (Math.random() * 3) | 0
      });
    }
    if (this.cfg.effects) {
      this.fx.ripple(this.hoard.x, this.hoard.y, 6, this.hoard.r * 1.4, 1.2, 'rgba(255,255,255,0.4)', 1.6);
    }
    return this.hoard;
  };

  function drawCoin(ctx, x, y, s, rot, tone) {
    var tones = ['#f6c945', '#ffd75e', '#eab62f'];
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.fillStyle = tones[tone % 3];
    ctx.beginPath(); ctx.ellipse(0, 0, s, s * 0.72, 0, 0, TAU); ctx.fill();
    ctx.strokeStyle = 'rgba(146,96,14,0.55)';
    ctx.lineWidth = Math.max(0.8, s * 0.2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,243,200,0.75)';
    ctx.lineWidth = Math.max(0.6, s * 0.13);
    ctx.beginPath(); ctx.ellipse(0, 0, s * 0.58, s * 0.4, 0, 0, TAU); ctx.stroke();
    ctx.restore();
  }

  Engine.prototype.drawHoard = function (ctx) {
    var h = this.hoard;
    if (!h || h.appear < 0.02) return;
    this.drawHoardPart(ctx, true);
    if (this.duck.hoardNap) DuckRender.draw(ctx, this.duck.model, this.duck.pose());
    this.drawHoardPart(ctx, false);
  };

  Engine.prototype.drawHoardPart = function (ctx, back) {
    var h = this.hoard, ap = h.appear;
    var r = h.r * (0.72 + 0.28 * ap);
    var H = r * 0.92;                        // mound height
    var y0 = h.y + (1 - ap) * h.r * 0.9;     // rises from below / sinks away
    var x = h.x, i, c;
    ctx.save();
    ctx.globalAlpha *= Math.min(1, ap * 1.5) * this.cfg.opacity;
    if (back) {
      // contact ring on the water
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(x, y0 + r * 0.16, r * 1.42, r * 0.34, 0, 0, TAU);
      ctx.stroke();
      // the mound itself: two soft humps of gold
      var mg = ctx.createLinearGradient(0, y0 - H, 0, y0 + r * 0.3);
      mg.addColorStop(0, '#ffe27a');
      mg.addColorStop(1, '#d9a521');
      ctx.fillStyle = mg;
      ctx.beginPath();
      ctx.moveTo(x - r * 1.35, y0 + r * 0.02);
      ctx.bezierCurveTo(x - r * 1.15, y0 - H * 0.45, x - r * 0.6, y0 - H * 0.98, x - r * 0.12, y0 - H * 0.99);
      ctx.bezierCurveTo(x + r * 0.05, y0 - H * 1.06, x + r * 0.22, y0 - H * 0.92, x + r * 0.34, y0 - H * 0.78);
      ctx.bezierCurveTo(x + r * 0.7, y0 - H * 0.6, x + r * 1.1, y0 - H * 0.25, x + r * 1.35, y0 + r * 0.02);
      ctx.quadraticCurveTo(x, y0 + r * 0.3, x - r * 1.35, y0 + r * 0.02);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(150,100,20,0.4)';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      // a soft crater dimple, right where she lands
      ctx.fillStyle = 'rgba(169,124,28,0.4)';
      ctx.beginPath();
      ctx.ellipse(x + r * 0.04, y0 - H * 0.7, r * 0.4, r * 0.13, -0.04, 0, TAU);
      ctx.fill();
      for (i = 0; i < h.coins.length; i++) {
        c = h.coins[i];
        drawCoin(ctx, x + c.dx * r, y0 + c.dy * r, c.s * r, c.rot, c.tone);
      }
      // fixed glints on the summit
      ctx.fillStyle = 'rgba(255,248,216,0.9)';
      DuckRender.star(ctx, x - r * 0.55, y0 - H * 0.72, r * 0.09);
      DuckRender.star(ctx, x + r * 0.5, y0 - H * 0.5, r * 0.07);
    } else {
      // front rim: a lower ridge of coins the duck sinks in behind
      var fg = ctx.createLinearGradient(0, y0 - H * 0.42, 0, y0 + r * 0.32);
      fg.addColorStop(0, '#f6ce56');
      fg.addColorStop(1, '#c8961d');
      ctx.fillStyle = fg;
      ctx.beginPath();
      ctx.moveTo(x - r * 1.3, y0 + r * 0.06);
      ctx.bezierCurveTo(x - r * 0.9, y0 - H * 0.3, x - r * 0.3, y0 - H * 0.38, x, y0 - H * 0.36);
      ctx.bezierCurveTo(x + r * 0.35, y0 - H * 0.4, x + r * 0.9, y0 - H * 0.26, x + r * 1.3, y0 + r * 0.06);
      ctx.quadraticCurveTo(x, y0 + r * 0.34, x - r * 1.3, y0 + r * 0.06);
      ctx.closePath();
      ctx.fill();
      for (i = 0; i < h.front.length; i++) {
        c = h.front[i];
        drawCoin(ctx, x + c.dx * r, y0 + c.dy * r, c.s * r, c.rot, c.tone);
      }
      ctx.fillStyle = 'rgba(255,248,216,0.9)';
      DuckRender.star(ctx, x + r * 0.85, y0 - r * 0.02, r * 0.08);
    }
    ctx.restore();
  };

  // ── Laptop (techie bedtime) ───────────────────────────────────
  // Rises beside her like the gold hoard. Seen from the front-right: the
  // screen is a wide panel at the back, leaning a little toward the viewer,
  // the keyboard deck in front of it — she sits at the deck's end.
  Engine.prototype.spawnLaptop = function () {
    var d = this.duck, r = d.radius();
    // toward the middle of the page, and never on top of the nest
    var side = d.x > this.w / 2 ? -1 : 1;
    if (this.nest && !this.nest.sink) side = this.nest.x > d.x ? -1 : 1;
    var R = Math.max(26 * this.cfg.size, r * 1.35);
    this.laptop = {
      x: clamp(d.x + side * (r * 2.2 + R), R + 24, this.w - R - 24),
      y: clamp(d.y, R * 1.75 + 12, this.h - 40),   // the open screen must fit above
      r: R, side: -side,                            // she sits on the side she came from
      appear: 0, sink: false, lid: 1, t: 0, glow: 0,
      lines: [{ ind: 0, toks: [] }], depth: 0, keyPulse: 0, keyHot: 0,
      build: null, badge: 0, badgeOk: true, flood: 0, saver: null, jolt: 0
    };
    if (this.cfg.effects) {
      this.fx.ripple(this.laptop.x, this.laptop.y, 6, R * 1.4, 1.2, 'rgba(255,255,255,0.4)', 1.6);
    }
    return this.laptop;
  };

  // One keystroke on the screen: a coloured token, indented like a real
  // file, with line breaks and blocks that open and close now and then
  Engine.prototype.laptopType = function (lp) {
    var line = lp.lines[lp.lines.length - 1];
    var used = 0.06 + line.ind * 0.07;
    for (var i = 0; i < line.toks.length; i++) used += line.toks[i].w + 0.03;
    lp.keyHot = (Math.random() * 27) | 0;
    if (line.toks.length && (used > 0.66 || Math.random() < 0.22)) {
      if (Math.random() < 0.35) lp.depth = clamp(lp.depth + (Math.random() < 0.55 ? 1 : -1), 0, 3);
      lp.lines.push({ ind: lp.depth, toks: [] });
      if (lp.lines.length > 6) lp.lines.shift();
      return;
    }
    var first = !line.toks.length;
    line.toks.push({
      w: rand(0.06, 0.2),
      c: first ? (Math.random() < 0.5 ? 0 : 4) : (Math.random() * CODE_COLS.length) | 0
    });
  };

  Engine.prototype.laptopBuild = function (lp) {
    lp.build = { k: 0, dur: rand(0.9, 1.4), fail: Math.random() < 0.2 };
  };

  Engine.prototype.tickLaptop = function (dt, wanted) {
    var lp = this.laptop, d = this.duck;
    lp.t += dt;
    if (!wanted && !lp.sink) {
      // lid down (clack), then it sinks like the nest and the hoard
      lp.sink = true;
      d.codeNap = false;
      this.sound.key(true);
      if (this.cfg.effects) {
        for (var b = 0; b < 4; b++) this.fx.bubble(lp.x + rand(-lp.r, lp.r) * 0.6, lp.y + rand(-4, 4));
      }
    }
    lp.lid = approach(lp.lid, lp.sink ? 0 : 1, lp.sink ? 9 : 6, dt);
    lp.appear = approach(lp.appear, lp.sink ? 0 : 1, lp.sink ? 4 : 2.6, dt);
    lp.keyPulse = Math.max(0, lp.keyPulse - dt * 9);
    lp.glow = approach(lp.glow, (!lp.sink && lp.appear > 0.5) ? (lp.saver ? 0.45 : 1) : 0, 3, dt);
    if (lp.build) {
      lp.build.k = Math.min(1, lp.build.k + dt / lp.build.dur);
      if (lp.build.k >= 1) { lp.badge = 1.1; lp.badgeOk = !lp.build.fail; lp.build = null; }
    }
    lp.badge = Math.max(0, lp.badge - dt);
    if (lp.jolt) { lp.flood = 0; lp.saver = null; lp.jolt = 0; }   // woke up: the key lets go
    if (lp.flood > 0) {
      lp.flood += dt;
      // the held key runs for a bit, then the screensaver takes over
      if (lp.flood > 2.6 && !lp.saver && d.codeNap) {
        lp.saver = { x: 0.35, y: 0.4, vx: 0.26, vy: 0.19, col: pick(DISCO_COLS) };
      }
    }
    if (lp.saver) {
      // the bouncing logo: a new colour per wall, a little sparkle for the corner
      var sv = lp.saver, hit = 0;
      sv.x += sv.vx * dt; sv.y += sv.vy * dt;
      if (sv.x < 0) { sv.x = 0; sv.vx = -sv.vx; hit++; } else if (sv.x > 0.7) { sv.x = 0.7; sv.vx = -sv.vx; hit++; }
      if (sv.y < 0) { sv.y = 0; sv.vy = -sv.vy; hit++; } else if (sv.y > 0.78) { sv.y = 0.78; sv.vy = -sv.vy; hit++; }
      if (hit) {
        var ci = (DISCO_COLS.indexOf(sv.col) + 1 + ((Math.random() * 4) | 0)) % DISCO_COLS.length;
        sv.col = DISCO_COLS[ci];
        if (hit === 2 && this.cfg.effects) {
          this.fx.sparkle(lp.x - lp.side * lp.r * 0.2, lp.y - lp.r * 1.25, '#ffffff', 7);
        }
      }
    }
    if (lp.sink && lp.appear < 0.03) this.laptop = null;
  };

  Engine.prototype.drawLaptop = function (ctx) {
    var lp = this.laptop;
    if (!lp || lp.appear < 0.02) return;
    this.drawLaptopPart(ctx, true);
    if (this.duck.codeNap) DuckRender.draw(ctx, this.duck.model, this.duck.pose());
    this.drawLaptopPart(ctx, false);
  };

  Engine.prototype.drawLaptopPart = function (ctx, back) {
    var lp = this.laptop, ap = lp.appear, R = lp.r;
    var y0 = lp.y + (1 - ap) * R * 1.2;     // rises from below / sinks away
    var bx0 = -R * 1.15, bx1 = R * 0.75, by = -R * 0.36;   // back edge of the deck
    ctx.save();
    ctx.globalAlpha *= Math.min(1, ap * 1.5) * this.cfg.opacity;
    ctx.translate(lp.x, y0);
    ctx.scale(lp.side, 1);                   // keyboard end toward her
    if (back) {
      // contact ring on the water
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(-R * 0.1, R * 0.1, R * 1.3, R * 0.3, 0, 0, TAU);
      ctx.stroke();
      // screen light on the water and on her
      if (lp.glow > 0.02) {
        var pulse = 0.85 + 0.15 * Math.sin(lp.t * 2.1);
        var gl = ctx.createRadialGradient(-R * 0.2, -R * 0.5, R * 0.1, -R * 0.2, -R * 0.5, R * 2.2);
        gl.addColorStop(0, 'rgba(90,208,255,' + (0.22 * lp.glow * pulse).toFixed(3) + ')');
        gl.addColorStop(1, 'rgba(90,208,255,0)');
        ctx.fillStyle = gl;
        ctx.beginPath(); ctx.ellipse(-R * 0.2, -R * 0.3, R * 2.4, R * 1.4, 0, 0, TAU); ctx.fill();
      }
      // the screen: hinged at the deck's back edge, leaning a little toward
      // the viewer (a shear); the lid folds down on the way out
      var H = R * 1.25 * lp.lid, inset = R * 0.07;
      if (H > 1) {
        var k = R * 0.1 / H;
        ctx.save();
        ctx.transform(1, 0, -k, 1, k * by, 0);
        ctx.fillStyle = '#1c1f26';
        rrect(ctx, bx0, by - H, bx1 - bx0, H, R * 0.05); ctx.fill();
        // the panel only while the lid is open enough to hold one
        if (H > inset * 2.5) {
          this.drawScreen(ctx, bx0 + inset, by - H + inset, bx1 - bx0 - inset * 2, H - inset * 2);
        }
        ctx.restore();
      }
      // deck top face and its keys, the one just hit lit up
      ctx.fillStyle = '#2c3038';
      ctx.beginPath();
      ctx.moveTo(bx0, by); ctx.lineTo(bx1, by); ctx.lineTo(R * 0.95, 0); ctx.lineTo(-R * 0.95, 0);
      ctx.closePath(); ctx.fill();
      for (var row = 0; row < 3; row++) {
        var ky = by + R * 0.05 + row * R * 0.095;
        var shift = (ky - by) / (0 - by) * R * 0.2;   // the deck's perspective skew
        for (var col = 0; col < 9; col++) {
          var kx = bx0 + R * 0.14 + shift + col * R * 0.19;
          ctx.fillStyle = (lp.keyPulse > 0 && lp.keyHot === row * 9 + col) ? '#5ad0ff' : '#3b414f';
          ctx.fillRect(kx, ky, R * 0.14, R * 0.06);
        }
      }
    } else {
      // deck front face: the edge she sits behind
      ctx.fillStyle = '#1d2027';
      ctx.fillRect(-R * 0.95, 0, R * 1.9, R * 0.12);
      ctx.fillStyle = 'rgba(255,255,255,0.14)';
      ctx.fillRect(-R * 0.95, 0, R * 1.9, R * 0.02);
    }
    ctx.restore();
  };

  // What's on the screen: an editor with coloured code, a build bar and
  // its verdict, the flood of a held key, or the screensaver
  Engine.prototype.drawScreen = function (ctx, x, y, w, h) {
    var lp = this.laptop;
    ctx.save();
    rrect(ctx, x, y, w, h, w * 0.02); ctx.clip();
    if (lp.saver) {
      ctx.fillStyle = '#05070a'; ctx.fillRect(x, y, w, h);
      var sv = lp.saver, lw = w * 0.3, lh0 = h * 0.22;
      var lx = x + sv.x * w, ly = y + sv.y * h;
      ctx.fillStyle = sv.col;
      rrect(ctx, lx, ly, lw, lh0, lh0 * 0.3); ctx.fill();
      // a tiny duck on the logo
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.beginPath(); ctx.ellipse(lx + lw * 0.45, ly + lh0 * 0.62, lw * 0.22, lh0 * 0.2, 0, 0, TAU); ctx.fill();
      ctx.beginPath(); ctx.arc(lx + lw * 0.62, ly + lh0 * 0.36, lh0 * 0.17, 0, TAU); ctx.fill();
      ctx.beginPath();
      ctx.moveTo(lx + lw * 0.74, ly + lh0 * 0.34); ctx.lineTo(lx + lw * 0.86, ly + lh0 * 0.4);
      ctx.lineTo(lx + lw * 0.74, ly + lh0 * 0.46); ctx.closePath(); ctx.fill();
      ctx.restore();
      return;
    }
    ctx.fillStyle = '#0d1117'; ctx.fillRect(x, y, w, h);
    // title bar with three little lights
    ctx.fillStyle = '#161b22'; ctx.fillRect(x, y, w, h * 0.13);
    var lights = ['#ff5f57', '#febc2e', '#28c840'];
    for (var i = 0; i < 3; i++) {
      ctx.fillStyle = lights[i];
      ctx.beginPath(); ctx.arc(x + w * (0.05 + i * 0.06), y + h * 0.065, h * 0.03, 0, TAU); ctx.fill();
    }
    var lh = h * 0.105, ty = y + h * 0.19;
    if (lp.flood > 0) {
      // a key is stuck: the same character floods the editor line by line
      var n = Math.min(66, Math.floor(lp.flood * 45));
      ctx.fillStyle = '#c3e88d';
      for (var f = 0; f < n; f++) {
        ctx.fillRect(x + w * (0.06 + (f % 11) * 0.08), ty + Math.floor(f / 11) * lh, w * 0.055, lh * 0.55);
      }
      ctx.restore();
      return;
    }
    for (var li = 0; li < lp.lines.length; li++) {
      var line = lp.lines[li];
      var cx = x + w * (0.06 + line.ind * 0.07), cy = ty + li * lh;
      for (var ti = 0; ti < line.toks.length; ti++) {
        var tok = line.toks[ti];
        ctx.fillStyle = CODE_COLS[tok.c];
        ctx.fillRect(cx, cy, w * tok.w, lh * 0.55);
        cx += w * (tok.w + 0.03);
      }
      if (li === lp.lines.length - 1 && Math.floor(lp.t * 2.5) % 2 === 0) {
        ctx.fillStyle = '#e6e6e6';
        ctx.fillRect(cx, cy, w * 0.02, lh * 0.6);   // the caret
      }
    }
    if (lp.build) {
      ctx.fillStyle = '#21262d'; ctx.fillRect(x + w * 0.06, y + h * 0.88, w * 0.88, h * 0.06);
      ctx.fillStyle = '#82aaff'; ctx.fillRect(x + w * 0.06, y + h * 0.88, w * 0.88 * lp.build.k, h * 0.06);
    }
    if (lp.badge > 0) {
      // build verdict: a green tick or a red cross, top right
      var bs = h * 0.22, bxp = x + w - bs * 1.3, byp = y + h * 0.2;
      ctx.fillStyle = lp.badgeOk ? '#238636' : '#b62324';
      rrect(ctx, bxp, byp, bs, bs, bs * 0.25); ctx.fill();
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = Math.max(1, bs * 0.14); ctx.lineCap = 'round';
      ctx.beginPath();
      if (lp.badgeOk) {
        ctx.moveTo(bxp + bs * 0.25, byp + bs * 0.52); ctx.lineTo(bxp + bs * 0.45, byp + bs * 0.72);
        ctx.lineTo(bxp + bs * 0.78, byp + bs * 0.3);
      } else {
        ctx.moveTo(bxp + bs * 0.28, byp + bs * 0.28); ctx.lineTo(bxp + bs * 0.72, byp + bs * 0.72);
        ctx.moveTo(bxp + bs * 0.72, byp + bs * 0.28); ctx.lineTo(bxp + bs * 0.28, byp + bs * 0.72);
      }
      ctx.stroke();
    }
    ctx.restore();
  };

  // ── Rubber duck (debugging buddy) ─────────────────────────────
  Engine.prototype.spawnBuddy = function () {
    var d = this.duck, r = d.radius();
    var face = d.face >= 0 ? 1 : -1;
    this.buddy = {
      x: clamp(d.x + face * r * 1.9, r, this.w - r), y: d.y + r * 0.1,
      face: -face, appear: 0, sink: false, t: 0, phase: Math.random() * TAU, squeak: 0
    };
    if (this.cfg.effects) this.fx.ripple(this.buddy.x, this.buddy.y, 4, r * 1.2, 1.0, 'rgba(255,255,255,0.4)', 1.4);
    return this.buddy;
  };

  Engine.prototype.tickBuddy = function (dt, wanted) {
    var bd = this.buddy;
    bd.t += dt;
    if (!wanted && !bd.sink) {
      bd.sink = true;
      if (this.cfg.effects) {
        for (var b = 0; b < 3; b++) this.fx.bubble(bd.x + rand(-8, 8), bd.y + rand(-2, 4));
      }
    }
    bd.appear = approach(bd.appear, bd.sink ? 0 : 1, bd.sink ? 5 : 3, dt);
    bd.squeak = Math.max(0, bd.squeak - dt);
    if (bd.sink && bd.appear < 0.03) this.buddy = null;
  };

  Engine.prototype.drawBuddy = function (ctx) {
    var bd = this.buddy;
    if (!bd || bd.appear < 0.02) return;
    var r = this.duck.radius() * 0.5;
    var sq = bd.squeak > 0 ? Math.sin(bd.squeak * 20) * 0.08 : 0;
    ctx.save();
    ctx.globalAlpha *= this.cfg.opacity;
    DuckRender.draw(ctx, RUBBER, {
      x: bd.x, y: bd.y, r: r, dir: bd.face, t: this.time + bd.phase,
      bob: Math.sin(this.time * 2.6 + bd.phase) * r * 0.08,
      submerge: 1 - bd.appear, squash: 1 + sq,
      beakOpen: bd.squeak > 0 ? 0.6 : 0, eyeHappy: bd.squeak > 0 ? 1 : 0,
      reflection: this.cfg.reflection
    });
    ctx.restore();
  };

  // ── Picking her up ────────────────────────────────────────────
  // Is this element something the press belongs to? Text fields and the like
  // keep their caret and selection, she only ever gets the press on plain page.
  function isFieldEl(el) {
    if (!el || !el.tagName) return false;
    var tag = el.tagName.toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (el.isContentEditable === true) return true;
    var role = el.getAttribute ? el.getAttribute('role') : null;
    return role === 'textbox' || role === 'searchbox' || role === 'combobox';
  }

  // The focused element, followed through open shadow roots.
  function deepActive() {
    var a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    return a;
  }

  Engine.prototype.armDrag = function (ev, touch) {
    var d = this.duck;
    if (this.drag || !this.running || this.submerged || !d.grabbable()) return;
    if (!d.hit(ev.clientX, ev.clientY)) return;
    var target = ev.composedPath ? ev.composedPath()[0] : ev.target;
    if (isFieldEl(target)) return;
    var self = this, b = this._bound;
    var g = this.drag = {
      x0: ev.clientX, y0: ev.clientY, touch: !!touch, active: false, timer: 0,
      offX: d.x - ev.clientX, offY: d.y - ev.clientY, homeX: d.x, homeY: d.y
    };
    // Held back at the press: Chromium goes on extending a selection once it has
    // started, whatever happens to the mouse moves. (A double-click never arms, so
    // the word under her still gets selected.) Native drags would swallow the moves.
    root.addEventListener('selectstart', b.dragBlock, true);
    root.addEventListener('dragstart', b.dragBlock, true);
    root.addEventListener('blur', b.dragLost, false);
    if (touch) {
      // Long press. Sooner than the browser's own gesture and the first move
      // would still scroll the page; once that gesture is up it won't.
      g.timer = setTimeout(function () { g.timer = 0; if (self.drag === g) self.beginDrag(); }, 520);
      root.addEventListener('touchmove', b.dragTouchMove, { passive: false, capture: true });
      root.addEventListener('touchend', b.dragLost, true);
      root.addEventListener('touchcancel', b.dragLost, true);
      root.addEventListener('contextmenu', b.dragBlock, true);
    } else {
      root.addEventListener('pointermove', b.dragMove, true);
      root.addEventListener('mousemove', b.dragMove, true);
      root.addEventListener('mouseup', b.dragUp, true);
    }
  };

  Engine.prototype.beginDrag = function () {
    var g = this.drag, d = this.duck;
    if (!g || g.active) return;
    if (!d.grabbable()) { this.endDrag(); return; }   // dived in the meantime
    // she may have moved on since the press: is she still under the pointer?
    var r = d.radius();
    if (Math.hypot(this.px - d.x, this.py - (d.y - r * 0.75)) > r * 2.2) { this.endDrag(); return; }
    g.offX = d.x - this.px; g.offY = d.y - this.py;
    g.homeX = d.x; g.homeY = d.y;
    g.active = true;
    if (d.state === 'sleep') d.wakeJolt();
    d.resetActionFlags();
    d.dragHmpf = false;
    d.setState('dragged', 99);
    d.actionTick = 0;   // the first complaint comes at once
    this.wake();
  };

  // Release, or a press that never became a drag. `held`: the button is still
  // down (Esc let her go), so the click only comes with the real release.
  Engine.prototype.endDrag = function (held) {
    var g = this.drag, b = this._bound;
    if (!g) return;
    this.drag = null;
    if (g.timer) clearTimeout(g.timer);
    root.removeEventListener('selectstart', b.dragBlock, true);
    root.removeEventListener('dragstart', b.dragBlock, true);
    root.removeEventListener('blur', b.dragLost, false);
    root.removeEventListener('pointermove', b.dragMove, true);
    root.removeEventListener('mousemove', b.dragMove, true);
    root.removeEventListener('mouseup', b.dragUp, true);
    root.removeEventListener('touchmove', b.dragTouchMove, true);
    root.removeEventListener('touchend', b.dragLost, true);
    root.removeEventListener('touchcancel', b.dragLost, true);
    if (g.touch) {
      // Windows raises the long-press context menu on release
      setTimeout(function () { root.removeEventListener('contextmenu', b.dragBlock, true); }, 400);
    }
    if (!g.active) return;
    if (!g.touch) this.swallowClick(held === true);
    var d = this.duck, r = d.radius();
    d.dragHome = { x: g.homeX, y: g.homeY };
    d.hopY = 0;
    d.setState('dragback', 9);
    if (this.cfg.effects) {
      this.fx.splash(d.x, d.y, 1.2);
      for (var i = 0; i < 4; i++) this.fx.droplet(d.x + rand(-r, r), d.y - r * 0.5, rand(-120, 120), -rand(60, 180), rand(1, 2));
    }
    this.sound.splash(1);
    this.stats.drags = (this.stats.drags || 0) + 1;
    this.saveStats();
    this.wake();
  };

  // A drag ends in a click on whatever lies under the cursor (or under the
  // press). That one is ours: the link she was dragged across stays unclicked.
  Engine.prototype.swallowClick = function (held) {
    var done = false;
    function block(ev) { ev.preventDefault(); }
    function off() {
      if (done) return;
      done = true;
      root.removeEventListener('click', eat, true);
      root.removeEventListener('mouseup', up, true);
      root.removeEventListener('mousedown', off, true);
      root.removeEventListener('selectstart', block, true);
      root.removeEventListener('dragstart', block, true);
    }
    function eat(ev) { ev.preventDefault(); ev.stopImmediatePropagation(); off(); }
    function up() { setTimeout(off, 60); }
    root.addEventListener('click', eat, true);
    if (held) {
      root.addEventListener('mouseup', up, true);
      root.addEventListener('mousedown', off, true);   // a new press: that release went missing
      // the button is still down: the rest of the gesture must not select the page
      root.addEventListener('selectstart', block, true);
      root.addEventListener('dragstart', block, true);
    } else {
      setTimeout(off, 60);
    }
  };

  // ── Hide with Esc ─────────────────────────────────────────────
  // Esc means something on many pages. Fullscreen, a focused field, an open
  // dialog: then the key belongs to the page and she stays out of it.
  Engine.prototype.escBlocked = function (ev) {
    try {
      if (document.fullscreenElement || document.webkitFullscreenElement) return true;
      if (document.designMode === 'on') return true;
      if (isFieldEl(deepActive())) return true;
      if (ev && isFieldEl(ev.composedPath ? ev.composedPath()[0] : ev.target)) return true;
      if (document.querySelector('dialog[open]')) return true;
      // a dialog that holds the page. A cookie banner or chat bubble marked up as
      // role=dialog doesn't, and it must not switch her off until it's dismissed.
      var active = deepActive();
      var open = document.querySelectorAll('[aria-modal="true"], [role="dialog"], [role="alertdialog"]');
      for (var i = 0; i < open.length; i++) {
        var dlg = open[i];
        if (dlg.getAttribute('aria-hidden') === 'true' || !dlg.getClientRects().length) continue;
        var css = root.getComputedStyle(dlg);
        if (css.visibility === 'hidden' || css.opacity === '0') continue;
        if (dlg.getAttribute('aria-modal') === 'true' || dlg.getAttribute('role') === 'alertdialog' ||
            (active && active !== document.body && dlg.contains(active))) return true;
      }
      try { if (document.querySelector('[popover]:popover-open')) return true; } catch (e2) { /* older browser */ }
    } catch (e) { return true; }   // when in doubt the page keeps its key
    return false;
  };

  Engine.prototype.pressEsc = function () {
    if (!this.cfg.escHide || !this.running) return;
    if (this.submerged) { this.surface(); return; }
    var d = this.duck;
    // near the cursor: a duck on the far side of the page isn't what you meant
    if (Math.hypot(this.px - d.x, this.py - d.y) > Math.max(d.radius() * 8, 260)) return;
    this.hide();
  };

  Engine.prototype.hide = function () {
    if (this.submerged) return;
    var d = this.duck, i;
    if (this.drag) this.endDrag(true);
    d.resetActionFlags();
    d.dragHome = null;
    // today's gift is already in the collection: if it hasn't been shown yet, it
    // waits in the queue (tickGift holds it) and she brings it when she's back
    if (d.giftRun && !d.giftRun.placed) {
      this.giftQ = { id: d.giftRun.id, isNew: d.giftRun.isNew };
      d.giftRun = null;
      d.carry = null;
    }
    d.setState('hide', 99);
    this.submerged = true;
    this.subT = 0;
    this.giftObj = null;
    this.leaf = null;
    this.fish = null;
    this.fledge = null;
    this.dropFlock();
    this.crumbs.length = 0;
    if (this.visitor) {
      this.fx.splash(this.visitor.x, this.visitor.y, 0.8);
      this.visitor = null;
    }
    d.actionTick = 0;
    this.fx.splash(d.x, d.y, 1.2);
    this.sound.splash(1);
    for (i = 0; i < this.babies.length; i++) {
      this.babies[i].hideAt = 0.08 + i * 0.07;
      this.babies[i].holdT = 0;
      this.babies[i].nesting = false;
    }
    this.stats.hides = (this.stats.hides || 0) + 1;
    this.saveStats();
    this.wake();
  };

  // Under water: props sink and ripples fade, then the scene is empty and
  // nothing has to be drawn at all until she comes back.
  Engine.prototype.tickSubmerged = function (dt) {
    this.subT += dt;
    var d = this.duck;
    if (this.subT > 3) {
      this.fx.clear();
      this.nest = this.hoard = this.laptop = this.buddy = this.disco = null;
    }
    if (!d.vanish || this.fx.parts.length || this.nest || this.hoard || this.laptop ||
        this.buddy || this.disco) return;
    for (var i = 0; i < this.babies.length; i++) if (!this.babies[i].vanish) return;
    this._wantPark = true;
  };

  Engine.prototype.park = function () {
    this._wantPark = false;
    this._parked = true;
    this._busy = false;
    if (this._calmTimer) { clearTimeout(this._calmTimer); this._calmTimer = 0; }
    if (this.ctx && this.canvas) {
      this.ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
    if (this.host) this.host.style.setProperty('display', 'none', 'important');
  };

  // Back up: beside the cursor when she follows it, roaming where she went
  // down. `quiet` skips the entrance (she was switched off in the meantime).
  Engine.prototype.surface = function (quiet) {
    if (!this.submerged) return;
    var d = this.duck, r = d.radius(), i, b;
    this.submerged = false;
    this._wantPark = false;
    this._parked = false;
    this.subT = 0;
    d.vx = 0; d.vy = 0;
    d.vanish = 0;
    d.resetActionFlags();
    if (this.cfg.follow) {
      var keep = r * 1.9 * clamp(this.cfg.distance || 1, 1, 3) * 1.1;
      var side = this.px > this.w - keep - r * 2 ? -1 : (this.px < keep + r * 2 ? 1 : (d.x <= this.px ? -1 : 1));
      d.x = clamp(this.px + side * keep, r * 1.2, Math.max(r * 1.2, this.w - r * 1.2));
      d.y = clamp(this.py + r * 0.5, r * 2, Math.max(r * 2, this.h - r));
    }
    d.trail.length = 0;
    this.ppx = this.px; this.ppy = this.py; this.pointerSpeed = 0;
    for (i = 0; i < this.babies.length; i++) {
      b = this.babies[i];
      b.x = d.x - (d.face >= 0 ? 1 : -1) * (i + 1) * r * 1.1;
      b.y = d.y + r * 0.2;
      b.vx = 0; b.vy = 0;
      b.hideAt = 0;
      b.holdT = quiet ? 0 : 0.25 + i * 0.1;
      b.diving = !quiet;
      b.vanish = quiet ? 0 : 1;
      b.a.submerge = quiet ? 0 : 1;
    }
    if (quiet) {
      d.a.submerge = 0;
      d.setState('idle', 1);
    } else {
      d.a.submerge = 1;
      d.setState('surface', 0.9);
    }
    if (this.host && this.running) this.host.style.setProperty('display', 'block', 'important');
    this.wake();
  };

  // ── Daily gift ────────────────────────────────────────────────
  // The host decides that today's gift is due (the extension claims it once
  // per day in the background page); here it is only brought and shown.
  Engine.prototype.giveGift = function (id, opts) {
    this.giftQ = { id: id, isNew: !!(opts && opts.isNew) };
    this.wake();
  };

  Engine.prototype.giftLabel = function (id) {
    var n = this.giftName ? this.giftName(id) : '';
    if (n) return n;
    var g = DuckModels.giftById[id];
    return g ? g.name : '';
  };

  Engine.prototype.startGiftRun = function (q) {
    var d = this.duck;
    if (d.state === 'gift') this.finishGiftRun();
    d.resetActionFlags();
    d.setState('gift', 99);
    d.stTime = 0;
    d.giftRun = { id: q.id, isNew: q.isNew, t: 0, phase: this.cfg.reduceMotion ? 'show' : 'down', splashed: false };
    d.carry = this.cfg.reduceMotion ? q.id : null;
    this.wake();
  };

  Engine.prototype.tickGift = function (dt) {
    var q = this.giftQ, g = this.giftObj;
    if (q && !this.submerged && !this.drag && AT_LEISURE[this.duck.state]) {
      this.giftQ = null;
      this.startGiftRun(q);
    }
    if (!g) return;
    g.t += dt;
    g.life -= dt;
    var tier = g.tier;
    if (this.cfg.effects && tier !== 'common' && tier !== 'uncommon' && Math.random() < dt * (tier === 'rare' ? 2 : 5)) {
      this.fx.sparkle(g.x + rand(-g.s, g.s) * 1.3, g.y - rand(0, g.s * 2), tier === 'rare' ? '#bfe8ff' : '#ffe9a8', rand(3, 6));
    }
    if (g.life <= 0) {
      if (this.cfg.effects) {
        for (var i = 0; i < 6; i++) this.fx.sparkle(g.x + rand(-g.s, g.s), g.y - rand(0, g.s * 1.6), '#fff3b0', rand(3, 5));
        this.fx.ripple(g.x, g.y, 2, g.s * 2.2, 0.8, 'rgba(255,255,255,0.45)', 1.5);
      }
      this.giftObj = null;
    }
  };

  // Out of her beak and onto the water, between her and the cursor.
  Engine.prototype.placeGift = function () {
    var d = this.duck, r = d.radius(), id = d.carry;
    if (!id) return;
    var run = d.giftRun || {};
    var cat = DuckModels.giftById[id] || {};
    d.carry = null;
    run.placed = true;
    var dir = d.dirF >= 0 ? 1 : -1;
    var s = 11 * clamp(this.cfg.size, 0.8, 1.7);
    this.giftObj = {
      id: id, tier: cat.tier || 'common', s: s, t: 0, life: 4.6, phase: Math.random() * TAU,
      x: clamp(d.x + dir * r * 1.75, s * 2, Math.max(s * 2, this.w - s * 2)),
      y: clamp(d.y + r * 0.2, s * 3, Math.max(s * 3, this.h - s * 2))
    };
    var g = this.giftObj;
    if (this.cfg.effects) {
      this.fx.ripple(g.x, g.y + s * 0.5, 3, s * 2.4, 0.9, 'rgba(255,255,255,0.6)', 1.8);
      for (var i = 0; i < 5; i++) this.fx.sparkle(g.x + rand(-s, s) * 1.3, g.y - rand(0, s * 1.6), '#fff3b0', rand(3, 6));
      if (cat.tier === 'legendary' || cat.tier === 'epic') this.fx.confetti(g.x, g.y - s);
    }
    this.sound.quack(d.model.quackPitch * 1.15, true);
    this.sound.peck();
    var label = this.giftLabel(id);
    if (label) {
      var tag = this.fx.exclaim(g.x, g.y - s * 2.4, (run.isNew ? '✨ ' : '🎁 ') + label, '#c98a2e');
      tag.life = 2.6;
      tag.vy = -12;
    }
  };

  // She was interrupted on the way: whatever she fetched still arrives.
  Engine.prototype.finishGiftRun = function () {
    var d = this.duck, run = d.giftRun;
    if (!run) return;
    if (!run.placed) {
      d.carry = run.id;
      this.placeGift();
    }
    d.giftRun = null;
  };

  Engine.prototype.drawCarry = function (ctx) {
    var d = this.duck;
    if (d.vanish || d.a.submerge > 0.55) return;
    var h = d.headWorld();
    var dir = d.dirF >= 0 ? 1 : -1;
    var s = 7.5 * clamp(this.cfg.size, 0.8, 1.7);
    ctx.save();
    ctx.globalAlpha *= this.cfg.opacity;
    DuckRender.gift(ctx, d.carry, h.x + dir * h.r * 1.5, h.y + h.r * 0.28, s, this.time);
    ctx.restore();
  };

  Engine.prototype.drawGiftObj = function (ctx) {
    var g = this.giftObj;
    var ap = clamp(g.t / 0.28, 0, 1) * clamp(g.life / 0.4, 0, 1);
    var bob = Math.sin(this.time * 2.3 + g.phase) * 1.6;
    ctx.save();
    ctx.globalAlpha *= ap * this.cfg.opacity;
    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.ellipse(g.x, g.y + g.s * 0.72, g.s * 1.5, g.s * 0.42, 0, 0, TAU);
    ctx.stroke();
    DuckRender.gift(ctx, g.id, g.x, g.y + bob, g.s * (0.75 + 0.25 * ap), this.time);
    ctx.restore();
  };

  // ── Drifting leaves ───────────────────────────────────────────
  // Lands a short way from her so the stage stays small: a leaf at the far
  // edge of the page would stretch the canvas across it for half a minute.
  Engine.prototype.spawnLeaf = function () {
    var d = this.duck, r = d.radius();
    var side = d.x > this.w - r * 8 ? -1 : (d.x < r * 8 ? 1 : (Math.random() < 0.5 ? -1 : 1));
    var calm = this.cfg.reduceMotion;
    var cols = DuckRender.LEAF_COLS;
    var dist = r * rand(3.6, 5.6);
    this.leaf = {
      x: clamp(d.x + side * dist, 24, Math.max(24, this.w - 24)),
      y: clamp(d.y + rand(-r * 0.7, r * 0.9), 40, Math.max(40, this.h - 24)),
      z: calm ? 0 : rand(90, 130),          // height above the water while it falls
      vx: -side * rand(9, 15), vy: rand(-2, 2),
      rot: Math.random() * TAU, spin: calm ? 0 : rand(-0.35, 0.35),
      s: rand(10, 13) * clamp(this.cfg.size, 0.8, 1.6), col: pick(cols),
      phase: Math.random() * TAU, life: rand(20, 28), alpha: 0, cd: 0, on: false
    };
    return this.leaf;
  };

  Engine.prototype.updateLeaf = function (dt) {
    var lf = this.leaf, d = this.duck, i;
    if (!lf) {
      // On her own only in autumn, never under reduced motion or with effects
      // off. Clock checked at spawn time, not per frame.
      if (this.cfg.effects && !this.cfg.reduceMotion && this.cfg.playfulness > 0.25 &&
          (AT_LEISURE[d.state] || d.state === 'sleep') && !this.submerged && !this.fish) {
        this.leafCd -= dt * this.cfg.playfulness;
        if (this.leafCd <= 0) {
          this.leafCd = rand(70, 170);
          if (DuckModels.leavesInSeason()) this.spawnLeaf();
        }
      }
      return;
    }
    var calm = this.cfg.reduceMotion;
    var head, r = d.radius();
    lf.alpha = Math.min(1, lf.alpha + dt * 2.5);
    lf.cd = Math.max(0, lf.cd - dt);
    if (lf.on) {
      // on her head as long as she sleeps; any wake-up shakes it off
      if (d.state !== 'sleep') {
        lf.on = false;
        lf.vx = rand(-14, 14); lf.vy = rand(-3, 3); lf.z = Math.max(0, d.y - lf.y);
        lf.y = d.y + rand(0, r * 0.4); lf.spin = calm ? 0 : rand(-1, 1);
        lf.life = Math.min(lf.life, 7);
        lf.cd = 8;
        return;
      }
      head = d.headWorld();
      lf.x = head.x - d.dirF * head.r * 0.1;
      lf.y = head.y - head.r * 0.92;
      lf.rot = approach(lf.rot, -0.6 * (d.dirF >= 0 ? 1 : -1), 4, dt);
      return;
    }
    if (lf.z > 0) {
      // fluttering down, swaying as it goes
      lf.z = Math.max(0, lf.z - dt * 62);
      lf.x += Math.sin(this.time * 2.2 + lf.phase) * dt * 26;
      lf.rot += dt * Math.sin(this.time * 2.2 + lf.phase) * 1.5;
      if (lf.z === 0) this.fx.ripple(lf.x, lf.y + 2, 2, lf.s * 1.9, 0.9, 'rgba(255,255,255,0.5)', 1.4);
      return;
    }
    lf.life -= dt;
    // She swam off: one leaf must not stretch the stage across the page
    if (lf.life > 1.6 && Math.hypot(lf.x - d.x, lf.y - d.y) > 420) lf.life = 1.6;
    // She sleeps nearby: the current carries it over and it comes to rest on her
    if (d.state === 'sleep' && !d.hoardNap && !d.codeNap && d.vanish !== 1) {
      head = d.headWorld();
      var tox = head.x - lf.x, toy = d.y - lf.y, far = Math.hypot(tox, toy);
      lf.vx = approach(lf.vx, clamp(tox * 0.55, -34, 34), 1.5, dt);
      lf.vy = approach(lf.vy, clamp(toy * 0.55, -22, 22), 1.5, dt);
      if (far < r * 1.1) {
        lf.on = true;
        lf.z = 0;
        this.stats.leaves = (this.stats.leaves || 0) + 1;
        this.saveStats();
        if (this.cfg.effects) this.fx.ripple(d.x, d.y, 3, r, 0.8, 'rgba(255,255,255,0.35)', 1.2);
        return;
      }
    } else {
      lf.vx = approach(lf.vx, lf.vx >= 0 ? 12 : -12, 0.5, dt);
      lf.vy = approach(lf.vy, Math.sin(this.time * 0.7 + lf.phase) * 3, 0.9, dt);
    }
    lf.x += lf.vx * dt;
    lf.y += lf.vy * dt;
    lf.y = clamp(lf.y, 20, Math.max(20, this.h - 16));
    if (!calm) {
      lf.rot += lf.spin * dt;
      lf.spin = approach(lf.spin, lf.spin >= 0 ? 0.25 : -0.25, 0.8, dt);
    }
    if (this.cfg.effects && !calm && Math.random() < dt * 0.5) {
      this.fx.ripple(lf.x, lf.y + 2, 2, lf.s * 1.4, 0.8, 'rgba(255,255,255,0.28)', 1.1);
    }
    if (lf.life <= 0 || lf.x < -40 || lf.x > this.w + 40) {
      for (i = 0; i < 2; i++) this.fx.bubble(lf.x + rand(-5, 5), lf.y);
      this.leaf = null;
    }
  };

  Engine.prototype.drawLeafObj = function (ctx) {
    var lf = this.leaf;
    var fade = lf.on ? 1 : clamp(lf.life / 1.6, 0, 1);
    var bob = lf.z > 0 || lf.on ? 0 : Math.sin(this.time * 1.9 + lf.phase) * 1;
    ctx.save();
    ctx.globalAlpha *= lf.alpha * fade * this.cfg.opacity;
    if (!lf.on && lf.z <= 0) {
      ctx.strokeStyle = 'rgba(255,255,255,0.34)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(lf.x, lf.y + lf.s * 0.55, lf.s * 1.25, lf.s * 0.36, 0, 0, TAU);
      ctx.stroke();
    }
    // lying on the water it is seen at a flat angle; in the air or on her, whole
    if (!lf.on && lf.z <= 0) {
      ctx.translate(lf.x, lf.y + bob);
      ctx.scale(1, 0.62);
      DuckRender.leaf(ctx, 0, 0, lf.s, lf.rot, lf.col);
    } else {
      DuckRender.leaf(ctx, lf.x, lf.y - lf.z, lf.s, lf.rot, lf.col);
    }
    ctx.restore();
  };

  // ── Autumn migration ──────────────────────────────────────────
  // A small V of birds crosses the top of the page; she looks up and calls
  // after them. The flock flies on a layer of its own, only as big as the
  // flock and moved by its transform: on her stage it would stretch the
  // canvas from her up to the top edge and all the way across the page.
  Engine.prototype.spawnFlock = function () {
    if (!this.host || this.w < 320 || this.h < 240) return null;
    var dir = Math.random() < 0.5 ? -1 : 1;
    var s = 6.5 * clamp(this.cfg.size, 0.75, 1.5);
    var n = 5 + ((Math.random() * 3) | 0);   // 5 to 7 birds
    var gx = s * 3.1, gy = s * 1.25;
    var ranks = Math.ceil((n - 1) / 2), birds = [];
    for (var i = 0; i < n; i++) {
      // the leader in front, the others in turn on the upper and the lower arm
      var rank = Math.ceil(i / 2), arm = i % 2 ? -1 : 1;
      birds.push({
        dx: -rank * gx + (i ? rand(-0.5, 0.5) * s : 0),
        dy: arm * rank * gy + (i ? rand(-0.4, 0.4) * s : 0),
        phase: Math.random() * TAU, rate: rand(2.8, 3.4)
      });
    }
    // room behind and ahead of the leader and to either side: the flock's box
    var back = ranks * gx + s * 2, front = s * 2, half = ranks * gy + s * 2;
    this.flock = {
      dir: dir, s: s, birds: birds, t: 0, flown: 0, prog: 0,
      back: back, front: front, half: half,
      x0: dir > 0 ? -front - 4 : this.w + front + 4,
      y0: half + rand(8, 28),
      vx: clamp(this.w / 10, 95, 210),
      cd: 0, watching: false, called: false
    };
    this.flock.x = this.flock.x0;
    this.flock.y = this.flock.y0;
    this.wake();
    return this.flock;
  };

  Engine.prototype.updateFlock = function (dt) {
    var fl = this.flock, d = this.duck;
    if (!fl) {
      // On their own only in autumn, never under reduced motion or with
      // effects off, and rarely. Clock checked at spawn time, not per frame.
      if (this.cfg.effects && !this.cfg.reduceMotion && this.cfg.playfulness > 0.25 && !this.submerged) {
        this.flockCd -= dt * this.cfg.playfulness;
        if (this.flockCd <= 0) {
          this.flockCd = rand(420, 900);
          if (DuckModels.birdsInSeason()) this.spawnFlock();
        }
      }
      return;
    }
    fl.t += dt;
    fl.flown += fl.vx * dt;
    fl.x = fl.x0 + fl.dir * fl.flown;
    // how far across they are, by the page as wide as it is now
    fl.prog = clamp(fl.flown / (this.w + fl.back + fl.front + 8), 0, 1);
    fl.y = fl.y0 + Math.sin(fl.prog * Math.PI) * 9;   // a shallow arc across the page
    // gone once the last of them is past the far edge (or the window shrank around them)
    if (fl.dir > 0 ? fl.x - fl.back > this.w + 4 : fl.x + fl.back < -4) { this.dropFlock(); return; }
    // She notices them once they are well in view, if she has nothing better
    // to do; whisked away before her call, she gets another look.
    if (fl.watching && d.state !== 'birdwatch') { fl.watching = false; fl.cd = 2; }
    fl.cd = Math.max(0, fl.cd - dt);
    if (!fl.watching && !fl.called && fl.cd <= 0 && fl.prog > 0.1 && fl.prog < 0.8 &&
        AT_LEISURE[d.state] && !d.vanish && !this.submerged && !this.drag && !this.giftQ && !this.crumbsInView() &&
        !this.calledAway()) {
      fl.watching = true;
      d.bwCalls = 0; d.bwBeak = 0; d.bwNext = 0.5;
      d.setState('birdwatch', 24);
      if (!fl.looks) d.say('!', '#59b6f7');   // the surprise is for the first look only
      fl.looks = (fl.looks || 0) + 1;
    }
  };

  // Is the cursor pulling her along right now? The same rule that breaks off
  // her pastimes in Duck.update(): far ahead of her and on the move. Stopping
  // for the birds then would only last a frame.
  Engine.prototype.calledAway = function () {
    var d = this.duck;
    if (!this.cfg.follow) return false;
    var keep = d.radius() * 1.9 * clamp(this.cfg.distance || 1, 1, 3);
    return this.pointerSpeed > 60 && Math.hypot(this.px - d.x, this.py - d.y) > keep * 3;
  };

  Engine.prototype.dropFlock = function () {
    this.flock = null;
    var sky = this.sky;
    if (!sky) return;
    this.sky = null;
    if (sky.host.parentNode) sky.host.parentNode.removeChild(sky.host);
  };

  // The birds' layer: mounted for one crossing, next to her stage.
  Engine.prototype.mountSky = function (fl) {
    if (!this.host || !this.host.parentNode) return null;
    var pad = 6;
    var layer = overlay('data-cursor-duck-sky');
    var w = Math.ceil(fl.back + fl.front + pad * 2), h = Math.ceil(fl.half * 2 + pad * 2);
    var dpr = this.dprBase || Math.min(2, root.devicePixelRatio || 1);
    layer.canvas.width = Math.round(w * dpr);
    layer.canvas.height = Math.round(h * dpr);
    layer.canvas.style.width = w + 'px';
    layer.canvas.style.height = h + 'px';
    layer.host.style.setProperty('width', w + 'px', 'important');
    layer.host.style.setProperty('height', h + 'px', 'important');
    this.host.parentNode.appendChild(layer.host);
    this.sky = { host: layer.host, canvas: layer.canvas, ctx: layer.canvas.getContext('2d'), dpr: dpr, pad: pad };
    return this.sky;
  };

  Engine.prototype.renderSky = function () {
    var fl = this.flock, sky = this.sky;
    if (!fl) { this.dropFlock(); return; }
    if (!sky) sky = this.mountSky(fl);
    if (!sky || !sky.ctx) return;
    var ctx = sky.ctx, dpr = sky.dpr, calm = this.cfg.reduceMotion;
    // the leader's place on the layer; the others trail behind her
    var lead = (fl.dir > 0 ? fl.back : fl.front) + sky.pad;
    sky.host.style.setProperty('transform',
      'translate3d(' + (fl.x - lead).toFixed(2) + 'px,' + (fl.y - fl.half - sky.pad).toFixed(2) + 'px,0)', 'important');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, sky.canvas.width, sky.canvas.height);
    ctx.setTransform(dpr * fl.dir, 0, 0, dpr, lead * dpr, (fl.half + sky.pad) * dpr);
    ctx.globalAlpha = this.cfg.opacity;
    for (var i = 0; i < fl.birds.length; i++) {
      var b = fl.birds[i];
      // under reduced motion they glide instead of flapping
      var flap = calm ? 0.3 : Math.sin(fl.t * b.rate * TAU + b.phase);
      var sway = calm ? 0 : Math.sin(fl.t * 1.3 + b.phase) * fl.s * 0.22;
      DuckRender.bird(ctx, b.dx, b.dy + sway, fl.s, flap, 1);
    }
  };

  // ── Debug/Steuer-API ──────────────────────────────────────────
  // Deterministisch weiterrechnen (für Tests/Screenshots, unabhängig von rAF)
  Engine.prototype.simulate = function (seconds, dt) {
    dt = dt || 1 / 60;
    var n = Math.max(1, Math.round(seconds / dt));
    for (var i = 0; i < n; i++) this.step(dt);
    this.render();
    return { time: this.time, state: this.duck.state, x: this.duck.x, y: this.duck.y };
  };

  Engine.prototype.trigger = function (action, dur) {
    this.wake();
    if (this.drag) this.endDrag(true);
    if (action === 'hide') {
      if (this.submerged) this.surface(); else this.hide();
      return action;
    }
    // a popup button pressed while she is hidden: she can't do it from down there
    if (this.submerged) this.surface();
    if (action === 'gift') {
      // the button shows what a gift looks like; collecting is the host's business
      this.startGiftRun({ id: DuckModels.rollGift(), isNew: false });
      return action;
    }
    if (action === 'leaf') {
      if (!this.leaf) this.spawnLeaf();
      return action;
    }
    if (action === 'birds') {
      if (!this.flock) this.spawnFlock();
      return action;
    }
    if (action === 'fish') {
      if (!this.fish) this.spawnFish();
      this.fish.alpha = 1;
      this.duck.setState('hunt', 99);
      return action;
    }
    if (action === 'crumbs') {
      var d = this.duck;
      this.throwCrumbs(
        clamp(d.x + rand(-1, 1) * 220, 40, this.w - 40),
        clamp(d.y + rand(-120, 120), 40, this.h - 40));
      return action;
    }
    if (action === 'dizzy') {
      this.duck.dizzyDir = Math.random() < 0.5 ? -1 : 1;
      this.duck.setState('dizzy', dur || 2.4);
      return action;
    }
    if (action === 'visitor') {
      if (!this.visitor) this.spawnVisitor();
      return action;
    }
    if (action === 'sleep') {
      // Pretend the cursor has been resting for a bit — otherwise the
      // mouse move onto the trigger button wakes her up the same instant.
      this.pointerIdle = Math.max(this.pointerIdle, 1);
      if (this.babies.length) {
        // Mit Küken läuft das Einschlafen übers Gute-Nacht-Ritual
        this.duck.tuckKiss = this.duck.tuckHeart = false;
        this.duck.setState('tuckin', 99);
        return action;
      }
      // Tycoon route: dive into the gold hoard first
      this.duck.setState(this.duck.sleepState(), 99);
      return action;
    }
    if (action === 'waddle') {
      this.duck.wadInit = this.duck.wadQuacked = this.duck.wadSplash = false;
      this.duck.setState('waddle', 6.15);
      return action;
    }
    if (action === 'disco') {
      // party on demand: pretend the music plays for a bit, drop the ball now
      this.mediaHoldT = 11;
      this.setMedia(this.mediaReal);
      if (!this.disco) this.spawnDisco();
      return action;
    }
    if (action === 'burst') {
      this.duck.burstOh = this.duck.burstPop = this.duck.burstBack = false;
      this.duck.setState('burst', 3.2);
      return action;
    }
    if (action === 'debug') {
      // the whole conversation with the rubber duck, whatever `dur` says
      this.duck.dbgAha = this.duck.dbgThanks = false; this.duck.dbgN = 0;
      this.duck.setState('debug', rand(5.5, 7));
      return action;
    }
    this.duck.setState(action, dur || 1.6);
    this.duck.quacked = false; this.duck.peckDone = false; this.duck.gulped = false;
    this.duck.dove = false; this.duck.surfaced = false; this.duck.dabbleUp = false;
    this.duck.pkbDove = false; this.duck.pkbUp = false;
    return action;
  };

  root.CursorDuckEngine = Engine;
  root.CursorDuckDefaults = DEFAULTS;
  root.CursorDuckIdleActions = IDLE_ACTIONS;
})(typeof window !== 'undefined' ? window : this);
