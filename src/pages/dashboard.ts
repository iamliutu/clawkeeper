import { api, gwApi, type OpenClawStatus, type EnvCheckResult, type InstallProgress } from "../lib/api";
import { renderDropdown, updateDropdownOptions, getDropdownValue, setDropdownValue } from "../lib/dropdown";
import { navigate } from "../router";
import { loadProfile, saveProfile, type ConnectionProfile } from "../lib/connection-profile";
import { getState, subscribe, refreshState, setRemoteMode } from "../lib/gateway-state";
import { el, escapeHtml } from "../lib/utils";

interface MirrorSource {
  id: string;
  name: string;
  url: string;
}

const MIRRORS: MirrorSource[] = [
  { id: "npmmirror", name: "淘宝", url: "https://registry.npmmirror.com" },
  { id: "tencent", name: "腾讯云", url: "https://mirrors.cloud.tencent.com/npm/" },
  { id: "huawei", name: "华为云", url: "https://repo.huaweicloud.com/repository/npm/" },
  { id: "official", name: "npm 官方", url: "https://registry.npmjs.org" },
];

let status: OpenClawStatus = {
  installed: false, running: false, version: null, edition: null, pid: null, port: null, uptime: null,
};
let gatewayToken: string | null = null;
let latestVersion: string | null = null;
let modelConfigured: boolean | null = null;
let unlistenInstall: (() => void) | null = null;
let statusTimer: ReturnType<typeof setInterval> | null = null;
let upgradeTimer: ReturnType<typeof setInterval> | null = null;
let unsubState: (() => void) | null = null;

type TransitionPhase = "starting" | "stopping" | "restarting" | null;
let _transition: TransitionPhase = null;
let _transitionStart = 0;
const TRANSITION_TIMEOUT = 10_000;
const TRANSITION_POLL_INTERVAL = 500;
const NORMAL_POLL_INTERVAL = 15_000;

