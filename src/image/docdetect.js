/* on-device page detector for the live scan camera (no libraries, no network).
   detect(gray, w, h) looks at a small grayscale frame (about 160 px wide) and returns the page outline
   {quad:[[x,y]×4 TL,TR,BR,BL] in 0..1, area (share of the frame), touch (corners on the frame edge), contrast}
   or null. Idea: Otsu split → biggest solid bright (or dark) blob → convex hull → best 4-corner fit → shape checks.
   Works when the page differs from the table (white paper on wood/dark/grey). A white page on a white table
   or very low light gives no outline (the manual shutter still works). */
(function (root) {
  "use strict";
  function blur(src, w, h) {  // 3×3 box blur, twice (cheap denoise)
    let a = src, b = new Uint8Array(w * h);
    for (let pass = 0; pass < 2; pass++) {
      for (let y = 0; y < h; y++) {
        const y0 = y > 0 ? y - 1 : y, y1 = y < h - 1 ? y + 1 : y;
        for (let x = 0; x < w; x++) {
          const x0 = x > 0 ? x - 1 : x, x1 = x < w - 1 ? x + 1 : x;
          b[y * w + x] = (a[y0 * w + x0] + a[y0 * w + x] + a[y0 * w + x1] + a[y * w + x0] + a[y * w + x] + a[y * w + x1] +
            a[y1 * w + x0] + a[y1 * w + x] + a[y1 * w + x1]) / 9;
        }
      }
      const t = a === src ? new Uint8Array(w * h) : a; a = b; b = t;
    }
    return a;
  }
  function otsu(g) {
    const hist = new Float64Array(256); for (let i = 0; i < g.length; i++) hist[g[i]]++;
    const n = g.length; let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sB = 0, wB = 0, best = -1, t = 128, m0 = 0, m1 = 0;
    for (let i = 0; i < 256; i++) {
      wB += hist[i]; if (!wB) continue; const wF = n - wB; if (!wF) break;
      sB += i * hist[i]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) * (mB - mF);
      if (v > best) { best = v; t = i; m0 = mB; m1 = mF; }
    }
    return { t, m0, m1 };
  }
  function morph(m, w, h, grow) {  // 3×3 erode (grow=false) or dilate (grow=true)
    const o = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = grow ? 0 : 1;
      for (let dy = -1; dy <= 1 && v === (grow ? 0 : 1); dy++) for (let dx = -1; dx <= 1; dx++) {
        const yy = y + dy, xx = x + dx;
        const p = yy < 0 || yy >= h || xx < 0 || xx >= w ? 0 : m[yy * w + xx];
        if (grow ? p : !p) { v = grow ? 1 : 0; break; }
      }
      o[y * w + x] = v;
    }
    return o;
  }
  function components(m, w, h) {  // 4-connected blobs: [{n, minX..., rows:{l,r per row}}]
    const lab = new Int32Array(w * h), out = [], st = new Int32Array(w * h); let id = 0;
    for (let i = 0; i < w * h; i++) {
      if (!m[i] || lab[i]) continue;
      id++; let sp = 0, n = 0; st[sp++] = i; lab[i] = id;
      const L = new Int32Array(h).fill(w), R = new Int32Array(h).fill(-1);
      while (sp) {
        const p = st[--sp], x = p % w, y = (p - x) / w; n++;
        if (x < L[y]) L[y] = x; if (x > R[y]) R[y] = x;
        if (x > 0 && m[p - 1] && !lab[p - 1]) { lab[p - 1] = id; st[sp++] = p - 1; }
        if (x < w - 1 && m[p + 1] && !lab[p + 1]) { lab[p + 1] = id; st[sp++] = p + 1; }
        if (y > 0 && m[p - w] && !lab[p - w]) { lab[p - w] = id; st[sp++] = p - w; }
        if (y < h - 1 && m[p + w] && !lab[p + w]) { lab[p + w] = id; st[sp++] = p + w; }
      }
      out.push({ id, n, L, R });
    }
    return { out, lab };
  }
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  function hull(pts) {
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const lo = [], up = [];
    for (const p of pts) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
    for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
    lo.pop(); up.pop(); return lo.concat(up);
  }
  function area(poly) { let s = 0; for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; s += a[0] * b[1] - b[0] * a[1]; } return Math.abs(s) / 2; }
  function toQuad(hp) {  // drop the hull vertex that loses the least area until 4 are left
    const p = hp.slice();
    while (p.length > 4) {
      let bi = 0, bl = Infinity;
      for (let i = 0; i < p.length; i++) {
        const a = p[(i - 1 + p.length) % p.length], b = p[i], c = p[(i + 1) % p.length];
        const loss = Math.abs(cross(a, b, c)) / 2; if (loss < bl) { bl = loss; bi = i; }
      }
      p.splice(bi, 1);
    }
    return p;
  }
  function order(q) {  // TL, TR, BR, BL
    const c = [q.reduce((s, p) => s + p[0], 0) / 4, q.reduce((s, p) => s + p[1], 0) / 4];
    const s = q.slice().sort((a, b) => Math.atan2(a[1] - c[1], a[0] - c[0]) - Math.atan2(b[1] - c[1], b[0] - c[0]));
    let k = 0, best = Infinity; s.forEach((p, i) => { if (p[0] + p[1] < best) { best = p[0] + p[1]; k = i; } });
    return s.slice(k).concat(s.slice(0, k));  // clockwise in screen coords starting at top-left
  }
  function angleOk(q) {
    for (let i = 0; i < 4; i++) {
      const a = q[(i + 3) % 4], b = q[i], c = q[(i + 1) % 4];
      const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]];
      const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2) || 1);
      const deg = Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
      if (deg < 50 || deg > 130) return false;
    }
    return true;
  }
  function detect(gray, w, h, opt) {
    opt = opt || {};
    const g = blur(gray, w, h), o = otsu(g);
    if (o.m1 - o.m0 < (opt.minContrast || 28)) return null;  // flat scene: empty table, dark room, lens covered
    let best = null;
    for (const bright of [true, false]) {
      let m = new Uint8Array(w * h);
      for (let i = 0; i < m.length; i++) m[i] = bright ? g[i] > o.t : g[i] <= o.t;
      m = morph(morph(m, w, h, false), w, h, true);  // opening: cut thin bridges to similar-coloured clutter
      const { out } = components(m, w, h);
      out.sort((a, b) => b.n - a.n);
      for (const c of out.slice(0, 2)) {
        const frac = c.n / (w * h); const dbg = opt.debug; if (frac < 0.06 || frac > 0.95) { dbg && dbg.push([bright, "frac", +frac.toFixed(2)]); continue; }
        const pts = [];
        for (let y = 0; y < h; y++) if (c.R[y] >= 0) { pts.push([c.L[y], y], [c.R[y] + 1, y], [c.L[y], y + 1], [c.R[y] + 1, y + 1]); }
        const hp = hull(pts); if (hp.length < 4) continue;
        const ah = area(hp), q = order(toQuad(hp)), aq = area(q);
        if (aq / ah < 0.9 || c.n / ah < 0.72 || !angleOk(q)) { dbg && dbg.push([bright, "shape", +(aq / ah).toFixed(2), +(c.n / ah).toFixed(2), angleOk(q), +frac.toFixed(2)]); continue; }
        const side = Math.min(...q.map((p, i) => Math.hypot(p[0] - q[(i + 1) % 4][0], p[1] - q[(i + 1) % 4][1])));
        if (side < 0.15 * Math.min(w, h)) continue;
        const touch = q.filter((p) => p[0] <= 1.5 || p[1] <= 1.5 || p[0] >= w - 1.5 || p[1] >= h - 1.5).length;
        if (touch >= 3) { dbg && dbg.push([bright, "touch", touch]); continue; }  // that's the background, not a page
        const score = aq / (w * h) * (aq / ah) * (touch ? 0.5 : 1) * (bright ? 1 : 0.85);
        if (!best || score > best.score) best = { score, q, aq, touch, bright };
      }
    }
    if (!best) return null;
    return { quad: best.q.map((p) => [p[0] / w, p[1] / h]), area: best.aq / (w * h), touch: best.touch, bright: best.bright, contrast: o.m1 - o.m0 };
  }
  /* Edge + line method: Sobel edges → Hough lines (voting only near each pixel's gradient angle) →
     best pair of "horizontal" × pair of "vertical" lines whose 4 sides are really backed by edges. */
  function detectLines(gray, w, h, opt) {
    opt = opt || {};
    const g = blur(gray, w, h), N = w * h;
    const mag = new Float32Array(N), ang = new Float32Array(N);
    let maxM = 0;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = -g[i - w - 1] - 2 * g[i - 1] - g[i + w - 1] + g[i - w + 1] + 2 * g[i + 1] + g[i + w + 1];
      const gy = -g[i - w - 1] - 2 * g[i - w] - g[i - w + 1] + g[i + w - 1] + 2 * g[i + w] + g[i + w + 1];
      const m = Math.hypot(gx, gy); mag[i] = m; ang[i] = Math.atan2(gy, gx); if (m > maxM) maxM = m;
    }
    // threshold: strong edges only, with an absolute floor so a flat table gives nothing
    const hist = new Uint32Array(256); for (let i = 0; i < N; i++) hist[Math.min(255, mag[i] / 4 | 0)]++;
    let acc = 0, p90 = 255; for (let k = 255; k >= 0; k--) { acc += hist[k]; if (acc >= N * 0.1) { p90 = k * 4; break; } }
    const thr = Math.max(opt.edgeFloor || 60, p90);
    const edge = new Uint8Array(N);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {  // thin with non-max suppression
      const i = y * w + x, m = mag[i]; if (m < thr) continue;
      const a = ((ang[i] + Math.PI) * 4 / Math.PI + 0.5 | 0) % 4;  // 0: horiz grad, 1: diag, 2: vert, 3: anti-diag
      const d = a === 0 ? 1 : a === 1 ? w + 1 : a === 2 ? w : w - 1;
      if (m >= mag[i - d] && m >= mag[i + d]) edge[i] = 1;
    }
    // Hough: theta 0..179°, rho -D..D
    const T = 180, D = Math.ceil(Math.hypot(w, h)), R = 2 * D + 1, H = new Uint16Array(T * R);
    const cs = new Float32Array(T), sn = new Float32Array(T);
    for (let t = 0; t < T; t++) { cs[t] = Math.cos(t * Math.PI / T); sn[t] = Math.sin(t * Math.PI / T); }
    let ne = 0;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x; if (!edge[i]) continue; ne++;
      let t0 = Math.round(((ang[i] + 2 * Math.PI) % Math.PI) * T / Math.PI);
      for (let dt = -4; dt <= 4; dt++) { const t = (t0 + dt + T) % T; const r = Math.round(x * cs[t] + y * sn[t]) + D; H[t * R + r]++; }
    }
    if (ne < 40) return null;
    const minVotes = Math.max(12, Math.min(w, h) * 0.12);
    const peaks = [];
    for (let t = 0; t < T; t++) for (let r = 0; r < R; r++) {
      const v = H[t * R + r]; if (v < minVotes) continue;
      let isMax = true;
      for (let dt = -2; dt <= 2 && isMax; dt++) for (let dr = -2; dr <= 2; dr++) {
        if (!dt && !dr) continue; const tt = (t + dt + T) % T, rr = dt + t < 0 || dt + t >= T ? 2 * D - r + dr : r + dr;
        if (rr < 0 || rr >= R) continue; const u = H[tt * R + rr]; if (u > v || (u === v && (dt < 0 || (dt === 0 && dr < 0)))) { isMax = false; break; }
      }
      if (isMax) peaks.push({ t, r: r - D, v });
    }
    peaks.sort((a, b) => b.v - a.v);
    const lines = [];
    for (const p of peaks) {
      if (lines.some((l) => { let dt = Math.abs(l.t - p.t); let dr = Math.abs(l.r - p.r); if (dt > T / 2) { dt = T - dt; dr = Math.abs(l.r + p.r); } return dt < 8 && dr < 6; })) continue;
      lines.push(p); if (lines.length >= 14) break;
    }
    const th = (l) => l.t * Math.PI / T;
    const hor = lines.filter((l) => l.t >= 45 && l.t < 135), ver = lines.filter((l) => l.t < 45 || l.t >= 135);
    if (hor.length < 2 || ver.length < 2) return null;
    const meet = (a, b) => {
      const a1 = Math.cos(th(a)), b1 = Math.sin(th(a)), a2 = Math.cos(th(b)), b2 = Math.sin(th(b)), det = a1 * b2 - a2 * b1;
      if (Math.abs(det) < 1e-6) return null; return [(a.r * b2 - b.r * b1) / det, (a1 * b.r - a2 * a.r) / det];
    };
    // edge support along a side: share of sample points with an edge pixel (±1 px) whose gradient is ⟂ to the side
    const support = (p, q) => {
      const K = 36, dx = q[0] - p[0], dy = q[1] - p[1], L = Math.hypot(dx, dy) || 1, nx = -dy / L, ny = dx / L; let hit = 0, n = 0;
      for (let k = 1; k < K; k++) {
        const x = p[0] + dx * k / K, y = p[1] + dy * k / K; if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) continue; n++;
        let ok = false;
        for (let oy = -1; oy <= 1 && !ok; oy++) for (let ox = -1; ox <= 1; ox++) {
          const i = (y + oy | 0) * w + (x + ox | 0); if (!edge[i]) continue;
          if (Math.abs(Math.cos(ang[i]) * nx + Math.sin(ang[i]) * ny) > 0.85) { ok = true; break; }
        }
        if (ok) hit++;
      }
      return n >= K * 0.6 ? hit / n : 0;
    };
    let best = null; const fa = w * h, mx = w * 0.04, my = h * 0.04;
    for (let a = 0; a < hor.length; a++) for (let b = a + 1; b < hor.length; b++) for (let c = 0; c < ver.length; c++) for (let d = c + 1; d < ver.length; d++) {
      const pts = [meet(hor[a], ver[c]), meet(hor[a], ver[d]), meet(hor[b], ver[d]), meet(hor[b], ver[c])];
      if (pts.some((p) => !p || p[0] < -mx || p[1] < -my || p[0] > w + mx || p[1] > h + my)) continue;
      const q = order(pts), A = area(q); if (A < fa * (opt.minArea || 0.08) || A > fa * 0.98) continue;
      let convex = true; for (let i = 0; i < 4; i++) if (cross(q[i], q[(i + 1) % 4], q[(i + 2) % 4]) <= 0) convex = false;
      if (!convex || !angleOk(q)) continue;
      const s = [0, 1, 2, 3].map((i) => support(q[i], q[(i + 1) % 4]));
      const mean = (s[0] + s[1] + s[2] + s[3]) / 4; if (Math.min(...s) < (opt.minSide || 0.3) || mean < (opt.minMean || 0.55)) continue;
      const score = mean * mean * (A / fa);
      if (!best || score > best.score) best = { score, q, A, s: mean };
    }
    if (!best) return null;
    const cl = best.q.map((p) => [Math.max(0, Math.min(w, p[0])), Math.max(0, Math.min(h, p[1]))]);
    const touch = best.q.filter((p) => p[0] <= 1.5 || p[1] <= 1.5 || p[0] >= w - 1.5 || p[1] >= h - 1.5).length;
    return { quad: cl.map((p) => [p[0] / w, p[1] / h]), area: best.A / fa, touch, support: best.s, method: "lines" };
  }
  /* 12×12 gray fingerprint of the page area (mean removed): tells "same page still there" from "new page" */
  function signature(gray, w, h, quad) {
    const xs = quad.map((p) => p[0] * w), ys = quad.map((p) => p[1] * h);
    const x0 = Math.max(0, Math.min(...xs)), x1 = Math.min(w, Math.max(...xs)), y0 = Math.max(0, Math.min(...ys)), y1 = Math.min(h, Math.max(...ys));
    const N = 12, s = new Float32Array(N * N); let mean = 0;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const xa = Math.floor(x0 + (x1 - x0) * i / N), xb = Math.max(xa + 1, Math.floor(x0 + (x1 - x0) * (i + 1) / N));
      const ya = Math.floor(y0 + (y1 - y0) * j / N), yb = Math.max(ya + 1, Math.floor(y0 + (y1 - y0) * (j + 1) / N));
      let t = 0, n = 0; for (let y = ya; y < yb && y < h; y++) for (let x = xa; x < xb && x < w; x++) { t += gray[y * w + x]; n++; }
      s[j * N + i] = n ? t / n : 0; mean += s[j * N + i];
    }
    mean /= N * N; for (let k = 0; k < s.length; k++) s[k] -= mean;
    return s;
  }
  const sigDiff = (a, b) => { if (!a || !b) return 255; let d = 0; for (let k = 0; k < a.length; k++) d += Math.abs(a[k] - b[k]); return d / a.length; };
  const quadMove = (a, b) => (!a || !b ? 1 : Math.max(...a.map((p, i) => Math.hypot(p[0] - b[i][0], p[1] - b[i][1]))));
  root.DMDoc = { detect, detectBlob: detect, detectLines, signature, sigDiff, quadMove };
})(typeof self !== "undefined" ? self : globalThis);

export default globalThis.DMDoc;
