import type { SeatView } from '../engine/api.ts';
import type { Terrain } from '../scenario/types.ts';
import { hexToPixel } from './hex.ts';

const TERRAIN_MINI: Record<Terrain, string> = {
  sea: '#1d3f4a',
  plains: '#6f7154',
  city: '#a39d90',
  mountain: '#8a8c90',
};

export interface MinimapTransform {
  scale: number;
  offX: number;
  offZ: number;
}

export function computeMinimapTransform(
  canvas: HTMLCanvasElement,
  view: SeatView,
): MinimapTransform | null {
  if (view.tiles.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const t of view.tiles) {
    const p = hexToPixel(t, 1);
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minZ) minZ = p.y;
    if (p.y > maxZ) maxZ = p.y;
  }
  const pad = 10;
  const spanX = Math.max(1, maxX - minX + 2);
  const spanZ = Math.max(1, maxZ - minZ + 2);
  const scale = Math.min((canvas.width - pad * 2) / spanX, (canvas.height - pad * 2) / spanZ);
  const offX = (canvas.width - spanX * scale) / 2 - (minX - 1) * scale;
  const offZ = (canvas.height - spanZ * scale) / 2 - (minZ - 1) * scale;
  return { scale, offX, offZ };
}

export function minimapClickToWorld(
  canvas: HTMLCanvasElement,
  view: SeatView,
  clientX: number,
  clientY: number,
): { x: number; z: number } | null {
  const tf = computeMinimapTransform(canvas, view);
  if (!tf) return null;
  const rect = canvas.getBoundingClientRect();
  const sx = ((clientX - rect.left) / rect.width) * canvas.width;
  const sz = ((clientY - rect.top) / rect.height) * canvas.height;
  return {
    x: (sx - tf.offX) / tf.scale,
    z: (sz - tf.offZ) / tf.scale,
  };
}

/** What each canvas shows now, so an unchanged picture is never drawn again. */
const drawn = new WeakMap<HTMLCanvasElement, { view: SeatView; x: number; z: number; map: ImageData }>();

export function drawMinimap(
  canvas: HTMLCanvasElement,
  view: SeatView | null,
  cameraTarget: { x: number; z: number },
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const before = drawn.get(canvas);
  if (view && before?.view === view) {
    if (Math.hypot(before.x - cameraTarget.x, before.z - cameraTarget.z) < 0.02) return;
    ctx.putImageData(before.map, 0, 0);
    drawFrame(ctx, canvas, view, cameraTarget);
    drawn.set(canvas, { ...before, x: cameraTarget.x, z: cameraTarget.z });
    return;
  }
  drawn.delete(canvas);
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#090e14';
  ctx.fillRect(0, 0, w, h);
  if (!view || view.tiles.length === 0) return;

  const tf = computeMinimapTransform(canvas, view);
  if (!tf) return;
  const { scale, offX, offZ } = tf;

  for (const t of view.tiles) {
    const p = hexToPixel(t, 1);
    const sx = p.x * scale + offX;
    const sz = p.y * scale + offZ;
    ctx.fillStyle = TERRAIN_MINI[t.terrain];
    ctx.beginPath();
    ctx.arc(sx, sz, Math.max(1.8, scale * 0.78), 0, Math.PI * 2);
    ctx.fill();
    if (!t.visible) {
      ctx.fillStyle = 'rgba(18, 49, 62, 0.55)';
      ctx.fill();
    }
  }

  for (const s of view.sites) {
    if (s.kind === 'district' && s.stateKnown && s.state === 'destroyed') {
      const p = hexToPixel(s.at, 1);
      ctx.fillStyle = '#ea580c';
      ctx.fillRect(p.x * scale + offX - 2, p.y * scale + offZ - 2, 4, 4);
    }
  }

  for (const u of view.units) {
    const p = hexToPixel(u.at, 1);
    ctx.fillStyle =
      u.seat === 'titan'
        ? '#94eeec'
        : u.seat === 'humans'
          ? '#fc745d'
          : u.seat === 'flyer'
            ? '#f8d189'
            : '#a3e635';
    ctx.beginPath();
    ctx.arc(p.x * scale + offX, p.y * scale + offZ, u.kind === 'titan' ? 4 : 2.6, 0, Math.PI * 2);
    ctx.fill();
  }

  drawn.set(canvas, { view, x: cameraTarget.x, z: cameraTarget.z, map: ctx.getImageData(0, 0, w, h) });
  drawFrame(ctx, canvas, view, cameraTarget);
}

function drawFrame(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  view: SeatView,
  cameraTarget: { x: number; z: number },
): void {
  const tf = computeMinimapTransform(canvas, view);
  if (!tf) return;
  const { scale, offX, offZ } = tf;
  const cx = cameraTarget.x * scale + offX;
  const cz = cameraTarget.z * scale + offZ;
  ctx.strokeStyle = 'rgba(226, 232, 240, 0.85)';
  ctx.lineWidth = 1.4;
  ctx.strokeRect(cx - 18, cz - 12, 36, 24);
}
