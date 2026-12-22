// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The command line's script (src/cli/main.ts) as one file, which the Rust
// build embeds (src-tauri/build.rs, cli_js.rs). Run by `npm run build`.
import { readFileSync } from "node:fs";

const src = new URL("./src/", import.meta.url).pathname;
const host = `${src}cli/host.ts`;
export default {
  input: `${src}cli/main.ts`,
  output: { file: new URL("./dist-cli/immage-cli.js", import.meta.url).pathname, format: "iife", minify: true },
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
      if (id === `${src}i18n.ts`)
        return code.replace('import.meta.glob<Dict>("./locales/*.json", { eager: true, import: "default" })',
          `{ "./locales/en.json": ${readFileSync(`${src}locales/en.json`, "utf8")} }`);
      if (code.includes("import.meta.glob")) this.error(`${id}: import.meta.glob is not available in the command line's script`);
    },
  }],
};