const REMOTE_CREDS_KEY = "clawkeeper.remote.creds";
function saveRemoteCreds(host: string, port: number, token: string) {
  try { localStorage.setItem(REMOTE_CREDS_KEY, JSON.stringify({ host, port, token })); } catch {}
}
function loadRemoteCreds(): { host: string; port: number; token: string } | null {
  try {
    const raw = localStorage.getItem(REMOTE_CREDS_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

let statusLoaded = false;

let agentCache: { count: number; defaultId: string } | null = null;
let agentCacheTime = 0;



function isAgentCacheFresh(): boolean {
  return agentCache !== null && (Date.now() - agentCacheTime) < 60_000;
}
function invalidateAgentCache() { agentCache = null; agentCacheTime = 0; }

function getStatusDotClass(): string {
  if (!statusLoaded) return "gray";
  if (status.running) return "green";
  if (status.installed) return "red";
  return "gray";
}

function getStatusText(): string {
  const profile = loadProfile();
  if (!statusLoaded) return "检测中...";
  if (status.running) return profile.type === "remote" ? "已连接" : "运行中";
  if (profile.type === "remote") return "未连接";
  if (status.installed) return "未启动";
  return "未安装";
}

function getStatusColor(): string {
  const profile = loadProfile();
  if (!statusLoaded) return "var(--text-dim)";
  if (status.running) return "var(--green)";
  if (profile.type === "remote") return "var(--red)";
  if (status.installed) return "var(--red)";
  return "var(--text-dim)";
}

function getModeTag(): string {
  const profile = loadProfile();
  const isRemote = profile.type === "remote";
  const color = isRemote ? "var(--blue)" : "var(--green)";
  const bg = isRemote ? "rgba(100,160,255,0.18)" : "rgba(76,175,80,0.18)";
  const canSwitch = !status.running;
  const cursor = canSwitch ? "pointer" : "default";
  const title = canSwitch
    ? (isRemote ? "切换回本地模式" : "切换到远程模式")
    : (isRemote ? "断开连接后可切换" : "停止后可切换");
  const icon = isRemote ? "🌐" : "🖥️";
  const label = isRemote ? "远程模式" : "本地模式";
  const borderColor = isRemote ? "rgba(100,160,255,0.35)" : "rgba(76,175,80,0.35)";
  return `<button id="mode-toggle-btn" style="display:flex;align-items:center;gap:5px;padding:0 14px 0 16px;height:100%;border-radius:0 0 10px 0;background:${bg};color:${color};border:none;border-right:1px solid ${borderColor};border-bottom:1px solid ${borderColor};cursor:${cursor};font-weight:500;font-size:12px;white-space:nowrap;flex-shrink:0;" title="${title}"><span>${icon}</span><span>${label}</span></button>`;
}

function getPanelUrl(): string {
  const base = `http://localhost:${status.port || 18789}`;
  return gatewayToken ? `${base}?token=${encodeURIComponent(gatewayToken)}` : base;
}

function hasUpgrade(): boolean {
  return !!(latestVersion && status.version && latestVersion !== status.version);
}

function getActionButtons(): string {
  const profile = loadProfile();
  if (!statusLoaded) return `<span class="spinner" style="width:16px;height:16px;"></span>`;
  if (profile.type === "remote") {
    if (status.running) return `<button class="btn btn-sm" style="color:var(--red);border-color:var(--warn-border);" data-action="disconnect">断开</button>`;
    return `<button class="btn btn-sm btn-green" data-action="connect">连接</button>`;
  }
  if (status.running) {
    return `
      <button class="btn btn-sm" style="color:var(--red);border-color:var(--warn-border);" data-action="stop">停止</button>
      <button class="btn btn-sm" data-action="restart">重启</button>
    `;
  }
  if (status.installed) {
    return `
      <button class="btn btn-green btn-sm" data-action="start">启动</button>
      ${hasUpgrade() ? `<button class="btn btn-sm btn-blue" data-action="upgrade">升级</button>` : ""}
    `;
  }
  return `<button class="btn btn-sm btn-primary" data-action="install">安装</button>`;
}

function getSubText(): string {
  const profile = loadProfile();
  const version = escapeHtml(status.version || "未知");
  const latest = escapeHtml(latestVersion || "未知");
  if (!statusLoaded) return `<span style="color:var(--text-dim)">正在检测 OpenClaw 状态...</span>`;
  if (profile.type === "remote") {
    if (status.running) {
      return `版本 ${version}`;
    }
    return `不会连接，请先看文档`;
  }
  if (status.installed) {
    const base = `版本 ${version}`;
    if (hasUpgrade() && !status.running) {
      return `${base} · <span style="color:var(--accent);cursor:pointer;" data-action="upgrade">有新版本 ${latest} 可升级</span>`;
    }
    if (hasUpgrade() && status.running) {
      return `${base} · <span style="color:var(--red)">新版本 ${latest} 可用，停止后可升级</span>`;
    }
    return base;
  }
  return `<span style="color:var(--text-dim)">检测到尚未安装 OpenClaw。</span><a href="#" id="not-installed-hint" style="color:var(--red);text-decoration:none;" onmouseover="this.style.textDecoration='underline'" onmouseout="this.style.textDecoration='none'">不对？点我</a>`;
}

function buildPage(): HTMLElement {
  const page = el(`<div>
    <h1 class="page-title">仪表盘</h1>
    <p class="page-desc">OpenClaw 运行状态概览</p>

    <div class="dash-grid">
      <!-- OpenClaw Status Card -->
      <div class="card" id="status-card" style="overflow:hidden;">
        <div style="display:flex;align-items:stretch;justify-content:space-between;margin:-16px -16px 12px -16px;min-height:34px;">
          <div style="display:flex;align-items:center;gap:0;overflow:hidden;">
            ${getModeTag()}
          </div>
          <div style="display:flex;align-items:center;gap:8px;padding-right:18px;flex-shrink:0;">
            <span class="status-dot" id="status-dot"></span>
            <span id="panel-link"></span>
          </div>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <span class="card-value" id="status-value" style="margin:0;"></span>
          <div style="display:flex;gap:6px;" id="status-actions"></div>
        </div>
        <div class="card-sub" id="status-sub"></div>
      </div>

      <!-- Agent Fleet Card -->
      <div class="card" id="agent-card">
        <div class="card-header">
          <span class="card-title">虚拟员工数量</span>
        </div>
        <div class="card-value" id="agent-value" style="color:var(--text-dim)">--</div>
        <div class="card-sub" id="agent-sub">需要安装 OpenClaw 后查看</div>
      </div>
    </div>

    <!-- Model Warning -->
    <div id="model-warning" style="display:none;background:var(--warn-bg);border:1px solid var(--warn-border);border-radius:10px;padding:14px 18px;margin-bottom:16px;align-items:center;justify-content:space-between;">
      <div style="display:flex;align-items:center;gap:10px;">
        <span style="color:var(--red);font-size:18px;">⚠</span>
        <span style="font-size:14px;color:var(--red);">尚未配置大模型，Agent 无法正常工作</span>
      </div>
      <button class="btn btn-sm btn-primary" id="model-warning-btn">前往配置</button>
    </div>

    <!-- Contribute Card -->
    <div class="card">
      <div class="card-header" style="border-bottom:1px solid var(--card-border);padding-bottom:10px;margin-bottom:10px;">
        <span class="card-title">龙虾饲养员 项目说明</span>
      </div>
      <div style="font-size:14px;color:var(--text);line-height:1.6;margin-bottom:14px;">
        安装容易，养好难。龙虾很聪明，但需要你的约束，需要你的授权，他才知道怎么干活。<br />项目的目的，是让大家低成本吃到原版的大龙虾。<br />刚起步，很多地方还非常简陋，bug也应该挺多，都在改进。<br />欢迎提意见、提想法、交流。
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <a href="https://xcnfpl386d7e.feishu.cn/wiki/JiqEwxzZHiJgTmkQZybcPCVonzh" target="_blank" class="btn btn-sm btn-blue" style="text-decoration:none;">去看看</a>
      </div>
    </div>

    <!-- ENV CHECK MODAL -->
    <div class="modal-overlay" id="envcheck-modal">
      <div class="modal" style="width:500px;">
        <div class="modal-header">
          <div class="modal-title">环境预检</div>
          <div class="modal-status" id="envcheck-status">正在检测运行环境...</div>
          <div class="modal-progress"><div class="modal-progress-bar" id="envcheck-bar"></div></div>
        </div>
        <div class="modal-body">
          <ul class="env-check-list" id="envcheck-list">
            <li class="env-check-item" data-key="node">
              <span class="env-check-icon">📦</span>
              <div class="env-check-info">
                <div class="env-check-name">Node.js (>= 22)</div>
                <div class="env-check-detail" id="ec-node-detail">等待检测...</div>
              </div>
              <span class="env-check-status checking" id="ec-node-status"><span class="spinner"></span></span>
              <div id="ec-node-actions"></div>
            </li>
            <li class="env-check-item" data-key="npm">
              <span class="env-check-icon">📋</span>
              <div class="env-check-info">
                <div class="env-check-name">npm</div>
                <div class="env-check-detail" id="ec-npm-detail">等待检测...</div>
              </div>
              <span class="env-check-status checking" id="ec-npm-status" style="opacity:.4"><span class="spinner"></span></span>
              <div id="ec-npm-actions"></div>
            </li>
            <li class="env-check-item" data-key="network">
              <span class="env-check-icon">🌐</span>
              <div class="env-check-info">
                <div class="env-check-name">网络连通性</div>
                <div class="env-check-detail" id="ec-network-detail">等待检测...</div>
                <div id="ec-network-actions"></div>
              </div>
              <span class="env-check-status" id="ec-network-status" style="display:none;"></span>
            </li>
          </ul>
        </div>
        <div class="modal-footer">
          <button class="btn btn-sm" id="envcheck-cancel">取消</button>
          <button class="btn btn-sm btn-blue" id="envcheck-continue" disabled>继续安装</button>
        </div>
      </div>
    </div>

    <!-- VERSION MODAL -->
    <div class="modal-overlay" id="version-modal">
      <div class="modal" style="width:420px;">
        <div class="modal-header">
          <div class="modal-title">安装 OpenClaw</div>
        </div>
        <div class="modal-body">
          <div class="form-label">选择版本号</div>
          ${renderDropdown({ id: "version-select", className: "cdd-full", options: [
            { value: "latest", label: "latest (最新版)" }
          ] })}
          <div id="version-hint" style="font-size:12px;color:var(--blue);margin-top:8px;"></div>
        </div>
        <div class="modal-footer">
          <button class="btn btn-sm" id="version-cancel">取消</button>
          <button class="btn btn-sm btn-blue" id="version-install">安装</button>
        </div>
      </div>
    </div>

    <!-- TOKEN CONNECT MODAL -->
    <div class="modal-overlay" id="token-modal">
      <div class="modal" style="width:460px;">
        <div class="modal-header"><div class="modal-title">手动连接 OpenClaw</div></div>
        <div class="modal-body">
          <div style="font-size:13px;color:var(--text-dim);margin-bottom:14px;line-height:1.6;">WSL 和 Docker 容器内安装的 OpenClaw 无法被自动识别到，但输入 Token 仍然可以管理。</div>
          <div style="display:flex;gap:10px;margin-bottom:12px;">
            <div style="flex:1;">
              <label style="font-size:13px;color:var(--text-dim);display:block;margin-bottom:4px;">IP 地址</label>
              <input id="token-host-input" type="text" value="127.0.0.1" placeholder="127.0.0.1"
                style="width:100%;padding:8px 12px;border:1px solid var(--card-border);border-radius:6px;background:var(--code-bg);color:var(--text);font-size:14px;outline:none;font-family:monospace;">
            </div>
            <div style="width:110px;">
              <label style="font-size:13px;color:var(--text-dim);display:block;margin-bottom:4px;">端口</label>
              <input id="token-port-input" type="text" value="18789" placeholder="18789"
                style="width:100%;padding:8px 12px;border:1px solid var(--card-border);border-radius:6px;background:var(--code-bg);color:var(--text);font-size:14px;outline:none;font-family:monospace;">
            </div>
          </div>
          <div style="margin-bottom:12px;">
            <label style="font-size:13px;color:var(--text-dim);display:block;margin-bottom:4px;">Gateway Token</label>
            <input id="token-input" type="text" placeholder="请输入 Gateway Token"
              style="width:100%;padding:8px 12px;border:1px solid var(--card-border);border-radius:6px;background:var(--code-bg);color:var(--text);font-size:14px;outline:none;font-family:monospace;">
            <div style="font-size:12px;color:var(--text-dim);margin-top:4px;">在 OpenClaw 面板或配置文件中查看 Token</div>
          </div>
          <div id="token-error" style="display:none;font-size:12px;color:var(--red);margin-top:8px;"></div>
        </div>
        <div class="modal-footer">
          <button class="btn btn-sm" id="token-cancel">取消</button>
          <button class="btn btn-sm btn-blue" id="token-connect">连接</button>
        </div>
      </div>
    </div>

    <!-- INSTALL PROGRESS MODAL -->
    <div class="modal-overlay" id="install-modal">
      <div class="modal">
        <div class="modal-header">
          <div class="modal-title" id="install-title">安装 OpenClaw</div>
          <div class="modal-status" id="install-status">正在安装...</div>
          <div class="modal-progress"><div class="modal-progress-bar" id="install-bar"></div></div>
        </div>
        <div class="modal-log" id="install-log"></div>
        <div class="modal-footer">
          <button class="btn btn-sm" id="install-close" disabled>关闭</button>
        </div>
      </div>
    </div>
  </div>`);

  bindEvents(page);
  return page;
}

function bindEvents(page: HTMLElement) {
  // Model warning → navigate to settings
  page.querySelector("#model-warning-btn")?.addEventListener("click", () => navigate("/settings"));

  // Mode toggle badge
  page.querySelector("#mode-toggle-btn")?.addEventListener("click", () => {
    if (status.running) return;
    const profile = loadProfile();
    if (profile.type === "remote") {
      handleDisconnect(page);
    } else {
      saveProfile({ type: "remote", token: null, port: 18789, host: "127.0.0.1" });
      setRemoteMode(true);
      updateStatusUI(page);
    }
  });

  // Status card actions (delegated)
  page.querySelector("#status-actions")?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest("[data-action]") as HTMLElement | null;
    const pageInDOM = document.body.contains(page);
    console.log(`[dashboard] status-actions click: target=${(e.target as HTMLElement).tagName}.${(e.target as HTMLElement).className?.split?.(' ')?.[0] || ''}, btn=${btn?.dataset.action || 'null'}, transition=${_transition}, pageInDOM=${pageInDOM}`);
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === "install") openEnvCheckModal(page);
    else if (action === "start") handleStart(page);
    else if (action === "stop") handleStop(page);
    else if (action === "restart") handleRestart(page);
    else if (action === "upgrade") handleUpgrade(page);
    else if (action === "disconnect") handleDisconnect(page);
    else if (action === "connect") handleConnect(page);
  });

  // Upgrade link in sub text
  page.querySelector("#status-sub")?.addEventListener("click", (e) => {
    const target = (e.target as HTMLElement).closest("[data-action='upgrade']");
    if (target) { e.preventDefault(); handleUpgrade(page); }
  });

  // Env check modal
  page.querySelector("#envcheck-cancel")?.addEventListener("click", () => closeModal(page, "envcheck-modal"));
  page.querySelector("#envcheck-continue")?.addEventListener("click", () => {
    closeModal(page, "envcheck-modal");
    openVersionModal(page);
  });
  page.querySelector("#envcheck-list")?.addEventListener("click", (e) => {
    const button = (e.target as HTMLElement).closest("[data-env-action]") as HTMLElement | null;
    if (!button) return;

    const action = button.dataset.envAction;
    if (action === "retry-network") {
      void openEnvCheckModal(page);
      return;
    }

    if (action === "install-node") {
      const detail = page.querySelector("#ec-node-detail") as HTMLElement | null;
      if (detail) detail.textContent = "暂未接入自动安装，请先安装 Node.js 22 或更高版本后重新检测。";
      return;
    }

    if (action === "upgrade-node") {
      const detail = page.querySelector("#ec-node-detail") as HTMLElement | null;
      if (detail) detail.textContent = "暂未接入自动升级，请先升级到 Node.js 22 或更高版本后重新检测。";
    }
  });

  // Version modal
  page.querySelector("#version-cancel")?.addEventListener("click", () => closeModal(page, "version-modal"));
  page.querySelector("#version-install")?.addEventListener("click", () => handleInstall(page));

  // Install modal
  page.querySelector("#install-close")?.addEventListener("click", () => closeModal(page, "install-modal"));

  // "不对？点我" link in sub text (delegated since sub text is dynamic)
  page.querySelector("#status-sub")?.addEventListener("click", (e) => {
    const hint = (e.target as HTMLElement).closest("#not-installed-hint");
    if (hint) {
      e.preventDefault();
      const p = loadProfile();
      (page.querySelector("#token-input") as HTMLInputElement).value = p.token || "";
      (page.querySelector("#token-port-input") as HTMLInputElement).value = String(p.port || 18789);
      (page.querySelector("#token-error") as HTMLElement).style.display = "none";
      openModal(page, "token-modal");
    }
  });

  // Token modal
  page.querySelector("#token-cancel")?.addEventListener("click", () => closeModal(page, "token-modal"));
  page.querySelector("#token-connect")?.addEventListener("click", () => handleTokenConnect(page));


}

