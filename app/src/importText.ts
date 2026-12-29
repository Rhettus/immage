// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The importer's texts and errors in Immage's language. The importer (immporter/) keeps the English ones in
// importTexts.ts; the catalogs hold the same keys under library.import.text.
import { errorText, type ImportText } from "@immporter/importTexts";
import { t } from "./i18n";

export const importText: ImportText = (key, vars) => t(`library.import.text.${key}`, vars);

/** An error from the importer's Rust side; one it does not know is shown as sent. */
export const importerError = (message: string) => errorText(importText, message);
