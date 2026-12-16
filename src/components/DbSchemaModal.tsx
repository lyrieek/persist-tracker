import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { fetchDbSchema, type DbTableInfo } from "../api/client";
import { formatBytes, formatCount } from "../domain/format";

export interface DbSchemaModalProps {
  open: boolean;
  onClose: () => void;
}

export function DbSchemaModal({ open, onClose }: DbSchemaModalProps) {
  const { t } = useTranslation();
  const [tables, setTables] = useState<DbTableInfo[]>([]);
  const [selectedName, setSelectedName] = useState<string>("");
  const [dbSizeBytes, setDbSizeBytes] = useState<number | null>(null);
  const [dbPath, setDbPath] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setError(null);
    void fetchDbSchema()
      .then((res) => {
        setTables(res.tables);
        setDbSizeBytes(res.dbSizeBytes);
        setDbPath(res.dbPath);
        if (res.tables.length > 0) {
          setSelectedName((prev) => (res.tables.some((tb) => tb.name === prev) ? prev : res.tables[0]!.name));
        }
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  const selected = tables.find((tb) => tb.name === selectedName) ?? tables[0];

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="db-schema-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card schema-modal">
        <div className="modal-header">
          <div className="modal-title-wrap">
            <div className="modal-icon-badge" aria-hidden>
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <path d="M9 4v16" />
                <path d="M9 10h12" />
              </svg>
            </div>
            <div>
              <h2 id="db-schema-modal-title">{t("dbSchema.title")}</h2>
              <p className="modal-subtitle">{t("dbSchema.subtitle")}</p>
            </div>
          </div>
          <div className="modal-header-actions">
            <button type="button" className="modal-close" onClick={onClose} aria-label={t("common.close")}>
              ×
            </button>
          </div>
        </div>

        <div className="schema-body">
          {error ? (
            <div className="disk-empty error-text" style={{ margin: 16 }}>
              {error}
            </div>
          ) : loading && tables.length === 0 ? (
            <div className="disk-empty hint" style={{ margin: 16 }}>
              {t("dbSchema.loading")}
            </div>
          ) : tables.length === 0 ? (
            <div className="disk-empty hint" style={{ margin: 16 }}>
              {t("dbSchema.empty")}
            </div>
          ) : (
            <div className="schema-split">
              <aside className="schema-left" aria-label={t("dbSchema.tablesLabel")}>
                <div className="schema-pane-head">
                  {t("dbSchema.tablesLabel")} ({tables.length})
                </div>
                <div className="schema-table-list">
                  {tables.map((tb) => {
                    const active = tb.name === selected?.name;
                    return (
                      <button
                        key={tb.name}
                        type="button"
                        className={`schema-table-btn ${active ? "active" : ""}`}
                        onClick={() => setSelectedName(tb.name)}
                      >
                        <div className="schema-table-name">{tb.name}</div>
                        <div className="schema-table-sub">
                          <span>{t(tb.titleKey)}</span>
                          <span className="schema-row-count">
                            {formatCount(tb.rowCount)} {t("dbSchema.rows")}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </aside>

              <section className="schema-right">
                {selected && (
                  <>
                    <div className="schema-detail-head">
                      <div>
                        <div className="schema-detail-title">
                          <code>{selected.name}</code>
                          <span className="disk-badge fs">{t(selected.titleKey)}</span>
                        </div>
                        {selected.descKey && <p className="schema-detail-desc">{t(selected.descKey)}</p>}
                      </div>
                      <div className="schema-detail-stats">
                        <span>
                          {t("dbSchema.rowCount")}: <b>{formatCount(selected.rowCount)}</b>
                        </span>
                        <span>
                          {t("dbSchema.colCount")}: <b>{selected.columns.length}</b>
                        </span>
                        {selected.estimatedBytes > 0 && (
                          <span>
                            {t("dbSchema.estSize")}: <b>{formatBytes(selected.estimatedBytes)}</b>
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="schema-cols-wrap">
                      <table className="schema-col-table">
                        <thead>
                          <tr>
                            <th>{t("dbSchema.colName")}</th>
                            <th>{t("dbSchema.colType")}</th>
                            <th>{t("dbSchema.colConstraint")}</th>
                            <th>{t("dbSchema.colDesc")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {selected.columns.map((col) => (
                            <tr key={col.name}>
                              <td>
                                <code className="schema-col-code">{col.name}</code>
                              </td>
                              <td>
                                <span className="schema-type-badge">{col.type}</span>
                              </td>
                              <td>
                                {col.pk && <span className="schema-pk-badge">PK</span>}
                                <span className="hint">{col.nullable ? "NULL" : "NOT NULL"}</span>
                              </td>
                              <td className="schema-col-desc">{col.descKey ? t(col.descKey) : "—"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </section>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <div className="modal-footer-summary hint">
            {dbPath || "DuckDB"}
            {dbSizeBytes !== null ? ` · ${formatBytes(dbSizeBytes)}` : ""}
          </div>
          <div className="modal-footer-actions">
            <button type="button" className="btn" onClick={onClose}>
              {t("common.close")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
