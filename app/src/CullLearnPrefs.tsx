// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import { useEffect, useState } from "react";
import { commands, type Standing } from "./commands";
import { PrefCard, PrefRow, PrefSwitch } from "./PrefsUI";
import { t } from "./i18n";
import { loadCullLearn, storeCullLearn } from "./cullLearn";
import { learnLine } from "./cullLearnModel";

// Preferences > General > Auto Cull: the switch for learning from the user's reviews, where it stands, and a way to forget it
export function CullLearnPrefs() {
  const [on, setOn] = useState(loadCullLearn);
  const [standing, setStanding] = useState<Standing | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    commands.cullLearning().then((s) => { if (alive) setStanding(s); }, () => { /* shown as nothing learned */ });
    return () => { alive = false; };
  }, []);
  const line = learnLine(standing, on);
  const forget = async () => {
    setBusy(true);
    try { await commands.cullLearningClear(); setStanding(await commands.cullLearning()); }
    finally { setBusy(false); }
  };
  return (
    <PrefCard title={t("prefs.card.cullLearn")}>
      <PrefRow id="Learn from my reviews" label={t("prefs.row.cullLearn")} summary={t(line.key, line.args)} hint={t("prefs.row.cullLearn.hint")}>
        <PrefSwitch checked={on} onChange={(v) => { setOn(v); storeCullLearn(v); }} />
        <button className="btn small" disabled={busy || !standing || standing.sets === 0} onClick={() => void forget()}>{t("prefs.cullLearn.forget")}</button>
      </PrefRow>
    </PrefCard>
  );
}