function closeModal(page: HTMLElement, id: string) {
  page.querySelector(`#${id}`)?.classList.remove("open");
}

function openModal(page: HTMLElement, id: string) {
  page.querySelector(`#${id}`)?.classList.add("open");
}

// ===== ENV CHECK =====
const CRITICAL_ENV_CHECK_KEYS = ["node", "npm", "network"] as const;

function renderEnvActionButton(label: string, action: string, variant: "default" | "primary" = "default"): string {
  const className = variant === "primary" ? "btn btn-sm btn-blue" : "btn btn-sm";
  return `<button type="button" class="${className}" data-env-action="${escapeHtml(action)}">${escapeHtml(label)}</button>`;
}

function applyNodeEnvGuidance(detailSpan: HTMLElement, actionsDiv: HTMLElement, result: EnvCheckResult) {
  if (result.version) {
    detailSpan.textContent = `检测到 ${result.version}，版本过低，请升级到 Node.js 22 或更高版本。`;
    actionsDiv.innerHTML = renderEnvActionButton("一键升级", "upgrade-node", "primary");
    return;
  }

  detailSpan.textContent = "需要安装运行环境，点击下方按钮一键安装。";
  actionsDiv.innerHTML = renderEnvActionButton("一键安装", "install-node", "primary");
}

