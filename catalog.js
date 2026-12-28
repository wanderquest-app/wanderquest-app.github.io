/* Track My Travel trip catalog: draws catalog pages on a canvas and packs them into a PDF,
   and packs photos into a ZIP. Loaded only when someone makes a catalog. No outside libraries:
   each PDF page is one JPEG image, so every script (accents, Cyrillic, Arabic, flags) prints
   exactly as the browser draws it. */
(function () {
  "use strict";

  const PAGE_W = 1240, PAGE_H = 1754;        // A4 at 150 dpi
  const PDF_W = 595.28, PDF_H = 841.89;      // A4 in points
  const M = 90;                              // page margin
  const INK = "#0b4f55", SOFT = "#435e60", TINT = "#eef6f5", LINE = "#d0dfdd", ROUTE = "#d12358", GREEN = "#14784f";
  const FONT = '"Atkinson Hyperlegible", system-ui, -apple-system, "Segoe UI", sans-serif', HEAD = '"Overpass", "Atkinson Hyperlegible", system-ui, sans-serif';
  const font = (w, px) => `${w} ${px}px ${w >= 800 ? HEAD : FONT}`; // 800 is a heading

  /* ---------- small drawing helpers ---------- */
  function newPage(bg = "#ffffff") {
    const c = document.createElement("canvas");
    c.width = PAGE_W; c.height = PAGE_H;
    const g = c.getContext("2d");
    g.fillStyle = bg; g.fillRect(0, 0, PAGE_W, PAGE_H);
    g.textBaseline = "alphabetic";
    return { c, g };
  }
  function wrap(g, text, maxW, maxLines = 99) {
    const words = String(text || "").split(/\s+/).filter(Boolean), lines = [];
    let line = "";
    for (const w of words) {
      const t = line ? line + " " + w : w;
      if (g.measureText(t).width <= maxW || !line) line = t;
      else { lines.push(line); line = w; }
      if (lines.length === maxLines) break;
    }
    if (line && lines.length < maxLines) lines.push(line);
    if (lines.length === maxLines && words.join(" ") !== lines.join(" ")) {
      let last = lines[maxLines - 1];
      while (last.length > 1 && g.measureText(last + "…").width > maxW) last = last.slice(0, -1);
      lines[maxLines - 1] = last.replace(/\s+$/, "") + "…";
    }
    return lines;
  }
  function text(g, s, x, y, f, color = INK, align = "left") {
    g.font = f; g.fillStyle = color; g.textAlign = align; g.fillText(s, x, y); g.textAlign = "left";
  }
  function roundRect(g, x, y, w, h, r) {
    g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  function drawCover(g, bmp, x, y, w, h, r = 0) {
    g.save();
    if (r) { roundRect(g, x, y, w, h, r); g.clip(); }
    if (bmp) {
      const s = Math.max(w / bmp.width, h / bmp.height), sw = w / s, sh = h / s;
      g.drawImage(bmp, (bmp.width - sw) / 2, (bmp.height - sh) / 2, sw, sh, x, y, w, h);
    } else { g.fillStyle = TINT; g.fillRect(x, y, w, h); }
    g.restore();
  }
  function footer(g, n, title) {
    g.strokeStyle = LINE; g.lineWidth = 2; g.beginPath(); g.moveTo(M, PAGE_H - 80); g.lineTo(PAGE_W - M, PAGE_H - 80); g.stroke();
    text(g, title, M, PAGE_H - 44, font(500, 22), SOFT);
    text(g, String(n), PAGE_W - M, PAGE_H - 44, font(600, 22), SOFT, "right");
  }

  /* ---------- the map page: country outlines + numbered route ---------- */
  // `c` recolors the map for the screen in dark mode; saved files never pass it.
  function drawMap(g, geo, stops, box, c = {}) {
    const { x, y, w, h } = box;
    const pts = stops.filter(s => s.lat != null);
    g.fillStyle = c.sea || "#cfe6ea"; roundRect(g, x, y, w, h, 28); g.fill();
    if (!pts.length) return;
    let la0 = Math.min(...pts.map(p => p.lat)), la1 = Math.max(...pts.map(p => p.lat));
    let ln0 = Math.min(...pts.map(p => p.lng)), ln1 = Math.max(...pts.map(p => p.lng));
    const minSpan = 0.08;                     // about a 9 km window for a single-city trip
    if (la1 - la0 < minSpan) { const m = (la0 + la1) / 2; la0 = m - minSpan / 2; la1 = m + minSpan / 2; }
    if (ln1 - ln0 < minSpan) { const m = (ln0 + ln1) / 2; ln0 = m - minSpan / 2; ln1 = m + minSpan / 2; }
    const padLa = (la1 - la0) * 0.25, padLn = (ln1 - ln0) * 0.25;
    la0 -= padLa; la1 += padLa; ln0 -= padLn; ln1 += padLn;
    const k = Math.cos(((la0 + la1) / 2) * Math.PI / 180);
    const spanX = (ln1 - ln0) * k, spanY = la1 - la0;
    const s = Math.min(w / spanX, h / spanY);
    const ox = x + (w - spanX * s) / 2, oy = y + (h - spanY * s) / 2;
    const P = (lat, lng) => [ox + (lng - ln0) * k * s, oy + (la1 - lat) * s];
    g.save(); roundRect(g, x, y, w, h, 28); g.clip();
    if (geo) {
      g.fillStyle = c.land || "#ffffff"; g.strokeStyle = c.line || "#8fa9a8"; g.lineWidth = 2; g.lineJoin = "round";
      for (const f of geo.features) {
        const geom = f.geometry || {};
        const polys = geom.type === "Polygon" ? [geom.coordinates] : geom.type === "MultiPolygon" ? geom.coordinates : [];
        for (const poly of polys) {
          g.beginPath();
          for (const ring of poly) ring.forEach(([lng, lat], i) => { const [px, py] = P(lat, lng); i ? g.lineTo(px, py) : g.moveTo(px, py); });
          g.fill("evenodd"); g.stroke();
        }
      }
    }
    // route in time order
    g.strokeStyle = c.route || ROUTE; g.lineWidth = 6; g.setLineDash([2, 14]); g.lineCap = "round";
    g.beginPath(); pts.forEach((p, i) => { const [px, py] = P(p.lat, p.lng); i ? g.lineTo(px, py) : g.moveTo(px, py); }); g.stroke();
    g.setLineDash([]);
    // numbered dots; stops very close together share one dot label list
    const placed = [];
    for (const p of pts) {
      let [px, py] = P(p.lat, p.lng);
      const near = placed.find(q => Math.hypot(q.x - px, q.y - py) < 40);
      if (near) { near.ns.push(p.n); continue; }
      placed.push({ x: px, y: py, ns: [p.n], color: p.color || ROUTE });
    }
    for (const d of placed) {
      const label = d.ns.length > 2 ? `${d.ns[0]}–${d.ns[d.ns.length - 1]}` : d.ns.join(",");
      g.font = font(700, 24); const tw = Math.max(44, g.measureText(label).width + 26);
      g.fillStyle = "#ffffff"; roundRect(g, d.x - tw / 2 - 4, d.y - 26, tw + 8, 52, 26); g.fill();
      g.fillStyle = d.color; roundRect(g, d.x - tw / 2, d.y - 22, tw, 44, 22); g.fill();
      text(g, label, d.x, d.y + 9, font(700, 24), "#ffffff", "center");
    }
    g.restore();
    text(g, "Map data: Natural Earth (public domain)", x + w - 18, y + h - 18, font(400, 18), c.note || "#4f6b6d", "right");
  }

  /* ---------- a passport-style stamp, like the app's ---------- */
  function drawStamp(g, cx, cy, r, city, rot) {
    g.save(); g.translate(cx, cy); g.rotate(rot);
    g.strokeStyle = city.accent; g.fillStyle = city.accent; g.globalAlpha = 0.92;
    g.lineWidth = 6; g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.stroke();
    g.lineWidth = 2.5; g.beginPath(); g.arc(0, 0, r - 14, 0, Math.PI * 2); g.stroke();
    text(g, city.code || city.name.slice(0, 3).toUpperCase(), 0, 12, font(800, r * 0.42), city.accent, "center");
    text(g, city.name.toUpperCase(), 0, r * 0.52, font(700, Math.max(14, r * 0.15)), city.accent, "center");
    g.restore();
  }

  async function toJpeg(c, q = 0.84) {
    const blob = await new Promise(res => c.toBlob(res, "image/jpeg", q));
    return { jpeg: new Uint8Array(await blob.arrayBuffer()), w: c.width, h: c.height };
  }

  /* ---------- the catalog ----------
     model = { title, subtitle (dates), who, stats: [[n, label]], coverPhotoId,
               stops: [{ n, name, where, date, lat, lng, color }],
               sections: [{ city: { name, flag, accent, code } | null, label, dates,
                            groups: [{ name, sub, verified, items: [{ photoId, title, caption, time }] }] }],
               stamps: [city], madeOn }
     getBlob(photoId) → Blob, geo → countries GeoJSON (optional), progress(done, total) */
  async function render(model, getBlob, geo, progress = () => {}) {
    try { await document.fonts.load(font(800, 64)); await document.fonts.load(font(700, 40)); await document.fonts.load(font(500, 24)); } catch (e) {}
    const bitmaps = new Map();
    const bmp = async id => {
      if (!id) return null;
      if (bitmaps.has(id)) return bitmaps.get(id);
      let b = null;
      try { const blob = await getBlob(id); if (blob) b = await createImageBitmap(blob); } catch (e) { b = null; }
      bitmaps.set(id, b); return b;
    };
    const pages = [];
    const shortTitle = model.title.length > 60 ? model.title.slice(0, 58) + "…" : model.title;
    const totalPhotos = model.sections.reduce((n, s) => n + s.groups.reduce((m, gr) => m + gr.items.length, 0), 0);
    let photosDone = 0;

    // 1. Cover
    {
      const { c, g } = newPage(INK);
      const hero = await bmp(model.coverPhotoId);
      drawCover(g, hero, 0, 0, PAGE_W, 1060);
      const grad = g.createLinearGradient(0, 700, 0, 1060);
      grad.addColorStop(0, "rgba(11,79,85,0)"); grad.addColorStop(1, "rgba(11,79,85,1)");
      g.fillStyle = grad; g.fillRect(0, 700, PAGE_W, 360);
      text(g, "TRAVEL CATALOG", M, 1150, font(700, 26), "#ff9db5");
      g.font = font(800, 104);
      const lines = wrap(g, model.title, PAGE_W - 2 * M, 3);
      lines.forEach((l, i) => text(g, l, M, 1270 + i * 112, font(800, 104), "#ffffff"));
      let yy = 1270 + lines.length * 112;
      text(g, model.subtitle, M, yy, font(500, 38), "#d9f1ee"); yy += 90;
      let sx = M;
      for (const [n, label] of model.stats) {
        text(g, String(n), sx, yy, font(800, 64), "#ffffff");
        g.font = font(800, 64); const nw = g.measureText(String(n)).width;
        text(g, label, sx + nw + 14, yy, font(500, 30), "#d9f1ee");
        g.font = font(500, 30); sx += nw + 14 + g.measureText(label).width + 56;
      }
      text(g, model.who, M, PAGE_H - 90, font(600, 30), "#ffffff");
      text(g, "Track My Travel", PAGE_W - M, PAGE_H - 90, font(700, 30), "#ff9db5", "right");
      pages.push(await toJpeg(c));
    }

    // 2. Map + list of stops
    if (model.stops.length) {
      // the first page holds the map and 14 stops; later pages hold 26 stops each
      const chunks = [model.stops.slice(0, 14)];
      for (let i = 14; i < model.stops.length; i += 26) chunks.push(model.stops.slice(i, i + 26));
      for (let ci = 0; ci < chunks.length; ci++) {
        const { c, g } = newPage();
        const first = ci === 0;
        text(g, first ? "Where you went" : "Where you went (continued)", M, 170, font(800, 64));
        let y = 220;
        if (first) { drawMap(g, geo, model.stops, { x: M, y, w: PAGE_W - 2 * M, h: 760 }); y += 820; }
        else y += 40;
        for (const s of chunks[ci]) {
          g.fillStyle = s.color || ROUTE; g.beginPath(); g.arc(M + 22, y - 10, 22, 0, Math.PI * 2); g.fill();
          text(g, String(s.n), M + 22, y - 1, font(700, 22), "#ffffff", "center");
          g.font = font(600, 30); const name = wrap(g, s.name, 640, 1)[0] || "";
          text(g, name, M + 66, y, font(600, 30));
          text(g, [s.where, s.date].filter(Boolean).join(" · "), PAGE_W - M, y, font(400, 26), SOFT, "right");
          y += 50;
        }
        footer(g, pages.length + 1, shortTitle);
        pages.push(await toJpeg(c));
      }
    }

    // 3. Photo pages: one section per city, one group per place, two photos per row
    {
      let page = null, y = 0;
      const top = 150, bottom = PAGE_H - 120, colW = (PAGE_W - 2 * M - 40) / 2, photoH = Math.round(colW * 0.75);
      const flush = async () => { if (page) { footer(page.g, pages.length + 1, shortTitle); pages.push(await toJpeg(page.c)); page = null; } };
      const ensure = async need => { if (!page || y + need > bottom) { await flush(); page = newPage(); y = top; } };
      for (const sec of model.sections) {
        await ensure(220 + photoH);
        const acc = (sec.city && sec.city.accent) || INK;
        page.g.fillStyle = acc; roundRect(page.g, M, y - 40, PAGE_W - 2 * M, 130, 26); page.g.fill();
        text(page.g, sec.label, M + 36, y + 42, font(800, 52), "#ffffff");
        if (sec.dates) text(page.g, sec.dates, PAGE_W - M - 36, y + 38, font(500, 28), "rgba(255,255,255,.85)", "right");
        y += 150;
        for (const gr of sec.groups) {
          const rows = Math.ceil(gr.items.length / 2);
          await ensure(110 + Math.min(rows, 1) * (photoH + 110));
          text(page.g, gr.name, M, y + 30, font(700, 40));
          let sub = gr.sub || "";
          if (gr.verified) {
            page.g.font = font(700, 40); const nw = Math.min(page.g.measureText(gr.name).width, PAGE_W - 2 * M - 260);
            page.g.fillStyle = GREEN; roundRect(page.g, M + nw + 20, y - 2, 190, 44, 22); page.g.fill();
            text(page.g, "✓ Verified visit", M + nw + 115, y + 28, font(700, 22), "#ffffff", "center");
          }
          if (sub) text(page.g, sub, M, y + 72, font(400, 26), SOFT);
          y += sub ? 104 : 64;
          for (let i = 0; i < gr.items.length; i += 2) {
            const pair = gr.items.slice(i, i + 2);
            const capH = pair.some(it => it.caption) ? 110 : 64;
            await ensure(photoH + capH + 20);
            for (let j = 0; j < pair.length; j++) {
              const it = pair[j], x = M + j * (colW + 40);
              if (it.photoId) {
                drawCover(page.g, await bmp(it.photoId), x, y, colW, photoH, 22);
                photosDone++; progress(photosDone, totalPhotos);
              } else {
                page.g.fillStyle = TINT; roundRect(page.g, x, y, colW, photoH, 22); page.g.fill();
                page.g.font = font(500, 30); const ls = wrap(page.g, it.caption || it.title, colW - 60, 8);
                ls.forEach((l, k) => text(page.g, l, x + 30, y + 70 + k * 42, font(500, 30)));
              }
              const cap = [it.title, it.time].filter(Boolean).join(" · ");
              page.g.font = font(600, 24); text(page.g, wrap(page.g, cap, colW, 1)[0] || "", x, y + photoH + 38, font(600, 24));
              if (it.caption && it.photoId) { page.g.font = font(400, 24); text(page.g, wrap(page.g, it.caption, colW, 1)[0] || "", x, y + photoH + 74, font(400, 24), SOFT); }
            }
            y += photoH + capH + 20;
          }
          y += 20;
        }
        y += 30;
      }
      await flush();
    }

    // 4. Stamps + closing page
    {
      const { c, g } = newPage(INK);
      text(g, "Stamps from this trip", M, 200, font(800, 64), "#ffffff");
      const st = model.stamps.slice(0, 12);
      if (st.length) {
        st.forEach((city, i) => {
          const col = i % 3, row = Math.floor(i / 3);
          drawStamp(g, M + 160 + col * 370, 440 + row * 340, 130, Object.assign({}, city, { accent: lighten(city.accent) }), ((i * 37) % 21 - 10) * Math.PI / 180);
        });
      } else {
        g.font = font(500, 34); wrap(g, "Mark a place Visited while you're there to collect its city's stamp. Verified visits show up here next time.", PAGE_W - 2 * M, 4)
          .forEach((l, i) => text(g, l, M, 320 + i * 50, font(500, 34), "#d9f1ee"));
      }
      text(g, "Made with Track My Travel", M, PAGE_H - 140, font(700, 34), "#ffffff");
      text(g, model.madeOn, M, PAGE_H - 92, font(400, 26), "#ff9db5");
      pages.push(await toJpeg(c));
    }
    bitmaps.forEach(b => { if (b && b.close) b.close(); });
    return pdf(pages);
  }
  // stamps sit on the dark closing page, so lift dark accents a little
  function lighten(hex) {
    const n = parseInt(hex.slice(1), 16), r = n >> 16, gg = (n >> 8) & 255, b = n & 255;
    const f = c => Math.round(c + (255 - c) * 0.45);
    return `rgb(${f(r)},${f(gg)},${f(b)})`;
  }

  /* ---------- PDF: one full-page JPEG per page ---------- */
  function pdf(pages) {
    const enc = new TextEncoder(), parts = [], offs = [];
    let len = 0;
    const push = x => { const b = typeof x === "string" ? enc.encode(x) : x; parts.push(b); len += b.length; };
    const obj = (id, fn) => { offs[id] = len; push(`${id} 0 obj\n`); fn(); push("\nendobj\n"); };
    push("%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n");
    const n = pages.length;
    obj(1, () => push("<< /Type /Catalog /Pages 2 0 R /ViewerPreferences << /DisplayDocTitle true >> >>"));
    obj(2, () => push(`<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + i * 3} 0 R`).join(" ")}] /Count ${n} >>`));
    pages.forEach((p, i) => {
      const pid = 3 + i * 3, cid = pid + 1, iid = pid + 2;
      obj(pid, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PDF_W} ${PDF_H}] /Resources << /XObject << /Im${i} ${iid} 0 R >> >> /Contents ${cid} 0 R >>`));
      const cs = `q ${PDF_W} 0 0 ${PDF_H} 0 0 cm /Im${i} Do Q`;
      obj(cid, () => push(`<< /Length ${cs.length} >>\nstream\n${cs}\nendstream`));
      obj(iid, () => {
        push(`<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`);
        push(p.jpeg); push("\nendstream");
      });
    });
    const total = 3 + n * 3, xref = len;
    let x = `xref\n0 ${total}\n0000000000 65535 f \n`;
    for (let id = 1; id < total; id++) x += String(offs[id]).padStart(10, "0") + " 00000 n \n";
    push(x + `trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return new Blob(parts, { type: "application/pdf" });
  }

  /* ---------- ZIP (stored, no compression: JPEGs are already compressed) ---------- */
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  function zip(files /* [{ name, data: Uint8Array, date: Date }] */) {
    const enc = new TextEncoder(), parts = [], central = [];
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name), d = f.date || new Date(), crc = crc32(f.data);
      const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
      const date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
      h.setUint16(10, time, true); h.setUint16(12, date, true); h.setUint32(14, crc, true);
      h.setUint32(18, f.data.length, true); h.setUint32(22, f.data.length, true); h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
      parts.push(new Uint8Array(h.buffer), name, f.data);
      const cd = new DataView(new ArrayBuffer(46));
      cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true);
      cd.setUint16(10, 0, true); cd.setUint16(12, time, true); cd.setUint16(14, date, true); cd.setUint32(16, crc, true);
      cd.setUint32(20, f.data.length, true); cd.setUint32(24, f.data.length, true); cd.setUint16(28, name.length, true);
      cd.setUint32(42, offset, true);
      central.push(new Uint8Array(cd.buffer), name);
      offset += 30 + name.length + f.data.length;
    }
    const cdSize = central.reduce((n, b) => n + b.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: "application/zip" });
  }

  /* ---------- a recap as one shareable image (1080 × 1350) ----------
     model = { title, period, who, stats: [[n, label]], photoIds: [id], stops: [{ n, lat, lng, color }],
               cities: [{ name, flag }], firsts: [title] } */
  async function renderRecap(model, getBlob, geo) {
    try { await document.fonts.load(font(800, 60)); await document.fonts.load(font(500, 30)); } catch (e) {}
    const W = 1080, H = 1350, X = 60;
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    const g = c.getContext("2d");
    g.fillStyle = INK; g.fillRect(0, 0, W, H);
    text(g, "My recap · Track My Travel", X, 96, font(700, 30), "#ff9db5");
    g.font = font(800, 68);
    const lines = wrap(g, model.title, W - 2 * X, 2);
    lines.forEach((l, i) => text(g, l, X, 176 + i * 74, font(800, 68), "#ffffff"));
    let y = 176 + (lines.length - 1) * 74 + 52;
    text(g, model.period, X, y, font(500, 32), "#d9f1ee");
    y += 40;
    // photos (up to 4), or the map when there are none
    const box = { x: X, y, w: W - 2 * X, h: 540 };
    const bmps = [];
    for (const id of (model.photoIds || []).slice(0, 4)) {
      try { const b = await getBlob(id); if (b) bmps.push(await createImageBitmap(b)); } catch (e) { /* skip */ }
    }
    const gap = 12;
    if (!bmps.length) drawMap(g, geo, model.stops || [], box);
    else if (bmps.length === 1) drawCover(g, bmps[0], box.x, box.y, box.w, box.h, 26);
    else if (bmps.length === 2) bmps.forEach((b, i) => drawCover(g, b, box.x + i * (box.w + gap) / 2, box.y, (box.w - gap) / 2, box.h, 26));
    else if (bmps.length === 3) {
      const lw = Math.round(box.w * 0.58);
      drawCover(g, bmps[0], box.x, box.y, lw, box.h, 26);
      drawCover(g, bmps[1], box.x + lw + gap, box.y, box.w - lw - gap, (box.h - gap) / 2, 26);
      drawCover(g, bmps[2], box.x + lw + gap, box.y + (box.h + gap) / 2, box.w - lw - gap, (box.h - gap) / 2, 26);
    } else bmps.forEach((b, i) => drawCover(g, b, box.x + (i % 2) * (box.w + gap) / 2, box.y + Math.floor(i / 2) * (box.h + gap) / 2, (box.w - gap) / 2, (box.h - gap) / 2, 26));
    bmps.forEach(b => b.close && b.close());
    y += box.h + 96;
    // the numbers
    const stats = (model.stats || []).slice(0, 4), colW = (W - 2 * X) / Math.max(1, stats.length);
    stats.forEach(([n, label], i) => {
      text(g, String(n), X + i * colW, y, font(800, 72), "#ffffff");
      text(g, label, X + i * colW, y + 42, font(500, 28), "#d9f1ee");
    });
    y += 118;
    // where
    if ((model.cities || []).length) {
      g.font = font(600, 32);
      const cl = wrap(g, model.cities.map(ci => `${ci.flag} ${ci.name}`).join("   "), W - 2 * X, 2);
      cl.forEach((l, i) => text(g, l, X, y + i * 46, font(600, 32), "#ffffff"));
      y += cl.length * 46 + 14;
    }
    if ((model.firsts || []).length && y < H - 150) {
      g.font = font(500, 28);
      const fl = wrap(g, "Firsts: " + model.firsts.join(" · "), W - 2 * X, 2);
      fl.forEach((l, i) => text(g, l, X, y + i * 40, font(500, 28), "#ff9db5"));
    }
    g.strokeStyle = "rgba(255,255,255,.18)"; g.lineWidth = 2; g.beginPath(); g.moveTo(X, H - 100); g.lineTo(W - X, H - 100); g.stroke();
    text(g, model.who || "", X, H - 52, font(700, 30), "#ffffff");
    text(g, "wanderquest-app.github.io", W - X, H - 52, font(500, 26), "#ff9db5", "right");
    return new Promise(res => c.toBlob(res, "image/jpeg", 0.9));
  }

  window.WQCatalog = { render, zip, pdf, renderRecap, drawMap };
})();
