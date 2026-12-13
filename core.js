/* core.js: everything that decides a result. It is a line-by-line port of app.py (system version 1.1).
   Image preparation reproduces numpy / scikit-image / scipy bit for bit (float32 where they use float32). */
"use strict";
const CXR = (() => {
  const FT_FILE = "finetuned_1114_1213.pt";
  const fr = Math.fround;

  // ---------------------------------------------------------------- built-in values (same as app.py)
  const THR14_BUILTIN = {
    "Aortic enlargement": 0.565, "Cardiomegaly": 0.482, "Pulmonary fibrosis": 0.638,
    "Pleural thickening": 0.524, "Pleural effusion": 0.240, "Lung Opacity": 0.469,
    "Other lesion": 0.349, "Nodule/Mass": 0.461, "Infiltration": 0.428, "Calcification": 0.396,
    "ILD": 0.160, "Consolidation": 0.256, "Atelectasis": 0.276, "Pneumothorax": 0.149,
  };
  const EXPLORATORY_BUILTIN = ["Consolidation", "Atelectasis", "Pneumothorax", "Calcification"];
  const THR7_BUILTIN = {
    "Edema": 0.5107, "Emphysema": 0.5149, "Pneumonia": 0.5828, "Hernia": 0.6015,
    "Lung Lesion": 0.5093, "Fracture": 0.5698, "Enlarged Cardiomediastinum": 0.5236,
  };
  const USE_ORIGINAL_EXTRA = true;
  const ORIG_ONLY = ["Edema", "Emphysema", "Pneumonia", "Hernia", "Lung Lesion", "Fracture", "Enlarged Cardiomediastinum"];
  const EXTRA_SHOW = 0.8;
  const LIKELY_AT = 60;

  // Python round(): halves go to the even neighbour
  function pyRound(x) {
    const f = Math.floor(x), d = x - f;
    if (d > 0.5) return f + 1;
    if (d < 0.5) return f;
    return (f % 2 === 0) ? f : f + 1;
  }

  // ---------------------------------------------------------------- 1) reading the image (= read_gray + to_uint8)
  function isPNG(u8) { return u8.length > 8 && u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47; }

  function stretch16(src) {               // to_uint8 for non-8-bit images (np.percentile 0.5 / 99.5, linear)
    const n = src.length, s = Float32Array.from(src).sort();
    const pct = (q) => { const pos = (q / 100) * (n - 1), lo = Math.floor(pos), hi = Math.min(lo + 1, n - 1), g = pos - lo;
      return fr(s[lo] + (s[hi] - s[lo]) * g); };
    const lo = pct(0.5), hi = pct(99.5), den = fr(fr(hi - lo) + fr(1e-8));
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      let v = fr(fr(src[i] - lo) / den); v = v < 0 ? 0 : (v > 1 ? 1 : v);
      out[i] = Math.trunc(fr(v * 255));
    }
    return out;
  }

  async function decodeGray(file) {
    const buf = new Uint8Array(await file.arrayBuffer());
    if (isPNG(buf)) {                     // PNG decoded exactly (no colour management), like Pillow
      const img = UPNG.decode(buf.buffer);
      const W = img.width, H = img.height, n = W * H;
      if (img.depth === 16 && (img.ctype === 0 || img.ctype === 4)) {
        const ch = img.ctype === 0 ? 1 : 2, d = img.data, g = new Uint16Array(n);
        const bpl = W * ch * 2;
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const o = y * bpl + x * ch * 2; g[y * W + x] = (d[o] << 8) | d[o + 1];
        }
        return { w: W, h: H, gray: stretch16(g) };
      }
      const rgba = new Uint8Array(UPNG.toRGBA8(img)[0]), g = new Uint8Array(n);
      for (let i = 0; i < n; i++) g[i] = rgba[i * 4];      // channel 0, as a[:, :, 0]
      return { w: W, h: H, gray: g };
    }
    // JPEG and others: browser decoder without colour conversion
    const bmp = await createImageBitmap(new Blob([buf]), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
    const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data, n = c.width * c.height, g = new Uint8Array(n);
    for (let i = 0; i < n; i++) g[i] = d[i * 4];
    return { w: c.width, h: c.height, gray: g };
  }

  // ---------------------------------------------------------------- 2) normalize + XRayCenterCrop + XRayResizer(224)
  function pairwiseSum(a) {               // numpy's pairwise summation (n <= 128)
    const n = a.length;
    if (n < 8) { let s = 0; for (const v of a) s += v; return s; }
    const r = a.slice(0, 8); let i = 8;
    for (; i + 8 <= n; i += 8) for (let k = 0; k < 8; k++) r[k] += a[i + k];
    let s = ((r[0] + r[1]) + (r[2] + r[3])) + ((r[4] + r[5]) + (r[6] + r[7]));
    for (; i < n; i++) s += a[i];
    return s;
  }
  function gaussWeights(sigma) {          // scipy _gaussian_kernel1d, truncate=4.0
    const R = Math.trunc(4.0 * sigma + 0.5), c = -0.5 / (sigma * sigma), phi = [];
    for (let x = -R; x <= R; x++) phi.push(Math.exp(c * (x * x)));
    const tot = pairwiseSum(phi);
    return { w: phi.map(p => p / tot), R };
  }

  function prepare(dec) {
    const { w: W, h: H, gray } = dec;
    // normalize(img, 255) in float32
    // XRayCenterCrop
    const N = Math.min(H, W);
    const sx0 = Math.floor(W / 2) - Math.floor(N / 2), sy0 = Math.floor(H / 2) - Math.floor(N / 2);
    const crop = new Float32Array(N * N);
    const lut = new Float32Array(256);
    for (let v = 0; v < 256; v++) lut[v] = fr(fr(fr(2 * fr(v / 255)) - 1) * 1024);
    let mn = Infinity, mx = -Infinity;
    for (let y = 0; y < N; y++) {
      const row = (y + sy0) * W + sx0;
      for (let x = 0; x < N; x++) { const v = lut[gray[row + x]]; crop[y * N + x] = v; if (v < mn) mn = v; if (v > mx) mx = v; }
    }
    // XRayResizer: skimage.transform.resize(mode='constant', preserve_range=True), order 1, anti-aliasing
    const OUT = 224, zoom = N / OUT;
    const ax = [];
    for (let o = 0; o < OUT; o++) { const cc = (o + 0.5) * zoom - 0.5, s = Math.floor(cc), t = cc - s; ax.push([s, 1.0 - t, t]); }
    const need = new Set(); for (const [s] of ax) { need.add(s); need.add(s + 1); }
    const idx = [...need].filter(i => i >= 0 && i < N).sort((a, b) => a - b);
    const pos = new Int32Array(N).fill(-1); idx.forEach((v, k) => pos[v] = k);
    const M = idx.length;
    // filtered values only where the zoom samples them (identical arithmetic, far fewer operations)
    let rowsF;                            // rowsF[k*N + x] = value at (idx[k], x) after the vertical pass
    let F;                                // F[kr*M + kc] = value at (idx[kr], idx[kc]) after both passes
    const sigma = Math.max(0, (zoom - 1) / 2);
    if (OUT < N && sigma > 1e-15) {
      const { w, R } = gaussWeights(sigma), c0 = w[R];
      rowsF = new Float32Array(M * N);
      for (let k = 0; k < M; k++) {
        const y = idx[k];
        for (let x = 0; x < N; x++) {
          let acc = crop[y * N + x] * c0;
          for (let r = R; r > 0; r--) {
            const a = (y - r >= 0) ? crop[(y - r) * N + x] : 0.0, b = (y + r < N) ? crop[(y + r) * N + x] : 0.0;
            acc += (a + b) * w[R + r];
          }
          rowsF[k * N + x] = acc;          // stored as float32 (scipy output array)
        }
      }
      F = new Float32Array(M * M);
      for (let k = 0; k < M; k++) {
        const base = k * N;
        for (let kc = 0; kc < M; kc++) {
          const x = idx[kc];
          let acc = rowsF[base + x] * c0;
          for (let r = R; r > 0; r--) {
            const a = (x - r >= 0) ? rowsF[base + x - r] : 0.0, b = (x + r < N) ? rowsF[base + x + r] : 0.0;
            acc += (a + b) * w[R + r];
          }
          F[k * M + kc] = acc;
        }
      }
    } else {
      F = new Float32Array(M * M);
      for (let kr = 0; kr < M; kr++) for (let kc = 0; kc < M; kc++) F[kr * M + kc] = crop[idx[kr] * N + idx[kc]];
    }
    const px = (y, x) => (y >= 0 && y < N && x >= 0 && x < N) ? F[pos[y] * M + pos[x]] : 0.0;
    const out = new Float32Array(OUT * OUT);
    let omn = Infinity, omx = -Infinity;
    for (let oy = 0; oy < OUT; oy++) {
      const [sy, wy0, wy1] = ax[oy];
      for (let ox = 0; ox < OUT; ox++) {
        const [sxx, wx0, wx1] = ax[ox];
        let t = 0.0;
        t += px(sy, sxx) * 1.0 * wy0 * wx0;
        t += px(sy, sxx + 1) * 1.0 * wy0 * wx1;
        t += px(sy + 1, sxx) * 1.0 * wy1 * wx0;
        t += px(sy + 1, sxx + 1) * 1.0 * wy1 * wx1;
        const v = fr(t); out[oy * OUT + ox] = v; if (v < omn) omn = v; if (v > omx) omx = v;
      }
    }
    // _clip_warp_output (mode='constant', cval=0)
    let lo = mn, hi = mx;
    if (!(lo <= 0 && 0 <= hi) && (omn <= 0 && 0 <= omx)) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
    for (let i = 0; i < out.length; i++) out[i] = out[i] < lo ? lo : (out[i] > hi ? hi : out[i]);
    return out;
  }

  // ---------------------------------------------------------------- 3) unlocking the encrypted bundle
  async function deriveKey(pw, salt, iter) {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: iter }, base, 256);
    return new Uint8Array(bits);
  }
  function header(enc) {
    const u = new Uint8Array(enc);
    if (String.fromCharCode(...u.slice(0, 4)) !== "CXR1") throw new Error("Not a model file");
    const iter = new DataView(enc).getUint32(4);
    return { iter, salt: u.slice(8, 24), iv: u.slice(24, 36), body: u.slice(36) };
  }
  async function decrypt(enc, rawKey) {
    const h = header(enc);
    const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["decrypt"]);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: h.iv, additionalData: new TextEncoder().encode("CXR1") }, key, h.body);
    const u = new Uint8Array(plain), hl = new DataView(plain).getUint32(0);
    const index = JSON.parse(new TextDecoder().decode(u.slice(4, 4 + hl)));
    const files = {};
    for (const [name, [o, l]] of Object.entries(index)) files[name] = u.subarray(4 + hl + o, 4 + hl + o + l);
    return files;
  }

  // ---------------------------------------------------------------- 4) models + settings (= app.py start-up)
  const S = {};
  async function init(files) {
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmPaths = "vendor/";
    // SIMD build where the browser supports it, plain build otherwise (older iPhones / iOS before 16.4).
    // Both give the same numbers; SIMD is only faster.
    if (typeof window !== "undefined" && window.__CXR_FORCE_NO_SIMD) ort.env.wasm.simd = false;
    S.session = await ort.InferenceSession.create(files["cxr_models.onnx"], { executionProviders: ["wasm"] });
    const J = (n) => JSON.parse(new TextDecoder().decode(files[n]));
    S.probe = J("normal_probe.json");
    S.THRESH = S.probe.threshold;
    const labels = J("labels.json");
    S.DISEASES = labels.ft_diseases; S.PATH = labels.base_pathologies; S.headW = labels.ft_head_w;
    if (!ORIG_ONLY.every(d => S.PATH.includes(d))) throw new Error("ORIG_ONLY has a name the original model does not know");
    if (ORIG_ONLY.some(d => S.DISEASES.includes(d))) throw new Error("ORIG_ONLY overlaps with the fine-tuned findings");
    S.THR7 = { ...THR7_BUILTIN }; S.THR14 = { ...THR14_BUILTIN }; S.EXPLORATORY = new Set(EXPLORATORY_BUILTIN);
    if (files["hybrid_thresholds.json"]) {
      const h = J("hybrid_thresholds.json");
      S.THR7 = Object.fromEntries(Object.entries(h.original_extra.thresholds).map(([d, v]) => [d, +v]));
      if (h.fine_tuned.model === FT_FILE) {
        S.THR14 = Object.fromEntries(Object.entries(h.fine_tuned.thresholds).map(([d, v]) => [d, +v]));
        S.EXPLORATORY = new Set([...(h.fine_tuned.exploratory || []), "Calcification"]);
      }
    }
    const k14 = Object.keys(S.THR14).sort().join("|"), kd = [...S.DISEASES].sort().join("|");
    if (k14 !== kd) throw new Error("threshold names do not match the fine-tuned model");
    S.HYBRID_READY = Object.keys(S.THR7).length > 0 && USE_ORIGINAL_EXTRA;
    S.THR_ALL = { ...S.THR14, ...(S.HYBRID_READY ? S.THR7 : {}) };
    S.CALIB = {};
    const calName = "calibration_" + FT_FILE.replace("finetuned_", "").replace(".pt", "") + ".json";
    if (files[calName]) for (const [d, v] of Object.entries(J(calName).findings)) S.CALIB[d] = [v.x.map(Number), v.y.map(Number)];
    S.N_TOTAL = S.DISEASES.length + (USE_ORIGINAL_EXTRA ? ORIG_ONLY.length : 0);
    S.MODEL_TEXT = USE_ORIGINAL_EXTRA
      ? `Hybrid system: DenseNet-121 (TorchXRayVision) fine-tuned on VinDr-CXR (${S.DISEASES.length} findings, ` +
        `weights ${FT_FILE}), combined with the original pretrained DenseNet-121 for ${ORIG_ONLY.length} ` +
        "additional exploratory findings the fine-tuned model has no output for, plus a no-significant-finding classifier"
      : `DenseNet-121 (TorchXRayVision) fine-tuned on VinDr-CXR (${S.DISEASES.length} findings, weights ${FT_FILE}), plus a no-significant-finding classifier`;
    return S;
  }

  // ---------------------------------------------------------------- helpers from app.py
  function interp(x, xp, fp) {           // numpy.interp for one value
    const n = xp.length;
    if (x > xp[n - 1]) return fp[n - 1];
    if (x < xp[0]) return fp[0];
    let lo = 0, hi = n;                   // first index with xp[j] > x, minus one
    while (lo < hi) { const m = (lo + hi) >> 1; if (xp[m] <= x) lo = m + 1; else hi = m; }
    const j = lo - 1;
    if (j === n - 1) return fp[j];
    if (xp[j] === x) return fp[j];
    const slope = (fp[j + 1] - fp[j]) / (xp[j + 1] - xp[j]);
    let r = slope * (x - xp[j]) + fp[j];
    if (Number.isNaN(r)) r = slope * (x - xp[j + 1]) + fp[j + 1];
    return r;
  }
  function percent(d, s) {
    if (!(d in S.CALIB) || S.EXPLORATORY.has(d)) return null;
    const [x, y] = S.CALIB[d];
    const v = interp(s, x, y) * 100;
    return Math.trunc(Math.min(95, Math.max(5, pyRound(v / 5) * 5)));
  }
  function tier(d, s) {
    const pc = percent(d, s);
    if (pc === null) return ["Possible", null];
    return [pc >= LIKELY_AT ? "Likely" : "Possible", pc];
  }
  const ratio = (d, s) => s / Math.max(d in S.THR_ALL ? S.THR_ALL[d] : 0.5, 1e-6);
  const sortDesc = (arr, key) => arr.map((v, i) => [v, i]).sort((a, b) => {
    const ka = key(a[0]), kb = key(b[0]);
    for (let k = 0; k < ka.length; k++) if (ka[k] !== kb[k]) return kb[k] - ka[k];
    return a[1] - b[1];
  }).map(t => t[0]);

  // ---------------------------------------------------------------- 5) one analysis (= the /upload page)
  async function analyse(file) {
    const dec = await decodeGray(file);
    const x = prepare(dec);
    const res = await S.session.run({ x: new ort.Tensor("float32", x, [1, 1, 224, 224]) });
    const logits = res.ft_logits.data, bout = res.base_out.data, feat = res.base_feat.data, fmap = res.ft_fmap.data;

    const scores = Array.from(logits, v => fr(1 / (1 + Math.exp(-v))));            // torch.sigmoid (float32)
    const ft_scores = sortDesc(S.DISEASES.map((d, j) => [d, scores[j]]), t => [t[1]]);
    const orig_map = Object.fromEntries(S.PATH.map((p, j) => [p, bout[j]]));
    const orig_scores = sortDesc(ORIG_ONLY.map(d => [d, Number.isNaN(orig_map[d]) ? 0.0 : orig_map[d]]), t => [t[1]]);
    const all_scores = ft_scores.concat(USE_ORIGINAL_EXTRA ? orig_scores : []);
    const top3 = ft_scores.slice(0, 3);

    // no-finding classifier: StandardScaler (float32 like sklearn) + logistic regression
    const P = S.probe; let z = 0;
    for (let k = 0; k < feat.length; k++) z += fr(fr(feat[k] - P.mean[k]) / P.scale[k]) * P.coef[k];
    z += P.intercept;
    const p_abn = 1 / (1 + Math.exp(-z));

    let extra_hits, is_clear;
    if (S.HYBRID_READY) {
      extra_hits = orig_scores.filter(([d, v]) => v >= S.THR7[d]);
      is_clear = (p_abn < S.THRESH) && extra_hits.length === 0;
    } else {
      extra_hits = USE_ORIGINAL_EXTRA ? orig_scores.filter(([, v]) => v >= EXTRA_SHOW) : [];
      is_clear = p_abn < S.THRESH;
    }
    const ft_hits = Object.keys(S.THR14).length ? ft_scores.filter(([d, v]) => v >= S.THR14[d]) : top3;
    const listed = sortDesc(ft_hits.concat(S.HYBRID_READY ? extra_hits : []), ([d, v]) => [percent(d, v) || 0, ratio(d, v)]);

    const rows = [], close = [];
    if (!is_clear) {
      if (listed.length) for (const [d, v] of listed) {
        const [word, pc] = tier(d, v);
        rows.push([d, word, pc, S.EXPLORATORY.has(d) || (ORIG_ONLY.includes(d) && S.HYBRID_READY)]);
      } else {
        for (const [d] of sortDesc(all_scores.filter(([d]) => S.DISEASES.includes(d)), ([d, v]) => [ratio(d, v)]).slice(0, 3)) close.push(d);
      }
    }
    // class-activation map of the top fine-tuned output (= Grad-CAM target: highest output)
    let cam = null;
    if (!is_clear) {
      let c = 0; for (let j = 1; j < logits.length; j++) if (logits[j] > logits[c]) c = j;
      cam = camMap(fmap, c);
    }
    return { dec, x, ft_scores, orig_scores, all_scores, p_abn, score100: pyRound(p_abn * 100), is_clear, listed, rows, close, cam,
             ft: Object.fromEntries(ft_scores), orig: Object.fromEntries(orig_scores) };
  }

  // CAM on the last feature map: for DenseNet (ReLU -> average pool -> linear head) this equals
  // Grad-CAM of the top output up to a constant factor, which the min-max scaling removes.
  function camMap(fmap, c) {
    const K = 1024, HW = 49, w = S.headW[c], m = new Float64Array(HW);
    for (let k = 0; k < K; k++) { const wk = w[k]; if (!wk) continue; const o = k * HW; for (let i = 0; i < HW; i++) m[i] += wk * fmap[o + i]; }
    for (let i = 0; i < HW; i++) m[i] = Math.max(0, m[i]);
    let mn = Infinity; for (const v of m) mn = Math.min(mn, v);
    for (let i = 0; i < HW; i++) m[i] -= mn;
    let mx = -Infinity; for (const v of m) mx = Math.max(mx, v);
    for (let i = 0; i < HW; i++) m[i] /= (1e-7 + mx);
    const OUT = 224, out = new Float32Array(OUT * OUT), sc = 7 / OUT;   // cv2.resize INTER_LINEAR
    for (let y = 0; y < OUT; y++) {
      let fy = (y + 0.5) * sc - 0.5; let y0 = Math.floor(fy); let ty = fy - y0; let y1 = y0 + 1;
      if (y0 < 0) { y0 = 0; y1 = 0; ty = 0; } if (y1 > 6) y1 = 6; if (y0 > 6) y0 = 6;
      for (let x = 0; x < OUT; x++) {
        let fx = (x + 0.5) * sc - 0.5; let x0 = Math.floor(fx); let tx = fx - x0; let x1 = x0 + 1;
        if (x0 < 0) { x0 = 0; x1 = 0; tx = 0; } if (x1 > 6) x1 = 6; if (x0 > 6) x0 = 6;
        out[y * OUT + x] = (1 - ty) * ((1 - tx) * m[y0 * 7 + x0] + tx * m[y0 * 7 + x1]) + ty * ((1 - tx) * m[y1 * 7 + x0] + tx * m[y1 * 7 + x1]);
      }
    }
    return out;
  }

  return { S, decodeGray, prepare, deriveKey, header, decrypt, init, analyse, percent, tier, pyRound,
           ORIG_ONLY, USE_ORIGINAL_EXTRA, FT_FILE };
})();
