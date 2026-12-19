import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { BUILTIN_TAGS, describeRule } from "../domain/tags";
import { formatBytes, formatCount } from "../domain/format";
import type { TagDef, TagDelta, TagRule } from "../domain/types";
import { useAppStore } from "../state/store";

type Tab = "tags" | "watch" | "ext";

function DeltaBadge({ delta }: { delta?: TagDelta }) {
  const { t } = useTranslation();
  if (!delta) return <span className="delta-badge">—</span>;
  if (delta.prevBytes === 0 && delta.bytes > 0) {
    return <span className="delta-badge up">▲ {t("watch.newData")}</span>;
  }
  if (delta.deltaBytes === 0) return <span className="delta-badge">{t("watch.flat")}</span>;
  const up = delta.deltaBytes > 0;
  const pct = delta.deltaPct !== null ? ` ${delta.deltaPct >= 0 ? "+" : ""}${Math.round(delta.deltaPct * 1000) / 10}%` : "";
  return (
    <span className={`delta-badge ${up ? "up" : "down"}`} title={t("watch.sinceLast")}>
      {up ? "▲" : "▼"} {up ? "+" : ""}
      {formatBytes(delta.deltaBytes)}
      {pct}
    </span>
  );
}

const RULE_KINDS: { kind: TagRule["kind"]; labelKey: string }[] = [
  { kind: "ext", labelKey: "tags.kindExt" },
  { kind: "name", labelKey: "tags.kindName" },
  { kind: "nameContains", labelKey: "tags.kindNameContains" },
  { kind: "pathContains", labelKey: "tags.kindPathContains" },
  { kind: "sizeGte", labelKey: "tags.kindSizeGte" },
  { kind: "ageGteDays", labelKey: "tags.kindAgeGteDays" },
  { kind: "regex", labelKey: "tags.kindRegex" },
];

function valueOfRule(rule: TagRule): string {
  switch (rule.kind) {
    case "ext":
      return rule.exts.join(", ");
    case "name":
      return rule.names.join(", ");
    case "nameContains":
      return rule.substrings.join(", ");
    case "pathContains":
      return rule.substrings.join(", ");
    case "sizeGte":
      return String(rule.bytes);
    case "ageGteDays":
      return String(rule.days);
    case "regex":
      return rule.pattern;
  }
}

function buildRule(kind: TagRule["kind"], value: string): TagRule {
  const list = value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  switch (kind) {
    case "ext":
      return { kind, exts: list.map((s) => s.replace(/^\./, "").toLowerCase()) };
    case "name":
      return { kind, names: list };
    case "nameContains":
    case "pathContains":
      return { kind, substrings: list };
    case "sizeGte":
      return { kind, bytes: Math.max(0, Number(value) || 0) };
    case "ageGteDays":
      return { kind, days: Math.max(0, Number(value) || 0) };
    case "regex":
      return { kind, pattern: value.trim() || ".*" };
  }
}

