// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The command line's script (src/cli/main.ts) as one file, which the Rust
// build embeds (src-tauri/build.rs, cli_js.rs). Run by `npm run build`.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// fileURLToPath, not URL.pathname: on Windows the pathname is /D:/..., no path
const src = fileURLToPath(new URL("./src/", import.meta.url));
const host = join(src, "cli", "host.ts");
const i18n = join(src, "i18n.ts");
// the ids rolldown passes may use either separator on Windows
const same = (a, b) => a.replaceAll("\\", "/") === b.replaceAll("\\", "/");
export default {
  input: join(src, "cli", "main.ts"),
  output: { file: fileURLToPath(new URL("./dist-cli/immage-cli.js", import.meta.url)), format: "iife", minify: true },
  platform: "browser",
  define: { "process.env.NODE_ENV": '"production"', "import.meta.env.DEV": "false", "import.meta.env.PROD": "true" },
  plugins: [{
    name: "immage-cli",
    resolveId(spec) {
      if (spec.startsWith("@tauri-apps/") || spec.startsWith("@immporter/")) return host;
      // the page's styles and pictures mean nothing here
      if (/\.(css|svg|png|jpe?g|woff2?)(\?.*)?$/.test(spec)) return `\0empty:${spec}`;
    },
    load(id) {
      if (id.startsWith("\0empty:")) return { code: "export default '';", moduleType: "js" };
    },
    // English only: the other catalogs stay out of the script
    transform(code, id) {
      if (same(id, i18n))
        return code.replace('import.meta.glob<Dict>("./locales/*.json", { eager: true, import: "default" })',
          `{ "./locales/en.json": ${readFileSync(join(src, "locales", "en.json"), "utf8")} }`);
      if (code.includes("import.meta.glob")) this.error(`${id}: import.meta.glob is not available in the command line's script`);
    },
  }],
};
