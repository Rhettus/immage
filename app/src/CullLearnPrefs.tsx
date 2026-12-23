// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import { useEffect, useState } from "react";
import { commands, type Standing } from "./commands";
import { PrefCard, PrefRow, PrefSwitch } from "./PrefsUI";
import { formatNumber, t } from "./i18n";
import { loadMergeConfirm, storeMergeConfirm } from "./cullDefaults";
import { loadCullLearn, storeCullLearn } from "./cullLearn";
import { learnLine } from "./cullLearnModel";

// Preferences > General > Auto Cull: whether a set dropped on another asks before merging, and the switch for learning from the user's reviews, where it stands, and a way to forget it
export function CullLearnPrefs() {
  const [on, setOn] = useState(loadCullLearn);
  const [confirmMerge, setConfirmMerge] = useState(loadMergeConfirm);
  const [standing, setStanding] = useState<Standing | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  useEffect(() => {
    let alive = true;
    commands.cullLearning().then((s) => { if (alive) setStanding(s); }, () => { if (alive) setError(true); }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);
  const line = learnLine(standing, on);
  const lineArgs: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(line.args)) lineArgs[key] = key === "n" ? value : formatNumber(value);
  if (line.args.n !== undefined) lineArgs.count = formatNumber(line.args.n);
  const forget = async () => {
    setBusy(true); setError(false);
    try { await commands.cullLearningClear(); setStanding(await commands.cullLearning()); }
    catch { setError(true); }
    finally { setBusy(false); }
  };
  return (
    <PrefCard title={t("prefs.card.cullLearn")}>
      <PrefRow id="Confirm merging dragged sets" label={t("prefs.row.cullMergeConfirm")} hint={t("prefs.row.cullMergeConfirm.hint")}>
        <PrefSwitch aria-label={t("prefs.row.cullMergeConfirm")} checked={confirmMerge} onChange={(v) => { setConfirmMerge(v); storeMergeConfirm(v); }} />
      </PrefRow>
      <PrefRow id="Learn from my reviews" label={t("prefs.row.cullLearn")} summary={error ? <span role="alert">{t("prefs.cullLearn.error")}</span> : t(line.key, lineArgs)} hint={t("prefs.row.cullLearn.hint")}>
        <PrefSwitch aria-label={t("prefs.row.cullLearn")} checked={on} onChange={(v) => { setOn(v); storeCullLearn(v); }} />
        <button className="btn small" disabled={busy || loading} onClick={() => void forget()}>{t("prefs.cullLearn.forget")}</button>
      </PrefRow>
    </PrefCard>
  );
}
