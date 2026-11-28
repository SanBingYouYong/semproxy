/**
 * Everything in the viewport that depends on how far the camera is from what it
 * looks at. Zooming out is unbounded, so none of these can be fixed numbers: a
 * fixed far plane clips a large scene, fixed fog buries it, and a fixed 0.25 m
 * grid turns into moiré once a cell is a pixel or two across.
 */
export interface ViewScale {
  near: number;
  far: number;
  fogNear: number;
  fogFar: number;
  gridFade: number;
  /** Section spacing of the grid; cells are a quarter of it. 1 m, 10 m, 100 m, ... */
  gridSection: number;
}

// Fog and the grid fade were tuned as 17/40/24 at the default view; these
// ratios reproduce those numbers there and hold the same look at any distance.
const FOG_NEAR_RATIO = 1.4;
const FOG_FAR_RATIO = 3.3;
const GRID_FADE_RATIO = 2;
/** The camera near plane as a share of the distance, and its floor up close. */
const NEAR_RATIO = 0.002;
const MIN_NEAR = 0.05;
/** Well past the fog, so nothing visible is ever cut off by the far plane. */
const FAR_RATIO = 20;
const MIN_FAR = 300;
/** The grid steps up tenfold each time the camera is this many times further out. */
const GRID_STEP_DISTANCE = 40;

export function viewScaleFor(distance: number): ViewScale {
  const d = Math.max(distance, 1e-3);
  const decade = Math.max(0, Math.floor(Math.log10(d / GRID_STEP_DISTANCE) + 1));
  return {
    near: Math.max(MIN_NEAR, d * NEAR_RATIO),
    far: Math.max(MIN_FAR, d * FAR_RATIO),
    fogNear: d * FOG_NEAR_RATIO,
    fogFar: d * FOG_FAR_RATIO,
    gridFade: d * GRID_FADE_RATIO,
    gridSection: 10 ** decade,
  };
}
