import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { STATIC_MODE, openInExplorer } from "../api/client";
import { formatBytes } from "../domain/format";
import { findNode } from "../domain/tree";
import { useAppStore } from "../state/store";
import { confirmAndTrash, copyPathText, fsErrorMessage } from "./fileActions";

export function SelectionInfo() {
  const { t } = useTranslation();
  const tree = useAppStore((s) => s.tree);
  const selectedPath = useAppStore((s) => s.selectedPath);
  const manualTags = useAppStore((s) => s.manualTags);
  const customTags = useAppStore((s) => s.customTags);
  const snapshotRoot = useAppStore((s) => s.snapshot?.root ?? "");
  const addManualTag = useAppStore((s) => s.addManualTag);
  const removeManualTag = useAppStore((s) => s.removeManualTag);
  const removeSubtree = useAppStore((s) => s.removeSubtree);
  const allDefs = useAppStore((s) => s.allDefs);
  const [pendingTag, setPendingTag] = useState("");
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), 4500);
    return () => clearTimeout(id);
  }, [notice]);

  const node = useMemo(() => (tree && selectedPath ? findNode(tree, selectedPath) : undefined), [tree, selectedPath]);

  const defs = allDefs();
  const defName = (id: string) => {
    const d = defs.find((x) => x.id === id);
    return d ? t(d.nameKey ?? d.name) : id;
  };
  const defColor = (id: string) => defs.find((x) => x.id === id)?.color ?? "#94a3b8";

  return (
    <section className="selection" aria-label={t("selection.title")}>
      <h3>{t("selection.title")}</h3>
      {!node ? (
        <p className="hint">{t("selection.none")}</p>
      ) : (
        <>
          <div className="sel-name">{node.entry.path}</div>
          <dl className="kv" style={{ marginTop: 6 }}>
            <dt>{node.entry.isDir ? t("selection.dir") : t("selection.file")}</dt>
            <dd>
              {formatBytes(node.size)}
              {node.entry.isDir && node.fileCount > 0 ? ` · ${node.fileCount} ${t("selection.items")}` : ""}
            </dd>
            <dt>{t("selection.modified")}</dt>
            <dd>{node.entry.mtime > 0 ? new Date(node.entry.mtime).toLocaleString() : "—"}</dd>
          </dl>
          <div style={{ marginTop: 8 }}>
            <span className="hint">{t("selection.manualTags")}</span>
            <div className="chips">
              {(manualTags[node.entry.path] ?? []).length === 0 ? (
                <span className="hint">{t("selection.noManual")}</span>
              ) : (
                (manualTags[node.entry.path] ?? []).map((id) => (
                  <span key={id} className="chip">
                    <span className="dot" style={{ background: defColor(id) }} />
                    {defName(id)}
                    <button type="button" aria-label={`remove ${defName(id)}`} onClick={() => removeManualTag(node.entry.path, id)}>
                      ×
                    </button>
                  </span>
                ))
              )}
            </div>
            <div className="tag-add">
              <select className="input" value={pendingTag} onChange={(e) => setPendingTag(e.target.value)} aria-label={t("selection.addTag")}>
                <option value="">{t("selection.addTag")}…</option>
                {defs
                  .toSorted((a, b) => a.priority - b.priority)
                  .filter((d) => !(manualTags[node.entry.path] ?? []).includes(d.id))
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {defName(d.id)}
                      {customTags.some((c) => c.id === d.id) ? ` (${t("tags.custom")})` : ""}
                    </option>
                  ))}
              </select>
              <button
                type="button"
                className="btn"
                disabled={!pendingTag}
                onClick={() => {
                  addManualTag(node.entry.path, pendingTag);
                  setPendingTag("");
                }}
              >
                +
              </button>
            </div>
            {node.entry.isDir && (
              <p className="hint" style={{ marginTop: 6 }}>
                {t("selection.drill")}
              </p>
            )}
          </div>
          <div className="fs-actions">
            <button
              type="button"
              className="btn"
              disabled={STATIC_MODE}
              title={STATIC_MODE ? t("fs.staticUnavailable") : undefined}
              onClick={() => {
                void openInExplorer(node.entry.path)
                  .then(() => setNotice({ kind: "ok", text: t("fs.open") }))
                  .catch((err: unknown) => setNotice({ kind: "error", text: fsErrorMessage(t, err) }));
              }}
            >
              {node.entry.isDir ? t("fs.open") : t("fs.select")}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                void copyPathText(node.entry.path)
                  .then(() => setNotice({ kind: "ok", text: t("fs.copied") }))
                  .catch((err: unknown) => setNotice({ kind: "error", text: fsErrorMessage(t, err) }));
              }}
            >
              {t("fs.copyPath")}
            </button>
            <button
              type="button"
              className="btn danger"
              disabled={STATIC_MODE || node.entry.path === snapshotRoot}
              title={STATIC_MODE ? t("fs.staticUnavailable") : undefined}
              onClick={() => {
                void (async () => {
                  const result = await confirmAndTrash(t, node.entry.path, node.size);
                  if (result === "trashed") {
                    removeSubtree(node.entry.path);
                    setNotice({ kind: "ok", text: t("fs.trashed") });
                  } else if (result !== "cancelled") {
                    setNotice({ kind: "error", text: result });
                  }
                })();
              }}
            >
              {t("fs.trash")}
            </button>
          </div>
          {notice && (
            <div className={`fs-notice ${notice.kind === "error" ? "error" : ""}`} role="status">
              {notice.text}
            </div>
          )}
        </>
      )}
    </section>
  );
}