function applyNetworkFailureGuidance(detailSpan: HTMLElement, actionsDiv: HTMLElement) {
  detailSpan.style.display = "";
  detailSpan.textContent = "网络连接失败，请检查网络后重试";
  actionsDiv.innerHTML = renderEnvActionButton("重新检测", "retry-network");
}

async function openEnvCheckModal(page: HTMLElement) {
  openModal(page, "envcheck-modal");
  const results: Record<string, boolean> = {};
  const preChecks = [
    { key: "node", fn: () => api.checkNode() },
    { key: "npm", fn: () => api.checkNpm() },
  ];
  const totalSteps = preChecks.length + 1;

  const bar = page.querySelector("#envcheck-bar") as HTMLElement;
  const statusEl = page.querySelector("#envcheck-status") as HTMLElement;
  const continueBtn = page.querySelector("#envcheck-continue") as HTMLButtonElement;
  bar.style.width = "0%";
  bar.classList.remove("done");
  statusEl.textContent = "正在检测运行环境...";
  statusEl.className = "modal-status";
  continueBtn.disabled = true;

  // Reset network UI
  const netStatus = page.querySelector("#ec-network-status") as HTMLElement;
  const netDetail = page.querySelector("#ec-network-detail") as HTMLElement;
  const netActions = page.querySelector("#ec-network-actions") as HTMLElement;
  netStatus.style.display = "none";
  netDetail.style.display = "";
  netDetail.textContent = "等待检测...";
  netActions.innerHTML = "";

  for (let i = 0; i < preChecks.length; i++) {
    const { key, fn } = preChecks[i];
    const statusSpan = page.querySelector(`#ec-${key}-status`) as HTMLElement;
    const detailSpan = page.querySelector(`#ec-${key}-detail`) as HTMLElement;
    const actionsDiv = page.querySelector(`#ec-${key}-actions`) as HTMLElement;

    statusSpan.style.opacity = "1";
    statusSpan.className = "env-check-status checking";
    statusSpan.innerHTML = `<span class="spinner"></span>`;
    detailSpan.textContent = "检测中...";
    actionsDiv.innerHTML = "";
    bar.style.width = `${((i + 0.5) / totalSteps) * 100}%`;

    let result: EnvCheckResult;
    try {
      result = await fn();
    } catch (e) {
      result = { ok: false, version: null, detail: String(e) };
    }

    results[key] = result.ok;
    detailSpan.textContent = result.detail;
    if (key === "node" && !result.ok) {
      applyNodeEnvGuidance(detailSpan, actionsDiv, result);
    }
    if (result.ok) {
      statusSpan.className = "env-check-status pass";
      statusSpan.textContent = "通过";
    } else {
      statusSpan.className = "env-check-status fail";
      statusSpan.textContent = "未通过";
    }
    bar.style.width = `${((i + 1) / totalSteps) * 100}%`;
  }

  // Network step: test all mirrors in parallel
  await runNetworkCheck(page, results, totalSteps);
}

function updateEnvCheckFinish(page: HTMLElement, results: Record<string, boolean>, total: number) {
  const bar = page.querySelector("#envcheck-bar") as HTMLElement;
  const statusEl = page.querySelector("#envcheck-status") as HTMLElement;
  const continueBtn = page.querySelector("#envcheck-continue") as HTMLButtonElement;
  const criticalChecksPassed = CRITICAL_ENV_CHECK_KEYS.every((key) => results[key] === true);
  const hasAllCriticalResults = CRITICAL_ENV_CHECK_KEYS.every((key) => Object.prototype.hasOwnProperty.call(results, key));
  const canContinue = criticalChecksPassed && hasAllCriticalResults;

  if (canContinue) {
    bar.classList.add("done");
    statusEl.textContent = "环境检测通过";
    statusEl.className = "modal-status done";
    continueBtn.disabled = false;
  } else {
    statusEl.textContent = "部分依赖缺失，请先解决";
    statusEl.className = "modal-status error";
    continueBtn.disabled = true;
  }
}

let selectedMirrorId: string | null = null;
const mirrorLatencies: Record<string, number> = {};

