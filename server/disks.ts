import { execFile } from "node:child_process";
import { statfs } from "node:fs/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type DriveKind = "fixed" | "removable" | "network" | "cdrom" | "ram" | "unknown";

export interface DiskInfo {
  path: string;
  name: string;
  label: string;
  fsType: string;
  driveType: DriveKind;
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
}

function mapWinDriveType(code: number | string | undefined): DriveKind {
  switch (Number(code)) {
    case 2:
      return "removable";
    case 3:
      return "fixed";
    case 4:
      return "network";
    case 5:
      return "cdrom";
    case 6:
      return "ram";
    default:
      return "unknown";
  }
}

interface RawWinDrive {
  Name?: string;
  IsReady?: boolean;
  VolumeLabel?: string;
  DriveFormat?: string;
  DriveType?: number;
  TotalSize?: number;
  AvailableFreeSpace?: number;
}

async function listWindowsDisks(): Promise<DiskInfo[]> {
  try {
    const { stdout } = await execFileAsync(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "[System.IO.DriveInfo]::GetDrives() | Select-Object Name,IsReady,VolumeLabel,DriveFormat,DriveType,TotalSize,AvailableFreeSpace | ConvertTo-Json -Compress",
      ],
      { timeout: 4000, windowsHide: true },
    );
    const trimmed = stdout.trim();
    if (trimmed) {
      const parsed = JSON.parse(trimmed) as RawWinDrive | RawWinDrive[];
      const list = Array.isArray(parsed) ? parsed : [parsed];
      const disks: DiskInfo[] = [];
      for (const d of list) {
        if (!d.IsReady || !d.Name || !d.TotalSize || d.TotalSize <= 0) continue;
        const totalBytes = Number(d.TotalSize);
        const freeBytes = Math.max(0, Number(d.AvailableFreeSpace ?? 0));
        disks.push({
          path: d.Name,
          name: d.Name.replace(/\\+$/, ""),
          label: (d.VolumeLabel ?? "").trim(),
          fsType: (d.DriveFormat ?? "").trim(),
          driveType: mapWinDriveType(d.DriveType),
          totalBytes,
          freeBytes,
          usedBytes: Math.max(0, totalBytes - freeBytes),
        });
      }
      if (disks.length > 0) return disks;
    }
  } catch {
    /* fallback to statfs probing below */
  }

  // Fallback: probe drive letters C:..Z: using Node's native statfs.
  const letters = "CDEFGHIJKLMNOPQRSTUVWXYZ";
  const probed = await Promise.all(
    Array.from(letters, async (ch): Promise<DiskInfo | null> => {
      const root = `${ch}:\\`;
      try {
        const st = await statfs(root);
        const totalBytes = Number(st.blocks) * Number(st.bsize);
        const freeBytes = Number(st.bavail) * Number(st.bsize);
        if (totalBytes <= 0) return null;
        return {
          path: root,
          name: `${ch}:`,
          label: "",
          fsType: "",
          driveType: "fixed",
          totalBytes,
          freeBytes,
          usedBytes: Math.max(0, totalBytes - freeBytes),
        };
      } catch {
        return null;
      }
    }),
  );
  return probed.filter((d): d is DiskInfo => d !== null);
}

const IGNORED_POSIX_FS = new Set(["tmpfs", "devtmpfs", "proc", "sysfs", "devpts", "cgroup", "cgroup2", "overlay", "squashfs", "autofs"]);

async function listPosixDisks(): Promise<DiskInfo[]> {
  try {
    const { stdout } = await execFileAsync("df", ["-kP"], { timeout: 3000 });
    const lines = stdout.trim().split("\n").slice(1);
    const seen = new Set<string>();
    const disks: DiskInfo[] = [];
    for (const line of lines) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 6) continue;
      const fsName = parts[0]!;
      const totalKb = Number(parts[1]);
      const availKb = Number(parts[3]);
      const mount = parts.slice(5).join(" ");
      if (!mount || seen.has(mount) || IGNORED_POSIX_FS.has(fsName)) continue;
      if (!Number.isFinite(totalKb) || totalKb <= 0) continue;
      seen.add(mount);
      const totalBytes = totalKb * 1024;
      const freeBytes = Math.max(0, (Number.isFinite(availKb) ? availKb : 0) * 1024);
      disks.push({
        path: mount,
        name: mount,
        label: fsName.startsWith("/dev/") ? fsName.slice(5) : fsName,
        fsType: "",
        driveType: mount.startsWith("/Volumes/") || mount.startsWith("/media/") ? "removable" : "fixed",
        totalBytes,
        freeBytes,
        usedBytes: Math.max(0, totalBytes - freeBytes),
      });
    }
    if (disks.length > 0) return disks;
  } catch {
    /* fallback to root statfs */
  }

  try {
    const st = await statfs("/");
    const totalBytes = Number(st.blocks) * Number(st.bsize);
    const freeBytes = Number(st.bavail) * Number(st.bsize);
    return [
      {
        path: "/",
        name: "/",
        label: "Root",
        fsType: "",
        driveType: "fixed",
        totalBytes,
        freeBytes,
        usedBytes: Math.max(0, totalBytes - freeBytes),
      },
    ];
  } catch {
    return [];
  }
}

/**
 * List available local disks/volumes with capacity and filesystem metadata.
 */
export function listDisks(): Promise<DiskInfo[]> {
  return process.platform === "win32" ? listWindowsDisks() : listPosixDisks();
}
