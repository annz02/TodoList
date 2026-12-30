import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestLoader } from './_vite.mjs';

describe('src/sticky/geometry.ts', () => {
  let loader;
  let geo;

  before(async () => {
    loader = await createTestLoader();
    geo = await loader.load('/src/sticky/geometry.ts');
  });

  after(async () => {
    await loader.close();
  });

  it('clamps open/create note sheet inside monitor work area bottom edge', () => {
    // Tight 720p-like work area with 125% DPI scaling
    const anchor = { x: 0, y: 0, width: 1600, height: 900, scaleFactor: 1.25 };
    const rectOpenBottom = geo.dockLayout(anchor, 'open', 8, 4);
    assert.ok(rectOpenBottom.yP >= anchor.y, 'top must stay inside work area');
    assert.ok(
      rectOpenBottom.yP + rectOpenBottom.hP <= anchor.y + anchor.height,
      'bottom must never overflow below taskbar',
    );

    const rectCreate = geo.dockLayout(anchor, 'create', 8, 5);
    assert.ok(rectCreate.yP >= anchor.y);
    assert.ok(rectCreate.yP + rectCreate.hP <= anchor.y + anchor.height);
  });

  it('pins right physical edge across collapsed, idle, and open states', () => {
    const anchor = { x: 100, y: 0, width: 1920, height: 1040, scaleFactor: 1.0 };
    const expectedRight = anchor.x + anchor.width;

    for (const state of ['collapsed', 'idle', 'open', 'create']) {
      const r = geo.dockLayout(anchor, state, 3, 1);
      assert.equal(r.xP + r.wP, expectedRight, `state=${state} should pin right edge`);
    }
  });

  it('uses compact collapsed width when idle with zero notes', () => {
    const anchor = { x: 0, y: 0, width: 1920, height: 1040, scaleFactor: 1.0 };
    const r = geo.dockLayout(anchor, 'idle', 0, 0);
    assert.equal(r.wP, geo.COLLAPSED_W);
    assert.equal(r.hP, geo.COLLAPSED_H);
  });
});
