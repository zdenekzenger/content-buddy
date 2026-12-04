/** Structural subset of a Figma TextNode so the replace logic is testable without Figma. */
export interface TextNodeLike {
  characters: string;
  fontName: unknown;
  width: number;
  height: number;
  textAutoResize?: string;
  textTruncation?: string;
  getRangeAllFontNames(start: number, end: number): unknown[];
}

export interface TextEnv {
  loadFont: (font: unknown) => Promise<void>;
  /** figma.mixed */
  mixed: unknown;
}

const round = (n: number) => Math.round(n * 10) / 10;

/**
 * Load every font the text uses, then replace the characters.
 * Setting `characters` keeps the node's style when it is uniform; for mixed text Figma
 * applies the first run's style to the new text (callers gate that behind an explicit opt-in).
 * Throws (before touching the text) if any font cannot be loaded.
 */
export async function replaceText(node: TextNodeLike, text: string, env: TextEnv): Promise<{ notes: string[] }> {
  const fonts = node.fontName === env.mixed
    ? node.getRangeAllFontNames(0, node.characters.length)
    : [node.fontName];
  const unique = new Map<string, unknown>();
  for (const f of fonts) unique.set(JSON.stringify(f), f);
  try {
    await Promise.all([...unique.values()].map((f) => env.loadFont(f)));
  } catch (e) {
    throw new Error(`Font could not be loaded: ${e instanceof Error ? e.message : String(e)}`);
  }

  const before = { w: node.width, h: node.height };
  node.characters = text;

  const notes: string[] = [];
  if (round(node.width) !== round(before.w) || round(node.height) !== round(before.h)) {
    notes.push(`Layer size changed: ${round(before.w)}×${round(before.h)} → ${round(node.width)}×${round(node.height)}.`);
  }
  if (node.textAutoResize === "NONE") notes.push("Fixed-size text box: check that the new copy still fits.");
  if (node.textTruncation === "ENDING") notes.push("Text is set to truncate: check the full copy is visible.");
  return { notes };
}
