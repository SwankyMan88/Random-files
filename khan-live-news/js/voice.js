/* Khan Live News — synthetic voice.
 * A small formant synthesizer: text -> phones (CMU Pronouncing Dictionary, voice-dict.js,
 * with letter-to-sound rules for unknown words) -> formant tracks -> audio (Web Audio).
 * One model, many voices: each voice changes pitch, vocal-tract size, speed and breathiness.
 *
 *   KLNVoice.unlock()                         call from a click (browsers need a gesture for sound)
 *   var h = KLNVoice.speak(text, "nova", onWord(charIndex), onDone)
 *   h.stop()
 */
(function () {
  "use strict";

  // ---------- dictionary ----------
  var DICT = null, rawDict = null;
  window.KLNVoiceDict = function (phones, chars, data) { rawDict = { phones: phones, chars: chars, data: data }; DICT = null; };
  if (window.KLN_DICT_RAW) window.KLNVoiceDict.apply(null, window.KLN_DICT_RAW);   // dictionary loaded first
  function dict() {
    if (DICT || !rawDict) return DICT;
    var map = {}, code = {}, i;
    for (i = 0; i < rawDict.chars.length; i++) code[rawDict.chars[i]] = rawDict.phones[i];
    var parts = rawDict.data.split(",");
    for (i = 0; i < parts.length; i++) {
      var c = parts[i].indexOf(":");
      map[parts[i].slice(0, c)] = parts[i].slice(c + 1);
    }
    DICT = { map: map, code: code };
    return DICT;
  }
  function lookup(word) {
    var d = dict(); if (!d) return null;
    var s = d.map[word]; if (s == null) return null;
    var out = []; for (var i = 0; i < s.length; i++) out.push(d.code[s[i]]);
    return out;
  }

  // ---------- text normalisation ----------
  var ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
  var TENS = "  twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
  function num(n) {
    if (n < 20) return ONES[n];
    if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? " " + ONES[n % 10] : "");
    if (n < 1000) return ONES[Math.floor(n / 100)] + " hundred" + (n % 100 ? " " + num(n % 100) : "");
    if (n < 1e6) return num(Math.floor(n / 1000)) + " thousand" + (n % 1000 ? " " + num(n % 1000) : "");
    if (n < 1e9) return num(Math.floor(n / 1e6)) + " million" + (n % 1e6 ? " " + num(n % 1e6) : "");
    return String(n).split("").map(function (d) { return ONES[+d]; }).join(" ");
  }
  var LETTER = { a: "ey", b: "bee", c: "see", d: "dee", e: "ee", f: "eff", g: "jee", h: "aitch", i: "eye", j: "jay", k: "kay", l: "el", m: "em", n: "en", o: "oh", p: "pee", q: "cue", r: "are", s: "ess", t: "tee", u: "you", v: "vee", w: "double you", x: "ex", y: "why", z: "zee" };

  // returns [{word, at}] where at = char index in the original text, plus pause markers
  function tokenize(text) {
    var out = [], re = /([#+]?[A-Za-z0-9']+(?:\.[0-9]+)?)|([.!?;:,—–-]+)/g, m;
    while ((m = re.exec(text))) {
      if (m[2]) { out.push({ pause: /[.!?]/.test(m[2]) ? (m[2].indexOf("?") >= 0 ? "?" : ".") : "," , at: m.index }); continue; }
      var tok = m[1], at = m.index, words = [];
      if (tok[0] === "#") { words.push("number"); tok = tok.slice(1); }
      if (tok[0] === "+") { words.push("plus"); tok = tok.slice(1); }
      tok.split(/(\d+)/).forEach(function (piece) {
        if (!piece) return;
        if (/^\d+$/.test(piece)) { num(+piece).split(" ").forEach(function (w) { words.push(w); }); return; }
        var low = piece.toLowerCase();
        if (/^[A-Z]{2,4}$/.test(piece) && !lookup(low)) { piece.toLowerCase().split("").forEach(function (c) { LETTER[c].split(" ").forEach(function (w) { words.push(w); }); }); return; }
        if (piece.length === 1 && /[A-Z]/.test(piece) && tok.length > 1) { LETTER[low].split(" ").forEach(function (w) { words.push(w); }); return; }
        words.push(low);
      });
      words.forEach(function (w) { out.push({ word: w, at: at }); });
    }
    return out;
  }

  // ---------- letter-to-sound for words not in the dictionary ----------
  var RULES = [
    ["tion", "SH AH0 N"], ["sion", "ZH AH0 N"], ["ough", "AO1"], ["igh", "AY1"], ["tch", "CH"], ["dge", "JH"],
    ["ch", "CH"], ["sh", "SH"], ["th", "TH"], ["ph", "F"], ["ck", "K"], ["ng", "NG"], ["qu", "K W"], ["wh", "W"], ["kn", "N"],
    ["ee", "IY1"], ["ea", "IY1"], ["oo", "UW1"], ["ou", "AW1"], ["ow", "OW1"], ["oa", "OW1"], ["ai", "EY1"], ["ay", "EY1"],
    ["oi", "OY1"], ["oy", "OY1"], ["au", "AO1"], ["aw", "AO1"], ["ie", "IY1"], ["ue", "UW1"], ["ew", "UW1"],
    ["er", "ER1"], ["ar", "AA1 R"], ["or", "AO1 R"], ["ir", "ER1"], ["ur", "ER1"],
    ["a", "AE1"], ["b", "B"], ["d", "D"], ["e", "EH1"], ["f", "F"], ["g", "G"], ["h", "HH"], ["i", "IH1"], ["j", "JH"],
    ["k", "K"], ["l", "L"], ["m", "M"], ["n", "N"], ["o", "AA1"], ["p", "P"], ["r", "R"], ["s", "S"], ["t", "T"],
    ["u", "AH1"], ["v", "V"], ["w", "W"], ["x", "K S"], ["z", "Z"], ["'", ""]
  ];
  function guess(word) {
    var w = word.replace(/[^a-z']/g, ""), out = [], i = 0;
    if (w.length > 3 && /[^aeiou]e$/.test(w)) w = w.slice(0, -1);           // silent final e
    while (i < w.length) {
      var ch = w[i], prev = w[i - 1];
      if (ch === prev && "aeiou".indexOf(ch) < 0) { i++; continue; }         // doubled consonant
      if (ch === "c") { out.push(/[eiy]/.test(w[i + 1] || "") ? "S" : "K"); i++; continue; }
      if (ch === "y") { out.push(i === 0 ? "Y" : i === w.length - 1 ? "IY0" : "IH1"); i++; continue; }
      for (var r = 0; r < RULES.length; r++) {
        if (w.substr(i, RULES[r][0].length) === RULES[r][0]) {
          if (RULES[r][1]) out.push.apply(out, RULES[r][1].split(" "));
          i += RULES[r][0].length; break;
        }
      }
      if (r === RULES.length) i++;
    }
    var stressed = false;                                                    // first vowel stressed, rest reduced
    return out.map(function (p) {
      if (!/\d/.test(p)) return p;
      if (!stressed) { stressed = true; return p.replace(/\d/, "1"); }
      return p.replace(/\d/, "0");
    });
  }

  // ---------- phone table ----------
  // f: formant targets [F1,F2,F3] (adult male), to: diphthong end, d: duration ms, t: type
  // v=vowel a=approximant n=nasal f=fricative h=aspirate s=stop c=affricate
  var P = {
    IY: { t: "v", f: [280, 2250, 2950], d: 140 }, IH: { t: "v", f: [400, 1900, 2550], d: 100 },
    EH: { t: "v", f: [550, 1770, 2490], d: 120 }, AE: { t: "v", f: [690, 1660, 2490], d: 150 },
    AH: { t: "v", f: [620, 1200, 2550], d: 110 }, AA: { t: "v", f: [740, 1100, 2550], d: 150 },
    AO: { t: "v", f: [600, 880, 2540], d: 150 }, UH: { t: "v", f: [450, 1030, 2380], d: 100 },
    UW: { t: "v", f: [320, 950, 2300], d: 140 }, ER: { t: "v", f: [480, 1350, 1700], d: 140 },
    EY: { t: "v", f: [500, 1800, 2500], to: [330, 2200, 2700], d: 160 }, AY: { t: "v", f: [720, 1250, 2550], to: [400, 1950, 2600], d: 190 },
    OW: { t: "v", f: [560, 1000, 2450], to: [420, 850, 2350], d: 160 }, AW: { t: "v", f: [720, 1250, 2550], to: [450, 900, 2350], d: 200 },
    OY: { t: "v", f: [560, 900, 2450], to: [400, 1950, 2600], d: 200 },
    L: { t: "a", f: [330, 1050, 2800], d: 70 }, R: { t: "a", f: [330, 1150, 1500], d: 70 },
    W: { t: "a", f: [290, 650, 2200], d: 70 }, Y: { t: "a", f: [260, 2200, 3000], d: 60 },
    M: { t: "n", f: [250, 1000, 2200], d: 80 }, N: { t: "n", f: [250, 1650, 2600], d: 70 }, NG: { t: "n", f: [250, 2100, 2600], d: 80 },
    S:  { t: "f", nc: 4800, nb: 2800, na: 0.26, d: 120, f: [320, 1650, 2600] }, Z:  { t: "f", v: 1, nc: 4800, nb: 2800, na: 0.16, d: 90, f: [260, 1650, 2600] },
    SH: { t: "f", nc: 2700, nb: 1800, na: 0.36, d: 120, f: [320, 1850, 2500] }, ZH: { t: "f", v: 1, nc: 2700, nb: 1800, na: 0.2, d: 90, f: [260, 1850, 2500] },
    F:  { t: "f", nc: 7000, nb: 5000, na: 0.2, d: 110, f: [320, 950, 2300] }, V:  { t: "f", v: 1, nc: 7000, nb: 5000, na: 0.12, d: 70, f: [260, 950, 2300] },
    TH: { t: "f", nc: 6000, nb: 5000, na: 0.16, d: 100, f: [320, 1400, 2550] }, DH: { t: "f", v: 1, nc: 6000, nb: 5000, na: 0.1, d: 55, f: [260, 1400, 2550] },
    HH: { t: "h", d: 70 },
    P: { t: "s", bc: 900, d: 90, f: [300, 800, 2200] }, B: { t: "s", v: 1, bc: 900, d: 80, f: [250, 800, 2200] },
    T: { t: "s", bc: 4500, d: 85, f: [300, 1700, 2650] }, D: { t: "s", v: 1, bc: 4500, d: 70, f: [250, 1700, 2650] },
    K: { t: "s", bc: 2300, d: 95, f: [300, 2000, 2500] }, G: { t: "s", v: 1, bc: 2300, d: 80, f: [250, 2000, 2500] },
    CH: { t: "c", nc: 2700, nb: 1800, na: 0.36, d: 130, f: [320, 1850, 2500] }, JH: { t: "c", v: 1, nc: 2700, nb: 1800, na: 0.2, d: 110, f: [260, 1850, 2500] }
  };
  var SCHWA = [500, 1450, 2500], IH0 = [430, 1750, 2500];

  // ---------- voices: one model, different settings ----------
  var VOICES = {
    nova:  { pitch: 200, tract: 1.15, speed: 0.92, breath: 0.08, range: 0.28, jitter: 0.008 },
    max:   { pitch: 110, tract: 1.0,  speed: 0.9,  breath: 0.04, range: 0.22, jitter: 0.008 },
    pixel: { pitch: 240, tract: 1.22, speed: 1.0,  breath: 0.06, range: 0.34, jitter: 0.010 },
    sage:  { pitch: 95,  tract: 0.95, speed: 0.85, breath: 0.10, range: 0.18, jitter: 0.012 },
    robo:  { pitch: 120, tract: 1.05, speed: 0.95, breath: 0.0,  range: 0.0,  jitter: 0.0 }
  };

  // ---------- phones -> frame track ----------
  var FRAME = 0.005;   // 5 ms
  function lerp3(a, b, k) { return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]; }

  function plan(text, v) {
    var toks = tokenize(text), units = [], marks = [];
    // 1) flatten to phone units, with pauses and word gaps
    toks.forEach(function (tk, ti) {
      if (tk.pause) { units.push({ pause: tk.pause === "," ? 0.2 : 0.42, q: tk.pause === "?" }); return; }
      var ph = lookup(tk.word) || guess(tk.word);
      var next = toks[ti + 1], finalWord = !next || next.pause;
      ph.forEach(function (p, pi) {
        var base = p.replace(/\d/, ""), stress = +(p.match(/\d/) || [-1])[0], info = P[base];
        if (!info) return;
        var tgt = info.f, end = info.to || null;
        if (base === "AH" && stress === 0) tgt = SCHWA;                       // reduced vowels
        if ((base === "IH" || base === "IY") && stress === 0) tgt = IH0;
        var dur = info.d;
        if (info.t === "v") dur *= stress === 1 ? 1.2 : stress === 2 ? 0.95 : 0.6;
        if (finalWord && pi >= ph.length - 2) dur *= 1.3;                     // phrase-final lengthening
        units.push({ base: base, info: info, stress: stress, tgt: tgt, end: end, word: pi === 0 ? tk : null,
                     n: Math.max(3, Math.round(dur / 1000 / v.speed / FRAME)) });
      });
      if (!finalWord) units.push({ gap: 2 });                                // tiny gap between words: clearer
    });
    // 2) frames, with formant transitions from the previous sound into each target
    var frames = [], phrase = [], prevEnd = SCHWA, firstAccent = true;
    function closePhrase(question) {
      var n = phrase.length;
      for (var i = 0; i < n; i++) {
        var k = i / Math.max(1, n - 1), fr = phrase[i];
        var decl = 1 + v.range * 0.45 - v.range * 0.9 * k;
        if (question && k > 0.7) decl += v.range * 3 * (k - 0.7);
        fr.f0 = v.pitch * decl * fr.acc;
      }
      phrase = []; firstAccent = true;
    }
    function blank(f) { return { voice: 0, noise: 0, asp: 0, acc: 1, f0: v.pitch, f: f || prevEnd, nc: 4000, nb: 2000, nasal: 0 }; }
    for (var u = 0; u < units.length; u++) {
      var U = units[u];
      if (U.pause != null) { closePhrase(U.q); for (var i = Math.round(U.pause / v.speed / FRAME); i > 0; i--) frames.push(blank()); continue; }
      if (U.gap) { for (var g = 0; g < U.gap; g++) { var b = blank(); frames.push(b); phrase.push(b); } continue; }
      if (U.word) marks.push({ at: U.word.at, t: frames.length * FRAME });
      var I = U.info, n = U.n, nextU = units[u + 1] && units[u + 1].info ? units[u + 1] : null;
      var nextT = nextU ? nextU.tgt : U.tgt;
      var sonorant = I.t === "v" || I.t === "a" || I.t === "n";
      var tn = sonorant ? Math.min(9, Math.round(n * 0.4)) : 0;
      var accent = 1;
      if (I.t === "v" && U.stress === 1) { accent = firstAccent ? 1.28 : 1.14; firstAccent = false; }
      for (var j = 0; j < n; j++) {
        var k = j / n, fr = blank();
        var f = U.end ? lerp3(U.tgt, U.end, Math.max(0, (j - tn) / Math.max(1, n - tn))) : U.tgt;
        if (j < tn) f = lerp3(prevEnd, f, (j + 1) / (tn + 1));
        fr.f = f;
        fr.acc = accent > 1 ? 1 + (accent - 1) * Math.sin(Math.PI * Math.min(1, k * 1.3)) : 1;
        if (I.t === "v") fr.voice = 1;
        else if (I.t === "a") fr.voice = 0.7;
        else if (I.t === "n") { fr.voice = 0.42; fr.nasal = 1; }
        else if (I.t === "f") { fr.voice = I.v ? 0.45 : 0; fr.noise = I.na; fr.nc = I.nc; fr.nb = I.nb; }
        else if (I.t === "h") { fr.asp = 0.55; fr.f = nextT; }
        else if (I.t === "c") {
          if (k < 0.35) fr.voice = I.v ? 0.15 : 0;
          else { fr.voice = I.v ? 0.35 : 0; fr.noise = I.na; fr.nc = I.nc; fr.nb = I.nb; }
        } else if (I.t === "s") {
          var burst = Math.max(1, Math.round(n * 0.12)), close = Math.round(n * 0.55);
          if (j < close) fr.voice = I.v ? 0.15 : 0;                                 // closure
          else if (j < close + burst) { fr.noise = 0.9; fr.nc = I.bc; fr.nb = I.bc < 1500 ? 900 : 1800; }   // burst
          else if (I.v) { fr.voice = 0.6; fr.f = lerp3(I.f, nextT, (j - close - burst) / Math.max(1, n - close - burst)); }
          else { fr.asp = 0.5; fr.f = nextT; }                                    // aspiration takes the next vowel's colour
        }
        frames.push(fr); phrase.push(fr);
      }
      prevEnd = I.t === "s" || I.t === "h" ? (I.f || nextT) : (U.end || U.tgt);
    }
    closePhrase(false);
    // 3) light smoothing (±10 ms) of formants and amplitudes, to avoid clicks
    var raw = frames.map(function (fr) { return fr.f; });
    var keys = ["voice", "noise", "asp"], rawA = keys.map(function (key) { return frames.map(function (fr) { return fr[key]; }); });
    for (var x = 0; x < frames.length; x++) {
      var s = [0, 0, 0], c = 0;
      for (var o = -2; o <= 2; o++) { var r = raw[x + o]; if (r) { s[0] += r[0]; s[1] += r[1]; s[2] += r[2]; c++; } }
      frames[x].sf = [s[0] / c * v.tract, s[1] / c * v.tract, s[2] / c * v.tract];
      for (var q = 0; q < keys.length; q++) frames[x]["s" + keys[q]] = ((rawA[q][x - 1] || 0) + 2 * rawA[q][x] + (rawA[q][x + 1] || 0)) / 4;
    }
    return { frames: frames, marks: marks };
  }

  // ---------- frame track -> samples ----------
  function Res() { this.y1 = 0; this.y2 = 0; this.a = 1; this.b = 0; this.c = 0; }
  Res.prototype.set = function (f, bw, sr) {
    var r = Math.exp(-Math.PI * bw / sr);
    this.c = -r * r; this.b = 2 * r * Math.cos(2 * Math.PI * f / sr); this.a = 1 - this.b - this.c;
  };
  Res.prototype.run = function (x) { var y = this.a * x + this.b * this.y1 + this.c * this.y2; this.y2 = this.y1; this.y1 = y; return y; };

  function render(track, v, sr) {
    var fr = track.frames, per = Math.round(FRAME * sr), out = new Float32Array(fr.length * per + Math.round(sr * 0.08));
    var R1 = new Res(), R2 = new Res(), R3 = new Res(), R4 = new Res(), R5 = new Res(), N1 = new Res(), N2 = new Res();
    R4.set(Math.min(3400 * v.tract, sr * 0.42), 250, sr); R5.set(Math.min(3900 * v.tract, sr * 0.44), 300, sr);
    var soft = 0, phase = 0, prevG = 0, tilt = 0, idx = 0, seed = 7, hx = 0, hy = 0;
    function noise() { seed = (seed * 16807) % 2147483647; return seed / 1073741823.5 - 1; }
    for (var i = 0; i < fr.length; i++) {
      var F = fr[i], wide = F.nasal ? 2.2 : 1;
      R1.set(F.sf[0], (60 + F.sf[0] * 0.05) * wide, sr);
      R2.set(F.sf[1], 90 + F.sf[1] * 0.02, sr);
      R3.set(Math.min(F.sf[2], sr * 0.4), 140, sr);
      var nc = Math.min(F.nc * v.tract, sr * 0.43);
      N1.set(nc, F.nb, sr); N2.set(nc, F.nb * 1.2, sr);
      var f0 = F.f0 * (1 + v.jitter * noise()), shimmer = 1 + v.jitter * 2 * noise();
      for (var s = 0; s < per; s++) {
        phase += f0 / sr; if (phase >= 1) phase -= 1;
        var x = phase / 0.62, g = x < 1 ? 6.75 * x * x * (1 - x) : 0;     // KLGLOTT88-style pulse
        var dg = (g - prevG) * (sr / f0) * 0.12; prevG = g;                  // radiation (derivative)
        tilt += (dg - tilt) * 0.55;                                          // spectral tilt: softer buzz
        var n = noise();
        var exc = F.svoice * shimmer * (tilt + v.breath * n * g) + F.sasp * n * 0.35;
        var y = R3.run(R2.run(R1.run(exc)));
        y = 0.55 * y + 0.45 * R5.run(R4.run(y));
        soft += (N1.run(n) - soft) * 0.55;                                   // one band + gentle low-pass: no whistle
        y += F.snoise * soft * 0.9;
        var h = y - hx + 0.995 * hy; hx = y; hy = h;                         // remove DC
        out[idx++] = h;
      }
    }
    // loudness: normalise to the 99.5th percentile, soft-clip the rare peaks
    var sorted = Array.prototype.slice.call(out.subarray(0, idx), 0).map(Math.abs).sort(function (a, b) { return a - b; });
    var ref = sorted[Math.floor(sorted.length * 0.995)] || 1, gain = 0.8 / ref;
    for (var k = 0; k < idx; k++) out[k] = Math.tanh(out[k] * gain);
    return out.subarray(0, idx);
  }

  // ---------- playback ----------
  var ctx = null;
  function audio() {
    if (!ctx) { var AC = window.AudioContext || window.webkitAudioContext; if (AC) ctx = new AC(); }
    return ctx;
  }

  window.KLNVoice = {
    voices: VOICES,
    ready: function () { return !!rawDict; },
    unlock: function () { var c = audio(); if (c && c.state === "suspended") c.resume(); },
    render: function (text, voiceName, sr) { var v = VOICES[voiceName] || VOICES.nova; return render(plan(text, v), v, sr || 22050); },
    phones: function (word) { return lookup(word.toLowerCase()) || guess(word.toLowerCase()); },
    speak: function (text, voiceName, onWord, onDone) {
      var v = VOICES[voiceName] || (typeof voiceName === "object" && voiceName) || VOICES.nova;
      var c = audio(), stopped = false, timers = [], src = null;
      onWord = onWord || function () {}; onDone = onDone || function () {};
      function finish() { if (stopped) return; stopped = true; timers.forEach(clearTimeout); onWord(text.length); onDone(); }
      if (!c || !text) { setTimeout(finish, 300); return { stop: finish }; }
      var sr = Math.min(22050, c.sampleRate), track = plan(text, v), pcm = render(track, v, sr);
      var buf = c.createBuffer(1, pcm.length, sr); buf.getChannelData(0).set(pcm);
      src = c.createBufferSource(); src.buffer = buf; src.connect(c.destination);
      src.onended = finish;
      track.marks.forEach(function (m) { timers.push(setTimeout(function () { onWord(m.at); }, m.t * 1000)); });
      timers.push(setTimeout(finish, (pcm.length / sr + 2) * 1000));     // never hang
      src.start();
      return { stop: function () { try { src.stop(); } catch (e) {} finish(); }, seconds: pcm.length / sr };
    }
  };
})();
