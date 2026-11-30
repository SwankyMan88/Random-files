/* Khan Live News — player.
 * Load with one tag in a Khan Academy webpage:
 *   <script src="https://cdn.jsdelivr.net/gh/USER/REPO@live/player.js"></script>
 * It polls latest.js, loads episodes (ep/<id>/show.js) and plays them as a TV news broadcast:
 * a 3D studio, news-style stingers, lower thirds, a ticker, two-anchor debates, and its own
 * synthetic voice (js/voice.js). It keeps >= 15 s of scenes queued while new news loads.
 */
(function () {
  "use strict";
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
  var queue = [], current = null, started = false, interrupted = false, newestId = null, lastShow = null;

  window.KLN = {
    latest: function (info) {
      gotLatest = true;
      if (info.updated && lastUpdated && info.updated < lastUpdated) return;   // an older copy: ignore
      lastUpdated = info.updated || lastUpdated;
      freshness();
      pendingSha = info.sha;
      var from = info.sha ? baseFor(info.sha) : latestBase;
      (info.episodes || []).slice(-MAX_EPISODES).forEach(function (id) {
        if (!episodes[id] && !epBase[id]) { epBase[id] = from; loadScript(epBase[id] + "ep/" + id + "/show.js"); }
      });
      if (info.ticker && info.ticker.length) setTicker(info.ticker);      // live between bulletins
      live = info;
    },
    receive: function (show) {
      episodes[show.id] = show;
      if (!epBase[show.id]) epBase[show.id] = baseFor(pendingSha);
      if (!newestId || show.id > newestId) {
        newestId = show.id;
        if (lastShow || !started) enqueueEpisode(show);
        setTicker(show.ticker || []); setWall(show);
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
    for (var i = 0; i < 7; i++) tries.push(jsd[1] + "@kln-" + (minute - i) + "/" + jsd[2]);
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
    if (!started) queue = scenes;                     // before Watch Live: only the newest episode counts
    else if (show.breaking && current) { queue = scenes.concat(keep); interrupted = true; speech.cancel(); }
    else queue = keep.concat(scenes);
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
        text: changed ? "Live update. " + rows[0].title + " leads with " + rows[0].votes + " votes." : "", live: true }, lastShow, true));
    } else {
      queue.push(tag({ type: "standby", anchor: "A", title: "", text: "", hold: 12, live: true }, lastShow, true));
    }
  }

  // ---------- voice ----------
  loadScript(BASE + "js/voice.js");
  loadScript(BASE + "js/voice-dict.js");
  var speech = (function () {
    var handle = null;
    function say(text, key, anchors, onWord, done) {
      var a = (anchors || {})[key] || {};
      talking(key, true);
      function end() { handle = null; talking(key, false); done(); }
      if (!window.KLNVoice || !text) { setTimeout(end, estimate({ text: text }) * 1000); return; }
      handle = window.KLNVoice.speak(text, a.voice || "nova", onWord, end);
    }
    return { say: say, cancel: function () { if (handle) handle.stop(); } };
  })();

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
#kln .bug .k{background:var(--red);font-weight:900;font-size:3.6vmin;padding:.6vmin 1.6vmin;letter-spacing:.04em;display:flex;align-items:center}\
#kln .bug .t{background:#fff;color:var(--navy);font-weight:800;font-size:1.9vmin;padding:0 1.6vmin;display:flex;flex-direction:column;justify-content:center;line-height:1.15;letter-spacing:.08em}\
#kln .bug .t small{color:var(--red);font-size:1.6vmin}\
#kln .clockbox{position:absolute;top:2.5vmin;right:3vmin;z-index:6;display:flex;align-items:center;gap:1.2vmin;font-weight:800}\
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
#kln .row .t{flex:1;position:relative;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:700}\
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

  var root, stageEl, avEl, nameEl, topicEl, strapEl, capEl, runEl, ringEl;
  function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function initials(n) { return esc(String(n || "?").split(/\s+/).map(function (w) { return w[0]; }).join("").slice(0, 2).toUpperCase()); }

  function build() {
    var st = el("style"); st.textContent = css; document.head.appendChild(st);
    root = el("div"); root.id = "kln";
    var studio = el("div", "studio", '<div class="sky"></div>');
    root.appendChild(studio);
    root.appendChild(el("div", "bug", '<div class="k">KLN</div><div class="t">KHAN LIVE NEWS<small>HOT LIST DESK</small></div>'));
    var cb = el("div", "clockbox", '<div class="pill"><i></i><span class="livetxt">LIVE</span></div><div class="clock"></div>'); root.appendChild(cb);
    stageEl = el("div", "stage"); root.appendChild(stageEl);
    var l3 = el("div", "l3"); avEl = el("div", "av", '<span>KLN</span><div class="eq"><b></b><b></b><b></b><b></b></div>');
    var bars = el("div", "bars"); strapEl = el("div", "strap"); nameEl = el("div", "name"); topicEl = el("div", "topic");
    strapEl.appendChild(nameEl); strapEl.appendChild(topicEl); capEl = el("div", "cap");
    bars.appendChild(strapEl); bars.appendChild(capEl); l3.appendChild(avEl); l3.appendChild(bars); root.appendChild(l3);
    var tk = el("div", "ticker", '<div class="lbl">HOT LIST</div>'); var track = el("div", "track");
    runEl = el("div", "run", "Connecting to the newsroom…"); track.appendChild(runEl); tk.appendChild(track);
    var tm = el("div", "tm"); tk.appendChild(tm); root.appendChild(tk);
    var tune = el("div", "tune", '<div class="logo3d">KHAN <b>LIVE</b> NEWS</div><button>▶ WATCH LIVE</button><div style="opacity:.6;font-size:2.4vmin">sound on</div>');
    tune.onclick = function () { tune.remove(); started = true; if (window.KLNVoice) window.KLNVoice.unlock(); loop(); };
    root.appendChild(tune);
    document.body.appendChild(root);
    var clock = cb.querySelector(".clock");
    setInterval(function () { var d = new Date(); clock.textContent = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); tm.textContent = d.toLocaleTimeString(); }, 1000);
  }

  // The LIVE badge tells the truth: how old is the newest data this viewer has?
  function freshness() {
    var pill = root && root.querySelector(".pill"), txt = pill && pill.querySelector(".livetxt");
    if (!txt) return;
    var age = lastUpdated ? (Date.now() - Date.parse(lastUpdated)) / 1000 : 1e9;
    if (age < 150) { txt.textContent = "LIVE"; pill.style.background = ""; pill.title = "updated " + Math.round(age) + "s ago"; }
    else if (age < 900) { txt.textContent = "DELAYED " + Math.round(age / 60) + "M"; pill.style.background = "#b26b00"; }
    else { txt.textContent = lastUpdated ? "OFF AIR" : "CONNECTING"; pill.style.background = "#555"; }
  }
  setInterval(freshness, 5000);

  function setTicker(items) { if (items.length && runEl) runEl.textContent = items.join("     ◆     "); }
  function setWall(show) {
    if (!ringEl) return;
    var imgs = show.wall || [];
    if (!imgs.length) return;
    var n = 14, html = "";
    for (var i = 0; i < n; i++) html += '<div style="transform:rotateY(' + (i * 360 / n) + 'deg) translateZ(55vmin)">' + pic(show, imgs[i % imgs.length]) + "</div>";
    ringEl.innerHTML = html; fillPics(ringEl);
  }
  function talking(key, on) { root.classList.toggle("talking", on); var b = stageEl.querySelectorAll(".box"); for (var i = 0; i < b.length; i++) b[i].classList.toggle("on", on && b[i].getAttribute("data-a") === key); }
  function setAnchor(show, key, topic) {
    var a = (show.anchors || {})[key] || { name: "Newsroom", color: "#e1061b" };
    avEl.firstChild.textContent = initials(a.name).replace(/&amp;/g, "&");
    avEl.style.borderColor = a.color || "#fff"; avEl.style.background = a.color || "";
    strapEl.classList.remove("on"); void strapEl.offsetWidth;
    nameEl.textContent = a.name || key; topicEl.textContent = topic || "";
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

  function render(scene) {
    var show = scene._show, s = el("div", "scene" + (scene.replay ? " replay" : "")), p = scene.program || {}, t = scene.type;
    if (t === "intro" || t === "outro") {
      s.className += " center";
      s.innerHTML = '<div class="logo3d">KHAN <b>LIVE</b> NEWS</div><div class="headline in" style="animation-delay:.7s">' + esc(t === "intro" ? scene.title : "Stay with us — we're live") + '</div><div class="flare"></div>';
    } else if (t === "breaking") {
      s.className += " center breaking";
      s.innerHTML = '<div class="bnbar">BREAKING NEWS</div><div class="headline in" style="animation-delay:.3s">' + esc(scene.title) + "</div>";
    } else if (t === "leaderboard" || t === "trend") {
      var rows = scene.rows || [], max = Math.max.apply(null, rows.map(function (r) { return r.votes; }).concat([1]));
      s.innerHTML = '<div class="board"><div><span class="kicker in">' + (scene.live ? "LIVE · " : scene.replay ? "RECAP · " : "") + (t === "trend" ? esc(scene.title).toUpperCase() : "THE HOT LIST") + '</span></div>' + rows.map(function (r, i) {
        var d = 0.15 + i * 0.12;
        return '<div class="row" style="animation-delay:' + d + 's"><div class="bar" style="width:' + (r.votes / max * 100) + "%;animation-delay:" + (d + 0.3) + 's"></div><div class="n">' + (i + (scene.start || 1)) +
          '</div><div class="th">' + pic(show, r.image) + '</div><div class="t">' + esc(r.title) + ' <span style="opacity:.6;font-weight:400">· ' + esc(r.author) + '</span></div><div class="v" data-n="' + r.votes + '">0</div></div>';
      }).join("") + "</div>";
      setTimeout(function () { countUp(s); }, 500);
    } else if (t === "discussion") {
      s.className += " center";
      s.innerHTML = (scene.image ? '<div class="blurbg">' + pic(show, scene.image) + "</div>" : "") +
        '<div class="kicker in">FROM THE COMMENTS</div><div class="quote in">' + esc((scene.text || "").replace(/^.*?:\s*/, "")) + "<small>" + esc(scene.title) + "</small></div>";
    } else if (t === "debate") {
      var anchors = show.anchors || {}, who = [];
      (scene.lines || []).forEach(function (l) { if (who.indexOf(l.anchor) < 0) who.push(l.anchor); });
      who = who.slice(0, 2);
      s.innerHTML = (scene.image ? '<div class="blurbg">' + pic(show, scene.image) + "</div>" : "") +
        '<div class="duo"><div class="topic in">The Debate · ' + esc(scene.title) + '</div><div class="boxes">' + who.map(function (k, i) {
          var a = anchors[k] || { name: k };
          return '<div class="box in" data-a="' + esc(k) + '" style="animation-delay:' + (0.15 + i * 0.15) + 's"><div class="face" style="background:' + esc(a.color || "#13244a") + '">' + initials(a.name) + '</div><div class="nm"><i></i>' + esc(a.name) + "</div></div>";
        }).join("") + "</div>" + (scene.comment ? '<div class="cmt in">“' + esc(scene.comment.text) + "” — " + esc(scene.comment.author) + "</div>" : "") + "</div>";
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
    } else if (t === "digest") {
      // Drawn from the comment data in the style of Khan's Tips & Thanks section (not a capture of Khan's page)
      var d = scene.digest || {}, cards = d.cards || [];
      var post = function (c, reply) {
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
      s.innerHTML = '<div class="kpanel"><div class="ktabs"><span' + (scene.kind === "questions" ? ' class="on"' : "") + '>Questions</span><span' + (scene.kind === "questions" ? "" : ' class="on"') + '>Tips &amp; Thanks</span><em>Sort by: Top Voted</em></div>' +
        '<div class="kscroll"><div class="klist">' + (cards.length ? cards.slice(0, 3).map(function (c, i) {
          return '<div class="kitem" style="animation-delay:' + (0.3 + i * 3.2) + 's">' + post(c) +
            (c.reply_list || []).map(function (r) { return post(r, true); }).join("") + "</div>";
        }).join("") : '<div class="kitem"><div class="ktext" style="padding:2vmin">No comments yet.</div></div>') + "</div></div></div>" +
        '<div class="facts in"><div class="kicker">WHAT PEOPLE ARE SAYING</div><div class="fact" style="opacity:.75">' + esc(scene.title) + "</div>" +
        '<div class="fact"><b>' + (d.comments || 0) + "</b> comments</div>" +
        '<div class="fact"><b>' + (d.votes || 0) + "</b> votes · <b>" + (d.replies || 0) + "</b> replies</div>" +
        (d.tone ? '<div class="tone">' + esc(d.tone) + "</div>" : "") +
        ((d.themes || []).length ? '<div class="themes">' + d.themes.map(function (w) { return "<span>" + esc(w) + "</span>"; }).join("") + "</div>" : "") +
        (scene.summary ? '<div class="sum">“' + esc(scene.summary) + "”</div>" : "") + "</div>";
      // keep the newest revealed post in view, like scrolling down the thread
      var sc = s.querySelector(".kscroll"), t0 = Date.now();
      var roll = setInterval(function () {
        if (!s.isConnected) return clearInterval(roll);
        var shown = [].filter.call(s.querySelectorAll(".kitem"), function (el) { return getComputedStyle(el).opacity > 0.5; });
        var last = shown[shown.length - 1];
        if (last) { var want = Math.max(0, last.offsetTop + last.offsetHeight - sc.clientHeight); sc.scrollTop += (want - sc.scrollTop) * 0.12; }
        if (Date.now() - t0 > 60000) clearInterval(roll);
      }, 40);
    } else if (t === "standby") {
      s.className += " center";
      s.innerHTML = '<div class="kicker in">LIVE</div><div class="logo3d" style="font-size:7vmin">KHAN <b>LIVE</b> NEWS</div>' +
        '<div class="headline in" data-next>Next bulletin soon</div>';
      var tick = setInterval(function () {
        if (!s.isConnected) return clearInterval(tick);
        var el = s.querySelector("[data-next]"), left = live && live.next ? Math.round((Date.parse(live.next) - Date.now()) / 1000) : -1;
        el.textContent = left > 0 ? "Next bulletin in " + Math.floor(left / 60) + ":" + ("0" + left % 60).slice(-2) : "New bulletin coming up";
      }, 500);
    } else if (t === "gallery") {
      s.innerHTML = '<div class="flow">' + (scene.images || []).map(function (r, i) {
        return '<div data-i="' + i + '">' + pic(show, r) + "</div>";
      }).join("") + '<div class="lbl"></div></div>';
      setTimeout(function () { coverflow(s, scene); }, 50);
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


  function speakLines(show, lines, topic, done) {
    var i = 0;
    (function next() {
      if (interrupted || i >= lines.length) { done(); return; }
      var l = lines[i++];
      setAnchor(show, l.anchor, topic);
      speech.say(l.text, l.anchor, show.anchors, caption(l.text), function () { setTimeout(next, 350); });
    })();
  }

  var prevType = "";
  function play(scene, done) {
    var show = scene._show;
    var kind = scene.type === "breaking" ? "slam" : scene.type === "standby" && prevType === "standby" ? "none" : TX[txi++ % TX.length];
    prevType = scene.type;
    var topic = scene.type === "intro" ? "Top stories" : scene.type === "breaking" ? "Breaking news" : scene.type === "standby" ? "Live" : scene.title || "";
    transition(kind, function () {
      stageEl.innerHTML = ""; stageEl.appendChild(render(scene)); fillPics(stageEl);
      if (scene.type !== "debate") setAnchor(show, scene.anchor, topic);
      capEl.textContent = "";
    }, function () {
      interrupted = false;
      var lines = scene.lines && scene.lines.length ? scene.lines : [{ anchor: scene.anchor, text: scene.text }];   // anchors talk
      if (scene.type === "standby" || !scene.text && scene.type === "leaderboard") {
        capEl.textContent = scene.type === "standby" ? "Watching the Hot List live…" : "The Hot List, live";
        var wait = (scene.hold || 8) * 1000, t0 = Date.now();
        (function idle() {                                   // a new episode interrupts the wait
          if (Date.now() - t0 >= wait || queue.some(function (q) { return !q.replay; })) done();
          else setTimeout(idle, 400);
        })();
        return;
      }
      speakLines(show, lines, topic, function () { setTimeout(done, 600); });
    });
  }

  function loop() {
    topUp();
    current = queue.shift();
    if (!current) { capEl.textContent = "Waiting for the newsroom…"; setTimeout(loop, 1000); return; }
    play(current, loop);
  }

  function start() { build(); poll(); setInterval(poll, POLL_MS); }
  if (document.body) start(); else document.addEventListener("DOMContentLoaded", start);
})();