async function runNetworkCheck(page: HTMLElement, results: Record<string, boolean>, totalSteps: number) {
  const detailSpan = page.querySelector("#ec-network-detail") as HTMLElement;
  const actionsDiv = page.querySelector("#ec-network-actions") as HTMLElement;
  const bar = page.querySelector("#envcheck-bar") as HTMLElement;

  detailSpan.textContent = "测速中...";
  bar.style.width = `${((totalSteps - 0.5) / totalSteps) * 100}%`;

  // Render inline mirror list
  actionsDiv.innerHTML = `<div id="ec-mirror-list" style="margin-top:8px;display:grid;grid-template-columns:1fr 1fr;gap:6px;">
    ${MIRRORS.map(m => `
      <div class="mirror-item testing" data-mirror="${m.id}" style="display:flex;align-items:center;gap:6px;padding:6px 10px;border:1px solid var(--card-border);border-radius:6px;cursor:pointer;font-size:13px;">
        <span class="mirror-radio" style="flex-shrink:0;"></span>
        <span class="mirror-name" style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(m.name)}</span>
        <span class="mirror-latency testing" id="ec-mlat-${m.id}" style="flex-shrink:0;font-size:12px;"><span class="spinner" style="width:12px;height:12px;"></span></span>
      </div>`).join("")}
  </div>`;

  selectedMirrorId = null;

  // Test all mirrors in parallel
  const promises = MIRRORS.map(async (m) => {
    const latEl = page.querySelector(`#ec-mlat-${m.id}`) as HTMLElement;
    const itemEl = actionsDiv.querySelector(`[data-mirror="${m.id}"]`) as HTMLElement;
    try {
      const ms = await api.testMirrorLatency(m.url);
      mirrorLatencies[m.id] = ms;
      const cls = ms < 50 ? "fast" : ms < 100 ? "medium" : "slow";
      latEl.className = `mirror-latency ${cls}`;
      latEl.textContent = `${ms}ms`;
    } catch {
      mirrorLatencies[m.id] = 9999;
      latEl.className = "mirror-latency slow";
      latEl.textContent = "超时";
    }
    itemEl.classList.remove("testing");
  });

  await Promise.all(promises);

  // Auto-select fastest reachable
  const reachable = MIRRORS.filter(m => (mirrorLatencies[m.id] || 9999) < 9999);
  if (reachable.length > 0) {
    const fastest = reachable.reduce((best, cur) =>
      (mirrorLatencies[cur.id] || 9999) < (mirrorLatencies[best.id] || 9999) ? cur : best
    );
    selectEnvMirror(page, fastest.id, results, totalSteps);
    const nameEl = actionsDiv.querySelector(`[data-mirror="${fastest.id}"] .mirror-name`);
    if (nameEl && !nameEl.querySelector(".mirror-badge")) {
      nameEl.innerHTML += `<span class="mirror-badge">推荐</span>`;
    }
    detailSpan.style.display = "none";
    results["network"] = true;
  } else {
    results["network"] = false;
    applyNetworkFailureGuidance(detailSpan, actionsDiv);
  }

  // Allow user to click to change selection
  actionsDiv.querySelector("#ec-mirror-list")?.addEventListener("click", (e) => {
    const item = (e.target as HTMLElement).closest(".mirror-item") as HTMLElement | null;
    if (!item || item.classList.contains("testing")) return;
    const id = item.dataset.mirror!;
    if ((mirrorLatencies[id] || 9999) >= 9999) return;
    selectEnvMirror(page, id, results, totalSteps);
  });

  bar.style.width = "100%";
  updateEnvCheckFinish(page, results, totalSteps);
}

function selectEnvMirror(page: HTMLElement, id: string, results: Record<string, boolean>, _total: number) {
  selectedMirrorId = id;
  const actionsDiv = page.querySelector("#ec-network-actions") as HTMLElement;
  actionsDiv.querySelectorAll(".mirror-item").forEach((el) => {
    (el as HTMLElement).classList.toggle("selected", (el as HTMLElement).dataset.mirror === id);
  });
  // Apply the selected registry
  const mirror = MIRRORS.find(m => m.id === id)!;
  api.setNpmRegistry(mirror.url).catch(() => {});
}

// ===== VERSION SELECT =====
function openVersionModal(page: HTMLElement) {
  openModal(page, "version-modal");
  loadVersions(page);
}

async function loadVersions(page: HTMLElement) {
  const pkgName = "openclaw";

  updateDropdownOptions("version-select", [{ value: "latest", label: "加载中..." }]);

  try {
    const versions = await api.fetchPackageVersions(pkgName);
    const opts = versions.map((v: string, i: number) => ({ value: v, label: `${v}${i === 0 ? " (最新)" : ""}` }));
    updateDropdownOptions("version-select", opts, opts[0]?.value);
  } catch {
    updateDropdownOptions("version-select", [{ value: "latest", label: "latest (最新版)" }]);
  }
}

function filterInstallLine(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  const normalized = trimmed.toLowerCase();
  if (normalized.includes("npm warn")) return null;
  if (/added\s+\d+\s+packages?/i.test(trimmed)) return "安装完成 ✓";
  if (trimmed === "✅ 安装完成" || trimmed === "安装完成") return "安装完成 ✓";
  if (normalized.includes("eacces") || normalized.includes("permission denied")) {
    return "权限不足，请以管理员身份运行";
  }
  if (normalized.includes("etimeout") || normalized.includes("timed out")) {
    return "下载超时，请检查网络或更换镜像源";
  }
  if (normalized.includes("e404")) {
    return "未找到安装包，请检查镜像源是否正确";
  }
  if (normalized.includes("npm err!") || normalized.includes("npm error")) {
    return "安装过程出错，请重试或联系支持";
  }

  return trimmed;
}

function translateInstallError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "").trim();
  const translated = filterInstallLine(raw);
  if (translated) return translated;
  if (/[\u4e00-\u9fff]/.test(raw)) return raw;
  return "安装过程出错，请重试或联系支持";
}

// ===== INSTALL =====
async function handleInstall(page: HTMLElement) {
  closeModal(page, "version-modal");
  const version = getDropdownValue("version-select") || "latest";
  const pkgName = "openclaw";

  openModal(page, "install-modal");
  const titleEl = page.querySelector("#install-title") as HTMLElement;
  const statusEl = page.querySelector("#install-status") as HTMLElement;
  const barEl = page.querySelector("#install-bar") as HTMLElement;
  const logEl = page.querySelector("#install-log") as HTMLElement;
  const closeBtn = page.querySelector("#install-close") as HTMLButtonElement;

  titleEl.textContent = `安装 ${pkgName}@${version}`;
  statusEl.textContent = "正在安装...";
  statusEl.className = "modal-status";
  barEl.style.width = "0%";
  barEl.classList.remove("done");
  logEl.textContent = "";
  closeBtn.disabled = true;

  unlistenInstall?.();
  const unlisten = await api.onInstallProgress((p: InstallProgress) => {
    const filteredLine = filterInstallLine(p.line);
    if (filteredLine) {
      logEl.textContent += filteredLine + "\n";
      logEl.scrollTop = logEl.scrollHeight;
    }
    barEl.style.width = `${p.progress}%`;
    if (p.done) {
      barEl.style.width = "100%";
      if (p.success) {
        barEl.classList.add("done");
        statusEl.textContent = "安装完成";
        statusEl.className = "modal-status done";
      } else {
        statusEl.textContent = "安装失败";
        statusEl.className = "modal-status error";
      }
      closeBtn.disabled = false;
      refreshStatus(page);
    }
  });
  unlistenInstall = unlisten;

  try {
    const success = await api.installPackage(pkgName, version);
    if (closeBtn.disabled) {
      barEl.style.width = "100%";
      if (success) {
        barEl.classList.add("done");
        statusEl.textContent = "安装完成";
        statusEl.className = "modal-status done";
      } else {
        statusEl.textContent = "安装失败";
        statusEl.className = "modal-status error";
      }
      closeBtn.disabled = false;
      await refreshStatus(page);
    }
  } catch (e) {
    const errorMessage = translateInstallError(e);
    statusEl.innerHTML = escapeHtml(`安装出错：${errorMessage}`);
    statusEl.className = "modal-status error";
    closeBtn.disabled = false;
  }
}

