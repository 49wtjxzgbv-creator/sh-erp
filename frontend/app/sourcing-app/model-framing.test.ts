import { cameraFraming, explodeTravel } from './model-framing';

/** A phone-shaped viewport, which is the only one this screen ever gets. */
const PORTRAIT_ASPECT = 390 / 560;
const FOV = 45;

/**
 * Both models below are real, and their numbers were read out of the
 * production GLBs: 417925 is a 3771 × 3500 × 3708 mm frame, 456066 a
 * 3771 × 150 × 220 mm conveyor.
 */
describe('explodeTravel', () => {
  it('caps a nearly cubic виріб at its longest half-extent instead of twice its size (417925)', () => {
    const travel = explodeTravel(1885, 1750, 1854);
    expect(travel).toBe(1885);
    // The uncapped rule gave 7000 — headroom twice the виріб itself.
    expect(travel).toBeLessThan(1750 * 4);
  });

  it('leaves a long thin виріб alone, where the cap never binds (456066)', () => {
    expect(explodeTravel(1885, 75, 110)).toBe(300);
  });

  it('survives a perfectly flat assembly instead of returning 0 or NaN', () => {
    expect(explodeTravel(1000, 0, 500)).toBeGreaterThan(0);
    expect(Number.isFinite(explodeTravel(0, 0, 0))).toBe(true);
  });
});

describe('cameraFraming', () => {
  /**
   * The regression that started this. 417925 framed at radius 5053 sits
   * 19 156 mm from the camera; with the old hard-coded `far = 10000` the
   * entire виріб was behind the clipping plane and the canvas was blank
   * while everything else — load, part names, catalogue lookup — worked.
   */
  it('keeps the far plane behind the model, however far the camera lands', () => {
    const { distance, far } = cameraFraming(5053, FOV, PORTRAIT_ASPECT);
    // ~19 150 mm — the radius here is the browser's own value rounded to a
    // whole millimetre, so this is a range, not a false-precision equality.
    expect(distance).toBeGreaterThan(19000);
    expect(distance).toBeLessThan(19300);
    expect(far).toBeGreaterThan(distance + 5053);
    expect(far).toBeGreaterThan(10000); // what the constant used to be
  });

  it('frames the narrow (horizontal) field on a portrait viewport, not the wide one', () => {
    const portrait = cameraFraming(1000, FOV, PORTRAIT_ASPECT);
    const landscape = cameraFraming(1000, FOV, 16 / 9);
    expect(portrait.distance).toBeGreaterThan(landscape.distance);
  });

  it('puts the near plane close enough to inspect one bolt', () => {
    const { near } = cameraFraming(5053, FOV, PORTRAIT_ASPECT);
    expect(near).toBeLessThan(10);
    expect(near).toBeGreaterThan(0);
  });

  it('returns finite numbers for a degenerate model rather than NaN', () => {
    const framing = cameraFraming(0, FOV, PORTRAIT_ASPECT);
    expect(Number.isFinite(framing.distance)).toBe(true);
    expect(Number.isFinite(framing.near)).toBe(true);
    expect(Number.isFinite(framing.far)).toBe(true);
  });
});
