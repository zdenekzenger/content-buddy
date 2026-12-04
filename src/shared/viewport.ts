// Keeping the reviewed layer in view while navigating (SPEC.md §16). Pure geometry, no Figma API.
//
// The plugin window floats over the canvas (by default at the bottom right) and the API does not say where it is,
// so we assume that corner. A layer is "clear" when it is inside the viewport and not under that window.

export interface Rect { x: number; y: number; width: number; height: number }
export interface Vec { x: number; y: number }

/** Distance (screen px) kept between a revealed layer and the edge of the viewport. */
export const REVEAL_MARGIN_PX = 24;
/** Below this window height the plugin is minimised to its header and covers (almost) nothing. */
export const MINIMIZED_MAX_H = 120;
/** If the free canvas left of the window is narrower than this (screen px), do not try to avoid the window. */
export const MIN_FREE_PX = 240;

/**
 * New viewport centre that brings `node` clear of the plugin window without changing the zoom,
 * or null when it is already clear (so the viewport is left alone).
 */
export function revealCenter(view: Rect, zoom: number, node: Rect, plugin: { w: number; h: number }): Vec | null {
  const z = zoom > 0 ? zoom : 1;
  const m = REVEAL_MARGIN_PX / z;
  const vwPx = view.width * z;
  const hasWindow = plugin.h > MINIMIZED_MAX_H && vwPx - plugin.w >= MIN_FREE_PX;
  const rw = hasWindow ? plugin.w / z : 0;
  const rh = hasWindow ? Math.min(plugin.h / z, view.height) : 0;
  const cx = node.x + node.width / 2, cy = node.y + node.height / 2;

  const inView = cx >= view.x + m && cx <= view.x + view.width - m && cy >= view.y + m && cy <= view.y + view.height - m;
  const freeW = view.width - rw - 2 * m, freeH = view.height - 2 * m;
  const big = node.width > freeW || node.height > freeH;
  const rx = view.x + view.width - rw, ry = view.y + view.height - rh;
  const underWindow = hasWindow && node.x + node.width > rx - m && node.x < view.x + view.width && node.y + node.height > ry - m && node.y < view.y + view.height;
  if (inView && (big ? !(hasWindow && cx > rx - m && cy > ry - m) : !underWindow)) return null;

  // Put the layer in the middle of the free area left of the window.
  return { x: cx + rw / 2, y: cy };
}
