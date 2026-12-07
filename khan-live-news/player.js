/* Khan Live News — player.
 * Load with one tag in a Khan Academy webpage:
 *   <script src="https://cdn.jsdelivr.net/gh/USER/REPO@live/player.js"></script>
 * It polls latest.js, loads episodes (ep/<id>/show.js) and plays them as a TV news broadcast:
 * a 3D studio, news-style stingers, lower thirds, a ticker, two-anchor debates, and its own
 * synthetic voice (js/voice.js). It keeps >= 15 s of scenes queued while new news loads.
 */
(function () {
  "use strict";
  // Live updates: the newsroom stamps each published player with a version, and latest.js says which one is current.
  // When they differ, this player loads the new one at the next scene change and hands over (sound, timeline and
  // all), so viewers get new visuals without refreshing.
  var PLAYER_VERSION = "2e-555d412a8f";
  var prev = window.__klnPlayer;
  if (prev && !(prev.upgrading)) return;              // one show per page (the Fullscreen copy can load this file twice)
  var inherit = prev && prev.upgrading ? prev.handoff() : null;
  var dead = false;                                   // set when a newer player takes over: every loop here stops
  var _si = window.setInterval.bind(window), _st = window.setTimeout.bind(window), _raf = window.requestAnimationFrame.bind(window);
  var setInterval = function (f, t) { var id = _si(function () { if (dead) return window.clearInterval(id); f(); }, t); return id; };
  var setTimeout = function (f, t) { return _st(function () { if (!dead) f(); }, t); };
  var requestAnimationFrame = function (f) { return _raf(function (ts) { if (!dead) f(ts); }); };
  function listen(target, ev, fn) { target.addEventListener(ev, function (e) { if (!dead) fn(e); }); }
  var me_ = { version: PLAYER_VERSION, upgrading: false, handoff: null, shutdown: null };
  window.__klnPlayer = me_;
  var BUFFER_SECONDS = 15, POLL_MS = 15000, MAX_EPISODES = 6;

  // ---------- where the data lives ----------
  var me = document.currentScript && document.currentScript.src || "";
  var BASE = window.KLN_BASE || me.replace(/[^\/]*$/, "");
  var jsd = BASE.match(/^(https:\/\/cdn\.jsdelivr\.net\/gh\/[^\/]+\/[^@\/]+)@[^\/]+\/(.*)$/);
  function baseFor(sha) { return sha && jsd ? jsd[1] + "@" + sha + "/" + jsd[2] : BASE; }
  function loadScript(url) {
    var s = document.createElement("script");
    s.src = url; s.async = true;
    s.onload = s.onerror = function () { s.remove(); };
    document.head.appendChild(s);
  }

  // ---------- state ----------
  var episodes = {}, epBase = {}, played = {}, pendingSha = null;
  var newest = {};
  var queue = [], current = null, started = false, interrupted = false, newestId = null, lastShow = null;
  // The broadcast timeline: scenes of episodes that carry an air time, played at that time so every viewer sees the
  // same moment. Episodes without one (older newsrooms) still play the old way, through the queue.
  var timeline = [], skew = 0, catchUp = { on: false, queue: [] };
  function nowMs() { return Date.now() + skew; }
  function onTimeline(show) {
    var air = Date.parse(show.air);
    if (!isFinite(air)) return false;
    show._air = air;
    show.scenes.forEach(function (sc, i) {
      var o = tag(sc, show); o._t0 = air + (sc.at || 0) * 1000; o._t1 = o._t0 + (sc.len || 10) * 1000; o._key = show.id + ":" + i;
      (sc.lines || []).forEach(function (l) { if (l.at != null) l._t = air + l.at * 1000; });
      timeline.push(o);
    });
    timeline.sort(function (a, b) { return a._t0 - b._t0; });
    return true;
  }

  window.KLN = {
    latest: function (info) {
      gotLatest = true;
      if (info.updated && lastUpdated && info.updated < lastUpdated) return;   // an older copy: ignore
      lastUpdated = info.updated || lastUpdated;
      var ahead = Date.parse(info.updated) - Date.now();
      if (isFinite(ahead) && ahead > skew + 2000) skew = ahead;      // this viewer's clock is behind the newsroom's
      freshness();
      pendingSha = info.sha;
      var from = info.sha ? baseFor(info.sha) : latestBase;
      (info.episodes || []).slice(-MAX_EPISODES).forEach(function (id) {
        if (!episodes[id] && !epBase[id]) { epBase[id] = from; loadScript(epBase[id] + "ep/" + id + "/show.js"); }
      });
      if (info.ticker && info.ticker.length) setTicker(info.ticker);      // live between bulletins
      live = info;
      drawVersion();
      if (info.player && info.player !== PLAYER_VERSION && PLAYER_VERSION.indexOf("__") !== 0 && !upgrade.want && !upgrade.failed[info.player])
        upgrade.want = { version: info.player, base: from };
    },
    receive: function (show) {
      episodes[show.id] = show;
      if (!epBase[show.id]) epBase[show.id] = baseFor(pendingSha);
      // Bulletins and desk chats are judged separately: a short desk chat that arrives first (or has a newer id)
      // must never cause a full bulletin to be skipped.
      var isChat = !!show.chat, key = isChat ? "chat" : "bulletin";
      newest[key] = newest[key] || "";
      if (show.air && !played[show.id]) {                         // on the broadcast timeline: it airs at its time
        played[show.id] = true; onTimeline(show); lastShow = show;
        if (!newestId || show.id > newestId) { newestId = show.id; setTicker(show.ticker || []); setWall(show); }
        return;
      }
      if (show.id > newest[key]) {
        newest[key] = show.id;
        if (!isChat || !newest.bulletin || show.id > newest.bulletin) enqueueEpisode(show);   // old chats from before the bulletin: skip
        if (!newestId || show.id > newestId) { newestId = show.id; setTicker(show.ticker || []); setWall(show); }
      }
    }
  };
  // Like the Ball Run scoreboard: every update is tagged kln-<minute>. A tag jsDelivr hasn't seen yet is
  // always fresh, so try the newest minute tags first, then fall back to the branch.
  var gotLatest = false, lastUpdated = "", latestBase = BASE, polling = false;
  function poll() {
    if (!jsd) { loadScript(BASE + "latest.js?t=" + Date.now()); return; }
    if (polling) return;
    polling = true;
    var minute = Math.floor(Date.now() / 60000), tries = [];
    for (var i = 0; i < 7; i++) tries.push(jsd[1] + "@kln2-" + (minute - i) + "/" + jsd[2]);
    tries.push(BASE);
    (function attempt(i) {
      if (i >= tries.length) { polling = false; return; }
      gotLatest = false; latestBase = tries[i];
      var s = document.createElement("script");
      s.src = tries[i] + "latest.js";
      s.onload = function () { s.remove(); if (gotLatest) polling = false; else attempt(i + 1); };
      s.onerror = function () { s.remove(); attempt(i + 1); };
      document.head.appendChild(s);
    })(0);
  }

  // ---------- pictures: KLN format inside JS (img/<id>.js), painted on <canvas> ----------
  // zlib( w h n | palette n*3 | indices w*h ), base64 — decoded with DecompressionStream, no <img> needed
  var PICS = {}, asked = {};
  window.KLN.pic = function (id, b64) {
    try {
      var bin = atob(b64), bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer().then(function (buf) {
        var d = new Uint8Array(buf), w = d[0], h = d[1], n = d[2], pal = d.subarray(3, 3 + n * 3), ix = d.subarray(3 + n * 3);
        var c = document.createElement("canvas"); c.width = w; c.height = h;
        var g = c.getContext("2d"), im = g.createImageData(w, h);
        for (var k = 0; k < w * h; k++) { var q = ix[k] * 3; im.data[k * 4] = pal[q]; im.data[k * 4 + 1] = pal[q + 1]; im.data[k * 4 + 2] = pal[q + 2]; im.data[k * 4 + 3] = 255; }
        g.putImageData(im, 0, 0);
        PICS[id] = c;
        if (root) fillPics(root);
      });
    } catch (e) { /* old browser: placeholders stay */ }
  };
  function pic(show, id) {
    if (!id) return "";
    if (/^https?:/.test(id))                                   // a real thumbnail, loaded by the viewer's browser
      return '<img class="pic" src="' + esc(id) + '" alt="" referrerpolicy="no-referrer" onload="this.style.opacity=1" onerror="this.remove()">';
    if (!PICS[id] && !asked[id]) { asked[id] = 1; loadScript((epBase[show.id] || BASE) + "img/" + id + ".js"); }
    return '<canvas class="pic" data-pic="' + esc(id) + '" width="120" height="120"></canvas>';
  }
  function fillPics(scope) {
    var cs = scope.querySelectorAll("canvas[data-pic]");
    for (var i = 0; i < cs.length; i++) {
      var src = PICS[cs[i].getAttribute("data-pic")];
      if (src && !cs[i].getAttribute("data-done")) {
        cs[i].width = src.width; cs[i].height = src.height;
        cs[i].getContext("2d").drawImage(src, 0, 0); cs[i].setAttribute("data-done", 1); cs[i].style.opacity = 1;
      }
    }
  }

  // ---------- queue + 15 s buffer ----------
  function estimate(scene) { return 3 + (scene.text || "").split(/\s+/).length / 2.3; }
  function buffered() { return queue.reduce(function (t, s) { return t + estimate(s); }, 0); }
  function tag(s, show, replay) { var o = {}; for (var k in s) o[k] = s[k]; o._show = show; o.replay = !!replay; return o; }
  function enqueueEpisode(show) {
    if (played[show.id]) return;
    played[show.id] = true;
    var only = (location.hash.match(/only=([\w,]+)/) || [])[1];     // testing: #only=debate,gallery
    var scenes = show.scenes.filter(function (s) { return !only || only.split(",").indexOf(s.type) >= 0; }).map(function (s) { return tag(s, show); });
    var keep = queue.filter(function (s) { return !s.replay; });
    if (!started) queue = show.chat ? queue.concat(scenes) : scenes.concat(queue.filter(function (q) { return q._show.chat && q._show.id > show.id; }));
    else if (show.breaking && current) { queue = scenes.concat(keep); interrupted = true; speech.cancel(); }
    else if (!show.chat) {                                   // a bulletin goes ahead of any desk chat still waiting
      var chats = keep.filter(function (q) { return q._show.chat; }), rest = keep.filter(function (q) { return !q._show.chat; });
      queue = rest.concat(scenes, chats);
    } else queue = keep.concat(scenes);
    lastShow = show;
  }
  // Between bulletins nothing is replayed. The gap is filled with live, never-repeating scenes:
  // the Hot List as it stands right now (spoken only when it changed), and a standby card counting
  // down to the next bulletin.
  var live = null, lastBoardKey = "", lastBoardAt = 0;
  function topUp() {
    if (buffered() >= BUFFER_SECONDS) return;
    poll();
    if (!live || !lastShow) return;
    var rows = live.top || [], key = rows.map(function (r) { return r.title + r.votes; }).join("|");
    var now = Date.now();
    if (rows.length && (key !== lastBoardKey || now - lastBoardAt > 90000)) {
      var changed = key !== lastBoardKey && lastBoardKey !== "";
      lastBoardKey = key; lastBoardAt = now;
      queue.push(tag({ type: "leaderboard", anchor: Object.keys(lastShow.anchors || { A: 1 })[1] || "A",
        title: "Live: the Hot List right now", rows: rows,
        text: "", live: true }, lastShow, true));
    } else {
      queue.push(tag({ type: "standby", anchor: "A", title: "", text: "", hold: 12, live: true }, lastShow, true));
    }
  }

  // ---------- voice ----------
  if (!(inherit && window.KLNVoice)) { loadScript(BASE + "js/voice.js"); loadScript(BASE + "js/voice-dict.js"); }
  // Lines voiced on the PC (Kokoro) carry their own MP3: decode and play it with Web Audio.
  var actx = null;
  function audioCtx() { if (!actx) { var AC = window.AudioContext || window.webkitAudioContext; actx = (inherit && inherit.actx) || (AC ? new AC() : null); } return actx; }
  function playClip(b64, dur, text, onWord, done, key) {
    var c = audioCtx(), src = null, timer = null, over = false;
    function end() { if (over) return; over = true; clearInterval(timer); onWord((text || "").length); done(); }
    try {
      var bin = atob(b64), buf = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
      c.decodeAudioData(buf.buffer, function (audio) {
        if (over) return;
        src = c.createBufferSource(); src.buffer = audio; src.connect(channel(key) || c.destination);
        var rate = RATE[key] || 1; src.playbackRate.value = rate;
        if (CREEPY[key] && mix) { var wet = c.createGain(); wet.gain.value = 1.4; src.connect(wet); wet.connect(mix.verb); }
        src.onended = end; var t0 = c.currentTime; src.start();
        timer = setInterval(function () { onWord(Math.floor(((c.currentTime - t0) * rate / audio.duration) * (text || "").length)); }, 120);
      }, function () { over = true; done(false); });
    } catch (e) { over = true; done(false); }
    setTimeout(end, ((dur || 10) / Math.min(1, RATE[key] || 1) + 3) * 1000);   // never hang
    return { stop: function () { try { src && src.stop(); } catch (e) {} end(); } };
  }

  // ---------- broadcast sound: mic chain, room, music bed, stings ----------
  // Every anchor gets a channel strip like a studio desk: high-pass, a touch of warmth, cut the mud,
  // presence for clarity, compressor, then a small room and a limiter on the master. Music sits under it.
  var mix = null, MUSIC_ON = true, MUTED = false;
  try { MUSIC_ON = localStorage.getItem("klnMusic") !== "off"; MUTED = localStorage.getItem("klnMute") === "on"; } catch (e) {}
  function setMute(on) {                                     // one switch for everything: voices, music, stings
    MUTED = !!on;
    try { localStorage.setItem("klnMute", MUTED ? "on" : "off"); } catch (e) {}
    if (mix) { var g = mix.vol.gain, t = mix.c.currentTime; g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.setTargetAtTime(MUTED ? 0 : 1, t, 0.05); }
    var b = root && root.querySelector(".mute.all"); if (b) { b.textContent = MUTED ? "🔇 MUTED" : "🔊 SOUND ON"; b.classList.toggle("off", MUTED); }
  }
  function room(c, secs) {
    var n = Math.floor(c.sampleRate * secs), b = c.createBuffer(2, n, c.sampleRate);
    for (var ch = 0; ch < 2; ch++) {
      var d = b.getChannelData(ch), lp = 0, pre = Math.floor(c.sampleRate * 0.012);
      for (var i = pre; i < n; i++) {
        var t = (i - pre) / n, k = 0.35 + 0.6 * t;                    // highs die faster than lows
        lp += (Math.random() * 2 - 1 - lp) * (1 - k);
        d[i] = lp * Math.pow(1 - t, 3.2) * (i - pre < 400 ? (i - pre) / 400 : 1);
      }
    }
    return b;
  }
  function biq(c, type, f, g, q) { var b = c.createBiquadFilter(); b.type = type; b.frequency.value = f; if (g != null) b.gain.value = g; if (q != null) b.Q.value = q; return b; }
  function engine() {
    var c = audioCtx(); if (!c) return null;
    if (mix) return mix;
    var lim = c.createDynamicsCompressor();
    lim.threshold.value = -3; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.002; lim.release.value = 0.12;
    var master = c.createGain(); master.gain.value = 0.9;
    var vol = c.createGain(); vol.gain.value = MUTED ? 0 : 1;
    master.connect(lim); lim.connect(vol); vol.connect(c.destination);
    var verb = c.createConvolver(); verb.buffer = room(c, 0.55);
    var wet = c.createGain(); wet.gain.value = 0.16; verb.connect(wet); wet.connect(master);
    mix = { c: c, master: master, vol: vol, verb: verb, ch: {}, meters: {}, music: null };
    return mix;
  }
  var PAN = { A: 0, B: -0.18, C: 0.18, D: 0.1 };
  function channel(key) {
    var m = engine(); if (!m) return null;
    if (m.ch[key]) return m.ch[key];
    var c = m.c, chain = [
      biq(c, "highpass", 90, null, 0.7),                    // rumble and plosive thump
      biq(c, "lowshelf", 160, 2.5),                          // a little mic proximity warmth
      biq(c, "peaking", 380, -3, 1.1),                       // less boxiness
      biq(c, "peaking", 3200, 4, 0.8),                       // presence: words cut through
      biq(c, "peaking", 7000, -2.5, 3),                      // tame the s sounds
      biq(c, "highshelf", 11000, 1.5)                        // air
    ];
    var comp = c.createDynamicsCompressor();
    comp.threshold.value = -26; comp.knee.value = 8; comp.ratio.value = 4; comp.attack.value = 0.004; comp.release.value = 0.2;
    var makeup = c.createGain(); makeup.gain.value = 1.7;
    for (var i = 0; i < chain.length - 1; i++) chain[i].connect(chain[i + 1]);
    chain[chain.length - 1].connect(comp); comp.connect(makeup);
    var out = makeup;
    if (c.createStereoPanner) { var p = c.createStereoPanner(); p.pan.value = PAN[key] || 0; makeup.connect(p); out = p; }
    out.connect(m.master);
    var send = c.createGain(); send.gain.value = 1; makeup.connect(send); send.connect(m.verb);
    var an = c.createAnalyser(); an.fftSize = 512; makeup.connect(an); m.meters[key] = an;
    return (m.ch[key] = chain[0]);
  }

  // Music bed: a low, driving news groove in D minor (Dm, Bb, F, C) at 104 bpm. Soft kick, muted bass, off-beat
  // hats and a dark pad. It fades in layer by layer, swells between segments and tucks under the voices.
  function music() {
    var m = engine(); if (!m || m.music) return;
    var c = m.c, bed = c.createGain(), lp = biq(c, "lowpass", 300, null, 0.7), hp = biq(c, "highpass", 45, null, 0.7);
    bed.gain.value = 0; lp.connect(hp); hp.connect(bed); bed.connect(m.master);
    var space = c.createGain(); space.gain.value = 0.35; bed.connect(space); space.connect(m.verb);
    var CH = [[50, 57, 62, 65], [46, 53, 58, 62], [41, 48, 57, 60], [48, 55, 60, 64]];   // Dm, Bb, F, C
    var noise = c.createBuffer(1, c.sampleRate * 0.2, c.sampleRate), nd = noise.getChannelData(0);
    for (var q = 0; q < nd.length; q++) nd[q] = Math.random() * 2 - 1;
    function hz(n) { return 440 * Math.pow(2, (n - 69) / 12); }
    var BEAT = 60 / 104, t0 = c.currentTime + 0.2, step = 0, nextStep = t0, born = c.currentTime;
    function env(g, t, peak, a, d) { g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(0.0001, t + d); }
    function pad(notes, t, len) {
      notes.slice(1).forEach(function (n) {
        [-6, 6].forEach(function (det) {
          var o = c.createOscillator(), g = c.createGain(); o.type = "sawtooth"; o.frequency.value = hz(n); o.detune.value = det;
          g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.006, t + 1.2); g.gain.setValueAtTime(0.006, t + len - 0.3); g.gain.linearRampToValueAtTime(0, t + len + 0.6);
          o.connect(g); g.connect(lp); o.start(t); o.stop(t + len + 0.7);
        });
      });
    }
    function kick(t, v) { var o = c.createOscillator(), g = c.createGain(); o.frequency.setValueAtTime(120, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.12); env(g, t, v, 0.005, 0.3); o.connect(g); g.connect(hp); o.start(t); o.stop(t + 0.32); }
    function bass(n, t, v) { var o = c.createOscillator(), o2 = c.createOscillator(), g = c.createGain(); o.type = "triangle"; o2.type = "sine"; o.frequency.value = hz(n - 12); o2.frequency.value = hz(n - 24); env(g, t, v, 0.01, BEAT * 0.45); o.connect(g); o2.connect(g); g.connect(lp); o.start(t); o2.start(t); o.stop(t + BEAT * 0.5); o2.stop(t + BEAT * 0.5); }
    function hat(t, v) { var s = c.createBufferSource(), f = biq(c, "highpass", 7000, null, 0.8), g = c.createGain(); s.buffer = noise; env(g, t, v, 0.002, 0.06); s.connect(f); f.connect(g); g.connect(bed); s.start(t); s.stop(t + 0.08); }
    function pluck(n, t, v) { var o = c.createOscillator(), g = c.createGain(); o.type = "square"; o.frequency.value = hz(n + 12); env(g, t, v, 0.005, 0.25); o.connect(g); g.connect(lp); o.start(t); o.stop(t + 0.28); }
    function tick() {
      var st = m.music, busy = speaking != null, age = c.currentTime - born;
      while (nextStep < c.currentTime + 0.4) {                         // 8th-note grid; 4 beats per chord... 2 bars per chord
        var t = nextStep, beat = step / 2, bar = Math.floor(beat / 4), ch = CH[Math.floor(bar / 2) % 4];
        if (step % 16 === 0) pad(ch, t, BEAT * 8);
        if (step % 2 === 0) kick(t, busy ? 0.10 : 0.22);                       // the pulse never stops
        if (age > 4) bass(ch[0], t, (step % 2 ? 0.05 : 0.09) * (busy ? 0.7 : 1));  // bass joins after a few seconds
        if (age > 8 && step % 2 === 1 && !busy) hat(t, 0.03);                // hats only between voices
        if (age > 12 && !busy && [3, 6, 11, 14].indexOf(step % 16) >= 0) pluck(ch[[1, 2, 3, 2][step % 4]], t, 0.012);
        nextStep += BEAT / 2; step++;
      }
      st.lp.frequency.setTargetAtTime(busy ? 900 : Math.min(2600, 500 + age * 180), c.currentTime, 0.4);   // opens up as it fades in
    }
    var iv = setInterval(tick, 100);
    m.music = { gain: bed, iv: iv, lp: lp };
    setBed(false);
  }
  function setBed(talkingNow) {
    if (!mix || !mix.music) return;
    var g = mix.music.gain.gain, t = mix.c.currentTime;
    g.cancelScheduledValues(t); g.setValueAtTime(g.value, t);
    // quiet under the voices; when nobody is talking it comes right up and fills the room
    g.setTargetAtTime(!MUSIC_ON ? 0 : talkingNow ? 0.2 : 1.6, t + (talkingNow ? 0 : 0.35), talkingNow ? 0.15 : 1.1);
  }
  function sting(kind) {                                     // transition sounds: a whoosh, or a hit for breaking news
    var m = engine(); if (!m || !MUSIC_ON) return;
    var c = m.c, t = c.currentTime, len = kind === "slam" ? 1.6 : 0.9;
    var nb = c.createBuffer(1, Math.floor(c.sampleRate * len), c.sampleRate), d = nb.getChannelData(0);
    for (var i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    var n = c.createBufferSource(); n.buffer = nb;
    var bp = biq(c, "bandpass", 300, null, 1.2), g = c.createGain();
    bp.frequency.setValueAtTime(300, t); bp.frequency.exponentialRampToValueAtTime(3500, t + 0.45); bp.frequency.exponentialRampToValueAtTime(500, t + len);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.16, t + 0.4); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    n.connect(bp); bp.connect(g); g.connect(m.master); n.start(t);
    if (kind === "slam") {                                   // low hit + two-tone alert
      var o = c.createOscillator(), og = c.createGain(); o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(38, t + 0.8);
      og.gain.setValueAtTime(0.5, t); og.gain.exponentialRampToValueAtTime(0.0001, t + 1.2); o.connect(og); og.connect(m.master); o.start(t); o.stop(t + 1.3);
      [0.15, 0.45].forEach(function (dt, k) {
        var a = c.createOscillator(), ag = c.createGain(); a.type = "triangle"; a.frequency.value = k ? 784 : 988;
        ag.gain.setValueAtTime(0, t + dt); ag.gain.linearRampToValueAtTime(0.09, t + dt + 0.02); ag.gain.exponentialRampToValueAtTime(0.0001, t + dt + 0.5);
        a.connect(ag); ag.connect(m.master); a.start(t + dt); a.stop(t + dt + 0.6);
      });
    }
  }

  var speech = (function () {
    var handle = null;
    function say(text, key, anchors, onWord, done, clip) {
      var a = (anchors || {})[key] || {};
      talking(key, true);
      function end() { handle = null; talking(key, false); done(); }
      if (clip && clip.audio && audioCtx()) {
        handle = playClip(clip.audio, clip.dur, text, onWord, function (ok) {
          if (ok === false && window.KLNVoice) { handle = window.KLNVoice.speak(text, a.voice || "nova", onWord, end); return; }
          end();
        }, key);
        return;
      }
      if (!window.KLNVoice || !text) { setTimeout(end, estimate({ text: text }) * 1000); return; }
      handle = window.KLNVoice.speak(text, a.voice || "nova", onWord, end);
    }
    return { say: say, cancel: function () { if (handle) handle.stop(); } };
  })();

  // ---------- the 3D studio room ----------
  // A real set built in CSS 3D: back wall with a big video wall, side walls with screens, a lit ceiling,
  // a glossy floor and the anchor desk. A virtual camera moves to a different shot for each segment.
  var css3d = [
    "#kln .set3{position:absolute;inset:0;perspective:80vmin;perspective-origin:50% 42%;overflow:hidden;transition:filter 1.2s}",
    "#kln .cam3,#kln .stage,#kln .ticker .run,#kln .cube .rot{will-change:transform}#kln .vwall,#kln .ticker{contain:layout paint}",
    "#kln .set3:after{content:'';position:absolute;inset:0;background:#020611;opacity:0;transition:opacity 1.2s;pointer-events:none}#kln .studio.dim .set3:after{opacity:.5}",
    "#kln .drift{position:absolute;left:50%;top:50%;width:0;height:0;transform-style:preserve-3d}",
    "@keyframes klnDrift{from{transform:rotateY(-1.6deg) translateY(-.6vmin)}to{transform:rotateY(1.6deg) translateY(.6vmin)}}",
    "#kln .cam3{position:absolute;left:0;top:0;width:0;height:0;transform-style:preserve-3d}",
    "#kln .fc{position:absolute;left:0;top:0;transform-style:preserve-3d}",
    // walls
    "#kln .fc.back{background:linear-gradient(180deg,#07101f,#0d1d3d 60%,#152b56);box-shadow:inset 0 0 12vmin #000a}",
    "#kln .fc.back:before{content:'';position:absolute;inset:0;background:repeating-linear-gradient(90deg,transparent 0 11vmin,#ffffff08 11vmin 11.4vmin)}",
    "#kln .fc.lw,#kln .fc.rw{background:linear-gradient(90deg,#0a1630,#071022);}",
    "#kln .fc.lw:before,#kln .fc.rw:before{content:'';position:absolute;left:0;right:0;top:78%;height:.5vmin;background:#4d86ff88;box-shadow:0 0 3vmin #4d86ff}",
    "#kln .fc.floor{background:radial-gradient(ellipse at 50% 18%,#2a4c9a88,transparent 45%),radial-gradient(circle at 50% 40%,transparent 29%,#4d86ff55 29.4%,transparent 30%),",
    "repeating-linear-gradient(90deg,#ffffff07 0 .3vmin,transparent .3vmin 14vmin),repeating-linear-gradient(0deg,#ffffff07 0 .3vmin,transparent .3vmin 14vmin),linear-gradient(#0b1630,#03070f)}",
    "#kln .fc.ceil{background:#03060d}",
    "#kln .fc.ceil i{position:absolute;left:10%;right:10%;height:1.2vmin;background:#dfe8ff;box-shadow:0 0 4vmin 1vmin #9db8ff99;border-radius:1vmin;opacity:.75}",
    // light columns on the back wall
    "#kln .led{position:absolute;top:6%;bottom:6%;width:1vmin;border-radius:.5vmin;background:linear-gradient(#ff2a3d00,#ff2a3d,#ff2a3d00);box-shadow:0 0 4vmin 1.4vmin #ff2a3d55;animation:klnBreathe 6s ease-in-out infinite alternate}",
    "#kln .led.b{background:linear-gradient(#4d86ff00,#4d86ff,#4d86ff00);box-shadow:0 0 4vmin 1.4vmin #4d86ff55;animation-delay:-3s}",
    "#kln .studio.alert .led.b{background:linear-gradient(#ff2a3d00,#ff2a3d,#ff2a3d00);box-shadow:0 0 4vmin 1.4vmin #ff2a3d88}",
    "@keyframes klnBreathe{from{opacity:.4}to{opacity:.95}}",
    // the video wall
    "#kln .vwall{position:absolute;left:96vmin;top:24vmin;width:128vmin;height:62vmin;background:#020812;border:.8vmin solid #161b26;border-radius:.6vmin;overflow:hidden;box-shadow:0 0 10vmin #3b6fff55,0 0 0 .3vmin #3b6fff55}",
    "#kln .vwall:after{content:'';position:absolute;inset:0;background:repeating-linear-gradient(90deg,transparent 0 31.8vmin,#000 31.8vmin 32vmin),repeating-linear-gradient(0deg,transparent 0 30.8vmin,#000 30.8vmin 31vmin);opacity:.55;pointer-events:none}",
    "#kln .vwall .idle{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2vmin;background:radial-gradient(ellipse,#1b3a7a,#020812 70%)}",
    "#kln .vwall .idle .lg{font-size:12vmin;font-weight:900;letter-spacing:.02em}#kln .vwall .idle .lg b{color:#e1061b}",
    "#kln .vwall .idle .hl{font-size:3.6vmin;font-weight:800;background:#fff;color:#0a1630;padding:.6vmin 2.4vmin;text-transform:uppercase;max-width:90%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    "#kln .studio.alert .vwall .idle{background:repeating-linear-gradient(-55deg,#7a0010 0 5vmin,#a0001a 5vmin 10vmin)}",
    // side screens
    "#kln .fc.tower{background:linear-gradient(90deg,#0b0f18,#1a2030,#0b0f18);box-shadow:0 0 6vmin #3b6fff33}",
    "#kln .fc.plat{border-radius:50%;background:radial-gradient(circle,#1c3570 0,#0d1a38 55%,transparent 56%),radial-gradient(circle,transparent 57%,#4d86ffaa 57.5%,transparent 59%);opacity:.9}",
    "#kln .side{position:absolute;top:22vmin;width:44vmin;height:27vmin;background:#13244a center/cover;border:.6vmin solid #161b26;overflow:hidden;box-shadow:0 0 6vmin #3b6fff33}",
    "#kln .side .pic{opacity:.9}",
    // anchor desk
    "#kln .desk{background:linear-gradient(180deg,#1a2440,#0b1222);border-top:.5vmin solid #4d86ff;display:flex;align-items:center;justify-content:center;box-shadow:inset 0 -3vmin 6vmin #000a}",
    "#kln .desk span{font-weight:900;font-size:7vmin;letter-spacing:.06em;color:#fff;text-shadow:0 0 3vmin #4d86ff}#kln .desk span b{color:#e1061b}",
    "#kln .desk:after{content:'';position:absolute;left:0;right:0;bottom:2vmin;height:.6vmin;background:#e1061b;box-shadow:0 0 3vmin #e1061b}",
    "#kln .dtop{background:linear-gradient(#22304f,#101a30)}",
    // what's on the video wall
    "#kln .scr{position:absolute;inset:0;display:flex;flex-direction:column;font-size:3.4vmin}",
    "#kln .scr .hd{display:flex;align-items:center;gap:1.2em;padding:.6em 1.1em;background:linear-gradient(90deg,#e1061b,#8c0012);font-weight:900;letter-spacing:.14em;font-size:.85em}",
    "#kln .scr .hd .pg{margin-left:auto;display:flex;gap:.45em}#kln .scr .hd .pg i{width:.55em;height:.55em;border-radius:50%;background:#fff5}#kln .scr .hd .pg i.on{background:#fff}",
    "#kln .scr .bd{flex:1;position:relative;perspective:120vmin}",
    "#kln .pg3{position:absolute;inset:0;padding:1.2em 1.6em;display:flex;gap:1.4em;align-items:center;backface-visibility:hidden;transform-origin:50% 50% -8vmin;transition:transform .8s cubic-bezier(.6,0,.3,1),opacity .8s;transform:rotateX(90deg);opacity:0}",
    "#kln .pg3.on{transform:none;opacity:1}#kln .pg3.gone{transform:rotateX(-90deg);opacity:0}",
    "#kln .pg3 .th{max-width:44vmin;max-height:44vmin;align-self:center}#kln .tthumb{max-height:22vmin}#kln .tcanvas{max-width:46vmin;max-height:46vmin;margin:0 auto;width:100%}#kln .wr .wth{max-width:14vmin}",
    "#kln .pg3 .th{flex:0 0 40%;aspect-ratio:1;position:relative;overflow:hidden;border-radius:.3em;background:#13244a;box-shadow:0 .6em 1.6em #000a}",
    "#kln .pg3 .tt{flex:1;min-width:0}#kln .pg3 .tt b{display:block;font-size:1.9em;line-height:1.05;font-weight:900;margin-bottom:.3em;overflow-wrap:anywhere}",
    "#kln .pg3 .tt span{opacity:.75}#kln .pg3 .rk{display:inline-block;margin-top:.9em;background:#ffc400;color:#0a1630;font-weight:900;padding:.25em .7em;font-size:1em;opacity:1!important}",
    "#kln .tiles{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:.8em;width:100%}",
    "#kln .tile{background:#ffffff10;border-left:.3em solid #ffc400;padding:.5em .9em}#kln .tile b{display:block;font-size:2.4em;font-weight:900;font-variant-numeric:tabular-nums;line-height:1.05}",
    "#kln .tile small{font-size:.75em;letter-spacing:.12em;opacity:.7;font-weight:700}#kln .tile.up b{color:#3ddc84}",
    "#kln .chart{width:100%;height:100%;display:flex;flex-direction:column;gap:.5em}#kln .chart svg{flex:1;width:100%;overflow:visible}",
    "#kln .chart .cap2{font-size:.8em;letter-spacing:.12em;opacity:.7;font-weight:700}",
    "#kln .spark{fill:none;stroke:#4d86ff;stroke-width:3;stroke-linejoin:round;stroke-dasharray:2000;stroke-dashoffset:2000;animation:klnDraw 2.4s .3s ease forwards;vector-effect:non-scaling-stroke}",
    "#kln .sparkfill{fill:url(#klnGrad);opacity:0;animation:klnFade 1s 1.6s ease forwards}@keyframes klnFade{to{opacity:1}}@keyframes klnDraw{to{stroke-dashoffset:0}}",
    "#kln .mini{width:100%;display:flex;flex-direction:column;gap:.45em}",
    "#kln .mini div{display:flex;align-items:center;gap:.6em;font-size:.95em;white-space:nowrap}#kln .mini div em{font-style:normal;width:1.4em;font-weight:900;text-align:right}",
    "#kln .mini div span{flex:1;overflow:hidden;text-overflow:ellipsis}#kln .mini div i{height:.9em;background:#4d86ff88;transform-origin:left;animation:klnBar 1.2s cubic-bezier(.2,.8,.2,1) both}",
    "#kln .mini div.me{color:#ffc400;font-weight:800}#kln .mini div.me i{background:#ffc400}",
    "#kln .bio{font-size:1.25em;font-style:italic;line-height:1.35;border-left:.3em solid #ffc400;padding-left:.8em}",
    // story text sits on the left while the camera looks at the wall
    "#kln .cube{position:absolute;left:1vmin;bottom:2vmin;width:min(84vmin,66%);height:8.4vmin;perspective:70vmin;animation:klnCubeIn .9s cubic-bezier(.2,.8,.2,1) both}",
    "@keyframes klnCubeIn{from{transform:translateX(-12vmin);opacity:0}}",
    "#kln .cube .tag{position:absolute;left:0;bottom:100%;background:#e1061b;font-weight:900;font-size:1.9vmin;letter-spacing:.16em;padding:.5vmin 1.4vmin}",
    "#kln .cube .rot{position:absolute;inset:0;transform-style:preserve-3d;transition:transform .9s cubic-bezier(.6,0,.3,1)}",
    "#kln .cube .cf{position:absolute;inset:0;background:#fff;color:#0a1630;display:flex;align-items:center;gap:1.6vmin;padding:0 2.4vmin;border-left:1.2vmin solid #e1061b;backface-visibility:hidden;font-weight:900;font-size:3.9vmin;white-space:nowrap;overflow:hidden;box-shadow:0 1.4vmin 3vmin #0009}",
    "#kln .cube .cf:nth-child(even){background:#eef1f7}",
    "#kln .cube .cf small{font-size:2.1vmin;font-weight:800;letter-spacing:.12em;color:#e1061b;text-transform:uppercase;flex:0 0 auto}",
    "#kln .cube .cf span{overflow:hidden;text-overflow:ellipsis}",
    "#kln .wb{flex:1;display:flex;flex-direction:column;gap:.35em;padding:.6em 1em;perspective:100vmin}",
    "#kln .wr{flex:1;display:flex;align-items:center;gap:.7em;background:linear-gradient(90deg,#13244aee,#13244a66);border-left:.25em solid #ffc400;min-height:0;animation:klnFlipIn .7s cubic-bezier(.2,.8,.2,1) both;transform-origin:top}",
    "@keyframes klnFlipIn{from{transform:rotateX(-90deg);opacity:0}}",
    "#kln .wr em{font-style:normal;font-weight:900;width:1.8em;text-align:center;font-size:1.2em}",
    "#kln .wr .wth{height:100%;aspect-ratio:1;position:relative;overflow:hidden;background:#0a1630}",
    "#kln .wr span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:800}#kln .wr span i{font-style:normal;font-weight:400;opacity:.6}",
    "#kln .wr b{font-weight:900;font-variant-numeric:tabular-nums;padding-right:.6em}",
    "#kln .fc.pod{display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:1vmin}",
    "#kln .bob{position:relative;width:var(--s,11vmin);height:calc(var(--s,11vmin)*1.13);flex:0 0 auto}#kln .bob svg{width:100%;height:100%;overflow:visible;display:block}",
    "#kln .fc.pod{position:absolute}#kln .pod .bob{--s:14vmin;margin-bottom:calc(var(--s)*-.1)}#kln .pod .plate{position:absolute;top:-3vmin}",
    // desk orbs cast their shadow on the desk top itself (a flat 3D layer), so the desk never cuts it in half
    "#kln .pod .shd{display:none}#kln .fc.pshd{pointer-events:none}#kln .fc.pshd i{position:absolute;inset:0;border-radius:50%;background:radial-gradient(ellipse at 50% 50%,#000a 0,#0006 38%,#0000 70%);will-change:transform,opacity}",
    "#kln.sx-dark .fc.pshd{opacity:0}",
    "#kln .l3 .bob{--s:9vmin;align-self:flex-end;margin-bottom:-.4vmin}",
    "#kln .box .bob{position:absolute;left:31%;top:8%;width:38%;height:auto;aspect-ratio:124/140}",
    "#kln .box .wave{top:66%!important;height:14%!important}#kln .box .bn{display:none}",
    "#kln .plate{background:#fff;color:#0a1630;font-weight:900;font-size:2.1vmin;letter-spacing:.08em;text-transform:uppercase;padding:.6vmin 1.4vmin;border-bottom:.6vmin solid var(--c,#e1061b);white-space:nowrap;box-shadow:0 .8vmin 2vmin #000a;opacity:0;transform:translateY(2vmin) rotateX(-70deg);transform-origin:bottom}",
    "#kln .pod.reveal .plate{animation:klnPlate 6.5s cubic-bezier(.2,.8,.2,1) both}",
    "@keyframes klnPlate{0%{opacity:0;transform:translateY(2vmin) rotateX(-70deg);clip-path:inset(0 100% 0 0)}12%{opacity:1;transform:none;clip-path:inset(0 0 0 0)}82%{opacity:1;transform:none;clip-path:inset(0 0 0 0)}100%{opacity:0;transform:translateY(-1vmin);clip-path:inset(0 0 0 100%)}}",
    "#kln .av{display:none!important}",
    "#kln canvas.wave{display:none!important;width:9vmin;height:3.6vmin;background:#0a1630;align-self:center}",
    "#kln .box .wave{position:absolute;left:8%;right:8%;top:22%;width:84%;height:46%;background:none}",
    "#kln .box .bn{position:absolute;left:0;right:0;top:72%;text-align:center;font-weight:900;font-size:4.4vmin;letter-spacing:.04em;opacity:.85}",
    "#kln.lite .led,#kln.lite .fc.ceil i{box-shadow:none!important;animation:none!important}#kln.lite .vwall{box-shadow:none}#kln.lite .side{display:none}",
    "#kln.lite .card,#kln.lite .row,#kln.lite .cube .cf,#kln.lite .kpanel,#kln.lite .quote{box-shadow:none!important}#kln.lite .fc.floor{background:#0b1630}#kln.lite .fc.plat{display:none}",
    "#kln.lite .gloss,#kln.lite .flare{display:none}#kln.lite *{text-shadow:none!important}",
    "#kln.lite .halo,#kln.lite .fc.lw:before,#kln.lite .fc.rw:before,#kln.lite .fc.back:before{display:none}#kln.lite .led{opacity:.7}",
    "#kln.lite .fc.ceil i{opacity:.5}#kln.lite .fc.back{box-shadow:none}#kln.lite .fc.lw,#kln.lite .fc.rw{background:#08122a}",
    "#kln.lite .desk{box-shadow:none}#kln.lite .desk span{text-shadow:none}#kln.lite .desk:after{box-shadow:none}#kln.lite .bob svg .hl{display:none}",
    "#kln.lite .tx .band{animation-duration:.9s}#kln.lite .room,#kln.lite .wall{display:none}",
    "#kln .breaking.special{background:linear-gradient(135deg,#7a5a00,#c99700 50%,#7a5a00)!important}#kln .special .bnbar{color:#7a5a00}",
    "#kln .kpanel{position:relative}#kln .fieldbob{position:absolute;left:0;top:0;z-index:3;display:flex;flex-direction:column;align-items:center;pointer-events:none;will-change:transform}",
    "#kln .ftag{position:absolute;left:0;top:-3.4vmin;z-index:2;background:#ff8a00;color:#fff;font-weight:900;font-size:1.5vmin;letter-spacing:.1em;padding:.4vmin .8vmin;white-space:nowrap}",
    "#kln .studio{transition:transform 1.2s cubic-bezier(.5,0,.3,1),filter 1.2s}",
    "#kln.sx-you .studio{filter:grayscale(.8) brightness(.55) contrast(1.4);transition:filter 1.5s}#kln.sx-you .pod .bob{filter:drop-shadow(0 0 2vmin #f003)}",
    "#kln.sx-dark .pod .eye{transform-box:fill-box;transform-origin:center;animation:klnShake .11s steps(2) infinite}@keyframes klnShake{0%{transform:translate(.9px,-.6px)}50%{transform:translate(-.9px,.7px)}100%{transform:translate(.5px,.9px)}}",
    "#kln.sx-shake .studio{animation:klnQuake .65s cubic-bezier(.3,0,.3,1)}@keyframes klnQuake{10%{transform:translate(-1.6vmin,.8vmin) rotate(-.8deg)}25%{transform:translate(1.4vmin,-.9vmin) rotate(.7deg)}40%{transform:translate(-1vmin,.5vmin)}60%{transform:translate(.6vmin,-.3vmin)}80%{transform:translate(-.3vmin,.2vmin)}}",
    "#kln.sx-flip .studio{transform:rotate(180deg);transition:none!important}",
    "#kln .sxv{position:absolute;inset:0;z-index:5;pointer-events:none;opacity:0;transition:opacity 2s;background:radial-gradient(ellipse at center,transparent 35%,#2a0000 80%,#000 100%)}#kln.sx-you .sxv{opacity:1}",
    "#kln.sx-you .cap{letter-spacing:.2em;color:#ffdede;font-style:italic}#kln.sx-you .ticker,#kln.sx-you .bug,#kln.sx-you .clockbox{opacity:.15;transition:opacity 2s}",
    "#kln.sx-glitch .studio{animation:klnGlitch .18s steps(2) infinite}#kln.sx-glitch .pod .bob{filter:hue-rotate(160deg) saturate(2)}",
    "@keyframes klnGlitch{0%{transform:translate(1.2vmin,-.6vmin) skewX(4deg);filter:contrast(1.6) hue-rotate(40deg)}50%{transform:translate(-1.5vmin,.8vmin) skewX(-6deg);filter:invert(.15) saturate(3)}100%{transform:none;filter:none}}",
    "#kln .sxscan{position:absolute;inset:0;z-index:5;pointer-events:none;opacity:0;background:repeating-linear-gradient(0deg,#fff1 0 2px,transparent 2px 5px)}#kln.sx-glitch .sxscan{opacity:1;animation:klnScan .4s linear infinite}@keyframes klnScan{to{background-position:0 10px}}",
    "#kln.sx-dark .studio>:not(.set3),#kln.sx-dark .cam3>:not(.pod),#kln.sx-dark .stage{filter:brightness(.05);transition:filter .15s}#kln.sx-dark .pod .body>g,#kln.sx-dark .pod .plate,#kln.sx-dark .pod .shd{opacity:0}",
    "#kln.sx-roll .pod.sxr .bob{animation:klnRoll 3.6s cubic-bezier(.4,0,.3,1) both}",
    "@keyframes klnRoll{0%{transform:none}25%{transform:translate(-22vmin,0) rotate(-300deg)}38%{transform:translate(-34vmin,34vmin) rotate(-470deg)}70%{transform:translate(-34vmin,34vmin) rotate(-470deg)}85%{transform:translate(-14vmin,-16vmin) rotate(-640deg)}100%{transform:none}}",
    "#kln .sxbomb{animation:klnBomb 4.2s linear both}#kln .sxbomb .bob{--s:16vmin}",
    "@keyframes klnBomb{0%{transform:translate3d(-170vmin,34vmin,-145vmin)}10%{transform:translate3d(-136vmin,4vmin,-145vmin)}20%{transform:translate3d(-102vmin,34vmin,-145vmin)}30%{transform:translate3d(-68vmin,4vmin,-145vmin)}40%{transform:translate3d(-34vmin,34vmin,-145vmin)}50%{transform:translate3d(0vmin,4vmin,-145vmin)}60%{transform:translate3d(34vmin,34vmin,-145vmin)}70%{transform:translate3d(68vmin,4vmin,-145vmin)}80%{transform:translate3d(102vmin,34vmin,-145vmin)}90%{transform:translate3d(136vmin,4vmin,-145vmin)}100%{transform:translate3d(170vmin,34vmin,-145vmin)}}",
    "#kln.sx-floor .cam3{transition:none!important}",
    "#kln .sxmic{position:absolute;left:50%;top:-1vmin;width:5.5vmin;height:5.5vmin;margin-left:-2.75vmin;z-index:3;animation:klnMicIn .35s cubic-bezier(.3,1.6,.5,1) both;filter:drop-shadow(0 .4vmin .8vmin #0008)}#kln .sxmic svg{width:100%;height:100%;display:block}",
    "#kln .sxmic.on{animation:klnBoink .55s cubic-bezier(.3,1.8,.4,1) both}#kln .sxmic.gone{opacity:0;transform:translateY(-2vmin) scale(.6);transition:opacity .4s,transform .4s}",
    "@keyframes klnMicIn{from{transform:scale(0)}to{transform:scale(1)}}@keyframes klnBoink{0%{transform:scale(1)}30%{transform:scale(1.5) translateY(-1.5vmin)}55%{transform:scale(.85) translateY(0)}75%{transform:scale(1.12)}100%{transform:scale(1)}}",
    "#kln .fc2 .wx{background:linear-gradient(160deg,#0b1a2a,#07101c);border:1px solid #19d3c544;padding:2vmin 2.4vmin}#kln .fc2 .wh{position:relative!important;left:auto!important;top:auto!important;right:auto!important;margin:0 0 1.6vmin;max-width:70%}#kln .fc2 .wx{display:flex;flex-direction:column}" +
    "#kln .fgrid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:1.6vmin}#kln .fcard{min-width:0;background:#0e2236cc;border:1px solid #ffffff14;border-radius:1vmin;padding:1.1vmin 1.3vmin;animation:klnFc .5s both;transition:box-shadow .3s,transform .3s}" +
    "#kln .fcard.point{box-shadow:0 0 0 .3vmin #19d3c5,0 0 3vmin #19d3c566;transform:translateY(-.4vmin)}@keyframes klnFc{from{opacity:0;transform:translateY(1.5vmin)}}" +
    "#kln .fct{font:700 1.9vmin/1.2 system-ui,sans-serif;color:#e8f2ff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}#kln .fct b{color:#19d3c5}" +
    "#kln .fcard svg{width:100%;height:11vmin;display:block;overflow:visible}#kln .fpast{fill:none;stroke:#19d3c5;stroke-width:1.4;stroke-linejoin:round;vector-effect:non-scaling-stroke}" +
    "#kln .fline{fill:none;stroke:#ffcf4a;stroke-width:1.4;stroke-dasharray:4 3;vector-effect:non-scaling-stroke}#kln .fband{fill:#ffcf4a22;stroke:none}" +
    "#kln .fgl{stroke:#ffffff33;stroke-width:.4;stroke-dasharray:1 1}#kln .fdot{fill:#fff}#kln .fcard text{font:700 3.6px system-ui,sans-serif;fill:#8fa6c0;text-anchor:middle}#kln .fcard text.fax{text-anchor:start}#kln .fcard text.e{text-anchor:end}" +
    "#kln .fcv{display:flex;justify-content:space-between;font:600 1.5vmin system-ui,sans-serif;color:#a9bdd4}#kln .fcv em{font-style:normal;color:#ffcf4a}#kln .fcv i{font-style:normal}" +
    "#kln .qabout{display:flex;gap:1.6vmin;align-items:center;margin-top:2.4vmin;background:#0e2236ee;border:1px solid #19d3c555;border-radius:1vmin;padding:1.2vmin 1.6vmin;max-width:70vmin;animation-delay:.5s}" +
    "#kln .qa-pic{width:12vmin;height:9vmin;border-radius:.6vmin;overflow:hidden;flex:none;background:#000}#kln .qa-pic{position:relative}#kln .qa-pic>*,#kln .qa-pic img{position:absolute!important;inset:0!important;width:100%!important;height:100%!important;max-width:none!important;object-fit:cover;transform:none!important;animation:none!important}" +
    "#kln .qa-t{min-width:0;display:flex;flex-direction:column;gap:.4vmin;text-align:left}#kln .qa-t small{font:800 1.3vmin system-ui,sans-serif;letter-spacing:.12em;color:#19d3c5}" +
    "#kln .qa-t b{font:800 2.3vmin system-ui,sans-serif;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}#kln .qa-t span{font:600 1.6vmin system-ui,sans-serif;color:#a9bdd4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
    "#kln .fc2 .fgrid{display:none}#kln .fc2 .fgrid.on{display:grid}#kln .fpg{position:absolute;right:2.4vmin;top:6.4vmin;display:flex;gap:.6vmin}" +
    "#kln .fpg i{font:800 1.4vmin system-ui,sans-serif;font-style:normal;color:#8fa6c0;border:1px solid #ffffff22;border-radius:.4vmin;padding:.3vmin .8vmin}#kln .fpg i.on{color:#07101c;background:#19d3c5;border-color:#19d3c5}" +
    "#kln .fhm{fill:#19d3c5;stroke:#07101c;stroke-width:.5}#kln .fhm.f{fill:#ffcf4a}#kln .fch{position:relative}#kln .fhv{position:absolute;transform:translate(-50%,-135%);font:800 clamp(10px,1.55vmin,22px)/1 system-ui,sans-serif;color:#dbe9f7;text-shadow:0 1px 2px #000c;pointer-events:none}#kln .fhv.f{color:#ffe39a}#kln .fhv.lo{transform:translate(-50%,45%)}#kln .ftick{stroke:#ffffff33;stroke-width:.4}" +
    "#kln .fc2 .fut{opacity:0;transition:opacity .8s}#kln .fc2 .wx.predict .fut{opacity:1}",
    "#kln .weather{align-items:stretch;padding-top:1vmin;padding-bottom:1vmin}#kln .wx{flex:1;position:relative;border-radius:.6vmin;overflow:visible;box-shadow:0 1vmin 3vmin #0008}",
    "#kln .wx .wmap{position:absolute;inset:0;border-radius:.6vmin;overflow:hidden;background:repeating-radial-gradient(circle at 28% 62%,transparent 0 5vmin,#ffffff14 5vmin 5.3vmin),repeating-radial-gradient(circle at 78% 30%,transparent 0 6vmin,#ffffff10 6vmin 6.3vmin),radial-gradient(circle at 30% 40%,#2f78e0 0,#1a4596 45%,#0d2352 85%)}",
    "#kln .wx .wh{position:absolute;left:2.4vmin;top:1.8vmin;z-index:1;font-weight:900;font-size:3vmin;letter-spacing:.08em}#kln .wx .wh small{display:block;font-weight:600;font-size:1.6vmin;opacity:.7;letter-spacing:.12em}",
    "#kln .wt{position:absolute;width:23%;padding:1.2vmin 1.4vmin;border-radius:1vmin;color:#fff;background:linear-gradient(135deg,#4a88ff99,#1b3f8f99);border:.2vmin solid #ffffff40;transition:transform .3s,box-shadow .3s;z-index:1}",
    "#kln .wt.hot{background:linear-gradient(135deg,#ff7a1acc,#d1131fcc)}#kln .wt.warm{background:linear-gradient(135deg,#ffc24acc,#ff7a1acc)}",
    "#kln .wt .wi{font-size:4.2vmin;line-height:1;float:right}#kln .wt .wd{font-size:5vmin;font-weight:900;line-height:1}#kln .wt .wn{font-size:1.8vmin;font-weight:700;margin-top:.6vmin;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    "#kln .wx .ftag{left:auto;right:2.4vmin;top:1.8vmin;z-index:2}",
    "#kln .wt.point{transform:scale(1.08);box-shadow:0 0 0 .4vmin #fff,0 1vmin 3vmin #0008}",
    // the prediction widget under each tile: fades in when Scout gets to the predictions
    "#kln .wt .wp{position:absolute;left:0;right:0;top:100%;margin-top:.9vmin;padding:.8vmin 1.1vmin;border-radius:.9vmin;background:#091231e8;border:.2vmin solid #ffffff38;box-shadow:0 .8vmin 2vmin #0007;font-size:1.5vmin;line-height:1.25;white-space:nowrap;opacity:0;transform:translateY(-1.2vmin) scale(.96);transition:opacity .9s ease,transform .9s ease;pointer-events:none}",
    "#kln .wx .wh .wacc{color:#ffd34d;opacity:0;transition:opacity .9s}#kln .wx.predict .wh .wacc{opacity:.95}#kln .wx.predict .wt .wp{opacity:1;transform:none}#kln .wt .wp small{display:block;font-size:1.2vmin;letter-spacing:.14em;opacity:.65;font-weight:700}",
    "#kln .wt .wp b{font-size:2.3vmin;font-weight:900}#kln .wt .wp i{font-style:normal;font-weight:900;margin-left:.9vmin;padding:.1vmin .6vmin;border-radius:.5vmin;background:#ffffff1c}",
    "#kln .wt .wp i.up{color:#5dff9a}#kln .wt .wp i.dn{color:#ff7b7b}#kln .wt .wp em{display:block;font-style:normal;color:#ffd34d;font-weight:800;font-size:1.4vmin;margin-top:.2vmin}",
    "#kln .paper{width:4.5vmin;height:6vmin;margin:-3vmin 0 0 -2.25vmin;background:#f4f6fb;border:.15vmin solid #c9d1e3;box-shadow:inset 0 1.2vmin 0 -1vmin #9aa7c4}",
    "#kln .split{position:absolute;left:3vmin;right:3vmin;top:9vmin;bottom:24vmin;z-index:5;display:flex;gap:1.2vmin;opacity:0;transform:scale(.97);transition:opacity .3s,transform .3s;pointer-events:none}#kln .split.show{opacity:1;transform:none}",
    "#kln .sbox{flex:1;position:relative;border-radius:.6vmin;overflow:hidden;display:flex;align-items:center;justify-content:center;border:.4vmin solid #ffffff20;transition:border-color .2s;box-shadow:0 1vmin 3vmin #0008}#kln .sbox.on{border-color:#fff}",
    "#kln .sbox.studio{background:radial-gradient(circle at 50% 38%,#2b4f9e,#0b1630 75%)}#kln .sbox.field{background:radial-gradient(circle at 50% 35%,#3a6fd8,#14295a 70%)}#kln .sbox .bob{--s:24vmin}",
    "#kln .sbox .sbg{position:absolute;inset:-3vmin;filter:blur(1.2vmin) brightness(.5);opacity:.85}",
    "#kln .sbox .lab{position:absolute;left:0;bottom:0;right:0;background:#000b;padding:.8vmin 1.4vmin;font-weight:800;text-transform:uppercase;font-size:2.2vmin;letter-spacing:.06em}",
    "#kln .sbox .tg{position:absolute;left:1.4vmin;top:1.4vmin;background:var(--red);font-weight:900;font-size:1.6vmin;padding:.3vmin .8vmin;letter-spacing:.1em}#kln .sbox.field .tg{background:#ff8a00}",
    "#kln .fieldbg{position:absolute;inset:-40vmin -70vmin -70vmin;z-index:0;opacity:0;transition:opacity .6s;background:radial-gradient(ellipse at 45% 35%,#2f5bb7 0,#14295a 45%,#081329 85%);overflow:hidden}",
    "#kln .runin .fieldbg{opacity:1}#kln .runin .tourp{transform-origin:50% 0;transform:translate(-22vmin,10vmin) scale(.4);filter:blur(.45vmin) brightness(.85);height:260%;max-height:none}",
    "#kln .runin .fieldbob,#kln .runin .ftag{opacity:0}#kln .runner{position:absolute;right:4%;top:14vmin;z-index:4;pointer-events:none;transform-origin:50% 90%}#kln .runner .bob{--s:34vmin}#kln .runner.back .eye{opacity:0}",
    "#kln .scene.tour .tourp{position:relative;z-index:1}",
    "#kln .scene.tour:not(.runin) .tourp{min-height:0}#kln .tourp .kscroll{min-height:0;flex:1 1 0}",
    "#kln .tour{align-items:stretch;padding-top:1vmin;padding-bottom:1vmin}#kln .tourp{flex:1}#kln .tourp .kscroll{overflow:hidden}#kln .tpage section{padding:2vmin 2.4vmin 3vmin}",
    "#kln .thead{display:flex;align-items:baseline;gap:1.6vmin;margin-bottom:1.6vmin}#kln .thead b{font-size:3vmin;font-weight:900}#kln .tsort{margin-left:auto;font-size:1.8vmin;color:rgba(33,36,44,.64)}#kln .tsort u{color:#1865f2;text-decoration:none;font-weight:700}",
    "#kln .tgrid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:2vmin}#kln .tcard{min-width:0;transition:transform .25s,box-shadow .25s;border-radius:.4vmin;padding:.6vmin}",
    "#kln .tthumb{position:relative;aspect-ratio:4/3;background:#f0f1f2;border:.15vmin solid rgba(33,36,44,.16);overflow:hidden}",
    "#kln .ttitle{font-weight:700;font-size:1.9vmin;color:#1865f2;margin-top:.8vmin;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}#kln .tby{font-size:1.6vmin;color:rgba(33,36,44,.64);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}#kln .tmeta{font-size:1.5vmin;color:rgba(33,36,44,.64);margin-top:.3vmin}",
    "#kln .tcard.pick.hover{box-shadow:0 0 0 .4vmin #ff8a00}#kln .tcard.pressed{transform:scale(.94);box-shadow:0 0 0 .4vmin #1865f2}",
    "#kln .tide{display:flex;gap:2vmin;align-items:flex-start}#kln .tcode{flex:1.3;min-width:0;border:.15vmin solid rgba(33,36,44,.16);background:#fff;padding:1vmin 0;font:1.55vmin/1.45 Consolas,Monaco,monospace}",
    "#kln .tl{display:flex;white-space:pre;overflow:hidden;opacity:0}#kln .tl i{flex:0 0 4.4vmin;text-align:right;padding-right:1.2vmin;color:#9aa0a6;font-style:normal;background:#f7f8fa}#kln .tl code{font:inherit;color:#21242c}",
    "#kln .tourp.open .tl{animation:klnType .25s ease both}@keyframes klnType{from{opacity:0;transform:translateX(-1vmin)}to{opacity:1;transform:none}}",
    "#kln .ck{color:#0000ff}#kln .cs{color:#a31515}#kln .cn{color:#098658}#kln .cc{color:#008000;font-style:italic}#kln .tmore{padding:.6vmin 0 0 5.6vmin;color:rgba(33,36,44,.5);font-style:italic;font-size:1.5vmin}",
    "#kln .tside{flex:1;display:flex;flex-direction:column;gap:1.6vmin;min-width:0}#kln .tcanvas{position:relative;aspect-ratio:1;border:.15vmin solid rgba(33,36,44,.16);overflow:hidden;background:#f0f1f2}",
    "#kln .tglance .tk{font-weight:900;font-size:1.5vmin;letter-spacing:.08em;color:#ff8a00;margin-bottom:.8vmin}#kln .tchips{display:flex;flex-wrap:wrap;gap:.6vmin}#kln .tchips span{background:#f0f4ff;color:#1865f2;font-weight:700;font-size:1.6vmin;padding:.3vmin 1vmin;border-radius:2vmin}",
    "#kln .tfns{display:flex;flex-wrap:wrap;gap:.6vmin;margin-top:.8vmin;width:100%}#kln .tfns code{font:1.5vmin Consolas,monospace;background:#f7f8fa;border:.15vmin solid rgba(33,36,44,.12);padding:.2vmin .6vmin}",
    "#kln .tourp:not(.open) .tprog,#kln .tourp:not(.open) .tcom,#kln .tourp.open .tlist{display:none}#kln .tourp.open .tpage{animation:klnLoad .45s ease both}@keyframes klnLoad{from{opacity:0}to{opacity:1}}",
    "#kln .tourp .ftag{left:auto;right:2vmin;top:.6vmin}",
    "#kln .fieldbob.press .bob{animation:klnPress .45s ease}@keyframes klnPress{30%{transform:scale(1.25,.7) translateY(1vmin)}60%{transform:scale(.92,1.1)}}",
    "#kln .mreq{margin:.4vmin 0 1.2vmin 7vmin;background:#f7f8fa;color:#21242c;border:.15vmin solid rgba(33,36,44,.12);border-radius:.5vmin;padding:1vmin;display:flex;gap:1.4vmin;align-items:center}",
    "#kln .mreq .mthumb{position:relative;width:9vmin;height:9vmin;flex:none;background:#f0f1f2;border:.15vmin solid rgba(33,36,44,.16);overflow:hidden}#kln .mreq b{display:block}#kln .mreq span{display:block}",
    "#kln .mreq .mreqk{font-size:1.3vmin;font-weight:900;letter-spacing:.14em;color:#ff8a00}",
    "#kln .mreq b{color:#1865f2;font-size:1.9vmin}#kln .mreq span{font-size:1.5vmin;color:rgba(33,36,44,.64)}",
    "#kln .kitem.reading{outline:.35vmin solid #ff8a00;outline-offset:.4vmin;border-radius:.3vmin;transition:outline-color .3s}",
    // Coder of the Hour / Random Coder: a Khan Academy profile page (header band, side nav, statistics, badges, projects)
    "#kln .coder{align-items:stretch;padding-top:1vmin;padding-bottom:1vmin}#kln .coderp{flex:1}#kln .coderp .kscroll{min-height:0;flex:1 1 0;overflow:hidden}",
    "#kln .kph{background:#f7f8fa;border-bottom:.15vmin solid rgba(33,36,44,.08);display:flex;align-items:center;gap:2.4vmin;padding:2.4vmin 3vmin}",
    "#kln .kph .kav{width:9vmin;height:9vmin;flex:none}#kln .kph .kav img{width:100%;height:100%;object-fit:contain}",
    "#kln .kph .knick{font-size:3.6vmin;font-weight:800;color:#21242c;line-height:1.1}#kln .kph .kuser{font-size:1.9vmin;color:rgba(33,36,44,.72);margin-top:.5vmin;max-width:60vmin;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
    "#kln .kpb{display:flex;gap:0}#kln .knav{width:16vmin;flex:none;padding:2.4vmin 0 0 2vmin;font-size:1.7vmin;color:rgba(33,36,44,.64);border-right:.15vmin solid rgba(33,36,44,.1)}",
    "#kln .knav div{padding:1vmin 1.4vmin}#kln .knav .on{background:#f0f4fe;color:#1865f2;font-weight:700;border-radius:.4vmin 0 0 .4vmin;margin-top:1vmin}",
    "#kln .kmain{flex:1;min-width:0;padding:2.4vmin 3vmin 4vmin}#kln .kbox{border:.15vmin solid rgba(33,36,44,.16);border-radius:.5vmin;padding:1.8vmin 2.2vmin;margin-bottom:2vmin}",
    "#kln .kbox h4{margin:0 0 1.2vmin;font-size:2.1vmin;font-weight:800;color:#21242c}#kln .kstat{display:grid;grid-template-columns:auto 1fr;gap:.8vmin 3vmin;font-size:1.8vmin;color:#21242c}#kln .kstat span{color:rgba(33,36,44,.64)}",
    "#kln .kbdg{display:flex;gap:2.4vmin;align-items:center}#kln .kbdg div{display:flex;align-items:center;gap:.8vmin;font-size:1.9vmin;font-weight:700;color:#21242c}#kln .kbdg i{width:3.2vmin;height:3.2vmin;border-radius:50%;display:block;box-shadow:inset 0 -.4vmin 0 #0002}",
    "#kln .kmain .thead{margin-top:1vmin}#kln .kmain .tgrid{grid-template-columns:repeat(4,minmax(0,1fr))}#kln .kmain .tcard{min-width:0}#kln .kmain .tthumb{aspect-ratio:1/1}#kln .kmain .tthumb .pic{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}#kln .tcard.reading{box-shadow:0 0 0 .4vmin #ff8a00;transform:scale(1.04)}",
    "#kln .ctag{position:absolute;left:2vmin;top:-1.2vmin;z-index:3;background:var(--red);color:#fff;font-weight:900;font-size:1.8vmin;letter-spacing:.12em;padding:.5vmin 1.4vmin;border-radius:.3vmin;box-shadow:0 .5vmin 1.4vmin #0006}",
    "#kln .ctag.random{background:#7c3aed}#kln .cbuzz{position:absolute;right:2vmin;top:-1.2vmin;z-index:3;background:#fff;color:#21242c;font-weight:800;font-size:1.7vmin;padding:.5vmin 1.2vmin;border-radius:.3vmin;box-shadow:0 .5vmin 1.4vmin #0006}",
    "#kln .fieldbob .shd{display:none}#kln .fieldbob .bob{--s:10vmin}#kln .fieldbob span{margin-top:-.8vmin;background:#ff8a00;color:#fff;font:900 1.5vmin/1 inherit;letter-spacing:.1em;padding:.4vmin .8vmin;white-space:nowrap}",
    "#kln .digest{padding-top:9vmin}",
    "#kln .mute.all.off{background:#e1061b}#kln .mute+.mute{margin-left:.6vmin}",
    "#kln .mute{background:#000a;border:0;color:#fff;font:inherit;font-weight:800;font-size:1.8vmin;padding:.5vmin 1.2vmin;border-radius:.4vmin;cursor:pointer;letter-spacing:.08em}",
    "@media (max-aspect-ratio:5/4){#kln .cube{width:calc(100% - 2vmin);bottom:1vmin;height:7.4vmin}#kln .cube .cf{font-size:3.5vmin}}",
    // ===================== SECOND EDITION STUDIO =====================
    "#kln{--t2:#19d3c5;--t2d:#0b7f78;--warm:#ffcf8a}",
    "#kln .e2 .fc.back{background:radial-gradient(ellipse 60% 70% at 50% 45%,#16213a 0,#0a0f1c 55%,#05070d 100%)}",
    "#kln .e2 .fc.back:before{display:none}",
    "#kln .e2 .slats{position:absolute;inset:0}",
    "#kln .e2 .slats i{position:absolute;top:7%;bottom:9%;width:2.6vmin;border-radius:1.3vmin;background:linear-gradient(180deg,#19d3c500,#19d3c5 18%,#e9fffd 50%,#19d3c5 82%,#19d3c500);opacity:.28;box-shadow:0 0 3vmin #19d3c544;animation:k2Slat 7s ease-in-out infinite alternate}",
    "#kln .e2 .slats i:nth-child(3n){background:linear-gradient(180deg,#e1061b00,#e1061b 30%,#ff8a95 50%,#e1061b 70%,#e1061b00);box-shadow:0 0 3vmin #e1061b44}",
    "@keyframes k2Slat{from{opacity:.16}to{opacity:.5}}",
    "#kln .studio.alert .e2 .slats i{background:linear-gradient(180deg,#e1061b00,#e1061b,#e1061b00);opacity:.7}",
    "#kln .e2 .vwall{left:98vmin;top:20vmin;width:124vmin;height:64vmin;border:0;border-radius:1.6vmin;background:#03060c;box-shadow:0 0 0 .35vmin #ffffff14,0 3vmin 9vmin #000c,0 0 14vmin #19d3c522}",
    "#kln .e2 .vwall:after{background:repeating-linear-gradient(90deg,transparent 0 30.8vmin,#0006 30.8vmin 31vmin);opacity:.5}",
    "#kln .e2 .vglow{position:absolute;left:96vmin;top:86vmin;width:128vmin;height:3vmin;border-radius:50%;background:radial-gradient(ellipse,#19d3c566,transparent 70%);filter:blur(1vmin)}",
    "#kln .e2 .vwall .idle{background:radial-gradient(ellipse at 50% 60%,#123b46,#03060c 72%)}#kln .e2 .vwall .idle .lg b{color:var(--t2)}",
    "#kln .e2 .vwall .idle .hl{background:var(--t2);color:#041015}",
    "#kln .e2 .scr .hd{background:linear-gradient(90deg,#0e1a2c,#13283f);border-bottom:.4vmin solid var(--t2)}",
    "#kln .e2 .pg3 .rk,#kln .e2 .tile{border-color:var(--t2)}#kln .e2 .pg3 .rk{background:var(--t2)}",
    "#kln .e2 .fc.floor{background:radial-gradient(ellipse at 50% 20%,#19d3c522,transparent 40%),radial-gradient(ellipse at 50% 30%,#ffffff0c,transparent 60%),linear-gradient(#0a1019,#020407)}",
    "#kln .e2 .frings,#kln .e2 .truss{position:absolute;left:50%;top:45%}",
    "#kln .e2 .frings b,#kln .e2 .truss b{position:absolute;border-radius:50%;border:.35vmin solid #19d3c555;box-shadow:0 0 2.4vmin #19d3c533,inset 0 0 2.4vmin #19d3c522}",
    "#kln .e2 .frings b:nth-child(2){border-color:#ffffff22}",
    "#kln .e2 .fc.ceil{background:#020307}#kln .e2 .truss{top:40%}",
    "#kln .e2 .truss b{border:1vmin solid #1b2230;box-shadow:0 0 0 .3vmin #ffcf8a55,0 0 5vmin #ffcf8a33}",
    "#kln .e2 .fc.lw,#kln .e2 .fc.rw{background:linear-gradient(90deg,#070b13,#0c1322 50%,#070b13)}",
    "#kln .e2 .fc.lw:before,#kln .e2 .fc.rw:before{top:auto;bottom:6%;height:.4vmin;background:#19d3c588;box-shadow:0 0 3vmin #19d3c5}",
    "#kln .e2 .fc.lw u,#kln .e2 .fc.rw u{position:absolute;top:10%;bottom:12%;width:1.4vmin;border-radius:.7vmin;background:linear-gradient(#ffcf8a00,#ffcf8a,#ffcf8a00);opacity:.5;box-shadow:0 0 4vmin #ffcf8a55}",
    "#kln .e2 .side{width:30vmin;height:54vmin;border:0;border-radius:1vmin;background:#0d1626;box-shadow:0 0 0 .3vmin #ffffff10,0 0 6vmin #19d3c522}",
    "#kln .e2 .fc.tower{background:linear-gradient(90deg,#0c1220ee,#16233aee,#0c1220ee);border-radius:1.4vmin;box-shadow:0 0 0 .3vmin #19d3c533,0 0 8vmin #19d3c522}",
    "#kln .e2 .fc.tower .side{width:38vmin;height:27vmin}",
    "#kln .e2 .tlogo{position:absolute;left:0;right:0;bottom:3vmin;text-align:center;font-weight:900;font-size:6vmin;color:#fff;letter-spacing:.06em}#kln .e2 .tlogo sup{color:var(--t2);font-size:.5em}",
    "#kln .e2 .fc.plat{background:radial-gradient(circle,#132236 0,#0a121d 54%,transparent 55%),radial-gradient(circle,transparent 56%,#19d3c5aa 56.4%,transparent 57.6%),radial-gradient(circle,transparent 60%,#e1061b66 60.3%,transparent 61%)}",
    "#kln .e2 .desk{border-radius:2vmin 2vmin 5vmin 5vmin;border-top:0;background:linear-gradient(180deg,#26344dcc,#0e1626ee 55%,#070b14);box-shadow:inset 0 .5vmin 0 #ffffff22,inset 0 -2vmin 5vmin #000c,0 2vmin 6vmin #000a}",
    "#kln .e2 .desk span{font-size:6vmin;text-shadow:0 0 2.4vmin var(--t2)}#kln .e2 .desk span b{color:var(--t2)}",
    "#kln .e2 .desk:after{left:8%;right:8%;bottom:2.4vmin;height:.5vmin;border-radius:.3vmin;background:var(--t2);box-shadow:0 0 3vmin var(--t2)}",
    "#kln .e2 .desk em{position:absolute;left:0;right:0;top:0;height:.6vmin;border-radius:2vmin;background:linear-gradient(90deg,#ffffff00,#fff8,#ffffff00)}",
    "#kln .e2 .dtop{background:linear-gradient(#2a3a56cc,#121c2ecc);border-radius:2vmin}",
    "#kln .e2 .pod .plate{background:#0e1626;border-bottom:.4vmin solid var(--c);color:#fff}",
    // the anchors' arms: drawn in each orb's own SVG, every frame
    "#kln .bob .arms .limb{fill:none;stroke-linecap:round;stroke-linejoin:round}#kln .bob .arms .shine{fill:none;stroke:#fff;stroke-opacity:.22;stroke-linecap:round}",
    "#kln .bob .arms .limb,#kln .bob .arms .shine,#kln .bob .arms .sh,#kln .bob .arms .elb,#kln .bob .arms .cuff{display:none}#kln .bob .arms .go{fill:#191919;stroke:#191919;stroke-width:2.6;stroke-linejoin:round}#kln .bob .arms .glove{fill:#fff;stroke:none}#kln .bob .arms .gc{fill:none;stroke:#9aa3b2;stroke-width:0.9;stroke-linecap:round}#kln .bob .arms .cuff{fill:#eef2f8;stroke:#191919;stroke-width:1.1}",
    "#kln.lite .bob .arms .shine{display:none}",
    // the presenter slide: slides in from the side of the anchor who is presenting
    "#kln .slide2{position:absolute;top:13vmin;z-index:7;width:40vmin;pointer-events:none;transition:transform .75s cubic-bezier(.2,.9,.25,1.12),opacity .5s;opacity:0}",
    "#kln .slide2.r{right:3vmin;transform:translateX(130%) rotateY(-24deg)}#kln .slide2.l{left:3vmin;transform:translateX(-130%) rotateY(24deg)}",
    "#kln .slide2.on{transform:none;opacity:1}",
    "#kln .scene .cube{transition:opacity .4s,transform .5s,top .6s,bottom .6s}#kln .scene .cube{bottom:auto;top:9.5vmin;width:min(64vmin,52%);height:7vmin}#kln.presenting .scene .cube{opacity:0;transform:translateY(5vmin)}",
    "#kln .slide2 .sl{background:linear-gradient(160deg,#122036f2,#0a1220f2);border-radius:1.6vmin;overflow:hidden;box-shadow:0 0 0 .3vmin #19d3c555,0 2.4vmin 6vmin #000c;font-size:2.4vmin}",
    "#kln .slide2 .sk{background:var(--t2);color:#041015;font-weight:900;letter-spacing:.16em;font-size:1.7vmin;padding:.9vmin 1.8vmin}",
    "#kln .slide2 .sth{aspect-ratio:16/10;position:relative;overflow:hidden;background:#0d1626}#kln .slide2 .sth .pic{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}",
    "#kln .slide2 .stt{padding:1.6vmin 1.8vmin 0;font-weight:900;font-size:3.1vmin;line-height:1.1;overflow-wrap:anywhere}#kln .slide2 .sby{padding:.5vmin 1.8vmin 0;opacity:.7}",
    "#kln .slide2 .sst{display:flex;gap:1vmin;padding:1.6vmin 1.8vmin 1.8vmin}#kln .slide2 .sst div{flex:1;background:#ffffff0d;border-left:.4vmin solid var(--t2);padding:.8vmin 1vmin}",
    "#kln .slide2 .sst b{display:block;font-size:3.6vmin;font-weight:900;font-variant-numeric:tabular-nums}#kln .slide2 .sst small{font-size:1.4vmin;letter-spacing:.12em;opacity:.7;font-weight:700}",
    "#kln .slide2 .sst .up b{color:#3ddc84}"
  ].join("");

  // room size in vmin: width, height, depth
  var RW = 320, RH = 124, RD = 320;
  function face(cls, w, h, tf, inner) {
    return '<div class="fc ' + cls + '" style="width:' + w + "vmin;height:" + h + "vmin;margin:" + (-h / 2) + "vmin 0 0 " + (-w / 2) + "vmin;transform:" + tf + '">' + (inner || "") + "</div>";
  }
  // SECOND EDITION STUDIO: a darker, warmer room. Light slats run up the back wall behind a frameless video wall,
  // a ring-light truss hangs over the desk, the floor is glossy with ring lights set into it, the side walls carry
  // tall portrait screens between light columns, and the anchors sit at a glass desk with a light strip.
  function studioRoom() {
    var slats = "", rings = "", lw = "", rw = "", tower = "", cols = "";
    for (var i = 0; i < 24; i++) {
      var x = 6 + i * 13.2;
      if (x > 92 && x < 228) continue;                            // the video wall sits in the middle
      slats += '<i style="left:' + x + 'vmin;animation-delay:' + (-i * 0.42).toFixed(2) + 's"></i>';
    }
    for (var r = 0; r < 3; r++) rings += '<b style="width:' + (70 + r * 46) + "vmin;height:" + (70 + r * 46) + "vmin;margin:" + (-(35 + r * 23)) + "vmin 0 0 " + (-(35 + r * 23)) + 'vmin"></b>';
    for (var k = 0; k < 3; k++) {
      lw += '<div class="side" style="left:' + (52 + k * 84) + 'vmin;top:20vmin"></div>';
      rw += '<div class="side" style="left:' + (52 + k * 84) + 'vmin;top:20vmin"></div>';
      cols += '<u style="left:' + (30 + k * 84) + 'vmin"></u>';
    }
    for (var t = 0; t < 3; t++) tower += '<div class="side" style="left:3vmin;top:' + (8 + t * 31) + 'vmin;width:38vmin;height:27vmin"></div>';
    var deskW = 116, deskH = 19, deskD = 30, deskZ = -60, floorY = RH / 2;
    return '<div class="set3 e2"><div class="drift"><div class="cam3">' +
      face("back", RW, RH, "translateZ(" + (-RD / 2) + "vmin)", '<div class="slats">' + slats + '</div><div class="vwall"></div><div class="vglow"></div>') +
      face("floor", RW, RD, "translateY(" + floorY + "vmin) rotateX(90deg)", '<div class="frings">' + rings + "</div>") +
      face("ceil", RW, RD, "translateY(" + (-RH / 2) + "vmin) rotateX(-90deg)", '<div class="truss">' + rings + "</div>") +
      face("lw", RD, RH, "translateX(" + (-RW / 2) + "vmin) rotateY(90deg)", cols + lw) +
      face("rw", RD, RH, "translateX(" + RW / 2 + "vmin) rotateY(-90deg)", cols + rw) +
      // a glass pillar of screens on the right, and a round riser under the desk
      face("tower", 44, 106, "translate3d(104vmin," + (floorY - 53) + "vmin,-40vmin) rotateY(-28deg)", tower + '<div class="tlogo">KLN<sup>2</sup></div>') +
      face("plat", 150, 150, "translate3d(0," + (floorY - 0.5) + "vmin," + (deskZ - 10) + "vmin) rotateX(90deg)") +
      face("desk", deskW, deskH, "translate3d(0," + (floorY - deskH / 2) + "vmin," + deskZ + "vmin)", '<span>K<b>L</b>N</span><em></em>') +
      face("dtop", deskW, deskD, "translate3d(0," + (floorY - deskH) + "vmin," + (deskZ - deskD / 2) + "vmin) rotateX(90deg)") +
      [-36, 0, 36].map(function (x) { return face("pshd", 22, 9, "translate3d(" + x + "vmin," + (floorY - deskH - 0.25) + "vmin," + (deskZ - 14) + "vmin) rotateX(90deg)", "<i></i>"); }).join("") +
      [-36, 0, 36].map(function (x) { return face("pod", 20, 18, "translate3d(" + x + "vmin," + (floorY - deskH - 9) + "vmin," + (deskZ - 14) + "vmin)", ""); }).join("") +
      "</div></div></div>";
  }

  // camera shots: each is a slow move from a start to an end position, like a camera on a dolly or crane
  var SHOTS = {
    wide:  ["translate3d(0,-8vmin,40vmin)", "translate3d(0,-8vmin,66vmin)"],
    crane: ["rotateX(14deg) translate3d(-20vmin,34vmin,40vmin)", "rotateX(10deg) rotateY(6deg) translate3d(10vmin,26vmin,62vmin)"],
    desk:  ["translate3d(0,-32vmin,70vmin) rotateX(-3deg)", "translate3d(0,-32vmin,82vmin) rotateX(-3deg)"],
    orbit: ["rotateY(-20deg) translate3d(-6vmin,-32vmin,74vmin)", "rotateY(20deg) translate3d(6vmin,-32vmin,74vmin)"],
    wall:  ["rotateY(-10deg) translate3d(-20vmin,-4vmin,108vmin)", "rotateY(-5deg) translate3d(-12vmin,-4vmin,118vmin)"],
    tower: ["rotateY(-40deg) translate3d(-96vmin,-8vmin,78vmin)", "rotateY(-34deg) translate3d(-96vmin,-8vmin,92vmin)"],
    left:  ["rotateY(34deg) translate3d(70vmin,-6vmin,70vmin)", "rotateY(26deg) translate3d(70vmin,-6vmin,88vmin)"],
    right: ["rotateY(-34deg) translate3d(-70vmin,-6vmin,70vmin)", "rotateY(-26deg) translate3d(-70vmin,-6vmin,88vmin)"]
  };
  [-36, 0, 36].forEach(function (x, i) {                       // a close-up of each desk orb, slightly angled
    var yaw = x ? (x < 0 ? 6 : -6) : 0;
    SHOTS["cu" + i] = ["rotateY(" + yaw + "deg) translate3d(" + (-x * 0.83) + "vmin,-46vmin,118vmin)", "rotateY(" + (yaw * 0.7) + "deg) translate3d(" + (-x * 0.83) + "vmin,-45vmin,126vmin)"];
  });
  SHOTS.two = ["rotateY(7deg) translate3d(16vmin,-40vmin,96vmin)", "rotateY(-7deg) translate3d(-16vmin,-40vmin,96vmin)"];
  var shotNow = "", shotTimer = null, cuts = 0;
  var cuN = 0;
  var lastMove = 0;
  function cutTo(name, from, to, secs) {                      // glide into the framing, then keep drifting slowly (no jump cuts)
    var cam = root && root.querySelector(".cam3"), studio = root && root.querySelector(".studio"); if (!cam) return;
    if (name === shotNow) return;
    studio.classList.remove("dim"); clearTimeout(shotTimer); shotNow = name; lastMove = Date.now();
    var tr = "transform 2.6s cubic-bezier(.45,0,.25,1)";
    cam.style.transition = tr; cam.style.transform = from; faceCam(from, tr);
    shotTimer = setTimeout(function () {
      var tr2 = "transform " + secs + "s cubic-bezier(.3,0,.7,1)";
      cam.style.transition = tr2; cam.style.transform = to; faceCam(to, tr2);
    }, 2650);
  }
  function frame(x, side, z) {                                 // subject on a third of the frame, desk and wall still in view
    var yaw = side < 0 ? 18 : -16, tx = side < 0 ? -24.5 - x : 25.5 - x, d = side < 0 ? 1 : -1;
    return ["rotateY(" + (yaw + 1.5 * d) + "deg) translate3d(" + (tx + 3 * d) + "vmin,-43.5vmin," + (z - 4) + "vmin)",
            "rotateY(" + (yaw - 1.5 * d) + "deg) translate3d(" + (tx - 3 * d) + "vmin,-44.5vmin," + (z + 6) + "vmin)"];
  }
  function podX(key) {
    var pods = root ? root.querySelectorAll(".fc.pod") : [];
    for (var i = 0; i < pods.length; i++) if (pods[i].getAttribute("data-a") === key) return [-36, 0, 36][i];
    return null;
  }
  function closeUp(key, other) {                               // one anchor, or two talking to each other, framed together
    var x = podX(key), y = other ? podX(other) : null; if (x == null) return false;
    var mid = y == null ? x : (x + y) / 2, side = mid < 0 ? -1 : mid > 0 ? 1 : (x <= 0 ? -1 : 1);
    var f = y == null ? frame(x, side, 106) : (function () {     // a two-shot: both anchors in frame, angled toward their side of the desk
      var yaw = mid < 0 ? 8 : -8, tx = -mid * 0.9, d = mid < 0 ? 1 : -1;
      return ["rotateY(" + (yaw + 1.5 * d) + "deg) translate3d(" + (tx + 2 * d) + "vmin,-42vmin,90vmin)",
              "rotateY(" + (yaw - 1.5 * d) + "deg) translate3d(" + (tx - 2 * d) + "vmin,-42.5vmin,100vmin)"];
    })();
    cutTo("cu" + key + (other || "") + side, f[0], f[1], 14);
    return true;
  }
  function faceCam(tf, trans) {
    var m = /rotateY\((-?[\d.]+)deg\)/.exec(tf || ""), yaw = m ? +m[1] : 0;
    [].forEach.call(root.querySelectorAll(".fc.pod"), function (pod) {
      if (!pod.getAttribute("data-base")) pod.setAttribute("data-base", pod.style.transform);
      pod.style.transition = trans;
      pod.style.transform = pod.getAttribute("data-base") + " rotateY(" + (-yaw) + "deg)";
    });
  }
  function shot(name, dim, slow, cut) {
    lastMove = Date.now() - 2000;
    var cam = root && root.querySelector(".cam3"), studio = root && root.querySelector(".studio");
    if (!cam) return;
    studio.classList.toggle("dim", !!dim);
    var s = SHOTS[name] || SHOTS.wide;
    if (name === shotNow) {                                                   // same shot again: drift back the other way
      cam.style.transition = "transform " + (slow || 18) + "s cubic-bezier(.3,0,.7,1)";
      cam.style.transform = cam.style.transform === s[1] ? s[0] : s[1];
      faceCam(cam.style.transform, cam.style.transition);
      return;
    }
    shotNow = name;
    if (root) root.classList.toggle("deskshot", name !== "wall" && name !== "tower");
    clearTimeout(shotTimer);
    cam.style.transition = "transform " + (cut ? 0.9 : 2.8) + "s cubic-bezier(.45,0,.2,1)";       // move to the shot...
    cam.style.transform = s[0]; faceCam(s[0], cam.style.transition);
    shotTimer = setTimeout(function () {                                      // ...then keep drifting slowly, like a real camera
      cam.style.transition = "transform " + (slow || 18) + "s cubic-bezier(.3,0,.7,1)";
      cam.style.transform = s[1]; faceCam(s[1], cam.style.transition);
    }, cut ? 950 : 2900);
  }
  function setAlert(on) { var st = root && root.querySelector(".studio"); if (st) st.classList.toggle("alert", !!on); }
  function setSides(show) {
    var imgs = (show && show.wall) || [], sides = root ? root.querySelectorAll(".side") : [];
    if (!imgs.length) return;
    for (var i = 0; i < sides.length; i++) { sides[i].innerHTML = pic(show, imgs[(i * 2) % imgs.length]); }
    fillPics(root);
  }

  function sparkSVG(hist) {
    var w = 300, h = 120, lo = Math.min.apply(null, hist), hi = Math.max.apply(null, hist), span = Math.max(1, hi - lo);
    var pts = hist.map(function (v, i) { return [(i / (hist.length - 1)) * w, h - 8 - ((v - lo) / span) * (h - 24)]; });
    var d = pts.map(function (p, i) { return (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1); }).join(" ");
    var last = pts[pts.length - 1];
    return '<svg viewBox="0 0 ' + w + " " + h + '" preserveAspectRatio="none"><defs><linearGradient id="klnGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4d86ff" stop-opacity=".45"/><stop offset="1" stop-color="#4d86ff" stop-opacity="0"/></linearGradient></defs>' +
      '<path class="sparkfill" d="' + d + " L" + w + " " + h + " L0 " + h + 'Z"/><path class="spark" d="' + d + '"/>' +
      '<circle cx="' + last[0] + '" cy="' + last[1] + '" r="5" fill="#ffc400"/></svg>';
  }

  function miniTop(show, title) {
    var rows = (show.top || (live && live.top) || []).slice(0, 5), max = Math.max.apply(null, rows.map(function (r) { return r.votes; }).concat([1]));
    if (!rows.length) return "";
    return '<div class="mini">' + rows.map(function (r, i) {
      return '<div class="' + (r.title === title ? "me" : "") + '"><em>' + (i + 1) + "</em><span>" + esc(r.title) + '</span><i style="width:' + Math.max(6, r.votes / max * 38) + "%;animation-delay:" + (0.2 + i * 0.1) + 's"></i><b>' + r.votes + "</b></div>";
    }).join("") + "</div>";
  }

  // The pages the video wall flips through for a program (or a creator).
  function screenPages(show, scene) {
    var p = scene.program || {}, pages = [], c = scene.creator;
    if (c) {
      pages.push({ h: "CREATOR SPOTLIGHT", b: '<div class="th">' + pic(show, scene.image) + '</div><div class="tt"><b>' + esc(c.user) + "</b><span>Top program</span><br>" + esc(c.best || "") + "</div>" });
      pages.push({ h: "BY THE NUMBERS", b: '<div class="tiles">' + (c.programs != null ? '<div class="tile"><b data-n="' + c.programs + '">0</b><small>ON THE LIST</small></div>' : "") +
        (c.votes != null ? '<div class="tile"><b data-n="' + c.votes + '">0</b><small>TOTAL VOTES</small></div>' : "") +
        (c.points != null && +c.points ? '<div class="tile"><b data-n="' + (+c.points || 0) + '">0</b><small>ENERGY POINTS</small></div>' : "") +
        (c.joined ? '<div class="tile"><b style="font-size:1.6em">' + esc(String(c.joined).slice(0, 4)) + "</b><small>JOINED</small></div>" : "") + "</div>" });
      if (c.bio) pages.push({ h: "IN THEIR WORDS", b: '<div class="bio">“' + esc(c.bio) + "”</div>" });
    } else {
      pages.push({ h: "ON THE SCREEN", b: '<div class="th">' + pic(show, scene.image) + '</div><div class="tt"><b>' + esc(p.title || scene.title || "") + "</b><span>by " + esc(p.author || "") + "</span>" +
        (p.rank ? '<br><span class="rk">#' + p.rank + " ON THE HOT LIST</span>" : "") + "</div>" });
      pages.push({ h: "BY THE NUMBERS", b: '<div class="tiles">' + (p.rank ? '<div class="tile"><b>#' + p.rank + "</b><small>HOT LIST RANK</small></div>" : "") +
        (p.votes != null ? '<div class="tile"><b data-n="' + p.votes + '">0</b><small>VOTES</small></div>' : "") +
        '<div class="tile"><b data-n="' + (p.spinoffs || 0) + '">0</b><small>SPIN-OFFS</small></div>' +
        (p.gain ? '<div class="tile up"><b>+<span data-n="' + p.gain + '">0</span></b><small>NEW VOTES</small></div>' : "") + "</div>" });
      var hist = p.history || [];
      if (hist.length >= 3 && hist[hist.length - 1] !== hist[0])
        pages.push({ h: "VOTE TREND", b: '<div class="chart"><div class="cap2">VOTES OVER THE LAST ' + hist.length + " MINUTES · " + hist[0] + " → " + hist[hist.length - 1] + "</div>" + sparkSVG(hist) + "</div>" });
      var mt = miniTop(show, p.title);
      if (mt) pages.push({ h: "HOT LIST · TOP 5", b: mt });
    }
    return pages;
  }

  // put something on the studio's video wall: data pages for a program, or the show logo
  var wallIv = null, wallKey = "";
  function wallShow(show, scene, line) {
    var vw = root && root.querySelector(".vwall");
    if (!vw) return;
    line = line != null ? line : show && show.headline;
    var key = scene ? (scene.rows ? "board|" + scene.title + scene.rows.map(function (r) { return r.votes; }).join() : (scene.program || {}).title + "|" + (scene.creator || {}).user) : "idle|" + line;
    if (key === wallKey) return;
    wallKey = key; clearInterval(wallIv);
    if (!scene) {
      vw.innerHTML = '<div class="idle"><div class="lg">KHAN <b>LIVE</b> NEWS</div>' + (line ? '<div class="hl" data-next>' + esc(line) + "</div>" : "") + "</div>";
      return;
    }
    if (scene.rows) {                                         // the Hot List, on the big screen
      var rows = (scene.type === "leaderboard" && !(scene.start > 1) && live && live.top && live.top.length ? live.top : scene.rows).slice(0, 5);   // always the newest numbers
      vw.innerHTML = '<div class="scr"><div class="hd">' + (scene.live ? "LIVE · " : "") + esc(scene.type === "trend" ? String(scene.title).toUpperCase() : scene.start > 1 ? "ALSO ON THE HOT LIST" : "THE HOT LIST") + "</div>" +
        '<div class="wb">' + rows.map(function (r, i) {
          return '<div class="wr" style="animation-delay:' + (0.4 + i * 0.15) + 's"><em>' + (i + (scene.start || 1)) + '</em><div class="wth">' + pic(show, r.image) + "</div><span>" + esc(r.title) + " <i>· " + esc(r.author) + '</i></span><b data-n="' + r.votes + '">0</b></div>';
        }).join("") + "</div></div>";
      fillPics(vw); setTimeout(function () { countUp(vw); }, 900);
      return;
    }
    var pages = screenPages(show, scene);
    vw.innerHTML = '<div class="scr"><div class="hd">KLN DATA<span class="pt">' + esc(pages[0].h) + '</span><span class="pg">' + pages.map(function (_, i) { return "<i" + (i ? "" : ' class="on"') + "></i>"; }).join("") + "</span></div>" +
      '<div class="bd">' + pages.map(function (g, i) { return '<div class="pg3' + (i ? "" : " on") + '" data-h="' + esc(g.h) + '">' + g.b + "</div>"; }).join("") + "</div></div>";
    fillPics(vw);
    var bd = vw.querySelector(".bd"), dots = vw.querySelectorAll(".pg i"), title = vw.querySelector(".pt"), cur = 0;
    setTimeout(function () { countUp(bd.children[0]); }, 1800);
    if (bd.children.length < 2) return;
    wallIv = setInterval(function () {
      var pg = bd.children, was = pg[cur];
      was.className = "pg3 gone"; setTimeout(function () { was.className = "pg3"; }, 900);
      cur = (cur + 1) % pg.length;
      var fresh = pg[cur].cloneNode(true); bd.replaceChild(fresh, pg[cur]);      // replay its animations
      void fresh.offsetWidth; fresh.className = "pg3 on";
      title.textContent = fresh.getAttribute("data-h");
      for (var i = 0; i < dots.length; i++) dots[i].className = i === cur ? "on" : "";
      fillPics(fresh); countUp(fresh);
    }, 5200);
  }

  // the white 3D cube along the bottom: a four-sided bar that turns to show one detail at a time
  function cube(tag, faces) {
    faces = faces.filter(Boolean).slice(0, 4);
    if (!faces.length) faces = [""];
    var n = faces.length;
    while (faces.length < 4) faces.push(faces[faces.length % n]);
    return '<div class="cube"><div class="tag">' + esc(tag) + '</div><div class="rot">' + faces.map(function (f, i) {
      return '<div class="cf" style="transform:rotateX(' + (i * 90) + 'deg) translateZ(var(--half))">' + f + "</div>";
    }).join("") + "</div></div>";
  }
  function runCube(s) {
    var c = s.querySelector(".cube"); if (!c) return;
    var rot = c.querySelector(".rot"), k = 0;
    function size() { var h = c.offsetHeight / 2; c.style.setProperty("--half", h + "px"); rot.style.transform = "translateZ(" + (-h) + "px) rotateX(" + (-k * 90) + "deg)"; }
    size();
    var iv = setInterval(function () { if (!s.isConnected) return clearInterval(iv); k++; size(); }, 3600);
  }
  function cf(label, text) { return (label ? "<small>" + esc(label) + "</small>" : "") + "<span>" + text + "</span>"; }

  // the anchors at the desk: one glowing orb each, in their colour, that pulses with their real voice
  var podsFor = "", COLORS = {};
  // ---------- the anchors as orbs (animated the way CountryOrbs does it) ----------
  // Each orb is a flag-striped sphere drawn in SVG. While an anchor talks, the top and bottom halves
  // stretch by different amounts in a steady rhythm (eased in at the start of a line, out at the end),
  // the orb bobs a little, and the eyes use four lid corners for expressions and slide toward whoever is talking.
  var SVGNS = "http://www.w3.org/2000/svg", bobSeq = 0;
  function shade(hex, k) {                                         // k > 0 lighter, k < 0 darker
    var m = /^#?([0-9a-f]{6})$/i.exec(hex || ""); if (!m) return hex;
    var n = parseInt(m[1], 16), c = [n >> 16, n >> 8 & 255, n & 255];
    return "rgb(" + c.map(function (v) { return Math.round(k > 0 ? v + (255 - v) * k : v * (1 + k)); }).join(",") + ")";
  }
  var BOB_NS = Math.random().toString(36).slice(2, 7);
  function bob(key, color, extra) {
    var id = "kb" + BOB_NS + (++bobSeq);                       // unique per page, even next to a copied show
    return '<div class="bob" data-bob="' + esc(key) + '" style="' + (extra || "") + '"><svg viewBox="-62 -78 124 140">' +
      '<defs><clipPath id="' + id + 'c"><path class="sil"/></clipPath>' +
      '<radialGradient id="' + id + 'g" cx="30%" cy="22%" r="75%"><stop offset="0" stop-color="#fff" stop-opacity=".42"/><stop offset=".45" stop-color="#fff" stop-opacity=".06"/><stop offset="1" stop-color="#000" stop-opacity=".22"/></radialGradient></defs>' +
      '<ellipse class="shd" cx="0" cy="50" rx="40" ry="4" fill="#000" opacity=".3"/>' +
      '<g class="body"><g clip-path="url(#' + id + 'c)"><rect class="s1" x="-60" width="120" fill="' + esc(color) + '"/><rect class="s2" x="-60" width="120" fill="' + shade(color, 0.85) + '"/>' +
      '<rect class="s3" x="-60" width="120" fill="' + shade(color, -0.35) + '"/><rect class="hl" x="-60" y="-80" width="120" height="160" fill="url(#' + id + 'g)"/></g>' +
      '<path class="eye el" fill="#fff" stroke="#191919" stroke-width="1.3"/><path class="eye er" fill="#fff" stroke="#191919" stroke-width="1.3"/></g>' +
      armsSVG(color) + "</svg></div>";
  }
  // Two arms per orb: shoulder ball, upper arm, elbow ball, forearm, glove. Outside the body group on purpose: the
  // body hops while talking, but a hand resting on the desk stays put, so the elbow bends instead (like a real arm).
  function armsSVG(color) {
    var limb = shade(color, -0.32), joint = shade(color, -0.42);
    function arm(side) {
      return '<g class="arm a' + side + '"><path class="limb up" stroke="' + limb + '" stroke-width="8.4"/><path class="shine up2" stroke-width="2.2"/>' +
        '<path class="limb fo" stroke="' + limb + '" stroke-width="7.2"/><path class="shine fo2" stroke-width="1.9"/>' +
        '<circle class="sh" r="5.6" fill="' + joint + '"/><circle class="elb" r="4.5" fill="' + joint + '"/>' +
        '<g class="hand"><g class="go"></g><circle class="cuff" r="4.4"/><g class="glove gf"></g><path class="gc"/></g></g>';
    }
    return '<g class="arms">' + arm("l") + arm("r") + "</g>";
  }
  // CountryOrbs' eye: a unit almond whose four lid corners (top-left, top-right, bottom-left, bottom-right) set the expression
  function eyePath(cx, cy, s, tl, tr, bl, br) {
    function lim(v) { return Math.max(-0.5, Math.min(0.5, v)); }
    var t = Math.max(tl, tr), b = Math.max(bl, br), off = t < 0 ? -b / 4 : b < 0 ? t / 4 : (t - b) / 4;
    function P(x, y) { return (cx + x * s).toFixed(2) + " " + (cy + (y + off) * s).toFixed(2); }
    return "M" + P(-0.5, 0) + "C" + P(lim(-0.25 - tl * 0.25), -tl * 0.5) + " " + P(0, -t * 0.5) + " " + P(0, -t * 0.5) +
      "C" + P(0, -t * 0.5) + " " + P(lim(0.25 + tr * 0.25), -tr * 0.5) + " " + P(0.5, 0) +
      "C" + P(lim(0.25 + br * 0.25), br * 0.5) + " " + P(0, b * 0.5) + " " + P(0, b * 0.5) +
      "C" + P(0, b * 0.5) + " " + P(lim(-0.25 - bl * 0.25), bl * 0.5) + " " + P(-0.5, 0) + "Z";
  }
  var FACES = {                                                    // [left eye], [right eye]: tl, tr, bl, br
    calm: [[1, 1, 1, 1], [1, 1, 1, 1]],
    happy: [[1, 1, -0.125, -0.125], [1, 1, -0.125, -0.125]],
    keen: [[1.5, 1.5, -0.125, -0.125], [1.5, 1.5, -0.125, -0.125]],
    sly: [[0.5, 0.5, 1, 1], [0.5, 0.5, 1, 1]],
    hmm: [[1, 1, 0.75, 0.75], [0.6, 0.6, 1, 1]],
    stern: [[0.2, 1, 1, 1], [1, 0.2, 1, 1]]
  };
  // ---------- SECOND EDITION: arms, hands and gestures ----------
  // Orb space: the orb is a 50-unit circle at (0,0), y points down, the desk top is about y = 50.
  // Each hand chases a target (from the current pose) with a slightly under-damped spring, so moves ease out and
  // settle with a touch of follow-through. A two-bone IK solve places the elbow; it always takes the lower of the two
  // possible elbows (arms hang with gravity), the elbow can't bend past ~150 degrees or straighten fully (no locked,
  // hyper-extended look), the upper arm can't swing into the body, and the wrist can't bend more than 70 degrees.
  var UPPER = 27, FORE = 24, SHOULDER = [44, 8];
  var GEST = {};                                                // anchor -> { pose, dir, until, t0, face, look }
  // Cartoon gloves, built from simple parts so they read clearly when small: capsule fingers and a mitten palm. Everything points along +x from the wrist at (0,0); y+ is the
  // thumb-down side, so the thumb sits at negative y.
  function capsule(x1, y1, x2, y2, r) {
    var a = Math.atan2(y2 - y1, x2 - x1), nx = -Math.sin(a) * r, ny = Math.cos(a) * r;
    function P(x, y) { return x.toFixed(2) + " " + y.toFixed(2); }
    return "M" + P(x1 + nx, y1 + ny) + "L" + P(x2 + nx, y2 + ny) + "A" + r + " " + r + " 0 0 0 " + P(x2 - nx, y2 - ny) +
      "L" + P(x1 - nx, y1 - ny) + "A" + r + " " + r + " 0 0 0 " + P(x1 + nx, y1 + ny) + "Z";
  }
  function circle(cx, cy, r) { return "M" + (cx - r) + " " + cy + "a" + r + " " + r + " 0 1 0 " + 2 * r + " 0a" + r + " " + r + " 0 1 0 " + -2 * r + " 0Z"; }
  function fan(cx, cy, len, r, degs) {
    return degs.map(function (d) { var a = d * Math.PI / 180; return capsule(cx, cy, cx + Math.cos(a) * len, cy + Math.sin(a) * len, r); }).join("");
  }
  function rrect(x1, y1, x2, y2, r) {                            // a rounded rectangle (the palm: a soft mitten)
    return "M" + (x1 + r) + " " + y1 + "H" + (x2 - r) + "A" + r + " " + r + " 0 0 1 " + x2 + " " + (y1 + r) + "V" + (y2 - r) +
      "A" + r + " " + r + " 0 0 1 " + (x2 - r) + " " + y2 + "H" + (x1 + r) + "A" + r + " " + r + " 0 0 1 " + x1 + " " + (y2 - r) +
      "V" + (y1 + r) + "A" + r + " " + r + " 0 0 1 " + (x1 + r) + " " + y1 + "Z";
  }
  // Each glove is one silhouette: an outline layer drawn behind, then the white fill on top, so where fingers meet
  // the palm there is no line at all. "c" is a few soft grey creases (knuckles, the thumb fold) for shape.
  var GLOVES = {
    rest:  { f: capsule(4.5, -4.5, 9, -8, 2.4), p: rrect(1, -5.5, 16, 6.5, 5.5), c: "M12 -2.2h2.6M12 1.6h2.6" },   // relaxed mitten
    fist:  { f: capsule(4.5, -5, 10.5, -7, 2.5) + circle(12.6, -2.4, 2.8) + circle(13, 1.4, 2.8) + circle(12.2, 5, 2.6),
             p: rrect(1, -5.5, 12.5, 7.2, 4.6), c: "M11.6 -0.5h1.4M11.6 3.3h1.2M9.6 -4.8Q8.2 -3.2 8.8 -1.2" },
    point: { f: capsule(9, -2.6, 22.5, -2.6, 2.5) + capsule(4.5, -5.2, 10, -8, 2.4) + circle(12, 1.8, 2.6) + circle(11.2, 5.2, 2.4),
             p: rrect(1, -5.2, 12, 7.2, 4.5), c: "M10.2 -0.3h1.6M9.6 3.6h1.4" },
    open:  { f: capsule(11, -4.2, 19.5, -8, 2.1) + capsule(12, -1.4, 22, -2.4, 2.2) + capsule(12, 1.6, 21, 2.4, 2.1) + capsule(11, 4.4, 17.5, 7, 1.9) +
                capsule(5, -5, 6, -12, 2.4),
             p: rrect(1, -5.5, 13, 6.8, 5), c: "M5.4 -2.6Q7.2 -1 6.6 1.4" },
    thumb: { f: capsule(4.5, -3.5, 4.5, -14, 2.6) + circle(11.6, -2.4, 2.8) + circle(12, 1.4, 2.8) + circle(11.4, 5, 2.6),
             p: rrect(1, -5.5, 12, 7.2, 4.6), c: "M10.4 -0.5h1.4M10.4 3.3h1.2" },
    palm:  { f: capsule(10, -4.6, 19.5, -5.4, 2) + capsule(10, -1.4, 21, -1.8, 2) + capsule(10, 1.8, 20.5, 1.8, 2) + capsule(10, 4.8, 18.5, 5.4, 1.9) +
                capsule(5, -5, 9.5, -10, 2.3), p: rrect(1, -6, 13, 7, 4.8), c: "M5.6 -2.8Q7.6 -0.6 6.6 2.2M10.6 -3h1.6M10.6 0.2h1.8M10.6 3.3h1.6" }
  };
  // a pose = targets for both hands: [x, y, wrist angle in degrees (0 = fingers point right, 90 = down), glove]
  // "s" is the side the gesture uses (+1 the orb's right, -1 its left); the other hand rests unless the pose says.
  function poseOf(g, side, s, t) {
    var rest = [53 * side, 30, side > 0 ? 70 : 110, "rest"], me = side === s;
    if (!g) return rest;
    var sw = Math.sin(t * 2 * Math.PI * 2.1);
    switch (g.pose) {
      case "wave": return me ? [62 * side, -50, side > 0 ? -78 + 24 * sw : -102 + 24 * sw, "open"] : rest;
      case "point": return me ? [94 * side, -16, side > 0 ? -12 : 192, "point"] : rest;
      case "up": return me ? [66 * side, -60, side > 0 ? -58 : 238, "point"] : rest;
      case "present": return me ? [88 * side, 4, side > 0 ? -8 : 188, "palm"] : rest;
      case "open": return [66 * side, 14, side > 0 ? -18 : 198, "open"];
      case "shrug": return [70 * side, -6, side > 0 ? -34 : 214, "palm"];
      case "ponder": return me ? [14 * side, 30, side > 0 ? -112 : 292, "fist"] : [10 * side, 47, side > 0 ? 165 : 15, "rest"];   // other arm folded across
      case "star": return me ? [58 * side, -40 + 6 * sw, side > 0 ? -60 : 240, "palm"] : rest;
      case "clap": var cl = 0.5 + 0.5 * Math.cos(t * 2 * Math.PI * 2.4);                     // palms meet in front, again and again
        return [side * (9 + 13 * cl), 22, side > 0 ? 196 : -16, "palm"];
      case "thumbs": return me ? [64 * side, 2 - 3 * Math.max(0, Math.sin(t * 6)), side > 0 ? 0 : 180, "thumb"] : rest;
      case "cheer": return [60 * side, -48 + 5 * Math.sin(t * 2 * Math.PI * 3 + side), side > 0 ? -72 : -108, "open"];
      case "tap": return me ? [38 * side, 44 - 4 * Math.max(0, Math.sin(t * 2 * Math.PI * 1.8)), side > 0 ? 105 : 75, "point"] : rest;   // tapping the desk
      case "think": return me ? [16 * side, 30, side > 0 ? -128 : -52, "point"] : rest;     // a finger to the chin
      case "gasp": return [44 * side, 30, side > 0 ? -96 : -84, "open"];                    // hands to cheeks
    }
    return rest;
  }
  function spring(o, k, target, dt) {                             // a damped spring towards target (k = stiffness)
    var c = 2 * Math.sqrt(k) * 0.72;
    o.v += (k * (target - o.p) - c * o.v) * dt; o.p += o.v * dt;
  }
  function angDiff(a, b) { var d = (a - b) % 360; return d > 180 ? d - 360 : d < -180 ? d + 360 : d; }
  function armsFrame(el, svg, key, st, now, lift, on, amp, th) {
    var q = el._arms || (el._arms = { l: svg.querySelector(".al"), r: svg.querySelector(".ar") });
    if (!q.l) return;
    var g = GEST[key], dt = Math.min(0.05, (now - (st.at2 || now)) / 1000) || 0.016; st.at2 = now;
    if (g && now > g.until) { if (el._gl) { el._look = null; el._down = 0; el._gl = 0; } g = GEST[key] = null; }
    if (g && g.look != null && el.closest && el.closest(".fc.pod")) { el._look = g.look; el._down = g.down || 0; el._gl = 1; }
    var s = g ? (g.dir || 1) : 1, t = (now - (g ? g.t0 : 0)) / 1000;
    var arms = st.arms || (st.arms = { l: null, r: null }), changed = false;
    ["l", "r"].forEach(function (k) {
      var side = k === "r" ? 1 : -1, tg = poseOf(g, side, s, t);
      var h = arms[k] || (arms[k] = { x: { p: tg[0], v: 0 }, y: { p: tg[1], v: 0 }, a: { p: tg[2], v: 0 } });
      var ty = tg[1];
      if (on && (!g || g.pose === "open" || g.pose === "present" || g.pose === "shrug") && (side === s || !g || g.pose !== "present"))
        ty += -Math.max(0, Math.sin(th)) * 6 * amp;              // beat gestures in time with the voice
      if (!on && !g) ty += Math.sin(now / 1100 + side * 1.7) * 2.4;  // idle: a slow, gentle float
      ty += lift * 1.1;                                          // floating hands ride the hop (with a little lag from the spring)
      var tx = tg[0] + (on ? Math.sin(th * 0.5 + side) * 2 * amp * side : 0);
      var free = !g || g.pose === "open";                          // hands not busy with a set gesture
      var tk = h.talk || (h.talk = { until: 0, dx: 0, dy: 0, da: 0, shape: null });
      if (on && free) {
        if (now > tk.until) {                                      // a new little move: lift, reach out, turn the palm, relax
          var big = Math.random() < 0.35;
          tk.dx = (Math.random() * (big ? 16 : 8) - (big ? 2 : 3)) * side;
          tk.dy = -(Math.random() * (big ? 26 : 12)) + (g ? 0 : 0);
          tk.da = (Math.random() - 0.5) * 50;
          tk.shape = g ? null : ["open", "palm", "rest", "open", "point"][Math.floor(Math.random() * 5)];
          if (Math.random() < 0.25) { tk.dx = 0; tk.dy = 0; tk.da = 0; tk.shape = null; }   // sometimes just rest
          tk.until = now + 550 + Math.random() * 1100;
        }
        tx += tk.dx; ty += tk.dy;
        tg = tg.slice(); tg[2] += tk.da * side;
        if (tk.shape) { tg[3] = tk.shape; if (tk.dy < -6) tg[2] = side > 0 ? -20 + tk.da : 200 + tk.da; }   // raised hands face out
      } else if (tk.until) { tk.until = 0; }
      var k1 = g && g.pose === "wave" ? 140 : 70;
      spring(h.x, k1, tx, dt); spring(h.y, k1, ty, dt);
      h.a.p += angDiff(tg[2], h.a.p) * Math.min(1, dt * 9);
      h.shape = tg[3];
      // ---- two-bone IK ----
      var sx = SHOULDER[0] * side, sy = SHOULDER[1] + lift * 0.85;
      var wx = h.x.p, wy = h.y.p;
      var vx = wx - sx, vy = wy - sy, d = Math.sqrt(vx * vx + vy * vy) || 1;
      var dmin = Math.sqrt(UPPER * UPPER + FORE * FORE - 2 * UPPER * FORE * Math.cos(30 * Math.PI / 180));   // elbow flexed 150°
      var dmax = (UPPER + FORE) * 0.985;                                                                      // never locked straight
      var dc = Math.max(dmin, Math.min(dmax, d));
      var base = Math.atan2(vy, vx), cosA = (UPPER * UPPER + dc * dc - FORE * FORE) / (2 * UPPER * dc);
      var off = Math.acos(Math.max(-1, Math.min(1, cosA)));
      var e1 = [sx + UPPER * Math.cos(base + off), sy + UPPER * Math.sin(base + off)];
      var e2 = [sx + UPPER * Math.cos(base - off), sy + UPPER * Math.sin(base - off)];
      var ex = e1[1] + 0.25 * e1[0] * side > e2[1] + 0.25 * e2[0] * side ? e1 : e2;   // the lower (and outer) elbow
      if ((ex[0] - 0) * side < 30) {                                  // the upper arm would swing into the body:
        ex = ex === e1 ? e2 : e1;                                     //   take the other elbow instead
      }
      var foreAng = Math.atan2(wy - ex[1], wx - ex[0]) * 180 / Math.PI;
      var wrist = h.a.p;
      var sig = [sx, sy, ex[0], ex[1], wx, wy, wrist, h.shape].map(function (v) { return typeof v === "number" ? v.toFixed(1) : v; }).join();
      if (sig === h.sig) return;
      h.sig = sig; changed = true;
      var A = q[k], parts = A._p || (A._p = { up: A.querySelector(".up"), up2: A.querySelector(".up2"), fo: A.querySelector(".fo"), fo2: A.querySelector(".fo2"),
        sh: A.querySelector(".sh"), elb: A.querySelector(".elb"), hand: A.querySelector(".hand"), glove: A.querySelector(".gf"), outline: A.querySelector(".go"), crease: A.querySelector(".gc") });
      // the upper arm bulges a little at the middle (a bicep), the forearm tapers to the wrist
      var mx = (sx + ex[0]) / 2, my = (sy + ex[1]) / 2, nx = -(ex[1] - sy) / UPPER, ny = (ex[0] - sx) / UPPER;
      var bend = 1.6 * side;
      parts.up.setAttribute("d", "M" + sx.toFixed(1) + " " + sy.toFixed(1) + "Q" + (mx + nx * bend).toFixed(1) + " " + (my + ny * bend).toFixed(1) + " " + ex[0].toFixed(1) + " " + ex[1].toFixed(1));
      parts.up2.setAttribute("d", "M" + (sx - nx * 2).toFixed(1) + " " + (sy - ny * 2 - 1).toFixed(1) + "L" + (ex[0] - nx * 2).toFixed(1) + " " + (ex[1] - ny * 2 - 1).toFixed(1));
      parts.fo.setAttribute("d", "M" + ex[0].toFixed(1) + " " + ex[1].toFixed(1) + "L" + wx.toFixed(1) + " " + wy.toFixed(1));
      parts.fo2.setAttribute("d", "M" + (ex[0] - 1).toFixed(1) + " " + (ex[1] - 1.6).toFixed(1) + "L" + (wx - 1).toFixed(1) + " " + (wy - 1.6).toFixed(1));
      parts.sh.setAttribute("cx", sx.toFixed(1)); parts.sh.setAttribute("cy", sy.toFixed(1));
      parts.elb.setAttribute("cx", ex[0].toFixed(1)); parts.elb.setAttribute("cy", ex[1].toFixed(1));
      if (parts.glove._shape !== h.shape) {
        var gl = GLOVES[h.shape] || GLOVES.rest;
        var bits = (gl.f + gl.p).split(/(?=M)/).map(function (d) { return '<path d="' + d + '"/>'; }).join("");
        parts.glove.innerHTML = bits; parts.outline.innerHTML = bits; parts.crease.setAttribute("d", gl.c || ""); parts.glove._shape = h.shape;
      }
      var cw = Math.cos(wrist * Math.PI / 180), flip = h.flip || side;   // keep the thumb on top, but only flip once clearly past vertical
      if (cw < -0.35) flip = -1; else if (cw > 0.35) flip = 1; h.flip = flip;
      parts.hand.setAttribute("transform", "translate(" + wx.toFixed(1) + " " + wy.toFixed(1) + ") rotate(" + wrist.toFixed(1) + ") scale(1 " + flip + ")");
    });
  }
  // Start a gesture for an anchor (from the line's "gesture", or picked here when the line has none)
  function gesture(show, scene, l) {
    var key = l.anchor, gz = l.gesture, now = performance.now();
    var secs = (l.dur || estimate({ text: l.text }) || 3) + 0.3;
    if (!gz) {                                                    // no cue: a light touch while talking
      if (Math.random() < 0.45) return;
      gz = { pose: /\?\s*$/.test(l.text || "") ? (Math.random() < 0.5 ? "ponder" : "think") : /!\s*$/.test(l.text || "") && Math.random() < 0.12 ? "thumbs" : "open" };
    }
    var dir = gz.dir;
    var order = lists.order || [], me = order.indexOf(key);
    if (typeof dir === "string" && dir.indexOf("to:") === 0) {    // towards another anchor at the desk
      var them = order.indexOf(dir.slice(3)); dir = them >= 0 && me >= 0 ? (them > me ? 1 : -1) : 1;
    } else if (dir === "slide" || dir == null) {
      dir = me === 0 ? -1 : 1;                                    // the left orb presents to the left, others to the right
    } else dir = dir === "left" ? -1 : 1;
    var face = { ponder: "hmm", shrug: "happy", wave: "happy", star: "keen", present: "keen", clap: "happy", thumbs: "happy", cheer: "keen",
                 tap: "calm", think: "hmm", gasp: "keen" }[gz.pose];
    GEST[key] = { pose: gz.pose, dir: dir, t0: now, until: now + secs * 1000 * (gz.pose === "wave" ? 0.8 : 1),
                  face: face, look: gz.pose === "present" || gz.pose === "point" ? dir : gz.pose === "ponder" ? 0 : null,
                  down: gz.pose === "ponder" ? -1 : 0 };
    if (gz.pose === "present" && gz.slide) {
      // the camera finds the presenter, then the slide comes in on the open side of the frame and the hand points at it
      var pod = root && root.querySelector('.fc.pod[data-a="' + key + '"] .bob');
      if (pod && closeUp(key)) {
        GEST[key].pose = "rest0"; GEST[key].look = null; root.classList.add("presenting");
        setTimeout(function () {
          var r = pod.getBoundingClientRect(), mid = (root.getBoundingClientRect().width || innerWidth) / 2;
          var side = r.left + r.width / 2 < mid ? 1 : -1;
          var gk = GEST[key]; if (!gk) return;
          gk.pose = "present"; gk.dir = side; gk.look = side; gk.t0 = performance.now();
          slideIn(show, gz.slide, side, Math.max(2, secs - 1.2));
        }, 1300);
      } else slideIn(show, gz.slide, dir, secs);
    }
  }
  var slideEl = null, slideTimer = null;
  function slideIn(show, sd, dir, secs) {
    if (!root) return;
    if (!slideEl || !slideEl.isConnected) { slideEl = el("div", "slide2"); root.appendChild(slideEl); }
    clearTimeout(slideTimer);
    var stats = (sd.stats || []).map(function (x) { return '<div class="' + (x.up ? "up" : "") + '"><b>' + esc(String(x.v)) + "</b><small>" + esc(x.k) + "</small></div>"; }).join("");
    slideEl.className = "slide2 " + (dir < 0 ? "l" : "r");
    slideEl.innerHTML = '<div class="sl"><div class="sk">' + esc(sd.kicker || "ON THE HOT LIST") + "</div>" +
      (sd.image ? '<div class="sth">' + pic(show, sd.image) + "</div>" : "") +
      '<div class="stt">' + esc(sd.title || "") + "</div>" + (sd.by ? '<div class="sby">by ' + esc(sd.by) + "</div>" : "") +
      (stats ? '<div class="sst">' + stats + "</div>" : "") + "</div>";
    fillPics(slideEl);
    void slideEl.offsetWidth; slideEl.classList.add("on"); root.classList.add("presenting");
    slideTimer = setTimeout(slideOut, Math.max(4, secs + 2.5) * 1000);
  }
  function slideOut() { clearTimeout(slideTimer); if (slideEl) slideEl.classList.remove("on"); if (root) root.classList.remove("presenting"); }

  var orbState = {};
  function orbFrame(el, key, now, level, speakingKey, lookDir) {
    var st = orbState[el._id || (el._id = "o" + Math.random())] || (orbState[el._id] = { amp: 0, face: "calm", faceUntil: 0, blinkAt: now + 1500 + Math.random() * 3000, look: 0 });
    var on = speakingKey === key || !!FAKE[key];                     // FAKE: talking with no sound (the muted bit)
    st.amp += ((on ? 1 : 0) - st.amp) * (on ? 0.18 : 0.05);         // ease in fast, out slowly, like bouncy()
    // the hop follows the voice: louder, busier speech hops faster and higher; pauses slow it right down
    var dt = Math.min(0.1, (now - (st.last || now)) / 1000); st.last = now;
    st.lv = (st.lv || 0) + (Math.min(1, level * 2.6) - (st.lv || 0)) * (level > (st.lv || 0) ? 0.35 : 0.08);
    var rate = on ? 0.7 + st.lv * 2.6 : 0.5;                          // hops per second
    st.phase = (st.phase || 0) + dt * 2 * Math.PI * rate;
    var th = st.phase;
    var a = st.amp * (0.3 + st.lv * 0.85);
    var t = 1 + Math.sin(th) * 0.125 * a, b = 1 - Math.cos(th) * 0.25 * a + 0.0;
    var lift = -(1 - Math.cos(th) * 0.25 * a) * 50 + 50 - (1 - Math.cos(th)) * 6 * a;
    var R = 50, top = -R * t, bot = R * b;
    var sil = "M-50 0A50 " + (R * t).toFixed(2) + " 0 0 1 50 0A50 " + (R * b).toFixed(2) + " 0 0 1 -50 0Z";
    var svg = el.firstChild, q = el._q || (el._q = { body: svg.querySelector(".body"), sil: svg.querySelector(".sil"), s1: svg.querySelector(".s1"),
      s2: svg.querySelector(".s2"), s3: svg.querySelector(".s3"), shd: svg.querySelector(".shd"), el: svg.querySelector(".el"), er: svg.querySelector(".er") });
    var moving = a > 0.004 || !st.drawn;
    if (moving) {                                                     // the body only changes while hopping
      st.drawn = true;
      q.body.setAttribute("transform", "translate(0 " + lift.toFixed(1) + ")");
      q.sil.setAttribute("d", sil);
      var y1 = top, y2 = -R * 0.34 * t, y3 = R * 0.34 * b;
      q.s1.setAttribute("y", y1.toFixed(1)); q.s1.setAttribute("height", (y2 - y1 + 0.5).toFixed(1));
      q.s2.setAttribute("y", y2.toFixed(1)); q.s2.setAttribute("height", (y3 - y2 + 0.5).toFixed(1));
      q.s3.setAttribute("y", y3.toFixed(1)); q.s3.setAttribute("height", (bot - y3).toFixed(1));
      var hgt = Math.max(0, 50 - (50 * b + lift));                   // how far the orb's bottom is off the ground
      q.shd.setAttribute("rx", (42 * (1 - hgt / 70)).toFixed(1));
      q.shd.setAttribute("cy", "50");
      q.shd.setAttribute("opacity", (0.3 * (1 - hgt / 45)).toFixed(2));
      if (el._p3 === undefined) {                                    // its shadow on the desk top, if it sits at the desk
        var pod = el.closest && el.closest(".fc.pod"), all = root.querySelectorAll(".fc.pod"), sh = root.querySelectorAll(".fc.pshd i");
        el._p3 = pod ? sh[[].indexOf.call(all, pod)] || null : null;
      }
      if (el._p3) {
        var squash = b > 1 ? 1 + (b - 1) * 0.6 : 1;                  // landing: a wider, darker contact shadow
        el._p3.style.transform = "scale(" + ((1 - hgt / 60) * squash).toFixed(3) + "," + (1 - hgt / 90).toFixed(3) + ")";
        el._p3.style.opacity = Math.max(0.25, 1 - hgt / 40).toFixed(2);
      }
    }
    armsFrame(el, svg, key, st, now, lift, on, a, th);
    var gz = GEST[key];
    if (gz && gz.face && now < gz.until) { st.face = gz.face; st.faceUntil = gz.until; }
    // expressions: now and then while talking, and a happy squint at the end of a line
    if (now > st.faceUntil) {
      st.face = on ? (Math.random() < 0.5 ? "calm" : ["happy", "keen", "hmm", "sly"][Math.floor(Math.random() * 4)]) : (Math.random() < 0.8 ? "calm" : "sly");
      st.faceUntil = now + 1800 + Math.random() * 2600;
    }
    if (st.wasOn && !on && Math.random() < 0.6) { st.face = "happy"; st.faceUntil = now + 1500; }
    st.wasOn = on;
    var dte = Math.min(0.05, (now - (st.at3 || now)) / 1000) || 0.016; st.at3 = now;
    var goal = FACES[st.face], ez = 1 - Math.exp(-dte * 9);          // the lids glide to a new expression (~0.3 s)
    var f = st.lid || (st.lid = goal.map(function (e) { return e.slice(); }));
    for (var ei = 0; ei < 2; ei++) for (var ej = 0; ej < 4; ej++) f[ei][ej] += (goal[ei][ej] - f[ei][ej]) * ez;
    var blink = 1;
    if (now > st.blinkAt) {                                          // an eased blink: quick to close, a touch slower to open
      var k = (now - st.blinkAt) / 190;
      blink = k < 0.4 ? Math.cos(k / 0.4 * Math.PI / 2) : k < 1 ? Math.sin((k - 0.4) / 0.6 * Math.PI / 2) : 1;
      blink = Math.max(0.04, blink);
      if (k >= 1) st.blinkAt = now + 2200 + Math.random() * 3800;
    }
    var lz = 1 - Math.exp(-dte * 7);
    st.look += (lookDir - st.look) * lz;
    st.down = (st.down || 0) + ((el._down || 0) - (st.down || 0)) * lz;
    var ex = st.look * 12.5, ey = -12 * t + st.down * 7 + (on ? -Math.sin(th) * 1.5 * a : 0), s = 30;
    function lids(e) { return [e[0] * blink, e[1] * blink, e[2] * (blink < 1 ? blink : 1), e[3] * (blink < 1 ? blink : 1)]; }
    var L = lids(f[0]), Rr = lids(f[1]);
    var sig = [ex.toFixed(2), ey.toFixed(2), L.map(function (v) { return v.toFixed(3); }).join(), Rr.map(function (v) { return v.toFixed(3); }).join()].join("|");
    if (sig === st.eyes) return;                                       // eyes unchanged: touch nothing
    st.eyes = sig;
    q.el.setAttribute("d", eyePath(ex - 20, ey, s, L[0], L[1], L[2], L[3]));
    q.er.setAttribute("d", eyePath(ex + 20, ey, s, Rr[0], Rr[1], Rr[2], Rr[3]));
  }

  function setPods(show) {
    var a = (show && show.anchors) || {}, keys = Object.keys(a).slice(0, 3);
    keys.forEach(function (k) { COLORS[k] = a[k].color || "#4d86ff"; });
    var sig = keys.map(function (k) { return a[k].name; }).join();
    if (!root || sig === podsFor) return;
    podsFor = sig;
    var pods = root.querySelectorAll(".fc.pod");
    var order = keys.length === 3 ? [keys[1], keys[0], keys[2]] : keys;    // lead anchor in the middle
    for (var i = 0; i < pods.length; i++) {
      var k = order[i];
      pods[i].setAttribute("data-a", k || "");
      pods[i].innerHTML = k ? bob(k, a[k].color || "#4d86ff") + '<div class="plate" style="--c:' + esc(a[k].color || "#e1061b") + '">' + esc(a[k].name) + "</div>" : "";
    }
  }
  // When the next bulletin really goes on air: one already scheduled, else the moment everything queued has played
  // (the newsroom times the next one to start right then), else the newsroom's own estimate.
  function nextAir() {
    var now = nowMs(), best = Infinity;
    Object.keys(episodes).forEach(function (id) { var sh = episodes[id]; if (sh._air > now + 1000 && !sh.chat && sh._air < best) best = sh._air; });
    if (isFinite(best)) return best;
    var end = live && live.air_end ? Date.parse(live.air_end) : NaN;
    if (isFinite(end) && end > now) return end;
    var est = live && live.next ? Date.parse(live.next) : NaN;
    return isFinite(est) && est > now ? est : NaN;
  }
  var speaking = null, levels = {}, countdown = false;
  setInterval(function () {
    var el = countdown && root && root.querySelector(".vwall [data-next]"); if (!el) return;
    var at = nextAir(), left = isFinite(at) ? Math.round((at - nowMs()) / 1000) : -1;
    el.textContent = left > 0 ? "Next bulletin in " + Math.floor(left / 60) + ":" + ("0" + left % 60).slice(-2) : "New bulletin coming up";
  }, 500);
  function drawWave(cv, buf, color) {                         // an oscilloscope line of the voice, in the anchor's colour
    var w = cv.clientWidth, h = cv.clientHeight; if (!w || !h) return;
    if (cv.width !== w) { cv.width = w; cv.height = h; }
    var g = cv.getContext("2d"), n = 96, step = Math.floor(buf.length / n);
    g.clearRect(0, 0, w, h); g.lineWidth = Math.max(1.5, h / 22); g.strokeStyle = color; g.shadowColor = color; g.shadowBlur = h / 6;
    g.beginPath();
    for (var i = 0; i < n; i++) {
      var v = buf[i * step] * 3.2, x = (i / (n - 1)) * w, y = h / 2 + Math.max(-1, Math.min(1, v)) * h * 0.45;
      if (i) g.lineTo(x, y); else g.moveTo(x, y);
    }
    g.stroke();
  }
  var lists = { at: -1e9, bobs: [], order: [], boxes: [] };
  (function meter(ts) {                                        // read each anchor's voice level and drive the orbs (30 fps)
    requestAnimationFrame(meter);
    if (!root || document.hidden) return;
    if (ts - (meter.last || 0) < 32) return;
    meter.last = ts;
    if (ts - lists.at > 500) {                                // look the elements up twice a second, not every frame
      lists.at = ts;
      lists.bobs = [].slice.call(root.querySelectorAll(".bob[data-bob]")).map(function (el) { return { el: el, who: el.getAttribute("data-bob"), box: !!el.closest(".box"), l3: !!el.closest(".l3") }; });
      lists.order = [].map.call(root.querySelectorAll(".fc.pod"), function (x) { return x.getAttribute("data-a"); });
      lists.boxes = [].map.call(root.querySelectorAll(".box[data-a]"), function (x) { return x.getAttribute("data-a"); });
    }
    if (mix) {
      var buf = meter.buf || (meter.buf = new Float32Array(256));
      for (var k in mix.meters) {
        mix.meters[k].getFloatTimeDomainData(buf);
        var sum = 0; for (var i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        levels[k] = Math.max(Math.min(1, Math.sqrt(sum / buf.length) * 5), (levels[k] || 0) * 0.8);
      }
    }
    for (var fk2 in FAKE) levels[fk2] = 0.18 + 0.3 * Math.abs(Math.sin(ts / 95)) * (0.55 + 0.45 * Math.sin(ts / 410));
    for (var n = 0; n < lists.bobs.length; n++) {
      var o = lists.bobs[n], list = o.box ? lists.boxes : lists.order, me = list.indexOf(o.who), them = list.indexOf(speaking);
      var look = o.el._look != null ? o.el._look : o.l3 ? 0.35 : speaking && speaking !== o.who && me >= 0 && them >= 0 ? (them > me ? 1 : -1) : 0;
      orbFrame(o.el, o.who, ts, levels[o.who] || 0, speaking, look);
    }
  })(0);

  // Slower PC? Measure the frame rate for a few seconds after Watch Live and switch to the lite look if needed.
  function checkSpeed() {
    var frames = 0, t0 = performance.now();
    (function count() {
      frames++;
      if (performance.now() - t0 < 4000) return requestAnimationFrame(count);
      if (frames / 4 < 40 && root) root.classList.add("lite");
    })();
  }

  // which shot for which segment
  var tagsShown = false;
  function stageFor(scene) {
    var t = scene.type, show = scene._show;
    setAlert(t === "breaking" || t === "special");
    setSides(show); setPods(show); countdown = t === "standby" || t === "chat";
    if ((t === "story" && scene.program) || (t === "profile" && scene.creator) || ((t === "leaderboard" || t === "trend") && scene.rows && scene.rows.length)) { wallShow(show, scene); shot("wall", false); return; }
    wallShow(show, null, t === "outro" ? "Stay with us — we're live" : t === "intro" ? scene.title : t === "standby" || t === "chat" ? "Next bulletin soon" : null);
    if (!tagsShown && started && (t === "chat" || t === "intro" || t === "outro" || t === "standby")) {
      tagsShown = true;                                       // first look at the desk: introduce the anchors, once
      setTimeout(function () {
        [].forEach.call(root.querySelectorAll(".fc.pod"), function (pod, i) {
          pod.classList.remove("reveal"); void pod.offsetWidth;
          pod.querySelector(".plate") && (pod.querySelector(".plate").style.animationDelay = (i * 0.45) + "s");
          pod.classList.add("reveal");
        });
      }, 2600);                                               // after the camera has arrived
    }
    if (t === "chat") shot("orbit", false, 34);
    else if (t === "intro" || t === "outro" || t === "standby") shot("desk", false);
    else if (t === "breaking" || t === "special") shot("wide", false);
    else if (t === "gallery") shot("tower", true);
    else shot(["crane", "left", "wide", "right"][cuts++ % 4], true);
  }

  // ---------- look ----------
  var css = "\
#kln{--red:#e1061b;--navy:#0a1630;--navy2:#13244a;--gold:#ffc400;position:fixed;inset:0;background:#020611;color:#fff;font-family:'Segoe UI','Helvetica Neue',Roboto,Arial,sans-serif;overflow:hidden;font-size:3vmin;perspective:120vmin}\
#kln *{box-sizing:border-box}\
#kln .studio{position:absolute;inset:0;transform-style:preserve-3d;overflow:hidden}\
#kln .sky{position:absolute;inset:0;background:radial-gradient(ellipse at 50% 30%,#1b3a7a 0,#0a1630 45%,#020611 80%)}\
#kln .floor{position:absolute;left:-50%;right:-50%;bottom:-30%;height:80%;transform:rotateX(78deg);transform-origin:bottom;background-image:linear-gradient(#3b6fff33 2px,transparent 2px),linear-gradient(90deg,#3b6fff33 2px,transparent 2px);background-size:8vmin 8vmin;animation:klnFloor 6s linear infinite;-webkit-mask:linear-gradient(transparent,#000 60%)}\
@keyframes klnFloor{to{background-position:0 8vmin}}\
#kln .ring{position:absolute;left:50%;top:38%;width:0;height:0;transform-style:preserve-3d;animation:klnRing 60s linear infinite}\
#kln .pic{object-fit:cover}#kln canvas.pic,#kln img.pic{position:absolute;inset:0;width:100%;height:100%;display:block;opacity:0;transition:opacity .5s}\
#kln .ring div{position:absolute;width:16vmin;height:16vmin;margin:-8vmin;overflow:hidden;background:#13244a center/cover;border:.3vmin solid #3b6fff66;border-radius:1vmin;opacity:.55;filter:saturate(1.2) brightness(.8);backface-visibility:hidden}\
@keyframes klnRing{from{transform:translateZ(-60vmin) rotateY(0)}to{transform:translateZ(-60vmin) rotateY(360deg)}}\
#kln .beam{position:absolute;top:-20%;width:30vmin;height:140%;background:linear-gradient(90deg,transparent,#5b8cff22,transparent);transform:rotate(18deg);animation:klnBeam 9s ease-in-out infinite alternate}\
#kln .beam.b2{left:60%;animation-delay:-4s;transform:rotate(-14deg)}\
@keyframes klnBeam{from{margin-left:-20vmin}to{margin-left:20vmin}}\
#kln .vignette{position:absolute;inset:0;background:radial-gradient(ellipse at center,transparent 55%,#000a)}\
#kln .stage{position:absolute;top:10vmin;bottom:27vmin;left:3vmin;right:3vmin;transform-style:preserve-3d;transition:transform .55s cubic-bezier(.6,0,.4,1),opacity .55s}\
#kln .stage.out{transform:rotateY(-80deg) translateZ(-20vmin);opacity:0}\
#kln .stage.pre{transition:none;transform:rotateY(80deg) translateZ(-20vmin);opacity:0}\
#kln .scene{position:absolute;inset:0;display:flex;align-items:center;gap:4vmin;padding:0 2vmin;transform-style:preserve-3d}\
#kln .in{animation:klnIn .8s cubic-bezier(.2,.8,.2,1) both}\
@keyframes klnIn{from{opacity:0;transform:translateY(3vmin)}}\
#kln .bug{position:absolute;top:2.5vmin;left:3vmin;display:flex;align-items:stretch;z-index:6;box-shadow:0 1vmin 3vmin #0008}\
#kln .bug .ver{position:absolute;left:0;bottom:100%;margin-bottom:.25vmin;font:700 1.35vmin/1 system-ui,sans-serif;letter-spacing:.06em;color:#8a93a6;white-space:nowrap;transition:color .6s;pointer-events:none}\
#kln .bug .ver.new{color:#33e07a;text-shadow:0 0 .8vmin #33e07a88}\
#kln .bug .k{background:var(--red);font-weight:900;font-size:3.6vmin;padding:.6vmin 1.6vmin;letter-spacing:.04em;display:flex;align-items:center}\
#kln .bug .t{background:#fff;color:var(--navy);font-weight:800;font-size:1.9vmin;padding:0 1.6vmin;display:flex;flex-direction:column;justify-content:center;line-height:1.15;letter-spacing:.08em}\
#kln .bug .t small{color:var(--red);font-size:1.6vmin}\
#kln .clockbox{position:absolute;top:2.5vmin;right:3vmin;z-index:6;display:flex;align-items:center;gap:1.2vmin;font-weight:800}\
#kln .clockbox .upd{position:absolute;right:0;top:100%;margin-top:.5vmin;font-size:1.5vmin;opacity:.75;white-space:nowrap;letter-spacing:.04em}\
#kln .mute.catch.on{background:#2b6cff;border-color:#2b6cff}\
#kln .notice{position:absolute;left:50%;top:9vmin;z-index:7;width:min(64vmin,86%);transform:translate(-50%,-2vmin);opacity:0;pointer-events:none;transition:opacity .6s,transform .6s;background:#0b1430ee;border:.25vmin solid #ffd34d;border-radius:1vmin;padding:1.6vmin 2.2vmin;box-shadow:0 1.2vmin 3vmin #000a;text-align:center}\
#kln .notice.on{opacity:1;transform:translate(-50%,0)}#kln .notice .nk{font-weight:900;letter-spacing:.14em;font-size:1.9vmin;color:#ffd34d}#kln .notice .nk i{font-style:normal;opacity:.6;letter-spacing:.04em;margin-left:.6vmin}\
#kln .notice .nt{font-size:2.2vmin;margin-top:.8vmin;line-height:1.35}#kln .notice .nc{margin-top:1vmin;font-size:1.8vmin;font-weight:800;opacity:.85}\
#kln .pill{background:var(--red);padding:.5vmin 1.4vmin;border-radius:.4vmin;font-size:2.1vmin;letter-spacing:.12em;display:flex;align-items:center;gap:.8vmin}\
#kln .pill i{width:1.2vmin;height:1.2vmin;border-radius:50%;background:#fff;animation:klnBlink 1.2s infinite}\
@keyframes klnBlink{50%{opacity:.15}}\
#kln .clock{background:#000a;padding:.5vmin 1.4vmin;border-radius:.4vmin;font-variant-numeric:tabular-nums;font-size:2.3vmin}\
#kln .l3{position:absolute;left:3vmin;right:3vmin;bottom:9.5vmin;z-index:6;display:flex;align-items:flex-end;gap:1.6vmin}\
#kln .av{flex:0 0 13vmin;height:13vmin;border-radius:50%;background:var(--navy2);border:.6vmin solid #fff;display:flex;align-items:center;justify-content:center;font-weight:900;font-size:4.6vmin;position:relative;box-shadow:0 1vmin 3vmin #0009;transition:border-color .3s}\
#kln .eq{position:absolute;bottom:-1.2vmin;display:flex;gap:.4vmin;height:3vmin;align-items:flex-end;background:#000c;padding:.4vmin .8vmin;border-radius:1vmin}\
#kln .eq b{width:.6vmin;height:20%;background:#fff;border-radius:.3vmin}\
#kln.talking .eq b{animation:klnEq .5s ease-in-out infinite alternate}\
#kln.talking .eq b:nth-child(2){animation-delay:-.2s}#kln.talking .eq b:nth-child(3){animation-delay:-.35s}#kln.talking .eq b:nth-child(4){animation-delay:-.1s}\
@keyframes klnEq{from{height:15%}to{height:100%}}\
#kln .bars{flex:1;min-width:0}\
#kln .strap{display:inline-flex;align-items:stretch;clip-path:inset(0 100% 0 0);transition:clip-path .6s cubic-bezier(.7,0,.3,1)}\
#kln .strap.on{clip-path:inset(0 0 0 0)}\
#kln .strap .name{background:var(--red);font-weight:900;font-size:2.4vmin;padding:.7vmin 1.6vmin;letter-spacing:.06em;text-transform:uppercase}\
#kln .strap .topic{background:var(--navy);font-weight:700;font-size:2.4vmin;padding:.7vmin 1.6vmin;text-transform:uppercase;letter-spacing:.04em;max-width:60vmin;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\
#kln .cap{background:#fff;color:var(--navy);font-weight:600;font-size:3vmin;line-height:1.3;padding:1.2vmin 2vmin;min-height:8vmin;border-left:1vmin solid var(--red);box-shadow:0 1vmin 3vmin #0009}\
#kln .cap span{opacity:.3;transition:opacity .12s}#kln .cap span.on{opacity:1}\
#kln .ticker{position:absolute;left:0;right:0;bottom:0;height:7.5vmin;display:flex;z-index:6;font-weight:700;font-size:2.8vmin}\
#kln .ticker .lbl{background:var(--red);display:flex;align-items:center;padding:0 2vmin;font-weight:900;letter-spacing:.06em;white-space:nowrap;position:relative;z-index:1}\
#kln .ticker .lbl:after{content:'';position:absolute;right:-2.5vmin;top:0;border-left:2.5vmin solid var(--red);border-bottom:7.5vmin solid transparent}\
#kln .ticker .track{flex:1;background:#fff;color:var(--navy);display:flex;align-items:center;overflow:hidden}\
#kln .ticker .run{white-space:nowrap;padding-left:100%;animation:klnTick 45s linear infinite}\
@keyframes klnTick{to{transform:translateX(-100%)}}\
#kln .ticker .tm{background:var(--navy);display:flex;align-items:center;padding:0 2vmin;font-variant-numeric:tabular-nums}\
#kln .kicker{display:inline-block;background:var(--red);font-weight:900;font-size:2.2vmin;letter-spacing:.16em;padding:.6vmin 1.4vmin;margin-bottom:1.6vmin}\
#kln .replay .kicker{background:#556}\
#kln h1{font-size:6.4vmin;line-height:1.02;margin:0 0 1.4vmin;font-weight:900;letter-spacing:-.01em;text-shadow:0 .5vmin 2vmin #0008}\
#kln .by{font-size:3vmin;opacity:.85;margin-bottom:2vmin}\
#kln .chips{display:flex;gap:1.6vmin}\
#kln .chip{background:#ffffff12;border-top:.5vmin solid var(--gold);padding:1vmin 2vmin;backdrop-filter:blur(4px)}\
#kln .chip b{display:block;font-size:5vmin;font-weight:900;font-variant-numeric:tabular-nums}\
#kln .hero{flex:0 0 44%;position:relative;transform-style:preserve-3d;height:100%;display:flex;align-items:center;justify-content:center}\
#kln .card{height:min(82%,34vw);aspect-ratio:1;max-width:100%;border-radius:1.4vmin;overflow:hidden;background:linear-gradient(135deg,#283c86,#45a247);box-shadow:0 3vmin 6vmin #000c,0 0 0 .4vmin #ffffff33;transform:rotateY(16deg) rotateX(4deg);animation:klnFloat 6s ease-in-out infinite alternate;display:flex;align-items:center;justify-content:center;font-size:18vmin;font-weight:900;position:relative;-webkit-box-reflect:below 1vmin linear-gradient(transparent 70%,#fff3)}\
#kln .card canvas.pic{animation:klnKen 16s ease-out both}\
@keyframes klnKen{from{transform:scale(1.18)}to{transform:scale(1)}}\
@keyframes klnFloat{from{transform:rotateY(16deg) rotateX(4deg) translateY(0)}to{transform:rotateY(8deg) rotateX(2deg) translateY(-1.5vmin)}}\
#kln .fan{position:absolute;inset:0;transform-style:preserve-3d;pointer-events:none}\
#kln .fan div{position:absolute;width:38%;aspect-ratio:1;overflow:hidden;background:#13244a center/cover;border-radius:1vmin;box-shadow:0 2vmin 4vmin #000a;opacity:.85;animation:klnFan 1s cubic-bezier(.2,.8,.2,1) both}\
@keyframes klnFan{from{opacity:0;transform:translateZ(-30vmin)}}\
#kln .center{flex-direction:column;justify-content:center;text-align:center}\
#kln .logo3d{font-size:11vmin;font-weight:900;letter-spacing:.02em;line-height:.95;animation:klnLogo 1.4s cubic-bezier(.2,.8,.2,1) both;text-shadow:0 1vmin 4vmin #3b6fff88}\
#kln .logo3d b{color:var(--red)}\
@keyframes klnLogo{from{transform:rotateY(-100deg) scale(.6);opacity:0}}\
#kln .flare{position:absolute;inset:0;background:linear-gradient(105deg,transparent 40%,#ffffff55 50%,transparent 60%);animation:klnFlare 2.2s .6s ease-in-out both;pointer-events:none}\
@keyframes klnFlare{from{transform:translateX(-100%)}to{transform:translateX(100%)}}\
#kln .headline{margin-top:3vmin;font-size:4.4vmin;font-weight:800;background:#fff;color:var(--navy);padding:1vmin 3vmin;text-transform:uppercase}\
#kln .breaking{background:repeating-linear-gradient(-55deg,#7a0010 0 4vmin,#a0001a 4vmin 8vmin);animation:klnStripes 1.2s linear infinite;margin:-10vmin -3vmin -27vmin;padding:10vmin 3vmin 27vmin}\
@keyframes klnStripes{to{background-position:9.8vmin 0}}\
#kln .bnbar{background:#fff;color:var(--red);font-size:9vmin;font-weight:900;padding:1vmin 4vmin;letter-spacing:.02em;animation:klnPulse .9s ease-in-out infinite alternate;transform:skewX(-8deg)}\
@keyframes klnPulse{to{transform:skewX(-8deg) scale(1.05)}}\
#kln .board{width:100%;display:flex;flex-direction:column;gap:1.2vmin;perspective:80vmin}\
#kln .row{display:flex;align-items:center;gap:1.6vmin;background:linear-gradient(90deg,#13244aee,#13244a88);height:8.6vmin;position:relative;overflow:hidden;transform-origin:top;animation:klnFlip .7s cubic-bezier(.2,.8,.2,1) both;border-left:.8vmin solid var(--gold)}\
@keyframes klnFlip{from{transform:rotateX(-90deg);opacity:0}}\
#kln .row .bar{position:absolute;left:0;top:0;bottom:0;background:linear-gradient(90deg,#3b6fff55,transparent);transform-origin:left;animation:klnBar 1.4s cubic-bezier(.2,.8,.2,1) both}\
@keyframes klnBar{from{transform:scaleX(0)}}\
#kln .row .n{font-weight:900;font-size:4.4vmin;width:6vmin;text-align:center;position:relative}\
#kln .row .th{width:8.6vmin;height:100%;background:#0a1630 center/cover;position:relative}\
#kln .row .t{flex:1;min-width:0;position:relative;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:700}\
#kln .row .v{font-weight:900;position:relative;font-variant-numeric:tabular-nums;padding-right:2vmin;font-size:3.6vmin}\
#kln .quote{font-size:4.6vmin;font-weight:600;line-height:1.25;max-width:88%;background:#fff;color:var(--navy);padding:3vmin 4vmin;position:relative;box-shadow:0 2vmin 5vmin #000a;transform:rotateY(-6deg)}\
#kln .quote:before{content:'\\201C';position:absolute;left:-2vmin;top:-6vmin;font-size:16vmin;color:var(--red);font-family:Georgia,serif}\
#kln .quote small{display:block;font-size:2.6vmin;color:var(--red);font-weight:800;margin-top:1.6vmin;text-transform:uppercase;letter-spacing:.08em}\
#kln .blurbg{position:absolute;inset:-10vmin;background:center/cover;filter:blur(3vmin) brightness(.45);z-index:-1;opacity:.8}\
#kln .duo{width:100%;height:100%;display:flex;flex-direction:column;gap:2vmin}\
#kln .duo .topic{align-self:center;background:var(--red);font-weight:900;padding:.8vmin 2.4vmin;letter-spacing:.1em;text-transform:uppercase;font-size:2.6vmin}\
#kln .duo .boxes{flex:1;display:flex;gap:2vmin;min-height:0}\
#kln .box{flex:1;position:relative;background:linear-gradient(160deg,#1b3a7a,#0a1630);border:.4vmin solid #ffffff22;display:flex;align-items:center;justify-content:center;overflow:hidden;transition:transform .4s,border-color .4s,filter .4s;filter:brightness(.6)}\
#kln .box.on{border-color:var(--gold);filter:none;transform:scale(1.03)}\
#kln .box .face{width:42%;aspect-ratio:1;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:9vmin;font-weight:900;border:.6vmin solid #fff;box-shadow:0 2vmin 4vmin #000a}\
#kln .box.on .face{animation:klnNod .6s ease-in-out infinite alternate}\
@keyframes klnNod{to{transform:translateY(-.8vmin) scale(1.03)}}\
#kln .box .nm{position:absolute;left:0;bottom:0;right:0;background:#000b;padding:.8vmin 1.4vmin;font-weight:800;text-transform:uppercase;font-size:2.2vmin;letter-spacing:.06em}\
#kln .box .nm i{display:inline-block;width:1.2vmin;height:1.2vmin;border-radius:50%;background:var(--red);margin-right:.8vmin;opacity:0}\
#kln .box.on .nm i{opacity:1;animation:klnBlink 1s infinite}\
#kln .duo .cmt{background:#fff;color:var(--navy);font-weight:600;font-size:2.6vmin;padding:1vmin 2vmin;border-left:1vmin solid var(--gold);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\
#kln .flow{position:relative;width:100%;height:100%;transform-style:preserve-3d}\
#kln .flow div{overflow:hidden;position:absolute;left:50%;top:50%;width:40vmin;height:40vmin;margin:-22vmin -20vmin;background:#13244a center/cover;border-radius:1.4vmin;box-shadow:0 3vmin 6vmin #000c;transition:transform .9s cubic-bezier(.4,0,.2,1),opacity .9s,filter .9s}\
#kln .flow .lbl{position:absolute;left:0;right:0;bottom:-1vmin;text-align:center;font-weight:800;font-size:3vmin;background:none;box-shadow:none;width:auto;height:auto;margin:0;top:auto}\
#kln .digest{gap:3vmin;align-items:stretch;padding-top:1vmin;padding-bottom:1vmin}#kln .kpanel{flex:1.5;background:#fff;color:#21242c;border-radius:.4vmin;display:flex;flex-direction:column;min-width:0;box-shadow:0 1vmin 3vmin #0008;font-family:Lato,'Noto Sans',Helvetica,Corbel,sans-serif}\
#kln .ktabs{display:flex;align-items:flex-end;gap:3vmin;padding:1.4vmin 2.4vmin 0;border-bottom:.15vmin solid rgba(33,36,44,.16);font-size:2.1vmin;font-weight:700;color:rgba(33,36,44,.64)}\
#kln .ktabs span{padding-bottom:1vmin;border-bottom:.45vmin solid transparent}#kln .ktabs span.on{color:#1865f2;border-color:#1865f2}\
#kln .ktabs em{margin-left:auto;font-style:normal;font-weight:400;font-size:1.8vmin;padding-bottom:1vmin}\
#kln .kscroll{flex:1;overflow:hidden;position:relative}#kln .klist{padding:0 2.4vmin}\
#kln .kitem{animation:klnIn .6s ease both}\
#kln .kpost{display:flex;gap:1.6vmin;padding:1.8vmin 0;border-bottom:.15vmin solid rgba(33,36,44,.08)}\
#kln .kreply{margin-left:6vmin;padding:1.2vmin 0}\
#kln .kav{flex:0 0 5vmin;width:5vmin;height:5vmin;border-radius:50%;border:.15vmin solid rgba(33,36,44,.16);overflow:hidden;background:#f7f8fa;display:flex;align-items:center;justify-content:center}\
#kln .kreply .kav{flex-basis:4vmin;width:4vmin;height:4vmin}\
#kln .kav img{width:80%;height:80%;object-fit:contain}#kln .kav b{color:#1865f2;font-size:2.2vmin}\
#kln .kbody{flex:1;min-width:0}\
#kln .khead{display:flex;align-items:baseline;gap:1vmin;font-size:2.1vmin}\
#kln .kname{font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:55%}\
#kln .ktime{color:rgba(33,36,44,.64)}#kln .kmore{margin-left:auto;color:#b8b9bb;font-weight:700;font-size:1.8vmin}\
#kln .ktext{font-size:2.2vmin;line-height:1.4;margin:.6vmin 0 1vmin;word-break:break-word}\
#kln .kfoot{display:flex;align-items:center;gap:1.4vmin;font-size:1.6vmin;color:rgba(33,36,44,.64)}\
#kln .klink{color:#1865f2;font-weight:700;font-size:2vmin;margin-right:auto}\
#kln .kbtn{display:inline-flex;align-items:center;gap:.4vmin}#kln .kbtn svg{width:1.9vmin;height:1.9vmin}\
#kln .kreply .kfoot .klink{display:none}#kln .kreply .kvotes{margin-left:auto}\
#kln .facts{flex:1;display:flex;flex-direction:column;gap:1.4vmin;justify-content:center;min-width:0}#kln .facts .fact{font-size:2.8vmin}#kln .facts .fact b{font-size:4.4vmin;font-weight:900}#kln .facts .tone{align-self:flex-start;background:var(--red);font-weight:800;padding:.5vmin 1.4vmin;text-transform:uppercase;font-size:2.1vmin;letter-spacing:.08em}#kln .themes{display:flex;flex-wrap:wrap;gap:.8vmin}#kln .themes span{border:.2vmin solid #ffffff55;padding:.3vmin 1.2vmin;border-radius:2vmin;font-size:2.2vmin}#kln .facts .sum{font-size:2.6vmin;font-style:italic;opacity:.9;border-left:.5vmin solid var(--gold);padding-left:1.4vmin}@media (max-aspect-ratio:5/4){#kln .digest{flex-direction:column}#kln .facts{flex:0 0 auto}}#kln .tx{position:absolute;inset:0;z-index:9;pointer-events:none;overflow:hidden}\
#kln .tx .band{position:absolute;top:-30%;bottom:-30%;width:70%;transform:skewX(-20deg) translateX(-220%);animation:klnSweep 1.15s cubic-bezier(.7,0,.3,1) both}\
#kln .tx .band.r{background:var(--red)}#kln .tx .band.w{background:#fff;animation-delay:.07s}#kln .tx .band.n{background:var(--navy);animation-delay:.14s;width:120%}\
@keyframes klnSweep{0%{transform:skewX(-20deg) translateX(-220%)}45%,55%{transform:skewX(-20deg) translateX(-10%)}100%{transform:skewX(-20deg) translateX(220%)}}\
#kln .tx .mark{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);font-size:9vmin;font-weight:900;opacity:0;animation:klnMark 1.15s ease both;letter-spacing:.04em}\
#kln .tx .mark b{color:var(--red)}\
@keyframes klnMark{40%{opacity:0;transform:translate(-50%,-50%) scale(.8)}50%{opacity:1;transform:translate(-50%,-50%) scale(1)}62%{opacity:1}75%{opacity:0;transform:translate(-50%,-50%) scale(1.15)}}\
#kln .tx.slide .panel{position:absolute;inset:0;background:var(--navy);border-left:2vmin solid var(--red);animation:klnSlide 1s cubic-bezier(.7,0,.3,1) both}\
@keyframes klnSlide{0%{transform:translateX(100%)}45%,55%{transform:translateX(0)}100%{transform:translateX(-100%)}}\
#kln .tx.slam{background:var(--red);animation:klnSlamBg 1.8s ease both;display:flex;align-items:center;justify-content:center}\
#kln .tx.slam .bnbar{animation:klnSlam 1.8s cubic-bezier(.2,.8,.2,1) both}\
@keyframes klnSlamBg{0%{opacity:0}8%{opacity:1;background:#fff}16%{background:var(--red)}80%{opacity:1}100%{opacity:0}}\
@keyframes klnSlam{0%{transform:skewX(-8deg) scale(3);opacity:0}20%{transform:skewX(-8deg) scale(1);opacity:1}}\
#kln .tune{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3vmin;background:#020611ee;cursor:pointer}\
#kln .tune button{font:inherit;font-weight:900;font-size:3.6vmin;padding:1.6vmin 5vmin;border:0;background:var(--red);color:#fff;cursor:pointer;letter-spacing:.1em}\
#kln .sky{background:linear-gradient(180deg,#0c1a36,#060d1c)}#kln .av,#kln .fan,#kln .flare,#kln .row .bar,#kln .tx .band.w{display:none}#kln .card{transform:none;animation:none;-webkit-box-reflect:none;border-radius:.4vmin;box-shadow:0 1vmin 3vmin #0008}#kln .card .pic{animation:none}#kln .logo3d{animation:klnIn .6s ease both;text-shadow:none;font-size:9vmin}#kln .cap span{opacity:1}#kln .cap{font-size:2.9vmin;min-height:0;border-left-width:.6vmin}#kln .strap .name,#kln .strap .topic{font-size:2.1vmin}#kln .bug .t{display:none}#kln .clock{display:none}#kln .chip{background:none;border-top:none;padding:0 3vmin 0 0;backdrop-filter:none}#kln .chip b{font-size:4.2vmin}#kln h1{text-shadow:none;font-size:5.6vmin}#kln .kicker{font-size:1.9vmin;background:none;color:#ff4d5e;padding:0;margin-bottom:1vmin}#kln .row{animation:klnIn .5s ease both;background:#ffffff0d;border-left:none;height:7.6vmin}#kln .breaking{background:#8c0012;animation:none}#kln .bnbar{animation:none;transform:none;font-size:7vmin}#kln .box{filter:brightness(.75);transform:none}#kln .box.on{transform:none}#kln .box.on .face{animation:none}#kln .quote{transform:none;box-shadow:none}#kln .blurbg{opacity:.35}#kln .ticker{height:6vmin;font-size:2.4vmin}#kln .ticker .lbl:after{display:none}#kln .ticker .tm{display:none}#kln .ticker .lbl:after{border-bottom-width:6vmin}#kln .l3{bottom:8vmin}#kln .stage{bottom:24vmin}@media (max-aspect-ratio:5/4){#kln .story{flex-direction:column;justify-content:center;gap:2vmin}#kln .story .hero{flex:0 0 46%;height:46%;width:60%}#kln .story .info{text-align:center}#kln .chips{justify-content:center}#kln h1{font-size:5.4vmin}#kln .stage{bottom:30vmin}}";

  var waveEl, root, stageEl, avEl, nameEl, topicEl, strapEl, capEl, runEl, ringEl;
  function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function initials(n) { return esc(String(n || "?").split(/\s+/).map(function (w) { return w[0]; }).join("").slice(0, 2).toUpperCase()); }

  function build() {
    var st = el("style"); st.textContent = css + css3d; document.head.appendChild(st); styleEl = st;
    root = el("div"); root.id = "kln"; root.className = "lite";
    var mine = root, sweep = function () {                     // a frozen copy of the show from the Fullscreen window
      [].forEach.call(document.querySelectorAll("#kln"), function (old) { if (old !== mine) old.remove(); });
    };
    sweep(); listen(document, "DOMContentLoaded", sweep); setTimeout(sweep, 0); setTimeout(sweep, 1500);   // fast look for everyone
    var studio = el("div", "studio", '<div class="sky"></div>' + studioRoom());
    root.appendChild(studio);
    root.appendChild(el("div", "bug", '<div class="k">KLN</div><div class="t">KHAN LIVE NEWS<small>HOT LIST DESK</small></div>'));
    var cb = el("div", "clockbox", '<div class="pill"><i></i><span class="livetxt">LIVE</span></div><div class="clock"></div>'); root.appendChild(cb);
    var mute = el("button", "mute", MUSIC_ON ? "♪ MUSIC ON" : "♪ MUSIC OFF"); cb.insertBefore(mute, cb.firstChild);
    var full = el("button", "mute full", "⛶ FULLSCREEN"); cb.insertBefore(full, cb.firstChild);
    full.onclick = function () {                               // the one way that works inside a Khan Academy program
      var w = window.open();
      w.document.write("<!DOCTYPE html>" + document.documentElement.outerHTML);
      w.document.close();
    };
    catchBtn = el("button", "mute catch", "⟲ CATCH UP"); cb.insertBefore(catchBtn, cb.firstChild);
    catchBtn.title = "Watch the last bulletin from the start";
    catchBtn.onclick = function () { if (catchUp.on) backToLive(); else startCatchUp(); };
    var muteAll = el("button", "mute all", ""); cb.insertBefore(muteAll, cb.firstChild);
    muteAll.onclick = function () { setMute(!MUTED); };
    listen(document, "keydown", function (ev) { if ((ev.key === "m" || ev.key === "M") && !/INPUT|TEXTAREA/.test((ev.target || {}).tagName || "")) setMute(!MUTED); });
    setTimeout(function () { setMute(MUTED); }, 0);
    mute.onclick = function () { MUSIC_ON = !MUSIC_ON; mute.textContent = MUSIC_ON ? "♪ MUSIC ON" : "♪ MUSIC OFF"; try { localStorage.setItem("klnMusic", MUSIC_ON ? "on" : "off"); } catch (e) {} music(); setBed(false); };
    root.appendChild(el("div", "sxv")); root.appendChild(el("div", "sxscan"));
    stageEl = el("div", "stage"); root.appendChild(stageEl);
    var l3 = el("div", "l3"); avEl = el("div", "av", '<span>KLN</span><div class="eq"><b></b><b></b><b></b><b></b></div>');
    var bars = el("div", "bars"); strapEl = el("div", "strap"); nameEl = el("div", "name"); topicEl = el("div", "topic");
    waveEl = el("canvas", "wave"); strapEl.appendChild(waveEl); strapEl.appendChild(nameEl); strapEl.appendChild(topicEl); capEl = el("div", "cap");
    bars.appendChild(strapEl); bars.appendChild(capEl); l3.appendChild(avEl); l3.appendChild(bars); root.appendChild(l3);
    var tk = el("div", "ticker", '<div class="lbl">HOT LIST</div>'); var track = el("div", "track");
    runEl = el("div", "run", "Connecting to the newsroom…"); track.appendChild(runEl); tk.appendChild(track);
    var tm = el("div", "tm"); tk.appendChild(tm); root.appendChild(tk);
    var tune = el("div", "tune", '<div class="logo3d">KHAN <b>LIVE</b> NEWS</div><button>▶ WATCH LIVE</button><div style="opacity:.6;font-size:2.4vmin">sound on</div>');
    tune.onclick = function () { tune.remove(); started = true; if (window.KLNVoice) window.KLNVoice.unlock(); var c = audioCtx(); if (c && c.state === "suspended") c.resume(); music(); loop(); };
    root.appendChild(tune);
    document.body.appendChild(root);
    if (inherit && inherit.started) { tune.remove(); started = true; music(); _st(loop, 0); }   // taking over: already watching
    var clock = cb.querySelector(".clock");
    setInterval(function () { var d = new Date(); clock.textContent = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); tm.textContent = d.toLocaleTimeString(); }, 1000);
  }

  // The LIVE badge tells the truth: how old is the newest data this viewer has?
  function freshness() {
    var pill = root && root.querySelector(".pill"), txt = pill && pill.querySelector(".livetxt");
    if (!txt) return;
    var age = lastUpdated ? (nowMs() - Date.parse(lastUpdated)) / 1000 : 1e9;
    var upd = root.querySelector(".clockbox .upd");
    if (!upd) { upd = el("div", "upd", ""); root.querySelector(".clockbox").appendChild(upd); }
    upd.textContent = age >= 150 && age < 1e8 ? "Hot List updated " + Math.round(age / 60) + "m ago" : "";
    if (catchUp.on) { txt.textContent = "CATCH UP"; pill.style.background = "#2b6cff"; pill.title = "watching the last bulletin from the start"; }
    else if (age < 900) { txt.textContent = "LIVE"; pill.style.background = ""; pill.title = "Hot List updated " + Math.round(age) + "s ago"; }
    else { txt.textContent = lastUpdated ? "OFF AIR" : "CONNECTING"; pill.style.background = "#555"; }
  }
  setInterval(freshness, 5000);

  // Catch up: the last bulletin that already aired, from the top. "Back to live" (or the end of it) returns to the
  // live point, mid-scene if need be.
  var catchBtn = null, styleEl = null;
  function startCatchUp() {
    var now = nowMs(), shows = Object.keys(episodes).map(function (k) { return episodes[k]; })
      .filter(function (sh) { return sh._air && sh._air < now; }).sort(function (a, b) { return a._air - b._air; });
    var pick = shows.filter(function (sh) { return !sh.chat; }).pop() || shows.pop();
    if (!pick || !started) return;
    catchUp.queue = pick.scenes.map(function (sc) {
      var o = tag(sc, pick); o._catch = true;
      if (sc.lines) o.lines = sc.lines.map(function (l) { var c = {}; for (var k in l) if (k !== "_waited") c[k] = l[k]; return c; });
      return o;
    });
    catchUp.on = true; catchBtn.textContent = "● BACK TO LIVE"; catchBtn.classList.add("on"); freshness();
    interrupted = true; speech.cancel();
  }
  function backToLive(ended) {
    catchUp.on = false; catchUp.queue = [];
    if (catchBtn) { catchBtn.textContent = "⟲ CATCH UP"; catchBtn.classList.remove("on"); }
    freshness();
    if (!ended) { interrupted = true; speech.cancel(); }
    var now = nowMs();                                          // whatever is on air right now comes back into play
    Object.keys(episodes).forEach(function (id) {
      var sh = episodes[id]; if (!sh._air) return;
      sh.scenes.forEach(function (sc, i) {
        var key = id + ":" + i, t0 = sh._air + (sc.at || 0) * 1000, t1 = t0 + (sc.len || 10) * 1000;
        if (t1 > now + 1500 && !timeline.some(function (x) { return x._key === key; })) {
          var o = tag(sc, sh); o._t0 = t0; o._t1 = t1; o._key = key; timeline.push(o);
        }
      });
    });
    timeline.sort(function (a, b) { return a._t0 - b._t0; });
  }
  // "Just updated" / "server restarted": the newsroom says why it's quiet, until the first bulletin airs
  var noticeEl = null;
  function noticeOn() {
    var n = live && live.notice; if (!n) return null;
    var now = nowMs(), at = Date.parse(n.at), until = n.until ? Date.parse(n.until) : NaN;
    if (!isFinite(at) || now - at > 30 * 60000) return null;                 // never stuck up for long
    if (isFinite(until) && now > until) return null;                          // the first bulletin is on
    if (current && current._t0 && !current.replay) return null;               // something from the new timeline is airing
    return n;
  }
  function drawNotice() {
    if (!root) return;
    var n = noticeOn();
    if (!n) { if (noticeEl) { noticeEl.classList.remove("on"); } return; }
    if (!noticeEl) { noticeEl = el("div", "notice", ""); root.appendChild(noticeEl); }
    var until = n.until ? Date.parse(n.until) : NaN, left = isFinite(until) ? Math.max(0, Math.round((until - nowMs()) / 1000)) : -1;
    noticeEl.innerHTML = '<div class="nk">' + (n.kind === "update" ? "⟳ JUST UPDATED" : "⟲ SERVER RESTARTED") + (n.version && n.kind === "update" ? " <i>v" + esc(n.version) + "</i>" : "") + "</div>" +
      "<div class=\"nt\">" + esc(n.text) + "</div>" +
      '<div class="nc">' + (left > 0 ? "First bulletin in " + Math.floor(left / 60) + ":" + ("0" + left % 60).slice(-2) : left === 0 ? "Starting now…" : "Usually about 4 minutes") + "</div>";
    noticeEl.classList.add("on");
  }
  setInterval(drawNotice, 1000);
  // The version above the KLN logo: grey, and green for the first five minutes after a new release
  function drawVersion() {
    var bug = root && root.querySelector(".bug"); if (!bug || !live || !live.player_n || live.player !== PLAYER_VERSION) return;
    var v = bug.querySelector(".ver"); if (!v) { v = el("div", "ver", ""); bug.appendChild(v); }
    var at = Date.parse(live.player_at), fresh = isFinite(at) && nowMs() - at < 5 * 60000;
    v.textContent = "v" + live.player_n + (fresh ? " · NEW" : "");
    v.classList.toggle("new", fresh);
  }
  setInterval(drawVersion, 5000);
  function setTicker(items) { if (items.length && runEl) runEl.textContent = items.join("     ◆     "); }
  function setWall(show) {
    if (!ringEl) return;
    var imgs = show.wall || [];
    if (!imgs.length) return;
    var n = 14, html = "";
    for (var i = 0; i < n; i++) html += '<div style="transform:rotateY(' + (i * 360 / n) + 'deg) translateZ(55vmin)">' + pic(show, imgs[i % imgs.length]) + "</div>";
    ringEl.innerHTML = html; fillPics(ringEl);
  }
  function talking(key, on) {
    speaking = on ? key : null; setBed(on); root.classList.toggle("talking", on); var b = stageEl.querySelectorAll(".box"); for (var i = 0; i < b.length; i++) b[i].classList.toggle("on", on && b[i].getAttribute("data-a") === key); }
  function setAnchor(show, key, topic) {
    var a = (show.anchors || {})[key] || { name: "Newsroom", color: "#e1061b" };
    avEl.firstChild.textContent = initials(a.name).replace(/&amp;/g, "&");
    avEl.style.setProperty("--c", a.color || "#e1061b");
    strapEl.classList.remove("on"); void strapEl.offsetWidth;
    nameEl.textContent = a.name || key; topicEl.textContent = topic || "";
    if (waveEl) { waveEl.setAttribute("data-wave", key); COLORS[key] = a.color || COLORS[key]; }
    var l3 = root.querySelector(".l3"), old = l3.querySelector(".bob");
    if (a.field) { if (old) old.remove(); }                     // the field reporter is already on screen: no double
    else if (!old || old.getAttribute("data-bob") !== key) { if (old) old.remove(); l3.insertAdjacentHTML("afterbegin", bob(key, a.color || "#e1061b")); }
    strapEl.classList.add("on");
  }

  // ---------- scenes ----------
  function card(show, scene) {
    var p = scene.program || {}, letter = esc((p.title || scene.title || "?").trim().charAt(0).toUpperCase());
    var fan = (scene.wall || []).slice(0, 3).map(function (r, i) {
      var pos = ["left:-14%;top:-6%;transform:rotateY(30deg) translateZ(-12vmin)", "right:-16%;top:4%;transform:rotateY(-24deg) translateZ(-16vmin)", "left:-6%;bottom:-8%;transform:rotateY(18deg) translateZ(-22vmin)"][i];
      return '<div style="' + pos + ";animation-delay:" + (0.2 + i * 0.15) + 's">' + pic(show, r) + "</div>";
    }).join("");
    return '<div class="hero"><div class="fan">' + fan + '</div><div class="card">' + letter + pic(show, scene.image) + "</div></div>";
  }

  function kpost(c, reply) {
    var av = c.avatar ? '<img src="' + esc(c.avatar) + '" alt="" referrerpolicy="no-referrer" onerror="this.replaceWith(Object.assign(document.createElement(\'b\'),{textContent:\'' +
      esc((c.author || "?").trim().charAt(0).toUpperCase()).replace(/'/g, "") + '\'}))">' : "<b>" + esc((c.author || "?").trim().charAt(0).toUpperCase()) + "</b>";
    var votes = c.votes || 0, reps = c.replies || 0;
    return '<div class="kpost' + (reply ? " kreply" : "") + '"><div class="kav">' + av + '</div><div class="kbody">' +
      '<div class="khead"><span class="kname">' + esc(c.author) + '</span><span class="ktime">' + esc(ago(c.date)) + '</span><span class="kmore">more ⌄</span></div>' +
      '<div class="ktext">' + esc(c.text) + "</div>" +
      '<div class="kfoot">' + (reply ? '<span class="kbtn" style="margin-left:auto">' + ICON.flag + "Flag</span>" :
        '<span class="klink">' + (reps ? reps + " comment" + (reps === 1 ? "" : "s") : "Comment") + "</span>" +
        '<span class="kvotes">(' + votes + " vote" + (votes === 1 ? "" : "s") + ')</span><span class="kbtn">' + ICON.up + 'Upvote</span><span class="kbtn">' + ICON.down +
        'Downvote</span><span class="kbtn">' + ICON.flag + "Flag</span>") + "</div></div></div>";
  }
  function codeHTML(lines) {                                   // Khan's editor look: line numbers, light syntax colours
    var rx = /(\/\/.*$)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|\b(var|let|const|function|if|else|for|while|return|new|this|true|false|null|undefined)\b|\b(\d+(?:\.\d+)?)\b/g;
    return lines.map(function (l, i) {
      var out = "", last = 0, m; rx.lastIndex = 0;
      while ((m = rx.exec(l))) {
        out += esc(l.slice(last, m.index));
        out += '<span class="' + (m[1] ? "cc" : m[2] ? "cs" : m[3] ? "ck" : "cn") + '">' + esc(m[0]) + "</span>";
        last = rx.lastIndex; if (!m[0].length) rx.lastIndex++;
      }
      out += esc(l.slice(last));
      return '<div class="tl" style="animation-delay:' + (i * 0.07).toFixed(2) + 's"><i>' + (i + 1) + "</i><code>" + (out || " ") + "</code></div>";
    }).join("");
  }
  function fieldBadge(show) {
    var fk = show.anchors ? Object.keys(show.anchors).filter(function (k) { return show.anchors[k].field; })[0] : null, fa = fk && show.anchors[fk];
    return fa ? '<div class="fieldbob">' + bob(fk, fa.color || "#ff8a00") + '</div><div class="ftag">LIVE · ' + esc(String(fa.name).split(" ")[0].toUpperCase()) + " IN THE FIELD</div>" : "";
  }

  function render(scene) {
    slideOut();                                                   // a presenter's slide never outlives its scene
    var show = scene._show, s = el("div", "scene" + (scene.replay ? " replay" : "")), p = scene.program || {}, t = scene.type;
    if (t === "intro" || t === "outro") {
      s.className += " center";                                // the studio's video wall carries the logo and headline
    } else if (t === "special") {
      s.className += " center breaking special";
      s.innerHTML = '<div class="bnbar">SPECIAL EDITION</div><div class="headline in" style="animation-delay:.3s">' + esc(scene.title) + "</div>";
    } else if (t === "breaking") {
      s.className += " center breaking";
      s.innerHTML = '<div class="bnbar">BREAKING NEWS</div><div class="headline in" style="animation-delay:.3s">' + esc(scene.title) + "</div>";
    } else if ((t === "leaderboard" || t === "trend") && (scene.rows || []).length) {
      var r0 = scene.rows[0];
      s.innerHTML = cube(scene.live ? "LIVE" : t === "trend" ? "TREND WATCH" : "THE HOT LIST", [
        cf("", esc(t === "trend" ? scene.title : scene.start > 1 ? "Also on the Hot List" : "The Hot List right now")),
        cf("#" + (scene.start || 1), esc(r0.title) + " · " + r0.votes + (r0.votes === 1 ? " vote" : " votes")),
        t === "trend" ? "" : cf("", "Ranked by how fast the votes come in")]);
      setTimeout(function () { runCube(s); }, 50);
    } else if (t === "leaderboard" || t === "trend") {
      var rows = scene.rows || [], max = Math.max.apply(null, rows.map(function (r) { return r.votes; }).concat([1]));
      s.innerHTML = '<div class="board"><div><span class="kicker in">' + (scene.live ? "LIVE · " : scene.replay ? "RECAP · " : "") + (t === "trend" ? esc(scene.title).toUpperCase() : "THE HOT LIST") + '</span></div>' + rows.map(function (r, i) {
        var d = 0.15 + i * 0.12;
        return '<div class="row" style="animation-delay:' + d + 's"><div class="bar" style="width:' + (r.votes / max * 100) + "%;animation-delay:" + (d + 0.3) + 's"></div><div class="n">' + (r.rank || i + (scene.start || 1)) +
          '</div><div class="th">' + pic(show, r.image) + '</div><div class="t">' + esc(r.title) + ' <span style="opacity:.6;font-weight:400">· ' + esc(r.author) + '</span></div><div class="v" data-n="' + r.votes + '">0</div></div>';
      }).join("") + "</div>";
      setTimeout(function () { countUp(s); }, 500);
    } else if (t === "discussion") {
      s.className += " center";
      s.innerHTML = (scene.image ? '<div class="blurbg">' + pic(show, scene.image) + "</div>" : "") +
        '<div class="kicker in">' + (scene.interview ? "KLN INTERVIEW · IN THEIR OWN WORDS" : scene.ask ? "ASK KLN · YOUR QUESTIONS" : "FROM THE COMMENTS") + '</div><div class="quote in">' + esc((scene.text || "").replace(/^.*?:\s*/, "")) + "<small>" + esc(scene.title) + "</small></div>" +
        (scene.about ? '<div class="qabout in"><div class="qa-pic">' + pic(show, scene.about.image) + '</div><div class="qa-t"><small>' + (scene.about.maybe ? "WE THINK YOU MEAN" : scene.interview ? "THE CODER BEHIND" : "ABOUT") +
          "</small><b>" + esc(scene.about.title) + "</b><span>" + (scene.about.author ? esc(scene.about.author) + " · " : "") + "#" + scene.about.rank + " · " + scene.about.votes + " votes</span></div></div>" : "");
    } else if (t === "debate") {
      var anchors = show.anchors || {}, who = [];
      (scene.lines || []).forEach(function (l) { if (who.indexOf(l.anchor) < 0) who.push(l.anchor); });
      who = who.slice(0, 2);
      s.innerHTML = (scene.image ? '<div class="blurbg">' + pic(show, scene.image) + "</div>" : "") +
        '<div class="duo"><div class="topic in">The Debate · ' + esc(scene.title) + '</div><div class="boxes">' + who.map(function (k, i) {
          var a = anchors[k] || { name: k };
          return '<div class="box in" data-a="' + esc(k) + '" style="animation-delay:' + (0.15 + i * 0.15) + 's">' + bob(k, a.color || "#4d86ff") + '<canvas class="wave" data-wave="' + esc(k) + '"></canvas><div class="bn" style="color:' + esc(a.color || "#fff") + '">' + esc(String(a.name).split(" ")[0]) + '</div><div class="nm"><i></i>' + esc(a.name) + "</div></div>";
        }).join("") + "</div>" + (scene.comment ? '<div class="cmt in">“' + esc(scene.comment.text) + "” — " + esc(scene.comment.author) + "</div>" : "") + "</div>";
    } else if (t === "profile" && scene.creator) {
      var cr = scene.creator;
      s.innerHTML = cube("CREATOR SPOTLIGHT", [cf("", esc(cr.user)), cr.best ? cf("Top program", esc(cr.best)) : "",
        cr.programs != null ? cf("On the list", cr.programs + " program" + (cr.programs === 1 ? "" : "s")) : "", cr.votes != null ? cf("Total", cr.votes + (cr.votes === 1 ? " vote" : " votes")) : ""]);
      setTimeout(function () { runCube(s); }, 50);
    } else if (t === "profile") {
      var c = scene.creator || { user: scene.user || scene.title };
      s.className += " story";
      s.innerHTML = card(show, { image: scene.image, title: c.user, wall: [] }) + '<div class="info"><div class="kicker in">CREATOR SPOTLIGHT</div><h1 class="in">' + esc(c.user) + "</h1>" +
        (c.best ? '<div class="by in">Top program: ' + esc(c.best) + "</div>" : "") +
        '<div class="chips in">' + (c.programs != null ? '<div class="chip"><b data-n="' + c.programs + '">0</b>ON THE LIST</div>' : "") +
        (c.votes != null ? '<div class="chip"><b data-n="' + c.votes + '">0</b>VOTES</div>' : "") +
        (c.points != null ? '<div class="chip"><b data-n="' + (+c.points || 0) + '">0</b>POINTS</div>' : "") + "</div>" +
        (c.bio ? '<div class="by in" style="margin-top:2vmin;font-style:italic">“' + esc(c.bio) + "”</div>" : "") + "</div>";
      setTimeout(function () { countUp(s); }, 700);
    } else if (t === "weather" && (scene.tiles || []).some(function (w) { return w.past; })) {
      // SECOND EDITION forecast: a 5-hour chart per program. Solid = the real votes over the last 5 hours; after "NOW",
      // dashed = the neural network's next 5 hours, inside a range that widens the further out it looks.
      s.className += " weather fc2";
      var err = (/~([\d.]+)/.exec(scene.note || "") || [])[1] * 1 || 0.5;
      var pages = [], tl = scene.tiles.slice(0, 18);
      for (var pg = 0; pg < tl.length; pg += 6) pages.push(tl.slice(pg, pg + 6));
      s.innerHTML = '<div class="wx"><div class="wh">HOT LIST FORECAST<small>THE LAST 5 HOURS, AND THE NEXT 5</small>' +
        (scene.note ? '<small class="wacc">' + esc(scene.note) + "</small>" : "") + "</div>" +
        (pages.length > 1 ? '<div class="fpg">' + pages.map(function (pp, k) { return "<i" + (k ? "" : ' class="on"') + ">" + (k === 0 ? "TOP" : "#" + pp[0].rank + "+") + "</i>"; }).join("") + "</div>" : "") +
        pages.map(function (page, k) { return '<div class="fgrid' + (k ? "" : " on") + '">' + page.map(function (w, i) {
          var past = w.past || [], fut = w.future || [], now = past.length ? past[past.length - 1][1] : 0;
          var band = fut.map(function (f, h) { return [f[0], f[1] - err * (h + 1) * 1.6, f[1] + err * (h + 1) * 1.6]; });
          var lo = Math.min.apply(null, past.map(function (q) { return q[1]; }).concat([now])), hi = Math.max.apply(null, past.map(function (q) { return q[1]; }).concat(band.map(function (b) { return b[2]; }), [now + 1]));
          var pad = Math.max(1, (hi - lo) * 0.12); lo = Math.max(0, lo - pad); hi += pad;
          function X(m) { return (8 + (m + 300) / 600 * 88).toFixed(1); }
          function Y(v) { return (46 - (v - lo) / (hi - lo) * 38).toFixed(1); }
          var pl = past.map(function (q) { return X(q[0]) + "," + Y(q[1]); }).join(" ");
          var fl = [X(0) + "," + Y(now)].concat(fut.map(function (q) { return X(q[0]) + "," + Y(q[1]); })).join(" ");
          var bp = [X(0) + "," + Y(now)].concat(band.map(function (b) { return X(b[0]) + "," + Y(b[2]); })).concat(band.slice().reverse().map(function (b) { return X(b[0]) + "," + Y(b[1]); })).join(" ");
          var last = fut.length ? Math.round(fut[fut.length - 1][1]) : now, up = last - now;
          var li = 0;
          function lab(q, f) { return '<b class="fhv' + (f ? " f fut" : "") + (li++ % 2 ? " lo" : "") + '" style="left:' + X(q[0]) + "%;top:" + (Y(q[1]) / 54 * 100).toFixed(1) + '%">' + Math.round(q[1]) + "</b>"; }
          var labels = (w.hours || []).map(function (q) { return lab(q, 0); }).join("") + fut.map(function (q) { return lab(q, 1); }).join("");
          var marks = (w.hours || []).map(function (q) { return '<circle class="fhm" cx="' + X(q[0]) + '" cy="' + Y(q[1]) + '" r="1.1"/>'; }).join("") +
            fut.map(function (q) { return '<circle class="fhm f fut" cx="' + X(q[0]) + '" cy="' + Y(q[1]) + '" r="1.1"/>'; }).join("") +
            [-240, -180, -120, -60, 60, 120, 180, 240].map(function (m) { return '<line class="ftick" x1="' + X(m) + '" x2="' + X(m) + '" y1="47" y2="48.6"/>'; }).join("");
          return '<div class="fcard" data-t="' + esc(w.title) + '" style="animation-delay:' + (i * 0.12).toFixed(2) + 's">' +
            '<div class="fct"><b>#' + w.rank + "</b> " + esc(w.title) + "</div>" +
            '<div class="fch"><svg viewBox="0 0 100 54" preserveAspectRatio="none">' +
            '<line class="fgl" x1="' + X(0) + '" x2="' + X(0) + '" y1="4" y2="48"/><text class="fnow" x="' + X(0) + '" y="53">NOW</text>' +
            '<text class="fax" x="8" y="53">-5h</text><text class="fax e" x="96" y="53">+5h</text>' +
            '<polygon class="fband fut" points="' + bp + '"/><polyline class="fpast" points="' + pl + '"/>' +
            '<polyline class="fline fut" points="' + fl + '"/><circle class="fdot" cx="' + X(0) + '" cy="' + Y(now) + '" r="1.8"/>' + marks + "</svg>" + labels + "</div>" +
            '<div class="fcv"><span>' + now + ' votes now</span><em class="fut">~' + last + (up > 0 ? ' <i>▲' + up + "</i>" : "") + " in 5h</em></div></div>";
        }).join("") + "</div>"; }).join("") + fieldBadge(show) + "</div>";
    } else if (t === "weather") {
      // the Hot List forecast: Scout in front of a weather map of the top programs (votes gained = temperature)
      var spots = [[6, 22], [38, 15], [68, 24], [14, 56], [46, 50], [74, 60]];
      s.className += " weather";
      s.innerHTML = '<div class="wx">' + '<div class="wmap"></div><div class="wh">HOT LIST FORECAST<small>' + esc(scene.sub || "VOTES GAINED SINCE THE LAST BULLETIN") + "</small>" +
        (scene.note ? '<small class="wacc">' + esc(scene.note) + "</small>" : "") +
        (scene.accuracy != null ? '<small class="wacc">MY CALLS: ' + Math.round(scene.accuracy * 100) + "% WITHIN 1 PLACE</small>" : "") + "</div>" +
        (scene.tiles || []).slice(0, 6).map(function (w, i) {
          var g = w.gain || 0, cls = g >= 5 ? " hot" : g > 0 ? " warm" : "", icon = g >= 5 ? "☀" : g > 0 ? "⛅" : "☁";
          var pr = w.pred, mv = pr ? w.rank - pr.rank : 0;
          var wp = pr ? '<div class="wp" style="transition-delay:' + (i * 0.18).toFixed(2) + 's"><small>NEXT HOUR</small><b>~' + pr.votes + "</b> votes<i class=\"" +
            (mv > 0 ? "up" : mv < 0 ? "dn" : "") + '">#' + pr.rank + (mv > 0 ? " ▲" + mv : mv < 0 ? " ▼" + (-mv) : " =") + "</i>" +
            (pr.top_in ? "<em>#1 " + (pr.top_in <= 1 ? "within the hour" : "in ~" + pr.top_in + "h") + "</em>" : "") + "</div>" : "";
          return '<div class="wt' + cls + '" data-t="' + esc(w.title) + '" style="left:' + spots[i][0] + "%;top:" + spots[i][1] + '%"><span class="wi">' + icon + '</span><div class="wd">' +
            (g > 0 ? "+" + g : "0") + '°</div><div class="wn">#' + w.rank + " " + esc(w.title) + "</div>" + wp + "</div>";
        }).join("") + fieldBadge(show) + "</div>";
    } else if (t === "coder") {
      // a coder's Khan Academy profile: header, statistics, badge counts, then their top projects
      var cd = scene.coder || {}, bz = scene.buzz;
      var BADGE = [["5", "#1865f2", "Challenge patches"], ["4", "#21242c", "Black hole"], ["3", "#ffb100", "Sun"], ["2", "#3b8f4f", "Earth"], ["1", "#9aa3b5", "Moon"], ["0", "#a0785a", "Meteorite"]];
      var ago = (function (j) {
        var t0 = Date.parse(j); if (!isFinite(t0)) return "";
        var y = Math.floor((Date.now() - t0) / (365.25 * 864e5));
        if (y >= 1) return y + (y === 1 ? " year ago" : " years ago");
        var m = Math.max(1, Math.floor((Date.now() - t0) / (30.4 * 864e5))); return m + (m === 1 ? " month ago" : " months ago");
      })(cd.joined);
      var stats = (ago ? "<span>Date joined</span><b>" + ago + "</b>" : "") + (cd.points ? "<span>Energy points earned</span><b>" + Number(cd.points).toLocaleString("en-US") + "</b>" : "") +
        "<span>Projects over 10 votes</span><b>" + (cd.good || 0) + "</b><span>Votes on all projects</span><b>" + Number(cd.total_votes || 0).toLocaleString("en-US") + "</b>";
      var badges = cd.badges && Object.keys(cd.badges).length ? '<div class="kbox"><h4>Badge Counts</h4><div class="kbdg">' +
        BADGE.map(function (b) { return '<div title="' + b[2] + '"><i style="background:' + b[1] + '"></i>' + (cd.badges[b[0]] || 0) + "</div>"; }).join("") + "</div></div>" : "";
      s.className += " coder";
      s.innerHTML = '<div class="kpanel coderp"><div class="ctag' + (scene.kind === "random" ? " random" : "") + '">' + (scene.kind === "random" ? "RANDOM CODER" : "CODER OF THE HOUR") + "</div>" +
        (bz ? '<div class="cbuzz">💬 ' + (bz.comments + (bz.replies || 0)) + (bz.hours > 1 ? " comments in " + bz.hours + " hours" : " comments this hour") + "</div>" : "") +
        '<div class="kscroll"><div class="kpage">' +
        '<div class="kph"><div class="kav">' + (cd.avatar ? '<img src="' + esc(cd.avatar) + '" alt="" referrerpolicy="no-referrer">' : "") + '</div><div><div class="knick">' + esc(cd.nickname) +
        '</div><div class="kuser">' + (cd.username ? "@" + esc(cd.username) : "") + (cd.bio ? " - " + esc(cd.bio) : "") + "</div></div></div>" +
        '<div class="kpb"><div class="knav"><div>Account</div><div class="on">Profile</div></div><div class="kmain">' +
        '<div class="kbox"><h4>User Statistics</h4><div class="kstat">' + stats + "</div></div>" + badges +
        '<section class="kproj"><div class="thead"><b>Projects</b><span class="tsort"><u>Top</u> &nbsp;Recent</span></div><div class="tgrid">' +
        (cd.programs || []).map(function (p) {
          return '<div class="tcard" data-t="' + esc(p.title) + '"><div class="tthumb">' + pic(show, p.url ? p.url.replace(/\/$/, "") + "/latest.png" : "") + '</div><div class="ttitle">' + esc(p.title) +
            '</div><div class="tby">' + esc(cd.nickname) + '</div><div class="tmeta">' + p.votes + " Votes · " + (p.spinoffs || 0) + (p.spinoffs === 1 ? " Spin-Off" : " Spin-Offs") + "</div></div>";
        }).join("") + "</div></section></div></div></div></div></div>";
    } else if (t === "tour") {
      // Scout on the Hot List: drawn in the style of Khan's browse page, program page and Tips & Thanks
      var hot = scene.hot || [], pk = scene.pick || 0, ci = scene.code || {}, pr = scene.program || {};
      var glance = [(ci.total || 0) + " lines", (ci.functions || []).length + " functions"].concat(ci.uses || []).map(function (w) { return "<span>" + esc(w) + "</span>"; }).join("") +
        ((ci.functions || []).length ? '<div class="tfns">' + ci.functions.slice(0, 8).map(function (f) { return "<code>" + esc(f) + "()</code>"; }).join("") + "</div>" : "");
      s.className += " tour";
      s.innerHTML = '<div class="kpanel tourp">' + fieldBadge(show) + '<div class="kscroll"><div class="tpage">' +
        '<section class="tlist"><div class="thead"><b>Browse projects</b><span class="tsort">Sort by: <u>Hot</u></span></div><div class="tgrid">' +
        hot.map(function (h, i) {
          return '<div class="tcard' + (i === pk ? " pick" : "") + '"><div class="tthumb">' + pic(show, h.image) + '</div><div class="ttitle">' + esc(h.title) +
            '</div><div class="tby">' + esc(h.author) + '</div><div class="tmeta">' + h.votes + " Votes · " + (h.spinoffs || 0) + " Spin-Offs</div></div>";
        }).join("") + "</div></section>" +
        '<section class="tprog"><div class="thead"><b>' + esc(pr.title) + '</b><span class="tby">by ' + esc(pr.author) + "</span></div>" +
        '<div class="tide"><div class="tcode">' + codeHTML(ci.head || []) + (ci.more ? '<div class="tmore">… ' + ci.more + " more lines</div>" : "") + "</div>" +
        '<div class="tside"><div class="tcanvas">' + pic(show, scene.image) + '</div><div class="tglance"><div class="tk">CODE AT A GLANCE</div><div class="tchips">' + glance + "</div></div></div></div>" +
        '<div class="tmeta">' + (pr.votes || 0) + " Votes · " + (pr.spinoffs || 0) + " Spin-Offs</div></section>" +
        '<section class="tcom"><div class="ktabs"><span class="tq">Questions</span><span class="tt on">Tips &amp; Thanks</span><em>Sort by: Top Voted</em></div><div class="klist kc">' +
        ((scene.cards || []).length ? scene.cards.map(function (c) { return '<div class="kitem">' + kpost(c) + (c.reply_list || []).map(function (r) { return kpost(r, true); }).join("") + "</div>"; }).join("")
          : '<div class="kitem"><div class="ktext" style="padding:2vmin">No comments yet.</div></div>') + '</div><div class="klist kq" style="display:none">' +
        (scene.questions || []).map(function (c) { return '<div class="kitem">' + kpost(c) + (c.reply_list || []).map(function (r) { return kpost(r, true); }).join("") + "</div>"; }).join("") +
        "</div></section>" +
        "</div></div></div>";
    } else if (t === "digest") {
      // Drawn from the comment data in the style of Khan's Tips & Thanks section (not a capture of Khan's page)
      var d = scene.digest || {}, cards = d.cards || [];
      var post = kpost;
      var _unused = function (c, reply) {
        var av = c.avatar ? '<img src="' + esc(c.avatar) + '" alt="" referrerpolicy="no-referrer" onerror="this.replaceWith(Object.assign(document.createElement(\'b\'),{textContent:\'' +
          esc((c.author || "?").trim().charAt(0).toUpperCase()).replace(/'/g, "") + '\'}))">' : "<b>" + esc((c.author || "?").trim().charAt(0).toUpperCase()) + "</b>";
        var votes = c.votes || 0, reps = c.replies || 0;
        return '<div class="kpost' + (reply ? " kreply" : "") + '"><div class="kav">' + av + '</div><div class="kbody">' +
          '<div class="khead"><span class="kname">' + esc(c.author) + '</span><span class="ktime">' + esc(ago(c.date)) + '</span><span class="kmore">more ⌄</span></div>' +
          '<div class="ktext">' + esc(c.text) + "</div>" +
          '<div class="kfoot"><span class="klink">' + (reply ? "" : reps ? reps + " comment" + (reps === 1 ? "" : "s") : "Comment") + "</span>" +
          '<span class="kvotes">(' + votes + " vote" + (votes === 1 ? "" : "s") + ')</span><span class="kbtn">' + ICON.up + 'Upvote</span><span class="kbtn">' + ICON.down +
          'Downvote</span><span class="kbtn">' + ICON.flag + "Flag</span></div></div></div>";
      };
      s.className += " digest";
      var fk = scene.field && show.anchors ? Object.keys(show.anchors).filter(function (k) { return show.anchors[k].field; })[0] : null, fa = fk && show.anchors[fk];
      s.innerHTML = '<div class="kpanel">' + (fa ? fieldBadge(show) : "") + '<div class="ktabs"><span' + (scene.kind === "questions" || scene.kind === "showqa" ? ' class="on"' : "") + '>Questions</span><span' + (scene.kind === "questions" || scene.kind === "showqa" ? "" : ' class="on"') + '>Tips &amp; Thanks</span><em>Sort by: Top Voted</em></div>' +
        '<div class="kscroll"><div class="klist">' + (cards.length ? cards.slice(0, 3).map(function (c, i) {
          var rq = scene.request && i === 0 ? '<div class="mreq"><div class="mthumb">' + pic(show, scene.request.image) + '</div><div><div class="mreqk">SENT IN BY A VIEWER</div><b>' + esc(scene.request.title) +
            "</b><span>" + esc(scene.request.author) + " · " + scene.request.votes + " Votes · " + (scene.request.spinoffs || 0) + " Spin-Offs</span></div></div>" : "";
          return '<div class="kitem" style="animation-delay:' + (scene.field ? 0.2 + i * 0.15 : 0.3 + i * 3.2) + 's">' + post(c) + rq +
            (c.reply_list || []).map(function (r) { return post(r, true); }).join("") + "</div>";
        }).join("") : '<div class="kitem"><div class="ktext" style="padding:2vmin">No comments yet.</div></div>') + "</div></div></div>" +
        '<div class="facts in"><div class="kicker">' + (scene.kind === "mail" ? "VIEWER MAIL" : scene.kind === "showqa" ? "YOUR QUESTIONS" : "WHAT PEOPLE ARE SAYING") + '</div><div class="fact" style="opacity:.75">' +
        (scene.kind === "mail" || scene.kind === "showqa" ? "On Khan Live News" : esc(scene.title)) + "</div>" +

        '<div class="fact"><b>' + (d.comments || 0) + "</b> comments</div>" +
        '<div class="fact"><b>' + (d.votes || 0) + "</b> votes · <b>" + (d.replies || 0) + "</b> replies</div>" +
        (d.tone ? '<div class="tone">' + esc(d.tone) + "</div>" : "") +
        ((d.themes || []).length ? '<div class="themes">' + d.themes.map(function (w) { return "<span>" + esc(w) + "</span>"; }).join("") + "</div>" : "") +
        (scene.summary ? '<div class="sum">“' + esc(scene.summary) + "”</div>" : "") + "</div>";
      // keep the newest revealed post in view, like scrolling down the thread
      var sc = s.querySelector(".kscroll"), t0 = Date.now(), items = s.querySelectorAll(".kitem");
      var roll = setInterval(function () {
        if (!s.isConnected || scene.field) return clearInterval(roll);     // with Scout, Scout decides what's in view
        var el2 = (Date.now() - t0) / 1000, idx = Math.min(items.length - 1, Math.floor((el2 - 0.3) / 3.2));
        var last = idx >= 0 ? items[idx] : null;
        if (last) { var want = Math.max(0, last.offsetTop + last.offsetHeight - sc.clientHeight); sc.scrollTop += (want - sc.scrollTop) * 0.12; }
        if (Date.now() - t0 > 60000) clearInterval(roll);
      }, 60);
    } else if (t === "standby") {
      // the wall shows the logo and the countdown (one title only)
    } else if (t === "chat") {
      // just the desk: the camera circles the anchors while they talk
    } else if (t === "gallery") {
      s.innerHTML = '<div class="flow">' + (scene.images || []).map(function (r, i) {
        return '<div data-i="' + i + '">' + pic(show, r) + "</div>";
      }).join("") + '<div class="lbl"></div></div>';
      setTimeout(function () { coverflow(s, scene); }, 50);
    } else if (t === "story" && scene.program) {
      s.innerHTML = cube(scene.replay ? "EARLIER" : scene.around ? "AROUND THE LIST" : "TOP STORY", [
        cf("", esc(scene.title || p.title || "")), p.author ? cf("By", esc(p.author)) : "",
        p.rank ? cf("Hot List", "#" + p.rank + (p.votes != null ? " · " + p.votes + (p.votes === 1 ? " vote" : " votes") : "")) : p.votes != null ? cf("Votes", p.votes) : "",
        p.gain ? cf("Rising", "+" + p.gain + " new vote" + (p.gain === 1 ? "" : "s")) : p.spinoffs ? cf("Spin-offs", p.spinoffs) : ""]);
      setTimeout(function () { runCube(s); }, 50);
    } else {
      s.className += " story";
      s.innerHTML = card(show, scene) + '<div class="info"><div class="kicker in">' + (scene.replay ? "EARLIER" : "TOP STORY") + '</div><h1 class="in">' + esc(scene.title || p.title || "") + "</h1>" +
        (p.author ? '<div class="by in">by ' + esc(p.author) + "</div>" : "") +
        (p.votes != null ? '<div class="chips in"><div class="chip"><b data-n="' + p.votes + '">0</b>VOTES</div><div class="chip"><b data-n="' + (p.spinoffs || 0) + '">0</b>SPIN-OFFS</div></div>' : "") + "</div>";
      setTimeout(function () { countUp(s); }, 700);
    }
    return s;
  }

  function coverflow(s, scene) {
    var items = s.querySelectorAll(".flow div[data-i]"), lbl = s.querySelector(".flow .lbl"), n = items.length, cur = 0;
    if (!n) return;
    function layout() {
      for (var i = 0; i < n; i++) {
        var d = i - cur;
        items[i].style.transform = "none";
        items[i].style.opacity = d ? 0 : 1;
        items[i].style.zIndex = 10 - Math.abs(d);
      }
      lbl.textContent = (scene.captions || [])[cur] || "";
    }
    layout();
    var iv = setInterval(function () { if (!s.isConnected) return clearInterval(iv); cur = (cur + 1) % n; layout(); }, 2600);
  }

  var ICON = {
    up: '<svg viewBox="0 0 16 16"><path d="M8 3l6 9H2z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>',
    down: '<svg viewBox="0 0 16 16"><path d="M8 13L2 4h12z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>',
    flag: '<svg viewBox="0 0 16 16"><path d="M3 14V2.5h8.5l-1.5 3 1.5 3H3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>'
  };
  function ago(iso) {
    var t = Date.parse(iso || ""); if (!t) return "";
    var m = Math.max(0, Math.round((Date.now() - t) / 60000));
    if (m < 1) return "just now"; if (m < 60) return m === 1 ? "a minute ago" : m + " minutes ago";
    var h = Math.round(m / 60); if (h < 24) return h === 1 ? "an hour ago" : h + " hours ago";
    var d = Math.round(h / 24); if (d < 30) return d === 1 ? "a day ago" : d + " days ago";
    var mo = Math.round(d / 30); return mo < 12 ? (mo === 1 ? "a month ago" : mo + " months ago") : (Math.round(mo / 12) === 1 ? "a year ago" : Math.round(mo / 12) + " years ago");
  }

  function countUp(scope) {
    var els = scope.querySelectorAll("[data-n]"), t0 = performance.now();
    (function step(t) {
      var k = Math.min(1, (t - t0) / 1300);
      for (var i = 0; i < els.length; i++) els[i].textContent = Math.round(els[i].getAttribute("data-n") * (1 - Math.pow(1 - k, 3))).toLocaleString();
      if (k < 1) requestAnimationFrame(step);
    })(t0);
  }

  // ---------- news transitions ----------
  var TX = ["stinger"], txi = 0;
  function transition(kind, swap, done) {
    if (kind === "none") { swap(); done(); return; }
    sting(kind);
    if (kind === "cube") {                                   // the whole set turns like a 3D cube
      stageEl.classList.add("out");
      setTimeout(function () {
        swap(); stageEl.classList.remove("out"); stageEl.classList.add("pre"); void stageEl.offsetWidth; stageEl.classList.remove("pre");
        setTimeout(done, 600);
      }, 560);
      return;
    }
    var tx = el("div", "tx " + kind);
    if (kind === "stinger") tx.innerHTML = '<div class="band r"></div><div class="band w"></div><div class="band n"></div><div class="mark">KHAN <b>LIVE</b> NEWS</div>';
    else if (kind === "slide") tx.innerHTML = '<div class="panel"></div>';
    else tx.innerHTML = '<div class="bnbar">BREAKING NEWS</div>';
    root.appendChild(tx);
    var mid = kind === "slam" ? 600 : kind === "slide" ? 470 : 560;
    setTimeout(swap, mid);
    setTimeout(function () { tx.remove(); done(); }, kind === "slam" ? 1800 : kind === "slide" ? 1000 : 1150);
  }

  function caption(text) {
    // subtitles: only the sentence being spoken is on screen, so long read-outs never cover the picture
    var parts = [], re = /[^.!?]+[.!?]*\s*/g, m, cur = -1;
    while ((m = re.exec(text || ""))) parts.push({ at: m.index, s: m[0].trim() });
    if (!parts.length) parts.push({ at: 0, s: text || "" });
    function show(i) {
      if (i === cur) return; cur = i;
      var p = parts[i], words = p.s.split(/(\s+)/), pos = p.at, html = "";
      words.forEach(function (w) { html += w.trim() ? '<span data-at="' + pos + '">' + esc(w) + "</span>" : esc(w); pos += w.length; });
      capEl.innerHTML = html;
    }
    show(0);
    return function (at) {
      var i = 0; while (i + 1 < parts.length && parts[i + 1].at <= at) i++;
      show(i);
      var spans = capEl.querySelectorAll("span");
      for (var k = 0; k < spans.length; k++) if (+spans[k].getAttribute("data-at") <= at) spans[k].className = "on";
    };
  }


  // ---------- Scout in the field: hops from comment to comment and reads them ----------
  var scout = { x: null, y: null, hop: null, target: null, idle: null };
  function scoutEls() {
    var fb = stageEl && stageEl.querySelector(".fieldbob");
    return fb ? { fb: fb, bobEl: fb.querySelector(".bob"), panel: fb.parentNode, sc: fb.parentNode.querySelector(".kscroll") } : null;
  }
  function scoutSpot(item, dy) {                               // where to stand: on the top edge of an item, near its right side
    var e = scoutEls(); if (!e) return null;
    var W = e.panel.clientWidth, bh = e.fb.offsetHeight || 60;
    if (!item) return { x: W - e.fb.offsetWidth - 20, y: -bh + 6 };
    var r = item.getBoundingClientRect(), pr = e.panel.getBoundingClientRect();
    var y = Math.max(-bh + 6, Math.min(e.panel.clientHeight - bh, r.top - (dy || 0) - pr.top - bh + 8));
    return { x: Math.max(10, Math.min(W - e.fb.offsetWidth - 10, r.right - pr.left - e.fb.offsetWidth - 30)), y: y };
  }
  function scoutPlace(x, y, lift) { var e = scoutEls(); if (e) e.fb.style.transform = "translate(" + x.toFixed(1) + "px," + (y - (lift || 0)).toFixed(1) + "px)"; }
  function scoutHop(spot, then, glide) {                       // a CountryOrbs-style arc: up, across, a little squash on landing
    if (!spot) return;
    if (scout.x == null) { scout.x = spot.x; scout.y = spot.y; scoutPlace(spot.x, spot.y); if (then) then(); return; }
    var x0 = scout.x, y0 = scout.y, t0 = performance.now(), dist = Math.hypot(spot.x - x0, spot.y - y0), dur = glide || Math.min(750, 300 + dist * 1.2);
    var e = scoutEls(); if (e) { e.bobEl._look = spot.x > x0 ? 1 : -1; e.bobEl._down = 0; }
    cancelAnimationFrame(scout.hop);
    (function step(now) {
      var k = Math.min(1, (now - t0) / dur), ease = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      scout.x = x0 + (spot.x - x0) * ease; scout.y = y0 + (spot.y - y0) * ease;
      scoutPlace(scout.x, scout.y, Math.sin(k * Math.PI) * (glide ? 18 : Math.min(60, 25 + dist * 0.15)));
      if (k < 1) scout.hop = requestAnimationFrame(step); else if (then) then();
    })(t0);
  }
  function scoutRead(text) {                                   // hop onto the comment this line is reading, and look down at it
    var e = scoutEls(); if (!e) return;
    var items = [].slice.call(e.panel.querySelectorAll(".kitem")).filter(function (it) { return it.offsetParent !== null; }), low = (text || "").toLowerCase(), hit = null;
    items.forEach(function (it) {
      var name = (it.querySelector(".kname") || {}).textContent || "", body = (it.querySelector(".ktext") || {}).textContent || "";
      if (!hit && ((name && low.indexOf(name.toLowerCase()) >= 0) || (body.length > 12 && low.indexOf(body.toLowerCase().slice(0, 24)) >= 0))) hit = it;
    });
    items.forEach(function (it) { it.classList.toggle("reading", it === hit); });
    scout.target = hit;
    if (hit && e.sc) {                                         // bring it into view first, then hop
      var want = Math.max(0, hit.offsetTop - (scout.tour ? (e.fb.offsetHeight || 60) + 24 : 10));   // on the tour, leave room for Scout to stand on it
      if (!scout.tour) e.sc.scrollTop = want;
      else if (Math.abs(want - e.sc.scrollTop) > 4) { var dy = want - e.sc.scrollTop; smoothScroll(e.sc, want, 700); scoutHop(scoutSpot(hit, dy), function () { var e3 = scoutEls(); if (e3) { e3.bobEl._look = -0.4; e3.bobEl._down = 1; } }, 700); return; }
    }
    setTimeout(function () {
      scoutHop(scoutSpot(hit), function () { var e2 = scoutEls(); if (e2) { e2.bobEl._look = hit ? -0.4 : 0; e2.bobEl._down = hit ? 1 : 0; } });
    }, hit ? 220 : 0);
  }
  function smoothScroll(sc, to, ms, then) {
    var from = sc.scrollTop, t0 = performance.now();
    cancelAnimationFrame(sc._anim);
    (function step(now) {
      var k = Math.min(1, (now - t0) / ms), e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      sc.scrollTop = from + (to - from) * e;
      if (k < 1) sc._anim = requestAnimationFrame(step); else if (then) then();
    })(t0);
  }
  function scoutLook(down, look) { var e = scoutEls(); if (e) { e.bobEl._down = down; e.bobEl._look = look; } }
  // Scout, live at the Hot List: stands in the foreground with the list far away and blurry, then turns and runs
  // at it; the handheld camera shakes as it runs, the list rushes in and comes into focus
  function runSetup(e) {
    var sceneEl = e.panel.parentNode; if (!sceneEl || sceneEl.classList.contains("runin")) return;
    var key = e.bobEl.getAttribute("data-bob"), s1 = e.bobEl.querySelector(".s1"), col = s1 ? s1.getAttribute("fill") : "#ff8a00";
    e.panel.style.transition = "none";
    sceneEl.classList.add("runin");
    var bg = document.createElement("div"); bg.className = "fieldbg"; sceneEl.insertBefore(bg, sceneEl.firstChild);
    var r = document.createElement("div"); r.className = "runner"; r.innerHTML = bob(key, col); sceneEl.appendChild(r);
    var rb = r.querySelector(".bob"); rb._look = -0.4; rb._down = 0;
  }
  function runIn(e, then) {                                  // the same page, the same shot: Scout runs to his spot on the list
    var sceneEl = e.panel.parentNode, r = sceneEl.querySelector(".runner"), bg = sceneEl.querySelector(".fieldbg"), pan = e.panel;
    if (!r) { if (then) then(); return; }
    var rb = r.querySelector(".bob"); rb._look = 0; rb._down = 0;
    r.style.transformOrigin = "50% 100%";
    var r0 = r.getBoundingClientRect(), cx0 = r0.left + r0.width / 2, by0 = r0.bottom;
    var fbW = e.fb.offsetWidth || 60, fbH = e.fb.offsetHeight || 60;
    function target() {                                     // where Scout stands on the page: on top of the chosen card, near its right
      var card = pan.querySelector(".tcard.pick") || pan, cr = card.getBoundingClientRect();
      return { x: cr.right - fbW / 2 - 30, y: cr.top + 8 };
    }
    anim(3000, function (k) {
      var p = Math.max(0, (k - 0.1) / 0.9), ep = ease(p);
      var away = k > 0.06 && k < 0.92;                                         // back to us while he runs: no eyes
      r.classList.toggle("back", away);
      var sx = k < 0.1 ? 1 - 2 * Math.min(1, k / 0.1) : k > 0.92 ? -1 + 2 * Math.min(1, (k - 0.92) / 0.08) : -1;
      var ps = 0.4 + 0.6 * ep * ep;                                            // the real page grows to full size and sharpens
      pan.style.transformOrigin = "50% 0";
      pan.style.transform = "translate(" + (-22 * (1 - ep)).toFixed(2) + "vmin," + (10 * (1 - ep)).toFixed(2) + "vmin) scale(" + ps.toFixed(3) + ")";
      pan.style.filter = "blur(" + (0.45 * (1 - p)).toFixed(2) + "vmin) brightness(" + (0.85 + 0.15 * p).toFixed(2) + ")";
      var tg = target(), hop = p > 0 && p < 1 ? Math.abs(Math.sin(p * Math.PI * 9)) * 26 * (1 - p) : 0;
      var dx = (tg.x - cx0) * ep, dy = (tg.y - by0) * ep - hop, sc = 1 + (fbW / r0.width - 1) * ep;
      r.style.transform = "translate(" + dx.toFixed(1) + "px," + dy.toFixed(1) + "px) scale(" + (sx * sc).toFixed(3) + "," + sc.toFixed(3) + ")";
      if (bg) bg.style.opacity = (1 - ep).toFixed(2);                          // the outdoor backdrop gives way to the studio
      var shake = k > 0.08 ? (1 - p) : 0, t = k * 3000;                        // handheld, running; steadies as he arrives
      sceneEl.style.transform = "translate(" + (Math.sin(t / 47) * 1.2 * shake).toFixed(2) + "vmin," + (Math.abs(Math.sin(t / 86)) * 1.6 * shake).toFixed(2) + "vmin) rotate(" + (Math.sin(t / 140) * 0.9 * shake).toFixed(2) + "deg)";
    }, function () {
      sceneEl.classList.remove("runin"); sceneEl.style.transform = "";
      pan.style.transform = ""; pan.style.filter = ""; pan.style.transformOrigin = "";
      setTimeout(function () { pan.style.transition = ""; }, 50);
      var card = pan.querySelector(".tcard.pick"), spot = card ? scoutSpot(card) : null;    // the real Scout takes over, right where he landed
      if (spot) { scout.x = spot.x; scout.y = spot.y; scoutPlace(spot.x, spot.y); scout.target = card; }
      r.remove(); if (bg) bg.remove();
      if (then) then();
    });
  }
  function nrm(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); }
  function fcPage(s, k) {
    [].forEach.call(s.querySelectorAll(".fgrid"), function (g, i) { g.classList.toggle("on", i === k); });
    [].forEach.call(s.querySelectorAll(".fpg i"), function (g, i) { g.classList.toggle("on", i === k); });
  }
  function weatherPoint(text) {                               // Scout hops over to the region of the map being talked about
    var e = scoutEls(); if (!e) return;
    var low = nrm(text), hit = null;
    [].forEach.call(e.panel.querySelectorAll(".wt,.fcard"), function (w) {
      w.classList.remove("point");
      var tt = nrm(w.getAttribute("data-t")).slice(0, 18);
      if (!hit && tt && low.indexOf(tt) >= 0) hit = w;
    });
    if (hit && hit.parentNode && !hit.parentNode.classList.contains("on") && hit.closest(".fc2")) {   // named on another page: turn to it
      var sc = hit.closest(".fc2"); fcPage(sc, [].indexOf.call(sc.querySelectorAll(".fgrid"), hit.parentNode));
    }
    if (hit) { hit.classList.add("point"); scout.target = hit; scoutHop(scoutSpot(hit), function () { scoutLook(1, 0); }); }
    else { scout.target = null; scoutHop(scoutSpot(null)); }
  }
  function tourPhase(phase) {                                  // list -> press a program -> its code -> down to the comments
    var e = scoutEls(); if (!e || !phase || scout.tour === phase) return;
    if (phase === "run") { scout.tour = "run"; runSetup(e); return; }
    if (scout.tour === "running") { scout.pending = phase; return; }    // still running in: do it when he arrives
    if (e.panel.parentNode.classList.contains("runin")) {               // any next step finishes the run-in first
      scout.tour = "running"; scout.pending = phase === "list" ? null : phase;
      runIn(e, function () {
        scout.tour = null; tourPhase("list");
        var p = scout.pending; scout.pending = null;
        if (p) setTimeout(function () { tourPhase(p); }, 1200);
      });
      return;
    }
    var page = e.panel, sc = e.sc, prev = scout.tour; scout.tour = phase;
    var card = page.querySelector(".tcard.pick"), prog = page.querySelector(".tprog"), com = page.querySelector(".tcom");
    if (phase === "list" && card) {
      scout.target = null; sc.scrollTop = 0;
      setTimeout(function () { card.classList.add("hover"); scoutHop(scoutSpot(card), function () { scoutLook(1, -0.3); scout.target = card; }); }, 500);
    } else if (phase === "code" && prog) {
      var go = function () {
        page.classList.add("open"); scout.target = null;           // one click: the program page replaces the Hot List
        fitCanvas(page);
        cancelAnimationFrame(sc._anim); sc.scrollTop = 0;
        var ide = page.querySelector(".tcode");
        scoutHop(scoutSpot(ide), function () { scoutLook(1, -0.5); scout.target = ide; });
      };
      if (card && prev === "list") {                            // press it: Scout squashes down on the card, the card dips
        scoutLook(1, 0); e.fb.classList.remove("press"); void e.fb.offsetWidth; e.fb.classList.add("press");
        card.classList.add("pressed"); setTimeout(function () { card.classList.remove("pressed"); }, 300);
        setTimeout(go, 500);
      } else go();
    } else if (phase === "questions" && com) {                 // click over to the Questions tab
      var tq = com.querySelector(".tq"), tt = com.querySelector(".tt"), kc = com.querySelector(".kc"), kq = com.querySelector(".kq");
      if (tq && kq && kq.children.length) {
        tt.classList.remove("on"); tq.classList.add("on"); kc.style.display = "none"; kq.style.display = "";
        var to3 = Math.max(0, Math.min(com.offsetTop - (e.fb.offsetHeight || 60) - 10, sc.scrollHeight - sc.clientHeight)), first2 = kq.querySelector(".kitem");
        scout.target = null; smoothScroll(sc, to3, 700);
        scoutHop(scoutSpot(first2, to3 - sc.scrollTop), function () { scoutLook(1, -0.4); scout.target = first2; [].forEach.call(e.panel.querySelectorAll(".kitem.reading"), function (x) { x.classList.remove("reading"); }); first2.classList.add("reading"); }, 700);
      }
    } else if (phase === "comments" && com) {
      scout.target = null;
      var to2 = Math.max(0, Math.min(com.offsetTop - (e.fb.offsetHeight || 60) - 10, sc.scrollHeight - sc.clientHeight)), first = com.querySelector(".kitem") || com;
      smoothScroll(sc, to2, 1600);
      scoutHop(scoutSpot(first, to2 - sc.scrollTop), function () { scoutLook(1, -0.4); scout.target = first; }, 1600);   // glide down with the page
    }
  }
  function fitCanvas(page) {                                   // the program's picture: no bigger than the code area on its left
    var ide = page && page.querySelector(".tcode"), cv = page && page.querySelector(".tcanvas");
    if (!ide || !cv || !ide.offsetHeight) return;
    var side = cv.parentNode.clientWidth || ide.offsetWidth, size = Math.max(40, Math.min(side, ide.offsetHeight, ide.offsetWidth));
    cv.style.width = cv.style.maxWidth = cv.style.height = cv.style.maxHeight = size + "px";
  }
  listen(window, "resize", function () { var e = root && root.querySelector(".tourp.open"); if (e) fitCanvas(e); });
  function scoutStart() {
    scout.tour = null;
    scout.x = scout.y = null; scout.target = null;
    clearInterval(scout.idle);
    setTimeout(function () { scoutHop(scoutSpot(null)); }, 60);
    var n = 0;
    scout.idle = setInterval(function () {                     // between lines: glance around the thread, keep up with scrolling
      var e = scoutEls(); if (!e) return clearInterval(scout.idle);
      n++;
      if (scout.target) { var sp = scoutSpot(scout.target); if (sp && Math.abs(sp.y - scout.y) > 4) scoutHop(sp); }
      if (speaking !== e.bobEl.getAttribute("data-bob") && n % 3 === 0) { e.bobEl._look = Math.random() < 0.5 ? -1 : 1; e.bobEl._down = Math.random() < 0.6 ? 1 : 0; }
    }, 900);
  }

  var DESK_SCENES = { chat: 1, intro: 1, outro: 1 };
  function direct(scene, l, i, prev, lines) {                    // the director: calm, few moves, follows the conversation
    var A = scene && scene._show && scene._show.anchors || {};
    if (!scene || (A[l.anchor] || {}).field || l.anchor === prev) return;
    var t = scene.type;
    if (t === "breaking" || t === "special" || t === "debate" || t === "digest" || t === "tour") return;
    if (!DESK_SCENES[t] && i === 0) return;                        // the story itself stays on its shot (the wall, the board)
    if (Date.now() - lastMove < 7000) return;                      // let a shot breathe before moving again
    var nx = lines && lines[i + 1], partner = nx && nx.anchor !== l.anchor && !(A[nx.anchor] || {}).field ? nx.anchor : (prev && !(A[prev] || {}).field ? prev : null);
    closeUp(l.anchor, partner);                                    // an exchange: keep both in frame
  }
  // ---------- secret moments: rare, scripted, and the same for everyone watching (they come inside the episode) ----------
  var fxNow = null, fxSaved = null, RATE = {}, CREEPY = {}, FAKE = {};
  var MIC_OFF = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="11.5" fill="#e1061b"/><rect x="9" y="4.5" width="6" height="10" rx="3" fill="#fff"/><path d="M6.5 11.5a5.5 5.5 0 0 0 11 0M12 17v3" stroke="#fff" stroke-width="1.8" fill="none" stroke-linecap="round"/><path d="M5 5l14 14" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/></svg>';
  var MIC_ON = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="11.5" fill="#1fab54"/><rect x="9" y="4.5" width="6" height="10" rx="3" fill="#fff"/><path d="M6.5 11.5a5.5 5.5 0 0 0 11 0M12 17v3" stroke="#fff" stroke-width="1.8" fill="none" stroke-linecap="round"/></svg>';
  function boink() {                                         // a springy little "boink" when someone comes off mute
    var m = engine(); if (!m) return;
    var c = m.c, t = c.currentTime;
    [[0, 240, 900, 0.22], [0.13, 520, 760, 0.12]].forEach(function (b) {
      var o = c.createOscillator(), g = c.createGain(); o.type = "sine";
      o.frequency.setValueAtTime(b[1], t + b[0]); o.frequency.exponentialRampToValueAtTime(b[2], t + b[0] + 0.09);
      o.frequency.exponentialRampToValueAtTime(b[2] * 0.82, t + b[0] + 0.2);
      g.gain.setValueAtTime(0.0001, t + b[0]); g.gain.exponentialRampToValueAtTime(b[3], t + b[0] + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + b[0] + 0.24);
      o.connect(g); g.connect(m.master); o.start(t + b[0]); o.stop(t + b[0] + 0.26);
    });
  }
  function fxLook(look, down, only) {
    [].forEach.call(root.querySelectorAll(".pod .bob"), function (b) { if (!only || b.getAttribute("data-bob") === only) { b._look = look; b._down = down; } });
  }
  function anim(ms, step, done) {                           // a tiny tween runner: step(0..1) every frame
    var t0 = performance.now(), stop = false;
    (function f(now) {
      if (stop) return;
      var k = Math.min(1, (now - t0) / ms); step(k);
      if (k < 1) requestAnimationFrame(f); else if (done) done();
    })(t0);
    return function () { stop = true; };
  }
  function chain(steps, done) {                             // run tweens one after another: [[ms, step], ...]
    var i = 0, cancel = null;
    (function next() { if (i >= steps.length) { if (done) done(); return; } var s = steps[i++]; cancel = anim(s[0], s[1], next); })();
    return function () { if (cancel) cancel(); i = steps.length; };
  }
  function podBob(key) { var p = root.querySelector('.pod[data-a="' + key + '"]'); return p && p.querySelector(".bob"); }
  function ease(k) { return k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2; }
  function setT(el, x, y, rot, sx, sy) {
    el.style.transformOrigin = "50% 92%";
    el.style.transform = "translate(" + x.toFixed(2) + "vmin," + y.toFixed(2) + "vmin) rotate(" + rot.toFixed(1) + "deg) scale(" + (sx || 1).toFixed(3) + "," + (sy || 1).toFixed(3) + ")";
  }
  function cutClose(key, tilt, z0, z1, secs) {               // a hard cut onto one orb, then a slow push in
    var cam = root.querySelector(".cam3"), x = podX(key); if (!cam || x == null) return;
    var side = x < 0 ? -1 : x > 0 ? 1 : -1, a = frame(x, side, z0)[0], b = frame(x, side, z1)[1];
    clearTimeout(shotTimer); shotNow = "fx"; lastMove = Date.now();
    var from = "rotateZ(" + tilt + "deg) " + a, to = "rotateZ(" + (tilt * 1.35) + "deg) " + b;
    cam.style.transition = "none"; cam.style.transform = from; faceCam(from, "none"); void cam.offsetWidth;
    requestAnimationFrame(function () { var tr = "transform " + secs + "s cubic-bezier(.3,0,.4,1)"; cam.style.transition = tr; cam.style.transform = to; faceCam(to, tr); });
  }
  var FX = {
    you: function (l) {                                     // CUT to the orb: dutch angle, colour drains, voice drops, everyone stares at YOU
      root.classList.add("sx-you"); cutClose(l.anchor, -14, 112, 128, 7);
      fxLook(0, 0, l.anchor); RATE[l.anchor] = 0.8; CREEPY[l.anchor] = true;
      [].forEach.call(root.querySelectorAll(".pod .bob"), function (b) { if (b.getAttribute("data-bob") !== l.anchor) { b._look = podX(l.anchor) < podX(b.getAttribute("data-bob")) ? -1 : 1; b._down = 0; } });
      if (mix && mix.music) mix.music.gain.gain.setTargetAtTime(0, mix.c.currentTime, 0.4);
      return function () {
        root.classList.remove("sx-you"); fxLook(null, null); RATE = {}; CREEPY = {}; setBed(false);
        var cam = root.querySelector(".cam3"); if (cam) { cam.style.transition = "none"; void cam.offsetWidth; } shotNow = ""; shot("desk", false);
      };
    },
    glitch: function () {
      root.classList.add("sx-glitch"); sting("whoosh");
      var t = setTimeout(function () { root.classList.remove("sx-glitch"); }, 2200);
      return function () { clearTimeout(t); root.classList.remove("sx-glitch"); };
    },
    dark: function () {                                      // the lights flicker, then go out: just eyes, darting and shaking
      var on = [0, 90, 200, 330, 520], tm = on.map(function (t, i) { return setTimeout(function () { root.classList.toggle("sx-dark", i % 2 === 0); }, t); });
      tm.push(setTimeout(function () { root.classList.add("sx-dark"); }, 620));
      var dart = setInterval(function () {
        [].forEach.call(root.querySelectorAll(".pod .bob"), function (b) { b._look = Math.random() * 2 - 1; b._down = Math.random() < 0.3 ? 1 : 0; });
      }, 700);
      return function () {
        clearInterval(dart); tm.forEach(clearTimeout); fxLook(null, null);
        [0, 120, 260, 380].forEach(function (t, i) { setTimeout(function () { root.classList.toggle("sx-dark", i % 2 === 1); }, t); });
        setTimeout(function () { root.classList.remove("sx-dark"); }, 450);
      };
    },
    roll: function (l) {                                     // a real roll: speeds up, tips over the edge, bounces, then hops back up
      var el = podBob(l.anchor), x = podX(l.anchor); if (!el) return null;
      var dir = x > 0 ? 1 : -1, E = 55 - Math.abs(x) + 3, R = 7, deg = 57.3 / R, x2 = dir * (E + 9);
      var rot = 0;
      chain([
        [1100, function (k) { var d = dir * E * k * k; rot = d * deg; setT(el, d, Math.sin(k * 20) * 0.15, rot); }],
        [520, function (k) { var d = dir * (E + 9 * k); setT(el, d, 34 * k * k, rot + dir * 70 * k); }],
        [380, function (k) { setT(el, x2, 34 - 8 * 4 * k * (1 - k), rot + dir * (70 + 40 * k), 1 + 0.15 * Math.sin(k * Math.PI) * (k < 0.15 ? 1 : 0), 1); }],
        [260, function (k) { setT(el, x2, 34 - 3 * 4 * k * (1 - k), rot + dir * 110); }],
        [900, function (k) { setT(el, x2, 34, rot + dir * 110 + Math.sin(k * 12) * 6 * (1 - k)); el._look = Math.sin(k * 9); }],
        [850, function (k) { var e = ease(k); setT(el, x2 * (1 - e), 34 * (1 - e) - 30 * 4 * k * (1 - k), (rot + dir * 110) * (1 - e)); }],
        [320, function (k) { var s = Math.sin(k * Math.PI); setT(el, 0, 0, 0, 1 + 0.22 * s, 1 - 0.22 * s); }]
      ], function () { el.style.transform = ""; el._look = null; });
      return function () {};
    },
    floor: function () {                                    // wrong camera: someone left camera two pointing at the floor
      var cam = root.querySelector(".cam3"); if (!cam) return null;
      clearTimeout(shotTimer); shotNow = "floorcam";
      root.classList.add("sx-floor"); cam.style.transform = "rotateX(-85deg) translate3d(10vmin,-55vmin,30vmin) rotateZ(12deg)";
      return function () { root.classList.remove("sx-floor"); shotNow = ""; shot("desk", false); };
    },
    bomb: function (l, show) {                              // Scout peeks up from behind the desk, looks around, then hops across
      var cam = root.querySelector(".cam3"), fk = Object.keys(show.anchors || {}).filter(function (k) { return show.anchors[k].field; })[0];
      if (!cam || !fk) return null;
      shot("desk", false);
      var d = document.createElement("div"); d.className = "fc"; d.style.cssText = "width:16vmin;height:18vmin;margin:-9vmin 0 0 -8vmin";
      d.innerHTML = bob(fk, show.anchors[fk].color || "#ff8a00"); cam.appendChild(d);
      var b = d.querySelector(".bob"); b.style.setProperty("--s", "14vmin");
      var Z = -104, X0 = 62, LOW = 50, UP = 28, hop = 24, n = 6;
      function put(x, y, sx, sy) { d.style.transform = "translate3d(" + x.toFixed(1) + "vmin," + y.toFixed(1) + "vmin," + Z + "vmin)"; b.style.transformOrigin = "50% 92%"; b.style.transform = "scale(" + (sx || 1) + "," + (sy || 1) + ")"; }
      put(X0, LOW);
      var steps = [
        [700, function (k) { put(X0, LOW - (LOW - UP) * ease(k)); }],                                   // peek up
        [500, function (k) { b._look = -1; put(X0, UP); }],
        [500, function (k) { b._look = 1; put(X0, UP); }],
        [400, function (k) { b._look = 0; b._down = 0; var s = Math.sin(k * Math.PI); put(X0, UP, 1 + 0.15 * s, 1 - 0.15 * s); }]   // crouch
      ];
      for (var i = 0; i < n; i++) (function (i) {
        steps.push([430, function (k) { b._look = -1; var x = X0 - hop * (i + k); put(x, UP - 16 * 4 * k * (1 - k), k < 0.1 ? 0.9 : 1, k < 0.1 ? 1.12 : 1); }]);
        steps.push([110, function (k) { var s = Math.sin(k * Math.PI); put(X0 - hop * (i + 1), UP, 1 + 0.18 * s, 1 - 0.18 * s); }]);
      })(i);
      steps.push([500, function (k) { put(X0 - hop * n, UP + (LOW - UP) * k * k); }]);           // drop out of sight
      chain(steps, function () { d.remove(); });
      return function () {};
    },
    sneeze0: function (l) {                                  // ah... ah...: leaning back, building up
      var el = podBob(l.anchor); if (!el) return null;
      var stop = anim(1600, function (k) { var e = ease(k); setT(el, 0, -1.5 * e, -12 * e, 1 - 0.05 * e, 1 + 0.12 * e); });
      return function () { stop(); };
    },
    sneeze: function (l) {                                   // ACHOO: snaps forward, the whole studio shakes, the others jump
      var el = podBob(l.anchor); if (!el) return null;
      root.classList.remove("sx-shake"); void root.offsetWidth; root.classList.add("sx-shake");
      setTimeout(function () { root.classList.remove("sx-shake"); }, 700);
      chain([[140, function (k) { setT(el, 0, -1.5 * (1 - k), -12 + 30 * k, 1.1, 0.85); }],
             [500, function (k) { var e = ease(k); setT(el, 0, 0, 18 * (1 - e), 1 + 0.1 * (1 - e), 0.85 + 0.15 * e); }]], function () { el.style.transform = ""; });
      [].forEach.call(root.querySelectorAll(".pod .bob"), function (o) {
        if (o === el) return;
        anim(450, function (k) { setT(o, 0, -6 * 4 * k * (1 - k), 0); }, function () { o.style.transform = ""; });
      });
      return function () {};
    },
    lean: function (l) {                                     // keeps talking while slowly tipping over onto its side
      var el = podBob(l.anchor); if (!el) return null;
      var x = podX(l.anchor), dir = x > 0 ? -1 : 1, ang = 0;
      el.style.transformOrigin = dir > 0 ? "85% 92%" : "15% 92%";
      var stop = anim(4200, function (k) { ang = dir * 88 * k * k; el.style.transform = "rotate(" + ang.toFixed(1) + "deg)"; });
      return function () {
        stop();
        chain([[900, function () { el.style.transform = "rotate(" + ang.toFixed(1) + "deg)"; }],          // a beat, still sideways
               [260, function (k) { var e = ease(k); el.style.transform = "translateY(" + (-5 * Math.sin(k * Math.PI)).toFixed(2) + "vmin) rotate(" + (ang * (1 - e)).toFixed(1) + "deg)"; }],
               [180, function (k) { var s = Math.sin(k * Math.PI); el.style.transformOrigin = "50% 92%"; el.style.transform = "scale(" + (1 + 0.15 * s) + "," + (1 - 0.15 * s) + ")"; }]],
              function () { el.style.transform = ""; el.style.transformOrigin = ""; });
      };
    },
    tiny: function (l) {                                     // shrinks to a tiny orb with a tiny voice
      var key = l.fxWho || l.anchor, el = podBob(key); if (!el) return null;
      RATE[key] = 1.35;
      anim(700, function (k) { var e = ease(k), s = 1 - 0.65 * e; setT(el, 0, 0, Math.sin(k * 18) * 6 * (1 - k), s, s); });
      return function () {
        delete RATE[key];
        anim(600, function (k) { var e = ease(k), s = 0.35 + 0.65 * e + Math.sin(k * Math.PI) * 0.12; setT(el, 0, 0, 0, s, s); }, function () { el.style.transform = ""; });
      };
    },
    mute: function (l) {                                     // someone talking away on mute: a red mic badge over their head
      var key = l.fxWho || l.anchor, pod = root.querySelector('.pod[data-a="' + key + '"]'); if (!pod) return null;
      var m = document.createElement("div"); m.className = "sxmic"; m.innerHTML = MIC_OFF; pod.appendChild(m);
      FAKE[key] = 1;
      return function () {
        delete FAKE[key];
        m.innerHTML = MIC_ON; m.classList.add("on"); boink();
        setTimeout(function () { m.classList.add("gone"); }, 1300); setTimeout(function () { m.remove(); }, 1800);
      };
    },
    pant: function () {                                      // out of breath: quick little heaves
      var el = stageEl.querySelector(".fieldbob .bob"); if (!el) return null;
      var stop = anim(3200, function (k) { var s = Math.abs(Math.sin(k * Math.PI * 11)) * 0.1 * (1 - k * 0.6); el.style.transformOrigin = "50% 92%"; el.style.transform = "scale(" + (1 + s) + "," + (1 - s) + ")"; },
                      function () { el.style.transform = ""; });
      return function () { stop(); el.style.transform = ""; };
    },
    flip: function () {                                      // the whole studio turns upside down, slowly
      var st = root.querySelector(".studio"); if (st) st.style.transition = "none";
      root.classList.add("sx-flip");
      return function () { root.classList.remove("sx-flip"); if (st) setTimeout(function () { st.style.transition = ""; }, 50); };
    }
  };
  function fxSet(name, l, show) {
    if (name === fxNow) return;
    if (fxSaved) { try { fxSaved(); } catch (e) {} }
    fxSaved = null; fxNow = name || null;
    if (name && FX[name]) fxSaved = FX[name](l, show);
  }

  var splitEl = null, splitDesk = null;
  function splitOn(show, scene, desk, field, speaker) {
    if (!splitEl) { splitEl = el("div", "split"); root.appendChild(splitEl); }
    var A = show.anchors || {};
    if (splitEl._k !== desk + field) {
      splitEl._k = desk + field;
      var box = function (cls, k, tag) {
        var a = A[k] || { name: k };
        return '<div class="sbox ' + cls + '" data-a="' + esc(k) + '">' + (cls === "field" && scene.image ? '<div class="sbg">' + pic(show, scene.image) + "</div>" : "") +
          bob(k, a.color || "#4d86ff") + '<div class="tg">' + tag + '</div><div class="lab">' + esc(a.name) + "</div></div>";
      };
      splitEl.innerHTML = box("studio", desk, "STUDIO") + box("field", field, "LIVE · IN THE FIELD");
      fillPics(splitEl);
    }
    splitEl.classList.add("show");
    [].forEach.call(splitEl.querySelectorAll(".sbox"), function (b) { b.classList.toggle("on", b.getAttribute("data-a") === speaker); });
  }
  function splitOff() { if (splitEl) { splitEl.classList.remove("show"); splitEl._k = null; } }
  function splitFor(show, scene, lines, i) {                  // desk talking to the field reporter (and the answer): split screen
    var A = show.anchors || {}, l = lines[i], fk = Object.keys(A).filter(function (k) { return A[k].field; })[0];
    if (!scene || !scene.field || !fk) return splitOff();
    var isField = !!(A[l.anchor] || {}).field, pl = lines[i - 1];
    if (!isField) { splitDesk = l.anchor; return splitOn(show, scene, l.anchor, fk, l.anchor); }
    var answer = pl && !(A[pl.anchor] || {}).field && !l.phase && !/\b(writes|asks|replies):/i.test(l.text || "");
    if (answer && splitDesk) return splitOn(show, scene, splitDesk, fk, l.anchor);
    splitOff();
  }

  function catchUpTo(scene, lines, k) {                         // joining mid-scene: put the picture where it would be by now
    if (!scene || k <= 0) return;
    var before = lines.slice(0, k);
    if (scene.type === "coder") { before.forEach(function (l) { if (l.phase) coderLine(l); }); coderLine(lines[k - 1]); }
    if (scene.type === "weather" && before.some(function (l) { return l.phase === "predict"; })) {
      var wxe = root.querySelector(".scene.weather .wx"); if (wxe) wxe.classList.add("predict");
    }
    if (scene.type === "tour") {
      var e = scoutEls(); if (!e) return;
      var sceneEl = e.panel.parentNode;
      sceneEl.classList.remove("runin"); sceneEl.style.transform = "";
      [].forEach.call(sceneEl.querySelectorAll(".runner,.fieldbg"), function (x) { x.remove(); });
      e.panel.style.transform = e.panel.style.filter = "";
      var ph = "list";
      before.forEach(function (l) { if (l.phase && l.phase !== "run" && l.phase !== "answers") ph = l.phase; });
      scout.tour = null;
      if (ph !== "list") { e.panel.classList.add("open"); scout.tour = "code"; fitCanvas(e.panel); }
      tourPhase(ph);
    }
  }

  // Coder segment: scroll the profile to the projects, and light up the project being talked about
  function coderLine(l) {
    var sc = root.querySelector(".scene.coder .kscroll"); if (!sc) return;
    var proj = sc.querySelector(".kproj");
    function top(el) { return el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop; }   // position inside the page
    if (l.phase === "profile") smoothScroll(sc, 0, 700);
    if (l.phase === "projects" && proj) smoothScroll(sc, Math.max(0, Math.min(top(proj) - 10, sc.scrollHeight - sc.clientHeight)), 1400);
    var low = nrm(l.text), hit = null;
    [].forEach.call(sc.querySelectorAll(".tcard"), function (c) { var tt = nrm(c.getAttribute("data-t")).slice(0, 18); if (!hit && tt.length > 2 && low.indexOf(tt) >= 0) hit = c; });
    if (hit) {
      [].forEach.call(sc.querySelectorAll(".tcard.reading"), function (c) { c.classList.remove("reading"); });
      hit.classList.add("reading");
      var want = Math.max(0, Math.min(top(hit) - sc.clientHeight / 3, sc.scrollHeight - sc.clientHeight));
      if (Math.abs(want - sc.scrollTop) > 40 && l.phase !== "projects") smoothScroll(sc, want, 900);
    }
  }

  function speakLines(show, lines, topic, done, scene) {
    var i = 0, prev = null, synced = scene && !scene._catch && lines[0] && lines[0]._t != null;
    function gap(ms) { return synced && i < lines.length && nowMs() > lines[i]._t ? 30 : ms; }   // running late: no pause
    if (synced && scene._joining) {                              // tuning in mid-scene: start at the next line
      var t = nowMs();
      while (i < lines.length && lines[i]._t < t - 500) i++;
      if (i >= lines.length) { done(); return; }
      catchUpTo(scene, lines, i);
    }
    (function next() {
      if (interrupted || i >= lines.length) { fxSet(null); splitOff(); done(); return; }
      if (synced && !lines[i]._waited) {                         // keep to the broadcast clock
        var lag = nowMs() - lines[i]._t;
        PERF.sync.push([scene.type, i, Math.round(lag)]); if (PERF.sync.length > 80) PERF.sync.shift();
        if (lag > 4000) {                                        // fell behind (slow computer, a stall): skip ahead
          while (i < lines.length && lines[i]._t < nowMs() - 500) i++;
          if (i >= lines.length) { fxSet(null); splitOff(); done(); return; }
        } else if (lag < -600) { setTimeout(next, Math.min(-lag, 8000)); return; }   // early: wait for it
      }
      var l = lines[i++];
      if (!l._waited) splitFor(show, scene, lines, i - 1);
      fxSet(l.fx, l, show);
      if (!l.fx) direct(scene, l, i - 1, prev, lines);
      prev = l.anchor;
      setAnchor(show, l.anchor, l.handoff ? "" : topic);
      gesture(show, scene, l);
      if (scene && scene.type === "coder") coderLine(l);
      if (show.anchors && show.anchors[l.anchor] && show.anchors[l.anchor].field) {
        if (scene && scene.type === "weather") {
          if (l.phase === "predict") { var wxe = root.querySelector(".scene.weather .wx"); if (wxe) wxe.classList.add("predict"); }
          var fcs = root.querySelector(".fc2"), np = fcs ? fcs.querySelectorAll(".fgrid").length : 0;
          if (np > 1) fcPage(fcs, Math.min(np - 1, Math.floor((i - 1) / lines.length * np)));   // further down the list as the forecast goes on
          weatherPoint(l.text);
        }
        else if (scene && scene.type === "tour") {
          if (l.phase === "answers") scoutRead(l.text);
          else { tourPhase(l.phase || (i === 1 || (i > 1 && lines[i - 1].phase === "run") ? "list" : null)); if (l.phase === "comments" && i > 1 && lines[i - 2].phase === "comments") scoutRead(l.text); }
        }
        else scoutRead(l.text);
      }
      if (l.delay && !l._waited) {
        l._waited = true; setAnchor(show, l.anchor, topic); capEl.textContent = "· · ·"; i--;
        var fb = stageEl.querySelector(".fieldbob .bob"); if (fb) { fb._look = 0; fb._down = 0; }
        setTimeout(function () { if (fb) { fb._look = null; fb._down = null; } next(); }, l.delay * 1000);
        return;
      }
      if (l.silent) {
        capEl.textContent = l.text || "";
        talking(l.anchor, true); FAKE[l.anchor] = 1;
        setTimeout(function () { talking(l.anchor, false); setTimeout(next, gap(250)); }, (l.hold || 4) * 1000);
        return;
      }
      if (show.voice === "kokoro" && !l.audio) {                // no clip: show the words, never the old robot voice
        var cap = caption(l.text); talking(l.anchor, true);
        setTimeout(function () { cap((l.text || "").length); talking(l.anchor, false); setTimeout(next, gap(350)); }, estimate({ text: l.text }) * 1000);
        return;
      }
      speech.say(l.text, l.anchor, show.anchors, caption(l.text), function () { setTimeout(next, gap(350)); }, l);
    })();
  }

  function scramble() {
    var cam = root.querySelector(".cam3"); if (!cam) return;
    var d0 = SHOTS.desk[0];                                     // snap to the desk, no glide
    clearTimeout(shotTimer); shotNow = "desk"; cam.style.transition = "none"; cam.style.transform = d0; faceCam(d0, "none");
    setAlert(true);
    var pods = root.querySelectorAll(".fc.pod"), late = pods[Math.floor(Math.random() * pods.length)], el2 = late && late.querySelector(".bob");
    if (el2) {                                                  // someone wasn't in their seat: they drop in from above
      setT(el2, 0, -80, 0);
      chain([[350, function () { setT(el2, 0, -80, 0); }],
             [480, function (k) { setT(el2, 0, -80 * (1 - k * k), 0); }],
             [170, function (k) { var s = Math.sin(k * Math.PI); setT(el2, 0, 0, 0, 1 + 0.28 * s, 1 - 0.28 * s); }],
             [240, function (k) { setT(el2, 0, -6 * 4 * k * (1 - k), 0); }]], function () { el2.style.transform = ""; });
    }
    [].forEach.call(pods, function (pd) {                       // the others jump and look around
      var b = pd.querySelector(".bob"); if (!b || b === el2) return;
      b._look = Math.random() < 0.5 ? -1 : 1;
      setTimeout(function () { anim(380, function (k) { setT(b, 0, -7 * 4 * k * (1 - k), 0); }, function () { b.style.transform = ""; }); }, 820);
      setTimeout(function () { b._look = null; }, 2300);
    });
    var ps = [];                                                 // papers everywhere
    for (var i = 0; i < 16; i++) {
      var d = document.createElement("div"); d.className = "fc paper"; cam.appendChild(d);
      ps.push({ d: d, x: (Math.random() - 0.5) * 90, vx: (Math.random() - 0.5) * 30, vy: -(30 + Math.random() * 35), z: -62 + Math.random() * 26, r: Math.random() * 360, vr: (Math.random() - 0.5) * 540, f: Math.random() * 6 });
    }
    setTimeout(function () {
      root.classList.remove("sx-shake"); void root.offsetWidth; root.classList.add("sx-shake");
      setTimeout(function () { root.classList.remove("sx-shake"); }, 700);
      anim(2200, function (k) {
        var t = k * 2.2;
        ps.forEach(function (q) {
          var y = 38 + q.vy * t + 34 * t * t, x = q.x + q.vx * t + Math.sin(t * 5 + q.f) * 3;
          q.d.style.transform = "translate3d(" + x.toFixed(1) + "vmin," + Math.min(60, y).toFixed(1) + "vmin," + q.z.toFixed(1) + "vmin) rotate(" + (q.r + q.vr * t).toFixed(0) + "deg) rotateX(" + (t * 260 + q.f * 40).toFixed(0) + "deg)";
          q.d.style.opacity = k > 0.8 ? ((1 - k) / 0.2).toFixed(2) : 1;
        });
      }, function () { ps.forEach(function (q) { q.d.remove(); }); });
    }, 830);
  }

  var prevType = "";
  function play(scene, done, joining) {
    scene._joining = !!joining;
    if (joining && (scene.lines || []).some(function (l) { return l.fx; })) { done(); return; }   // a secret is all-or-nothing
    if (scene.type === "breaking" && !scene._scrambled && started && !joining) {     // a moment of panic in the studio first
      scene._scrambled = true; stageEl.innerHTML = ""; capEl.textContent = ""; splitOff();
      setSides(scene._show); setPods(scene._show); sting("slam"); setTimeout(scramble, 60);
      setTimeout(function () { play(scene, done); }, 2700);
      return;
    }
    PERF.scene = scene.type || "?";
    var show = scene._show;
    var kind = scene.type === "breaking" || scene.type === "special" ? "slam" : scene.type === "standby" && prevType === "standby" ? "none" : TX[txi++ % TX.length];
    prevType = scene.type;
    var topic = scene.type === "intro" ? "Top stories" : scene.type === "breaking" ? "Breaking news" : scene.type === "standby" ? "Live" : scene.title || "";
    transition(kind, function () {
      scout.scene = scene; splitOff();
      stageEl.innerHTML = ""; stageEl.appendChild(render(scene)); fillPics(stageEl); stageFor(scene);
      if (scene.field) { scoutStart(); if (scene.type === "tour" && !scene._joining) setTimeout(function () { tourPhase(scene.intro === "run" ? "run" : "list"); }, 200); }
      if (scene.type !== "debate") setAnchor(show, scene.anchor, topic);
      capEl.textContent = "";
    }, function () {
      interrupted = false;
      var lines = scene.lines && scene.lines.length ? scene.lines : [{ anchor: scene.anchor, text: scene.text }];   // anchors talk
      if (scene.type === "standby" || !scene.text && scene.type === "leaderboard") {
        capEl.textContent = noticeOn() ? (noticeOn().kind === "update" ? "Just updated: the first bulletin is on its way…" : "Just restarted: the first bulletin is on its way…")
          : scene.type === "standby" ? "Watching the Hot List live…" : "The Hot List, live";
        var wait = (scene.hold || 8) * 1000, t0 = Date.now();
        (function idle() {                                   // a new episode interrupts the wait
          if (Date.now() - t0 >= wait || queue.some(function (q) { return !q.replay; }) || (!catchUp.on && timeline[0] && timeline[0]._t0 - nowMs() <= 1300) || (catchUp.on && !scene._catch)) done();
          else setTimeout(idle, 400);
        })();
        return;
      }
      speakLines(show, lines, topic, function () {
        var late = scene._t0 && !catchUp.on && timeline[0] && nowMs() > timeline[0]._t0;   // the next scene is due: go
        setTimeout(done, late ? 30 : 600);
      }, scene);
    });
  }

  function filler(secs) {
    var rows = live && live.top || [];
    return tag(rows.length && Math.random() < 0.5 ? { type: "leaderboard", anchor: Object.keys(lastShow.anchors || { A: 1 })[1] || "A", title: "Live: the Hot List right now", rows: rows, text: "", live: true, hold: secs }
      : { type: "standby", anchor: "A", title: "", text: "", hold: secs, live: true }, lastShow, true);
  }
  // ---------- live updates: hand over to a newer player ----------
  var upgrade = { want: null, failed: {}, since: 0 };
  function snapshot() {                                          // everything the new player needs to carry on
    var eps = {};
    Object.keys(episodes).forEach(function (id) { try { eps[id] = JSON.parse(JSON.stringify(episodes[id], function (k, v) { return k.charAt(0) === "_" ? undefined : v; })); } catch (e) {} });
    return { actx: actx, started: started, episodes: eps, epBase: epBase, live: live, skew: skew, from: PLAYER_VERSION };
  }
  function shutdown() {                                          // stop everything this player was doing, leave the stage
    dead = true;
    try { speech.cancel(); } catch (e) {}
    try { if (mix) { mix.vol.disconnect(); if (mix.music) clearInterval(mix.music.iv); } } catch (e) {}
    try { if (root) root.remove(); if (styleEl) styleEl.remove(); if (perfEl) perfEl.remove(); } catch (e) {}
  }
  function doUpgrade() {
    var w = upgrade.want; upgrade.want = null;
    me_.upgrading = true; me_.handoff = function () { var snap = snapshot(); shutdown(); return snap; };
    var s = document.createElement("script");
    s.src = w.base + "player.js" + (jsd ? "" : "?v=" + encodeURIComponent(w.version));
    var give = _st(function () { if (!dead) { me_.upgrading = false; upgrade.failed[w.version] = true; } }, 20000);
    s.onerror = function () { window.clearTimeout(give); me_.upgrading = false; upgrade.failed[w.version] = true; s.remove(); };
    s.onload = function () { s.remove(); if (!dead) { window.clearTimeout(give); me_.upgrading = false; upgrade.failed[w.version] = true; } };
    document.head.appendChild(s);
  }
  function loop() {
    if (upgrade.want && !catchUp.on) doUpgrade();               // between scenes: the new look comes in (it takes over once loaded)
    if (catchUp.on) {                                            // catching up: the last bulletin from the top, at your own pace
      current = catchUp.queue.shift();
      if (current) { play(current, loop); return; }
      backToLive(true);
    }
    var now = nowMs();
    timeline = timeline.filter(function (x) { return x._t1 > now + 1500; });   // what's over (or nearly) is gone
    var nx = timeline[0];
    if (nx) {
      if (nx._t0 - now <= 300) {                                 // on air now (or about to be): join it
        timeline.shift(); current = nx; play(nx, loop, now > nx._t0 + 2000); return;
      }
      var wait = nx._t0 - now;                                   // something airs later: fill the gap until then
      if (wait > 9000 && lastShow) { current = filler(Math.min(14, (wait - 1500) / 1000)); play(current, loop); return; }
      capEl.textContent = ""; setTimeout(loop, Math.max(100, wait - 300)); return;
    }
    topUp();
    current = queue.shift();
    if (!current) { capEl.textContent = noticeOn() ? (noticeOn().kind === "update" ? "Just updated: the first bulletin is on its way…" : "Just restarted: the first bulletin is on its way…") : "Waiting for the newsroom…"; setTimeout(loop, 1000); return; }
    play(current, loop);
  }


  // ---------- lag monitor (press P, or tap the KLN logo 3 times) ----------
  // Measures frame rate per scene type and camera shot, frozen moments (long tasks), and how long each part of
  // the player's own code takes, so the slowest spots are easy to find.
  var PERF = { on: false, scene: "start", stats: {}, code: {}, freezes: [], fps: 0, sync: [] };
  function perfTime(name, fn) {
    return function () {
      var t = performance.now(), r = fn.apply(this, arguments), d = performance.now() - t, c = PERF.code[name] || (PERF.code[name] = { n: 0, total: 0, max: 0 });
      c.n++; c.total += d; if (d > c.max) c.max = d;
      return r;
    };
  }
  (function frames() {
    var last = performance.now(), count = 0, slow = 0, t0 = last;
    (function f(now) {
      requestAnimationFrame(f);
      var dt = now - last; last = now; count++;
      var key = PERF.scene + " / " + (shotNow || "-"), s = PERF.stats[key] || (PERF.stats[key] = { frames: 0, time: 0, jank: 0, worst: 0 });
      s.frames++; s.time += dt; if (dt > 50) s.jank++; if (dt > s.worst) s.worst = dt;
      if (now - t0 >= 1000) { PERF.fps = Math.round(count * 1000 / (now - t0)); count = 0; t0 = now; if (PERF.on) perfDraw(); }
    })(last);
  })();
  try {
    new PerformanceObserver(function (list) {
      list.getEntries().forEach(function (e) { PERF.freezes.push({ at: PERF.scene + " / " + (shotNow || "-"), ms: Math.round(e.duration) }); });
      if (PERF.freezes.length > 40) PERF.freezes.splice(0, PERF.freezes.length - 40);
    }).observe({ entryTypes: ["longtask"] });
  } catch (e) {}
  var perfEl = null;
  function perfDraw() {
    if (!perfEl) {
      perfEl = el("div", "", ""); perfEl.style.cssText = "position:absolute;right:1vmin;top:7vmin;z-index:30;background:#000d;color:#9f9;font:11px/1.35 Consolas,monospace;padding:8px 10px;max-width:60%;white-space:pre;pointer-events:none;border:1px solid #3f3";
      root.appendChild(perfEl);
    }
    var rows = Object.keys(PERF.stats).map(function (k) { var s = PERF.stats[k]; return { k: k, fps: s.frames * 1000 / s.time, jank: s.jank, worst: s.worst, secs: s.time / 1000 }; })
      .filter(function (r) { return r.secs > 2; }).sort(function (a, b) { return a.fps - b.fps; }).slice(0, 6);
    var code = Object.keys(PERF.code).map(function (k) { var c = PERF.code[k]; return { k: k, avg: c.total / c.n, max: c.max, n: c.n }; }).sort(function (a, b) { return b.max - a.max; });
    var fz = {}; PERF.freezes.forEach(function (f) { fz[f.at] = Math.max(fz[f.at] || 0, f.ms); });
    perfEl.textContent = "FPS now: " + PERF.fps + "   (lite: " + root.classList.contains("lite") + ")\n\nSLOWEST SCENES / SHOTS (avg fps, hitches, worst frame)\n" +
      rows.map(function (r) { return "  " + r.k + "  " + r.fps.toFixed(0) + " fps, " + r.jank + " hitches, " + r.worst.toFixed(0) + " ms"; }).join("\n") +
      "\n\nPLAYER CODE (avg / worst ms)\n" + code.map(function (c) { return "  " + c.k + "  " + c.avg.toFixed(2) + " / " + c.max.toFixed(1) + " (x" + c.n + ")"; }).join("\n") +
      "\n\nFREEZES (longest per place)\n" + (Object.keys(fz).map(function (k) { return "  " + k + "  " + fz[k] + " ms"; }).join("\n") || "  none");
  }
  function perfToggle() { PERF.on = !PERF.on; if (perfEl) perfEl.style.display = PERF.on ? "" : "none"; if (PERF.on) { perfDraw(); console.log("KLN lag monitor", PERF); } }
  window.KLNPerf = PERF;

  // preview.html?lab : three big orbs cycling through every gesture, for checking the arms up close
  function gestureLab() {
    var poses = ["rest", "wave", "point", "up", "present", "open", "shrug", "ponder", "star", "clap", "thumbs", "cheer", "tap", "think", "gasp"], n = 0;
    var cols = { A: "#d40000", B: "#2b6cff", C: "#12a150" };
    var lab = el("div", "lab");
    lab.style.cssText = "position:absolute;inset:0;z-index:99;background:radial-gradient(#16213a,#05070d);display:flex;align-items:center;justify-content:space-around;padding-top:10vmin";
    lab.innerHTML = Object.keys(cols).map(function (k) { return '<div style="text-align:center">' + bob(k, cols[k], "--s:24vmin") +
      '<div class="lp" data-k="' + k + '" style="margin-top:5vmin;font:900 3vmin sans-serif;color:#19d3c5;letter-spacing:.1em"></div></div>'; }).join("");
    root.appendChild(lab);
    function step() {
      var now = performance.now();
      Object.keys(cols).forEach(function (k, i) {
        var fixed = (/[?&]lab=(\w+)/.exec(location.search) || [])[1];
        var pose = fixed || poses[(n + i * 3) % poses.length], dir = fixed ? (i === 1 ? 1 : -1) : (n + i) % 2 ? 1 : -1;
        GEST[k] = { pose: pose, dir: dir, t0: now, until: now + 2900, face: { ponder: "hmm", shrug: "happy", wave: "happy", star: "keen", clap: "happy", thumbs: "happy", cheer: "keen", think: "hmm", gasp: "keen" }[pose] };
        lab.querySelector('.lp[data-k="' + k + '"]').textContent = pose.toUpperCase() + (/point|present|wave|ponder|up|star|thumbs|tap|think/.test(pose) ? (dir > 0 ? " · RIGHT" : " · LEFT") : "");
      });
      speaking = n % 2 ? "A" : "B"; levels.A = levels.B = 0.5;
      n++;
    }
    step(); setInterval(step, 3000);
  }

  function start() {
    render = perfTime("build scene", render); orbFrame = perfTime("orb animation", orbFrame); wallShow = perfTime("big screen", wallShow);
    stageFor = perfTime("camera + set", stageFor); fillPics = perfTime("pictures", fillPics); setPods = perfTime("desk orbs", setPods);
    build();
    if (inherit) {                                               // taking over from an older player: carry on from here
      skew = inherit.skew || 0;
      Object.keys(inherit.epBase || {}).forEach(function (id) { epBase[id] = inherit.epBase[id]; });
      if (inherit.live) window.KLN.latest(inherit.live);
      Object.keys(inherit.episodes || {}).sort().forEach(function (id) { window.KLN.receive(inherit.episodes[id]); });
    }
    if (/[?&]lab\b/.test(location.search)) { gestureLab(); return; }
    poll(); setInterval(poll, POLL_MS);
    listen(document, "keydown", function (e) { if (e.key === "p" || e.key === "P") perfToggle(); });
    var taps = 0, tapT = 0, bug = root.querySelector(".bug");
    if (bug) { bug.style.cursor = "pointer"; bug.onclick = function () { var n = Date.now(); taps = n - tapT < 600 ? taps + 1 : 1; tapT = n; if (taps >= 3) { taps = 0; perfToggle(); } }; }
  }
  if (document.body) start(); else listen(document, "DOMContentLoaded", start);
})();
