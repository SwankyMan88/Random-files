/* Khan Live News - compatibility check.
 * Paste into a Khan Academy webpage program:
 *   <script src="https://cdn.jsdelivr.net/gh/SwankyMan88/Random-files@main/khan-live-news/check.js"></script>
 * It tests what the show needs inside Khan's sandbox and prints a green/red list.
 */
(function () {
  var base = (document.currentScript && document.currentScript.src || "").replace(/[^\/]*$/, "");
  var box = document.createElement("pre");
  box.style.cssText = "font:14px/1.5 monospace;padding:12px;margin:0;background:#111;color:#eee;white-space:pre-wrap";
  document.body.appendChild(box);
  function line(ok, what, extra) { box.textContent += (ok ? "PASS  " : "FAIL  ") + what + (extra ? "  (" + extra + ")" : "") + "\n"; }
  var tests = [];
  function test(name, fn) { tests.push([name, fn]); }

  test("scripts from jsDelivr (this file loaded)", function (done) { done(true); });
  test("more scripts from jsDelivr", function (done) {
    var s = document.createElement("script"); s.src = base + "latest.js?t=" + Date.now();
    window.KLN = window.KLN || {}; var got = false; var old = window.KLN.latest;
    window.KLN.latest = function () { got = true; };
    s.onload = function () { window.KLN.latest = old; done(got, got ? "" : "loaded but empty"); };
    s.onerror = function () { done(false, "blocked"); }; document.head.appendChild(s);
  });
  test("Khan thumbnails (<program>/latest.png)", function (done) {
    var i = new Image(); i.onload = function () { done(i.naturalWidth > 0, i.naturalWidth + "px"); };
    i.onerror = function () { done(false, "blocked"); };
    i.src = "https://www.khanacademy.org/computer-programming/is-the-sky-blue/6491225736462336/latest.png?t=" + Date.now();
  });
  test("Khan avatars (cdn.kastatic.org)", function (done) {
    var i = new Image(); i.onload = function () { done(true); }; i.onerror = function () { done(false, "blocked"); };
    i.src = "https://cdn.kastatic.org/images/avatars/svg/leafers-seed.svg";
  });
  test("Web Audio (the voice)", function (done) {
    var AC = window.AudioContext || window.webkitAudioContext; done(!!AC);
  });
  test("fetch() to jsDelivr (needed for bigger voices)", function (done) {
    if (!window.fetch) return done(false, "no fetch");
    fetch(base + "player.js", { cache: "no-store" }).then(function (r) { done(r.ok, "HTTP " + r.status); })
      .catch(function (e) { done(false, String(e).slice(0, 60)); });
  });
  test("WebAssembly (needed for eSpeak / neural voices)", function (done) {
    done(typeof WebAssembly === "object" && typeof WebAssembly.instantiate === "function");
  });
  test("DecompressionStream", function (done) { done(typeof DecompressionStream === "function"); });
  test("speechSynthesis present (not used, just info)", function (done) { done(!!window.speechSynthesis); });

  box.textContent = "Khan Live News compatibility check\n\n";
  (function run(i) {
    if (i >= tests.length) { box.textContent += "\nDone. Copy this list back to Claude."; return; }
    var t = tests[i], finished = false;
    var timer = setTimeout(function () { if (!finished) { finished = true; line(false, t[0], "timed out"); run(i + 1); } }, 8000);
    try {
      t[1](function (ok, extra) { if (finished) return; finished = true; clearTimeout(timer); line(ok, t[0], extra); run(i + 1); });
    } catch (e) { finished = true; clearTimeout(timer); line(false, t[0], String(e).slice(0, 60)); run(i + 1); }
  })(0);
})();
