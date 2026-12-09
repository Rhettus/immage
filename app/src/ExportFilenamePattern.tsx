// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { TokenPattern } from "@immporter/components/TokenPattern";
import { TOKENS } from "./exportTokens";

export function ExportFilenamePattern(props: Pick<React.ComponentProps<typeof TokenPattern>,
  "value" | "onChange" | "label" | "suggestionsLabel" | "tokenNames">) {
  return <TokenPattern {...props} tokens={TOKENS} inputClass="field"
    wrapperClass="export-filename-pattern" listClass="export-token-suggestions" />;
}
