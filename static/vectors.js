// Vector projection widget. project() is pure and node-testable; mount() runs only in the browser.
"use strict";

function project(a, b) {
  const aa = a[0] * a[0] + a[1] * a[1];
  if (aa === 0) return { defined: false, scalar: null, vector: null };
  const dot = a[0] * b[0] + a[1] * b[1];
  return {
    defined: true,
    scalar: dot / Math.sqrt(aa),
    vector: [(dot / aa) * a[0], (dot / aa) * a[1]],
  };
}

if (typeof module !== "undefined") module.exports = { project };

const LIMIT = 10;
const SVG_NS = "http://www.w3.org/2000/svg";
const COLOR = { a: "#1f6feb", b: "#d1495b", p: "#2a9d8f" };
let widgetCount = 0;

const fmt = (v) => (Math.abs(v) < 0.005 ? 0 : v).toFixed(2);
const vecText = (v) => `(${fmt(v[0])}, ${fmt(v[1])})`;

function mount(el) {
  let a, b;
  try {
    a = JSON.parse(el.dataset.a);
    b = JSON.parse(el.dataset.b);
    if (![...a, ...b].every(Number.isFinite)) throw new Error("not numbers");
  } catch (e) {
    el.textContent = "This diagram has malformed data.";
    return;
  }
  const uid = "vp" + ++widgetCount;
  // One grid square is worth 1, or more when a vector is too long for the page.
  const longest = Math.max(...a.map(Math.abs), ...b.map(Math.abs));
  const S = longest <= LIMIT ? 1 : window.WidgetLogic.niceCeil(longest / LIMIT);
  const snap = (v) => Math.max(-LIMIT, Math.min(LIMIT, Math.round(v * 10) / 10)) * S;

  const svg = document.createElementNS(SVG_NS, "svg");
  const make = (tag, attrs, parent = svg) => {
    const n = document.createElementNS(SVG_NS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    parent.appendChild(n);
    return n;
  };
  // Math coordinates are y-up; SVG is y-down, so y is negated in pos().
  const pos = (p) => [p[0] / S, -p[1] / S];
  const seg = (line, p1, p2) => {
    const [x1, y1] = pos(p1), [x2, y2] = pos(p2);
    line.setAttribute("x1", x1); line.setAttribute("y1", y1);
    line.setAttribute("x2", x2); line.setAttribute("y2", y2);
  };

  svg.setAttribute("viewBox", "-11 -11 22 22");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Interactive vector projection diagram. Drag the dots at the tips of a and b.");
  svg.setAttribute("class", "vp-svg");

  const defs = make("defs", {});
  for (const key of ["a", "b", "p"]) {
    const m = make("marker", {
      id: `${uid}-arrow-${key}`, viewBox: "0 0 10 10", refX: "9", refY: "5",
      markerUnits: "userSpaceOnUse", markerWidth: "0.7", markerHeight: "0.7", orient: "auto",
    }, defs);
    make("path", { d: "M0,0 L10,5 L0,10 z", fill: COLOR[key] }, m);
  }

  for (let i = -LIMIT; i <= LIMIT; i++) {
    make("line", { x1: i, y1: -LIMIT, x2: i, y2: LIMIT, class: "grid" });
    make("line", { x1: -LIMIT, y1: -i, x2: LIMIT, y2: -i, class: "grid" });
  }
  make("line", { x1: -LIMIT, y1: 0, x2: LIMIT, y2: 0, class: "axis" });
  make("line", { x1: 0, y1: -LIMIT, x2: 0, y2: LIMIT, class: "axis" });

  const lineP = make("line", { class: "vec vec-p", stroke: COLOR.p, "marker-end": `url(#${uid}-arrow-p)` });
  const drop = make("line", { class: "drop" });
  const lineA = make("line", { class: "vec", stroke: COLOR.a, "marker-end": `url(#${uid}-arrow-a)` });
  const lineB = make("line", { class: "vec", stroke: COLOR.b, "marker-end": `url(#${uid}-arrow-b)` });
  const labelA = make("text", { class: "vp-label", fill: COLOR.a }, svg);
  const labelB = make("text", { class: "vp-label", fill: COLOR.b }, svg);
  const labelP = make("text", { class: "vp-label", fill: COLOR.p }, svg);
  labelA.textContent = "a";
  labelB.textContent = "b";
  labelP.textContent = "proj";
  const handleA = make("circle", { r: "0.45", class: "handle", stroke: COLOR.a, tabindex: "0" });
  const handleB = make("circle", { r: "0.45", class: "handle", stroke: COLOR.b, tabindex: "0" });

  const info = document.createElement("div");
  info.className = "vp-info";
  info.setAttribute("aria-live", "polite");
  const readout = document.createElement("p");
  info.appendChild(readout);
  const formula = document.createElement("p");
  formula.className = "vp-formula";
  formula.textContent =
    "Projection of b onto a: $\\text{proj}_{\\vec a}\\,\\vec b = \\frac{\\vec a\\cdot\\vec b}{\\vec a\\cdot\\vec a}\\,\\vec a$. " +
    "Scalar: $\\text{comp}_{\\vec a}\\,\\vec b = \\frac{\\vec a\\cdot\\vec b}{\\lVert\\vec a\\rVert}$.";
  info.appendChild(formula);
  if (S !== 1) {
    const scale = document.createElement("p");
    scale.textContent = `Each square is ${S} units.`;
    info.appendChild(scale);
  }

  function render() {
    const p = project(a, b);
    seg(lineA, [0, 0], a);
    seg(lineB, [0, 0], b);
    handleA.setAttribute("cx", pos(a)[0]); handleA.setAttribute("cy", pos(a)[1]);
    handleB.setAttribute("cx", pos(b)[0]); handleB.setAttribute("cy", pos(b)[1]);
    labelA.setAttribute("x", pos(a)[0] + 0.6); labelA.setAttribute("y", pos(a)[1] - 0.6);
    labelB.setAttribute("x", pos(b)[0] + 0.6); labelB.setAttribute("y", pos(b)[1] - 0.6);
    const show = p.defined ? "" : "none";
    for (const n of [lineP, drop, labelP]) n.style.display = show;
    if (p.defined) {
      seg(lineP, [0, 0], p.vector);
      seg(drop, b, p.vector);
      labelP.setAttribute("x", pos(p.vector)[0] + 0.6);
      labelP.setAttribute("y", pos(p.vector)[1] + 0.9);
      readout.textContent =
        `a = ${vecText(a)}   b = ${vecText(b)}   ` +
        `scalar = ${fmt(p.scalar)}   projection = ${vecText(p.vector)}`;
    } else {
      readout.textContent = `a = ${vecText(a)}   b = ${vecText(b)}   a is the zero vector, so the projection is undefined.`;
    }
  }

  let drag = null;
  const toMath = (e) => {
    const pt = svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const q = pt.matrixTransform(svg.getScreenCTM().inverse());
    return [snap(q.x), snap(-q.y)];
  };
  for (const [h, which] of [[handleA, "a"], [handleB, "b"]]) {
    h.addEventListener("pointerdown", (e) => {
      drag = which;
      h.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
  }
  svg.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const p = toMath(e);
    if (drag === "a") a = p; else b = p;
    render();
  });
  const endDrag = () => { drag = null; };
  svg.addEventListener("pointerup", endDrag);
  svg.addEventListener("pointercancel", endDrag);

  el.textContent = "";
  el.appendChild(svg);
  el.appendChild(info);
  render();
}

if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", () => {
    document.querySelectorAll('[data-widget="vector_projection"]').forEach(mount);
  });
}
