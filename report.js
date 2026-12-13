/* report.js: the PDF report, laid out like make_pdf() in app.py (ReportLab, A4). */
"use strict";
const REPORT = (() => {
  const cm = 28.3464567, PW = 595.2756, PH = 841.8898;
  const L = 2 * cm, R = 2 * cm, T = 1.4 * cm, B = 1.6 * cm, FW = PW - L - R;
  const C = { navy: "#1f3a5f", grid: "#c9d1db", small: "#4a5560", foot: "#6b7683", alt: "#f2f5f9", ink: "#000000" };
  const ST = {
    base: { size: 10, lead: 14, color: C.ink },
    small: { size: 8.5, lead: 11.5, color: C.small },
    cell: { size: 8.8, lead: 11, color: C.ink },
    cellw: { size: 8.8, lead: 11, color: "#ffffff", bold: true },
    h1: { size: 20, lead: 24, color: C.navy, bold: true },
    h2: { size: 12, lead: 16, color: C.navy, bold: true, before: 10, after: 4 },
  };

  // "<b>bold</b> text<br/>next line" -> lines of word runs
  function tokens(markup) {
    const out = []; let bold = false;
    for (const part of markup.split(/(<b>|<\/b>|<br\/>)/)) {
      if (part === "<b>") bold = true; else if (part === "</b>") bold = false;
      else if (part === "<br/>") out.push({ br: true });
      else if (part) {
        const t = part.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
        for (const w of t.split(/(\s+)/)) if (w) out.push({ w, bold, sp: /^\s+$/.test(w) });
      }
    }
    return out;
  }
  function layout(doc, markup, st, width) {
    const lines = [[]]; let x = 0;
    for (const tk of tokens(markup)) {
      if (tk.br) { lines.push([]); x = 0; continue; }
      doc.setFont("helvetica", (tk.bold || st.bold) ? "bold" : "normal"); doc.setFontSize(st.size);
      const wd = doc.getTextWidth(tk.sp ? " " : tk.w);
      if (tk.sp) { if (x > 0) { lines[lines.length - 1].push({ w: " ", bold: tk.bold, x, wd }); x += wd; } continue; }
      if (x + wd > width + 0.01 && x > 0) {
        const cur = lines[lines.length - 1]; while (cur.length && cur[cur.length - 1].w === " ") cur.pop();
        lines.push([]); x = 0;
      }
      lines[lines.length - 1].push({ w: tk.w, bold: tk.bold, x, wd }); x += wd;
    }
    return { lines, h: lines.length * st.lead };
  }
  function drawPara(doc, lay, st, x0, top) {
    doc.setTextColor(st.color); doc.setFontSize(st.size);
    lay.lines.forEach((ln, i) => {
      const y = top + st.size + i * st.lead;
      for (const r of ln) { if (r.w === " ") continue; doc.setFont("helvetica", (r.bold || st.bold) ? "bold" : "normal"); doc.text(r.w, x0 + r.x, y); }
    });
  }

  function build(o) {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: "pt", format: "a4" });
    doc.setProperties({ title: "Chest X-Ray AI Report" });
    let y = T;
    const newPage = () => { doc.addPage(); y = T; };
    const fits = (h) => y + h <= PH - B + 0.01;
    const para = (markup, st) => {
      const lay = layout(doc, markup, st, FW);
      const before = st.before || 0, after = st.after || 0;
      if (!fits(before + lay.h)) newPage(); else y += (y > T ? before : 0);
      drawPara(doc, lay, st, L, y); y += lay.h + after;
    };
    const spacer = (h) => { y += h; };

    // table: rows of cells {m: markup, st} or {img}; opts: colW, pad, bg(r,c), grid, box, valign, repeat
    function table(rows, opt) {
      const pad = Object.assign({ l: 6, r: 6, t: 3, b: 3 }, opt.pad || {});
      const measured = rows.map(row => {
        const cells = row.map((c, j) => {
          const w = opt.colW[j] - pad.l - pad.r;
          if (!c) return { h: 0 };
          if (c.img) return { img: c.img, h: c.img.h, w: c.img.w };
          const lay = layout(doc, c.m, c.st, w); return { lay, st: c.st, h: lay.h };
        });
        return { cells, h: Math.max(...cells.map(c => c.h)) + pad.t + pad.b };
      });
      const drawRow = (ri, top) => {
        const row = measured[ri]; let x = L;
        row.cells.forEach((c, j) => {
          const w = opt.colW[j], bg = opt.bg ? opt.bg(ri, j) : null;
          if (bg) { doc.setFillColor(bg); doc.rect(x, top, w, row.h, "F"); }
          if (c.img) {
            const ix = x + (w - c.w) / 2, iy = opt.valign === "middle" ? top + (row.h - c.h) / 2 : top + pad.t;
            doc.addImage(c.img.src, "PNG", ix, iy, c.w, c.h);
          } else if (c.lay) drawPara(doc, c.lay, c.st, x + pad.l, top + pad.t);
          if (opt.grid) { doc.setDrawColor(C.grid); doc.setLineWidth(opt.grid); doc.rect(x, top, w, row.h, "S"); }
          x += w;
        });
        if (opt.box) { doc.setDrawColor(C.grid); doc.setLineWidth(opt.box); doc.rect(L, top, opt.colW.reduce((a, b) => a + b, 0), row.h, "S"); }
        return row.h;
      };
      for (let ri = 0; ri < measured.length; ri++) {
        if (!fits(measured[ri].h)) { newPage(); if (opt.repeat && ri > 0) y += drawRow(0, y); }
        y += drawRow(ri, y);
      }
    }
    const P = (m, st) => ({ m, st: ST[st] });

    // ---- title + meta
    para("Chest X-Ray AI Report", ST.h1); spacer(4);
    table([[P("Report ID", "cell"), P(o.report_id, "cell")],
           [P("Date and time", "cell"), P(o.when, "cell")],
           [P("Image file", "cell"), P(/^[\x00-\x7F]*$/.test(o.filename) ? esc(o.filename) : "(file name in non-Latin letters)", "cell")],
           [P("Model", "cell"), P(esc(o.S.MODEL_TEXT), "cell")]],
          { colW: [3.6 * cm, 13.4 * cm], grid: 0.4, pad: { t: 4, b: 4 }, bg: (r, c) => c === 0 ? C.alt : null });
    spacer(10);

    // ---- verdict box
    let head, body, bg;
    if (o.is_clear) {
      head = "No significant finding";
      body = `The model did not detect any of the ${o.S.HYBRID_READY ? o.S.N_TOTAL : o.S.DISEASES.length} findings it checks. This does not ` +
             "exclude disease, and findings outside this list cannot be detected. Individual finding scores are not listed for this result.";
      bg = "#e6f4ea";
    } else {
      head = "Possible findings: physician review required";
      body = "The model detected possible abnormal findings. Please review the image with a physician.";
      bg = "#fff4e5";
    }
    table([[P(`<b>${head}</b><br/>${body}<br/>Disease-likelihood score: ${CXR.pyRound(o.p_abn * 100)} / 100`, "cell")]],
          { colW: [17 * cm], box: 0.5, pad: { l: 8, t: 7, b: 7 }, bg: () => bg });
    spacer(10);

    // ---- images
    const fit = (im, mw, mh) => { const s = Math.min(mw / im.w, mh / im.h); return { src: im.src, w: im.w * s, h: im.h * s }; };
    table([[{ img: fit(o.orig, 6 * cm, 5.6 * cm) }, o.cam ? { img: fit(o.cam, 6 * cm, 5.6 * cm) } : null],
           [P("Uploaded image", "small"), P(o.cam ? "Heat map from the fine-tuned model: regions that influenced the model most (not an exact location of disease)" : "", "small")]],
          { colW: [8.5 * cm, 8.5 * cm], valign: "middle" });

    // ---- findings (only when the verdict is "Possible findings")
    if (!o.is_clear) {
      const S = o.S, head_row = [P("Finding", "cellw"), P("Result", "cellw"), P("Note", "cellw")];
      const note = (d) => CXR.ORIG_ONLY.includes(d) ? "Checked by the original model" : (S.EXPLORATORY.has(d) ? "Few validation cases, lower confidence" : "");
      const order = S.DISEASES.concat(CXR.USE_ORIGINAL_EXTRA ? CXR.ORIG_ONLY : []);
      const opts = (hl) => ({ colW: [5.6 * cm, 4.4 * cm, 7 * cm], grid: 0.4, repeat: true, bg: (r) => r === 0 ? C.navy : hl });
      let shown;
      if (o.hits.length) {
        para("Findings", ST.h2);
        const rows = [head_row];
        for (const [d, sc] of o.hits) {
          const [word, pc] = CXR.tier(d, sc);
          rows.push([P(`<b>${esc(d)}</b>`, "cell"), P(pc !== null ? `<b>${word}</b> (about ${pc}%)` : `<b>${word}</b>`, "cell"), P(note(d), "cell")]);
        }
        table(rows, opts("#fff4e5")); shown = o.hits.map(t => t[0]);
      } else {
        para("Closest findings", ST.h2);
        para("The overall result suggests an abnormality, but no single finding passed its cut-off. These are the findings the model " +
             "leaned towards most. The abnormality may also be something outside the list (for example a medical device or another " +
             "condition). Please review the whole image.", ST.small); spacer(4);
        const rows = [head_row];
        for (const d of o.close) rows.push([P(esc(d), "cell"), P("Below cut-off", "cell"), P(note(d), "cell")]);
        table(rows, opts(C.alt)); shown = o.close.slice();
      }
      const others = order.filter(d => !shown.includes(d));
      spacer(6); para("<b>Also checked, not detected:</b> " + others.map(esc).join(", ") + ".", ST.small);
    }

    // ---- how to read
    para("How to read this report", ST.h2);
    para("- <b>Likely</b> or <b>Possible</b>: the signal for that finding passed a cut-off set on VinDr-CXR. \"About X%\": among VinDr-CXR " +
         "validation images with a similar signal, radiologists confirmed the finding in about X% of them. Findings marked * or checked by " +
         "the original model have no %.", ST.small);
    para("- The result is based on one image only. It does not use symptoms, history or other tests.", ST.small);
    para("- Use original image files. Phone photos of a screen or copies sent through messaging apps can give wrong results.", ST.small);
    para("How well the system performed", ST.h2);
    para("- VinDr-CXR test set (2,244 images, 3 radiologists per image): found 94.3% of abnormal images and cleared 85.0% of normal images.", ST.small);
    para("- External hospitals (TBX11K, 8,400 images): found 83.3% of abnormal images and cleared 80.1% of normal images.", ST.small);
    para("- <b>Not reliable for small lung nodules</b>: it named only 7% of CT-confirmed nodules in an external set (JSRT). A normal result " +
         "does not exclude a nodule.", ST.small);
    para("- Lower confidence for atelectasis, pneumothorax, consolidation and calcification. Not yet validated on local hospital images.", ST.small);
    spacer(6);
    para("<b>Research prototype (system version 1.1).</b> This report is not a medical diagnosis and must not be used on its own to make " +
         "clinical decisions. A physician must review every image.", ST.small);

    // ---- footer on every page
    const n = doc.getNumberOfPages();
    for (let i = 1; i <= n; i++) {
      doc.setPage(i); doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(C.foot);
      doc.text(`${o.report_id} | System version 1.1 | Research prototype, not a medical device`, L, PH - 1.1 * cm);
      doc.text(`Page ${i}`, PW - R, PH - 1.1 * cm, { align: "right" });
    }
    return doc;
  }
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return { build };
})();
