/*
 * Componente "svg-steps": anima una secuencia de diagramas SVG (paso1.svg, paso2.svg, ...).
 *
 * En Typst:
 *   #live("svg-steps", state: (files: range(1, 20).map(i => "img/ciclo-ejemplo-paso" + str(i) + "-es.svg")))[
 *     #for i in range(1, 20) [ #only(str(i))[#image("img/ciclo-ejemplo-paso" + str(i) + "-es.svg")] ]
 *   ]
 * El PDF muestra el contenido de siempre. En HTML el componente detecta qué archivo de
 * la lista se ve en cada paso (la imagen visible dentro de su rectángulo) y pasa de un
 * diagrama al siguiente animando las diferencias:
 *   - mismo elemento con otro color      → el color cambia gradualmente
 *   - mismo elemento en otro lugar       → se desplaza
 *   - cables nuevos (line/polyline/path) → se dibujan de punta a punta
 *   - el resto de lo nuevo               → fade in; lo que ya no está → fade out
 *
 * Los SVG exportados de Excalidraw (frames de tools/excalidraw) se comparan elemento por
 * elemento del dibujo (una flecha, un texto, una forma), no trazo por trazo: dos copias de
 * la misma forma son la misma aunque Excalidraw haya dibujado sus trazos con otra semilla.
 *
 * Opciones en state:
 *   files    (obligatorio) los SVG, en orden
 *   dur      ms de cada animación (700)
 *   copy     true: una forma nueva igual a otra que ya está (mismo tamaño, mismo color)
 *            sale volando desde ahí, y la de origen se queda: la figura se arma con
 *            pedazos copiados. Primero aparecen los textos nuevos, después vuelan los
 *            pedazos de a uno en orden de lectura y al final se dibujan los cables
 *            copy: "all" también copia textos de color (no negro ni gris): el mismo texto
 *            con el mismo color. De varios iguales sale del último (en orden de lectura)
 *            que todavía no se usó: los dígitos de un resultado salen de los restos de
 *            una división, que se leen de abajo hacia arriba
 *            También una lista por frame (false, true o "all"), si solo en algunos pasos algo viaja
 *   order    "reading": lo nuevo aparece de a una parte, en orden de lectura (renglón por
 *            renglón, de izquierda a derecha), como se escribe a mano: las líneas se
 *            dibujan, los textos aparecen y las copias vuelan, cada una en su turno
 *            "file": igual, pero en el orden de los elementos en el dibujo (en Excalidraw,
 *            de atrás hacia adelante), y cada línea espera a que termine la anterior: para
 *            elegir por dónde avanza una señal
 *   turns    una lista por frame, [n1, n2, ...]: al llegar a ese frame, los últimos n1 + n2 + ...
 *            elementos del dibujo aparecen por turnos, los de un mismo turno a la vez; antes,
 *            todo lo demás que sea nuevo. Es para una señal que se reparte. Se cuentan todos
 *            los del dibujo, sean nuevos o no; [] es sin turnos
 *   replace  true: para valores que cambian, cada uno en su lugar. Lo nuevo no llega volando
 *            desde otro lado (un 1 que ya estaba en otro cable): aparece donde va y lo que
 *            estaba ahí (el 0) se va. Con turns, aparece en su turno y lo viejo espera hasta ahí
 *   loop     una lista por frame (desde 1): mientras el paso muestra ese frame, el dibujo alterna
 *            solo entre los de su lista, cada `period` ms (1000). [] es quieto. Para algo que oscila
 *   pick     una lista por frame: al llegar a ese frame desde otro paso se sortea cuál de los
 *            de su lista se ve. Para un resultado que no se puede predecir
 *   merge    true: varias partes que se juntan en una (los N cables de un bus). Lo que sale va
 *            hasta la parte nueva que le toca y se funde con ella: una línea recta, hasta la
 *            recta nueva más cercana, estirándose y engrosándose; lo demás, hasta una parte
 *            igual. Lo que es nuevo de verdad aparece al final. Al volver, se separan
 *   wait     [min, max] en ms, para un frame con loop y pick a la vez: el dibujo alterna un
 *            tiempo al azar entre esos dos y recién ahí, solo, pasa al que salió sorteado
 *   curve    [[x, y], ...] en unidades del dibujo, de izquierda a derecha: lo que se mueve
 *            con el centro sobre esa curva va por ella y no en línea recta (una pelota en una
 *            ladera). Si baja, cae: arranca despacio, acelera, se pasa un poco y se asienta
 *   stagger  con copy, ms entre un pedazo y el siguiente (550)
 */
