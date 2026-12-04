import { revealCenter } from "../shared/viewport.ts";

let pluginSize = { w: 960, h: 720 };
export const setPluginSize = (w: number, h: number): void => { pluginSize = { w, h }; };

/**
 * Pan (never zoom) so a layer selected by navigating is visible and not under the plugin window.
 * Does nothing when the layer is already clear, so ordinary navigation does not make the canvas jump.
 */
export function revealNode(node: SceneNode): void {
  const bb = "absoluteBoundingBox" in node ? node.absoluteBoundingBox : null;
  if (!bb) return;
  const v = figma.viewport;
  const c = revealCenter(v.bounds, v.zoom, bb, pluginSize);
  if (c) v.center = c;
}
