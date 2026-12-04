import type { SandboxToUi } from "../shared/messages.ts";

export const post = (m: SandboxToUi): void => figma.ui.postMessage(m);

/** Yield to the host so a long loop does not get the plugin flagged as unresponsive. */
export const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

export function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  const timer = new Promise<never>((_, rej) => {
    t = setTimeout(() => rej(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms);
  });
  return Promise.race([p, timer]).finally(() => { if (t) clearTimeout(t); });
}
