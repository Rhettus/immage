// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// a component that throws while drawing makes React remove the whole window,
// leaving it blank. around App, this shows a screen to reload from instead,
// and logs the error (pageErrors.ts)
import { Component, useEffect, useState, type ErrorInfo, type ReactNode } from "react";
import { commands } from "./commands";
import { t } from "./i18n";
import { pageErrorDetails, reportPageError } from "./pageErrors";

type State = { error: unknown; component: string } | null;

export default class ErrorBoundary extends Component<{ children: ReactNode }, { failed: State }> {
  state = { failed: null as State };

  static getDerivedStateFromError(error: unknown) {
    return { failed: { error, component: "" } };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    const component = info.componentStack ?? "";
    reportPageError("react", error, component);
    this.setState({ failed: { error, component } });
  }

  render() {
    const failed = this.state.failed;
    return failed ? <PageError error={failed.error} component={failed.component} /> : this.props.children;
  }
}

function PageError({ error, component }: { error: unknown; component: string }) {
  const [build, setBuild] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    commands.build().then((b) => setBuild(b.commit ? `${b.app} (${b.commit.slice(0, 8)})` : b.app)).catch(() => {});
  }, []);
  const message = String((error as { message?: unknown } | null)?.message ?? error);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(pageErrorDetails(error, component, build));
      setCopied(true);
    } catch { /* the details stay on screen to select */ }
  };
  return (
    <div className="modal-backdrop page-error">
      <div className="modal" role="alertdialog" aria-labelledby="page-error-title" aria-describedby="page-error-body">
        <div className="modal-head"><h2 id="page-error-title">{t("app.pageError.title")}</h2></div>
        <div className="modal-body">
          <p id="page-error-body">{t("app.pageError.body")}</p>
          <pre className="page-error-message">{message}</pre>
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={copy}>{copied ? t("app.pageError.copied") : t("app.pageError.copy")}</button>
          <button className="btn primary" autoFocus onClick={() => window.location.reload()}>{t("app.pageError.reload")}</button>
        </div>
      </div>
    </div>
  );
}
