// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Liquify module card controls: tool mode selector, node/path count readout,
// active path finish button, and selected node/warp inspector.
import { useSyncExternalStore } from "react";
import { Slider } from "./Controls";
import { SegmentedControl } from "./SegmentedControl";
import { formatNumber, t } from "./i18n";
import type { LiquifyState } from "./commands";
import {
  DEFAULT_CONTROL1,
  DEFAULT_CONTROL2,
  DEFAULT_RADIUS_FRAC,
  DEFAULT_STRENGTH_FRAC,
  LIQUIFY_MAX_NODES,
  countLiquifyNodes,
  deleteLiquifyNode,
  deleteLiquifyPath,
  finishLiquifyPath,
  getLiquifyUi,
  nodeRadiusPx,
  nodeStrengthPx,
  scalePointOffset,
  setLiquifySelection,
  setLiquifyTool,
  subscribeLiquifyUi,
  updateLiquifyNode,
  type LiquifyChangeHandler,
  type LiquifyTool,
} from "./liquify";

export function LiquifyControls({
  priority,
  state,
  imageSize,
  disabled,
  onChange,
}: {
  priority: number;
  state: LiquifyState | null;
  imageSize: { w: number; h: number };
  disabled: boolean;
  onChange: LiquifyChangeHandler;
}) {
  const ui = useSyncExternalStore(subscribeLiquifyUi, getLiquifyUi);
  const paths = state?.paths ?? [];
  const nodeCount = state?.node_count ?? countLiquifyNodes(paths);
  const maxNodes = state?.max_nodes ?? LIQUIFY_MAX_NODES;
  const w = Math.max(imageSize.w, 1);
  const h = Math.max(imageSize.h, 1);
  const minDim = Math.min(w, h);

  const selRef = ui.selection && paths[ui.selection.pathIndex]?.[ui.selection.nodeIndex]
    ? ui.selection
    : null;
  const selPath = selRef ? paths[selRef.pathIndex] : null;
  const selNode = selRef && selPath ? selPath[selRef.nodeIndex] : null;
  const showNodeType = !!selNode && (selNode.type === "curve" || (selPath?.length ?? 0) > 1);

  const radiusPct = selNode ? (nodeRadiusPx(selNode, w, h) / minDim) * 100 : DEFAULT_RADIUS_FRAC * 100;
  const strengthPct = selNode ? (nodeStrengthPx(selNode, w, h) / minDim) * 100 : DEFAULT_STRENGTH_FRAC * 100;

  const updateSelected = (
    coalesce: boolean,
    editId: string,
    mutate: (node: NonNullable<typeof selNode>) => void,
  ) => {
    if (!selRef) return;
    const next = updateLiquifyNode(paths, selRef.pathIndex, selRef.nodeIndex, (node) => mutate(node));
    onChange(next, null, coalesce, editId);
  };

  const handleDeleteNode = () => {
    if (!selRef) return;
    const res = deleteLiquifyNode(paths, selRef.pathIndex, selRef.nodeIndex);
    setLiquifySelection(res.selection);
    if (ui.drawingPathIndex === selRef.pathIndex && !res.paths[selRef.pathIndex]) {
      finishLiquifyPath();
    }
    onChange(res.paths, null, false, `delete-node:${performance.now()}`);
  };

  const handleDeletePath = () => {
    if (!selRef) return;
    const res = deleteLiquifyPath(paths, selRef.pathIndex);
    setLiquifySelection(res.selection);
    if (ui.drawingPathIndex === selRef.pathIndex) {
      finishLiquifyPath();
    }
    onChange(res.paths, null, false, `delete-path:${performance.now()}`);
  };

  const handleClearAll = () => {
    if (nodeCount === 0) return;
    setLiquifySelection(null);
    finishLiquifyPath();
    onChange([], null, false, `clear:${performance.now()}`);
  };

  return (
    <div className="liquify-controls" data-liquify-priority={priority}>
      <div className="liquify-row">
        <SegmentedControl<LiquifyTool>
          size="small"
          wrap
          label={t("fields.liquify.tool")}
          disabled={disabled}
          value={ui.tool}
          onChange={setLiquifyTool}
          options={[
            { value: "edit", label: t("fields.liquify.toolEdit") },
            { value: "point", label: t("fields.liquify.toolPoint") },
            { value: "line", label: t("fields.liquify.toolLine") },
            { value: "curve", label: t("fields.liquify.toolCurve") },
          ]}
        />
      </div>

      <div className="liquify-meta-row">
        <span className="liquify-count">
          {t("fields.liquify.nodeCount", {
            n: nodeCount,
            count: formatNumber(nodeCount),
            max: formatNumber(maxNodes),
          })}
        </span>
        <div className="liquify-meta-actions">
          {ui.drawingPathIndex !== null && (
            <button
              type="button"
              className="btn small"
              disabled={disabled}
              data-control-id="adv:liquify-finish-path"
              onClick={finishLiquifyPath}
            >
              {t("fields.liquify.finishPath")}
            </button>
          )}
          <button
            type="button"
            className="btn small"
            disabled={disabled || nodeCount === 0}
            data-control-id="adv:liquify-clear"
            onClick={handleClearAll}
          >
            {t("fields.liquify.clearAll")}
          </button>
        </div>
      </div>

      {selNode && selRef ? (
        <div className="liquify-inspector">
          <div className="liquify-subrow">
            <span className="liquify-sublabel">{t("fields.liquify.warp")}</span>
            <SegmentedControl<number>
              size="small"
              wrap
              label={t("fields.liquify.warp")}
              disabled={disabled}
              value={selNode.warp_type}
              onChange={(warp_type) =>
                updateSelected(false, `warp:${performance.now()}`, (n) => { n.warp_type = warp_type; })
              }
              options={[
                { value: 0, label: t("fields.liquify.warpLinear") },
                { value: 1, label: t("fields.liquify.warpGrow") },
                { value: 2, label: t("fields.liquify.warpShrink") },
              ]}
            />
          </div>

          {showNodeType && (
            <div className="liquify-subrow">
              <span className="liquify-sublabel">{t("fields.liquify.nodeType")}</span>
              <SegmentedControl<number>
                size="small"
                wrap
                label={t("fields.liquify.nodeType")}
                disabled={disabled}
                value={selNode.node_type}
                onChange={(node_type) =>
                  updateSelected(false, `nodetype:${performance.now()}`, (n) => { n.node_type = node_type; })
                }
                options={[
                  { value: 0, label: t("fields.liquify.nodeCusp") },
                  { value: 1, label: t("fields.liquify.nodeSmooth") },
                  { value: 2, label: t("fields.liquify.nodeSymmetrical") },
                  { value: 3, label: t("fields.liquify.nodeAutosmooth") },
                ]}
              />
            </div>
          )}

          <Slider
            control={{
              id: "adv:liquify-radius",
              label: t("fields.liquify.radius"),
              kind: "slider",
              min: 0.5,
              max: 50,
              step: 0.1,
              typed: { min: 0.5, max: 75 },
              format: (v) => `${formatNumber(v, { maximumFractionDigits: 1 })}%`,
            }}
            value={radiusPct}
            neutral={DEFAULT_RADIUS_FRAC * 100}
            values={{}}
            disabled={disabled}
            onChange={(pct) =>
              updateSelected(true, "radius", (n) => {
                n.radius = scalePointOffset(n.point, n.radius, (pct / 100) * minDim, w, h);
              })
            }
          />

          <Slider
            control={{
              id: "adv:liquify-strength",
              label: t("fields.liquify.strength"),
              kind: "slider",
              min: 0,
              max: 50,
              step: 0.1,
              typed: { min: 0, max: 100 },
              format: (v) => `${formatNumber(v, { maximumFractionDigits: 1 })}%`,
            }}
            value={strengthPct}
            neutral={DEFAULT_STRENGTH_FRAC * 100}
            values={{}}
            disabled={disabled}
            onChange={(pct) =>
              updateSelected(true, "strength", (n) => {
                n.strength = scalePointOffset(n.point, n.strength, (pct / 100) * minDim, w, h);
              })
            }
          />

          <Slider
            control={{
              id: "adv:liquify-control1",
              label: t("fields.liquify.hardness1"),
              kind: "slider",
              min: 0,
              max: 1,
              step: 0.01,
              typed: { factor: 100, min: 0, max: 100 },
              format: (v) => `${formatNumber(v * 100, { maximumFractionDigits: 0 })}%`,
            }}
            value={selNode.control1}
            neutral={DEFAULT_CONTROL1}
            values={{}}
            disabled={disabled}
            onChange={(v) =>
              updateSelected(true, "control1", (n) => { n.control1 = Math.max(0, Math.min(1, v)); })
            }
          />

          <Slider
            control={{
              id: "adv:liquify-control2",
              label: t("fields.liquify.hardness2"),
              kind: "slider",
              min: 0,
              max: 1,
              step: 0.01,
              typed: { factor: 100, min: 0, max: 100 },
              format: (v) => `${formatNumber(v * 100, { maximumFractionDigits: 0 })}%`,
            }}
            value={selNode.control2}
            neutral={DEFAULT_CONTROL2}
            values={{}}
            disabled={disabled}
            onChange={(v) =>
              updateSelected(true, "control2", (n) => { n.control2 = Math.max(0, Math.min(1, v)); })
            }
          />

          <div className="liquify-node-actions">
            <button
              type="button"
              className="btn small"
              disabled={disabled}
              data-control-id="adv:liquify-delete-node"
              onClick={handleDeleteNode}
            >
              {t("fields.liquify.deleteNode")}
            </button>
            <button
              type="button"
              className="btn small"
              disabled={disabled}
              data-control-id="adv:liquify-delete-path"
              onClick={handleDeletePath}
            >
              {t("fields.liquify.deletePath")}
            </button>
          </div>
        </div>
      ) : (
        <div className="note-plain liquify-hint">{t("fields.liquify.selectHint")}</div>
      )}
    </div>
  );
}