(function (M) {
  "use strict";

  const SVGNS = "http://www.w3.org/2000/svg";
  const GEOM = ["x", "y", "width", "height", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "d", "points", "transform", "text-anchor", "font-size"];
  const DRAWABLE = new Set(["rect", "text", "line", "path", "polyline", "polygon", "circle", "ellipse", "image", "use"]);
  const WIRE = new Set(["line", "polyline", "path"]);
  const SKIP = new Set(["defs", "marker", "metadata", "mask", "style", "title", "desc"]);

  const isExcalidraw = (svg) => [...svg.childNodes].some((n) => n.nodeType === 8 && /svg-source:excalidraw/.test(n.data));

  /**
   * Las partes que se comparan. En un SVG cualquiera, cada forma suelta. En uno de
   * Excalidraw, cada elemento del dibujo: los hijos del contenedor (la raíz, o el <g> con
   * el recorte del frame).
   */
  function units(svg) {
    if (isExcalidraw(svg)) {
      let box = svg;
      for (;;) {
        const kids = [...box.children].filter((el) => !SKIP.has(el.localName));
        if (kids.length === 1 && kids[0].localName === "g" && !kids[0].hasAttribute("transform")) box = kids[0];
        else return kids.filter((el) => el.localName === "g" || DRAWABLE.has(el.localName));
      }
    }
    const out = [];
    (function walk(n) {
      for (const el of n.children) {
        if (SKIP.has(el.localName)) continue;
        if (el.localName === "g" || el.localName === "a") walk(el);
        else if (DRAWABLE.has(el.localName)) out.push(el);
      }
    })(svg);
    return out;
  }

  function attrs(el, names) {
    return names.map((n) => n + "=" + (el.getAttribute(n) || "")).join(";");
  }

  // Excalidraw: los trazos son curvas con puntos de control al azar (según la semilla del
  // elemento); con roughness 0 los extremos son exactos. Se compara por los extremos y con
  // los números redondeados (un elemento movido a mano queda en 130.0000001).
  const round = (s) => s.replace(/-?\d*\.\d+(e-?\d+)?/g, (x) => String(Math.round(+x * 10) / 10));
  const straighten = (d) => d.replace(/C[^MLCZmlcz]*?(-?[\d.]+)[ ,]+(-?[\d.]+)\s*(?=[MLCZmlcz]|$)/g, "L$1 $2");
  function normalized(el, dropPosition) {
    const c = el.cloneNode(true);
    for (const n of [c, ...c.querySelectorAll("*")]) {
      n.removeAttribute("style");
      if (n.localName === "path" && n.hasAttribute("d")) n.setAttribute("d", straighten(n.getAttribute("d")));
      if (dropPosition) n.removeAttribute("transform");
    }
    return round(sameIds(c.outerHTML));
  }

  // El estilo de una parte sin su geometría: qué es, de qué color, con qué texto
  const GEOM_ALL = ["transform", "d", "x", "y", "width", "height", "points", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry"];
  function look(el) {
    const c = el.cloneNode(true);
    for (const n of [c, ...c.querySelectorAll("*")]) for (const a of [...GEOM_ALL, "style"]) n.removeAttribute(a);
    return sameIds(c.outerHTML);
  }

  function keys(excalidraw) {
    if (excalidraw)
      return {
        exact: (el) => normalized(el, false),
        // Excalidraw a mano (roughness > 0): cada copia de una línea tiene otro trazo y
        // unas décimas de diferencia; si se ve igual y está en el mismo lugar, es la misma
        near: look,
        // la posición del elemento: su transform o el del primero de adentro que tenga
        geom: (el) => {
          const t = el.hasAttribute("transform") ? el : el.querySelector("[transform]");
          return el.localName + "|" + round((t && t.getAttribute("transform")) || "") + "|" + el.textContent.trim();
        },
        content: (el) => normalized(el, true),
      };
    return {
      exact: (el) => sameIds(el.outerHTML),
      geom: (el) => el.localName + "|" + attrs(el, GEOM) + "|" + el.textContent.trim(),
      content: (el) => {
        const c = el.cloneNode(true);
        for (const n of GEOM) c.removeAttribute(n);
        return sameIds(c.outerHTML);
      },
    };
  }

  /** Empareja en pasadas: idéntico, mismo lugar con otro estilo, mismo contenido en otro lugar. */
  function diff(oldEls, newEls, k, move = true) {
    const usedOld = new Set();
    const usedNew = new Set();
    const result = { same: [], restyled: [], moved: [] };
    const passes = [
      ["same", k.exact],
      ["same", k.near, true],
      ["restyled", k.geom],
      ["moved", k.content],
    ];
    for (const [kind, keyFn, near] of passes) {
      if (!keyFn || (kind === "moved" && !move)) continue;
      if (near) {
        const pool = new Map();
        for (const o of oldEls) {
          if (usedOld.has(o)) continue;
          const key = keyFn(o);
          if (!pool.has(key)) pool.set(key, []);
          pool.get(key).push({ o, b: box(o) });
        }
        for (const n of newEls) {
          if (usedNew.has(n)) continue;
          const list = pool.get(keyFn(n));
          if (!list) continue;
          const b = box(n);
          const close = (x, y) => Math.abs(x - y) <= Math.max(4, 0.12 * Math.max(Math.abs(x), Math.abs(y)));
          const i = list.findIndex(({ o, b: a }) => !usedOld.has(o) && Math.abs(a.x - b.x) <= 4 && Math.abs(a.y - b.y) <= 4 && close(a.w, b.w) && close(a.h, b.h));
          if (i < 0) continue;
          const { o } = list.splice(i, 1)[0];
          usedOld.add(o);
          usedNew.add(n);
          result[kind].push([o, n]);
        }
        continue;
      }
      const pool = new Map();
      for (const o of oldEls) {
        if (usedOld.has(o)) continue;
        const key = keyFn(o);
        if (!pool.has(key)) pool.set(key, []);
        pool.get(key).push(o);
      }
      for (const n of newEls) {
        if (usedNew.has(n)) continue;
        const list = pool.get(keyFn(n));
        if (!list || !list.length) continue;
        const o = list.shift();
        usedOld.add(o);
        usedNew.add(n);
        result[kind].push([o, n]);
      }
    }
    result.entering = newEls.filter((n) => !usedNew.has(n));
    result.exiting = oldEls.filter((o) => !usedOld.has(o));
    return result;
  }

  // Cada SVG de Excalidraw trae los recortes (clipPath) de todos los frames, con los mismos
  // ids pero corridos. Mientras se ven dos a la vez, el viejo tomaría el recorte del nuevo y
  // quedaría afuera de cuadro: cada copia lleva los suyos.
  let copies = 0;
  function ownClips(svg) {
    const suffix = "~c" + ++copies;
    const ids = new Set();
    for (const c of svg.querySelectorAll("clipPath[id]")) {
      ids.add(c.id);
      c.id += suffix;
    }
    for (const el of svg.querySelectorAll("[clip-path]")) {
      const m = /^url\(["']?#(.+?)["']?\)$/.exec(el.getAttribute("clip-path").trim());
      if (m && ids.has(m[1])) el.setAttribute("clip-path", `url(#${m[1]}${suffix})`);
    }
  }
  // Para comparar partes, sin la marca de la copia
  const sameIds = (html) => html.replace(/~c\d+/g, "");

  function parseSvg(text) {
    const holder = document.createElement("div");
    holder.innerHTML = text;
    const svg = holder.querySelector("svg");
    ownClips(svg);
    svg.removeAttribute("width");
    svg.removeAttribute("height");
    svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
    svg.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block";
    return svg;
  }

  /** Rectángulo de un elemento en unidades del SVG (con todos los transform de arriba). */
  function box(el) {
    const svg = el.ownerSVGElement;
    const r = el.getBoundingClientRect();
    const s = svg.getBoundingClientRect();
    const vb = svg.viewBox.baseVal;
    const k = vb && vb.width ? Math.max(vb.width / s.width, vb.height / s.height) : 1;
    return { x: (r.left - s.left) * k, y: (r.top - s.top) * k, w: r.width * k, h: r.height * k };
  }

  /**
   * Si una parte es un cable, qué se dibuja de punta a punta (draw) y qué aparece al final
   * (tail: las puntas de flecha). null si no es un cable.
   * Un elemento de Excalidraw tiene un <g> por trazo: el primero es la línea (sin relleno;
   * si tiene relleno es una forma) y los siguientes, las puntas.
   */
  const isOpen = (p) => (p.getAttribute("fill") || "") === "none";
  function wireParts(el) {
    // Una línea punteada no se dibuja de punta a punta: el dibujo usa el mismo patrón de
    // rayas que el punteado, y se vería continua hasta el final. Aparece con un fade.
    if (el.matches("[stroke-dasharray]") || el.querySelector("[stroke-dasharray]")) return null;
    if (WIRE.has(el.localName)) return isOpen(el) ? { draw: [el], tail: [] } : null;
    if (el.querySelector("text, rect, circle, ellipse, polygon, image")) return null;
    const strokes = [el, ...el.querySelectorAll("g")].filter((g) => [...g.children].some((c) => WIRE.has(c.localName)));
    if (!strokes.length) return null;
    const first = [...strokes[0].children].filter((c) => WIRE.has(c.localName));
    if (!first.every(isOpen)) return null;
    const tail = strokes.slice(1).flatMap((g) => [...g.children].filter((c) => WIRE.has(c.localName)));
    return { draw: first, tail };
  }

  const textOf = (el) => (el.localName === "text" ? el : el.querySelector("text"));
  /** Un color que se ve como color (no negro, gris o blanco). */
  function colored(c) {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec((c || "").trim());
    if (!m) return false;
    const v = m.slice(1).map((h) => parseInt(h, 16));
    return Math.max(...v) - Math.min(...v) > 40;
  }

  /** Orden de lectura: renglones de arriba hacia abajo (lo que se superpone en alto va en el mismo), y en cada uno de izquierda a derecha. */
  function readingOrder(items) {
    const byTop = [...items].sort((a, b) => a.b.y - b.b.y);
    const rows = [];
    for (const it of byTop) {
      const row = rows[rows.length - 1];
      if (row && it.b.y + it.b.h / 2 < row.bottom) {
        row.items.push(it);
        row.bottom = Math.max(row.bottom, it.b.y + it.b.h);
      } else rows.push({ items: [it], bottom: it.b.y + it.b.h });
    }
    return rows.flatMap((r) => r.items.sort((a, b) => a.b.x - b.b.x));
  }

  /** Largo del primer tramo (Excalidraw repite cada trazo dos veces, uno encima del otro). */
  function firstLength(p) {
    const d = p.getAttribute("d");
    const sub = d && d.match(/^\s*M[^M]*/);
    if (!sub || sub[0].length === d.length) return p.getTotalLength();
    const tmp = document.createElementNS(SVGNS, "path");
    tmp.setAttribute("d", sub[0]);
    p.parentNode.appendChild(tmp);
    const len = tmp.getTotalLength();
    tmp.remove();
    return len;
  }

  /**
   * Los tramos de una línea de varios puntos. Excalidraw exporta cada tramo como un subtrazo
   * propio (M ... M ...), repetido dos veces; el patrón de rayas vuelve a empezar en cada
   * subtrazo, así que no se puede dibujar la línea entera con un solo patrón. Devuelve los
   * tramos sin repetir (null si hay uno solo), cada uno con su largo.
   */
  function segmentsOf(p) {
    const d = p.getAttribute("d") || "";
    const subs = d.match(/M[^M]*/g) || [];
    const start = (s) => s.match(/^M\s*([-\d.e]+)[\s,]+([-\d.e]+)/);
    const kept = [];
    for (const s of subs) {
      const prev = kept[kept.length - 1];
      const a = start(s);
      const b = prev && start(prev);
      // la copia de un tramo empieza en el mismo punto que el tramo
      if (a && b && Math.abs(+a[1] - +b[1]) < 0.5 && Math.abs(+a[2] - +b[2]) < 0.5) continue;
      kept.push(s);
    }
    if (kept.length < 2) return null;
    return kept.map((s) => {
      const tmp = document.createElementNS(SVGNS, "path");
      tmp.setAttribute("d", s);
      p.parentNode.appendChild(tmp);
      const len = tmp.getTotalLength();
      tmp.remove();
      return { d: s, len };
    });
  }

  /**
   * Encima de la imagen estática, exactamente: el rect del componente puede ser un poco más
   * grande que la imagen (el renglón que la contiene), y centrar ahí corre el dibujo unos px
   * respecto de lo que se ve mientras entra el slide.
   */
  function place(ctx, svg, file) {
    const asset = ctx.deck.files && ctx.deck.files[file] && ctx.deck.files[file].asset;
    const img = ctx.images && ctx.images().find((i) => i.href === asset);
    if (img) ctx.data.place = img.rect;
    const r = ctx.data.place;
    const R = ctx.rect;
    if (!r || !R || !R.w || !R.h) return;
    Object.assign(svg.style, {
      inset: "auto",
      left: ((r.x - R.x) / R.w) * 100 + "%",
      top: ((r.y - R.y) / R.h) * 100 + "%",
      width: (r.w / R.w) * 100 + "%",
      height: (r.h / R.h) * 100 + "%",
    });
  }

  function currentStep(ctx) {
    const files = ctx.state.files || [];
    const assets = files.map((f) => ctx.deck.files && ctx.deck.files[f] && ctx.deck.files[f].asset);
    for (const href of ctx.imagesInside()) {
      const i = assets.indexOf(href);
      if (i >= 0) return i;
    }
    // Sin imagen reconocible: usar el número de subslide
    return Math.min(files.length - 1, Math.max(0, ctx.overlay - (ctx.state.start || 0)));
  }

  /** Los extremos y el grosor de una línea recta de Excalidraw, o null si es otra cosa. */
  function straight(el) {
    // el trazo viene dentro de uno o dos grupos; el transform está en uno de ellos
    const inside = [...el.querySelectorAll("*")].filter((n) => n.localName !== "g");
    const p = inside.length === 1 && inside[0];
    if (!p || p.localName !== "path" || p.hasAttribute("stroke-dasharray")) return null;
    const pts = [...straighten(p.getAttribute("d")).matchAll(/[ML]\s*(-?[\d.]+)[ ,]+(-?[\d.]+)/g)].map((m) => [+m[1], +m[2]]);
    const [a, b] = pts;
    const same = (u, v) => Math.hypot(u[0] - v[0], u[1] - v[1]) < 0.5;
    if (!b || !pts.every((q, i) => same(q, i % 2 ? b : a))) return null;
    const t = /translate\((-?[\d.]+)[ ,]+(-?[\d.]+)\)/.exec(((el.hasAttribute("transform") ? el : el.querySelector("[transform]")) || el).getAttribute("transform") || "");
    const [x, y] = t ? [+t[1], +t[2]] : [0, 0];
    return { a: [a[0] + x, a[1] + y], b: [b[0] + x, b[1] + y], width: p.getAttribute("stroke-width"), color: p.getAttribute("stroke") };
  }

  /**
   * merge: a qué parte de `ones` va cada una de `many`: [[parte, destino], ...]. `fresh` son
   * las de `ones` que no estaban en el otro dibujo, o que cambiaron de estilo.
   */
  function mergePairs(many, ones, fresh) {
    const pairs = [];
    const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
    const content = keys(true).content;
    const byContent = new Map(ones.map((o) => [content(o), []]));
    for (const o of ones) byContent.get(content(o)).push(o);
    const lines = fresh.map((o) => ({ o, s: straight(o) })).filter((l) => l.s);
    const angle = (s) => Math.atan2(s.b[1] - s.a[1], s.b[0] - s.a[0]);
    for (const m of many) {
      const s = straight(m);
      let best = null;
      let min = Infinity;
      if (s) {
        for (const l of lines) {
          const d = dist(s.a, l.s.a) + dist(s.b, l.s.b);
          if (Math.abs(Math.sin(angle(s) - angle(l.s))) < 0.2 && d < min && d < 250) [best, min] = [l.o, d];
        }
      } else {
        const b = box(m);
        // los terminales y los puntos de unión no se juntan con otro: se van
        // (se mide el trazo: Firefox le suma un margen a la caja del grupo)
        const shape = m.localName === "g" ? m.querySelector("path") : m;
        const size = shape && box(shape);
        if (!textOf(m) && size && size.w < 15 && size.h < 15) continue;
        for (const o of byContent.get(content(m)) || []) {
          const c = box(o);
          const d = dist([b.x, b.y], [c.x, c.y]);
          if (d < min && d < 250) [best, min] = [o, d];
        }
      }
      if (best) pairs.push([m, best]);
    }
    return pairs;
  }

  function show(ctx, step, animate, maxDur = Infinity) {
    const d = ctx.data;
    const file = ctx.state.files[step];
    const entry = ctx.deck.files && ctx.deck.files[file];
    const text = entry && ctx.deck.svgs && ctx.deck.svgs[entry.asset];
    if (!text) {
      M.util.warnOnce(`svg-steps: falta el archivo ${file} en el deck`);
      return;
    }
    const next = parseSvg(text);
    place(ctx, next, file);
    const prev = d.svg;
    const forward = prev ? step > d.step : true;
    d.step = step;
    d.svg = next;
    if (d.anims) d.anims.forEach((a) => a.finish());
    d.anims = [];
    // Lo que agregaron las animaciones (envoltorios, estilos) se saca antes de comparar:
    // si no, el paso siguiente no reconoce lo que ya estaba
    if (d.cleanup) d.cleanup.forEach((f) => f());
    const cleanup = (d.cleanup = []);

    if (!prev || !animate) {
      ctx.el.replaceChildren(next);
      return;
    }
    // La nueva debajo; la vieja arriba mostrando solo lo que sale
    ctx.el.insertBefore(next, prev);
    const dur = Math.min(ctx.state.dur || 700, maxDur);
    const ease = "cubic-bezier(.4,0,.2,1)";
    const k = keys(isExcalidraw(next));
    const frameTurns = (ctx.state.turns && ctx.state.turns[step]) || [];
    const copy = Array.isArray(ctx.state.copy) ? ctx.state.copy[step] : ctx.state.copy;
    const replace = !!ctx.state.replace && forward && frameTurns.length > 0;
    const r = diff(units(prev), units(next), k, !ctx.state.replace);
    // merge: las partes que se funden viajan como copias; las de verdad, ocultas mientras tanto
    const merging = ctx.state.merge && isExcalidraw(next);
    if (merging) {
      // de varias partes iguales (los terminales), la que se mueve es la más cercana
      const far = (o, n) => Math.hypot(box(o).x - box(n).x, box(o).y - box(n).y);
      const side = forward ? 0 : 1; // de qué lado hay varias
      const spare = forward ? r.exiting : r.entering;
      for (const pair of r.moved) {
        const key = k.content(pair[side]);
        spare.forEach((e, i) => {
          const other = side ? [pair[0], e] : [e, pair[1]];
          if (k.content(e) !== key || far(...other) >= far(...pair)) return;
          spare[i] = pair[side];
          pair[side] = e;
        });
      }
    }
    const pairs = !merging ? [] : forward
      ? mergePairs(r.exiting, units(next), [...r.entering, ...r.restyled.map(([, n]) => n)])
      : mergePairs(r.entering, units(prev), [...r.exiting, ...r.restyled.map(([o]) => o)]);
    const mergeDur = dur * 1.7;
    const merged = new Set(pairs.flat());
    const arrivals = []; // con replace: dónde aparece cada parte nueva y cuándo
    const add = (a) => d.anims.push(a);
    for (const [o] of [...r.same, ...r.restyled, ...r.moved]) o.style.visibility = "hidden";

    // Con copy: de dónde puede salir cada parte nueva. Las que siguen estando (en el paso
    // nuevo, con su color nuevo), en orden de lectura. Formas: la misma forma. Con
    // copy: "all", también textos de color: el mismo texto con el mismo color, y de los
    // iguales el último que todavía no se usó (los restos se leen de abajo hacia arriba).
    const copyTexts = copy === "all";
    const sources = new Map();
    const sourceKey = (n) => {
      const t = textOf(n);
      if (!t) return "F|" + k.content(n);
      const fill = t.getAttribute("fill");
      return copyTexts && colored(fill) ? "T|" + n.textContent.trim() + "|" + fill : null;
    };
    if (copy)
      for (const it of readingOrder([...r.same, ...r.restyled].map(([, n]) => ({ n, b: box(n) })))) {
        const key = sourceKey(it.n);
        if (!key) continue;
        if (!sources.has(key)) sources.set(key, []);
        sources.get(key).push(it.n);
      }
    const used = new Set();
    const takeSource = (n) => {
      const key = sourceKey(n);
      const list = key && sources.get(key);
      if (!list) return null;
      if (key[0] === "F") return list[0];
      for (let i = list.length - 1; i >= 0; i--)
        if (!used.has(list[i])) {
          used.add(list[i]);
          return list[i];
        }
      return null;
    };

    // Una forma copiada espera su turno sobre la de origen y, si en el dibujo está más
    // arriba (la dibujaron después), tapa el texto que está encima del origen (el dígito de
    // una celda). Mientras dura la animación, esos textos pasan al frente.
    const liftTextsOver = (srcs) => {
      if (!srcs.length) return;
      const boxes = [...new Set(srcs)].map(box);
      for (const [, t] of [...r.same, ...r.restyled]) {
        if (!textOf(t)) continue;
        const b = box(t);
        const cx = b.x + b.w / 2;
        const cy = b.y + b.h / 2;
        if (!boxes.some((s) => cx >= s.x && cx <= s.x + s.w && cy >= s.y && cy <= s.y + s.h)) continue;
        // una marca en su lugar, para volver ahí (el orden importa al comparar el paso siguiente)
        const mark = document.createComment("");
        t.parentNode.insertBefore(mark, t);
        t.parentNode.appendChild(t);
        cleanup.push(() => mark.parentNode && mark.replaceWith(t));
      }
    };

    const fly = (n, from, opts) => {
      const b0 = box(from);
      const b1 = box(n);
      const g = document.createElementNS(SVGNS, "g");
      n.parentNode.insertBefore(g, n);
      g.appendChild(n);
      // si llega a otro tamaño (un texto más chico), sale con el tamaño del original
      const s = b1.h ? b0.h / b1.h : 1;
      let start = `translate(${b0.x - b1.x}px, ${b0.y - b1.y}px)`;
      if (Math.abs(s - 1) > 0.03) {
        g.style.transformBox = "fill-box";
        g.style.transformOrigin = "0 0";
        start += ` scale(${s})`;
      }
      add(g.animate([{ transform: start }, { transform: "none" }], { easing: ease, ...opts }));
      cleanup.push(() => {
        if (g.parentNode) g.parentNode.replaceChild(n, g);
      });
    };
    // Con curve: si sale y llega sobre la curva, la recorre. Devuelve si lo hizo.
    const roll = (n, from) => {
      const curve = ctx.state.curve;
      if (!curve) return false;
      const center = (el) => {
        const b = box(el);
        return [b.x + b.w / 2, b.y + b.h / 2];
      };
      const height = (x) => {
        const i = Math.max(1, curve.findIndex((p) => p[0] >= x));
        const [[xa, ya], [xb, yb]] = [curve[i - 1], curve[i]];
        return ya + ((yb - ya) * (x - xa)) / (xb - xa);
      };
      const [x0, y0] = center(from);
      const [x1, y1] = center(n);
      const inside = (x) => x > curve[0][0] && x < curve[curve.length - 1][0];
      if (![[x0, y0], [x1, y1]].every(([x, y]) => inside(x) && Math.abs(height(x) - y) < 8)) return false;
      const falls = y1 - y0 > 20;
      const at = (t) => {
        if (!falls) return (1 - Math.cos(Math.PI * t)) / 2;
        if (t < 0.55) return (t / 0.55) ** 3;
        const u = (t - 0.55) / 0.45;
        return 1 + 0.16 * Math.sin(3 * Math.PI * u) * (1 - u) ** 2;
      };
      const g = document.createElementNS(SVGNS, "g");
      n.parentNode.insertBefore(g, n);
      g.appendChild(n);
      const steps = 60;
      const path = Array.from({ length: steps + 1 }, (_, i) => {
        const x = x0 + (x1 - x0) * at(i / steps);
        return { transform: `translate(${x - x1}px, ${height(x) - height(x1)}px)` };
      });
      add(g.animate(path, { duration: Math.min(falls ? dur * 2.4 : dur * 1.3, maxDur), easing: "linear" }));
      cleanup.push(() => {
        if (g.parentNode) g.parentNode.replaceChild(n, g);
      });
      return true;
    };
    const draw = (parts, opts) => {
      for (const t of parts.tail) fade(t, { duration: 150, delay: (opts.delay || 0) + opts.duration });
      for (const p of parts.draw) {
        if (typeof p.getTotalLength !== "function") continue;
        const segs = p.localName === "path" && segmentsOf(p);
        if (segs) {
          // Varios tramos: uno detrás del otro, a velocidad pareja, con copias del trazo (una
          // por tramo); la línea original queda oculta hasta el final. Con opts.from (una
          // línea que crece), el largo que ya estaba se ve desde el principio y se dibuja
          // solo lo nuevo.
          const from = opts.from || 0;
          const total = Math.max(1, segs.reduce((acc, s) => acc + s.len, 0) - from);
          const style = p.getAttribute("style");
          p.style.visibility = "hidden";
          let t = opts.delay || 0;
          let done = 0;
          const temps = segs.map((s) => {
            const q = p.cloneNode(false);
            q.removeAttribute("marker-end");
            q.setAttribute("d", s.d);
            q.style.visibility = "visible";
            q.style.strokeDasharray = `${s.len} ${s.len + 1}`;
            p.parentNode.insertBefore(q, p.nextSibling);
            const shown = Math.min(s.len, Math.max(0, from - done)); // lo que ya estaba
            done += s.len;
            if (shown >= s.len - 0.5) return q;
            const part = (opts.duration * (s.len - shown)) / total;
            add(q.animate([{ strokeDashoffset: s.len - shown }, { strokeDashoffset: 0 }], { ...opts, duration: part, delay: t, easing: "linear", fill: "both" }));
            t += part;
            return q;
          });
          cleanup.push(() => {
            temps.forEach((q) => q.remove());
            if (style === null) p.removeAttribute("style");
            else p.setAttribute("style", style);
          });
          continue;
        }
        const len = firstLength(p);
        const total = p.getTotalLength();
        const style = p.getAttribute("style");
        p.style.strokeDasharray = `${len} ${total + len}`;
        add(p.animate([{ strokeDashoffset: len }, { strokeDashoffset: 0 }], { easing: "ease-in-out", fill: "backwards", ...opts }));
        // la punta de flecha aparece al final
        const mk = p.getAttribute("marker-end");
        if (mk) p.removeAttribute("marker-end");
        cleanup.push(() => {
          if (style === null) p.removeAttribute("style");
          else p.setAttribute("style", style);
          if (mk) p.setAttribute("marker-end", mk);
        });
      }
    };

    if (pairs.length) {
      const layer = r.same.length ? r.same[0][1].parentNode : next;
      const ends = new Set(pairs.map(([, one]) => one).filter((one) => r.entering.includes(one) || r.exiting.includes(one)));
      const opts = { duration: mergeDur, easing: ease, fill: "both" };
      for (const [m, one] of pairs) {
        const s = straight(m);
        let ghost;
        let frames;
        if (s) {
          const t = straight(one);
          const at = ({ a, b, width }) => ({ d: `path("M ${a.join(" ")} L ${b.join(" ")}")`, strokeWidth: width + "px" });
          ghost = document.createElementNS(SVGNS, "path");
          ghost.setAttribute("d", `M ${s.a.join(" ")} L ${s.b.join(" ")}`);
          ghost.setAttribute("stroke", s.color);
          ghost.setAttribute("stroke-linecap", "round");
          ghost.setAttribute("fill", "none");
          frames = [at(s), at(t)];
        } else {
          const b = box(m);
          const c = box(one);
          ghost = document.createElementNS(SVGNS, "g");
          ghost.appendChild(m.cloneNode(true));
          frames = [{ transform: "none" }, { transform: `translate(${c.x - b.x}px, ${c.y - b.y}px)` }];
        }
        layer.appendChild(ghost);
        add(ghost.animate(forward ? frames : frames.reverse(), opts));
        cleanup.push(() => ghost.remove());
        m.style.visibility = "hidden";
        cleanup.push(() => m.style.removeProperty("visibility"));
      }
      for (const one of ends) {
        one.style.visibility = "hidden";
        cleanup.push(() => one.style.removeProperty("visibility"));
      }
    }

    function fade(n, opts) {
      add(n.animate([{ opacity: 0 }, { opacity: 1 }], { easing: ease, fill: "backwards", ...opts }));
    }

    for (const [o0, n0] of r.restyled) {
      // el color puede estar en la parte o adentro (Excalidraw: en el <text> o el <path>)
      const olds = [o0, ...o0.querySelectorAll("*")];
      const news = [n0, ...n0.querySelectorAll("*")];
      news.forEach((n, i) => {
        const o = olds[i];
        if (!o || o.localName !== n.localName) return;
        const from = {};
        const to = {};
        const cs0 = getComputedStyle(o);
        const cs1 = getComputedStyle(n);
        for (const p of ["fill", "stroke", "opacity", "strokeWidth"]) {
          if (cs0[p] !== cs1[p]) {
            from[p] = cs0[p];
            to[p] = cs1[p];
          }
        }
        if (Object.keys(from).length) add(n.animate([from, to], { duration: dur, easing: ease }));
      });
    }

    let late = 0; // con curve: lo nuevo espera a que lo que cae llegue abajo
    for (const [o, n] of r.moved) {
      const falls = box(n).y - box(o).y > 20;
      if (!roll(n, o)) fly(n, o, { duration: pairs.length ? mergeDur : dur });
      else if (falls) late = dur * 1.3;
    }

    // Una línea nueva que sigue a otra que sale (empieza en el mismo punto, del mismo color y
    // es más larga: la onda que avanza en el tiempo) crece desde donde estaba; si se dibujara
    // de nuevo, el tramo que ya estaba desaparecería un momento
    const strokeOf = (el) => {
      const w = wireParts(el);
      return w && w.draw[0] && w.draw[0].localName === "path" && w.draw[0].getAttribute("stroke");
    };
    const grown = new Set();
    const grownFrom = (n) => {
      const c = strokeOf(n);
      if (!c) return null;
      const b = box(n);
      return r.exiting.find((o) => {
        if (grown.has(o) || strokeOf(o) !== c) return false;
        const a = box(o);
        return Math.abs(a.x - b.x) <= 4 && Math.abs(a.y - b.y) <= 4 && b.w >= a.w - 1;
      });
    };

    const flyDur = dur * 1.15;
    const inFileOrder = ctx.state.order === "file";
    const oneByOne = inFileOrder || ctx.state.order === "reading";
    if (frameTurns.length && forward) {
      const all = units(next);
      const isNew = new Set(r.entering);
      const turns = [];
      let at = all.length;
      for (const n of [...frameTurns].reverse()) {
        const from = Math.max(0, at - n);
        turns.unshift(all.slice(from, at));
        at = from;
      }
      turns.unshift(all.slice(0, at));
      let t = 0;
      for (const turn of turns) {
        const news = turn.filter((n) => isNew.has(n));
        if (!news.length) continue;
        for (const n of news) {
          const wire = wireParts(n);
          if (replace && !wire) arrivals.push({ b: box(n), t });
          if (wire) draw(wire, { duration: dur * 0.6, delay: t });
          else fade(n, { duration: dur * 0.6, delay: t });
        }
        t += dur * 0.6;
      }
    } else if ((copy || oneByOne) && forward) {
      const stagger = ctx.state.stagger || 550;
      const items = r.entering.map((n) => {
        const wire = wireParts(n);
        return { n, wire, b: box(n) };
      });
      // las copias se reparten en orden de lectura (así cada una toma su origen)
      for (const it of readingOrder(items)) it.src = !it.wire && takeSource(it.n);
      liftTextsOver(items.filter((it) => it.src && !textOf(it.src)).map((it) => it.src));
      if (oneByOne) {
        // De a una parte: renglón por renglón, como se escribe a mano, o como están en el dibujo
        let t = 0;
        for (const it of inFileOrder ? items : readingOrder(items)) {
          if (it.src) {
            fly(it.n, it.src, { duration: flyDur, delay: t, fill: "backwards" });
            t += stagger;
          } else if (it.wire) {
            draw(it.wire, { duration: dur * 0.6, delay: t });
            t += dur * (inFileOrder ? 0.6 : 0.45);
          } else {
            fade(it.n, { duration: dur * 0.6, delay: t });
            t += 220;
          }
        }
      } else {
        // La figura se arma: textos, después los pedazos copiados de a uno, después los cables
        const copies = readingOrder(items.filter((it) => it.src));
        for (const it of items) if (!it.src && !it.wire) fade(it.n, { duration: dur * 0.7 });
        copies.forEach((c, i) => fly(c.n, c.src, { duration: flyDur, delay: 250 + i * stagger, fill: "backwards" }));
        const after = copies.length ? 250 + (copies.length - 1) * stagger + flyDur + 100 : 0;
        for (const it of items) if (it.wire) draw(it.wire, { duration: dur * 0.7, delay: after });
      }
    } else {
      for (const n of r.entering) {
        if (merged.has(n)) continue;
        if (pairs.length) {
          fade(n, { duration: dur * 0.5, delay: forward ? mergeDur : mergeDur * 0.6 });
          continue;
        }
        const wire = wireParts(n);
        const o = wire && forward && grownFrom(n);
        if (o) {
          // la onda que avanza: lo que ya estaba queda, y se dibuja solo lo nuevo
          grown.add(o);
          const segs = segmentsOf(wireParts(o).draw[0]);
          const from = segs ? segs.reduce((acc, s) => acc + s.len, 0) : firstLength(wireParts(o).draw[0]);
          draw(wire, { duration: dur, from });
        } else if (wire) draw(wire, { duration: dur });
        else fade(n, { duration: dur * 0.7, delay: late || dur * 0.3 });
      }
    }
    for (const o of r.exiting) {
      if (merged.has(o)) continue;
      // la línea que creció ya se ve entera en el dibujo nuevo
      if (grown.has(o)) o.style.visibility = "hidden";
      else {
        let delay = 0;
        if (replace) {
          const a = box(o);
          const near = (p, q) => Math.abs(p - q) <= 8;
          const hit = arrivals.find(({ b }) => near(a.x + a.w / 2, b.x + b.w / 2) && near(a.y + a.h / 2, b.y + b.h / 2));
          if (hit) delay = hit.t;
        }
        add(o.animate([{ opacity: 1 }, { opacity: 0 }], { duration: dur * (replace ? 0.25 : 0.5), delay, easing: ease, fill: "forwards" }));
      }
    }

    Promise.all(d.anims.map((a) => a.finished.catch(() => {}))).then(() => {
      if (prev.parentNode) prev.remove();
      if (d.cleanup === cleanup) {
        cleanup.forEach((f) => f());
        d.cleanup = [];
      }
    });
  }

  /** Los frames (desde 0) que `option` (loop o pick) da para el frame del paso. */
  function framesFor(ctx, option, step) {
    const list = (ctx.state[option] && ctx.state[option][step]) || [];
    return list.map((n) => n - 1).filter((i) => i >= 0 && i < ctx.state.files.length);
  }

  function stopLoop(d) {
    clearInterval(d.timer);
    clearTimeout(d.climb);
    clearTimeout(d.decision);
    d.timer = d.climb = d.decision = null;
  }
  /** Si el frame del paso tiene `loop`, alterna entre los de su lista hasta el paso siguiente. */
  function startLoop(ctx, step) {
    const list = framesFor(ctx, "loop", step);
    if (list.length < 2) return;
    const period = ctx.state.period || 1000;
    let i = list.indexOf(step);
    const alternate = () => {
      ctx.data.timer = setInterval(() => {
        i = (i + 1) % list.length;
        show(ctx, list[i], true, ctx.state.curve ? period : period / 2);
      }, period);
    };
    // con curve, primero termina de llegar
    const arrive = ctx.state.curve ? (ctx.state.dur || 700) * 1.3 : 0;
    if (arrive) ctx.data.climb = setTimeout(alternate, arrive);
    else alternate();
    // Con wait: alterna un tiempo al azar y después cae en uno de los de pick
    const options = framesFor(ctx, "pick", step);
    const wait = ctx.state.wait;
    if (!wait || !options.length) return;
    ctx.data.decision = setTimeout(() => {
      stopLoop(ctx.data);
      show(ctx, options[Math.floor(Math.random() * options.length)], true);
    }, arrive + wait[0] + Math.random() * (wait[1] - wait[0]));
  }

  M.component("svg-steps", {
    mount(ctx) {
      if (!ctx.state.files || !ctx.state.files.length) {
        M.util.warnOnce("svg-steps: falta state.files");
        return;
      }
      const step = currentStep(ctx);
      ctx.data.at = step;
      show(ctx, step, false);
      startLoop(ctx, step);
    },
    update(ctx) {
      const step = currentStep(ctx);
      // el del paso, no el que se ve: con loop y pick puede ser otro
      if (step === ctx.data.at) return;
      ctx.data.at = step;
      stopLoop(ctx.data);
      const waits = ctx.state.wait && framesFor(ctx, "loop", step).length > 1;
      const options = waits ? [] : framesFor(ctx, "pick", step);
      // si ya salió uno de los sorteados (con wait, en el paso anterior), queda ese
      const target = options.includes(ctx.data.step) ? ctx.data.step : options.length ? options[Math.floor(Math.random() * options.length)] : step;
      if (target !== ctx.data.step) show(ctx, target, ctx.animate);
      startLoop(ctx, step);
    },
    unmount(ctx) {
      stopLoop(ctx.data);
      if (ctx.data.anims) ctx.data.anims.forEach((a) => a.cancel());
    },
  });
})(window.Motion);
