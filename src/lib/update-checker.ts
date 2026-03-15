import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-shell";

const CHECK_URL = "https://api.178huyou.com/index.php/api/index/clawver";
const STORAGE_KEY_LAST_CHECK = "update_last_check_time";
const STORAGE_KEY_DISMISSED_VER = "update_dismissed_version";
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours

interface UpdateInfo {
  version: string;
  downloadUrl: string;
  description?: string;
  forceUpdate?: boolean;
}

function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/, "").split(".").map(Number);
  const pb = b.replace(/^v/, "").split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const na = pa[i] || 0;
    const nb = pb[i] || 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

function shouldCheck(): boolean {
  const last = localStorage.getItem(STORAGE_KEY_LAST_CHECK);
  if (!last) return true;
  return Date.now() - Number(last) >= CHECK_INTERVAL_MS;
}

function markChecked() {
  localStorage.setItem(STORAGE_KEY_LAST_CHECK, String(Date.now()));
}

function isDismissed(version: string): boolean {
  const dismissed = localStorage.getItem(STORAGE_KEY_DISMISSED_VER);
  return dismissed === version;
}

function dismissVersion(version: string) {
  localStorage.setItem(STORAGE_KEY_DISMISSED_VER, version);
}

async function fetchLatestVersion(): Promise<UpdateInfo | null> {
  try {
    return await invoke<UpdateInfo | null>("check_app_update", { url: CHECK_URL });
  } catch {
    return null;
  }
}

function showUpdateModal(info: UpdateInfo, currentVersion: string) {
  const forced = !!info.forceUpdate;
  const overlay = document.createElement("div");
  overlay.className = "modal-overlay open";
  overlay.innerHTML = `
    <div class="modal" style="max-width:420px;padding:24px;">
      <div class="modal-header"><div class="modal-title">发现新版本</div></div>
      <div class="modal-body" style="padding:8px 0 16px;line-height:1.7;">
        ${forced ? `<div style="padding:8px 12px;margin-bottom:12px;background:var(--warn-bg);border:1px solid var(--warn-border);border-radius:6px;font-size:12px;color:var(--yellow);line-height:1.5;">此版本为强制更新，请升级后继续使用</div>` : ""}
        <div style="font-size:14px;margin-bottom:10px;">
          当前版本：<code style="background:var(--code-bg);padding:2px 8px;border-radius:4px;">v${currentVersion}</code>
        </div>
        <div style="font-size:14px;margin-bottom:10px;">
          最新版本：<code style="background:var(--code-bg);padding:2px 8px;border-radius:4px;color:var(--green);">v${info.version}</code>
        </div>
        ${info.description ? `<div style="font-size:13px;color:var(--text-dim);margin-top:8px;padding:10px 14px;background:var(--code-bg);border-radius:8px;white-space:pre-wrap;">${escapeHtml(info.description)}</div>` : ""}
      </div>
      <div class="modal-footer" style="justify-content:center;">
        ${forced ? "" : `<button class="btn btn-sm" data-role="dismiss">忽略此版本</button><button class="btn btn-sm" data-role="later">稍后提醒</button>`}
        <button class="btn btn-sm btn-blue" data-role="download">前往下载</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  const close = () => overlay.remove();

  if (!forced) {
    overlay.querySelector("[data-role=dismiss]")!.addEventListener("click", () => {
      dismissVersion(info.version);
      close();
    });
    overlay.querySelector("[data-role=later]")!.addEventListener("click", () => {
      close();
    });
  }
  overlay.querySelector("[data-role=download]")!.addEventListener("click", () => {
    open(info.downloadUrl);
    if (!forced) close();
  });
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export async function checkForUpdates() {
  if (!shouldCheck()) return;

  const [currentVersion, latest] = await Promise.all([
    getVersion(),
    fetchLatestVersion(),
  ]);

  markChecked();
  if (!latest) return;
  if (compareVersions(latest.version, currentVersion) <= 0) return;
  if (!latest.forceUpdate && isDismissed(latest.version)) return;

  showUpdateModal(latest, currentVersion);
}
