export const sanitizeSource = (v: unknown): "service" | "rules" | "both" => (v === "rules" || v === "both" ? v : "service");

/** An endpoint must be an https URL without credentials in it. Anything else is stored as "" (use the built-in test service). */
export function sanitizeEndpoint(v: unknown): string {
  if (typeof v !== "string") return "";
  const t = v.trim().slice(0, 300);
  if (t === "") return "";
  try {
    const u = new URL(t);
    if (u.protocol !== "https:" || u.username || u.password) return "";
    return u.toString();
  } catch { return ""; }
}
