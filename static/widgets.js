// Draws the Lemma widgets: function_plot, distribution, tree, graph, data_structure.
// The math lives in widgetlogic.js. vector_projection is still drawn by vectors.js.
// mountWidget(el) is the one entry point: it reads data-widget / data-spec, re-checks the spec, then draws.
(function () {
  "use strict";
  const L = window.WidgetLogic;
  const NS = "http://www.w3.org/2000/svg";
  const C = { a: "#2E5BE6", b: "#D1495B", g: "#23905A", amber: "#E09F1F", ink: "#1F2328", dim: "#8A8F98", soft: "#E8EEFD" };
  let uid = 0;

  /* ---------- tiny DOM helpers ---------- */

  function h(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    for (const k in attrs || {}) n.setAttribute(k, attrs[k]);
    for (const c of kids) n.append(c);
    return n;
  }
  function s(parent, tag, attrs, text) {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs || {}) n.setAttribute(k, attrs[k]);
    if (text !== undefined) n.textContent = text;
    if (parent) parent.appendChild(n);
    return n;
  }
  function svgRoot(viewBox, label) {
    const svg = s(null, "svg", { viewBox, role: "img", "aria-label": label, class: "wg-svg" });
    return svg;
  }
  function typeset(node) {
    if (typeof window.renderMathInElement !== "function") return;
    try {
      window.renderMathInElement(node, { delimiters: [{ left: "$$", right: "$$", display: true }, { left: "$", right: "$", display: false }] });
    } catch (e) { /* KaTeX failed: the plain text stays */ }
  }
  const fmt = (v) => (Math.abs(v) < 0.005 ? 0 : Math.round(v * 100) / 100).toString();
  const f3 = (v) => (Math.round(v * 1000) / 1000).toString();

  // A labelled range input. Returns {row, input}.
  function slider(label, min, max, step, value, onInput) {
    const id = "wg" + ++uid;
    const out = h("output", { for: id });
    const input = h("input", { type: "range", id, min, max, step, value });
    const show = () => { out.textContent = fmt(+input.value); };
    input.addEventListener("input", () => { show(); onInput(+input.value); });
    show();
    const lab = h("label", { for: id }, label);
    return { row: h("div", { class: "wg-row" }, lab, input, out), input, set(v) { input.value = v; show(); } };
  }

  // Prev / slider / next over steps 0..count. Calls onStep(k).
  function stepper(count, start, onStep) {
    let k = start;
    const prev = h("button", { type: "button", "aria-label": "Previous step" }, "‹");
    const next = h("button", { type: "button", "aria-label": "Next step" }, "›");
    const id = "wg" + ++uid;
    const range = h("input", { type: "range", id, min: 0, max: count, step: 1, value: k, "aria-label": "Step" });
    const label = h("span", { class: "wg-steplabel" });
    const go = (v) => {
      k = Math.max(0, Math.min(count, v));
      range.value = k;
      label.textContent = `step ${k} / ${count}`;
      onStep(k);
    };
    prev.addEventListener("click", () => go(k - 1));
    next.addEventListener("click", () => go(k + 1));
    range.addEventListener("input", () => go(+range.value));
    return { row: h("div", { class: "wg-row wg-stepper" }, prev, range, next, label), go };
  }

  function note(text) { return h("p", { class: "wg-note" }, text); }

  /* ---------- function plot ---------- */

  function polyTex(p) {
    const terms = [];
    [[3, "x^3"], [2, "x^2"], [1, "x"], [0, ""]].forEach(([i, mon]) => {
      const c = p[i];
      if (c === 0) return;
      const mag = Math.abs(c) === 1 && mon ? "" : fmt(Math.abs(c));
      terms.push({ neg: c < 0, body: mag + mon });
    });
    if (!terms.length) return "0";
    return terms.map((t, i) => (i === 0 ? (t.neg ? "-" : "") : t.neg ? " - " : " + ") + t.body).join("");
  }
  function fnTex(kind, p) {
    const sg = (v) => (v < 0 ? "- " + fmt(-v) : "+ " + fmt(v));
    const co = (v) => (v === 1 ? "" : v === -1 ? "-" : fmt(v));   // 1 and -1 in front of a term
    const tail = (v) => (v === 0 ? "" : " " + sg(v));
    switch (kind) {
      case "polynomial": return polyTex(p);
      case "sine": return `${co(p[0])}\\sin(${co(p[1])}x${tail(p[2])})${tail(p[3])}`;
      case "exponential": return `${co(p[0])}e^{${co(p[1])}x}${tail(p[2])}`;
      case "logarithm": return `${co(p[0])}\\ln(x${tail(-p[1])})${tail(p[2])}`;
      default: return "";
    }
  }

  function mountFunctionPlot(el, spec) {
    const p = spec.params.slice();
    let x0 = 1;
    const svg = svgRoot("-10.5 -10.5 21 21", "Graph of the function. Use the sliders to change its parameters.");
    const clipId = "wgc" + ++uid;
    const clip = s(s(svg, "defs"), "clipPath", { id: clipId });
    s(clip, "rect", { x: -10, y: -10, width: 20, height: 20 });
    for (let i = -10; i <= 10; i++) {
      s(svg, "line", { x1: i, y1: -10, x2: i, y2: 10, class: "wg-grid" });
      s(svg, "line", { x1: -10, y1: i, x2: 10, y2: i, class: "wg-grid" });
    }
    s(svg, "line", { x1: -10, y1: 0, x2: 10, y2: 0, class: "wg-axis" });
    s(svg, "line", { x1: 0, y1: -10, x2: 0, y2: 10, class: "wg-axis" });
    const curve = s(svg, "path", { class: "wg-curve", stroke: C.a, "clip-path": `url(#${clipId})` });
    const guide = s(svg, "line", { class: "wg-guide" });
    const dot = s(svg, "circle", { r: 0.35, fill: C.b });

    const info = h("p", { class: "wg-info" });
    const read = h("p", { class: "wg-info" });
    const controls = h("div", { class: "wg-controls" });

    function draw() {
      let d = "", pen = false;
      for (let i = 0; i <= 480; i++) {
        const x = -10 + (20 * i) / 480;
        const y = L.evalFn(spec.kind, p, x);
        if (!Number.isFinite(y)) { pen = false; continue; }
        d += (pen ? "L" : "M") + x.toFixed(3) + " " + (-Math.max(-40, Math.min(40, y))).toFixed(3);
        pen = true;
      }
      curve.setAttribute("d", d);
      const y0 = L.evalFn(spec.kind, p, x0);
      if (Number.isFinite(y0)) {
        dot.style.display = guide.style.display = "";
        dot.setAttribute("cx", x0); dot.setAttribute("cy", -Math.max(-40, Math.min(40, y0)));
        guide.setAttribute("x1", x0); guide.setAttribute("x2", x0);
        guide.setAttribute("y1", 0); guide.setAttribute("y2", -Math.max(-40, Math.min(40, y0)));
        read.textContent = `x = ${fmt(x0)}   f(x) = ${fmt(y0)}`;
      } else {
        dot.style.display = guide.style.display = "none";
        read.textContent = `x = ${fmt(x0)}   f(x) is undefined here`;
      }
      info.textContent = `$f(x) = ${fnTex(spec.kind, p)}$`;
      typeset(info);
    }

    const names = L.FN_KINDS[spec.kind].names;
    names.forEach((name, i) => {
      controls.append(slider(name, -10, 10, 0.1, p[i], (v) => { p[i] = v; draw(); }).row);
    });
    controls.append(slider("x", -10, 10, 0.1, x0, (v) => { x0 = v; draw(); }).row);
    el.replaceChildren(svg, info, read, controls);
    draw();
  }

  /* ---------- distribution ---------- */

  function mountDistribution(el, spec) {
    const kind = spec.kind, p = spec.params.slice();
    const discrete = L.DIST_KINDS[kind].discrete;
    const W = 100, H = 58, X0 = 8, X1 = 96, Y0 = 50, Y1 = 4;
    let t = Math.round(L.distStats(kind, p).mean);
    if (!discrete) t = L.distStats(kind, p).mean;

    const svg = svgRoot(`0 0 ${W} ${H}`, `The ${kind} distribution. Use the sliders to change its parameters.`);
    const layer = s(svg, "g");
    const info = h("p", { class: "wg-info" });
    const read = h("p", { class: "wg-info" });
    const controls = h("div", { class: "wg-controls" });
    const names = L.DIST_KINDS[kind].names;
    const tex = {
      normal: (q) => `X\\sim N(\\mu=${fmt(q[0])},\\ \\sigma=${fmt(q[1])})`,
      binomial: (q) => `X\\sim \\text{Bin}(n=${q[0]},\\ p=${fmt(q[1])})`,
      poisson: (q) => `X\\sim \\text{Poisson}(\\lambda=${fmt(q[0])})`,
      exponential: (q) => `X\\sim \\text{Exp}(\\lambda=${fmt(q[0])})`,
      uniform: (q) => `X\\sim U(${fmt(q[0])},\\ ${fmt(q[1])})`,
    }[kind];
    let tSlider;

    function draw() {
      layer.replaceChildren();
      const [lo, hi] = L.distRange(kind, p);
      tSlider.input.min = lo; tSlider.input.max = hi;
      t = Math.max(lo, Math.min(hi, t));
      tSlider.set(t);
      const sx =(x) => X0 + ((x - lo) / (hi - lo)) * (X1 - X0);
      const xs = [];
      if (discrete) for (let k = Math.ceil(lo); k <= Math.floor(hi); k++) xs.push(k);
      else for (let i = 0; i <= 240; i++) xs.push(lo + ((hi - lo) * i) / 240);
      const ys = xs.map((x) => L.distPdf(kind, p, x));
      const ymax = Math.max(...ys, 1e-9) * 1.12;
      const sy = (y) => Y0 - (y / ymax) * (Y0 - Y1);

      s(layer, "line", { x1: X0, y1: Y0, x2: X1, y2: Y0, class: "wg-axis2" });
      const raw = (hi - lo) / 6, mag = Math.pow(10, Math.floor(Math.log10(raw)));
      let step = [1, 2, 5, 10].map((m) => m * mag).find((v) => v >= raw);
      if (discrete) step = Math.max(1, Math.round(step));
      for (let tx = Math.ceil(lo / step - 1e-9) * step; tx <= hi + 1e-9; tx += step) {
        s(layer, "line", { x1: sx(tx), y1: Y0, x2: sx(tx), y2: Y0 + 1, class: "wg-axis2" });
        s(layer, "text", { x: sx(tx), y: Y0 + 4.2, class: "wg-dtick", "text-anchor": "middle" }, fmt(tx));
      }
      if (discrete) {
        const bw = Math.min(6, ((X1 - X0) / Math.max(1, hi - lo + 1)) * 0.8);
        xs.forEach((x, i) => {
          const shaded = x <= t;
          s(layer, "rect", { x: sx(x) - bw / 2, y: sy(ys[i]), width: bw, height: Y0 - sy(ys[i]), fill: shaded ? C.a : C.soft, stroke: C.a, "stroke-width": 0.25 });
        });
      } else {
        let area = `M${sx(lo)} ${Y0}`;
        xs.forEach((x, i) => { if (x <= t) area += `L${sx(x).toFixed(2)} ${sy(ys[i]).toFixed(2)}`; });
        if (t > lo) area += `L${sx(Math.min(t, hi)).toFixed(2)} ${sy(L.distPdf(kind, p, Math.min(t, hi))).toFixed(2)}L${sx(Math.min(t, hi)).toFixed(2)} ${Y0}Z`;
        else area = "";
        if (area) s(layer, "path", { d: area, fill: C.soft, stroke: "none" });
        let d = "";
        xs.forEach((x, i) => { d += (i ? "L" : "M") + sx(x).toFixed(2) + " " + sy(ys[i]).toFixed(2); });
        s(layer, "path", { d, class: "wg-curve2", stroke: C.a });
      }
      if (t >= lo && t <= hi) s(layer, "line", { x1: sx(t), y1: Y0, x2: sx(t), y2: Y1 + 2, class: "wg-guide" });

      const st = L.distStats(kind, p);
      info.textContent = `$${tex(p)}$`;
      typeset(info);
      read.textContent = `mean = ${f3(st.mean)}   variance = ${f3(st.variance)}   P(X ≤ ${discrete ? Math.round(t) : fmt(t)}) = ${f3(L.distCdf(kind, p, t))}`;
    }

    const ranges = L.DIST_RANGES[kind];
    names.forEach((name, i) => {
      const step = kind === "binomial" && i === 0 ? 1 : kind === "binomial" ? 0.01 : 0.1;
      controls.append(slider(name === "lambda" ? "λ" : name === "mu" ? "μ" : name === "sigma" ? "σ" : name, ranges[i][0], ranges[i][1], step, p[i], (v) => {
        p[i] = v;
        if (kind === "uniform") { if (i === 0 && p[0] >= p[1]) p[0] = p[1] - 0.1; if (i === 1 && p[1] <= p[0]) p[1] = p[0] + 0.1; }
        draw();
      }).row);
    });
    tSlider = slider("x", 0, 1, discrete ? 1 : 0.1, t, (v) => { t = v; draw(); });
    controls.append(tSlider.row);
    el.replaceChildren(svg, info, read, controls);
    draw();
  }

  /* ---------- growth of functions ---------- */

  const big = (v) => (!Number.isFinite(v) ? "too large" : v >= 1e9 ? v.toExponential(2) : (Math.round(v * 100) / 100).toLocaleString("en-US"));
  function termsText(terms) {
    return Object.entries(terms).filter(([, c]) => c).reverse()
      .map(([k, c]) => (k === "1" ? fmt(c) : (c === 1 ? "" : fmt(c) + "·") + k.replace("^2", "²").replace("^3", "³"))).join(" + ");
  }

  function mountGrowth(el, spec) {
    const fs = spec.functions;
    const colors = [C.a, C.b, C.g, C.amber];
    const E = 10;                    // n runs over 2^0 .. 2^10
    let e = 3, k = 2;
    const W = 100, H = 58, X0 = 12, X1 = 96, Y0 = 50, Y1 = 4;
    const svg = svgRoot(`0 0 ${W} ${H}`, "How the functions grow as n doubles, on a logarithmic scale.");
    const layer = s(svg, "g");
    // The chart stops where 2^n or n! leaves the others behind, so their curves can be compared.
    const top = Math.max(1, ...fs.map((f) => L.growthValue(f.terms, 1 << E)).filter((v) => v < 1e9), 100);
    const yMax = Math.ceil(Math.log10(top));
    const sx = (i) => X0 + (i / E) * (X1 - X0);
    const sy = (v) => Y0 - (Math.log10(Math.max(1, v)) / yMax) * (Y0 - Y1);

    const read = h("div", { class: "wg-info" });
    const table = h("table", { class: "wg-table" });

    function draw() {
      const n = 1 << e;
      layer.replaceChildren();
      for (let d = 0; d <= yMax; d++) {
        const y = sy(Math.pow(10, d));
        s(layer, "line", { x1: X0, y1: y, x2: X1, y2: y, class: "wg-gridpx" });
        s(layer, "text", { x: X0 - 1.5, y: y + 0.9, class: "wg-dtick", "text-anchor": "end" }, d > 3 ? "10^" + d : String(Math.pow(10, d)));
      }
      for (let i = 0; i <= E; i += 2) s(layer, "text", { x: sx(i), y: Y0 + 4.2, class: "wg-dtick", "text-anchor": "middle" }, String(1 << i));
      s(layer, "line", { x1: sx(e), y1: Y0, x2: sx(e), y2: Y1, class: "wg-guide" });
      fs.forEach((f, j) => {
        let d = "";
        for (let i = 0; i <= 100; i++) {
          const v = L.growthValue(f.terms, Math.pow(2, (i / 100) * E));
          if (!Number.isFinite(v) || Math.log10(Math.max(1, v)) > yMax) break;
          d += (d ? "L" : "M") + sx((i / 100) * E).toFixed(2) + " " + sy(v).toFixed(2);
        }
        if (d) s(layer, "path", { d, class: "wg-curve2", stroke: colors[j] });
      });

      read.replaceChildren(h("div", {}, `n = ${n}, then n × ${k} = ${n * k}`));
      fs.forEach((f, j) => {
        const a = L.growthValue(f.terms, n), b = L.growthValue(f.terms, n * k);
        const ratio = Number.isFinite(b) && a > 0 ? big(b / a) : "—";
        const line = h("div", {}, h("b", {}, f.label), `(n) = ${termsText(f.terms)}:  ${big(a)} → ${big(b)}, ${ratio}× as much`);
        line.style.color = colors[j];
        read.append(line);
      });

      table.replaceChildren(h("tr", {}, h("th", {}, "n"), ...fs.map((f) => h("th", {}, f.label))));
      for (let i = 0; i <= E; i++) {
        const row = h("tr", {}, h("td", {}, String(1 << i)), ...fs.map((f) => h("td", {}, big(L.growthValue(f.terms, 1 << i)))));
        if (i === e) row.className = "on";
        table.append(row);
      }
    }

    const nRow = slider("n", 0, E, 1, e, (v) => { e = v; nRow.row.querySelector("output").textContent = String(1 << e); draw(); });
    nRow.row.querySelector("output").textContent = String(1 << e);
    const sel = h("select", { "aria-label": "Multiply n by" });
    [2, 3, 10].forEach((v) => sel.append(h("option", { value: v }, "× " + v)));
    sel.addEventListener("change", () => { k = +sel.value; draw(); });
    el.replaceChildren(svg, read, nRow.row, h("div", { class: "wg-row" }, h("label", {}, "grow"), sel), table);
    draw();
  }

  /* ---------- binary search tree ---------- */

  function mountTree(el, spec) {
    const steps = L.bstSteps(spec.values);
    const svg = svgRoot("0 0 10 10", "Binary search tree built by inserting values one at a time.");
    const caption = h("p", { class: "wg-info" });
    const seq = h("p", { class: "wg-info" });
    const sel = h("select", { "aria-label": "Show traversal order" });
    [["", "Insertion order"], ["inorder", "In-order"], ["preorder", "Pre-order"], ["postorder", "Post-order"], ["level", "Level-order"]]
      .forEach(([v, t]) => sel.append(h("option", { value: v }, t)));
    let k = steps.length;

    function draw(step) {
      svg.replaceChildren();
      const cur = step > 0 ? steps[step - 1] : null;
      if (!cur) {
        svg.setAttribute("viewBox", "0 0 10 3");
        s(svg, "text", { x: 5, y: 1.7, class: "wg-tick2", "text-anchor": "middle" }, "empty tree");
        caption.textContent = "Start with an empty tree.";
        seq.textContent = "";
        return;
      }
      const nodes = L.treeLayout(cur.tree);
      const depth = Math.max(...nodes.map((n) => n.y));
      const GX = 1.7, GY = 2.2, R = 0.7, PAD = 1.2;
      const wpx = Math.max(6, (nodes.length - 1) * GX + 2 * PAD), hpx = depth * GY + 2 * PAD;
      svg.setAttribute("viewBox", `0 0 ${wpx} ${hpx}`);
      const pos = (n) => [PAD + n.x * GX, PAD + n.y * GY];
      const mode = sel.value;
      const order = mode ? L.traversal(cur.tree, mode) : [];
      const pathSet = new Set(cur.path);
      for (const n of nodes) for (const c of [n.l, n.r]) if (c) {
        const [x1, y1] = pos(n), [x2, y2] = pos(c);
        s(svg, "line", { x1, y1, x2, y2, class: "wg-edge" });
      }
      for (const n of nodes) {
        const [x, y] = pos(n);
        const isNew = n.v === cur.value;
        const onPath = !mode && pathSet.has(n.v);
        s(svg, "circle", { cx: x, cy: y, r: R, fill: isNew && !mode ? C.a : onPath ? "#FCEFD2" : "#fff", stroke: isNew && !mode ? C.a : onPath ? C.amber : C.ink, "stroke-width": 0.14 });
        s(svg, "text", { x, y: y + 0.28, class: "wg-nodetext", "text-anchor": "middle", fill: isNew && !mode ? "#fff" : C.ink }, String(n.v));
        if (mode) {
          const idx = order.indexOf(n.v) + 1;
          s(svg, "text", { x: x + R, y: y - R * 0.7, class: "wg-badge", fill: C.b, "text-anchor": "middle" }, String(idx));
        }
      }
      if (mode) {
        seq.textContent = `${sel.options[sel.selectedIndex].text}: ${order.join(", ")}`;
      } else {
        seq.textContent = "";
      }
      if (cur.duplicate) caption.textContent = `Insert ${cur.value}: already in the tree, so nothing changes.`;
      else if (!cur.path.length) caption.textContent = `Insert ${cur.value}: the tree is empty, so it becomes the root.`;
      else {
        const parts = cur.path.map((pv) => `${cur.value} ${cur.value < pv ? "<" : ">"} ${pv}, go ${cur.value < pv ? "left" : "right"}`);
        caption.textContent = `Insert ${cur.value}: ${parts.join("; ")}; place it here.`;
      }
    }

    const st = stepper(steps.length, k, (v) => { k = v; draw(k); });
    sel.addEventListener("change", () => draw(k));
    el.replaceChildren(svg, caption, seq, st.row, h("div", { class: "wg-row" }, h("label", {}, "Show"), sel));
    st.go(steps.length);
  }

  /* ---------- graph ---------- */

  function mountGraph(el, spec) {
    const n = spec.nodes.length;
    const steps = L.graphSteps(n, spec.edges, spec.directed, spec.start, spec.algorithm);
    const svg = svgRoot("-12 -12 24 24", `Graph of ${n} nodes. Step through ${spec.algorithm.toUpperCase()}.`);
    const mid = "wgm" + ++uid;
    const defs = s(svg, "defs");
    const mk = s(defs, "marker", { id: mid, viewBox: "0 0 10 10", refX: "9", refY: "5", markerUnits: "userSpaceOnUse", markerWidth: "1.1", markerHeight: "1.1", orient: "auto" });
    s(mk, "path", { d: "M0,0 L10,5 L0,10 z", fill: "#6b7280" });
    const R = 1.5, RING = 9;
    const pt = spec.nodes.map((_, i) => {
      const a = -Math.PI / 2 + (2 * Math.PI * i) / n;
      return [RING * Math.cos(a), RING * Math.sin(a)];
    });
    for (const [u, v] of spec.edges) {
      const [x1, y1] = pt[u], [x2, y2] = pt[v];
      const d = Math.hypot(x2 - x1, y2 - y1) || 1;
      const ux = (x2 - x1) / d, uy = (y2 - y1) / d;
      const attrs = { x1: x1 + ux * R, y1: y1 + uy * R, x2: x2 - ux * (spec.directed ? R + 0.15 : R), y2: y2 - uy * (spec.directed ? R + 0.15 : R), class: "wg-edge2" };
      if (spec.directed) attrs["marker-end"] = `url(#${mid})`;
      s(svg, "line", attrs);
    }
    const circles = spec.nodes.map((label, i) => {
      const c = s(svg, "circle", { cx: pt[i][0], cy: pt[i][1], r: R, "stroke-width": 0.2 });
      s(svg, "text", { x: pt[i][0], y: pt[i][1] + 0.5, class: "wg-nodetext2", "text-anchor": "middle" }, label);
      return c;
    });
    const caption = h("p", { class: "wg-info" });
    const order = h("p", { class: "wg-info" });
    const fr = h("p", { class: "wg-info" });
    const isBfs = spec.algorithm === "bfs";

    function draw(k) {
      const cur = k > 0 ? steps[k - 1] : null;
      const seen = new Set(cur ? cur.order : []);
      const front = new Set(cur ? cur.frontier : [spec.start]);
      circles.forEach((c, i) => {
        const isCur = cur && cur.current === i;
        c.setAttribute("fill", isCur ? C.b : seen.has(i) ? C.a : front.has(i) ? "#FCEFD2" : "#fff");
        c.setAttribute("stroke", isCur ? C.b : seen.has(i) ? C.a : front.has(i) ? C.amber : C.ink);
        const tx = c.nextSibling;
        tx.style.fill = isCur || seen.has(i) ? "#fff" : C.ink;   // a style, so the class fill cannot override it
      });
      const name = (i) => spec.nodes[i];
      caption.textContent = cur
        ? `${spec.algorithm.toUpperCase()} visits ${name(cur.current)}.`
        : `${spec.algorithm.toUpperCase()} starts at ${name(spec.start)}.`;
      order.textContent = "Visited: " + (cur ? cur.order.map(name).join(" → ") : "—");
      fr.textContent = (isBfs ? "Queue (front first): " : "Stack (top first): ") +
        (cur ? (isBfs ? cur.frontier : cur.frontier.slice().reverse()).map(name).join(", ") || "empty" : name(spec.start));
    }
    const st = stepper(steps.length, 0, draw);
    el.replaceChildren(svg, caption, order, fr, st.row);
    st.go(0);
  }

  /* ---------- stack / queue / heap ---------- */

  function mountDataStructure(el, spec) {
    const frames = L.dsFrames(spec.kind, spec.ops);
    const maxLen = Math.max(1, ...frames.map((f) => f.items.length));
    const svg = svgRoot("0 0 10 10", `Step-by-step ${spec.kind.replace("_", " ")}.`);
    const caption = h("p", { class: "wg-info" });
    const heap = spec.kind.endsWith("heap");

    function cell(x, y, w, hgt, text, hi) {
      s(svg, "rect", { x, y, width: w, height: hgt, fill: hi ? "#FCEFD2" : "#fff", stroke: hi ? C.amber : C.ink, "stroke-width": 0.12 });
      s(svg, "text", { x: x + w / 2, y: y + hgt / 2 + 0.38, class: "wg-nodetext2", "text-anchor": "middle" }, String(text));
    }

    function draw(k) {
      svg.replaceChildren();
      const f = frames[k];
      caption.textContent = f.label;
      const hi = new Set(f.hi);
      if (spec.kind === "stack") {
        const CW = 6, CH = 2, PADT = 2.4;
        svg.setAttribute("viewBox", `-4 0 24 ${maxLen * CH + PADT + 1.6}`);
        const base = PADT + maxLen * CH;
        s(svg, "path", { d: `M4.6 ${PADT - 0.4} V${base + 0.2} H${4.6 + CW + 0.8} V${PADT - 0.4}`, class: "wg-bracket" });
        f.items.forEach((v, i) => cell(5, base - (i + 1) * CH, CW, CH, v, hi.has(i)));
        if (f.items.length) s(svg, "text", { x: 5 + CW + 1.4, y: base - f.items.length * CH + CH / 2 + 0.35, class: "wg-tick2" }, "← top");
        s(svg, "text", { x: 5 + CW / 2, y: base + 1.4, class: "wg-tick2", "text-anchor": "middle" }, "bottom");
      } else if (spec.kind === "queue") {
        const CW = 3, CH = 2.4;
        const W = Math.max(maxLen, 8) * CW + 4;
        svg.setAttribute("viewBox", `0 0 ${W} 7`);
        f.items.forEach((v, i) => cell(2 + i * CW, 2.2, CW, CH, v, hi.has(i)));
        if (f.items.length) {
          s(svg, "text", { x: 2 + CW / 2, y: 1.4, class: "wg-tick2", "text-anchor": "middle" }, "front");
          s(svg, "text", { x: 2 + (f.items.length - 1) * CW + CW / 2, y: 6.4, class: "wg-tick2", "text-anchor": "middle" }, "back");
        }
      } else {
        const levels = Math.floor(Math.log2(maxLen)) + 1;
        const CW = 2.6;
        const W = Math.max(Math.pow(2, levels - 1) * CW, maxLen * CW, 12) + 2;
        const GY = 3.4, R = 1.1;
        const treeH = (levels - 1) * GY + 2 * R + 1;
        svg.setAttribute("viewBox", `0 0 ${W} ${treeH + 6}`);
        const pos = (i) => {
          const d = Math.floor(Math.log2(i + 1));
          const slot = i + 1 - Math.pow(2, d);
          return [((slot + 0.5) / Math.pow(2, d)) * W, R + 0.5 + d * GY];
        };
        f.items.forEach((_, i) => {
          if (i === 0) return;
          const [x1, y1] = pos((i - 1) >> 1), [x2, y2] = pos(i);
          s(svg, "line", { x1, y1, x2, y2, class: "wg-edge" });
        });
        f.items.forEach((v, i) => {
          const [x, y] = pos(i);
          s(svg, "circle", { cx: x, cy: y, r: R, fill: hi.has(i) ? "#FCEFD2" : "#fff", stroke: hi.has(i) ? C.amber : C.ink, "stroke-width": 0.14 });
          s(svg, "text", { x, y: y + 0.38, class: "wg-nodetext2", "text-anchor": "middle" }, String(v));
        });
        const ay = treeH + 0.8;
        s(svg, "text", { x: 0.3, y: ay - 0.3, class: "wg-tick2" }, "array");
        f.items.forEach((v, i) => {
          cell(1 + i * CW, ay, CW, 2, v, hi.has(i));
          s(svg, "text", { x: 1 + i * CW + CW / 2, y: ay + 3.4, class: "wg-tick2", "text-anchor": "middle" }, String(i));
        });
        if (!f.items.length) s(svg, "text", { x: W / 2, y: treeH / 2, class: "wg-tick2", "text-anchor": "middle" }, "empty");
      }
    }
    const st = stepper(frames.length - 1, 0, draw);
    el.replaceChildren(svg, caption, st.row);
    st.go(0);
  }

  /* ---------- entry point ---------- */

  const MOUNTS = {
    growth: mountGrowth,
    function_plot: mountFunctionPlot,
    distribution: mountDistribution,
    tree: mountTree,
    graph: mountGraph,
    data_structure: mountDataStructure,
  };

  // Draw one widget element. Returns false if the spec is unusable.
  window.mountWidget = function (el) {
    const type = el.dataset.widget;
    if (type === "vector_projection") {
      if (typeof window.mount === "function" || typeof mount === "function") { mount(el); return true; }
      return false;
    }
    let spec = null;
    try { spec = L.sanitize(Object.assign({ type }, JSON.parse(el.dataset.spec || "{}"))); } catch (e) { spec = null; }
    if (!spec || !MOUNTS[spec.type]) { el.textContent = "This diagram has malformed data."; return false; }
    try { MOUNTS[spec.type](el, spec); } catch (e) { el.textContent = "This diagram could not be drawn."; return false; }
    return true;
  };

  if (typeof document !== "undefined") {
    document.addEventListener("DOMContentLoaded", () => {
      document.querySelectorAll("[data-spec]").forEach((el) => window.mountWidget(el));
    });
  }
})();
