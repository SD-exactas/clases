/*
 * Efectos y transiciones incluidos.
 *
 * Un efecto anima un <div> que cubre todo el stage y contiene SOLO el objeto
 * (el resto del frame es invisible), así que se lo trata como una imagen plana:
 *   Motion.effect("nombre", {
 *     enter(el, ctx) { return el.animate(...) },   // devuelve Animation o [Animation]
 *     exit(el, ctx)  { ... },
 *     dur: 500,                                    // opcional: duración por defecto
 *   });
 * ctx = { rect: {x,y,w,h} del objeto en px del stage, box: lo mismo en pt,
 *         scale: px por pt, stage: {w,h}, dur, delay, ease,
 *         o: opciones de #fx(...) en Typst,
 *         find(el): las partes del objeto dentro de `el` (p. ej. el <image>),
 *         asset(img): {href, info, svg} de una imagen (svg: su texto, si es SVG) }
 *
 * Un efecto también puede animar las partes del objeto por separado, en el frame
 * mismo (p. ej. fila por fila): en vez de enter, define
 *     leaves(list, ctx) { ... }    // list: [{el, rect, cx, cy}] en pt
 * y usa ctx.wrap(el) (un <g> que se puede animar) y ctx.shift(wrap, dx, dy)
 * (el transform CSS que mueve dx, dy pt). Ver effects-digital.js.
 *
 * Una transición anima las dos capas completas al cambiar de slide:
 *   Motion.transition("nombre", { run(oldEl, newEl, ctx) { return [Animation...] } });
 */
