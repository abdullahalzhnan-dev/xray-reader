/* app.js: screens, unlocking, and the result page (same markup as app.py). */
"use strict";
(() => {
  const $ = (id) => document.getElementById(id);
  const views = ["v-lock", "v-home", "v-err", "v-res"];
  const show = (id) => { views.forEach(v => $(v).hidden = v !== id); window.scrollTo(0, 0); };
  const KEY_STORE = "cxr_key_v1";
  let ENC = null;                 // encrypted bundle (ArrayBuffer)
  let last = null;                // last analysis, for the PDF

  // ---------------------------------------------------------------- offline support
  const CACHE = "cxr-reader-v2";          // same name as in sw.js
  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    navigator.serviceWorker.register("sw.js").catch(() => {});
    navigator.serviceWorker.ready.then(() => setTimeout(() => {   // keep the pictures for offline use
      for (const n of ["heart_lungs_color.jpg", "heart_lungs_engraving.jpg", "chest_vessels_engraving.jpg"]) fetch("art/" + n).catch(() => {});
    }, 1500));
  }

  // ---------------------------------------------------------------- download the encrypted models (once, then cached)
  async function fetchModels() {
    let info = null;
    try { info = await (await fetch("version.json", { cache: "no-store" })).json(); } catch (e) {}
    let cache = null;
    try { cache = await caches.open(CACHE); } catch (e) {}
    if (!info) {                             // offline and no version file: use whatever model file is stored
      if (cache) for (const k of await cache.keys()) if (new URL(k.url).pathname.endsWith("/data.enc")) return await (await cache.match(k)).arrayBuffer();
      throw new Error("offline");
    }
    const key = new URL(`data/data.enc?v=${encodeURIComponent(info.data)}`, location.href).href;
    if (cache) { const hit = await cache.match(key); if (hit) return await hit.arrayBuffer(); }
    const bufs = []; let got = 0, total = 0;
    const heads = [];
    for (let k = 0; k < info.parts; k++) {
      const res = await fetch(`data/part${k}.bin?v=${encodeURIComponent(info.data)}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`Missing model part ${k}`);
      heads.push(res);
      total += +res.headers.get("content-length") || 20 * 1024 * 1024;
      if (k === 0) total = total * info.parts;   // estimate until all sizes are known
    }
    for (const res of heads) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        bufs.push(value); got += value.length;
        const pc = Math.min(99, Math.round(100 * got / total));
        $("lbari").style.width = pc + "%";
        $("ltxt").textContent = `Downloading the models (first time only)… ${pc}%`;
      }
    }
    const out = new Uint8Array(got); let o = 0; for (const p of bufs) { out.set(p, o); o += p.length; }
    if (cache) try {                          // store on the device: next visits and offline use need no download
      for (const k of await cache.keys()) if (new URL(k.url).pathname.endsWith("/data.enc")) await cache.delete(k);
      await cache.put(key, new Response(out.slice(0), { headers: { "content-type": "application/octet-stream" } }));
    } catch (e) {}
    return out.buffer;
  }
  const b64 = (u) => btoa(String.fromCharCode(...u));
  const unb64 = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const saltId = () => b64(CXR.header(ENC).salt);

  async function openWith(rawKey) {
    $("ltxt").textContent = "Unlocking…";
    const files = await CXR.decrypt(ENC, rawKey);
    $("ltxt").textContent = "Starting the models…";
    await CXR.init(files);
  }

  async function boot() {
    $("ltxt").textContent = "Preparing…";
    try { ENC = await fetchModels(); }
    catch (e) { $("pwerr").textContent = "Could not download the models. Check the internet connection and reload."; $("ltxt").textContent = ""; return; }
    $("lbari").style.width = "100%"; setTimeout(() => { $("lbar").hidden = true; }, 400);
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(KEY_STORE) || "null"); } catch (e) {}
    if (saved && saved.salt === saltId()) {
      try { await openWith(unb64(saved.key)); return ready(); }
      catch (e) { try { localStorage.removeItem(KEY_STORE); } catch (_) {} }
    }
    $("ltxt").textContent = "Models ready. Enter the password.";
    $("unlock").disabled = false; $("pw").focus();
  }

  $("lockform").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!ENC) return;
    $("unlock").disabled = true; $("pwerr").textContent = "";
    const h = CXR.header(ENC);
    let key;
    try {
      $("ltxt").textContent = "Checking the password…";
      key = await CXR.deriveKey($("pw").value, h.salt, h.iter);
      await openWith(key);
    } catch (e) {
      $("pwerr").textContent = (e && e.name === "OperationError") ? "Wrong password. Please try again." : "Could not start: " + (e.message || e);
      $("ltxt").textContent = ""; $("unlock").disabled = false; return;
    }
    if ($("remember").checked) { try { localStorage.setItem(KEY_STORE, JSON.stringify({ salt: saltId(), key: b64(key) })); } catch (e) {} }
    $("pw").value = "";
    ready();
  });

  $("logout").addEventListener("click", () => { try { localStorage.removeItem(KEY_STORE); } catch (e) {} location.reload(); });

  // ---------------------------------------------------------------- test log (kept in this browser only, never sent anywhere)
  const LOG_STORE = "cxr_log_v1";
  const readLog = () => { try { return JSON.parse(localStorage.getItem(LOG_STORE) || "[]"); } catch (e) { return []; } };
  function refreshLog() {
    const n = readLog().length;
    $("logbox").hidden = n === 0;
    $("logcount").textContent = `${n} X-ray${n === 1 ? "" : "s"} read on this device. The images themselves are not kept.`;
  }
  function addLog(e) { const l = readLog(); l.push(e); try { localStorage.setItem(LOG_STORE, JSON.stringify(l)); } catch (_) {} refreshLog(); }
  $("logdl").addEventListener("click", () => {
    const cols = ["Date and time", "Report ID", "Image file", "Result", "Disease-likelihood score (0-100)", "Findings detected",
                  "Closest findings (below cut-off)", "Physician diagnosis", "Notes"];
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [cols.map(q).join(",")].concat(readLog().map(e =>
      [e.when, e.id, e.file, e.result, e.score, e.findings, e.close, "", ""].map(q).join(",")));
    const blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const now = new Date(), a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `XRay_test_log_${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}.csv`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  });
  $("logclear").addEventListener("click", () => {
    if (confirm("Delete the test log on this device? Download it first if you still need it.")) { try { localStorage.removeItem(LOG_STORE); } catch (e) {} refreshLog(); }
  });

  function ready() {
    refreshLog();
    show("v-home");
    if (location.hash === "#parity") $("parity").hidden = false;
  }

  // ---------------------------------------------------------------- home page (same behaviour as app.py)
  const d = $("drop"), f = $("file"), pv = $("pv"), pv2 = $("pv2"), fn = $("fn"), go = $("go");
  function pick() {
    if (!f.files.length) return;
    const url = URL.createObjectURL(f.files[0]);
    pv.src = pv2.src = url; d.classList.add("has");
    fn.textContent = "→ " + f.files[0].name; go.disabled = false;
  }
  f.addEventListener("change", pick);
  ["dragenter", "dragover"].forEach(e => d.addEventListener(e, ev => { ev.preventDefault(); d.classList.add("over"); }));
  ["dragleave", "drop"].forEach(e => d.addEventListener(e, ev => { ev.preventDefault(); d.classList.remove("over"); }));
  d.addEventListener("drop", ev => { if (ev.dataTransfer.files.length) { f.files = ev.dataTransfer.files; pick(); } });
  document.addEventListener("click", ev => { if (ev.target.closest("[data-home]")) goHome(); });

  function goHome() {
    refreshLog();
    f.value = ""; d.classList.remove("has"); pv.removeAttribute("src"); fn.textContent = ""; go.disabled = true;
    show("v-home");
  }

  $("f").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!f.files.length) return;
    const file = f.files[0];
    go.disabled = true;
    const ov = $("ov"); ov.classList.add("on");
    const li = [...document.querySelectorAll("#steps li")]; li.forEach(x => x.className = ""); let i = 0; li[0].className = "on";
    const t = setInterval(() => { if (i < li.length - 1) { li[i].className = "done"; i++; li[i].className = "on"; } else clearInterval(t); }, 900);
    const t0 = Date.now();
    let r;
    try {
      await new Promise(res => setTimeout(res, 60));            // let the overlay paint first
      r = await CXR.analyse(file);
    } catch (e) {
      console.error(e); clearInterval(t); ov.classList.remove("on"); go.disabled = false; show("v-err"); return;
    }
    const wait = Math.max(0, 2600 - (Date.now() - t0));
    await new Promise(res => setTimeout(res, wait));
    clearInterval(t); li.forEach(x => x.className = "done");
    renderResult(file, r);
    ov.classList.remove("on"); go.disabled = false;
  });

  // ---------------------------------------------------------------- images: preview (<= 900 px, grey) and heat map
  function grayCanvas(gray, w, h) {
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const ctx = c.getContext("2d"), im = ctx.createImageData(w, h);
    for (let i = 0; i < w * h; i++) { const v = gray[i]; im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = v; im.data[i * 4 + 3] = 255; }
    ctx.putImageData(im, 0, 0); return c;
  }
  function previewPNG(dec) {
    const src = grayCanvas(dec.gray, dec.w, dec.h), s = 900 / Math.max(dec.w, dec.h);
    if (s >= 1) return { src: src.toDataURL("image/png"), w: dec.w, h: dec.h };
    const w = Math.trunc(dec.w * s), h = Math.trunc(dec.h * s), c = document.createElement("canvas"); c.width = w; c.height = h;
    const ctx = c.getContext("2d"); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high"; ctx.drawImage(src, 0, 0, w, h);
    return { src: c.toDataURL("image/png"), w, h };
  }
  function jet(v) {                       // COLORMAP_JET, returns [r,g,b] 0..255
    const c = (x) => Math.max(0, Math.min(1, x));
    return [c(1.5 - Math.abs(4 * v - 3)), c(1.5 - Math.abs(4 * v - 2)), c(1.5 - Math.abs(4 * v - 1))].map(t => Math.round(t * 255));
  }
  function heatPNG(x, mask) {             // show_cam_on_image(rgb, mask, use_rgb=True), image_weight 0.5
    const n = 224 * 224; let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < n; i++) { if (x[i] < mn) mn = x[i]; if (x[i] > mx) mx = x[i]; }
    const cam = new Float32Array(n * 3); let top = 0;
    for (let i = 0; i < n; i++) {
      const g = Math.trunc(255 * (x[i] - mn) / (mx - mn + 1e-8)) / 255;
      const [r, gg, b] = jet(Math.trunc(255 * mask[i]) / 255);
      const v = [0.5 * r / 255 + 0.5 * g, 0.5 * gg / 255 + 0.5 * g, 0.5 * b / 255 + 0.5 * g];
      for (let k = 0; k < 3; k++) { cam[i * 3 + k] = v[k]; if (v[k] > top) top = v[k]; }
    }
    const c = document.createElement("canvas"); c.width = c.height = 224;
    const ctx = c.getContext("2d"), im = ctx.createImageData(224, 224);
    for (let i = 0; i < n; i++) { for (let k = 0; k < 3; k++) im.data[i * 4 + k] = Math.trunc(255 * cam[i * 3 + k] / top); im.data[i * 4 + 3] = 255; }
    ctx.putImageData(im, 0, 0);
    return { src: c.toDataURL("image/png"), w: 224, h: 224 };
  }

  // ---------------------------------------------------------------- result page (markup from app.py)
  const pad = (n) => String(n).padStart(2, "0");
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  function art(name) { return `<img src="art/${name}" alt="" onerror="this.closest('.plate').classList.add('noimg')">`; }

  function renderResult(file, r) {
    const S = CXR.S, now = new Date();
    const uid = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const orig = previewPNG(r.dec), cam = r.is_clear ? null : heatPNG(r.x, r.cam);
    last = { file, r, uid, now, orig, cam };
    addLog({ when: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`,
             id: `RPT-${uid}`, file: file.name || "image",
             result: r.is_clear ? "No significant finding" : "Possible findings: physician review required",
             score: r.score100,
             findings: r.rows.map(([d, w, pc, st]) => `${d}${st ? "*" : ""}: ${w}${pc !== null ? ` (about ${pc}%)` : ""}`).join("; "),
             close: r.close.join("; ") });

    const p100 = r.score100;
    const circle = '<div class="scorebox"><svg viewBox="0 0 100 100"><path d="M52 7 C80 6 95 28 93 52 C91 79 68 95 46 93 ' +
      'C21 91 5 70 7 46 C9 22 28 8 56 10 C62 10 66 12 70 14"/></svg>' +
      `<div class="n">${p100}</div></div><div class="scorelab">out of 100 &mdash; how likely the image<br>shows any finding</div>`;
    let head, prints;
    if (r.is_clear) {
      head = '<div class="kicker">The reading</div><h1>No significant <mark class="g">finding.</mark></h1>' +
             '<p class="verdict-sub">None of the 21 checked findings passed its cut-off. This does not exclude disease.</p>';
      prints = `<div class="prints"><div class="print" style="max-width:420px"><span class="tape"></span>` +
               `<img src="${orig.src}"><div class="cap">your X-ray</div></div></div>`;
    } else {
      head = '<div class="kicker">The reading</div><h1>Worth a <mark>closer look.</mark></h1>' +
             '<p class="verdict-sub">Possible findings: physician review required.</p>';
      prints = `<div class="prints"><div class="print"><span class="tape"></span><img src="${orig.src}">` +
               '<div class="cap">your X-ray</div></div>' +
               `<div class="print"><span class="tape"></span><img src="${cam.src}">` +
               '<div class="cap">where the model looked</div></div></div>';
    }
    const row = ([d, word, pc, star]) => {
      const cls = word.toLowerCase() === "likely" ? "likely" : "possible";
      const meter = pc !== null ? `<div class="meter"><div class="bar"><i data-w="${pc}"></i></div><em>about ${pc}%</em></div>` : '<div class="meter"></div>';
      return `<div class="frow"><span class="nm">${esc(d)}<sup>${star ? "*" : ""}</sup></span><span class="lead"></span>` +
             `<span class="stamp ${cls}">${word}</span>${meter}</div>`;
    };
    let index = "";
    if (!r.is_clear) {
      index = '<div class="index">';
      if (r.rows.length) {
        index += "<h3>What the model noticed</h3>" + r.rows.map(row).join("");
        if (r.rows.some(([d]) => S.EXPLORATORY.has(d) || CXR.ORIG_ONLY.includes(d)))
          index += '<p class="note">* Lower confidence: few validation cases, or not validated on VinDr-CXR.</p>';
      } else {
        index += '<h3>Closest findings</h3><p class="note">No single finding passed its cut-off. The abnormality may be outside the list, for example a device.</p>' +
          r.close.map(d => `<div class="frow"><span class="nm">${esc(d)}</span><span class="lead"></span>` +
                           '<span class="stamp below">Below cut-off</span><div class="meter"></div></div>').join("");
      }
      index += "</div>";
    }
    $("v-res").innerHTML = '<div class="res"><div>' + head + prints + index +
      '<div class="actions"><button class="btn" id="dl" type="button">Print the report &rarr;</button>' +
      '<button class="btn ghost" type="button" data-home>Read another X-ray</button></div>' +
      '<p class="note">Research aid only, not a medical diagnosis. Not reliable for small lung nodules. ' +
      'Use original image files, not phone photos of a screen. Everything ran on this device; the image was not uploaded anywhere.</p></div>' +
      '<div><div class="side"><h4>Disease-likelihood</h4>' + circle + '</div>' +
      '<div class="plate" style="margin-top:30px"><div class="frame">' + art("heart_lungs_engraving.jpg") + '</div>' +
      '<div class="figcap"><b>FIG. 1</b> &nbsp;Where these findings live: the lungs, the bronchi and the heart.</div></div>' +
      '<div class="plate" style="margin-top:26px;max-width:300px"><div class="frame tilt-l">' + art("chest_vessels_engraving.jpg") + '</div>' +
      '<div class="figcap"><b>FIG. 2</b> &nbsp;The vessels of the neck and the chest wall. Vintage anatomical engraving.</div></div></div></div>';
    show("v-res");
    setTimeout(() => document.querySelectorAll(".meter .bar i").forEach(b => b.style.width = b.dataset.w + "%"), 600);
    $("dl").addEventListener("click", printReport);
  }

  // ---------------------------------------------------------------- PDF
  async function printReport() {
    const pov = $("pov"), pt = $("pt");
    pov.classList.remove("printing"); void pov.offsetWidth; pov.classList.add("on", "printing");
    pt.innerHTML = "Hot off the press&hellip;<small>printing your report</small>";
    const { file, r, uid, now, orig, cam } = last;
    const when = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    const doc = REPORT.build({ S: CXR.S, report_id: `RPT-${uid}`, when, filename: file.name || "image", is_clear: r.is_clear,
                               p_abn: r.p_abn, hits: r.listed, close: r.close, orig, cam });
    const name = `Chest_XRay_Report_${uid}.pdf`;
    const blob = doc.output("blob");
    await new Promise(res => setTimeout(res, 2400));
    pt.innerHTML = "Your report is ready.<small>the download has started</small>";
    const pdf = new File([blob], name, { type: "application/pdf" });
    const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform));
    let shared = false;
    if (mobile && navigator.canShare && navigator.canShare({ files: [pdf] })) {
      try { await navigator.share({ files: [pdf], title: "Chest X-Ray AI Report" }); shared = true; } catch (e) { shared = e && e.name === "AbortError"; }
    }
    if (!shared) {
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    }
    setTimeout(() => pov.classList.remove("on", "printing"), 1600);
  }

  // ---------------------------------------------------------------- parity page (#parity)
  $("pfiles").addEventListener("change", async () => {
    const out = {}, files = [...$("pfiles").files].sort((a, b) => a.name < b.name ? -1 : 1), log = $("plog");
    log.textContent = "";
    for (const file of files) {
      try {
        const r = await CXR.analyse(file);
        out[file.name] = { ft: r.ft, orig: r.orig, p_abn: r.p_abn, score100: r.score100, is_clear: r.is_clear, rows: r.rows, close: r.close };
        log.textContent += `${file.name}: ${r.is_clear ? "clear" : "findings"} | score ${r.score100}\n`;
      } catch (e) { log.textContent += `${file.name}: ERROR ${e.message || e}\n`; }
    }
    const blob = new Blob([JSON.stringify(out, null, 1)], { type: "application/json" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "parity_web.json"; a.click();
    window.__parity = out;
  });

  window.__CXR_TEST = { openWith: async (pw) => { const h = CXR.header(ENC); await openWith(await CXR.deriveKey(pw, h.salt, h.iter)); ready(); } };
  boot();
})();
