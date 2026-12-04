// Bundles src/sandbox -> dist/code.js and src/ui -> dist/ui.html (single inlined file; Figma loads only these).
import { build, context } from "esbuild";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const p = (...s) => resolve(root, ...s);
const watch = process.argv.includes("--watch");
mkdirSync(p("dist"), { recursive: true });

const common = { bundle: true, target: "es2020", format: "iife", logLevel: "info", legalComments: "none" };

function assembleHtml() {
  const js = readFileSync(p("dist/.ui.js"), "utf8").replace(/<\/script/gi, "<\\/script");
  const css = ["tokens.css", "ui.css"].map((f) => readFileSync(p("src/ui", f), "utf8")).join("\n");
  const html = readFileSync(p("src/ui/template.html"), "utf8")
    .replace("/*__CSS__*/", () => css)
    .replace("/*__JS__*/", () => js);
  writeFileSync(p("dist/ui.html"), html);
}

const sandbox = { ...common, entryPoints: [p("src/sandbox/main.ts")], outfile: p("dist/code.js") };
const ui = {
  ...common,
  entryPoints: [p("src/ui/ui.ts")],
  outfile: p("dist/.ui.js"),
  plugins: [{ name: "assemble", setup: (b) => b.onEnd(() => assembleHtml()) }],
};

if (watch) {
  for (const o of [sandbox, ui]) await (await context(o)).watch();
  console.log("watching…");
} else {
  await build(sandbox);
  await build(ui);
}
