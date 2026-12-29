// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The import screen of importview.tsx, loaded once the pretend card is in place.
import "@fontsource/poppins/400.css";
import "@fontsource/poppins/500.css";
import "@fontsource/poppins/600.css";
import "@fontsource/poppins/700.css";
import { createRoot } from "react-dom/client";
import "../src/styles.css";
import { ImportView } from "../src/ImportView";
import { BUILTIN_THEMES, THEME_TOKENS } from "../src/themes";

export function runImport(q: URLSearchParams) {
  const theme = BUILTIN_THEMES.find((x) => x.id === q.get("theme")) ?? BUILTIN_THEMES[0];
  const root = document.documentElement;
  for (const token of THEME_TOKENS) root.style.setProperty(`--${token}`, theme.colors[token]);
  root.style.colorScheme = theme.colorScheme;
  root.dataset.theme = theme.id;
  root.dataset.scheme = theme.colorScheme;
  createRoot(document.getElementById("root")!).render(
    <ImportView onClose={() => {}} onImportDone={() => {}} onShowImported={() => {}} onOpenSettings={() => {}} />);
}