(function (M) {
  "use strict";

  function play(el, frames, c, extra) {
    return el.animate(frames, {
      duration: c.dur,
      delay: c.delay || 0,
      easing: c.ease,
      fill: "backwards",
      ...extra,
    });
  }
  const forwards = { fill: "both" };
  const origin = (r) => `${r.x + r.w / 2}px ${r.y + r.h / 2}px`;
  const reverse = (frames) => frames.slice().reverse();

  /** Arma un efecto simétrico a partir de los keyframes de entrada. */
  function symmetric(name, framesFor, dur) {
    M.effect(name, {
      dur,
      enter: (el, c) => play(el, framesFor(c), c),
      exit: (el, c) => play(el, reverse(framesFor(c)), c, forwards),
    });
  }

  // ── Apariciones simples ────────────────────────────────────────────────

  symmetric("fade", () => [{ opacity: 0 }, { opacity: 1 }], 380);

  // rise: fade mientras sube unos pt. Es lo que usa el player por defecto en cada paso.
  M.effect("rise", {
    enter: (el, c) => {
      const d = (c.o.distance != null ? c.o.distance : M.config.rise) * c.scale;
      return play(el, [{ opacity: 0, transform: `translateY(${d}px)` }, { opacity: 1, transform: "translateY(0px)" }], c);
    },
    exit: (el, c) => play(el, [{ opacity: 1 }, { opacity: 0 }], c, forwards),
  });
  // flow: lo nuevo entra en cascada de arriba hacia abajo, cada renglón un poco después
  // que el anterior, deslizándose (dx, dy en pt) mientras aparece. Es lo que usa el player
  // por defecto: al cambiar de slide entra desde la derecha; en cada paso, sube.
  //   o.dx, o.dy: desde dónde llega (pt)   o.spread: ms entre lo primero y lo último
  M.effect("flow", {
    dur: 520,
    leaves(list, c) {
      if (!list.length) return [];
      const dx = c.o.dx != null ? c.o.dx : 0;
      const dy = c.o.dy != null ? c.o.dy : M.config.rise;
      // top/range: el player los pasa para que la cascada incluya otros objetos del paso
      let top = c.o.top;
      let range = c.o.range;
      let spread = c.o.spread != null ? c.o.spread : 300;
      if (top == null) {
        let bot = -Infinity;
        top = Infinity;
        for (const l of list) {
          top = Math.min(top, l.rect.y);
          bot = Math.max(bot, l.rect.y);
        }
        range = Math.max(bot - top, 1);
        // Cuanto más alto el contenido, más se nota la cascada (hasta `spread`)
        spread *= Math.min(1, range / 200);
      }
      const ease = c.o.ease || "cubic-bezier(.16,1,.3,1)";
      return list.map((l) => {
        const w = c.wrap(l.el);
        const delay = c.delay + (spread * (l.rect.y - top)) / range;
        return w.animate([{ opacity: 0, transform: c.shift(w, dx, dy) }, { opacity: 1, transform: "translate(0px, 0px)" }], {
          duration: c.dur,
          delay,
          easing: ease,
          fill: "backwards",
        });
      });
    },
    exit: (el, c) => play(el, [{ opacity: 1 }, { opacity: 0 }], c, forwards),
  });

  M.effect("none", {
    enter: () => null,
    exit: (el) => {
      el.style.opacity = 0;
      return null;
    },
  });

  // fade-up / fade-down / fade-left / fade-right: se desplaza un poco mientras aparece
  const SHIFT = { up: [0, 1], down: [0, -1], left: [1, 0], right: [-1, 0] };
  for (const [dir, [dx, dy]] of Object.entries(SHIFT)) {
    symmetric(`fade-${dir}`, (c) => {
      const d = c.o.distance != null ? c.o.distance : 28;
      return [
        { opacity: 0, transform: `translate(${dx * d}px, ${dy * d}px)` },
        { opacity: 1, transform: "translate(0, 0)" },
      ];
    });
  }

  // fly-left / fly-right / fly-top / fly-bottom: entra desde fuera del slide por ese lado
  const FLY = {
    left: (c) => `translate(${-(c.rect.x + c.rect.w + 20)}px, 0)`,
    right: (c) => `translate(${c.stage.w - c.rect.x + 20}px, 0)`,
    top: (c) => `translate(0, ${-(c.rect.y + c.rect.h + 20)}px)`,
    bottom: (c) => `translate(0, ${c.stage.h - c.rect.y + 20}px)`,
  };
  for (const [side, off] of Object.entries(FLY)) {
    M.effect(`fly-${side}`, {
      dur: 650,
      enter: (el, c) =>
        play(el, [{ transform: off(c) }, { transform: "translate(0, 0)" }], { ...c, ease: c.o.ease || "cubic-bezier(.2,.9,.3,1)" }),
      exit: (el, c) =>
        play(el, [{ transform: "translate(0, 0)" }, { transform: off(c) }], { ...c, ease: c.o.ease || "cubic-bezier(.6,0,.8,.2)" }, forwards),
    });
  }

  // ── Escala ─────────────────────────────────────────────────────────────

  symmetric("zoom", (c) => {
    const s = c.o.scale != null ? c.o.scale : 0.3;
    return [
      { opacity: 0, transform: `scale(${s})`, transformOrigin: origin(c.rect) },
      { opacity: 1, transform: "scale(1)", transformOrigin: origin(c.rect) },
    ];
  });

  M.effect("pop", {
    dur: 520,
    enter: (el, c) =>
      play(
        el,
        [
          { opacity: 0, transform: "scale(0.5)", transformOrigin: origin(c.rect), offset: 0 },
          { opacity: 1, transform: "scale(1.08)", transformOrigin: origin(c.rect), offset: 0.65 },
          { opacity: 1, transform: "scale(1)", transformOrigin: origin(c.rect), offset: 1 },
        ],
        { ...c, ease: "ease-out" },
      ),
    exit: (el, c) =>
      play(
        el,
        [
          { opacity: 1, transform: "scale(1)", transformOrigin: origin(c.rect) },
          { opacity: 0, transform: "scale(0.5)", transformOrigin: origin(c.rect) },
        ],
        c,
        forwards,
      ),
  });

  symmetric("blur", (c) => {
    const b = c.o.radius != null ? c.o.radius : 12;
    return [
      { opacity: 0, filter: `blur(${b}px)` },
      { opacity: 1, filter: "blur(0px)" },
    ];
  });

  // ── Barridos (clip-path) ───────────────────────────────────────────────
  // wipe-right revela de izquierda a derecha, wipe-down de arriba hacia abajo, etc.

  const WIPE = {
    right: (c) => `inset(0px ${c.stage.w - c.rect.x}px 0px 0px)`,
    left: (c) => `inset(0px 0px 0px ${c.rect.x + c.rect.w}px)`,
    down: (c) => `inset(0px 0px ${c.stage.h - c.rect.y}px 0px)`,
    up: (c) => `inset(${c.rect.y + c.rect.h}px 0px 0px 0px)`,
  };
  for (const [dir, hidden] of Object.entries(WIPE)) {
    symmetric(`wipe-${dir}`, (c) => [{ clipPath: hidden(c) }, { clipPath: "inset(0px 0px 0px 0px)" }], 600);
  }

  // type: como wipe-right pero a saltos, tipo máquina de escribir
  M.effect("type", {
    dur: 900,
    enter: (el, c) =>
      play(el, [{ clipPath: WIPE.right(c) }, { clipPath: "inset(0px 0px 0px 0px)" }], {
        ...c,
        ease: `steps(${c.o.steps || Math.max(6, Math.round(c.rect.w / 14))}, end)`,
      }),
    exit: (el, c) => play(el, [{ opacity: 1 }, { opacity: 0 }], c, forwards),
  });

  // ── Énfasis ────────────────────────────────────────────────────────────

  // highlight: aparece y después pulsa con un halo de color
  M.effect("highlight", {
    dur: 1100,
    enter: (el, c) => {
      const color = c.o.color || "#e07b1a";
      return play(
        el,
        [
          { opacity: 0, transform: "scale(1)", filter: `drop-shadow(0 0 0px ${color})`, transformOrigin: origin(c.rect), offset: 0 },
          { opacity: 1, transform: "scale(1)", filter: `drop-shadow(0 0 0px ${color})`, transformOrigin: origin(c.rect), offset: 0.3 },
          { opacity: 1, transform: "scale(1.06)", filter: `drop-shadow(0 0 10px ${color})`, transformOrigin: origin(c.rect), offset: 0.6 },
          { opacity: 1, transform: "scale(1)", filter: `drop-shadow(0 0 0px ${color})`, transformOrigin: origin(c.rect), offset: 1 },
        ],
        { ...c, ease: "ease-in-out" },
      );
    },
    exit: (el, c) => play(el, [{ opacity: 1 }, { opacity: 0 }], c, forwards),
  });

  // ── Copias ─────────────────────────────────────────────────────────────

  /**
   * copy: cada carácter nuevo sale volando desde el mismo carácter del paso anterior,
   * que se queda donde estaba (p. ej. los dígitos de 3861 que bajan a su lugar en la
   * descomposición 3·10³ + 8·10² + …). Se busca en el mismo renglón, de izquierda a
   * derecha: el primer "1" nuevo sale del primer "1", el segundo del segundo, etc.
   * Lo que no tiene de dónde salir (un "=") aparece con un fundido. Si el carácter está
 * en un #track, sale del más cercano con el mismo nombre, en cualquier renglón (p. ej.
 * un coeficiente de una fórmula que pasa a una tabla).
   * Con from: "nombre" sale de ese track en vez del propio (el carácter puede tener su
   * propio nombre para ser origen de otro paso).
   * Si es una lista de nombres ("b0 b1 b2 b3"), el carácter sale de varios:
   * copias de esos caracteres viajan juntas hasta su lugar y se funden en él (p. ej. un
   * nibble que se colapsa en su dígito hexadecimal).
   * Opciones: stagger (ms entre caracteres, 200 por defecto); order: "rtl" para empezar
   * por la derecha; step (por carácter): turno explícito, los del mismo turno salen
   * juntos (p. ej. un grupo de 4 bits por vez).
   */
  M.effect("copy", {
    dur: 1100,
    leaves(list, c) {
      const src = [];
      for (const a of c.prev || []) for (const g of a.glyphs || []) src.push({ ...g, track: a.track, h: a.rect.h });
      src.sort((p, q) => p.x - q.x);
      // Un mismo texto en otro tamaño (una tabla achicada que baja a una ecuación) tiene
      // otros glifos (otro href): ahí el k-ésimo carácter del track sale del k-ésimo
      const rank = new Map();
      const byTrack = (arr, key) => {
        const m = new Map();
        for (const x of arr) if (key(x) != null) (m.get(key(x)) || m.set(key(x), []).get(key(x))).push(x);
        return m;
      };
      const srcByTrack = byTrack(src, (q) => q.track);
      for (const [name, ls] of byTrack(list.filter((l) => c.glyphs(l.el)[0]), (l) => l.track)) {
        const qs = srcByTrack.get(name) || [];
        if (qs.length !== ls.length) continue;
        ls.slice().sort((a, b) => a.rect.x - b.rect.x).forEach((l, i) => rank.set(l, qs[i]));
      }
      const taken = new Set();
      const takenShapes = new Set();
      const items = list.slice().sort((a, b) => (Math.abs(a.cy - b.cy) > 4 ? a.cy - b.cy : a.cx - b.cx));
      if (c.o.order === "rtl") items.reverse();
      const stagger = c.o.stagger != null ? c.o.stagger : 200;
      // Las partes de un mismo #track (q, su subíndice…) salen juntas
      const slot = new Map();
      const turn = (l) => {
        if (l.step != null) return l.step; // turno explícito: #fx(.., step: k)
        const k = l.track != null ? "t:" + l.track : l;
        if (!slot.has(k)) slot.set(k, slot.size);
        return slot.get(k);
      };
      const nearest = (name, g, href) => {
        let best = null;
        let bd = Infinity;
        for (const q of src) {
          if (q.track !== name || taken.has(q) || (href && q.href !== href)) continue;
          const d = Math.hypot(q.x - g.x, q.y - g.y);
          if (d < bd) [bd, best] = [d, q];
        }
        return best;
      };
      return items.flatMap((l) => {
        const g = c.glyphs(l.el)[0];
        // De dónde sale: from (otro nombre, o varios para colapsar) o el propio track
        const names = (l.from || l.track || "").split(/\s+/).filter(Boolean);
        if (g && names.length > 1) return collapse(l, g, names);
        const w = c.wrap(l.el);
        const tol = Math.max(l.rect.h, 4);
        let s = null;
        if (!g && names.length && l.el.localName === "path") {
          // Una raya sin texto (la barra de un \overline): sale de la raya parecida del
          // mismo nombre, así viaja junto con sus letras
          const near = (a, b) => Math.abs(a - b) <= Math.max(2, 0.25 * Math.max(a, b));
          let best = null;
          let bd = Infinity;
          for (const q of c.prev || []) {
            if (q.track !== names[0] || takenShapes.has(q) || q.el.localName !== "path") continue;
            if (!near(q.rect.w, l.rect.w) || !near(q.rect.h, l.rect.h)) continue;
            const d = Math.hypot(q.rect.x - l.rect.x, q.rect.y - l.rect.y);
            if (d < bd) [bd, best] = [d, q];
          }
          if (best) {
            takenShapes.add(best);
            const T = new DOMMatrix().translate(best.rect.x - l.rect.x, best.rect.y - l.rect.y);
            return w.animate(
              [
                { transform: c.local(w, T), opacity: 0 },
                { opacity: 1, offset: 0.2 },
                { transform: "matrix(1,0,0,1,0,0)", opacity: 1 },
              ],
              { duration: c.dur, delay: c.delay + turn(l) * stagger, easing: M.config.morphEase, fill: "backwards" },
            );
          }
        }
        let k = s0 => s0.s / g.s;
        if (g && names.length) {
          // Con nombre: de ese nombre, en cualquier lugar; el más cercano
          s = nearest(names[0], g, g.href);
          if (!s && !l.from && rank.has(l) && !taken.has(rank.get(l))) {
            s = rank.get(l);
            k = (s0) => s0.h / l.rect.h;
          }
        } else if (g) s = src.find((q) => q.href === g.href && !taken.has(q) && Math.abs(q.y - g.y) < tol);
        if (!s) {
          return w.animate([{ opacity: 0 }, { opacity: 1 }], {
            duration: c.dur * 0.5, delay: c.delay + turn(l) * stagger, easing: c.ease, fill: "backwards",
          });
        }
        taken.add(s);
        const T = new DOMMatrix().translate(s.x, s.y).scale(k(s)).translate(-g.x, -g.y);
        return w.animate(
          [
            { transform: c.local(w, T), opacity: 0 },
            { opacity: 1, offset: 0.2 },
            { transform: "matrix(1,0,0,1,0,0)", opacity: 1 },
          ],
          { duration: c.dur, delay: c.delay + turn(l) * stagger, easing: M.config.morphEase, fill: "backwards" },
        );
      });

      // Varios caracteres → uno: copias de los de origen (dentro de la hoja, en sus
      // coordenadas) van derecho hasta el renglón del carácter, se aprietan en él y se
      // funden mientras él aparece.
      function collapse(l, g, names) {
        const from = names.map((n) => nearest(n, g, null)).filter(Boolean);
        const uses = [...l.el.children].filter((u) => u.localName === "use");
        const delay = c.delay + turn(l) * stagger;
        const anims = uses.map((u) =>
          u.animate([{ opacity: 0 }, { opacity: 0, offset: 0.65 }, { opacity: 1 }], {
            duration: c.dur * 1.3, delay, fill: "backwards",
          }),
        );
        if (!from.length || !uses.length) return anims;
        const u0 = uses[0];
        const ux = +u0.getAttribute("x") || 0;
        const uy = +u0.getAttribute("y") || 0;
        for (const q of from) {
          taken.add(q);
          const gh = document.createElementNS("http://www.w3.org/2000/svg", "use");
          gh.setAttribute("href", q.href);
          gh.setAttributeNS("http://www.w3.org/1999/xlink", "xlink:href", q.href);
          gh.setAttribute("x", ux);
          gh.setAttribute("y", uy);
          l.el.appendChild(gh);
          // Desplazamiento en pt del slide, pasado a las coordenadas de la copia
          const tr = (dx, dy) => c.local(gh, new DOMMatrix().translate(dx, dy));
          const a = gh.animate(
            [
              { transform: tr(q.x - g.x, q.y - g.y), opacity: 1, easing: M.config.morphEase },
              // Primero bajan (o suben) derecho, después se aprietan en el carácter
              { transform: tr(q.x - g.x, 0), opacity: 1, offset: 0.5, easing: "ease-in" },
              { transform: tr(0, 0), opacity: 0 },
            ],
            { duration: c.dur * 1.3, delay, fill: "both" },
          );
          a.finished.then(() => gh.remove(), () => gh.remove());
          anims.push(a);
        }
        return anims;
      }
    },
  });

  // ── Transiciones entre slides ──────────────────────────────────────────

  function opts(c, extra) {
    return { duration: c.dur, easing: c.ease, ...extra };
  }

  M.transition("none", { run: () => null });
  M.transition("fade", {
    run: (oldEl, newEl, c) => newEl.animate([{ opacity: 0 }, { opacity: 1 }], opts(c, { fill: "backwards" })),
  });
  M.transition("morph", { morph: true }); // lo resuelve el player (morph entre slides)

  const PUSH = { left: ["-100%", "0"], right: ["100%", "0"], up: ["0", "-100%"], down: ["0", "100%"] };
  for (const [dir, [x, y]] of Object.entries(PUSH)) {
    const inv = (v) => (v === "0" ? "0" : v.startsWith("-") ? v.slice(1) : "-" + v);
    M.transition(`push-${dir}`, {
      dur: 450,
      run: (oldEl, newEl, c) => [
        oldEl.animate([{ transform: "translate(0,0)" }, { transform: `translate(${x},${y})` }], opts(c, { fill: "forwards" })),
        newEl.animate([{ transform: `translate(${inv(x)},${inv(y)})` }, { transform: "translate(0,0)" }], opts(c, { fill: "backwards" })),
      ],
    });
    M.transition(`cover-${dir}`, {
      dur: 450,
      run: (oldEl, newEl, c) =>
        newEl.animate([{ transform: `translate(${inv(x)},${inv(y)})` }, { transform: "translate(0,0)" }], opts(c, { fill: "backwards" })),
    });
  }

  M.transition("zoom", {
    dur: 400,
    run: (oldEl, newEl, c) => [
      oldEl.animate([{ opacity: 1, transform: "scale(1)" }, { opacity: 0, transform: "scale(0.94)" }], opts(c, { fill: "forwards" })),
      newEl.animate([{ opacity: 0, transform: "scale(1.06)" }, { opacity: 1, transform: "scale(1)" }], opts(c, { fill: "backwards" })),
    ],
  });
})(window.Motion);
