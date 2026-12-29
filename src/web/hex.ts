import type { Hex } from '../scenario/types.ts';

export interface Point {
  x: number;
  y: number;
}

export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

const SQRT3 = Math.sqrt(3);

export function hexKey(h: Hex): string {
  return `${h.q},${h.r}`;
}

export function hexEquals(a: Hex, b: Hex): boolean {
  return a.q === b.q && a.r === b.r;
}

export function hexDistance(a: Hex, b: Hex): number {
  const dq = a.q - b.q;
  const dr = a.r - b.r;
  const ds = -(a.q + a.r) - -(b.q + b.r);
  return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(ds));
}

/** Flat-top axial hex center in world pixels for a given hex radius `size`. */
export function hexToPixel(h: Hex, size: number): Point {
  return {
    x: size * (1.5 * h.q),
    y: size * ((SQRT3 / 2) * h.q + SQRT3 * h.r),
  };
}

/** Nearest axial hex for a world-space point `(x, y)` at radius `size`. */
export function pixelToHex(p: Point, size: number): Hex {
  const qf = ((2 / 3) * p.x) / size;
  const rf = ((-1 / 3) * p.x + (SQRT3 / 3) * p.y) / size;
  return cubeRound(qf, rf);
}

function cubeRound(qf: number, rf: number): Hex {
  const sf = -qf - rf;
  let rq = Math.round(qf);
  let rr = Math.round(rf);
  const rs = Math.round(sf);

  const qDiff = Math.abs(rq - qf);
  const rDiff = Math.abs(rr - rf);
  const sDiff = Math.abs(rs - sf);

  if (qDiff > rDiff && qDiff > sDiff) {
    rq = -rr - rs;
  } else if (rDiff > sDiff) {
    rr = -rq - rs;
  }
  return { q: rq, r: rr };
}

/** Six vertices of a flat-top hex centered at `center` with radius `size`. */
export function hexCorners(center: Point, size: number): Point[] {
  const out: Point[] = [];
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 3) * i;
    out.push({
      x: center.x + size * Math.cos(angle),
      y: center.y + size * Math.sin(angle),
    });
  }
  return out;
}

/**
 * Shared edge segment between two adjacent flat-top hexes (`from` and `to`).
 * Returns null if the two hexes are not adjacent.
 */
export function sharedHexEdge(from: Hex, to: Hex, size: number): [Point, Point] | null {
  if (hexDistance(from, to) !== 1) return null;
  const cFrom = hexToPixel(from, size);
  const cTo = hexToPixel(to, size);
  const midX = (cFrom.x + cTo.x) / 2;
  const midY = (cFrom.y + cTo.y) / 2;
  const dx = cTo.x - cFrom.x;
  const dy = cTo.y - cFrom.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return null;
  // Perpendicular unit vector scaled by half of a flat-top hex edge (size / 2).
  const px = (-dy / len) * (size * 0.5);
  const py = (dx / len) * (size * 0.5);
  return [
    { x: midX - px, y: midY - py },
    { x: midX + px, y: midY + py },
  ];
}

export function worldToScreen(p: Point, cam: Camera, width: number, height: number): Point {
  return {
    x: (p.x - cam.x) * cam.zoom + width / 2,
    y: (p.y - cam.y) * cam.zoom + height / 2,
  };
}

export function screenToWorld(p: Point, cam: Camera, width: number, height: number): Point {
  return {
    x: (p.x - width / 2) / cam.zoom + cam.x,
    y: (p.y - height / 2) / cam.zoom + cam.y,
  };
}

/** Compute a camera that fits all hexes inside `(width, height)` with padding. */
export function computeFitCamera(
  hexes: readonly Hex[],
  size: number,
  width: number,
  height: number,
  padding = 48,
): Camera {
  if (hexes.length === 0 || width <= 0 || height <= 0) {
    return { x: 0, y: 0, zoom: 1 };
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const h of hexes) {
    const p = hexToPixel(h, size);
    if (p.x - size < minX) minX = p.x - size;
    if (p.x + size > maxX) maxX = p.x + size;
    if (p.y - size < minY) minY = p.y - size;
    if (p.y + size > maxY) maxY = p.y + size;
  }
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const availW = Math.max(64, width - padding * 2);
  const availH = Math.max(64, height - padding * 2);
  const zoom = Math.min(2.2, Math.max(0.35, Math.min(availW / spanX, availH / spanY)));
  return {
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
    zoom,
  };
}
