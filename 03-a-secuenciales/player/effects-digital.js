/*
 * Efectos pensados para sistemas digitales.
 *
 *   truth     tabla de verdad que se llena: entradas bit por bit desde la columna menos
 *             significativa, después las salidas (truth-table lo usa sola)
 *   rows      tabla que aparece fila por fila
 *   cols      lo mismo por columnas; con reverse: true, de derecha a izquierda
 *             (p. ej. una suma con acarreo que avanza desde el bit menos significativo)
 *   cascade   cada parte por separado, en orden de lectura (bits de un registro, celdas)
 *   wave      waveform: un cursor de tiempo la barre de izquierda a derecha
 *             (los SVG de WaveDrom lo usan solos)
 *   trace     señal que se dibuja como en un osciloscopio: el tiempo avanza a velocidad
 *             constante y un punto sigue el valor
 *   draw      circuito SVG que se dibuja de las entradas (izquierda) a las salidas
 *
 * En Typst: #fx("cols", reverse: true)[...], #fx("draw")[#image("img/full_adder.svg")]
 */
(function (M) {
  "use strict";

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const median = (xs) => {
    if (!xs.length) return 0;
    const s = xs.slice().sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  };
  const isText = (l) => l.el.localName === "g";

  // ── Filas, columnas, cascada ───────────────────────────────────────────

  /**
   * Agrupa las hojas en bandas (filas si axis = "y", columnas si "x") según los
   * centros de los textos. Lo que cruza varias bandas (bordes, líneas verticales
   * de una tabla) va aparte, en `frame`.
   */
  function bands(list, axis) {
    const c = axis === "y" ? "cy" : "cx";
    const size = axis === "y" ? "h" : "w";
    const texts = list.filter(isText);
    const ref = texts.length ? texts : list;
    const tol = Math.max(3, median(ref.map((l) => l.rect.h)) * 0.6);
    const centers = [];
    for (const l of ref.slice().sort((a, b) => a[c] - b[c])) {
      const last = centers[centers.length - 1];
      if (last && l[c] - last.v < tol) {
        last.n++;
        last.v += (l[c] - last.v) / last.n;
      } else centers.push({ v: l[c], n: 1 });
    }
    const gaps = centers.slice(1).map((ct, i) => ct.v - centers[i].v);
    const pitch = gaps.length ? median(gaps) : Infinity;
    const frame = [];
    const groups = centers.map(() => []);
    for (const l of list) {
      if (centers.length > 1 && l.rect[size] > pitch * 1.6) {
        frame.push(l);
        continue;
      }
      let bi = 0;
      let bd = Infinity;
      centers.forEach((ct, i) => {
        const d = Math.abs(l[c] - ct.v);
        if (d < bd) {
          bd = d;
          bi = i;
        }
      });
      groups[bi].push(l);
    }
    return { frame, groups, centers: centers.map((ct) => ct.v) };
  }

  function appear(l, c, delay, dx, dy, dur) {
    const w = c.wrap(l.el);
    return w.animate([{ opacity: 0, transform: c.shift(w, dx, dy) }, { opacity: 1, transform: "translate(0px, 0px)" }], {
      duration: dur || c.dur,
      delay,
      easing: c.ease,
      fill: "backwards",
    });
  }

  /**
   * Bordes y líneas que cruzan varias bandas: crecen desde arriba (o desde la
   * izquierda) acompañando a las filas, en vez de aparecer antes que ellas.
   */
  function growFrame(list, c, delay, dur, axis, fromEnd = false) {
    return list.map((l) => {
      const w = c.wrap(l.el);
      const r = l.rect;
      const T =
        axis === "x"
          ? new DOMMatrix().translate(fromEnd ? r.x + r.w : r.x, 0).scale(0.001, 1).translate(-(fromEnd ? r.x + r.w : r.x), 0)
          : new DOMMatrix().translate(0, fromEnd ? r.y + r.h : r.y).scale(1, 0.001).translate(0, -(fromEnd ? r.y + r.h : r.y));
      return w.animate([{ transform: c.local(w, T) }, { transform: "matrix(1,0,0,1,0,0)" }], {
        duration: dur,
        delay,
        easing: "cubic-bezier(.3,.1,.3,1)",
        fill: "backwards",
      });
    });
  }

  /** Banda por banda: filas (axis y) o columnas (axis x). */
  function byBands(axis) {
    return {
      dur: 360,
      leaves(list, c) {
        const { frame, groups, centers } = bands(list, axis);
        if (c.o.reverse) groups.reverse();
        const n = groups.length;
        const stagger = c.o.stagger != null ? c.o.stagger : clamp(1000 / n, 35, 90);
        const d = c.o.distance != null ? c.o.distance : 8;
        const anims = growFrame(frame, c, c.delay, c.dur + (n - 1) * stagger, axis, !!c.o.reverse);

        // Tabla de verdad: las salidas (columnas desde `inputs`) aparecen un poco
        // después que las entradas de su fila, como si se calcularan.
        let split = Infinity;
        if (axis === "y" && c.o.inputs) {
          const cols = bands(list.filter((l) => !frame.includes(l)), "x").centers;
          const k = c.o.inputs;
          if (cols.length > k) split = (cols[k - 1] + cols[k]) / 2;
        }
        groups.forEach((g, i) => {
          const t0 = c.delay + i * stagger;
          for (const l of g) {
            const late = l.cx > split;
            const dx = axis === "x" ? (c.o.reverse ? d : -d) : late ? -d : 0;
            const dy = axis === "y" && !late ? d : 0;
            anims.push(appear(l, c, t0 + (late ? stagger * 0.6 + 90 : 0), dx, dy));
          }
        });
        return anims;
      },
    };
  }

  M.effect("rows", byBands("y"));
  M.effect("cols", byBands("x"));

  /**
   * Tabla de verdad que se llena como se la escribe a mano: primero la tabla vacía
   * (bordes, fondos y encabezado); después las entradas, empezando por la columna del bit
   * menos significativo (la de más a la derecha) y siguiendo hacia la izquierda. Cada
   * columna se escribe por bloques, como el método para construir la tabla: la del LSB
   * de a un bit (0 1 0 1…), la siguiente de a dos (00 11…), la otra de a cuatro, etc.
   * Recién cuando están todas, las salidas, fila por fila.
   * Opciones: inputs (cuántas columnas son entradas), header (si hay encabezado),
   * bit (ms entre bit y bit), out (ms entre fila y fila de las salidas).
   */
  M.effect("truth", {
    dur: 380,
    leaves(list, c) {
      const texts = list.filter(isText);
      const textH = median(texts.map((l) => l.rect.h)) || 10;
      if (!texts.length) {
        // Solo fondos de celda: el resaltado de unas filas, que llega en su propio paso
        return list.map((l) => appear(l, c, c.delay, 0, 0, 450));
      }
      if (!list.some((l) => !isText(l) && l.rect.h > textH * 3)) {
        // La tabla ya estaba (no entran sus líneas): entran solo algunas celdas (resultados
        // que se revelan en un paso, una columna de minitérminos). Cada celda entera de una
        // vez (los glifos y las rayas de un $overline(A) dot B$ juntos), en orden de
        // lectura, cayendo apenas. Un fondo de celda que se redibuja aparece en el lugar.
        const fills = list.filter((l) => !isText(l) && l.rect.h > textH * 0.5);
        const cells = [];
        for (const row of bands(list.filter((l) => !fills.includes(l)), "y").groups) {
          let cell = null;
          let right = -Infinity;
          for (const l of row.slice().sort((a, b) => a.rect.x - b.rect.x)) {
            if (!cell || l.rect.x - right > textH * 0.9) cells.push((cell = []));
            cell.push(l);
            right = Math.max(right, l.rect.x + l.rect.w);
          }
        }
        const gap = c.o.out != null ? c.o.out : clamp(900 / cells.length, 75, 200);
        return [
          ...fills.map((l) => appear(l, c, c.delay, 0, 0, 300)),
          ...cells.flatMap((cell, i) => cell.map((l) => appear(l, c, c.delay + i * gap, 0, -8, 480))),
        ];
      }
      let header = [];
      let body = texts;
      if (c.o.header !== false) {
        const rows = bands(texts, "y");
        if (rows.groups.length > 1) {
          header = rows.groups[0];
          body = texts.filter((l) => !header.includes(l));
        }
      }
      const frame = list.filter((l) => !isText(l));
      const anims = [];

      // 1. La tabla vacía se despliega hacia abajo desde el borde de arriba, toda junta;
      //    el encabezado aparece mientras tanto
      const t0 = c.delay;
      const frameDur = 600;
      const top = Math.min(...frame.map((l) => l.rect.y));
      const T = new DOMMatrix().translate(0, top).scale(1, 0.001).translate(0, -top);
      for (const l of frame) {
        const w = c.wrap(l.el);
        anims.push(
          w.animate([{ transform: c.local(w, T), opacity: 0.4 }, { transform: "matrix(1,0,0,1,0,0)", opacity: 1 }], {
            duration: frameDur,
            delay: t0,
            easing: "cubic-bezier(.3,.1,.2,1)",
            fill: "backwards",
          }),
        );
      }
      for (const l of header) anims.push(appear(l, c, t0 + 120, 0, 4, 480));

      // 2. Columnas de entrada, de la menos significativa a la más significativa
      const cols = bands(body, "x").groups.map((g) => g.slice().sort((a, b) => a.cy - b.cy));
      const k = clamp(c.o.inputs || cols.length - 1, 1, cols.length);
      const inputs = cols.slice(0, k).reverse();
      const outputs = cols.slice(k);
      const nBits = inputs.reduce((n, g) => n + g.length, 0) || 1;
      const bit = c.o.bit != null ? c.o.bit : clamp(3000 / nBits, 55, 165);
      const colGap = 220;
      const pop = (l, t) => anims.push(appear(l, c, t, 0, -6, c.dur));
      let t = t0 + frameDur - 60;
      inputs.forEach((g, j) => {
        // Columna j desde el LSB: bloques de 2^j celdas iguales que aparecen juntas
        const run = 2 ** j;
        const gap = j === 0 ? bit : clamp(bit * 2, 180, 330);
        for (let i = 0; i < g.length; i += run) {
          for (const l of g.slice(i, i + run)) pop(l, t);
          t += gap;
        }
        t += colGap;
      });

      // 3. Salidas, fila por fila (con varias salidas, de izquierda a derecha en la fila)
      t += 180;
      const nRows = Math.max(1, ...outputs.map((g) => g.length));
      const out = c.o.out != null ? c.o.out : clamp(1500 / nRows, 75, 200);
      for (let i = 0; i < nRows; i++) {
        outputs.forEach((g, j) => {
          if (g[i]) pop(g[i], t + j * 40);
        });
        t += out;
      }
      return anims;
    },
  });

  M.effect("cascade", {
    dur: 320,
    leaves(list, c) {
      // Orden de lectura: filas de arriba a abajo, y en cada fila de izquierda a derecha
      const { frame, groups } = bands(list, "y");
      const items = groups.flatMap((g) => g.slice().sort((a, b) => a.cx - b.cx));
      if (c.o.reverse) items.reverse();
      const stagger = c.o.stagger != null ? c.o.stagger : clamp(900 / items.length, 25, 80);
      const d = c.o.distance != null ? c.o.distance : 6;
      const anims = growFrame(frame, c, c.delay, c.dur + (items.length - 1) * stagger, "y", !!c.o.reverse);
      items.forEach((l, i) => anims.push(appear(l, c, c.delay + i * stagger, 0, d)));
      return anims;
    },
  });

  // ── Waveforms ──────────────────────────────────────────────────────────

  /**
   * Un cursor recorre la waveform de izquierda a derecha y la va revelando, a
   * velocidad constante: el tiempo avanza parejo. Los nombres de las señales se
   * ven desde el principio. En los SVG de WaveDrom el build sabe dónde empiezan
   * las ondas y cuántos ciclos hay; para una imagen cualquiera se puede indicar
   * con start / end (fracción del ancho), p. ej. #fx("wave", start: 0.12)[...]
   */
  M.effect("wave", {
    enter(el, c) {
      const img = c.find(el).find((e) => e.localName === "image");
      const a = img ? c.asset(img) : null;
      const info = a && a.info && a.info.kind === "wavedrom" ? a.info : null;
      const r = c.rect;
      const x0 = r.x + r.w * (c.o.start != null ? c.o.start : info ? info.x0 : 0);
      const x1 = r.x + r.w * (c.o.end != null ? c.o.end : info ? info.x1 : 1);
      const cycles = c.o.cycles || (info && info.cycles) || 10;
      const dur = c.o.dur != null ? c.o.dur : clamp(cycles * 150, 1000, 2600);
      const lead = 0.1; // primero aparecen los nombres
      const clip = (x) => `inset(-50px ${c.stage.w - x}px -50px -50px)`;
      const anims = [
        el.animate(
          [
            { clipPath: clip(x0), opacity: 0, offset: 0 },
            { clipPath: clip(x0), opacity: 1, offset: lead },
            { clipPath: clip(x1), opacity: 1, offset: 0.97 },
            { clipPath: "inset(-50px -50px -50px -50px)", opacity: 1, offset: 1 },
          ],
          { duration: dur, delay: c.delay, easing: "linear", fill: "backwards" },
        ),
      ];
      const cur = document.createElement("div");
      cur.className = "m-cursor";
      cur.style.top = r.y - 4 + "px";
      cur.style.height = r.h + 8 + "px";
      if (c.o.color) cur.style.setProperty("--m-cursor", c.o.color);
      el.parentNode.appendChild(cur);
      const ca = cur.animate(
        [
          { transform: `translateX(${x0}px)`, opacity: 0, offset: 0 },
          { transform: `translateX(${x0}px)`, opacity: 1, offset: lead },
          { transform: `translateX(${x1}px)`, opacity: 1, offset: 0.97 },
          { transform: `translateX(${x1}px)`, opacity: 0, offset: 1 },
        ],
        { duration: dur, delay: c.delay, easing: "linear", fill: "both" },
      );
      const done = () => cur.remove();
      ca.finished.then(done, done);
      anims.push(ca);
      return anims;
    },
    exit: (el, c) => el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: c.dur, easing: c.ease, fill: "forwards" }),
  });

  /**
   * trace: una señal que se dibuja como en un osciloscopio. El tiempo avanza de
   * izquierda a derecha a velocidad constante y un punto marca el valor actual: en
   * una curva sube y baja suave, en un flanco digital salta de nivel en el acto.
   * Cada curva del grupo se traza a la vez, con su punto (dos señales en paralelo
   * comparten el eje de tiempo); el resto de las partes aparece con un fundido.
   */
  M.effect("trace", {
    dur: 2600,
    enter(el, c) {
      const host = el.parentNode;
      const base = host.getBoundingClientRect();
      const k = host.clientWidth / (base.width || 1); // px de pantalla → px del stage
      const timing = { duration: c.dur, delay: c.delay, easing: "linear", fill: "backwards" };
      const anims = [];
      const paths = [];
      for (const part of c.find(el)) {
        const ps = part.localName === "path" ? [part] : [...part.querySelectorAll("path")];
        const curves = ps.filter((p) => p.getBoundingClientRect().width * k > 20);
        if (curves.length) paths.push(...curves);
        else anims.push(part.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, delay: c.delay, fill: "backwards" }));
      }
      if (!paths.length) return M.effects.wave.enter(el, c);

      for (const path of paths) {
        // Puntos del trazo (en px del stage) y su longitud; x no decreciente: el tiempo no vuelve
        const m = path.getScreenCTM();
        const len = path.getTotalLength();
        const n = 600;
        const pts = [];
        for (let i = 0; i <= n; i++) {
          const l = (len * i) / n;
          const q = new DOMPoint(path.getPointAtLength(l).x, path.getPointAtLength(l).y).matrixTransform(m);
          const p = { x: (q.x - base.left) * k, y: (q.y - base.top) * k, l };
          if (pts.length) p.x = Math.max(p.x, pts[pts.length - 1].x);
          pts.push(p);
        }
        const x0 = pts[0].x;
        const span = Math.max(1, pts[n].x - x0);
        const at = (p, i) => (i === 0 ? 0 : i === n ? 1 : clamp((p.x - x0) / span, 0, 1));

        // El trazo avanza con el tiempo (x), no con la longitud: un flanco aparece entero
        path.style.strokeDasharray = `${len} ${len + 10}`;
        anims.push(
          path.animate(
            pts.map((p, i) => ({ strokeDashoffset: `${len - p.l + (i === 0 ? 5 : 0)}`, offset: at(p, i) })),
            timing,
          ),
        );

        const dot = document.createElement("div");
        dot.className = "m-dot";
        if (c.o.color) dot.style.setProperty("--m-cursor", c.o.color);
        host.appendChild(dot);
        const move = dot.animate(
          pts.map((p, i) => ({ transform: `translate(${p.x}px, ${p.y}px)`, offset: at(p, i) })),
          { ...timing, fill: "both" },
        );
        const fade = dot.animate([{ opacity: 0 }, { opacity: 1, offset: 0.04 }, { opacity: 1, offset: 0.85 }, { opacity: 0 }], {
          duration: c.dur + 500,
          delay: c.delay,
          fill: "both",
        });
        const done = () => dot.remove();
        Promise.all([move.finished, fade.finished]).then(done, done);
        anims.push(move, fade);
      }
      return anims;
    },
    exit: (el, c) => el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 300, easing: c.ease, fill: "forwards" }),
  });

  // ── Circuitos ──────────────────────────────────────────────────────────

  const SHAPES = "path,line,polyline,polygon,rect,circle,ellipse,text,use,foreignObject,image";

  /** Dibuja las partes de un SVG embebido de izquierda a derecha. */
  function drawSvg(svg, c) {
    const toSvg = svg.getScreenCTM().inverse();
    const vbw = (svg.viewBox.baseVal && svg.viewBox.baseVal.width) || 1;
    const vbh = (svg.viewBox.baseVal && svg.viewBox.baseVal.height) || 1;
    const items = [];
    for (const e of svg.querySelectorAll(SHAPES)) {
      if (e.closest("defs, marker, symbol, clipPath, mask, pattern")) continue;
      if (e.parentElement && e.parentElement.closest("text, foreignObject")) continue;
      let b;
      try {
        b = e.getBBox();
      } catch (err) {
        continue;
      }
      const m = toSvg.multiply(e.getScreenCTM());
      const p0 = new DOMPoint(b.x, b.y).matrixTransform(m);
      const p1 = new DOMPoint(b.x + b.width, b.y + b.height).matrixTransform(m);
      const x = Math.min(p0.x, p1.x);
      const w = Math.abs(p1.x - p0.x);
      const h = Math.abs(p1.y - p0.y);
      // Un fondo que tapa todo el dibujo se ve desde el principio
      if (w * h > 0.8 * vbw * vbh) continue;
      items.push({ e, x });
    }
    if (!items.length) return [];
    const minX = Math.min(...items.map((i) => i.x));
    const maxX = Math.max(...items.map((i) => i.x));
    const span = Math.max(1, maxX - minX);
    const total = c.dur;
    const seg = total * 0.35;
    const anims = [];
    for (const { e, x } of items) {
      const start = c.delay + ((x - minX) / span) * (total - seg);
      const cs = getComputedStyle(e);
      const stroked = cs.stroke && cs.stroke !== "none" && parseFloat(cs.strokeWidth) > 0;
      const dashed = cs.strokeDasharray && cs.strokeDasharray !== "none";
      const canDraw = stroked && !dashed && typeof e.getTotalLength === "function";
      let len = 0;
      if (canDraw) {
        try {
          len = e.getTotalLength();
        } catch (err) {
          len = 0;
        }
      }
      if (len > 0.5) {
        const d = seg * clamp(len / (vbw * 0.25), 0.35, 1);
        // Siempre de izquierda a derecha, aunque el trazo esté definido al revés
        let from = len;
        try {
          if (e.getPointAtLength(0).x > e.getPointAtLength(len).x + 0.5) from = -len;
        } catch (err) {
          /* sin geometría */
        }
        e.style.strokeDasharray = `${len} ${len}`;
        anims.push(e.animate([{ strokeDashoffset: from }, { strokeDashoffset: 0 }], { duration: d, delay: start, easing: "ease-in-out", fill: "backwards" }));
        // El relleno (cuerpo de una compuerta) aparece cuando ya está el contorno
        if (cs.fill && cs.fill !== "none") {
          const fo = parseFloat(cs.fillOpacity);
          anims.push(e.animate([{ fillOpacity: 0 }, { fillOpacity: isNaN(fo) ? 1 : fo }], { duration: 300, delay: start + d * 0.6, easing: "ease-out", fill: "backwards" }));
        }
        // Las puntas de flecha, al final
        for (const attr of ["marker-end", "marker-start", "marker-mid"]) {
          const mk = e.getAttribute(attr);
          if (!mk) continue;
          e.removeAttribute(attr);
          setTimeout(() => e.setAttribute(attr, mk), start + d);
        }
      } else {
        anims.push(e.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, delay: start + seg * 0.4, easing: "ease-out", fill: "backwards" }));
      }
    }
    return anims;
  }

  /**
   * Un circuito (imagen SVG) que se dibuja: los cables y compuertas se trazan de
   * izquierda a derecha, las compuertas se rellenan y los textos aparecen a medida
   * que el trazo llega. Si la imagen no es SVG, se revela de izquierda a derecha.
   */
  M.effect("draw", {
    dur: 1800,
    enter(el, c) {
      const anims = [];
      let drawn = false;
      for (const part of c.find(el)) {
        if (part.localName === "image") {
          const a = c.asset(part);
          const svg = a.svg && M.util.inlineImage(part, a.svg);
          if (svg) {
            drawn = true;
            anims.push(...drawSvg(svg, c));
          }
          continue; // una imagen que no es SVG se revela con el barrido de abajo
        }
        anims.push(part.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 400, delay: c.delay, fill: "backwards" }));
      }
      if (!drawn) {
        const r = c.rect;
        anims.push(
          el.animate([{ clipPath: `inset(0px ${c.stage.w - r.x}px 0px 0px)` }, { clipPath: "inset(0px 0px 0px 0px)" }], {
            duration: c.dur * 0.6,
            delay: c.delay,
            easing: "ease-in-out",
            fill: "backwards",
          }),
        );
      }
      return anims;
    },
    exit: (el, c) => el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 300, easing: c.ease, fill: "forwards" }),
  });

  M.util.drawSvg = drawSvg;
})(window.Motion);
