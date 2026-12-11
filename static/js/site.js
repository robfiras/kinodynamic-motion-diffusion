/* Project page script. No dependencies.
   - hero: background mosaic, small file on narrow screens, poster only with reduced motion
   - clips play while in view and pause when scrolled away (preload none, posters first)
   - "same start, same goal" viewer for the Ardy comparisons
   - method: one planning step as a loop (SVG) and the rolling window (canvas), on one clock
   - click a clip to see it large; sticky nav marks the current section; BibTeX copy */
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------- hero background ---------- */
  const bg = $(".hero-bg");
  if (bg) {
    const small = innerWidth * (devicePixelRatio || 1) < 1100 || navigator.connection?.saveData;
    if (!still) {
      bg.src = small ? bg.dataset.small : bg.dataset.large;
      bg.play().catch(() => {});
      // Pause the background once the hero is out of view.
      new IntersectionObserver(([e]) => (e.isIntersecting ? bg.play().catch(() => {}) : bg.pause()))
        .observe($(".hero"));
    }
  }

  /* ---------- clips play only while in view ---------- */
  const seen = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const v = e.target;
      if (e.isIntersecting) { if (!still) v.play().catch(() => {}); }
      else v.pause();
    }
  }, { threshold: 0.35 });
  $$("video[data-lazy]").forEach((v) => { v.muted = true; seen.observe(v); });

  /* ---------- same start, same goal ---------- */
  const stage = $("#stage video"), cap = $("#case-cap");
  const pick = (b) => {
    $$(".case").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
    stage.pause();
    stage.poster = b.dataset.poster;
    stage.replaceChildren(Object.assign(document.createElement("source"), { src: b.dataset.src, type: "video/mp4" }));
    stage.load();
    if (!still) stage.play().catch(() => {});
    $("p", cap).innerHTML = b.dataset.text;
    $(".meta", cap).textContent = b.dataset.meta;
    $$("#stage .trk").forEach((t) => (t.textContent = b.dataset.tracker));   // both halves use the same tracker
  };
  $$(".case").forEach((b) => b.addEventListener("click", () => pick(b)));
  const first = $(".case[aria-selected='true']");
  if (first) { $("p", cap).innerHTML = first.dataset.text; $(".meta", cap).textContent = first.dataset.meta; }

  /* ---------- lightbox ---------- */
  const lb = $("#lb"), lbv = $("#lb video"), lbp = $("#lb p");
  const open = (v, text) => {
    const src = v.currentSrc || $("source", v)?.src;
    if (!src || !lb.showModal) return;
    lbv.poster = v.poster;
    lbv.src = src;
    lbp.textContent = text || "";
    lb.showModal();
    lbv.play().catch(() => {});
  };
  $$(".zoomable video, #stage video").forEach((v) => v.addEventListener("click", () => {
    const fig = v.closest("figure");
    const text = fig?.id === "stage" ? $("#case-cap p")?.textContent
      : fig?.querySelector("figcaption")?.textContent || fig?.querySelector(".tag")?.textContent || "";
    open(v, text.replace(/\s+/g, " ").trim());
  }));
  if (lb) {
    lb.addEventListener("close", () => { lbv.pause(); lbv.removeAttribute("src"); lbv.load(); });
    lb.addEventListener("click", (e) => { if (e.target === lb) lb.close(); });
    $(".close", lb).addEventListener("click", () => lb.close());
  }

  /* ---------- nav: mark the section in view ---------- */
  const links = new Map($$(".nav a[href^='#']").map((a) => [a.getAttribute("href").slice(1), a]));
  const spy = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) {
      links.forEach((a) => a.classList.remove("on"));
      links.get(e.target.id)?.classList.add("on");
    }
  }, { rootMargin: "-45% 0px -50% 0px" });
  $$("section[id]").forEach((s) => links.has(s.id) && spy.observe(s));

  /* ---------- one planning step (method) ----------
     One cycle of the figure is one planning step: steer (request and RVG), denoise (every
     block one level lower), emit (the clean block goes to the tracker) and observe and shift
     (state and reward return, fresh noise at the horizon). The clock runs while the figure is
     in view. */
  const PH = [1.7, 1.5, 1.5, 1.5];                       // seconds: steer, denoise, emit, shift
  const CYC = PH.reduce((a, b) => a + b, 0);
  const ease = (p) => (p < 0.5 ? 2 * p * p : 1 - 2 * (1 - p) * (1 - p));
  const phaseAt = (time) => {
    const c = Math.floor(time / CYC);
    let u = time - c * CYC, ph = 0;
    while (ph < 3 && u >= PH[ph]) { u -= PH[ph]; ph += 1; }
    return { c, ph, p: ease(Math.min(1, u / PH[ph])) };
  };
  const clock = (() => {
    const subs = [];
    let t = 0.3, last = null, raf = 0;
    const tick = (now) => {
      if (last !== null) t += Math.min(0.25, (now - last) / 1000);
      last = now;
      const live = subs.filter((x) => x.shown);
      live.forEach((x) => x.draw(t, now));
      raf = live.length ? requestAnimationFrame(tick) : 0;
    };
    return {
      get t() { return t; },
      add(el, draw) {
        const x = { draw, shown: false };
        subs.push(x);
        if (still) return;
        new IntersectionObserver(([e]) => {
          x.shown = e.isIntersecting;
          if (x.shown && !raf) { last = null; raf = requestAnimationFrame(tick); }
        }).observe(el);
      },
    };
  })();

  /* The figure follows panel (b) of the method overview in the paper. A frame "trained" with
     the critic and the policy, a frame "frozen" with the world model and the tracker, the noise
     edit and the request going down, the next 0.2 s going from the world model to the tracker,
     state and reward returning on the left. Inside the world model, its window is live: five
     blocks of 0.2 s, clean at present and pure noise at the horizon. The poses are the real
     run of the video above, one per block (scripts/make_web_window.py). */
  const roll = $("#roll");
  if (roll) rollingWindow(roll);

  function rollingWindow(fig) {
    const cv = $("canvas", fig), ctx = cv.getContext("2d"), items = $$(".phases li", fig);
    const S = { cols: +fig.dataset.cols, w: +fig.dataset.w, h: +fig.dataset.h, n: +fig.dataset.count };
    const sheet = new Image();
    sheet.src = fig.dataset.sprites;
    const W = 620, H = 520, B = 5;                       // logical size, blocks per window
    const C = { ink: "#15171a", muted: "#6b7079", paper: "#fbfbf8", wash: "#edf2fd", exec: "#eceee9",
                plan: "rgba(96, 140, 240, 0.5)", goal: "#3fae66", req: "#2f8f52", rvg: "#e0782f", rvgText: "#b9571a",
                rvgWash: "#fdf1e7", frozen: "#2b4c9b", tracker: "#6d86bd" };
    const FX = 96, FW = 512;                             // the two frames
    const TR = { x: FX, y: 14, w: FW, h: 78 }, FZ = { x: FX, y: 150, w: FW, h: 356 };
    const CR = { x: 110, y: 30, w: 240, h: 48 }, PO = { x: 362, y: 30, w: 232, h: 48 };
    const WM = { x: 110, y: 166, w: 484, h: 206 }, PN = { x: 122, y: 214, w: 460, h: 146 };
    const TK = { x: 110, y: 410, w: 484, h: 82 };
    const BW = 84, BH = 116, BY = 222, slot = (k) => 130 + k * 90;
    const TH = { x: 130, y: 416, w: 84, h: 70 };         // in the tracker: what the robot executes
    let K = 1;                                           // bitmap pixels per logical unit, set when drawing
    const mid = (r) => r.y + r.h / 2;
    const A = {                                           // the four arrows
      rvg: [[CR.x + CR.w / 2, CR.y + CR.h], [CR.x + CR.w / 2, WM.y - 2]],
      req: [[PO.x + PO.w / 2, PO.y + PO.h], [PO.x + PO.w / 2, WM.y - 2]],
      out: [[236, WM.y + WM.h], [236, TK.y - 2]],
      back: [[TK.x, mid(TK)], [64, mid(TK)], [64, mid(CR)], [CR.x - 2, mid(CR)]],
    };
    const mono = (px, w = 500) => `${w} ${px}px "IBM Plex Mono", ui-monospace, monospace`;
    const sans = (px, w = 400) => `${w} ${px}px "IBM Plex Sans", system-ui, sans-serif`;

    // noise texture, drawn once: the figure moves only where the window moves
    const noise = document.createElement("canvas");
    noise.width = noise.height = 64;
    const nctx = noise.getContext("2d"), nimg = nctx.createImageData(64, 64);
    const reseed = () => {
      for (let i = 0; i < nimg.data.length; i += 4) {
        const v = Math.random();
        nimg.data[i] = 120 + v * 120; nimg.data[i + 1] = 145 + v * 100; nimg.data[i + 2] = 215 + v * 40; nimg.data[i + 3] = 255;
      }
      nctx.putImageData(nimg, 0, 0);
    };
    reseed();

    // poses tinted in the blue of the plan, cached per block
    const tinted = new Map();
    const src = (s) => [(s % S.cols) * S.w, Math.floor(s / S.cols) * S.h];
    const tint = (s) => {
      if (tinted.has(s)) return tinted.get(s);
      const c = document.createElement("canvas");
      c.width = S.w; c.height = S.h;
      const g = c.getContext("2d"), [sx, sy] = src(s);
      g.drawImage(sheet, sx, sy, S.w, S.h, 0, 0, S.w, S.h);
      g.globalCompositeOperation = "source-atop";
      g.fillStyle = C.plan;
      g.fillRect(0, 0, S.w, S.h);
      tinted.set(s, c);
      return c;
    };
    const ready = () => sheet.complete && sheet.naturalWidth > 0;

    const box = (x, y, w, h, r = 4) => { ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h); };
    const text = (s, x, y, font, color, align = "left") => {
      ctx.font = font; ctx.fillStyle = color; ctx.textAlign = align; ctx.fillText(s, x, y);
    };

    // a frame with its tag on the upper right corner
    function frame(r, stroke, fill, tag, tagColor) {
      ctx.save();
      box(r.x, r.y, r.w, r.h, 10); ctx.fillStyle = fill; ctx.fill();
      ctx.lineWidth = 1.5; ctx.strokeStyle = stroke; ctx.stroke();
      ctx.font = mono(12);
      const pw = ctx.measureText(tag).width + 22, px = r.x + r.w - 14 - pw;
      box(px, r.y - 11, pw, 22, 11); ctx.fillStyle = C.paper; ctx.fill(); ctx.stroke();
      text(tag, px + pw / 2, r.y + 4, mono(12), tagColor, "center");
      ctx.restore();
    }

    // a filled box with a title and a line below it
    function part(r, fill, title, sub, x) {
      ctx.save();
      box(r.x, r.y, r.w, r.h, 6); ctx.fillStyle = fill; ctx.fill();
      const centred = x === undefined, tx = centred ? r.x + r.w / 2 : x, ty = centred ? mid(r) - 3 : r.y + 24;
      text(title, tx, ty, sans(16, 600), "#fff", centred ? "center" : "left");
      text(sub, tx, ty + 18, sans(13), "rgba(255, 255, 255, .93)", centred ? "center" : "left");
      ctx.restore();
    }

    // an arrow along a polyline
    function arrow(pts, color, a) {
      const [x1, y1] = pts[pts.length - 2], [x2, y2] = pts[pts.length - 1];
      const t = Math.atan2(y2 - y1, x2 - x1);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.strokeStyle = ctx.fillStyle = color;
      ctx.lineWidth = 2; ctx.lineJoin = "round";
      ctx.beginPath();
      pts.forEach(([x, y], i) => (i ? ctx.lineTo(i === pts.length - 1 ? x - 5 * Math.cos(t) : x, i === pts.length - 1 ? y - 5 * Math.sin(t) : y) : ctx.moveTo(x, y)));
      ctx.stroke();
      ctx.translate(x2, y2); ctx.rotate(t);
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(-9, -4.5); ctx.lineTo(-9, 4.5); ctx.closePath(); ctx.fill();
      ctx.restore();
    }

    // one block: background, pose (tinted for the plan, plain once executed), noise on top
    function block(x, y, w, h, L, s, plan, a = 1) {
      if (a <= 0) return;
      ctx.save();
      ctx.globalAlpha = a;
      box(x, y, w, h, 3);
      ctx.fillStyle = plan ? C.wash : C.exec;
      ctx.fill();
      ctx.clip();
      if (ready() && s >= 0 && s < S.n) {
        const k = Math.min((w - 8) / S.w, (h - 8) / S.h), dw = S.w * k, dh = S.h * k;
        const dx = x + (w - dw) / 2, dy = y + h - dh - 4;
        ctx.globalAlpha = a * (1 - 0.75 * L);
        if (L > 0.02 && "filter" in ctx) ctx.filter = `blur(${(L * 3.2 * K).toFixed(2)}px)`;   // in bitmap pixels
        if (plan) ctx.drawImage(tint(s), dx, dy, dw, dh);
        else { const [sx, sy] = src(s); ctx.drawImage(sheet, sx, sy, S.w, S.h, dx, dy, dw, dh); }
        ctx.filter = "none";
      }
      if (L > 0) {
        ctx.globalAlpha = a * Math.min(1, 0.88 * Math.pow(L, 1.3));
        ctx.fillStyle = ctx.createPattern(noise, "repeat");
        ctx.fillRect(x, y, w, h);
      }
      ctx.restore();
    }

    function draw(time) {
      const { c, ph, p } = phaseAt(time);
      const base = c % (S.n - B);
      items.forEach((li, i) => li.classList.toggle("on", i === ph));

      const k = K = cv.width / W;
      ctx.setTransform(k, 0, 0, k, 0, 0);
      ctx.clearRect(0, 0, W, H);

      // trained on top, frozen below
      frame(TR, C.rvg, C.rvgWash, "trained", C.rvgText);
      frame(FZ, C.frozen, C.wash, "frozen", C.frozen);
      part(CR, C.rvg, "Critic", "learned by TD");
      part(PO, C.rvg, "Policy", "picks the request");
      part(WM, C.frozen, "World model", "F²OMO, a 1 s window in five blocks of 0.2 s", WM.x + 16);
      part(TK, C.tracker, "Tracker and robot", "execute it, with the robot's physics", TH.x + TH.w + 18);

      // the goal enters on the upper left
      ctx.save();
      box(10, 20, 48, 22, 11); ctx.fillStyle = C.goal; ctx.fill();
      text("goal", 34, 35, mono(12), "#fff", "center");
      ctx.restore();
      arrow([[58, 31], [FX - 3, 31]], C.goal, 1);

      // the loop, drawn still: only the window below moves
      arrow(A.rvg, C.rvg, 1); arrow(A.req, C.goal, 1); arrow(A.out, C.frozen, 1); arrow(A.back, C.frozen, 1);
      text("noise guidance (RVG)", A.rvg[0][0] + 11, 125, mono(12.5), C.rvgText);
      text("request", A.req[0][0] + 11, 125, mono(12.5), C.req);
      text("next 0.2 s", A.out[0][0] + 11, 395, mono(12.5), C.frozen);
      text("state,", 56, 250, mono(12.5), C.frozen, "right");
      text("reward", 56, 266, mono(12.5), C.frozen, "right");

      // inside the world model: its window
      ctx.save();
      box(PN.x, PN.y, PN.w, PN.h, 5); ctx.fillStyle = "#fff"; ctx.fill();
      text("now", slot(0), PN.y + PN.h - 7, mono(11.5), C.muted);
      text("+1 s", slot(4) + BW, PN.y + PN.h - 7, mono(11.5), C.muted, "right");
      text("noisier the further ahead", PN.x + PN.w / 2, PN.y + PN.h - 7, mono(11.5), C.muted, "center");
      ctx.restore();

      // in the tracker: the block emitted last, then the one emitted now
      const before = (base + S.n - B - 1) % (S.n - B);
      block(TH.x, TH.y, TH.w, TH.h, 0, before, false, ph === 2 ? 1 - p : ph === 3 ? 0 : 1);
      if (ph === 3) block(TH.x, TH.y, TH.w, TH.h, 0, base, false, 1);

      for (let j = B - 1; j >= 0; j--) {
        // the staircase 0, 1/4, 1/2, 3/4, 1: a clean leading block and four noisy ones
        let L = j / (B - 1), x = slot(j);
        if (ph === 1) L = Math.max(0, (j - p) / (B - 1));
        if (ph >= 2) L = Math.max(0, (j - 1) / (B - 1));
        if (j === 0 && ph === 2) {                       // the clean block goes down to the tracker
          const at = (u, v) => u + (v - u) * p;
          const r = [at(slot(0), TH.x), at(BY, TH.y), at(BW, TH.w), at(BH, TH.h)];
          block(...r, 0, base, true, 1 - p);
          block(...r, 0, base, false, p);
          continue;
        }
        if (j === 0 && ph === 3) continue;
        if (ph === 3) x = slot(j) + (slot(j - 1) - slot(j)) * p;
        block(x, BY, BW, BH, L, base + j, true);
      }
      if (ph === 3) block(slot(4), BY, BW, BH, 1, base + B, true, p);   // fresh noise

      // steer: the noise edit acts on the noisy blocks, the request on the newest frames
      if (ph === 0) {
        ctx.save();
        ctx.globalAlpha = 0.85 * Math.min(1, 4 * p, 4 * (1 - p));
        ctx.lineWidth = 2;
        ctx.strokeStyle = C.rvg;
        for (let j = 1; j < B; j++) { box(slot(j) + 1, BY + 1, BW - 2, BH - 2, 3); ctx.stroke(); }
        ctx.strokeStyle = C.goal;
        box(slot(4) + BW / 2 + 2, BY + 5, BW / 2 - 7, BH - 10, 2); ctx.stroke();
        ctx.restore();
      }
    }

    // size, play only while in view, and a still frame with reduced motion
    const size = () => {
      const r = Math.max(2, devicePixelRatio || 1), w = cv.getBoundingClientRect().width;
      cv.width = Math.round(w * r); cv.height = Math.round(cv.width * H / W);
      draw(clock.t);
    };
    new ResizeObserver(size).observe(cv);
    sheet.addEventListener("load", () => draw(clock.t));
    document.fonts?.ready.then(() => draw(clock.t));
    clock.add(cv, draw);
  }

  /* ---------- the window of F2OMO (world model) ----------
     After the overview figure of F2OMO in the paper. Time runs to the right, a column is a
     frame and a row a group of channels; the shade of a cell is the noise level of its frame.
     (a) Training, one window per cycle: a clean window is sampled, every frame is noised to its
     own level, and a request reveals a few entries. (b) Rollout: five blocks on the staircase
     0, 1/4, 1/2, 3/4, 1, with the request on the newest five frames; one step lowers every block
     by one level, emits the clean leading block, shifts and appends fresh noise. It runs on the
     clock of the method figure. */
  const fomo = $("#fomo-window");
  if (fomo) fomoWindow(fomo);

  function fomoWindow(fig) {
    const cv = $("canvas", fig), ctx = cv.getContext("2d");
    const S = { cols: +fig.dataset.cols, w: +fig.dataset.w, h: +fig.dataset.h, n: +fig.dataset.count };
    const sheet = new Image();
    sheet.src = fig.dataset.sprites;
    const W = 700, H = 536;
    const C = { ink: "#15171a", ink2: "#3c4148", muted: "#6b7079", clean: [43, 76, 155], noisy: [214, 222, 238],
                req: "#3fae66", reqText: "#2f8f52" };
    const ROWS = ["Pelvis height", "Planar velocity", "Yaw rate", "Torso tilt", "Joint angles", "Hands and feet",
                  "Foot contacts"];
    const N = 50, E = 10, B = 5, Q = B - 1;              // frames, frames per block, blocks, noisy blocks
    const GX = 118, PX = 10.8, CW = 8.2, BG = 8, RY = 19, CH = 14, GA = 108, GB = 334;
    const STEP = E * PX + BG;                            // one block to the left
    const col = (n) => GX + n * PX + Math.floor(n / E) * BG;
    const mono = (px, w = 500) => `${w} ${px}px "IBM Plex Mono", ui-monospace, monospace`;
    const sans = (px, w = 400) => `${w} ${px}px "IBM Plex Sans", system-ui, sans-serif`;
    const shade = (L) => `rgb(${C.clean.map((v, i) => Math.round(v + (C.noisy[i] - v) * L)).join(",")})`;
    const rnd = (a, b) => { const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return v - Math.floor(v); };
    const text = (s, x, y, font, color, align = "left") => {
      ctx.font = font; ctx.fillStyle = color; ctx.textAlign = align; ctx.fillText(s, x, y);
    };
    let K = 1;                                           // device pixels per logical unit, set when drawing
    const snap = (v) => Math.round(v * K) / K;           // cells sit on whole device pixels, so their edges are sharp
    const cell = (x, y, fill, a = 1) => {
      if (a <= 0) return;
      ctx.globalAlpha = a; ctx.fillStyle = fill;
      const args = [snap(x), snap(y), snap(CW), snap(CH)];
      ctx.beginPath(); ctx.roundRect ? ctx.roundRect(...args, 2.5) : ctx.rect(...args); ctx.fill();
      ctx.globalAlpha = 1;
    };
    const title = (y, name, rest) => {
      text(name, 0, y, sans(14, 600), C.ink);
      text(rest, ctx.measureText(name).width + 8, y, sans(14), C.ink2);
    };
    const rows = (top) => ROWS.forEach((r, i) => text(r, 0, top + i * RY + 11, sans(12.5), C.ink2));

    function draw(time) {
      const { c, ph, p } = phaseAt(time);
      const k = K = cv.width / W;
      ctx.setTransform(k, 0, 0, k, 0, 0);
      ctx.clearRect(0, 0, W, H);

      // (a) training, one window per cycle: a clean motion-capture window is sampled, every frame is
      // noised to its own level (from left to right), and a request reveals a few entries
      title(14, "(a) Training", "every frame at its own noise level");
      ["sample", "noise", "request"].forEach((s, i) => {
        const on = i === Math.min(ph, 2);
        text(s, 488 + i * 72, 14, on ? sans(12.5, 600) : sans(12.5), on ? C.ink : C.muted);
      });
      text("motion capture,", 0, 56, sans(12), C.muted);
      text("a pose per frame", 0, 72, sans(12), C.muted);
      const smooth = (v) => { const q = Math.min(1, Math.max(0, v)); return q * q * (3 - 2 * q); };
      const fresh = ph === 0 ? smooth((time - c * CYC) / 0.7) : 1;        // the new window replaces the last one
      [0, 10, 20, 30, 40, 49].forEach((n, i) => {
        const x = col(n) + CW / 2;
        if (sheet.complete && sheet.naturalWidth) {
          [[c - 1, 1 - fresh], [c, fresh]].forEach(([cyc, a]) => {
            if (a <= 0) return;
            const s = (((20 + i + 6 * cyc) % S.n) + S.n) % S.n;
            ctx.globalAlpha = a;
            ctx.drawImage(sheet, (s % S.cols) * S.w, Math.floor(s / S.cols) * S.h, S.w, S.h, x - 20, 28, 40, 66);
            ctx.globalAlpha = 1;
          });
        }
        ctx.strokeStyle = C.muted; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x, 97); ctx.lineTo(x, GA - 3); ctx.stroke();
      });
      rows(GA);
      for (let n = 0; n < N; n++) {
        const now = ph === 0 ? 0 : ph === 1 ? smooth(p * 1.6 - (n / N) * 0.6) : 1;
        const tau = ph === 0 ? rnd(c + 6, n) * (1 - fresh) : rnd(c + 7, n) * now;
        for (let r = 0; r < ROWS.length; r++) cell(col(n), GA + r * RY, shade(tau));
      }
      for (let i = 0; i < 3; i++) {                      // the request reveals a few entries
        if (ph === 0) cell(col(Math.floor(rnd(c + 6, 100 + i) * N)), GA + 5 * RY, C.req, 1 - fresh);
        else cell(col(Math.floor(rnd(c + 7, 100 + i) * N)), GA + 5 * RY, C.req, ph === 1 ? 0 : ph === 2 ? p : 1);
      }
      const ly = GA + ROWS.length * RY + 12;
      text("noise level", GX, ly + 11, sans(12), C.muted);
      for (let i = 0; i < 30; i++) { ctx.fillStyle = shade(i / 29); ctx.fillRect(GX + 86 + i * 4, ly, 4.5, CH); }
      text("0", GX + 78, ly + 11, mono(11.5), C.muted, "right");
      text("1", GX + 214, ly + 11, mono(11.5), C.muted);
      cell(GX + 262, ly, C.req);
      text("request, entries revealed from the clean window", GX + 278, ly + 11, sans(12), C.muted);

      // (b) rollout: five blocks on the staircase, one step of the world model per cycle
      title(GB - 36, "(b) Rollout", "the same network on a noise staircase");
      ["τ = 0", "¼", "½", "¾", "1"].forEach((s, b) =>
        text(s, col(b * E) + (E * PX - (PX - CW)) / 2, GB - 9, mono(11.5), C.muted, "center"));
      rows(GB);
      for (let b = 0; b <= B; b++) {
        // the request sits on the newest five frames: written while steering, gone once they move on
        let L = b / Q, dx = 0, a = 1, req = b !== Q ? 0 : ph === 0 ? p : ph === 3 ? 1 - p : 1;
        if (b === B) { if (ph !== 3) continue; L = 1; dx = -STEP; a = p; req = 0; }   // fresh noise at the horizon
        else {
          if (ph === 1) L = Math.max(0, (b - p) / Q);
          if (ph >= 2) L = Math.max(0, (b - 1) / Q);
          if (b === 0 && ph === 2) a = 1 - p;            // the clean leading block is emitted
          if (b === 0 && ph === 3) continue;
          if (ph === 3) dx = -STEP * p;
        }
        for (let i = 0; i < E; i++) {
          const x = col(b * E + i) + dx;
          for (let r = 0; r < ROWS.length; r++) {
            cell(x, GB + r * RY, shade(L), a);
            if ((r === 1 || r === 2) && i >= E / 2) cell(x, GB + r * RY, C.req, a * req);   // on the newest frames
          }
        }
      }
      const ey = GB + ROWS.length * RY + 12, ea = ph === 2 ? p : ph === 3 ? 1 : ph === 0 ? 1 - p : 0;
      if (ea > 0) {
        for (let i = 0; i < E; i++) cell(col(i), ey, shade(0), ea);
        ctx.save();
        ctx.globalAlpha = ea; ctx.strokeStyle = C.ink; ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.roundRect ? ctx.roundRect(GX - 4, ey - 4, E * PX + 5.4, CH + 8, 4) : ctx.rect(GX - 4, ey - 4, E * PX + 5.4, CH + 8);
        ctx.stroke();
        text("emitted, the next 0.2 s of motion", col(E - 1) + CW + 14, ey + 11, sans(12.5), C.ink2);
        ctx.restore();
      }
      text("one step", 0, H - 12, sans(12.5), C.muted);
      ["steer", "denoise", "emit", "shift"].forEach((s, i) =>
        text(s, GX + i * 84, H - 12, i === ph ? sans(12.5, 600) : sans(12.5), i === ph ? C.ink : C.muted));
    }

    const size = () => {
      const r = Math.max(2, devicePixelRatio || 1), w = cv.getBoundingClientRect().width;
      cv.width = Math.round(w * r); cv.height = Math.round(cv.width * H / W);
      draw(clock.t);
    };
    new ResizeObserver(size).observe(cv);
    sheet.addEventListener("load", () => draw(clock.t));
    document.fonts?.ready.then(() => draw(clock.t));
    clock.add(cv, draw);
  }

  /* ---------- BibTeX ---------- */
  const copy = $(".copy");
  copy?.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText($("#bibtex pre").textContent.trim()); copy.textContent = "Copied"; }
    catch { copy.textContent = "Select and copy"; }
    setTimeout(() => (copy.textContent = "Copy"), 1600);
  });
})();
