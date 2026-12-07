import { layerIdInComponent, type ComponentRef } from "../shared/identity.ts";
import { withTimeout } from "./util.ts";

const MAIN_TIMEOUT_MS = 4000;

/**
 * The component a text layer belongs to, or null when it is not inside an instance (or the main component cannot be read:
 * detached, deleted, a library that is not available). Never throws: identity is extra context, not a reason to fail a save.
 */
export async function resolveComponentRef(node: TextNode): Promise<ComponentRef | null> {
  try {
    let inst: SceneNode | null = node.parent as SceneNode | null;
    while (inst && inst.type !== "INSTANCE") inst = inst.parent as SceneNode | null;
    if (!inst || inst.type !== "INSTANCE") return null;
    const main = await withTimeout(inst.getMainComponentAsync(), MAIN_TIMEOUT_MS, "Reading the main component");
    if (!main) return null;
    const set = main.parent && main.parent.type === "COMPONENT_SET" ? main.parent.name : "";
    return {
      instanceId: inst.id, componentId: main.id, componentKey: main.key ?? "", componentName: main.name,
      setName: set, remote: main.remote === true, layerId: layerIdInComponent(node.id),
    };
  } catch (e) {
    console.warn("[ContentBuddy] could not read the component of", node.id, e);
    return null;
  }
}
