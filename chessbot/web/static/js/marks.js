// Right-click arrows and square rings, drawn in an SVG overlay (viewBox 0 0 8 8,
// one unit per square). Purely cosmetic; nothing here knows any chess rules.

const NS = "http://www.w3.org/2000/svg";
const FILES = "abcdefgh";

export class Marks {
  constructor(svg, getOrientation) {
    this.svg = svg;
    this.getOrientation = getOrientation;
    this.arrows = []; // [from, to]
    this.rings = []; // squares
    this.previewArrow = null;
  }

  center(sq) {
    const f = FILES.indexOf(sq[0]);
    const r = Number(sq[1]) - 1;
    const white = this.getOrientation() === "white";
    return [(white ? f : 7 - f) + 0.5, (white ? 7 - r : r) + 0.5];
  }

  toggleArrow(from, to) {
    const i = this.arrows.findIndex((a) => a[0] === from && a[1] === to);
    if (i >= 0) this.arrows.splice(i, 1);
    else this.arrows.push([from, to]);
    this.render();
  }

  toggleRing(sq) {
    const i = this.rings.indexOf(sq);
    if (i >= 0) this.rings.splice(i, 1);
    else this.rings.push(sq);
    this.render();
  }

  preview(from, to) {
    this.previewArrow = from && to && from !== to ? [from, to] : from ? [from, from] : null;
    this.render();
  }

  clear() {
    if (!this.arrows.length && !this.rings.length && !this.previewArrow) return;
    this.arrows = [];
    this.rings = [];
    this.previewArrow = null;
    this.render();
  }

  render() {
    const svg = this.svg;
    svg.replaceChildren();
    const make = (name, attrs) => {
      const el = document.createElementNS(NS, name);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      svg.appendChild(el);
    };
    const ring = (sq, cls) => {
      const [x, y] = this.center(sq);
      make("circle", { cx: x, cy: y, r: 0.44, class: cls });
    };
    for (const sq of this.rings) ring(sq, "mark mark-ring");
    const arrow = ([from, to], cls) => {
      if (from === to) return ring(from, cls + " mark-ring");
      const [x1, y1] = this.center(from);
      const [x2, y2] = this.center(to);
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy);
      const ux = dx / len;
      const uy = dy / len;
      const head = 0.36;
      const bx = x2 - ux * head * 1.1;
      const by = y2 - uy * head * 1.1;
      make("line", { x1: x1 + ux * 0.2, y1: y1 + uy * 0.2, x2: bx, y2: by, class: cls + " mark-line" });
      const px = -uy * head * 0.62;
      const py = ux * head * 0.62;
      make("polygon", {
        points: `${x2 - ux * 0.1},${y2 - uy * 0.1} ${bx + px},${by + py} ${bx - px},${by - py}`,
        class: cls + " mark-head",
      });
    };
    for (const a of this.arrows) arrow(a, "mark");
    if (this.previewArrow) arrow(this.previewArrow, "mark mark-preview");
  }
}