// ===== GATEWAY ACTIONS =====
function showLoading(page: HTMLElement, text: string) {
  const actions = page.querySelector("#status-actions") as HTMLElement;
  const value = page.querySelector("#status-value") as HTMLElement;
  const dot = page.querySelector("#status-dot") as HTMLElement;
  const pageInDOM = document.body.contains(page);
  console.log(`[dashboard] showLoading: text="${text}", actionsFound=${!!actions}, valueFound=${!!value}, dotFound=${!!dot}, pageInDOM=${pageInDOM}`);
  if (actions) actions.innerHTML = `<button class="btn btn-sm" disabled><span class="spinner"></span> ${escapeHtml(text)}</button>`;
  if (value) { value.textContent = text; value.style.color = "var(--yellow)"; }
  if (dot) { dot.className = "status-dot yellow"; }
}

async function withMinDelay<T>(promise: Promise<T>, ms = 1000): Promise<T> {
  const [result] = await Promise.all([promise, new Promise(r => setTimeout(r, ms))]);
  return result;
}

async function reconnectGatewayWs() {
  try {
    const gwInfo = await api.getGatewayInfo();
    const port = gwInfo.port || 18789;
    gwApi.connect(`ws://127.0.0.1:${port}`, gwInfo.token || undefined);
    gwApi.enterFastReconnect();
  } catch { /* ignore */ }
}

function enterTransition(phase: NonNullable<TransitionPhase>, page: HTMLElement) {
  const oldTransition = _transition;
  _transition = phase;
  _transitionStart = Date.now();
  if (phase === "stopping") invalidateAgentCache();

  const label = phase === "starting" ? "启动中..." : phase === "stopping" ? "停止中..." : "重启中...";
  console.log(`[dashboard] enterTransition: ${oldTransition} -> ${phase}, calling showLoading`);
  showLoading(page, label);

  // Switch timer to fast polling
  if (statusTimer) clearInterval(statusTimer);
  statusTimer = setInterval(() => refreshStatus(page), TRANSITION_POLL_INTERVAL);
}

let _wsReconnectTriggered = false;

function checkTransitionDone() {
  if (!_transition) return;
  const elapsed = Date.now() - _transitionStart;
  const wasTransition = _transition;
  if (_transition === "stopping") {
    if (!status.running || elapsed >= TRANSITION_TIMEOUT) {
      _transition = null;
      _wsReconnectTriggered = false;
      console.log(`[dashboard] checkTransitionDone: ${wasTransition} -> null (running=${status.running}, elapsed=${elapsed}ms, timeout=${elapsed >= TRANSITION_TIMEOUT})`);
    } else {
      console.log(`[dashboard] checkTransitionDone: ${wasTransition} still active (running=${status.running}, elapsed=${elapsed}ms)`);
    }
  } else {
    // starting / restarting: 等进程启动 + WS 连接成功
    if (status.running && !_wsReconnectTriggered) {
      _wsReconnectTriggered = true;
      console.log(`[dashboard] checkTransitionDone: process running, triggering WS reconnect`);
      reconnectGatewayWs();
    }
    if ((status.running && getState().connected) || elapsed >= TRANSITION_TIMEOUT) {
      _transition = null;
      _wsReconnectTriggered = false;
      console.log(`[dashboard] checkTransitionDone: ${wasTransition} -> null (running=${status.running}, connected=${getState().connected}, elapsed=${elapsed}ms, timeout=${elapsed >= TRANSITION_TIMEOUT})`);
    } else {
      console.log(`[dashboard] checkTransitionDone: ${wasTransition} still active (running=${status.running}, connected=${getState().connected}, elapsed=${elapsed}ms)`);
    }
  }
}

function resetTimerToNormal(page: HTMLElement) {
  if (statusTimer) clearInterval(statusTimer);
  statusTimer = setInterval(() => refreshStatus(page), NORMAL_POLL_INTERVAL);
}

async function handleStart(page: HTMLElement) {
  console.log(`[dashboard] handleStart called, current transition=${_transition}, running=${status.running}`);
  enterTransition("starting", page);
  try {
    await api.startGateway();
    console.log(`[dashboard] handleStart: api.startGateway() resolved`);
  } catch (e) {
    console.error("启动失败:", e);
  }
}

async function handleStop(page: HTMLElement) {
  console.log(`[dashboard] handleStop called, current transition=${_transition}, running=${status.running}`);
  enterTransition("stopping", page);
  try {
    await api.stopGateway();
    console.log(`[dashboard] handleStop: api.stopGateway() resolved`);
  } catch (e) {
    console.error("停止失败:", e);
  }
  gwApi.disconnect();
}

async function handleRestart(page: HTMLElement) {
  console.log(`[dashboard] handleRestart called, current transition=${_transition}, running=${status.running}`);
  enterTransition("restarting", page);
  try {
    await api.restartGateway();
    console.log(`[dashboard] handleRestart: api.restartGateway() resolved`);
  } catch (e) {
    console.error("重启失败:", e);
  }
}

function showInlineRemoteForm(page: HTMLElement) {
  const card = page.querySelector("#status-card") as HTMLElement;
  const existing = card.querySelector("#inline-remote-form");
  if (existing) { existing.remove(); return; }
  const savedCreds = loadRemoteCreds();
  const savedHost = escapeHtml(savedCreds?.host || "127.0.0.1");
  const savedPort = savedCreds?.port || 18789;
  const savedToken = escapeHtml(savedCreds?.token || "");
  const form = el(`<div id="inline-remote-form" style="margin-top:12px;padding-top:12px;border-top:1px solid var(--card-border);">
    <div style="display:flex;gap:8px;align-items:center;">
      <input id="inline-host" type="text" value="${savedHost}" placeholder="IP"
        style="width:110px;padding:5px 8px;border:1px solid var(--card-border);border-radius:4px;background:var(--code-bg);color:var(--text);font-size:12px;font-family:monospace;outline:none;">
      <input id="inline-port" type="text" value="${savedPort}" placeholder="端口"
        style="width:64px;padding:5px 8px;border:1px solid var(--card-border);border-radius:4px;background:var(--code-bg);color:var(--text);font-size:12px;font-family:monospace;outline:none;">
      <input id="inline-token" type="text" value="${savedToken}" placeholder="Gateway Token"
        style="flex:1;padding:5px 8px;border:1px solid var(--card-border);border-radius:4px;background:var(--code-bg);color:var(--text);font-size:12px;font-family:monospace;outline:none;">
      <button class="btn btn-sm btn-blue" id="inline-connect-btn">连接</button>
      <button class="btn btn-sm" id="inline-cancel-btn">✕</button>
    </div>
    <div id="inline-error" style="display:none;font-size:12px;color:var(--red);margin-top:4px;"></div>
  </div>`);
  card.appendChild(form);
  (form.querySelector("#inline-token") as HTMLInputElement).focus();
  form.querySelector("#inline-cancel-btn")?.addEventListener("click", () => form.remove());
  form.querySelector("#inline-connect-btn")?.addEventListener("click", async () => {
    const token = (form.querySelector("#inline-token") as HTMLInputElement).value.trim();
    const port = parseInt((form.querySelector("#inline-port") as HTMLInputElement).value.trim()) || 18789;
    const host = (form.querySelector("#inline-host") as HTMLInputElement).value.trim() || "127.0.0.1";
    const errEl = form.querySelector("#inline-error") as HTMLElement;
    if (!token) { errEl.textContent = "请输入 Token"; errEl.style.display = "block"; return; }
    errEl.style.display = "none";
    const btn = form.querySelector("#inline-connect-btn") as HTMLButtonElement;
    btn.disabled = true; btn.textContent = "连接中...";
    gatewayToken = token;
    gwApi.connect(`ws://${host}:${port}`, token);
    const connected = await gwApi.waitReady(5000);
    if (connected) {
      saveProfile({ type: "remote", token, port, host });
      saveRemoteCreds(host, port, token);
      setRemoteMode(true);
      rpcEverConnected = true;
      form.remove();
      await refreshStatus(page);
    } else {
      gwApi.disconnect();
      errEl.textContent = "连接失败，请检查 IP、端口和 Token";
      errEl.style.display = "block";
      btn.disabled = false; btn.textContent = "连接";
    }
  });
}