function TagEditorModal({ initial, onClose, onSave }: { initial: TagDef | null; onClose: () => void; onSave: (tag: TagDef) => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial?.name ?? "");
  const [color, setColor] = useState(initial?.color ?? "#38bdf8");
  const [kind, setKind] = useState<TagRule["kind"]>(initial?.rule.kind ?? "ext");
  const [value, setValue] = useState(initial ? valueOfRule(initial.rule) : "");
  const [error, setError] = useState<string | null>(null);

  const save = () => {
    if (!name.trim()) {
      setError(t("tags.name"));
      return;
    }
    const rule = buildRule(kind, value);
    if (rule.kind === "regex") {
      try {
        const re = new RegExp(rule.pattern, "i");
        void re;
      } catch {
        setError("regex");
        return;
      }
    }
    onSave({
      id: initial?.id ?? `custom-${Date.now().toString(36)}`,
      name: name.trim(),
      color,
      builtin: false,
      priority: initial?.priority ?? 50,
      rule,
    });
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal>
        <h3>{initial ? t("tags.editCustom") : t("tags.addCustom")}</h3>
        <label className="field">
          {t("tags.name")}
          <input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </label>
        <label className="field">
          {t("tags.color")}
          <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
        </label>
        <label className="field">
          {t("tags.kind")}
          <select value={kind} onChange={(e) => setKind(e.target.value as TagRule["kind"])}>
            {RULE_KINDS.map((k) => (
              <option key={k.kind} value={k.kind}>
                {t(k.labelKey)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          {t("tags.value")}
          <input value={value} onChange={(e) => setValue(e.target.value)} />
        </label>
        {error && <div className="error-text">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="button" className="btn primary" onClick={save}>
            {t("tags.save")}
          </button>
        </div>
      </div>
    </div>
  );
}

export function SidePanel() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>("tags");
  const [tagQuery, setTagQuery] = useState("");
  const [editing, setEditing] = useState<TagDef | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);

  const snapshot = useAppStore((s) => s.snapshot);
  const statsByTag = useAppStore((s) => s.statsByTag);
  const deltas = useAppStore((s) => s.deltas);
  const extList = useAppStore((s) => s.extList);
  const customTags = useAppStore((s) => s.customTags);
  const ignoredTags = useAppStore((s) => s.ignoredTags);
  const watchedTags = useAppStore((s) => s.watchedTags);
  const disabledTags = useAppStore((s) => s.disabledTags);
  const tagHistory = useAppStore((s) => s.tagHistory);
  const toggleIgnore = useAppStore((s) => s.toggleIgnore);
  const toggleWatch = useAppStore((s) => s.toggleWatch);
  const toggleEnabled = useAppStore((s) => s.toggleEnabled);
  const upsertCustomTag = useAppStore((s) => s.upsertCustomTag);
  const deleteCustomTag = useAppStore((s) => s.deleteCustomTag);
  const select = useAppStore((s) => s.select);
  const expandTo = useAppStore((s) => s.expandTo);
  const setHoverExt = useAppStore((s) => s.setHoverExt);
  const extFilter = useAppStore((s) => s.extFilter);
  const setExtFilter = useAppStore((s) => s.setExtFilter);
  const setPanelCollapsed = useAppStore((s) => s.setPanelCollapsed);

  const allDefs = [...BUILTIN_TAGS, ...customTags];
  const defName = (d: TagDef) => t(d.nameKey ?? d.name);
  const deltaOf = useMemo(() => new Map(deltas.map((d) => [d.tagId, d])), [deltas]);

  const totalBytes = useMemo(
    () => allDefs.reduce((s, d) => s + (statsByTag[d.id]?.bytes ?? 0), 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [statsByTag, customTags],
  );

  const rows = useMemo(() => {
    const q = tagQuery.trim().toLowerCase();
    return allDefs
      .filter((d) => !q || defName(d).toLowerCase().includes(q) || d.id.includes(q))
      .toSorted((a, b) => {
        const bytesA = statsByTag[a.id]?.bytes ?? 0;
        const bytesB = statsByTag[b.id]?.bytes ?? 0;
        return bytesB - bytesA || a.priority - b.priority;
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customTags, tagQuery, statsByTag, t]);

  const maxExtBytes = extList[0]?.bytes ?? 1;

  const openEditor = (tag: TagDef | null) => {
    setEditing(tag);
    setEditorOpen(true);
  };

  return (
    <section className="panel right" style={{ flex: 1 }}>
      <SidePanelTabs tab={tab} watchedCount={watchedTags.length} onSelectTab={setTab} onCollapse={() => setPanelCollapsed("right", true)} />

      <div className="tab-body">
        {tab === "tags" && (
          <>
            <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
              <input
                className="input"
                style={{ flex: 1, minWidth: 0 }}
                placeholder={t("tags.search")}
                value={tagQuery}
                onChange={(e) => setTagQuery(e.target.value)}
                aria-label={t("tags.search")}
              />
              <button type="button" className="btn primary" onClick={() => openEditor(null)}>
                + {t("tags.addCustom")}
              </button>
            </div>
            <p className="hint" style={{ margin: "0 0 8px" }}>
              {t("tags.ignoredHint")} {t("tags.watchHint")}
            </p>
            <table className="tag-table">
              <thead>
                <tr>
                  <th>{t("tags.title")}</th>
                  <th>{t("tags.rule")}</th>
                  <th>{t("tags.files")}</th>
                  <th>{t("tags.bytes")}</th>
                  <th>{t("tags.share")}</th>
                  <th>{t("tags.delta")}</th>
                  <th title={t("tags.ignore")}>{t("tags.ignore")}</th>
                  <th title={t("tags.watch")}>{t("tags.watch")}</th>
                  <th>{t("tags.actions")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((d) => {
                  const st = statsByTag[d.id];
                  const bytes = st?.bytes ?? 0;
                  const share = totalBytes > 0 ? bytes / totalBytes : 0;
                  const isIgnored = ignoredTags.includes(d.id);
                  const isWatched = watchedTags.includes(d.id);
                  const isDisabled = disabledTags.includes(d.id);
                  return (
                    <tr
                      key={d.id}
                      className={`${isDisabled ? "disabled" : ""} ${isIgnored ? "ignored" : ""}`}
                      title={st ? undefined : t("tags.empty")}
                    >
                      <td>
                        <span className="tag-name">
                          <span className="dot" style={{ background: d.color }} />
                          {defName(d)}
                          <span className="src-badge">{d.builtin ? t("tags.builtin") : t("tags.custom")}</span>
                        </span>
                      </td>
                      <td>
                        <span className="rule-text" title={describeRule(d.rule)}>
                          {describeRule(d.rule)}
                        </span>
                      </td>
                      <td>{st ? formatCount(st.files) : "—"}</td>
                      <td>{st ? formatBytes(bytes) : "—"}</td>
                      <td>
                        <div className="share-bar" title={`${Math.round(share * 1000) / 10}%`}>
                          <i style={{ width: `${Math.min(100, share * 100)}%`, background: d.color }} />
                        </div>
                      </td>
                      <td>
                        <DeltaBadge delta={isWatched ? deltaOf.get(d.id) : undefined} />
                      </td>
                      <td>
                        <button
                          type="button"
                          className={`icon-btn ${isIgnored ? "on warn" : ""}`}
                          title={`${t("tags.ignore")}: ${defName(d)}`}
                          aria-pressed={isIgnored}
                          onClick={() => toggleIgnore(d.id)}
                        >
                          {isIgnored ? "⊘" : "◌"}
                        </button>
                      </td>
                      <td>
                        <button
                          type="button"
                          className={`icon-btn ${isWatched ? "on" : ""}`}
                          title={`${t("tags.watch")}: ${defName(d)}`}
                          aria-pressed={isWatched}
                          onClick={() => toggleWatch(d.id)}
                        >
                          {isWatched ? "●" : "○"}
                        </button>
                      </td>
                      <td style={{ whiteSpace: "nowrap" }}>
                        <button
                          type="button"
                          className={`icon-btn ${!isDisabled ? "on" : ""}`}
                          title={isDisabled ? t("tags.enable") : t("tags.disable")}
                          aria-pressed={!isDisabled}
                          onClick={() => toggleEnabled(d.id)}
                        >
                          {isDisabled ? "✕" : "✓"}
                        </button>
                        {!d.builtin && (
                          <>
                            <button type="button" className="icon-btn" title={t("tags.editCustom")} onClick={() => openEditor(d)}>
                              ✎
                            </button>
                            <button
                              type="button"
                              className="icon-btn"
                              title={t("common.delete")}
                              onClick={() => {
                                if (window.confirm(t("tags.deleteConfirm"))) deleteCustomTag(d.id);
                              }}
                            >
                              🗑
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </>
        )}

        {tab === "watch" && (
          <WatchTab watchedTags={watchedTags} allDefs={allDefs} statsByTag={statsByTag} tagHistory={tagHistory} deltaOf={deltaOf} defName={defName} />
        )}

        {tab === "ext" && (
          <ExtTab
            extList={extList}
            extFilter={extFilter}
            maxExtBytes={maxExtBytes}
            setExtFilter={setExtFilter}
            setHoverExt={setHoverExt}
            onSelectExt={(ext) => {
              setExtFilter(ext);
              if (!snapshot) return;
              const hit = snapshot.entries.find((en) => !en.isDir && (en.ext || "") === ext);
              if (hit) {
                expandTo(hit.parent);
                select(hit.path);
              }
            }}
          />
        )}
      </div>

      {editorOpen && <TagEditorModal initial={editing} onClose={() => setEditorOpen(false)} onSave={upsertCustomTag} />}
    </section>
  );
}

function SidePanelTabs({
  tab,
  watchedCount,
  onSelectTab,
  onCollapse,
}: {
  tab: Tab;
  watchedCount: number;
  onSelectTab: (t: Tab) => void;
  onCollapse: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="tabs" role="tablist">
      <button type="button" className={tab === "tags" ? "active" : ""} onClick={() => onSelectTab("tags")}>
        {t("tags.title")}
      </button>
      <button type="button" className={tab === "watch" ? "active" : ""} onClick={() => onSelectTab("watch")}>
        {t("watch.title")}
        {watchedCount > 0 ? ` (${watchedCount})` : ""}
      </button>
      <button type="button" className={tab === "ext" ? "active" : ""} onClick={() => onSelectTab("ext")}>
        {t("ext.title")}
      </button>
      <span style={{ flex: 1 }} />
      <button type="button" className="icon-btn" title={t("common.collapse")} aria-label={t("common.collapse")} onClick={onCollapse}>
        »
      </button>
    </div>
  );
}

interface WatchTabProps {
  watchedTags: string[];
  allDefs: TagDef[];
  statsByTag: Record<string, { files: number; bytes: number }>;
  tagHistory: Record<string, { ts: number; bytes: number }[]>;
  deltaOf: Map<string, TagDelta>;
  defName: (d: TagDef) => string;
}

function WatchTab({ watchedTags, allDefs, statsByTag, tagHistory, deltaOf, defName }: WatchTabProps) {
  const { t } = useTranslation();
  if (watchedTags.length === 0) return <p className="hint">{t("watch.none")}</p>;
  return (
    <>
      {watchedTags.map((id) => {
        const def = allDefs.find((d) => d.id === id);
        if (!def) return null;
        const st = statsByTag[id];
        const series = tagHistory[id] ?? [];
        const max = Math.max(1, ...series.map((p) => p.bytes));
        const delta = deltaOf.get(id);
        return (
          <div key={id} className="watch-card">
            <div className="wc-head">
              <span className="dot" style={{ background: def.color, width: 10, height: 10, borderRadius: 3, display: "inline-block" }} />
              {defName(def)}
              <DeltaBadge delta={delta} />
            </div>
            <div className="wc-meta">
              {t("tags.bytes")}: {formatBytes(st?.bytes ?? 0)} · {t("tags.files")}: {formatCount(st?.files ?? 0)} · {t("tags.history")}:{" "}
              {t("tags.points", { count: series.length })}
            </div>
            {series.length > 0 && (
              <div className="spark" aria-hidden>
                {series.slice(-48).map((p, i, arr) => (
                  <i
                    key={`${p.ts}-${i}`}
                    className={i === arr.length - 1 ? "last" : ""}
                    style={{
                      height: `${Math.max(4, (p.bytes / max) * 100)}%`,
                      background: def.color,
                    }}
                    title={`${new Date(p.ts).toLocaleString()} · ${formatBytes(p.bytes)}`}
                  />
                ))}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

interface ExtTabProps {
  extList: { ext: string; files: number; bytes: number }[];
  extFilter: string | null;
  maxExtBytes: number;
  setExtFilter: (ext: string) => void;
  setHoverExt: (ext: string | null) => void;
  onSelectExt: (ext: string) => void;
}

function ExtTab({ extList, extFilter, maxExtBytes, setExtFilter, setHoverExt, onSelectExt }: ExtTabProps) {
  const { t } = useTranslation();
  return (
    <>
      {extFilter !== null && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
          <span className="hint">{t("ext.filterOn", { ext: extFilter || t("ext.none") })}</span>
          <button type="button" className="btn" onClick={() => setExtFilter(extFilter)}>
            {t("ext.clearFilter")}
          </button>
        </div>
      )}
      {extList.length === 0 ? (
        <p className="hint">{t("tree.empty")}</p>
      ) : (
        extList.map((e) => (
          <div
            key={e.ext || "(none)"}
            className="ext-row"
            style={extFilter === e.ext ? { background: "var(--panel)", outline: "1px solid var(--accent)" } : undefined}
            title={e.ext ? `.${e.ext}` : t("ext.none")}
            onMouseEnter={() => setHoverExt(e.ext)}
            onMouseLeave={() => setHoverExt(null)}
            onClick={() => onSelectExt(e.ext)}
          >
            <span className="e">{e.ext ? `.${e.ext}` : t("ext.none")}</span>
            <div className="share-bar">
              <i style={{ width: `${(e.bytes / maxExtBytes) * 100}%`, background: "var(--accent)" }} />
            </div>
            <span className="meta">
              {formatCount(e.files)} {t("ext.files")} · {formatBytes(e.bytes)}
            </span>
          </div>
        ))
      )}
    </>
  );
}
