import { FsApiError, trashPath } from "../api/client";
import { formatBytes } from "../domain/format";
import type { TFunction } from "i18next";

/** Localised message for a failed file operation. */
export function fsErrorMessage(t: TFunction, err: unknown): string {
  if (err instanceof FsApiError) {
    switch (err.code) {
      case "outside-root":
        return t("fs.outsideRoot");
      case "root-protected":
        return t("fs.rootProtected");
      case "not-found":
        return t("fs.failed", { msg: "not-found" });
      case "static-unavailable":
        return t("fs.staticUnavailable");
      default:
        return t("fs.failed", { msg: err.code });
    }
  }
  return t("fs.failed", { msg: err instanceof Error ? err.message : String(err) });
}

/** Confirm-then-trash flow shared by the tree context menu and selection panel. */
export async function confirmAndTrash(t: TFunction, path: string, sizeBytes: number): Promise<"trashed" | "cancelled" | string> {
  const ok = window.confirm(t("fs.trashConfirm", { path, size: formatBytes(sizeBytes) }));
  if (!ok) return "cancelled";
  try {
    await trashPath(path);
    return "trashed";
  } catch (err) {
    return fsErrorMessage(t, err);
  }
}

export async function copyPathText(path: string): Promise<void> {
  await navigator.clipboard.writeText(path);
}