async function handleQuickRemoteConnect(page: HTMLElement, host: string, port: number, token: string) {
  showLoading(page, "连接中...");
  gatewayToken = token;
  gwApi.connect(`ws://${host}:${port}`, token);
  const connected = await gwApi.waitReady(5000);
  if (connected) {
    saveProfile({ type: "remote", token, port, host });
    setRemoteMode(true);
    rpcEverConnected = true;
  } else {
    gwApi.disconnect();
    statusLoaded = true;
    status.running = false;
  }
  await refreshStatus(page);
}

async function handleDisconnect(page: HTMLElement) {
  _transition = "stopping";
  gwApi.disconnect();
  saveProfile({ type: "local", token: null, port: 18789, host: "127.0.0.1" });
  setRemoteMode(false);
  rpcEverConnected = false;
  invalidateAgentCache();
  _transition = null;
  await refreshStatus(page);
}

function handleConnect(page: HTMLElement) {
  const creds = loadRemoteCreds();
  const profile = loadProfile();
  (page.querySelector("#token-host-input") as HTMLInputElement).value = creds?.host || profile.host || "127.0.0.1";
  (page.querySelector("#token-port-input") as HTMLInputElement).value = String(creds?.port || profile.port || 18789);
  (page.querySelector("#token-input") as HTMLInputElement).value = creds?.token || profile.token || "";
  (page.querySelector("#token-error") as HTMLElement).style.display = "none";
  openModal(page, "token-modal");
}

async function handleTokenConnect(page: HTMLElement) {
  const tokenInput = page.querySelector("#token-input") as HTMLInputElement;
  const portInput = page.querySelector("#token-port-input") as HTMLInputElement;
  const hostInput = page.querySelector("#token-host-input") as HTMLInputElement;
  const errorEl = page.querySelector("#token-error") as HTMLElement;
  const token = tokenInput.value.trim();
  const port = parseInt(portInput.value.trim(), 10) || 18789;
  const host = hostInput.value.trim() || "127.0.0.1";
  if (!token) { errorEl.textContent = "请输入 Token"; errorEl.style.display = "block"; return; }
  errorEl.style.display = "none";
  closeModal(page, "token-modal");
  showLoading(page, "连接中...");
  gatewayToken = token;
  gwApi.connect(`ws://${host}:${port}`, token);
  const connected = await gwApi.waitReady(5000);
  if (connected) {
    saveProfile({ type: "remote", token, port, host });
    saveRemoteCreds(host, port, token);
    setRemoteMode(true);
    rpcEverConnected = true;
    await refreshStatus(page);
  } else {
    gwApi.disconnect();
    statusLoaded = true;
    status.installed = false;
    status.running = false;
    updateStatusUI(page);
  }
}

async function handleUpgrade(page: HTMLElement) {
  if (!latestVersion) return;
  // Pre-fill the version modal with the latest version and open install flow
  openVersionModal(page);
  // Wait for modal to render, then select the latest version
  setTimeout(() => {
    if (latestVersion) setDropdownValue("version-select", latestVersion);
  }, 500);
}

function updateStatusUI(page: HTMLElement) {
  console.log(`[dashboard] updateStatusUI called: transition=${_transition}, running=${status.running}, installed=${status.installed}, caller=${new Error().stack?.split('\n')[2]?.trim()}`);
  if (_transition) {
    console.warn(`[dashboard] ⚠ updateStatusUI called WHILE transition=${_transition} is active! This may overwrite transition UI.`);
  }
  const modeBtn = page.querySelector("#mode-toggle-btn") as HTMLElement | null;
  if (modeBtn) {
    const isRemote = loadProfile().type === "remote";
    const canSwitch = !status.running;
    const icon = isRemote ? "🌐" : "🖥️";
    const label = isRemote ? "远程模式" : "本地模式";
    modeBtn.innerHTML = `<span>${icon}</span><span>${label}</span>`;
    modeBtn.style.color = isRemote ? "var(--blue)" : "var(--green)";
    modeBtn.style.background = isRemote ? "rgba(100,160,255,0.18)" : "rgba(76,175,80,0.18)";
    modeBtn.style.borderRightColor = isRemote ? "rgba(100,160,255,0.35)" : "rgba(76,175,80,0.35)";
    modeBtn.style.borderBottomColor = isRemote ? "rgba(100,160,255,0.35)" : "rgba(76,175,80,0.35)";
    modeBtn.style.cursor = canSwitch ? "pointer" : "default";
    modeBtn.title = canSwitch
      ? (isRemote ? "切换回本地模式" : "切换到远程模式")
      : (isRemote ? "断开连接后可切换" : "停止后可切换");
  }

  const dot = page.querySelector("#status-dot") as HTMLElement;
  const value = page.querySelector("#status-value") as HTMLElement;
  const actions = page.querySelector("#status-actions") as HTMLElement;
  const sub = page.querySelector("#status-sub") as HTMLElement;

  if (dot) dot.className = `status-dot ${getStatusDotClass()}`;
  if (value) {
    value.textContent = getStatusText();
    value.style.color = getStatusColor();
  }
  if (actions) actions.innerHTML = getActionButtons();
  if (sub) sub.innerHTML = getSubText();

  const panelLink = page.querySelector("#panel-link") as HTMLElement;
  if (panelLink) {
    panelLink.innerHTML = status.running
      ? `<a href="${escapeHtml(getPanelUrl())}" target="_blank" style="color:var(--blue);font-size:13px;text-decoration:none;">进入面板</a>`
      : "";
  }

  const modelWarn = page.querySelector("#model-warning") as HTMLElement;
  if (modelWarn) {
    modelWarn.style.display = (status.installed && modelConfigured === false) ? "flex" : "none";
  }

  // Agent card
  const agentValue = page.querySelector("#agent-value") as HTMLElement;
  const agentSub = page.querySelector("#agent-sub") as HTMLElement;
  if (agentValue && agentSub) {
    if (status.installed) {
      if (isAgentCacheFresh()) {
        agentValue.textContent = `${agentCache!.count}`;
        agentValue.style.color = "var(--text)";
        agentSub.textContent = `默认: ${agentCache!.defaultId}`;
      } else {
        gwApi.agentsList()
          .then(r => {
            agentCache = { count: r.agents.length, defaultId: r.defaultId };
            agentCacheTime = Date.now();
            agentValue.textContent = `${r.agents.length}`;
            agentValue.style.color = "var(--text)";
            agentSub.textContent = `默认: ${r.defaultId}`;
          })
          .catch(() => {
            invalidateAgentCache();
            agentValue.textContent = "-";
            agentValue.style.color = "var(--text-dim)";
            agentSub.textContent = "等待 Gateway 连接...";
          });
      }
    } else {
      agentValue.textContent = "--";
      agentValue.style.color = "var(--text-dim)";
      agentSub.textContent = "需要连接 OpenClaw 后查看";
    }
  }
}

