/**
 * The two pieces of arithmetic that decide whether a 3D model is on screen
 * at all. Pulled out of assembly-3d-explorer.tsx and given tests because
 * both have already shipped wrong (2026-12-08 — "417925 ця 3д взагалі не
 * відкривається": the viewer opened, the file loaded, its part names were
 * read and sent to the server, and the canvas stayed empty).
 */

/**
 * How far parts travel at full explode.
 *
 * Base rule: the model's SHORTEST half-extent × this. On a 3.7 m conveyor
 * that is the thickness, and travelling by it opens the machine across its
 * narrow axes — where the joints are — instead of stretching it lengthwise
 * (see the explorer's own header for the two worse versions that preceded
 * it).
 */
const EXPLODE_SPREAD = 4;

/** Degenerate extents (a perfectly flat assembly) must not divide by zero or send a part to infinity. */
export const MIN_EXTENT = 1e-6;

/**
 * Travel, capped at the model's LONGEST half-extent.
 *
 * The cap is why 417925 was invisible. That виріб is a nearly cubic frame,
 * 3771 × 3500 × 3708 mm, so "shortest half-extent × 4" came to 7000 mm —
 * an explode headroom twice the size of the виріб itself. The camera backs
 * off far enough to hold model + headroom, which put it 38 534 mm away,
 * past the far clipping plane, and nothing was drawn. On a long thin shape
 * the cap never binds (456066: travel 300 mm against a cap of 1850).
 */
export function explodeTravel(halfX: number, halfY: number, halfZ: number): number {
  const shortest = Math.max(Math.min(halfX, halfY, halfZ), MIN_EXTENT);
  const longest = Math.max(halfX, halfY, halfZ, MIN_EXTENT);
  return Math.min(shortest * EXPLODE_SPREAD, longest);
}

export interface CameraFraming {
  distance: number;
  near: number;
  far: number;
}

/**
 * Where to put the camera so a sphere of `radius` fits, and clipping planes
 * that actually contain it.
 *
 * Distance comes from the camera's own field of view rather than a multiple
 * of the radius: this viewport is PORTRAIT, so the horizontal field is the
 * narrow one, and a "radius × 1.5" rule that looks right on a cube pushes a
 * 3.7 m rail off both sides of the screen. Fitting whichever field is
 * tighter is the only framing that holds for any shape.
 *
 * `near`/`far` are derived here for the same reason the distance is: they
 * used to be the constants 0.1 and 10000, which silently assumed every
 * model is smaller than 10 m. These files are in millimetres.
 */
export function cameraFraming(radius: number, fovDegrees: number, aspect: number): CameraFraming {
  const safeRadius = Math.max(radius, MIN_EXTENT);
  const vFov = (fovDegrees * Math.PI) / 180;
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * Math.max(aspect, MIN_EXTENT));
  const distance = (safeRadius / Math.sin(Math.min(vFov, hFov) / 2)) * 1.05;
  return {
    distance,
    // Small enough to let somebody zoom right up to a single bolt, large
    // enough that a model measured in millimetres does not z-fight.
    near: Math.max(safeRadius / 1000, 0.01),
    // Room to orbit and to dolly out past the start position without the
    // model vanishing — the failure this whole module exists to prevent.
    far: (distance + safeRadius) * 4,
  };
}
