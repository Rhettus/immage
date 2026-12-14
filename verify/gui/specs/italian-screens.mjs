// SPDX-License-Identifier: GPL-3.0-or-later
// The interface in Italian, Japanese and Portuguese: the same walk of screens
// (language-screens.mjs) for each catalog. The runner starts the isolated
// profile in that language.
import { languageScreens } from './language-screens.mjs';
import it from '../../../app/src/locales/it.json' with { type: 'json' };
import ja from '../../../app/src/locales/ja.json' with { type: 'json' };
import pt from '../../../app/src/locales/pt.json' with { type: 'json' };

export const italianScreens = t => languageScreens(t, 'it', it);
export const japaneseScreens = t => languageScreens(t, 'ja', ja);
export const portugueseScreens = t => languageScreens(t, 'pt', pt);
