// Pure helpers shared by the guideline analyzer (and, later, the plugin's rules engine). No Node, no DOM.

/** 64-bit non-cryptographic hash as 16 hex chars (two FNV-1a passes with different seeds). Ids and versions only; not security. */
export function hash64(s: string): string {
  let a = 0x811c9dc5, b = 0x84222325;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c ^ (i & 0xff), 0x01000193);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

/** Normal form for comparing text that humans write inconsistently: NFKC, straight quotes and dashes, one space, lower case. */
export function normText(s: string): string {
  return s.normalize("NFKC").replace(/[‘’‛]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/\s+/g, " ").trim().toLowerCase();
}

/** Same without lower-casing: for output text where capitalization is the point. */
export function tidy(s: string): string {
  return s.normalize("NFKC").replace(/[‘’‛]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();
}

export const normSection = (path: readonly string[]): string => path.map(normText).join(" > ");
export const slug = (s: string): string => normText(s).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "rule";
export const baseName = (file: string): string => (file.split(/[\\/]/).pop() ?? file).toLowerCase();
