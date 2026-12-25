/* TRAPO's cloth, live in the page.
   A port of Source/ui/ClothScene.cpp (0.6.1): the same verlet cloth, the same speaker and weight, the pencil look.
   If the plugin's scene changes, change it here too.

   const c = new TrapoCloth(canvas, { eyes: true, paper: true, floor: true });
   c.set({ fabric: "wool", thickness: 0.4, press: 0, lifted: false });
   c.level = () => 0..1.5   (called every step while it runs)
   c.drop()  throws a fresh cloth · c.puff(0..1)  a little lift, like a hit */
(() => {
  "use strict";
  const N = 23, SIZE = 3.4, HX = 0.45, HZ = 0.4, TOP = 1.2, NP = N * N;
  const FAB = ["silk", "cotton", "wool", "felt", "denim"];
  const PHYS = [[0.10, 0.02, 0.992], [0.35, 0.12, 0.985], [0.55, 0.25, 0.980], [0.90, 0.70, 0.970], [0.75, 0.45, 0.975]];   // stiff, bend, damp
  const BASE = [[230, 198, 187], [242, 238, 229], [204, 157, 98], [143, 112, 116], [85, 105, 138]];
  const SHEET = [255, 253, 249], GRAPHITE = [60, 58, 56], INK = [42, 38, 34], WHITE = [255, 255, 255];
  const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
  const hash = n => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
  const mix = (a, b, t) => { t = clamp(t, 0, 1); return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; };
  // the night version of a colour: light and dark swap, the hue stays (Theme::nightColour)
  const nightOf = c => {
    const L = (Math.max(c[0], c[1], c[2]) + Math.min(c[0], c[1], c[2])) / 510, k = (0.155 + 0.775 * (1 - L) - L) * 255;
    return [clamp(c[0] + k, 0, 255), clamp(c[1] + k, 0, 255), clamp(c[2] + k, 0, 255)];
  };
  const isNight = () => document.documentElement.dataset.theme === "night";
  const LIGHT = (() => { const v = [-0.4, 0.8, 0.45], l = Math.hypot(...v); return v.map(x => x / l); })();
  const H33 = new Float32Array(NP * 3), H13 = new Float32Array(NP), HP = new Float32Array(NP);
  for (let i = 0; i < NP; i++) { H13[i] = hash(i * 1.3); H33[i] = hash(i * 1.9); HP[i] = hash(i); }

  class TrapoCloth {
    constructor(canvas, opts = {}) {
      this.cv = canvas; this.g = canvas.getContext("2d");
      this.o = Object.assign({ eyes: true, paper: true, floor: true, unit: 494, cx: 0.5, cy: 0.49, zoom: 1, liftH: 1.5, bare: false, maxDpr: 2, still: false, texture: 0.4, softness: 0.3 }, opts);
      this.fabric = 2; this.thickness = 0.4; this.press = 0; this.lifted = false;
      this.yaw = opts.yaw == null ? -0.55 : opts.yaw; this.pitch = 0.32; this.spin = 0;
      this.time = 0; this.env = 0; this.prev = 0; this.lift = 0; this.off = 0; this.kickNow = 0;
      this.wy = 2.4; this.wv = 0; this.wsink = 0; this.wsize = 0; this.gr = 0;
      this.level = null; this.look = [0, 0]; this.quiet = 0; this.acc = 0; this.last = 0; this.boilDrawn = -1;
      this.visible = false; this.raf = 0; this.dragging = false;
      this.p = new Float32Array(NP * 6);          // x y z, and where it was one step ago
      this.sx = new Float32Array(NP * 3); this.sy = new Float32Array(NP * 3); this.sz = new Float32Array(NP * 3);
      this.nr = new Float32Array(NP * 3); this.face = new Int8Array(NP);
      this.build();
      this.advance(3);
      if ("IntersectionObserver" in window) new IntersectionObserver(es => { this.visible = es[es.length - 1].isIntersecting; if (this.visible) this.wake(); }, { rootMargin: "80px" }).observe(canvas);
      else this.visible = true;
      new MutationObserver(() => { this.grain = null; this.draw(); }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      addEventListener("resize", () => this.draw());
      this.draw();
    }

    set(v) {
      const f = v.fabric == null ? this.fabric : typeof v.fabric === "string" ? FAB.indexOf(v.fabric) : v.fabric;
      const changed = f !== this.fabric;
      this.fabric = f;
      for (const k of ["thickness", "press", "lifted"]) if (v[k] != null) this[k] = v[k];
      if (changed) this.build();
      if (this.o.still) { this.advance(changed ? 3 : 1.2); this.draw(); } else this.wake();
    }
    drop() { this.build(); if (this.o.still) { this.advance(3); this.draw(); } else this.wake(); }
    puff(a) { this.kickNow = Math.max(this.kickNow, a); this.wake(); }
    advance(s) { for (let i = 0, n = Math.ceil(s * 60); i < n; i++) this.step(1 / 60); }

    build() {
      const p = this.p, s = SIZE / (N - 1);
      for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
        const a = (j * N + i) * 6, x = -SIZE / 2 + i * s, z = -SIZE / 2 + j * s;
        const y = 2.3 + 0.18 * (x * 0.3 - z * 0.2) + (hash(i * 31 + j) - 0.5) * 0.01;
        p[a] = p[a + 3] = x; p[a + 1] = p[a + 4] = y; p[a + 2] = p[a + 5] = z;
      }
      if (this.ca) return;                        // the threads only need measuring once
      const A = [], B = [], R = [], K = [];
      const add = (a, b, bend) => { const u = a * 6, v = b * 6; A.push(u); B.push(v); K.push(bend); R.push(Math.hypot(p[u] - p[v], p[u + 1] - p[v + 1], p[u + 2] - p[v + 2])); };
      const id = (a, b) => b * N + a;
      for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
        if (i < N - 1) add(id(i, j), id(i + 1, j), 0);
        if (j < N - 1) add(id(i, j), id(i, j + 1), 0);
        if (i < N - 1 && j < N - 1) { add(id(i, j), id(i + 1, j + 1), 0); add(id(i + 1, j), id(i, j + 1), 0); }
        if (i < N - 2) add(id(i, j), id(i + 2, j), 1);
        if (j < N - 2) add(id(i, j), id(i, j + 2), 1);
      }
      this.ca = Uint16Array.from(A); this.cb = Uint16Array.from(B); this.cr = Float32Array.from(R); this.ck = Uint8Array.from(K);
    }

    step(dt) {
      const [stiff, fbend, damp] = PHYS[this.fabric], p = this.p, th = this.thickness;
      this.time += dt;
      const level = clamp(this.level ? this.level(dt) : 0, 0, 1.5), rise = Math.max(0, level - this.prev);
      this.prev = level;
      this.env = Math.max(level, this.env * Math.exp(-dt / 0.33));
      const liftKick = Math.max(Math.min(1, rise * 3), this.kickNow) * (1 - stiff * 0.8) * (1 - this.o.softness * 0.55) * 0.05;
      this.kickNow = 0;
      this.lift += ((this.lifted ? 1 : 0) - this.lift) * Math.min(1, dt * 6);
      if (!this.dragging && Math.abs(this.spin) > 1e-4) { this.yaw += this.spin * dt; this.spin *= Math.exp(-dt * 2.6); }

      // the weight drops in with a small bounce, sinks as it squeezes, lifts away at 0
      const on = this.press > 0.001, k = on ? 160 : 60, c = on ? 9 : 14;
      this.wv += (((on ? 0 : 2.6) - this.wy) * k - this.wv * c) * dt; this.wy += this.wv * dt;
      if (on && this.wy < 0) { this.wy = 0; this.wv *= -0.35; }
      if (on) this.wsize += (0.8 + 0.45 * this.press - this.wsize) * Math.min(1, dt * 8);
      const db = 20 * Math.log10(level + 1e-4), sink = on ? clamp((db + 24) * 0.6 * this.press, 0, 12) / 12 * 0.07 : 0;
      this.wsink += (sink - this.wsink) * Math.min(1, dt * (sink > this.wsink ? 25 : 6));

      const h = dt / 2, bend = Math.min(0.95, fbend + th * 0.25), m = 0.03 + th * 0.02, kick = liftKick * h * 60, gy = -9.8 * h * h;
      const hx = HX + m, hz = HZ + m, top = TOP + m, L = NP * 6, { ca, cb, cr, ck } = this, nc = ca.length;
      const pin = this.wy < 0.05 && this.wsize > 0, px = 0.27 * this.wsize, pz = 0.21 * this.wsize;
      for (let it = 0; it < 2; it++) {
        for (let a = 0; a < L; a += 6) {
          const x = p[a], y = p[a + 1], z = p[a + 2];
          const nx = x + (x - p[a + 3]) * damp, ny = y + (y - p[a + 4]) * damp + gy, nz = z + (z - p[a + 5]) * damp;
          p[a + 3] = x; p[a + 4] = y; p[a + 5] = z; p[a] = nx; p[a + 1] = ny; p[a + 2] = nz;
          if (it === 0 && kick > 0 && ny > TOP - 0.05 && ny < TOP + 0.3 && Math.abs(nx) < HX + 0.25 && Math.abs(nz) < HZ + 0.25) p[a + 4] -= kick * (0.6 + HP[a / 6] * 0.8);
        }
        for (let r = 0; r < 5; r++) {
          for (let q = 0; q < nc; q++) {
            const a = ca[q], b = cb[q], dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2];
            const d = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-6, w = (d - cr[q]) / d * 0.5 * (ck[q] ? bend : 1);
            p[a] += dx * w; p[a + 1] += dy * w; p[a + 2] += dz * w; p[b] -= dx * w; p[b + 1] -= dy * w; p[b + 2] -= dz * w;
          }
          for (let a = 0; a < L; a += 6) {
            const ax = Math.abs(p[a]), az = Math.abs(p[a + 2]);
            if (ax < hx && az < hz && p[a + 1] < top) {
              const ex = hx - ax, ez = hz - az, ey = top - p[a + 1];
              if (ey <= ex && ey <= ez) { p[a + 1] = top; p[a + 3] = p[a] - (p[a] - p[a + 3]) * 0.3; p[a + 5] = p[a + 2] - (p[a + 2] - p[a + 5]) * 0.3; }
              else if (ex < ez) p[a] = p[a] < 0 ? -hx : hx; else p[a + 2] = p[a + 2] < 0 ? -hz : hz;
            }
            if (pin && ax < px && az < pz && p[a + 1] > top) { p[a + 1] = top; p[a + 4] = top; }
            if (p[a + 1] < m * 0.5) { p[a + 1] = m * 0.5; p[a + 3] = p[a] - (p[a] - p[a + 3]) * 0.15; p[a + 5] = p[a + 2] - (p[a + 2] - p[a + 5]) * 0.15; }
          }
        }
      }
      const my = p[((N >> 1) * N + (N >> 1)) * 6 + 1], gone = my > 3.5 || my < TOP - 0.3 || !isFinite(my);
      this.off = gone ? this.off + dt : 0;
      if (this.off > 0.7) { this.off = 0; this.build(); }
    }

    wake() { this.quiet = 0; if (!this.raf && this.visible && !this.o.still) { this.last = 0; this.raf = requestAnimationFrame(t => this.tick(t)); } }
    tick(now) {
      this.raf = 0;
      if (!this.visible) return;
      const dt = this.last ? Math.min(0.05, (now - this.last) / 1000) : 1 / 60; this.last = now;
      let dirty = false;
      if (this.quiet < 45) {
        this.acc += dt;
        while (this.acc >= 1 / 60 - 1e-4) {        // fixed steps: the same cloth on 60 and 120 Hz screens
          this.acc -= 1 / 60; this.step(1 / 60); dirty = true;
          let mo = 0; const p = this.p;
          for (let a = 0; a < p.length; a += 6) mo = Math.max(mo, Math.abs(p[a] - p[a + 3]) + Math.abs(p[a + 1] - p[a + 4]) + Math.abs(p[a + 2] - p[a + 5]));
          const busy = this.prev > 0.01 || this.dragging || Math.abs(this.spin) > 0.01 || Math.abs(this.lift - (this.lifted ? 1 : 0)) > 0.01 || (this.press > 0.001 ? this.wy > 0.001 || Math.abs(this.wv) > 0.01 : this.wy < 2.4);
          this.quiet = busy || mo > 2e-4 ? 0 : this.quiet + 1;
        }
      } else {                                     // settled: only the pencil line keeps breathing
        this.time += dt;
        if (this.level && this.level(dt) > 0.01) this.quiet = 0;
      }
      if (dirty || Math.floor(this.time * 6) !== this.boilDrawn) this.draw();
      this.raf = requestAnimationFrame(t => this.tick(t));
    }

    draw() {
      const cv = this.cv, cw = cv.clientWidth, ch = cv.clientHeight;
      if (!cw || !ch) return;
      const dpr = Math.min(this.o.maxDpr, devicePixelRatio || 1), pw = Math.round(cw * dpr), ph = Math.round(ch * dpr);
      if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; this.grain = null; }
      const g = this.g, W = this.o.unit, S = pw / W, H = ph / S, F = W * 0.95 * this.o.zoom, th = this.thickness, tex = this.o.texture, night = isNight();
      const boil = this.boilDrawn = Math.floor(this.time * 6), p = this.p;
      const css = (c, a) => { if (night) c = nightOf(c); return `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a.toFixed(3)})`; };
      g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, pw, ph);
      if (this.o.paper) {
        if (!this.grain) {
          const t = document.createElement("canvas"); t.width = t.height = 320; const q = t.getContext("2d"); let s = 11; const r = () => (s = s * 16807 % 2147483647) / 2147483647;
          for (let i = 0; i < 1400; i++) { q.fillStyle = css([80, 72, 64], (6 + r() * 11) / 255); q.fillRect(r() * 320, r() * 320, 2 + r() * 3, 2); }
          this.grain = g.createPattern(t, "repeat");
        }
        g.fillStyle = css(SHEET, 1); g.fillRect(0, 0, pw, ph); g.fillStyle = this.grain; g.fillRect(0, 0, pw, ph);
      }
      g.setTransform(S, 0, 0, S, 0, 0); g.lineCap = "butt"; g.lineJoin = "round";
      const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw), cp = Math.cos(this.pitch), sp = Math.sin(this.pitch), H0 = H * this.o.cy;
      const P = (x, y, z) => { y -= 0.62; const x1 = x * cy - z * sy, z1 = x * sy + z * cy, zv = 6.2 - (y * sp + z1 * cp); return [W * this.o.cx + F * x1 / zv, H0 - F * (y * cp - z1 * sp) / zv, zv]; };
      const seg = (x0, y0, x1, y1) => { g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); };
      const line = (ax, ay, bx, by, w, style, seed) => {        // drawn twice, a little off, like a pencil
        g.strokeStyle = style;
        for (let r = 0; r < 2; r++) {
          const o = (hash(seed * 1.7 + r * 9 + boil) - 0.5) * 2.4, o2 = (hash(seed * 2.3 + r * 5 + boil) - 0.5) * 2.4;
          g.lineWidth = r ? 0.8 : w; seg(ax + o, ay - o2, bx - o2, by + o);
        }
      };
      if (this.o.floor) {
        const c = css(GRAPHITE, 0.18);
        for (let i = -3; i <= 3; i++) {
          let a = P(i * 0.6, 0, -2.2), b = P(i * 0.6, 0, 2.2); line(a[0], a[1], b[0], b[1], 1.2, c, 300 + i);
          a = P(-2.2, 0, i * 0.6); b = P(2.2, 0, i * 0.6); line(a[0], a[1], b[0], b[1], 1.2, c, 400 + i);
        }
      }
      g.beginPath();
      for (let i = 0; i <= 32; i++) { const an = i / 16 * Math.PI, q = P(Math.cos(an) * 1.55, 0.001, Math.sin(an) * 1.45); i ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1]); }
      g.fillStyle = css(INK, 0.1 * (1 - this.lift * 0.5)); g.fill();

      // ---- the cloth: normals, then one to three layers of it ----
      const L = this.lift, liftY = L * L * (3 - 2 * L) * this.o.liftH, nr = this.nr, { sx, sy: syy, sz, face } = this;
      for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
        const l = (j * N + Math.max(0, i - 1)) * 6, r = (j * N + Math.min(N - 1, i + 1)) * 6, u = (Math.max(0, j - 1) * N + i) * 6, d = (Math.min(N - 1, j + 1) * N + i) * 6;
        const ux = p[r] - p[l], uy = p[r + 1] - p[l + 1], uz = p[r + 2] - p[l + 2], vx = p[d] - p[u], vy = p[d + 1] - p[u + 1], vz = p[d + 2] - p[u + 2];
        let x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx; const ln = Math.hypot(x, y, z) + 1e-6, a = j * N + i, c = a * 6;
        const s = (x * p[c] + y * (p[c + 1] - 0.6) + z * p[c + 2] < 0 ? -1 : 1) / ln;
        nr[a * 3] = x * s; nr[a * 3 + 1] = y * s; nr[a * 3 + 2] = z * s;
      }
      const layers = th > 0.67 ? 2 : th > 0.34 ? 1 : 0, quads = [], shade = this.shade || (this.shade = new Float32Array(NP));
      for (let a = 0; a < NP; a++) shade[a] = Math.abs(nr[a * 3] * LIGHT[0] + nr[a * 3 + 1] * LIGHT[1] + nr[a * 3 + 2] * LIGHT[2]);
      for (let k = this.o.bare ? -1 : layers; k >= 0; k--) {
        const o = 0.035 * k, K = k * NP;
        for (let a = 0; a < NP; a++) { const c = a * 6, q = P(p[c] + nr[a * 3] * o, p[c + 1] + liftY + nr[a * 3 + 1] * o, p[c + 2] + nr[a * 3 + 2] * o); sx[K + a] = q[0]; syy[K + a] = q[1]; sz[K + a] = q[2]; }
        for (let j = 0; j < N - 1; j++) for (let i = 0; i < N - 1; i++) {
          const a = j * N + i, A = K + a, B = A + 1, C = A + N, D = C + 1;
          if (k === layers) face[a] = (sx[B] - sx[A]) * (syy[C] - syy[A]) - (syy[B] - syy[A]) * (sx[C] - sx[A]) > 0 ? 1 : -1;
          quads.push({ K, a, i, j, in: k !== layers, z: (sz[A] + sz[B] + sz[C] + sz[D]) / 4, s: (shade[a] + shade[a + 1] + shade[a + N] + shade[a + N + 1]) / 4 });
        }
      }
      quads.sort((a, b) => b.z - a.z);
      const alpha = (0.3 + 0.7 * th) * (1 - L * 0.35), qf = this.fabric, base = mix(SHEET, BASE[qf], 0.45);
      const fillOut = css(base, alpha), fillIn = css(base, alpha * 0.55), outline = css(GRAPHITE, 0.85), fuzz = css(GRAPHITE, 0.35), dots = css(GRAPHITE, 0.4), stitch = css([190, 140, 50], 0.9);
      const hatchCss = []; for (let i = 0; i <= 20; i++) hatchCss.push(css(GRAPHITE, 0.16 + i / 20 * 0.27));
      const jx = this.jx || (this.jx = new Float32Array(NP + 1)); for (let a = 0; a <= NP; a++) jx[a] = (hash(a * 13.7 + boil) - 0.5) * 1.6;
      const edge = (q, di, dj) => { const i = q.i + di, j = q.j + dj; return i < 0 || j < 0 || i > N - 2 || j > N - 2 || face[j * N + i] !== face[q.a]; };
      const drawQuad = q => {
        const a = q.a, A = q.K + a, B = A + 1, C = A + N, D = C + 1;
        const x0 = sx[A] + jx[a], y0 = syy[A] + jx[a + 1], x1 = sx[B] + jx[a + 1], y1 = syy[B] + jx[a + 2], x2 = sx[D] + jx[a + N + 1], y2 = syy[D] + jx[Math.min(NP, a + N + 2)], x3 = sx[C] + jx[a + N], y3 = syy[C] + jx[a + N + 1];
        g.fillStyle = q.in ? fillIn : fillOut;
        g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.lineTo(x2, y2); g.lineTo(x3, y3); g.closePath(); g.fill();
        const dark = 1 - q.s, hatches = q.in ? (dark > 0.5 ? 1 : 0) : Math.round(dark * 3.2);
        if (hatches) {
          g.strokeStyle = hatchCss[clamp(Math.round(dark * 20), 0, 20)]; g.lineWidth = 0.8; g.beginPath();
          for (let h = 1; h <= hatches; h++) {
            const t = h / (hatches + 1);
            g.moveTo(x0 + (x3 - x0) * t, y0 + (y3 - y0) * t); g.lineTo(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t);
            if (dark > 0.65) { g.moveTo(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t); g.lineTo(x3 + (x2 - x3) * t, y3 + (y2 - y3) * t); }
          }
          g.stroke();
        }
        if (qf === 4 && !q.in && (q.j === 1 || q.j === N - 3)) { g.strokeStyle = stitch; g.lineWidth = 1.3; g.setLineDash([5, 4]); seg(x0, y0, x1, y1); g.setLineDash([]); }
        if (qf === 2 && H13[a] < tex) { g.strokeStyle = fuzz; g.lineWidth = 0.9; g.beginPath(); g.moveTo(x0, y0); g.quadraticCurveTo(x2, y0 - 3, x1, y1); g.stroke(); }
        if (qf === 3 && H33[a] < 0.3 + tex * 0.5) { g.fillStyle = dots; g.fillRect((x0 + x2) / 2, (y0 + y2) / 2, 1.5, 1.5); }
        if (!q.in) {
          if (edge(q, 0, -1)) line(x0, y0, x1, y1, 1.4, outline, a * 4);
          if (edge(q, 0, 1)) line(x3, y3, x2, y2, 1.4, outline, a * 4 + 1);
          if (edge(q, -1, 0)) line(x0, y0, x3, y3, 1.4, outline, a * 4 + 2);
          if (edge(q, 1, 0)) line(x1, y1, x2, y2, 1.4, outline, a * 4 + 3);
        }
      };

      const FACES = [[3, 2, 6, 7], [1, 0, 4, 5], [0, 3, 7, 4], [2, 1, 5, 6], [7, 6, 5, 4]];
      const poly = q => { g.beginPath(); q.forEach((v, i) => i ? g.lineTo(v[0], v[1]) : g.moveTo(v[0], v[1])); g.closePath(); };
      const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      const seen = v => FACES.map((f, n) => ({ n, f: f.map(i => v[i]) }))
        .filter(({ f: [A, B, C] }) => (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]) < 0)
        .sort((a, b) => b.f.reduce((s, q) => s + q[2], 0) - a.f.reduce((s, q) => s + q[2], 0));
      const spkInk = css(GRAPHITE, 0.9);
      const drawSpeaker = () => {
        const v = [[-HX, 0, -HZ], [HX, 0, -HZ], [HX, 0, HZ], [-HX, 0, HZ], [-HX, TOP, -HZ], [HX, TOP, -HZ], [HX, TOP, HZ], [-HX, TOP, HZ]].map(c => P(...c));
        let front = false;
        seen(v).forEach(({ n, f }, idx) => {
          if (n === 0) front = true;
          poly(f); g.fillStyle = css(mix([239, 231, 216], INK, idx * 0.06), 1); g.fill();
          if (n !== 0) for (let h = 1; h < 9; h++) { const a = lerp(f[0], f[1], h / 9), b = lerp(f[3], f[2], h / 9); line(a[0], a[1], b[0], b[1], 0.7, css(GRAPHITE, 0.3), 900 + h + idx * 20); }
          for (let e = 0; e < 4; e++) { const a = f[e], b = f[(e + 1) % 4]; line(a[0], a[1], b[0], b[1], 1.6, spkInk, 700 + idx * 8 + e); }
        });
        if (!front) return;
        const pump = Math.min(1, this.env); g.strokeStyle = spkInk; g.lineWidth = 1.7;
        for (const [y, r] of [[0.88, 0.13 * (1 + pump * 0.12)], [0.88, 0.03], [0.4, 0.27 * (1 + pump * 0.12)], [0.4, 0.14 * (1 + pump * 0.18)], [0.4, 0.035]]) {
          g.beginPath(); for (let q = 0; q <= 28; q++) { const an = q / 14 * Math.PI, c = P(Math.cos(an) * r, y + Math.sin(an) * r, HZ + 0.002); q ? g.lineTo(c[0], c[1]) : g.moveTo(c[0], c[1]); } g.closePath(); g.stroke();
        }
      };
      const zs = P(0, 0.6, 0)[2]; let drawn = false;
      for (const q of quads) { if (!drawn && q.z < zs) { drawSpeaker(); drawn = true; } drawQuad(q); }
      if (!drawn) drawSpeaker();

      if (this.wy < 2.4 && this.wsize > 0.01) {     // the cast-iron weight
        const s = this.wsize, b = TOP + 0.03 + th * 0.06 + this.wy + liftY - this.wsink, bx = 0.27 * s, bz = 0.21 * s, tx = 0.17 * s, tz = 0.13 * s, hg = 0.3 * s;
        const v = [[-bx, b, -bz], [bx, b, -bz], [bx, b, bz], [-bx, b, bz], [-tx, b + hg, -tz], [tx, b + hg, -tz], [tx, b + hg, tz], [-tx, b + hg, tz]].map(c => P(...c));
        const c0 = P(0, b - 0.005, 0), rr = F / c0[2] * bx * 1.5;
        g.fillStyle = css(INK, 0.18 * clamp(1 - this.wy, 0, 1)); g.beginPath(); g.ellipse(c0[0], c0[1], rr, rr * 0.35, 0, 0, 7); g.fill();
        seen(v).forEach(({ n, f }, idx) => {
          poly(f); g.fillStyle = css(mix([228, 220, 205], INK, n === 4 ? 0.05 : 0.12 + idx * 0.08), 1); g.fill();
          if (n !== 4) for (let h = 1; h < 6; h++) { const a = lerp(f[0], f[3], h / 6), q = lerp(f[1], f[2], h / 6); line(a[0], a[1], q[0], q[1], 0.7, css(GRAPHITE, 0.35), 1200 + h + idx * 10); }
          for (let e = 0; e < 4; e++) { const a = f[e], q = f[(e + 1) % 4]; line(a[0], a[1], q[0], q[1], 1.5, spkInk, 1100 + idx * 8 + e); }
        });
        g.beginPath(); for (let q = 0; q <= 16; q++) { const an = Math.PI * q / 16, c = P(-Math.cos(an) * tx * 0.62, b + hg + Math.sin(an) * 0.11 * s, 0); q ? g.lineTo(c[0], c[1]) : g.moveTo(c[0], c[1]); }
        const hw = F / v[4][2] * 0.035 * s; g.lineCap = "round"; g.strokeStyle = spkInk; g.lineWidth = hw + 1.5; g.stroke(); g.strokeStyle = css([216, 208, 194], 1); g.lineWidth = Math.max(1, hw - 0.9); g.stroke();
      }

      if (this.o.eyes && !this.o.bare && L < 0.5) {                 // ghost eyes, on whichever side faces you
        const dx = Math.sin(this.yaw), dz = Math.cos(this.yaw), side = Math.abs(dx) > Math.abs(dz);
        const fx = side ? Math.sign(dx) * (HX + 0.05) : 0, fz = side ? 0 : Math.sign(dz) * (HZ + 0.05), o2 = 0.02 + th * 0.07;
        const blink = this.time % 3.6 < 0.13 ? 0.12 : 1, squash = 1 - Math.min(1, this.env) * 0.25;
        for (const sg of [-1, 1]) {
          const ex = fx + (side ? 0 : sg * 0.17), ez = fz + (side ? sg * 0.17 : 0); let best = -1, nd = 0.12;
          for (let a = 0; a < p.length; a += 6) { const d = (p[a] - ex) ** 2 + (p[a + 1] - 0.98) ** 2 + (p[a + 2] - ez) ** 2; if (d < nd) { nd = d; best = a; } }
          if (best < 0) continue;
          const q = P(p[best] + (side ? Math.sign(fx) * o2 : 0), p[best + 1] + liftY, p[best + 2] + (side ? 0 : Math.sign(fz) * o2)), sc = F / q[2];
          const lx = this.look[0], ly = this.look[1], X = q[0] + lx * 0.02 * sc, Y = q[1] + ly * 0.02 * sc;
          g.fillStyle = css(GRAPHITE, 1); g.beginPath(); g.ellipse(X, Y, 0.055 * sc, 0.085 * sc * blink * squash, 0, 0, 7); g.fill();
          if (blink > 0.5) { g.fillStyle = css(WHITE, 1); g.beginPath(); g.arc(X + (lx * 0.024 - 0.012 * (1 - Math.abs(lx))) * sc, Y + (ly * 0.038 - 0.03 * (1 - Math.abs(ly))) * sc, 0.017 * sc, 0, 7); g.fill(); }
        }
      }
    }

    // drag to turn it, let go and it coasts; up and down tilts (mouse only, so phones can still scroll)
    drag(el) {
      let last = null;
      el.style.touchAction = "pan-y"; el.style.cursor = "grab";
      el.addEventListener("pointerdown", e => { last = { x: e.clientX, y: e.clientY, t: e.timeStamp }; this.dragging = true; this.spin = 0; el.setPointerCapture(e.pointerId); el.style.cursor = "grabbing"; this.wake(); });
      el.addEventListener("pointermove", e => {
        if (!last) return;
        const dx = (e.clientX - last.x) * 0.01, dt = Math.max(8, e.timeStamp - last.t) / 1000;
        this.yaw += dx; if (e.pointerType === "mouse") this.pitch = clamp(this.pitch + (e.clientY - last.y) * 0.006, 0.05, 1.1);
        this.spin = this.spin * 0.6 + clamp(dx / dt, -9, 9) * 0.4; last = { x: e.clientX, y: e.clientY, t: e.timeStamp };
        if (this.o.still) this.draw();
      });
      const end = e => { if (last && e.timeStamp - last.t > 80) this.spin = 0; last = null; this.dragging = false; el.style.cursor = "grab"; };
      el.addEventListener("pointerup", end); el.addEventListener("pointercancel", end);
    }
    lookAt(x, y) {                                 // the eyes follow the pointer
      const r = this.cv.getBoundingClientRect(), dx = x - (r.left + r.width * this.o.cx), dy = y - (r.top + r.height * (this.o.cy - 0.04)), d = Math.hypot(dx, dy) + 1, k = Math.min(1, d / 160) / d;
      this.look = [dx * k, dy * k];
      if (this.visible && this.quiet >= 45 && !this.o.still) this.boilDrawn = -1;
    }
  }
  window.TrapoCloth = TrapoCloth;
})();
