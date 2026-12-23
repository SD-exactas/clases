/*
 * Motion player: reproduce una clase exportada por tools/motion/build.py.
 *
 * Cada página del PDF es un "frame" (un SVG). Entre dos frames del mismo slide
 * (un #pause, uncover, only...) el player compara los dos SVG elemento por elemento:
 *   - lo que está igual en los dos queda quieto;
 *   - lo que está en los dos pero cambió de lugar se desplaza (morph);
 *   - lo nuevo entra (fade por defecto, o el efecto de #fx / #slide-fx);
 *   - lo que ya no está sale (fade, o el efecto de salida de #fx).
 * Entre slides distintos se usa una transición de página completa (#transition).
 *
 * Extensión: Motion.effect(nombre, {enter, exit}), Motion.transition(nombre, {run})
 * y Motion.component(nombre, {mount, update, unmount}). Ver effects.js y components/.
 */
(function () {
  "use strict";

  const XLINK = "http://www.w3.org/1999/xlink";
  const SVGNS = "http://www.w3.org/2000/svg";

  const Motion = (window.Motion = {
    effects: {},
    transitions: {},
    components: {},
    config: {
      stepDur: 460, // aparición por defecto de lo nuevo en un paso
      stepEffect: "flow", // efecto por defecto de lo nuevo (cascada que sube un poco)
      stepOpts: { dy: 14, spread: 220 },
      slideEffect: "flow", // lo nuevo al cambiar de slide: cascada desde la derecha
      slideOpts: { dx: 40, dy: 0, spread: 380, dur: 560 },
      slideOut: 24, // lo que se va al cambiar de slide se corre esto (pt) a la izquierda
      rise: 6, // cuánto sube lo nuevo al aparecer, en pt (efecto rise)
      morphDur: 520, // desplazamiento de lo que cambia de lugar
      rollDur: 380, // caracteres que cambian en el lugar (odómetro)
      fxDur: 480, // duración por defecto de los efectos de #fx
      slideDur: 300, // transición entre slides
      backFactor: 0.55, // al retroceder todo dura esta fracción
      ease: "cubic-bezier(.25,.8,.25,1)",
      morphEase: "cubic-bezier(.55,0,.25,1)",
    },
    effect(name, def) {
      this.effects[name] = def;
    },
    transition(name, def) {
      this.transitions[name] = def;
    },
    component(name, def) {
      this.components[name] = def;
    },
  });

  // ── Estado ────────────────────────────────────────────────────────────────

  let deck, rootEl, stage, defsHolder, hud, blackEl, helpEl;
  let vb = { x: 0, y: 0, w: 1, h: 1 };
  let cur = -1; // índice del frame actual
  let curLayer = null; // {div, svg, index}
  let running = null; // Run en curso
  let veil = null; // velo del spotlight
  const liveInstances = new Map(); // clave -> instancia de componente
  const warned = new Set();

  function warnOnce(msg) {
    if (warned.has(msg)) return;
    warned.add(msg);
    console.warn("[motion] " + msg);
  }

  // ── Geometría ─────────────────────────────────────────────────────────────
  // Todo se mide en unidades del viewBox (pt de Typst), independiente del tamaño
  // de la ventana y de las transformaciones CSS de las capas.

  function stageScale() {
    return stage.clientWidth / vb.w;
  }

  /** Matriz de las coordenadas locales de `el` a las del viewBox de su SVG raíz. */
  function toRoot(el) {
    const own = el.ownerSVGElement;
    const root = (own && own.closest(".m-layer > svg, .m-overlay > svg")) || own;
    if (!root) return new DOMMatrix();
    return DOMMatrix.fromMatrix(root.getScreenCTM().inverse().multiply(el.getScreenCTM()));
  }

  /** Un vector (dx, dy) del viewBox expresado en coordenadas locales de `el`. */
  function localVec(el, dx, dy) {
    return vecIn(toRoot(el), dx, dy);
  }

  /** Un vector (dx, dy) del viewBox expresado en el sistema de la matriz `m` (local → raíz). */
  function vecIn(m, dx, dy) {
    const inv = DOMMatrix.fromMatrix(m).inverse();
    const p0 = new DOMPoint(0, 0).matrixTransform(inv);
    const p1 = new DOMPoint(dx, dy).matrixTransform(inv);
    return [p1.x - p0.x, p1.y - p0.y];
  }

  const cssMatrix = (m) => `matrix(${m.a},${m.b},${m.c},${m.d},${m.e},${m.f})`;

  function hrefOf(el) {
    return el.getAttribute("href") || el.getAttributeNS(XLINK, "href") || el.getAttribute("xlink:href") || "";
  }

  // ── SVG embebidos ─────────────────────────────────────────────────────────

  let inlineSeq = 0;

  /** Limita las reglas de un <style> a un elemento (`scope`), para que no afecten al resto de la página. */
  function scopeCss(css, scope) {
    return css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|})([^{}@]+)\{/g, (m, close, sel) => {
      const scoped = sel
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => (/^svg\b/.test(s) ? scope + s.slice(3) : scope + " " + s))
        .join(", ");
      return close + scoped + "{";
    });
  }

  /**
   * Convierte el texto de un SVG (p. ej. la imagen de un circuito) en un <svg> que se
   * puede insertar en la página: los ids y los estilos quedan aislados del resto.
   */
  function inlineSvg(text) {
    const uid = "mi" + ++inlineSeq;
    let svg = new DOMParser().parseFromString(text, "image/svg+xml").documentElement;
    if (!svg || svg.localName !== "svg") {
      // XML inválido (p. ej. entidades HTML): el parser de HTML es más tolerante
      svg = new DOMParser().parseFromString(text, "text/html").querySelector("svg");
      if (!svg) return null;
    }
    const ids = new Map();
    for (const el of svg.querySelectorAll("[id]")) {
      ids.set(el.id, uid + "-" + el.id);
      el.id = uid + "-" + el.id;
    }
    const fixUrls = (s) => s.replace(/url\(\s*['"]?#([^'")\s]+)['"]?\s*\)/g, (m, id) => (ids.has(id) ? `url(#${ids.get(id)})` : m));
    for (const el of svg.querySelectorAll("*")) {
      for (const a of Array.from(el.attributes)) {
        if (a.localName === "href" && a.value.startsWith("#") && ids.has(a.value.slice(1))) a.value = "#" + ids.get(a.value.slice(1));
        else if (a.value.includes("url(")) a.value = fixUrls(a.value);
      }
    }
    svg.setAttribute("data-ms", uid);
    for (const st of svg.querySelectorAll("style")) st.textContent = scopeCss(fixUrls(st.textContent), `svg[data-ms="${uid}"]`);
    return document.importNode(svg, true);
  }

  /**
   * Reemplaza un <image> (de un SVG) por el SVG mismo, en el mismo lugar y tamaño,
   * para poder animar sus partes. Devuelve el <svg> nuevo o null.
   */
  function inlineImage(img, text) {
    const svg = text && inlineSvg(text);
    if (!svg) return null;
    if (!svg.getAttribute("viewBox")) {
      const w = parseFloat(svg.getAttribute("width")) || 0;
      const h = parseFloat(svg.getAttribute("height")) || 0;
      if (w && h) svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    }
    for (const a of ["x", "y", "width", "height", "preserveAspectRatio"]) {
      if (img.hasAttribute(a)) svg.setAttribute(a, img.getAttribute(a));
      else if (a !== "preserveAspectRatio") svg.removeAttribute(a);
    }
    svg.style.overflow = "visible";
    svg.style.visibility = img.style.visibility;
    const holder = document.createElementNS(SVGNS, "g");
    if (img.getAttribute("transform")) holder.setAttribute("transform", img.getAttribute("transform"));
    holder.appendChild(svg);
    img.replaceWith(holder);
    return svg;
  }

  function bboxInRoot(el) {
    let b;
    if (el.localName === "rect" && el.hasAttribute("width")) {
      // El rect de un marcador: sus atributos son la verdad. Firefox da 0×0 de getBBox
      // para un rect de alto 0 (el de un emoji en una ecuación).
      const n = (a) => parseFloat(el.getAttribute(a)) || 0;
      b = { x: n("x"), y: n("y"), width: n("width"), height: n("height") };
    } else {
      try {
        b = el.getBBox();
      } catch (e) {
        return { x: 0, y: 0, w: 0, h: 0 };
      }
    }
    const m = toRoot(el);
    const pts = [
      new DOMPoint(b.x, b.y),
      new DOMPoint(b.x + b.width, b.y),
      new DOMPoint(b.x, b.y + b.height),
      new DOMPoint(b.x + b.width, b.y + b.height),
    ].map((p) => p.matrixTransform(m));
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  }

  /**
   * Como bboxInRoot, pero sólo con los atributos transform: no lo afectan las animaciones
   * en curso (el contenido de un slide que está entrando, deslizándose).
   */
  function staticBoxInRoot(el) {
    const root = el.ownerSVGElement && el.ownerSVGElement.closest(".m-layer > svg, .m-overlay > svg, svg");
    let m = new DOMMatrix();
    for (let n = el; n && n !== root && n.transform; n = n.parentNode) {
      const t = n.transform.baseVal.consolidate();
      if (t) m = DOMMatrix.fromMatrix(t.matrix).multiply(m);
    }
    let b;
    try {
      b = el.getBBox();
    } catch (e) {
      return { x: 0, y: 0, w: 0, h: 0 };
    }
    const pts = [
      new DOMPoint(b.x, b.y),
      new DOMPoint(b.x + b.width, b.y),
      new DOMPoint(b.x, b.y + b.height),
      new DOMPoint(b.x + b.width, b.y + b.height),
    ].map((q) => q.matrixTransform(m));
    const xs = pts.map((q) => q.x);
    const ys = pts.map((q) => q.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  }

  function union(a, b) {
    if (!a) return { ...b };
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
  }

  function contains(r, x, y, tol = 1) {
    return x >= r.x - tol && x <= r.x + r.w + tol && y >= r.y - tol && y <= r.y + r.h + tol;
  }

  function toPx(r) {
    const s = stageScale();
    return { x: (r.x - vb.x) * s, y: (r.y - vb.y) * s, w: r.w * s, h: r.h * s };
  }

  function toPercentStyle(el, r) {
    el.style.left = ((r.x - vb.x) / vb.w) * 100 + "%";
    el.style.top = ((r.y - vb.y) / vb.h) * 100 + "%";
    el.style.width = (r.w / vb.w) * 100 + "%";
    el.style.height = (r.h / vb.h) * 100 + "%";
  }

  // ── Análisis de un frame ──────────────────────────────────────────────────

  /**
   * Las "hojas" de un frame: las unidades que se animan. Un renglón de texto
   * (un <g> de glifos <use>), un path, una imagen. Los <a> son marcadores.
   */
  function collectLeaves(svg) {
    const leaves = [];
    (function walk(node) {
      for (const el of node.children) {
        const tag = el.localName;
        if (tag === "defs" || tag === "a" || tag === "clipPath" || tag === "symbol" || tag === "title") continue;
        if (tag === "g") {
          const kids = el.children;
          if (kids.length && Array.from(kids).every((c) => c.localName === "use")) leaves.push(el);
          else walk(el);
          continue;
        }
        if (tag === "svg") {
          walk(el);
          continue;
        }
        leaves.push(el);
      }
    })(svg);
    return leaves;
  }

  const STRIP_RE = /\s(?:transform|style|data-mi)="[^"]*"/g;

  /** Identidad de una hoja, sin su posición: dos hojas con la misma clave son "lo mismo". */
  function leafKey(el) {
    if (el.localName === "g") {
      let k = "g";
      for (const u of el.children) {
        k += "|" + (u.getAttribute("xlink:href") || u.getAttribute("href")) + "@" + u.getAttribute("x") + "," +
          u.getAttribute("y") + ":" + u.getAttribute("fill");
      }
      return k;
    }
    // Solo los atributos del propio elemento + su contenido, sin transform
    const clone = el.cloneNode(true);
    clone.removeAttribute("transform");
    clone.removeAttribute("style");
    clone.removeAttribute("data-mi");
    return clone.outerHTML.replace(STRIP_RE, "");
  }

  function analyze(svg) {
    const leaves = collectLeaves(svg);
    return leaves.map((el, i) => {
      el.setAttribute("data-mi", String(i));
      const r = bboxInRoot(el);
      return {
        el,
        i,
        key: leafKey(el),
        ctm: el.getScreenCTM(),
        rect: r,
        cx: r.x + r.w / 2,
        cy: r.y + r.h / 2,
      };
    });
  }

  function parseMarker(a) {
    const href = a.getAttribute("href") || a.getAttributeNS(XLINK, "href") || "";
    if (!href.startsWith("motion:")) return null;
    try {
      return { dest: href, data: JSON.parse(href.slice(7)) };
    } catch (e) {
      warnOnce("marcador inválido: " + href);
      return null;
    }
  }

  /** Marcadores de motion del frame; los que se parten en varios renglones se unen. */
  function markersOf(svg) {
    const list = [];
    let prev = null;
    for (const a of svg.querySelectorAll("a")) {
      const m = parseMarker(a);
      if (!m) {
        prev = null;
        continue;
      }
      const r = bboxInRoot(a.firstElementChild || a);
      if (prev && prev.dest === m.dest) {
        prev.rects.push(r);
        prev.rect = union(prev.rect, r);
        continue;
      }
      prev = { dest: m.dest, data: m.data, rects: [r], rect: r };
      list.push(prev);
    }
    return list;
  }

  /**
   * Si el rectángulo de un marcador abarca a la hoja. Typst ajusta el rectángulo de un
   * link a la tinta de cada glifo (en una ecuación, el de `·` mide 1 pt de alto y el
   * de un emoji, 0), mientras que la caja de la hoja es la del glifo entero: además
   * del centro adentro, vale un rectángulo alineado que cae dentro de la hoja.
   */
  function claims(r, leaf) {
    if (contains(r, leaf.cx, leaf.cy)) return true;
    // Un glifo más alto que el marcador (una llave, un ∑) que lo atraviesa de arriba a
    // abajo también es suyo; algo mucho más ancho (el fondo del slide) no
    const l = leaf.rect;
    if (l.w > Math.max(2 * r.w, r.w + 8)) return false;
    return leaf.cx >= r.x - 1 && leaf.cx <= r.x + r.w + 1 && r.y >= l.y - 1 && r.y + r.h <= l.y + l.h + 1;
  }

  /**
   * El marcador más chico de tipo `kind` que contiene el centro de la hoja. Los
   * marcadores automáticos (los que agrega la lib, p. ej. en truth-table) pierden
   * contra los que se escriben a mano, aunque sean más chicos.
   */
  function markerFor(leaf, markers, kind) {
    // Una raya o una forma (no un glifo) que un marcador envuelve justo es de ese
    // marcador, aunque caiga adentro de otro más chico: la raya que tacha un bit, con su
    // propio #fx, no viaja con la copia del bit (que es más chica y tiene el mismo centro)
    if (leaf.el.localName === "path") {
      const same = (a, b) => Math.abs(a - b) <= 1.5;
      const own = markers.find((m) => m.data.k === kind && m.rects.length === 1 &&
        same(m.rect.x, leaf.rect.x) && same(m.rect.y, leaf.rect.y) && same(m.rect.w, leaf.rect.w) && same(m.rect.h, leaf.rect.h));
      if (own) return own;
    }
    let best = null;
    for (const m of markers) {
      if (m.data.k !== kind) continue;
      // Algo mucho más ancho que todo el marcador (el fondo de la celda de una tabla, que
      // tiene el · de un $A dot B$ justo en el centro) no es suyo
      if (leaf.rect.w > Math.max(2 * m.rect.w, m.rect.w + 8)) continue;
      if (!m.rects.some((r) => claims(r, leaf))) continue;
      if (!best) {
        best = m;
        continue;
      }
      const ma = !!m.data.a;
      const ba = !!best.data.a;
      if (ma !== ba) {
        if (!ma) best = m;
        continue;
      }
      if (m.rect.w * m.rect.h < best.rect.w * best.rect.h) best = m;
    }
    return best;
  }

  /**
   * Empareja las hojas de dos frames por clave; ante repetidas, la más cercana.
   * Con `strict` solo empareja las que quedaron exactamente en el mismo lugar.
   */
  function match(A, B, strict = false) {
    const byKey = new Map();
    for (const a of A) {
      if (!byKey.has(a.key)) byKey.set(a.key, []);
      byKey.get(a.key).push(a);
    }
    const used = new Set();
    const pairs = [];
    const entering = [];
    // Primero los que no se movieron, para que una hoja repetida no "robe" la pareja de otra
    const pending = [];
    for (const b of B) {
      const cands = byKey.get(b.key);
      const same = cands && cands.find((a) => !used.has(a) && sameCtm(a.ctm, b.ctm));
      if (same) {
        used.add(same);
        pairs.push([same, b]);
      } else pending.push(b);
    }
    for (const b of pending) {
      if (strict) {
        entering.push(b);
        continue;
      }
      const cands = byKey.get(b.key);
      let best = null;
      let bd = Infinity;
      if (cands) {
        for (const a of cands) {
          if (used.has(a)) continue;
          const d = Math.hypot(a.cx - b.cx, a.cy - b.cy);
          if (d < bd) {
            bd = d;
            best = a;
          }
        }
      }
      if (best && !isDigitSwap(best, b, A, B)) {
        used.add(best);
        pairs.push([best, b]);
      } else entering.push(b);
    }
    const exiting = A.filter((a) => !used.has(a));
    return { pairs, entering, exiting };
  }

  /**
   * ¿El "movimiento" de a hacia b es en realidad un valor que cambió en el lugar?
   * En 0010 → 0001 el 1 no viajó: cambiaron dos dígitos de un mismo número. Se
   * reconoce porque donde aterriza b antes había otro carácter, y entre a y b el
   * renglón es continuo (los caracteres están pegados). En cambio, números en cajas
   * separadas (p. ej. un ordenamiento) sí viajan.
   */
  function isDigitSwap(a, b, A, B) {
    // Se comparan posiciones de escritura (origen y renglón base de cada carácter), no
    // las cajas del dibujo: un 1 y un 0 en el mismo lugar tienen cajas distintas (el 1
    // empieza más a la derecha), y cuánto depende del navegador.
    if (!isRun(a) || !isRun(b)) return false;
    const pa = penOf(a);
    const pb = penOf(b);
    if (!pa || !pb || Math.abs(pa.y - pb.y) > 0.5) return false;
    const h = Math.max(a.rect.h, b.rect.h, 1);
    const at = (o, p) => {
      const q = penOf(o);
      return q && Math.abs(q.x - p.x) < 0.8 && Math.abs(q.y - p.y) < 0.5;
    };
    if (!A.some((o) => o !== a && isRun(o) && at(o, pb))) return false;
    // Entre los dos lugares el renglón tiene que ser continuo (caracteres pegados)
    const x0 = Math.min(pa.x, pb.x);
    const x1 = Math.max(pa.x, pb.x);
    const line = B.filter((o) => {
      if (!isRun(o)) return false;
      const q = penOf(o);
      return q && Math.abs(q.y - pb.y) < 0.5 && q.x > x0 - 0.5 && q.x < x1 + 0.5;
    }).sort((p, q) => penOf(p).x - penOf(q).x);
    let reach = x0;
    for (const o of line) {
      if (penOf(o).x - reach > h * 0.35) return false; // un hueco: son cosas separadas
      reach = Math.max(reach, o.rect.x + o.rect.w);
    }
    return line.length > 0 && (penOf(line[line.length - 1]).x >= x1 - 0.8 || reach >= x1 - h * 0.35);
  }

  /** Origen de escritura del primer carácter de un renglón, en coordenadas de la raíz. */
  function penOf(l) {
    if (l.pen === undefined) {
      const u = l.el.firstElementChild;
      l.pen = u ? new DOMPoint(+u.getAttribute("x") || 0, +u.getAttribute("y") || 0).matrixTransform(toRoot(l.el)) : null;
    }
    return l.pen;
  }

  function sameCtm(m, n) {
    return (
      Math.abs(m.a - n.a) < 1e-3 && Math.abs(m.b - n.b) < 1e-3 && Math.abs(m.c - n.c) < 1e-3 &&
      Math.abs(m.d - n.d) < 1e-3 && Math.abs(m.e - n.e) < 0.5 && Math.abs(m.f - n.f) < 0.5
    );
  }

  // ── Ejecución de animaciones ──────────────────────────────────────────────

  /** Un conjunto de animaciones que se puede terminar de golpe (si se avanza antes). */
  class Run {
    constructor() {
      this.anims = [];
      this.cleanups = [];
      this.done = false;
    }
    add(a) {
      if (!a) return;
      for (const x of [].concat(a)) if (x && typeof x.finish === "function") this.anims.push(x);
    }
    onEnd(fn) {
      this.cleanups.push(fn);
    }
    start() {
      Promise.all(this.anims.map((a) => a.finished.catch(() => {}))).then(() => this.end());
      return this;
    }
    finish() {
      for (const a of this.anims) {
        try {
          a.finish();
        } catch (e) {
          /* animaciones infinitas o ya canceladas */
        }
      }
      this.end();
    }
    end() {
      if (this.done) return;
      this.done = true;
      for (const fn of this.cleanups) fn();
      if (running === this) running = null;
    }
  }

  /** Contexto que reciben los efectos (ver effects.js). */
  function effectCtx(rect, opts, dur, extra) {
    opts = opts || {};
    return {
      rect: toPx(rect), // en px, relativo al stage
      box: rect, // lo mismo en unidades del viewBox (pt)
      scale: stageScale(), // px por pt
      stage: { w: stage.clientWidth, h: stage.clientHeight },
      dur: opts.dur != null ? opts.dur : dur,
      delay: opts.delay != null ? opts.delay : 0,
      ease: opts.ease || Motion.config.ease,
      o: opts,
      ...extra,
    };
  }

  function effectDef(name, phase) {
    const def = Motion.effects[name];
    if (def && (def[phase] || (phase === "enter" && def.leaves))) return def;
    warnOnce(`efecto '${name}' sin fase '${phase}', uso fade`);
    return Motion.effects.fade;
  }

  // Hojas del paso anterior, para los efectos que parten de lo que ya estaba ("copy")
  let prevLeaves = [];

  /** Glifos de una hoja de texto: símbolo, origen en el viewBox (pt) y escala. */
  function glyphPoints(el) {
    if (el.localName !== "g") return [];
    const M = toRoot(el);
    const s = Math.hypot(M.a, M.b);
    return [...el.children]
      .filter((u) => u.localName === "use")
      .map((u) => {
        const p = new DOMPoint(+u.getAttribute("x") || 0, +u.getAttribute("y") || 0).matrixTransform(M);
        return { href: u.getAttribute("xlink:href") || u.getAttribute("href"), x: p.x, y: p.y, s };
      });
  }

  /** Lo que un efecto puede saber del grupo de hojas que anima. */
  function groupExtras(g) {
    return {
      leaves: g.leaves,
      /** Hojas del paso anterior ({el, rect, cx, cy, glyphs}); vacío al entrar a un slide o al retroceder. */
      prev: prevLeaves,
      /** Glifos de una hoja de texto: [{href, x, y, s}] en pt (x, y: origen del glifo). */
      glyphs: glyphPoints,
      /** Las hojas del grupo dentro de `root` (la copia que anima el efecto). */
      find: (root) => g.leaves.map((l) => root.querySelector(`[data-mi="${l.i}"]`)).filter(Boolean),
      /** Datos de la imagen `el`: href del asset, info del build (p. ej. waveform) y texto si es SVG. */
      asset: (el) => {
        const href = hrefOf(el);
        return { href, info: (deck.assets && deck.assets[href]) || null, svg: (deck.svgs && deck.svgs[href]) || null };
      },
    };
  }

  /** Copia del frame donde solo se ven las hojas indicadas, para animarlas aparte. */
  function makeOverlay(svg, leaves) {
    const clone = svg.cloneNode(true);
    clone.style.visibility = "hidden";
    const ids = new Set(leaves.map((l) => String(l.i)));
    for (const el of clone.querySelectorAll("[data-mi]")) {
      if (ids.has(el.getAttribute("data-mi"))) el.style.visibility = "visible";
    }
    for (const el of clone.querySelectorAll("a")) el.remove();
    const div = document.createElement("div");
    div.className = "m-overlay";
    div.appendChild(clone);
    stage.appendChild(div);
    return div;
  }

  function clearStyles(leaves) {
    for (const l of leaves) {
      l.el.style.visibility = "";
      l.el.style.opacity = "";
    }
  }

  /** Envuelve `el` en un <g> para animarlo sin pisar su transform; se deshace al terminar. */
  function wrapEl(el, run) {
    const wrap = document.createElementNS(SVGNS, "g");
    el.parentNode.insertBefore(wrap, el);
    wrap.appendChild(el);
    run.onEnd(() => {
      if (wrap.parentNode) wrap.replaceWith(el);
    });
    return wrap;
  }

  /** Recorta `el` (mientras dura la animación) al rectángulo R, en coordenadas de la raíz. */
  let clipSeq = 0;
  function clipTo(el, M, R, run) {
    const inv = M.inverse();
    const p = new DOMPoint(R.x, R.y).matrixTransform(inv);
    const q = new DOMPoint(R.x + R.w, R.y + R.h).matrixTransform(inv);
    const cp = document.createElementNS(SVGNS, "clipPath");
    cp.id = "m-clip-" + ++clipSeq;
    cp.setAttribute("clipPathUnits", "userSpaceOnUse");
    const r = document.createElementNS(SVGNS, "rect");
    r.setAttribute("x", Math.min(p.x, q.x));
    r.setAttribute("y", Math.min(p.y, q.y));
    r.setAttribute("width", Math.abs(q.x - p.x));
    r.setAttribute("height", Math.abs(q.y - p.y));
    cp.appendChild(r);
    el.ownerSVGElement.appendChild(cp);
    const wrap = wrapEl(el, run);
    wrap.setAttribute("clip-path", `url(#${cp.id})`);
    run.onEnd(() => cp.remove());
  }

  /** Mueve la hoja `b` desde donde estaba `a` hasta su lugar (técnica FLIP). */
  function morphLeaf(a, b, run, dur, delay) {
    const P = b.el.parentNode.getScreenCTM();
    const W = P.inverse().multiply(a.ctm).multiply(b.ctm.inverse()).multiply(P);
    const wrap = wrapEl(b.el, run);
    run.add(
      wrap.animate([{ transform: cssMatrix(W) }, { transform: "matrix(1,0,0,1,0,0)" }], {
        duration: dur,
        delay,
        easing: Motion.config.morphEase,
        fill: "backwards",
      }),
    );
  }

  /** Agrupa hojas según el efecto que les toca. */
  function groupLeaves(leaves, pick) {
    const groups = new Map();
    const rest = [];
    for (const l of leaves) {
      const g = pick(l);
      if (!g) {
        rest.push(l);
        continue;
      }
      if (!groups.has(g.id)) groups.set(g.id, { ...g, leaves: [], rect: g.rect || null });
      const grp = groups.get(g.id);
      grp.leaves.push(l);
      if (!g.rect) grp.rect = union(grp.rect, l.rect);
    }
    return { groups: [...groups.values()], rest };
  }

  /** Efecto de entrada de una hoja: #fx, imagen con efecto automático (waveform) o #slide-fx. */
  function pickEnter(l, markers, slideFx) {
    const m = markerFor(l, markers, "fx");
    if (m && m.data.o && (m.data.o.track != null || m.data.o.step != null || m.data.o.from != null)) {
      // Nombres (track, from) y turno (step) son de cada carácter, no separan grupos: el
      // efecto ve todos juntos (para escalonarlos)
      const { track, step, from, ...o } = m.data.o;
      return { id: "fx:" + JSON.stringify([m.data.e, o, m.data.x || null]), effect: m.data.e, opts: m.data.o };
    }
    if (m) return { id: m.dest, effect: m.data.e, opts: m.data.o, rect: m.rect };
    if (l.el.localName === "image") {
      const info = deck.assets && deck.assets[hrefOf(l.el)];
      if (info && info.fx) return { id: "img:" + l.i, effect: info.fx, opts: {}, rect: l.rect };
    }
    if (slideFx) return { id: "slide-fx", effect: slideFx.e, opts: slideFx.o };
    return null;
  }

  function pickExit(l, markers) {
    const m = markerFor(l, markers, "fx");
    if (m && m.data.x) return { id: m.dest, effect: m.data.x, opts: m.data.o, rect: m.rect };
    return null;
  }

  function enterGroups(svg, groups, run, extraDelay = 0) {
    for (const g of groups) {
      const def = effectDef(g.effect, "enter");
      const ctx = effectCtx(g.rect, g.opts, def.dur || Motion.config.fxDur, groupExtras(g));
      ctx.delay += extraDelay;
      if (def.leaves) {
        // Efecto que anima las hojas una por una en la capa (p. ej. filas de una tabla)
        ctx.wrap = (el) => wrapEl(el, run);
        ctx.shift = (el, dx, dy) => {
          const [x, y] = localVec(el, dx, dy);
          return `translate(${x}px, ${y}px)`;
        };
        // Transform CSS para `el` equivalente a la matriz T en coordenadas del viewBox
        ctx.local = (el, T) => {
          const P = toRoot(el);
          return cssMatrix(P.inverse().multiply(T).multiply(P));
        };
        run.add(def.leaves(g.leaves, ctx));
        continue;
      }
      for (const l of g.leaves) l.el.style.visibility = "hidden";
      const ov = makeOverlay(svg, g.leaves);
      run.add(def.enter(ov, ctx));
      run.onEnd(() => {
        ov.remove();
        for (const l of g.leaves) l.el.style.visibility = "";
      });
    }
  }

  function exitGroups(svg, groups, run) {
    for (const g of groups) {
      const def = effectDef(g.effect, "exit");
      for (const l of g.leaves) l.el.style.visibility = "hidden";
      const ov = makeOverlay(svg, g.leaves);
      run.add(def.exit(ov, effectCtx(g.rect, g.opts, def.dur || Motion.config.fxDur, groupExtras(g))));
      run.onEnd(() => ov.remove());
    }
  }

  // ── Refinamientos: cajas que viajan y texto que cambia en parte ──────────

  const NUM_RE = /-?\d*\.?\d+(?:e[-+]?\d+)?/gi;
  const similarSize = (a, b) => (a > 1 && b > 1 ? Math.max(a, b) / Math.min(a, b) < 1.6 : Math.abs(a - b) < 2);

  /**
   * Firma de un path "caja": misma forma de comandos y mismos atributos, sin importar
   * dónde ni de qué tamaño. Una línea horizontal o vertical (p. ej. el borde de una
   * tabla que se achica) también: se empareja con otra de la misma orientación.
   */
  function boxSig(l) {
    const el = l.el;
    if (el.localName !== "path") return null;
    const { w, h } = l.rect;
    if (w < 3 && h < 3) return null;
    let s = (el.getAttribute("d") || "").replace(NUM_RE, "#").replace(/\s+/g, "");
    if (w < 3) s += "|v";
    else if (h < 3) s += "|h";
    for (const a of el.attributes) {
      if (a.name !== "d" && a.name !== "transform" && a.name !== "style" && a.name !== "data-mi") s += "|" + a.name + "=" + a.value;
    }
    return s;
  }

  /**
   * Una caja que sale y otra igual que entra en otro lugar o con otro tamaño son la
   * misma caja que se movió (p. ej. el resaltado de una fila que pasa a la siguiente).
   */
  function refineBoxes(entering, exiting, run, t, used) {
    const pool = new Map();
    for (const x of exiting) {
      if (used.has(x)) continue;
      const s = boxSig(x);
      if (!s) continue;
      if (!pool.has(s)) pool.set(s, []);
      pool.get(s).push(x);
    }
    if (!pool.size) return 0;
    const cands = [];
    for (const e of entering) {
      if (used.has(e)) continue;
      const s = boxSig(e);
      if (!s || !pool.has(s)) continue;
      for (const x of pool.get(s)) {
        const d = Math.hypot(e.cx - x.cx, e.cy - x.cy);
        const similar = similarSize(e.rect.w, x.rect.w) && similarSize(e.rect.h, x.rect.h);
        if (d < vb.w * 0.2 || (similar && d < vb.w * 0.6)) cands.push([d, e, x]);
      }
    }
    cands.sort((p, q) => p[0] - q[0]);
    let n = 0;
    for (const [, e, x] of cands) {
      if (used.has(e) || used.has(x)) continue;
      used.add(e);
      used.add(x);
      x.el.style.visibility = "hidden";
      const wrap = wrapEl(e.el, run);
      const P = toRoot(wrap);
      const sx = e.rect.w > 0.5 ? x.rect.w / e.rect.w : 1;
      const sy = e.rect.h > 0.5 ? x.rect.h / e.rect.h : 1;
      const T = new DOMMatrix().translate(x.rect.x, x.rect.y).scale(sx, sy).translate(-e.rect.x, -e.rect.y);
      const W = P.inverse().multiply(T).multiply(P);
      run.add(
        wrap.animate([{ transform: cssMatrix(W) }, { transform: "matrix(1,0,0,1,0,0)" }], {
          duration: t.morph,
          easing: Motion.config.morphEase,
          fill: "backwards",
        }),
      );
      n++;
    }
    return n;
  }

  function isRun(l) {
    return l.el.localName === "g";
  }

  function sameLine(a, b) {
    const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return ix > -2 && iy > Math.min(a.h, b.h) * 0.5;
  }

  function glyphsOf(l) {
    const M = toRoot(l.el);
    const sc = M.a.toFixed(3) + "," + M.d.toFixed(3);
    return Array.from(l.el.children, (u) => {
      const x = +u.getAttribute("x") || 0;
      const y = +u.getAttribute("y") || 0;
      const p = new DOMPoint(x, y).matrixTransform(M);
      return { u, l, M, lx: x, ly: y, x: p.x, y: p.y, id: hrefOf(u) + "|" + u.getAttribute("fill") + "|" + sc };
    });
  }

  /**
   * Renglones de texto que cambian en parte. En vez de un fundido del renglón entero:
   *   - los caracteres que no cambiaron quedan quietos;
   *   - los que cambiaron en el mismo lugar ruedan, como un odómetro (0 → 1);
   *   - los que se corrieron (por algo que se insertó antes) se deslizan;
   *   - el resto aparece o desaparece con un fundido.
   */
  function refineText(entering, exiting, run, t, used, mode) {
    const E = entering.filter((l) => !used.has(l) && isRun(l));
    const X = exiting.filter((l) => !used.has(l) && isRun(l));
    if (!E.length || !X.length) return 0;

    // Componentes conexas de renglones superpuestos (union-find)
    const parent = new Map();
    const find = (a) => {
      while (parent.get(a) !== a) a = parent.get(a);
      return a;
    };
    for (const l of E) parent.set(l, l);
    for (const l of X) parent.set(l, l);
    for (const e of E) for (const x of X) if (sameLine(e.rect, x.rect)) parent.set(find(e), find(x));
    const isE = new Set(E);
    const comps = new Map();
    for (const l of [...E, ...X]) {
      const r = find(l);
      if (!comps.has(r)) comps.set(r, { E: [], X: [] });
      comps.get(r)[isE.has(l) ? "E" : "X"].push(l);
    }

    const ease = Motion.config.ease;
    let moves = 0;
    for (const c of comps.values()) {
      if (!c.E.length || !c.X.length) continue;
      const eg = c.E.flatMap(glyphsOf);
      const xg = c.X.flatMap(glyphsOf);
      const doneE = new Set();
      const doneX = new Set();
      const byId = new Map();
      for (const x of xg) {
        if (!byId.has(x.id)) byId.set(x.id, []);
        byId.get(x.id).push(x);
      }
      const stable = [];
      for (const g of eg) {
        const hit = (byId.get(g.id) || []).find((x) => !doneX.has(x) && Math.abs(x.x - g.x) < 0.4 && Math.abs(x.y - g.y) < 0.4);
        if (hit) {
          doneE.add(g);
          doneX.add(hit);
          stable.push(hit);
        }
      }
      let rolls = [];
      if (mode.roll) {
        const cand = [];
        const taken = new Set();
        for (const g of eg) {
          if (doneE.has(g)) continue;
          const hit = xg.find((x) => !doneX.has(x) && !taken.has(x) && Math.abs(x.x - g.x) < 0.8 && Math.abs(x.y - g.y) < 0.8);
          if (hit) {
            taken.add(hit);
            cand.push([hit, g]);
          }
        }
        // Pocos caracteres cambiados (un número, una palabra): ruedan. Muchos: es otro texto, fundido.
        if (cand.length && (cand.length <= 4 || cand.length <= 0.4 * Math.max(eg.length, xg.length))) {
          rolls = cand;
          for (const [x, g] of rolls) {
            doneX.add(x);
            doneE.add(g);
          }
        }
      }
      const slides = [];
      if (mode.move) {
        const h = Math.max(...c.E.map((l) => l.rect.h), 8);
        const limit = Math.max(40, 4 * h);
        const cand = [];
        for (const g of eg) {
          if (doneE.has(g)) continue;
          for (const x of byId.get(g.id) || []) {
            if (doneX.has(x)) continue;
            const d = Math.hypot(x.x - g.x, x.y - g.y);
            if (d < limit) cand.push([d, x, g]);
          }
        }
        cand.sort((p, q) => p[0] - q[0]);
        for (const [, x, g] of cand) {
          if (doneX.has(x) || doneE.has(g)) continue;
          doneX.add(x);
          doneE.add(g);
          slides.push([x, g]);
        }
      }
      // Nada (o casi nada) en común: fundido normal. Un par de letras que coinciden por
      // casualidad entre dos títulos distintos no cuentan: quedarían sueltas, quietas.
      const minStable = Math.min(4, Math.max(2, Math.ceil(0.4 * Math.min(eg.length, xg.length))));
      if (!rolls.length && !slides.length && stable.length < minStable) continue;
      for (const l of c.E) used.add(l);
      for (const l of c.X) used.add(l);
      moves += slides.length ? 1 : 0;

      for (const x of stable) x.u.style.visibility = "hidden";
      for (const [x, g] of slides) {
        x.u.style.visibility = "hidden";
        const p = new DOMPoint(x.x, x.y).matrixTransform(g.M.inverse());
        run.add(
          g.u.animate([{ transform: `translate(${p.x - g.lx}px, ${p.y - g.ly}px)` }, { transform: "translate(0px, 0px)" }], {
            duration: t.morph,
            easing: Motion.config.morphEase,
            fill: "backwards",
          }),
        );
      }
      for (const [x, g] of rolls) {
        // Como un odómetro: cada carácter rueda dentro de su propia ventana. El viejo sale
        // por arriba y el nuevo entra por abajo, pegados, y fuera de la ventana no se ven.
        const r0 = bboxInRoot(x.u);
        const r1 = bboxInRoot(g.u);
        const h = Math.max(r0.h, r1.h, 1);
        const top = Math.min(r0.y, r1.y) - h * 0.12;
        const bot = Math.max(r0.y + r0.h, r1.y + r1.h) + h * 0.12;
        const left = Math.min(r0.x, r1.x) - h * 0.3;
        const right = Math.max(r0.x + r0.w, r1.x + r1.w) + h * 0.3;
        const win = { x: left, y: top, w: right - left, h: bot - top };
        clipTo(x.u, x.M, win, run);
        clipTo(g.u, g.M, win, run);
        const d = win.h * (mode.back ? -1 : 1);
        const [ox, oy] = vecIn(x.M, 0, -d); // el viejo se va hacia arriba
        const [nx, ny] = vecIn(g.M, 0, d); // el nuevo viene de abajo
        const opts = { duration: t.roll, easing: Motion.config.morphEase };
        run.add(x.u.animate([{ transform: "translate(0px, 0px)", opacity: 1 }, { transform: `translate(${ox}px, ${oy}px)`, opacity: 0 }], { ...opts, fill: "forwards" }));
        run.add(g.u.animate([{ transform: `translate(${nx}px, ${ny}px)`, opacity: 0 }, { transform: "translate(0px, 0px)", opacity: 1 }], { ...opts, fill: "backwards" }));
      }
      // Lo nuevo del renglón aparece cuando lo que se corre ya casi llegó (el morph arranca
      // lento): si no, se pisan un instante.
      const inDelay = (slides.length ? t.morph * 0.75 : 0) + (mode.inDelay || 0);
      for (const g of eg) {
        if (doneE.has(g)) continue;
        run.add(g.u.animate([{ opacity: 0 }, { opacity: 1 }], { duration: t.step, delay: inDelay, easing: ease, fill: "backwards" }));
      }
      for (const x of xg) {
        if (doneX.has(x)) continue;
        run.add(x.u.animate([{ opacity: 1 }, { opacity: 0 }], { duration: t.step * 0.6, easing: ease, fill: "forwards" }));
      }
    }
    return moves;
  }

  // ── Transiciones ──────────────────────────────────────────────────────────

  function slideInfo(index) {
    return (deck.slides && deck.slides[deck.frames[index].slide]) || {};
  }

  /**
   * Paso de un frame al siguiente (o al anterior, con back). La capa nueva va abajo
   * y la vieja arriba mostrando solo lo que sale.
   * opts: morph, slideFx, back, strict (solo empareja lo que no se movió),
   *       inDelay / outDur (para usarla como transición entre slides).
   */
  function stepTransition(from, to, opts) {
    const run = new Run();
    const cfg = Motion.config;
    const back = !!opts.back;
    const k = back ? cfg.backFactor : 1;
    const t = { step: cfg.stepDur * k, morph: cfg.morphDur * k, roll: cfg.rollDur * k };
    const A = analyze(from.svg);
    const B = analyze(to.svg);
    const mA = markersOf(from.svg);
    const mB = markersOf(to.svg);
    // #track (o #fx(.., track: id)): una hoja sólo se empareja con otra del mismo nombre.
    // Con links anidados cada carácter queda sólo en el más interno: por eso un efecto
    // lleva el nombre como opción en vez de envolverse en un #track.
    for (const [L, M] of [[A, mA], [B, mB]]) {
      for (const l of L) {
        const t = markerFor(l, M, "id");
        const f = t ? null : markerFor(l, M, "fx");
        const name = t ? t.data.n : f && f.data.o && f.data.o.track;
        if (f && f.data.o && f.data.o.step != null) l.step = +f.data.o.step;
        if (f && f.data.o && f.data.o.from != null) l.from = String(f.data.o.from);
        if (name != null) {
          l.key += "\u0000" + name;
          l.track = String(name);
        }
      }
    }
    // Los glifos se miden ahora: más adelante el frame viejo puede no estar dibujado
    prevLeaves = back ? [] : A.map((a) => ({ ...a, glyphs: glyphPoints(a.el) }));
    const m = match(A, B, !!opts.strict);
    const { pairs } = m;
    // Lo que queda debajo de un componente vivo que tapa (#live, cover: true) y sigue
    // montado entre los dos frames lo anima el componente: si lo animara el player, sus
    // overlays quedarían por encima. (Al entrar al slide el componente recién aparece
    // y lo de abajo entra como siempre.)
    const isCover = (x) => x.data.k === "live" && x.data.c !== false;
    const livesA = new Set(mA.filter(isCover).map((x) => x.dest));
    const covers = mB.filter((x) => isCover(x) && livesA.has(x.dest)).map((x) => x.rect);
    const free = (l) => !covers.some((r) => contains(r, l.rect.x + l.rect.w / 2, l.rect.y + l.rect.h / 2));
    const entering = covers.length ? m.entering.filter(free) : m.entering;
    const exiting = covers.length ? m.exiting.filter(free) : m.exiting;

    // Lo que no cambió se ve en la capa nueva (debajo) y se oculta en la vieja. Excepto si
    // en la vieja tiene debajo algo que se va (p. ej. el fondo de una fila que deja de estar
    // resaltada): ese fondo, mientras se desvanece, taparía la copia de abajo.
    const overlap = (p, q) => {
      const w = Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x);
      const h = Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y);
      return w > 0 && h > 0;
    };
    for (const [a, b] of pairs) {
      if (sameCtm(a.ctm, b.ctm) && exiting.some((x) => x.i < a.i && overlap(x.rect, a.rect))) continue;
      a.el.style.visibility = "hidden";
    }

    // Un fondo que se va, en el lugar adonde llega algo que viaja (el resaltado que baja a
    // una fila con fondo gris): queda hasta que lo que llega lo tapa. Se pasa una copia a
    // la capa nueva, justo debajo de lo que viaja; en la vieja (que está arriba) lo taparía.
    const parked = new Set();
    if (opts.morph) {
      const covered = (big, r) => {
        const w = Math.min(big.x + big.w, r.x + r.w) - Math.max(big.x, r.x);
        const h = Math.min(big.y + big.h, r.y + r.h) - Math.max(big.y, r.y);
        return w > 0 && h > 0 && w * h >= 0.9 * r.w * r.h;
      };
      for (const [a, b] of pairs) {
        if (sameCtm(a.ctm, b.ctm) || isRun(b)) continue;
        for (const x of exiting) {
          if (parked.has(x) || isRun(x) || !covered(b.rect, x.rect)) continue;
          const g = document.createElementNS(SVGNS, "g");
          g.setAttribute("transform", cssMatrix(toRoot(b.el.parentNode).inverse().multiply(toRoot(x.el.parentNode))));
          g.appendChild(x.el.cloneNode(true));
          b.el.parentNode.insertBefore(g, b.el);
          run.onEnd(() => g.remove());
          x.el.style.visibility = "hidden";
          parked.add(x);
        }
      }
    }

    let moved = 0;
    if (opts.morph) {
      for (const [a, b] of pairs) {
        if (!sameCtm(a.ctm, b.ctm)) {
          morphLeaf(a, b, run, t.morph, 0);
          moved++;
        }
      }
    }

    // Efectos de #fx / #slide-fx / automáticos. Al retroceder no: todo vuelve con un fundido.
    const used = new Set(parked);
    const fxIn = back ? [] : groupLeaves(entering, (l) => pickEnter(l, mB, opts.slideFx)).groups;
    const fxOut = back ? [] : groupLeaves(exiting.filter((l) => !parked.has(l)), (l) => pickExit(l, mA)).groups;
    for (const g of [...fxIn, ...fxOut]) for (const l of g.leaves) used.add(l);

    if (!opts.strict) moved += refineBoxes(entering, exiting, run, t, used);
    // Lo nuevo entra cuando lo que se mueve ya casi llegó (el morph arranca lento)
    let enterDelay = (moved ? t.morph * 0.75 : 0) + (opts.inDelay || 0);
    const textMoves = refineText(entering, exiting, run, t, used, {
      roll: !opts.strict,
      move: !opts.strict && opts.morph,
      back,
      inDelay: enterDelay,
    });
    // Si solo se corrió texto, lo demás que entra también espera a que se acomode
    if (textMoves && !moved) enterDelay += t.morph * 0.75;
    moved += textMoves;

    // Lo que entra. Con "flow" todo entra en una misma cascada de arriba hacia abajo:
    // también los objetos con efecto propio esperan su turno según dónde están.
    // Una imagen que reemplaza a otra en el mismo lugar (los pasos de un diagrama): la
    // nueva aparece con un fundido, sin moverse, mientras la vieja sigue entera arriba y
    // se va recién al final. Lo que tienen en común queda firme y no salta (también con
    // PNG transparentes).
    const swapOut = new Set();
    const sameBox = (p, q) => {
      const tol = Math.max(2, 0.03 * Math.max(p.w, p.h));
      return Math.abs(p.x - q.x) < tol && Math.abs(p.y - q.y) < tol && Math.abs(p.w - q.w) < tol && Math.abs(p.h - q.h) < tol;
    };
    for (const l of entering) {
      if (used.has(l) || l.el.localName !== "image") continue;
      const x = exiting.find((x) => !used.has(x) && !swapOut.has(x) && x.el.localName === "image" && sameBox(x.rect, l.rect));
      if (!x) continue;
      used.add(l);
      swapOut.add(x);
      run.add(l.el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: t.step, easing: cfg.ease, fill: "backwards" }));
    }

    const rest = entering.filter((l) => !used.has(l));
    const effect = back ? "fade" : opts.restEffect || cfg.stepEffect;
    const ropts = back ? { dur: t.step } : { dur: t.step, ...(opts.restOpts || cfg.stepOpts) };
    let cascade = () => 0;
    if (effect === "flow") {
      let top = Infinity;
      let bot = -Infinity;
      for (const l of rest) (top = Math.min(top, l.rect.y)), (bot = Math.max(bot, l.rect.y));
      for (const g of fxIn) (top = Math.min(top, g.rect.y)), (bot = Math.max(bot, g.rect.y));
      if (top < Infinity) {
        const range = Math.max(bot - top, 1);
        const spread = (ropts.spread != null ? ropts.spread : 300) * Math.min(1, range / 200);
        Object.assign(ropts, { top, range, spread: spread });
        cascade = (y) => (spread * (y - top)) / range;
      }
    }
    for (const g of fxIn) enterGroups(to.svg, [g], run, enterDelay + cascade(g.rect.y));
    if (rest.length) {
      let r = null;
      for (const l of rest) r = union(r, l.rect);
      enterGroups(to.svg, [{ id: "rest", effect, opts: ropts, leaves: rest, rect: r }], run, enterDelay);
    }

    // Lo que sale
    exitGroups(from.svg, fxOut, run);
    const outDur = opts.outDur || (moved ? t.morph * 0.35 : t.step * 0.7);
    for (const l of exiting) {
      if (used.has(l) || parked.has(l)) continue;
      if (swapOut.has(l)) {
        run.add(l.el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: t.step * 0.3, delay: t.step * 0.7, fill: "forwards" }));
        continue;
      }
      if (opts.outDx) {
        const w = wrapEl(l.el, run);
        const [x, y] = localVec(w, -opts.outDx, 0);
        run.add(
          w.animate([{ opacity: 1, transform: "translate(0px, 0px)" }, { opacity: 0, transform: `translate(${x}px, ${y}px)` }], {
            duration: outDur,
            easing: "cubic-bezier(.4,0,.6,1)",
            fill: "forwards",
          }),
        );
        continue;
      }
      run.add(l.el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: outDur, easing: cfg.ease, fill: "forwards" }));
    }

    run.onEnd(() => {
      from.div.remove();
      clearStyles(B);
    });
    return run;
  }

  /**
   * Cambio de slide. Sin #transition: lo que no cambia (barra de título, pie, fondo)
   * queda quieto, lo viejo se va y lo nuevo aparece. Con #transition: la transición
   * de página completa que se pidió, y después los #fx del primer frame.
   */
  function slideTransition(from, to, info) {
    const t = info.transition;
    if (!t || t.e === "morph") {
      stage.insertBefore(to.div, from.div);
      if (t) return stepTransition(from, to, { morph: true });
      const cfg = Motion.config;
      return stepTransition(from, to, {
        strict: true,
        inDelay: 150,
        outDur: 200,
        outDx: cfg.slideOut,
        restEffect: cfg.slideEffect,
        restOpts: cfg.slideOpts,
      });
    }

    const run = new Run();
    const cfg = Motion.config;
    // Medir antes de mover las capas
    const B = analyze(to.svg);
    const mB = markersOf(to.svg);
    const { groups } = groupLeaves(B, (l) => pickEnter(l, mB, null));

    stage.appendChild(to.div); // la capa nueva arriba
    let def = Motion.transitions[t.e];
    if (!def) {
      warnOnce(`transición '${t.e}' desconocida, uso fade`);
      def = Motion.transitions.fade;
    }
    const o = t.o || {};
    const dur = o.dur != null ? o.dur : def.dur || cfg.slideDur;
    run.add(def.run(from.div, to.div, { dur, ease: o.ease || cfg.ease, o, stage: { w: stage.clientWidth, h: stage.clientHeight } }));
    prevLeaves = []; // entre slides no hay de dónde copiar
    enterGroups(to.svg, groups, run, dur * 0.6);

    run.onEnd(() => {
      from.div.remove();
      to.div.style.transform = "";
      to.div.style.opacity = "";
      clearStyles(B);
    });
    return run;
  }

  /** Volver al slide anterior: un fundido corto, sin efectos. */
  function backFade(from, to) {
    const run = new Run();
    stage.appendChild(to.div);
    run.add(to.div.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: Motion.config.ease, fill: "backwards" }));
    run.onEnd(() => from.div.remove());
    return run;
  }

  // ── Decoraciones persistentes: spotlight y componentes vivos ──────────────

  /** Si el paso `n` (1, 2, …) está en `at`, escrito como en touying: 2, "2-4", "3-", "1, 3", [2, 4]. */
  function stepIn(at, n) {
    if (at == null) return true;
    if (Array.isArray(at)) return at.some((a) => stepIn(a, n));
    if (typeof at === "number") return at === n;
    return String(at)
      .split(",")
      .some((part) => {
        const [a, b] = part.split("-").map((x) => x.trim());
        if (b === undefined) return Number(a) === n;
        return n >= (a === "" ? 1 : Number(a)) && (b === "" || n <= Number(b));
      });
  }

  /**
   * Los huecos del velo en el frame: un rectángulo (con margen) por cada zona en foco.
   * Los pedazos que se tocan se unen: los glifos de una ecuación o los renglones de un
   * párrafo forman un único hueco; una ecuación y un área de una imagen, dos.
   */
  function spotHoles(index, markers) {
    const n = deck.frames[index].overlay + 1;
    const spots = markers.filter((m) => m.data.k === "spot" && stepIn(m.data.at, n));
    if (!spots.length) return null;
    const o = spots[0].data.o || {};
    let holes = [];
    for (const s of spots) {
      const pad = s.data.o && s.data.o.pad != null ? s.data.o.pad : 8;
      for (const r of s.rects) holes.push({ x: r.x - pad, y: r.y - pad, w: r.w + 2 * pad, h: r.h + 2 * pad });
    }
    const touch = (p, q) => p.x <= q.x + q.w && q.x <= p.x + p.w && p.y <= q.y + q.h && q.y <= p.y + p.h;
    for (let merged = true; merged; ) {
      merged = false;
      outer: for (let a = 0; a < holes.length; a++)
        for (let b = a + 1; b < holes.length; b++)
          if (touch(holes[a], holes[b])) {
            holes[a] = union(holes[a], holes[b]);
            holes.splice(b, 1);
            merged = true;
            break outer;
          }
    }
    holes.sort((p, q) => p.y - q.y || p.x - q.x);
    return { holes, dim: o.dim != null ? o.dim : 0.55 };
  }

  /**
   * Empareja los huecos de antes con los de después con el menor recorrido total (entre
   * centros). Devuelve pares [i, j]; i o j es null para un hueco que se cierra o se abre.
   * Con muchos huecos (más de 6 de cada lado), en orden de lectura.
   */
  function pairHoles(from, to) {
    const c = (r) => [r.x + r.w / 2, r.y + r.h / 2];
    const dist = (a, b) => Math.hypot(c(a)[0] - c(b)[0], c(a)[1] - c(b)[1]);
    const n = Math.min(from.length, to.length);
    const big = from.length >= to.length;
    const L = big ? from : to; // el lado con más huecos
    const S = big ? to : from;
    let best = null;
    if (L.length <= 6) {
      // Para cada hueco del lado chico, cuál del grande le toca (todas las combinaciones)
      let bestCost = Infinity;
      const pick = (k, used, acc, cost) => {
        if (cost >= bestCost) return;
        if (k === S.length) [bestCost, best] = [cost, acc.slice()];
        else
          for (let m = 0; m < L.length; m++)
            if (!used.has(m)) {
              used.add(m);
              acc.push(m);
              pick(k + 1, used, acc, cost + dist(S[k], L[m]));
              acc.pop();
              used.delete(m);
            }
      };
      pick(0, new Set(), [], 0);
    } else best = [...Array(n).keys()];
    const out = [];
    const usedL = new Set(best);
    best.forEach((m, k) => out.push(big ? [m, k] : [k, m]));
    L.forEach((_, m) => { if (!usedL.has(m)) out.push(big ? [m, null] : [null, m]); });
    return out;
  }

  function veilPath(holes) {
    const m = 50;
    let d = `M${vb.x - m},${vb.y - m}h${vb.w + 2 * m}v${vb.h + 2 * m}h${-(vb.w + 2 * m)}Z`;
    for (const r of holes) {
      const k = Math.max(0, Math.min(8, r.w / 2, r.h / 2));
      d +=
        `M${r.x + k},${r.y}h${r.w - 2 * k}a${k},${k} 0 0 1 ${k},${k}v${r.h - 2 * k}a${k},${k} 0 0 1 ${-k},${k}` +
        `h${-(r.w - 2 * k)}a${k},${k} 0 0 1 ${-k},${-k}v${-(r.h - 2 * k)}a${k},${k} 0 0 1 ${k},${-k}Z`;
    }
    return d;
  }

  function updateSpotlight(index, markers, animate) {
    const spot = spotHoles(index, markers);
    if (!spot) {
      if (veil) {
        const old = veil;
        veil = null;
        old.el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, fill: "forwards" }).finished.then(() => old.el.remove());
      }
      return;
    }
    const fill = `rgba(20,20,25,${spot.dim})`;
    if (veil && animate) {
      // El foco viaja: cada hueco va al nuevo que le queda más cerca (el emparejamiento de
      // menor recorrido total, así dos focos no se cruzan, p. ej. uno en el código y otro
      // en el dibujo); los que sobran se cierran sobre su centro y los nuevos se abren
      // desde el suyo.
      const from = veil.holes;
      const to = spot.holes;
      const dot = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2, w: 0, h: 0 });
      const pairs = [];
      for (const [i, j] of pairHoles(from, to)) pairs.push([i == null ? dot(to[j]) : from[i], j == null ? dot(from[i]) : to[j]]);
      const v = veil;
      v.holes = to;
      v.path.setAttribute("fill", fill);
      const clock = v.el.animate([{ opacity: 1 }, { opacity: 1 }], { duration: Motion.config.morphDur, easing: Motion.config.morphEase });
      const lerp = (a, b, t) => a + (b - a) * t;
      const frame = () => {
        if (veil !== v) return;
        const p = clock.effect.getComputedTiming().progress;
        const t = p == null ? 1 : p;
        const rs = pairs.map(([a, b]) => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), w: lerp(a.w, b.w, t), h: lerp(a.h, b.h, t) }));
        v.path.setAttribute("d", veilPath(p == null ? to : rs));
        if (p != null) requestAnimationFrame(frame);
      };
      frame();
      return;
    }
    if (veil) veil.el.remove();
    const el = document.createElementNS(SVGNS, "svg");
    el.setAttribute("class", "m-veil");
    el.setAttribute("viewBox", `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
    el.setAttribute("preserveAspectRatio", "none");
    const path = document.createElementNS(SVGNS, "path");
    path.setAttribute("fill-rule", "evenodd");
    path.setAttribute("fill", fill);
    path.setAttribute("d", veilPath(spot.holes));
    el.appendChild(path);
    stage.appendChild(el);
    veil = { el, path, holes: spot.holes };
    if (animate) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 400, delay: 150, easing: "ease-out", fill: "backwards" });
  }

  function updateLive(index, svg, markers, animate) {
    const lives = markers.filter((m) => m.data.k === "live");
    const frame = deck.frames[index];
    const seen = new Set();
    const counts = new Map();
    for (const m of lives) {
      const n = (counts.get(m.dest) || 0) + 1;
      counts.set(m.dest, n);
      const key = frame.slide + "|" + m.dest + "|" + n;
      seen.add(key);
      const def = Motion.components[m.data.n];
      if (!def) {
        warnOnce(`componente '${m.data.n}' desconocido`);
        continue;
      }
      let inst = liveInstances.get(key);
      const fresh = !inst;
      if (fresh) {
        const el = document.createElement("div");
        el.className = "m-live";
        if (m.data.c) el.style.background = "var(--m-page-bg, #fafafa)";
        stage.appendChild(el);
        inst = { def, el, data: {} };
        liveInstances.set(key, inst);
      }
      toPercentStyle(inst.el, m.rect);
      const ctx = {
        el: inst.el,
        state: m.data.s || {},
        data: inst.data, // estado propio del componente, persiste entre pasos
        frame: index,
        slide: frame.slide,
        overlay: frame.overlay,
        rect: m.rect,
        animate,
        deck,
        Motion,
        /** hrefs de las imágenes visibles del frame dentro del rect del componente */
        imagesInside() {
          return ctx.images().map((i) => i.href);
        },
        /** Las mismas imágenes con su rectángulo (en unidades del slide, como rect) */
        images() {
          const out = [];
          for (const img of svg.querySelectorAll("image")) {
            const r = staticBoxInRoot(img);
            if (contains(m.rect, r.x + r.w / 2, r.y + r.h / 2)) {
              out.push({ href: img.getAttribute("href") || img.getAttributeNS(XLINK, "href"), rect: r });
            }
          }
          return out;
        },
      };
      try {
        if (fresh) {
          def.mount && def.mount(ctx);
          if (animate && running && !running.done) {
            // Mientras entra el slide se ve (y se anima) la versión estática de abajo, que
            // muestra lo mismo; el componente toma su lugar cuando termina la transición.
            const el = inst.el;
            el.style.visibility = "hidden";
            running.onEnd(() => (el.style.visibility = ""));
          } else if (animate) {
            inst.el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 250, fill: "backwards" });
          }
        } else {
          def.update && def.update(ctx);
        }
      } catch (e) {
        console.error(`[motion] componente '${m.data.n}':`, e);
      }
    }
    for (const [key, inst] of liveInstances) {
      if (seen.has(key)) continue;
      try {
        inst.def.unmount && inst.def.unmount({ el: inst.el, data: inst.data });
      } catch (e) {
        console.error(e);
      }
      inst.el.remove();
      liveInstances.delete(key);
    }
  }

  // ── Navegación ────────────────────────────────────────────────────────────

  function renderLayer(index) {
    const div = document.createElement("div");
    div.className = "m-layer";
    div.innerHTML = deck.frames[index].svg;
    stage.appendChild(div);
    return { div, svg: div.querySelector("svg"), index };
  }

  function go(index, animate = true) {
    index = Math.max(0, Math.min(deck.frames.length - 1, index));
    if (index === cur) return;
    if (running) running.finish();

    const from = curLayer;
    const to = renderLayer(index);
    // Se anima solo de a un paso (adelante o atrás); los saltos son instantáneos
    const step = !!from && animate && !document.hidden && Math.abs(index - cur) === 1;
    const back = index < cur;

    if (!step) {
      if (from) from.div.remove();
    } else if (deck.frames[index].slide === deck.frames[cur].slide) {
      stage.insertBefore(to.div, from.div); // la vieja arriba
      const info = slideInfo(index);
      running = stepTransition(from, to, { morph: info.morph !== false, slideFx: info.fx, back }).start();
    } else if (back) {
      running = backFade(from, to).start();
    } else {
      running = slideTransition(from, to, slideInfo(index)).start();
    }

    cur = index;
    curLayer = to;
    const markers = markersOf(to.svg);
    updateLive(index, to.svg, markers, step);
    updateSpotlight(index, markers, step);

    const h = "#" + placeOf(index);
    if (location.hash !== h) history.replaceState(null, "", h);
    showHud();
  }

  // Un lugar del deck se nombra "S.k": slide S (el número de touying, el del HUD) y paso k
  // (desde 1). Así la URL no se corre al agregar pasos en otros slides. "S" solo es el primer
  // paso del slide, y un paso que ya no existe cae en el último del slide.
  function placeOf(index) {
    const f = deck.frames[index];
    return `${f.slide}.${f.overlay + 1}`;
  }
  function frameOf(place) {
    try {
      place = decodeURIComponent(place);
    } catch {
      return -1;
    }
    const m = /^\s*([^.\s]+)(?:\.(\d+))?\s*$/.exec(place);
    if (!m) return -1;
    const ofSlide = deck.frames.map((f, i) => [f, i]).filter(([f]) => f.slide === m[1]);
    if (!ofSlide.length) return -1;
    const k = m[2] ? parseInt(m[2], 10) - 1 : 0;
    const hit = ofSlide.find(([f]) => f.overlay === k);
    return hit ? hit[1] : ofSlide[ofSlide.length - 1][1];
  }

  function next() {
    go(cur + 1, true);
  }
  function prev() {
    go(cur - 1, true);
  }

  /** Índice del primer frame del slide anterior / siguiente. */
  function slideStart(dir) {
    const label = deck.frames[cur].slide;
    let i = cur;
    if (dir > 0) {
      while (i < deck.frames.length && deck.frames[i].slide === label) i++;
      return i;
    }
    while (i > 0 && deck.frames[i - 1].slide === label) i--;
    if (i === cur || dir < 0) {
      i--;
      const l2 = i >= 0 ? deck.frames[i].slide : null;
      while (i > 0 && deck.frames[i - 1].slide === l2) i--;
    }
    return i;
  }

  // ── Saltos y menú de navegación ───────────────────────────────────────────

  let jumpedFrom = -1; // desde dónde fue el último salto, para volver con "-"

  /** Salta sin animar y recuerda de dónde salió. */
  function jump(index) {
    index = Math.max(0, Math.min(deck.frames.length - 1, index));
    if (index === cur) return;
    jumpedFrom = cur;
    go(index, false);
  }
  function jumpBack() {
    if (jumpedFrom >= 0) jump(jumpedFrom);
  }

  let menuEl, menuInput, menuList;
  let menuItems = []; // {el, f, slide, section, text, hit}, en el orden del deck
  let menuSel = null;

  /** Sin mayúsculas ni acentos, para buscar. */
  const plain = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const menuOpen = () => menuEl.classList.contains("show");

  function buildMenu() {
    menuEl = document.createElement("div");
    menuEl.className = "m-menu";
    const box = document.createElement("div");
    box.className = "m-menu-box";
    menuInput = document.createElement("input");
    menuInput.type = "text";
    menuInput.placeholder = "Buscar por título o número";
    menuInput.setAttribute("aria-label", menuInput.placeholder);
    menuInput.autocomplete = "off";
    menuInput.spellcheck = false;
    menuList = document.createElement("div");
    menuList.className = "m-menu-list";
    box.append(menuInput, menuList);
    menuEl.appendChild(box);
    document.body.appendChild(menuEl);

    let section = null;
    for (const h of deck.outline || []) {
      const slide = deck.frames[h.f].slide;
      const el = document.createElement("div");
      el.className = h.l === 1 ? "m-menu-item m-menu-section" : "m-menu-item";
      const num = document.createElement("span");
      num.className = "m-menu-num";
      num.textContent = slide;
      el.append(num, h.t);
      menuList.appendChild(el);
      const item = { el, f: h.f, slide, section, text: plain(h.t) };
      if (h.l === 1) section = item;
      menuItems.push(item);
      el.addEventListener("click", () => menuGo(item));
    }

    menuInput.addEventListener("input", filterMenu);
    // Que un clic en la lista no le saque el foco a la búsqueda
    menuEl.addEventListener("mousedown", (e) => e.target !== menuInput && e.preventDefault());
    menuEl.addEventListener("click", (e) => e.target === menuEl && closeMenu());
  }

  /** El ítem del lugar actual: el último título que ya pasó. */
  function menuCurrent() {
    let hit = null;
    for (const it of menuItems) if (it.f <= cur) hit = it;
    return hit;
  }

  function selectItem(item, block = "nearest") {
    if (menuSel) menuSel.el.classList.remove("sel");
    menuSel = item || null;
    if (!menuSel) return;
    menuSel.el.classList.add("sel");
    menuSel.el.scrollIntoView({ block });
  }

  function filterMenu() {
    const query = plain(menuInput.value).trim();
    const words = query.split(/\s+/).filter(Boolean);
    const number = /^\d+$/.test(query);
    const hits = menuItems.filter((it) =>
      words.every((w) => it.text.includes(w)) || (number && it.slide.startsWith(query)));
    // Cada resultado va con el título de su sección, que da contexto pero no se elige
    const context = new Set(hits.map((it) => it.section));
    for (const it of menuItems) {
      it.hit = hits.includes(it);
      it.el.hidden = !it.hit && !context.has(it);
      it.el.classList.toggle("context", !it.hit);
    }
    if (!words.length) selectItem(menuCurrent(), "center");
    else selectItem((number && hits.find((it) => it.slide === query)) || hits[0]);
  }

  function openMenu() {
    helpEl.classList.remove("show");
    const here = menuCurrent();
    for (const it of menuItems) it.el.classList.toggle("here", it === here);
    menuInput.value = "";
    menuEl.classList.add("show");
    filterMenu();
    menuInput.focus();
  }
  function closeMenu() {
    menuEl.classList.remove("show");
    menuInput.blur();
  }

  function menuGo(item) {
    closeMenu();
    // En el slide donde ya se está no se pierde el paso
    if (item && item.slide !== deck.frames[cur].slide) jump(item.f);
  }

  function moveSel(d) {
    const hits = menuItems.filter((it) => it.hit);
    if (!hits.length) return;
    const i = hits.indexOf(menuSel) + d;
    selectItem(hits[Math.max(0, Math.min(hits.length - 1, i))]);
  }

  /** Teclas con el menú abierto; las demás escriben en la búsqueda. */
  function onMenuKey(e) {
    switch (e.key) {
      case "ArrowDown":
        moveSel(1);
        break;
      case "ArrowUp":
        moveSel(-1);
        break;
      case "PageDown":
        moveSel(10);
        break;
      case "PageUp":
        moveSel(-10);
        break;
      case "Enter":
        if (menuSel) menuGo(menuSel);
        break;
      case "Escape":
        closeMenu();
        break;
      case "Backspace":
        // La otra forma de cerrar, por si el navegador usa Escape para salir de pantalla completa
        if (menuInput.value) return;
        closeMenu();
        break;
      case "Tab":
        break;
      default:
        if (document.activeElement !== menuInput) menuInput.focus();
        return;
    }
    e.preventDefault();
  }

  let hudTimer;
  function showHud() {
    const f = deck.frames[cur];
    const total = deck.frames[deck.frames.length - 1].slide;
    const steps = deck.frames.filter((x) => x.slide === f.slide).length;
    hud.textContent = `${f.slide} / ${total}` + (steps > 1 ? `  ·  paso ${f.overlay + 1}/${steps}` : "");
    hud.classList.add("show");
    clearTimeout(hudTimer);
    hudTimer = setTimeout(() => hud.classList.remove("show"), 1500);
  }

  function toast(msg) {
    const t = document.createElement("div");
    t.className = "m-toast";
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 4000);
  }

  /**
   * Pantalla completa, con Escape para el player (cerrar el menú o la ayuda) y no para salir.
   * Firefox lo toma de `keyboardLock`; Chrome y Edge, de navigator.keyboard. Donde no hay
   * ninguno de los dos, Escape sale, como siempre. Mantenerlo apretado sale en todos.
   */
  async function toggleFullscreen() {
    const keys = navigator.keyboard;
    try {
      if (document.fullscreenElement) {
        if (keys && keys.unlock) keys.unlock();
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen({ keyboardLock: "browser" });
        if (keys && keys.lock) await keys.lock(["Escape"]);
      }
    } catch (e) {
      /* sin permiso para tomar Escape (o para la pantalla completa): queda lo que haga el navegador */
    }
  }

  let typed = "";
  function onKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if (menuOpen()) {
      onMenuKey(e);
      return;
    }
    const k = e.key;
    // El punto separa slide y paso (44.2) solo después de un dígito: solo, es pantalla negra
    if (/^[0-9]$/.test(k) || (k === "." && typed)) {
      typed += k;
      return;
    }
    if (k === "Enter" && typed) {
      const i = frameOf(typed);
      typed = "";
      if (i >= 0) jump(i);
      return;
    }
    typed = "";
    switch (k) {
      case "ArrowRight":
      case "ArrowDown":
      case "PageDown":
      case " ":
      case "Enter":
      case "n":
        next();
        break;
      case "ArrowLeft":
      case "ArrowUp":
      case "PageUp":
      case "Backspace":
      case "p":
        prev();
        break;
      case "N":
        go(slideStart(1), false);
        break;
      case "P":
        go(slideStart(-1), false);
        break;
      case "Home":
        jump(0);
        break;
      case "End":
        jump(deck.frames.length - 1);
        break;
      case "m":
        openMenu();
        break;
      case "-":
        jumpBack();
        break;
      case "f":
        toggleFullscreen();
        break;
      case "b":
      case ".":
        blackEl.classList.toggle("on");
        break;
      case "?":
      case "h":
        helpEl.classList.toggle("show");
        break;
      case "Escape":
        helpEl.classList.remove("show");
        break;
      default:
        return;
    }
    e.preventDefault();
  }

  function onClick(e) {
    const a = e.target.closest && e.target.closest("a");
    if (a) {
      const href = a.getAttribute("href") || a.getAttributeNS(XLINK, "href");
      if (href && !href.startsWith("motion:")) {
        window.open(href, "_blank", "noopener");
        e.preventDefault();
        return;
      }
    }
    if (e.button === 0) next();
  }

  function layout() {
    const s = Math.min(window.innerWidth / vb.w, window.innerHeight / vb.h);
    stage.style.width = vb.w * s + "px";
    stage.style.height = vb.h * s + "px";
  }

  function watchReload() {
    if (!location.protocol.startsWith("http")) return;
    let known = deck.built;
    const timer = setInterval(async () => {
      try {
        const r = await fetch("version.json", { cache: "no-store" });
        // El sitio publicado no trae version.json (ver tools/publicar): no hay nada que mirar
        if (r.status === 404) return clearInterval(timer);
        const v = (await r.json()).v;
        if (v !== known) {
          known = v;
          location.reload();
        }
      } catch (e) {
        /* el server se está reiniciando */
      }
    }, 700);
  }

  const HELP = [
    ["→ ↓ espacio clic", "siguiente paso (animado)"],
    ["← ↑ retroceso", "paso anterior"],
    ["N / P", "slide siguiente / anterior"],
    ["número + Enter", "ir al slide (44.2: slide 44, paso 2)"],
    ["Inicio / Fin", "primer / último slide"],
    ["m", "menú: buscar un slide y saltar (Enter)"],
    ["-", "volver al lugar de antes del último salto"],
    ["f", "pantalla completa (entrar y salir)"],
    ["b", "pantalla negra"],
    ["h / ?", "esta ayuda"],
  ];

  Motion.start = function (d, root) {
    deck = d;
    rootEl = root;
    const [x, y, w, h] = deck.viewBox.split(/\s+/).map(Number);
    vb = { x, y, w, h };
    document.title = deck.title;

    defsHolder = document.createElementNS(SVGNS, "svg");
    defsHolder.setAttribute("class", "m-defs");
    defsHolder.setAttribute("aria-hidden", "true");
    defsHolder.innerHTML = "<defs>" + deck.defs + "</defs>";
    document.body.appendChild(defsHolder);

    stage = document.createElement("div");
    stage.className = "m-stage";
    rootEl.appendChild(stage);
    blackEl = document.createElement("div");
    blackEl.className = "m-black";
    stage.appendChild(blackEl);

    hud = document.createElement("div");
    hud.className = "m-hud";
    document.body.appendChild(hud);
    helpEl = document.createElement("div");
    helpEl.className = "m-help";
    helpEl.innerHTML = "<table>" + HELP.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join("") + "</table>";
    helpEl.addEventListener("click", () => helpEl.classList.remove("show"));
    document.body.appendChild(helpEl);

    buildMenu();

    // Color de fondo de página: el primer path del primer frame (el fondo de Typst)
    const m = /<path fill="(#[0-9a-fA-F]{3,8})"/.exec(deck.frames[0].svg);
    if (m) document.documentElement.style.setProperty("--m-page-bg", m[1]);

    layout();
    window.addEventListener("resize", layout);
    document.addEventListener("keydown", onKey);
    stage.addEventListener("click", onClick);
    window.addEventListener("hashchange", () => {
      const i = frameOf(location.hash.slice(1));
      if (i >= 0) jump(i);
    });

    const start = frameOf(location.hash.slice(1));
    go(start < 0 ? 0 : start, false);
    watchReload();
    if (!deck.frames.length) toast("El deck no tiene frames");
  };

  // API para controlar el player desde afuera (consola, tests, control remoto)
  Motion.go = (i, animate = false) => go(i, animate);
  Motion.next = next;
  Motion.prev = prev;
  Motion.index = () => cur;
  Motion.finish = () => running && running.finish();
  Motion.isRunning = () => !!running;

  // Utilidades para efectos y componentes
  Motion.util = { union, contains, bboxInRoot, toPx, toRoot, localVec, hrefOf, inlineSvg, inlineImage, collectLeaves, leafKey, match, warnOnce };
})();
