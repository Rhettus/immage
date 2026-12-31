// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the main window, loaded by main.tsx once settings are in

import { StrictMode, Profiler } from "react";
import { createRoot } from "react-dom/client";
import { loadAgxProfiles } from "./agxProfiles";
import App from "./App";
import { applyFilledSliders } from "./filledSliders";
import { loadThemes } from "./themes";
import SelectMenu from "./SelectMenu";
import { perf } from "./perf";
import { startCameraBiasNotice } from "./cameraBias";
import { logCspViolations } from "./cspLog";
import ErrorBoundary from "./ErrorBoundary";
import { logPageErrors } from "./pageErrors";
import { watchStalls } from "./commands";
import "@fontsource/poppins/400.css";
import "@fontsource/poppins/500.css";
import "@fontsource/poppins/600.css";
import "@fontsource/poppins/700.css";
import "./styles.css";

// Native Windows hand cursors can show icon strokes through their outline.
// Use the standard desktop-button arrow for icon tools on Windows.
document.documentElement.classList.toggle("windows", navigator.userAgent.includes("Windows"));

logCspViolations();
logPageErrors();
watchStalls();
loadThemes();
applyFilledSliders();
startCameraBiasNotice();
await loadAgxProfiles();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary><Profiler id="app" onRender={perf.reactCommit}><App /></Profiler></ErrorBoundary>
    <SelectMenu />
  </StrictMode>,
);
