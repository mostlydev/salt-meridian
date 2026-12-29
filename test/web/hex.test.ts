import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeFitCamera,
  hexDistance,
  hexEquals,
  hexToPixel,
  pixelToHex,
  sharedHexEdge,
} from '../../src/web/hex.ts';

test('hexToPixel and pixelToHex round-trip across axial grid', () => {
  const size = 24;
  for (let q = -6; q <= 6; q++) {
    for (let r = -6; r <= 6; r++) {
      const h = { q, r };
      const px = hexToPixel(h, size);
      const back = pixelToHex(px, size);
      assert.ok(hexEquals(h, back), `expected (${q},${r}), got (${back.q},${back.r})`);
    }
  }
});

test('sharedHexEdge returns segment of length size for adjacent hexes and null otherwise', () => {
  const seg = sharedHexEdge({ q: 2, r: 3 }, { q: 3, r: 3 }, 10);
  assert.ok(seg !== null);
  const len = Math.hypot(seg[1].x - seg[0].x, seg[1].y - seg[0].y);
  assert.ok(Math.abs(len - 10) < 1e-6, `expected edge length 10, got ${len}`);

  assert.equal(sharedHexEdge({ q: 0, r: 0 }, { q: 2, r: 0 }, 10), null);
});

test('hexDistance matches axial distance', () => {
  assert.equal(hexDistance({ q: 0, r: 0 }, { q: 2, r: -1 }), 2);
  assert.equal(hexDistance({ q: -1, r: 2 }, { q: 2, r: -1 }), 3);
});

test('computeFitCamera centers on hex bounds with valid zoom', () => {
  const cam = computeFitCamera(
    [
      { q: 0, r: 0 },
      { q: 10, r: 0 },
      { q: 0, r: 8 },
    ],
    10,
    1200,
    800,
  );
  assert.ok(cam.zoom >= 0.35 && cam.zoom <= 2.2);
  assert.ok(Number.isFinite(cam.x) && Number.isFinite(cam.y));
});
