import type { CSSProperties } from "react";

/**
 * A skin is a complete token set: chrome colours (CSS variables, applied
 * inline on the app root) plus a treemap palette used whenever a block has
 * no tag colour. Tag colours themselves live on the tag definitions and
 * stay semantically stable across skins.
 */
export interface SkinDef {
  id: SkinId;
  /** i18n key: `skin.<id>` */
  nameKey: string;
  /** Small preview gradient shown in the skin picker. */
  swatch: string;
  vars: Record<string, string>;
  /** Treemap fallback palette (extension colouring, "others" bucket). */
  palette: string[];
  othersColor: string;
  /** Classic cushion shading on by default for this skin. */
  defaultCushion?: boolean;
}

export type SkinId = "midnight" | "arctic" | "moss" | "royal";

export const SKINS: SkinDef[] = [
  {
    id: "midnight",
    nameKey: "skin.midnight",
    swatch: "linear-gradient(135deg,#0e1726,#2563eb 55%,#f59e0b)",
    defaultCushion: true,
    vars: {
      "--bg": "#0b1220",
      "--bg2": "#0e1726",
      "--panel": "#111c30",
      "--panel2": "#16233c",
      "--border": "#24344f",
      "--text": "#e6edf7",
      "--muted": "#8fa3bf",
      "--accent": "#38bdf8",
      "--accent2": "#f59e0b",
      "--danger": "#fb7185",
      "--warn": "#fbbf24",
      "--ok": "#34d399",
      "--focus": "#38bdf8",
      "--shadow": "rgba(0,0,0,.45)",
    },
    palette: ["#2563eb", "#0891b2", "#059669", "#65a30d", "#d97706", "#dc2626", "#9333ea", "#db2777", "#475569"],
    othersColor: "#334155",
  },
  {
    id: "arctic",
    nameKey: "skin.arctic",
    swatch: "linear-gradient(135deg,#f8fafc,#bae6fd 55%,#fde68a)",
    vars: {
      "--bg": "#eef2f7",
      "--bg2": "#e2e8f0",
      "--panel": "#ffffff",
      "--panel2": "#f1f5f9",
      "--border": "#cbd5e1",
      "--text": "#0f172a",
      "--muted": "#64748b",
      "--accent": "#0284c7",
      "--accent2": "#d97706",
      "--danger": "#e11d48",
      "--warn": "#d97706",
      "--ok": "#059669",
      "--focus": "#0284c7",
      "--shadow": "rgba(15,23,42,.12)",
    },
    palette: ["#60a5fa", "#22d3ee", "#34d399", "#a3e635", "#fbbf24", "#f87171", "#c084fc", "#f472b6", "#94a3b8"],
    othersColor: "#cbd5e1",
  },
  {
    id: "moss",
    nameKey: "skin.moss",
    swatch: "linear-gradient(135deg,#12211a,#16a34a 55%,#eab308)",
    vars: {
      "--bg": "#0d1712",
      "--bg2": "#10201a",
      "--panel": "#14261e",
      "--panel2": "#1a3026",
      "--border": "#2a4a3a",
      "--text": "#e4f0e8",
      "--muted": "#8fb09c",
      "--accent": "#4ade80",
      "--accent2": "#eab308",
      "--danger": "#fb7185",
      "--warn": "#facc15",
      "--ok": "#4ade80",
      "--focus": "#4ade80",
      "--shadow": "rgba(0,0,0,.5)",
    },
    palette: ["#16a34a", "#059669", "#84cc16", "#eab308", "#f97316", "#14b8a6", "#65a30d", "#a3e635", "#3f6212"],
    othersColor: "#2f4a3a",
  },
  {
    id: "royal",
    nameKey: "skin.royal",
    swatch: "linear-gradient(135deg,#1e1433,#7c3aed 55%,#f472b6)",
    vars: {
      "--bg": "#150f24",
      "--bg2": "#1b1332",
      "--panel": "#221842",
      "--panel2": "#2b2052",
      "--border": "#3d2d6b",
      "--text": "#efe9ff",
      "--muted": "#a794d6",
      "--accent": "#a78bfa",
      "--accent2": "#f472b6",
      "--danger": "#fb7185",
      "--warn": "#fbbf24",
      "--ok": "#34d399",
      "--focus": "#a78bfa",
      "--shadow": "rgba(0,0,0,.5)",
    },
    palette: ["#7c3aed", "#2563eb", "#db2777", "#ea580c", "#d97706", "#059669", "#0891b2", "#9333ea", "#475569"],
    othersColor: "#41306b",
  },
];

export function getSkin(id: SkinId): SkinDef {
  return SKINS.find((s) => s.id === id) ?? SKINS[0]!;
}

export function skinCssVars(skin: SkinDef): CSSProperties {
  return skin.vars as CSSProperties;
}
