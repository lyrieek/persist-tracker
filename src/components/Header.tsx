import { useTranslation } from "react-i18next";
import { STATIC_MODE } from "../api/client";
import { setLanguage, type SupportedLang } from "../i18n";
import { useAppStore } from "../state/store";
import { SKINS, type SkinId } from "../theme/skins";

export function Header() {
  const { t, i18n } = useTranslation();
  const skin = useAppStore((s) => s.skin);
  const setSkin = useAppStore((s) => s.setSkin);
  const density = useAppStore((s) => s.density);
  const setDensity = useAppStore((s) => s.setDensity);

  return (
    <header className="header">
      <div className="brand">
        <div className="brand-mark" aria-hidden>
          <i style={{ background: "var(--accent2)", height: 10 }} />
          <i style={{ background: "var(--accent)", height: 10 }} />
          <i style={{ background: "var(--ok)", height: 12 }} />
          <i style={{ background: "var(--danger)", height: 12 }} />
        </div>
        <div>
          <h1>{t("app.title")}</h1>
          <div className="subtitle">{t("app.subtitle")}</div>
        </div>
      </div>
      <div className="spacer" />
      <span className={`mode-badge ${STATIC_MODE ? "static" : "server"}`}>{STATIC_MODE ? t("mode.static") : t("mode.server")}</span>
      <div className="skin-picker" role="group" aria-label={t("skin.label")}>
        <span className="lbl">{t("skin.label")}</span>
        {SKINS.map((s) => (
          <button
            key={s.id}
            type="button"
            className={`skin-btn ${skin === s.id ? "active" : ""}`}
            style={{ background: s.swatch }}
            title={t(s.nameKey)}
            aria-label={t(s.nameKey)}
            aria-pressed={skin === s.id}
            onClick={() => setSkin(s.id as SkinId)}
          />
        ))}
      </div>
      <div className="density-picker" role="group" aria-label={t("density.label")}>
        <span className="lbl">{t("density.label")}</span>
        <div className="seg">
          <button
            type="button"
            className={`seg-btn ${density === "compact" ? "active" : ""}`}
            aria-pressed={density === "compact"}
            onClick={() => setDensity("compact")}
          >
            {t("density.compact")}
          </button>
          <button
            type="button"
            className={`seg-btn ${density === "comfortable" ? "active" : ""}`}
            aria-pressed={density === "comfortable"}
            onClick={() => setDensity("comfortable")}
          >
            {t("density.comfortable")}
          </button>
        </div>
      </div>
      <div className="lang-picker">
        <span className="lbl">{t("lang.label")}</span>{" "}
        <select
          className="input"
          value={i18n.language.startsWith("en") ? "en-US" : "zh-CN"}
          onChange={(e) => setLanguage(e.target.value as SupportedLang)}
          aria-label={t("lang.label")}
        >
          <option value="zh-CN">中文</option>
          <option value="en-US">English</option>
        </select>
      </div>
    </header>
  );
}
