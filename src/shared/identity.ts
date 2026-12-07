// What a text layer is part of: the component instance it sits in, and that instance's main component. Stored on the
// review record when it is written, so later features (connected content, bulk edits) can relate layers by component
// without rereading the design. Pure: the sandbox resolves the values (src/sandbox/identity.ts).

export interface ComponentRef {
  /** Nearest instance containing the text. */
  instanceId: string;
  /** Main component of that instance. May be gone later (detached, deleted, library changed). */
  componentId: string;
  /** Stable across files for a published component; "" when it has none. */
  componentKey: string;
  componentName: string;
  /** Name of the component set (variant family) when the component is a variant, else "". */
  setName: string;
  /** The component comes from a library, not from this file. */
  remote: boolean;
  /** The text layer's id inside the main component (the part after the last ";" of an instance sublayer id), "" when unknown. */
  layerId: string;
}

/** Instance sublayer ids look like `I12:3;45:6`. The last segment is the layer in the main component. Not verified in Figma yet (spike/). */
export function layerIdInComponent(nodeId: string): string {
  const i = nodeId.lastIndexOf(";");
  return i < 0 ? "" : nodeId.slice(i + 1);
}

const s = (v: unknown): v is string => typeof v === "string";

/** Defensive parse of a stored reference; anything malformed is dropped rather than trusted. */
export function parseComponentRef(v: unknown): ComponentRef | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (!s(o.instanceId) || !s(o.componentId) || !s(o.componentName)) return null;
  return {
    instanceId: o.instanceId, componentId: o.componentId, componentName: o.componentName,
    componentKey: s(o.componentKey) ? o.componentKey : "", setName: s(o.setName) ? o.setName : "",
    remote: o.remote === true, layerId: s(o.layerId) ? o.layerId : "",
  };
}

/** Two layers are "the same text in the same component" when they share the main component and the layer inside it. */
export function sameComponentLayer(a: ComponentRef, b: ComponentRef): boolean {
  const comp = (r: ComponentRef) => r.componentKey || r.componentId;
  return comp(a) !== "" && comp(a) === comp(b) && a.layerId !== "" && a.layerId === b.layerId;
}

/** "Primary Button" or "Primary Button / Size=Desktop" wording for the detail panel. */
export function componentLabel(r: ComponentRef): string {
  return r.setName && r.setName !== r.componentName ? `${r.setName} › ${r.componentName}` : r.componentName;
}