let rpcEverConnected = false;
function syncFromGlobal() {
  const s = getState();
  status = s.status;
  if (s.gwInfo.token) gatewayToken = s.gwInfo.token;
  if (s.connected) rpcEverConnected = true;

  const config = s.config;
  if (config && Object.keys(config).length) {
    const providers = (config as Record<string, unknown>).models as Record<string, unknown> | undefined;
    const provMap = providers?.providers as Record<string, unknown> | undefined;
    const hasProviders = provMap && Object.keys(provMap).length > 0;
    modelConfigured = !!hasProviders;
    console.log("[dashboard] syncFromGlobal: modelConfigured=", modelConfigured);
  } else {
    console.log("[dashboard] syncFromGlobal: config empty or missing, keeping modelConfigured=", modelConfigured);
  }
}

let _refreshing = false;
async function refreshStatus(page: HTMLElement) {
  if (_refreshing) {
    console.log(`[dashboard] refreshStatus: SKIPPED (already refreshing), transition=${_transition}`);
    return;
  }
  _refreshing = true;
  try {
    const preTransition = _transition;
    await refreshState();
    syncFromGlobal();
    statusLoaded = true;
    console.log(`[dashboard] refreshStatus: preTransition=${preTransition}, postTransition=${_transition}, running=${status.running}, installed=${status.installed}, connected=${getState().connected}`);
    if (preTransition !== _transition) {
      console.warn(`[dashboard] ⚠ refreshStatus: transition changed during refreshState()! ${preTransition} -> ${_transition}`);
    }
    if (_transition) {
      checkTransitionDone();
      if (_transition) {
        console.log(`[dashboard] still in transition ${_transition}, UI locked`);
        return;
      }
      console.log(`[dashboard] transition done, resetting timer`);
      resetTimerToNormal(page);
    }
    updateStatusUI(page);
  } finally {
    _refreshing = false;
  }
}

const VERSION_CACHE_KEY = "clawkeeper-latest-version";
const VERSION_CACHE_TTL = 5 * 60 * 60 * 1000; // 5 hours

async function checkForUpgrade() {
  if (!status.installed) return;
  try {
    const cached = localStorage.getItem(VERSION_CACHE_KEY);
    if (cached) {
      const { version, ts } = JSON.parse(cached);
      if (Date.now() - ts < VERSION_CACHE_TTL) {
        latestVersion = version;
        return;
      }
    }
  } catch { /* ignore */ }
  try {
    const versions = await api.fetchPackageVersions("openclaw");
    if (versions.length > 0 && versions[0] !== "latest") {
      latestVersion = versions[0];
      localStorage.setItem(VERSION_CACHE_KEY, JSON.stringify({ version: versions[0], ts: Date.now() }));
    }
  } catch {
    // ignore
  }
}

// ===== MODULE EXPORTS =====
export async function render(): Promise<HTMLElement> {
  latestVersion = null;
  try {
    const cached = localStorage.getItem(VERSION_CACHE_KEY);
    if (cached) {
      const { version, ts } = JSON.parse(cached);
      if (Date.now() - ts < VERSION_CACHE_TTL) latestVersion = version;
    }
  } catch { /* ignore */ }
  syncFromGlobal();

  const page = buildPage();
  updateStatusUI(page);

  refreshStatus(page).then(() => {
    checkForUpgrade().then(() => {
      if (_transition) {
        console.log(`[dashboard] checkForUpgrade resolved but transition=${_transition}, skipping updateStatusUI`);
        return;
      }
      updateStatusUI(page);
    });
  });

  // 订阅全局状态变化（其他页面操作触发的连接/断开）
  unsubState?.();
  unsubState = subscribe(() => {
    console.log(`[dashboard] subscribe callback: transition=${_transition}, running=${getState().status.running}, connected=${getState().connected}`);
    if (_transition) {
      console.log(`[dashboard] subscribe callback: SKIPPED (transition=${_transition})`);
      return;
    }
    syncFromGlobal();
    statusLoaded = true;
    updateStatusUI(page);
  });

  statusTimer = setInterval(() => refreshStatus(page), NORMAL_POLL_INTERVAL);
  upgradeTimer = setInterval(() => {
    checkForUpgrade().then(() => {
      if (_transition) {
        console.log(`[dashboard] upgradeTimer: checkForUpgrade resolved but transition=${_transition}, skipping updateStatusUI`);
        return;
      }
      updateStatusUI(page);
    });
  }, 30 * 60 * 1000);

  return page;
}

export function cleanup() {
  console.log(`[dashboard] cleanup: transition=${_transition}, refreshing=${_refreshing}`);
  if (statusTimer) {
    clearInterval(statusTimer);
    statusTimer = null;
  }
  if (upgradeTimer) {
    clearInterval(upgradeTimer);
    upgradeTimer = null;
  }
  unlistenInstall?.();
  unlistenInstall = null;
  unsubState?.();
  unsubState = null;
  _refreshing = false;
}
