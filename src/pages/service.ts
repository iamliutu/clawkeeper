import { api, gwApi, type OpenClawStatus, type GatewayInfo } from "../lib/api";
import { getState, subscribe, refreshState, type GatewayState } from "../lib/gateway-state";
import { el, escapeHtml } from "../lib/utils";

let status: OpenClawStatus;
let gatewayInfo: GatewayInfo;
let refreshTimer: ReturnType<typeof setInterval> | null = null;
let unsubState: (() => void) | null = null;

type TransitionPhase = "starting" | "stopping" | "restarting" | null;
let _transition: TransitionPhase = null;
let _transitionStart = 0;
const TRANSITION_TIMEOUT = 10_000;
const TRANSITION_POLL_INTERVAL = 500;
const NORMAL_POLL_INTERVAL = 10_000;

function syncFromGlobal() {
  const s = getState();
  status = s.status;
  gatewayInfo = s.gwInfo;
}

function isRemote(): boolean {
  return getState().isRemote;
}

function getActionsHtml(): string {
  if (isRemote()) {
    if (status.running) {
      return `<button class="btn btn-green btn-sm" disabled>● 已连接</button>`;
    }
    return `<span style="font-size:13px;color:var(--text-dim)">远程模式 — 请在仪表盘连接 Gateway</span>`;
  }
  if (status.running) {
    return `<button class="btn btn-green btn-sm" disabled>● 运行中</button>
             <button class="btn btn-sm" style="color:var(--red);border-color:var(--warn-border);" data-action="stop">停止</button>
             <button class="btn btn-sm" data-action="restart">重启</button>`;
  }
  if (status.installed) {
    return `<button class="btn btn-green btn-sm" data-action="start">启动</button>`;
  }
  return `<span style="font-size:13px;color:var(--text-dim)">请先安装 OpenClaw</span>`;
}

function getStateText(): string {
  if (isRemote()) return status.running ? "已连接" : "未连接";
  return status.running ? "运行中" : status.installed ? "已停止" : "未安装";
}

function getStateColor(): string {
  if (status.running) return "var(--green)";
  if (isRemote()) return "var(--text-dim)";
  if (status.installed) return "var(--red)";
  return "var(--text-dim)";
}

function getDotClass(): string {
  if (status.running) return "green";
  if (!isRemote() && status.installed) return "red";
  return "gray";
}

function buildPage(): HTMLElement {
  const remote = isRemote();
  const safeVersion = escapeHtml(status.version || "--");
  const safeMode = escapeHtml(remote ? "远程模式" : gatewayInfo.mode);

  const page = el(`<div>
    <h1 class="page-title">服务管理</h1>
    <p class="page-desc">管理 OpenClaw Gateway 服务</p>

    ${remote ? `<div style="display:flex;align-items:center;gap:10px;background:rgba(100,160,255,0.08);border:1px solid rgba(100,160,255,0.3);border-radius:8px;padding:10px 16px;margin-bottom:16px;">
      <span style="font-size:15px;">🌐</span>
      <span style="font-size:13px;color:var(--blue);">当前为<strong>远程连接模式</strong>，启动/停止/重启等本地操作不可用</span>
    </div>` : ""}

    <!-- Controls -->
    <div class="card" style="margin-bottom:16px;">
      <div class="card-header">
        <span class="card-title">Gateway 控制</span>
        <div style="display:flex;align-items:center;gap:8px;">
          <span class="status-dot ${getDotClass()}" id="svc-dot"></span>
          <span id="svc-state" style="font-size:13px;color:${getStateColor()}">
            ${getStateText()}
          </span>
        </div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;" id="svc-actions">
        ${getActionsHtml()}
      </div>
    </div>

    <!-- Metrics -->
    <div class="service-grid" id="svc-metrics">
      <div class="service-metric">
        <div class="metric-icon">🔌</div>
        <div class="metric-info">
          <div class="metric-label">端口</div>
          <div class="metric-value" id="svc-port">${gatewayInfo.port}</div>
        </div>
      </div>
      <div class="service-metric">
        <div class="metric-icon">🏷️</div>
        <div class="metric-info">
          <div class="metric-label">版本</div>
          <div class="metric-value" id="svc-version">${safeVersion}</div>
        </div>
      </div>
      <div class="service-metric">
        <div class="metric-icon">📂</div>
        <div class="metric-info">
          <div class="metric-label">运行模式</div>
          <div class="metric-value" id="svc-mode">${safeMode}</div>
        </div>
      </div>
      <div class="service-metric">
        <div class="metric-icon">⏱️</div>
        <div class="metric-info">
          <div class="metric-label">进程 PID</div>
          <div class="metric-value" id="svc-pid">${remote ? "--" : (status.pid || "--")}</div>
        </div>
      </div>
    </div>

    <!-- Health -->
    <div class="card">
      <div class="card-header">
        <span class="card-title">健康检查</span>
        <button class="btn btn-sm" id="svc-health-btn">检查</button>
      </div>
      <div id="svc-health" style="font-size:13px;color:var(--text-dim);">点击"检查"执行健康检测</div>
    </div>
  </div>`);

  bindEvents(page);
  return page;
}

function bindEvents(page: HTMLElement) {
  page.querySelector("#svc-actions")?.addEventListener("click", async (e) => {
    const btn = (e.target as HTMLElement).closest("[data-action]") as HTMLElement | null;
    if (!btn || _transition) return;
    const action = btn.dataset.action as string;
    const phase = action === "start" ? "starting" : action === "stop" ? "stopping" : "restarting";
    enterSvcTransition(phase as NonNullable<TransitionPhase>, page);
    try {
      if (action === "start") await api.startGateway();
      else if (action === "stop") { await api.stopGateway(); gwApi.disconnect(); }
      else if (action === "restart") await api.restartGateway();
    } catch (e) {
      console.error(e);
    }
  });

  page.querySelector("#svc-health-btn")?.addEventListener("click", async () => {
    const healthEl = page.querySelector("#svc-health") as HTMLElement;
    healthEl.innerHTML = `<span class="spinner"></span> 检测中...`;
    try {
      if (isRemote() || gwApi.isConnected) {
        const h = await gwApi.health() as Record<string, unknown>;
        const ver = (h?.server as Record<string, unknown>)?.version || h?.version || "未知";
        healthEl.innerHTML = `<span style="color:var(--green)">● Gateway 运行正常，版本 ${escapeHtml(String(ver))}</span>`;
      } else {
        const s = await api.getOpenClawStatus();
        if (s.running) {
          healthEl.innerHTML = `<span style="color:var(--green)">● Gateway 运行正常，端口 ${s.port || gatewayInfo.port} 正在监听</span>`;
        } else if (s.installed) {
          healthEl.innerHTML = `<span style="color:var(--red)">● Gateway 未运行</span>`;
        } else {
          healthEl.innerHTML = `<span style="color:var(--text-dim)">OpenClaw 未安装</span>`;
        }
      }
    } catch (e) {
      healthEl.innerHTML = `<span style="color:var(--red)">检测失败: ${escapeHtml(String(e))}</span>`;
    }
  });
}

function showSvcLoading(page: HTMLElement, text: string) {
  const actions = page.querySelector("#svc-actions") as HTMLElement;
  const state = page.querySelector("#svc-state") as HTMLElement;
  const dot = page.querySelector("#svc-dot") as HTMLElement;
  if (actions) actions.innerHTML = `<button class="btn btn-sm" disabled><span class="spinner"></span> ${escapeHtml(text)}</button>`;
  if (state) { state.textContent = text; state.style.color = "var(--yellow)"; }
  if (dot) dot.className = "status-dot yellow";
}

function enterSvcTransition(phase: NonNullable<TransitionPhase>, page: HTMLElement) {
  _transition = phase;
  _transitionStart = Date.now();
  const label = phase === "starting" ? "启动中..." : phase === "stopping" ? "停止中..." : "重启中...";
  showSvcLoading(page, label);
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = setInterval(() => refreshPage(page), TRANSITION_POLL_INTERVAL);
}

let _wsReconnectTriggered = false;

async function reconnectGatewayWs() {
  try {
    const gwInfo = await api.getGatewayInfo();
    const port = gwInfo.port || 18789;
    gwApi.connect(`ws://127.0.0.1:${port}`, gwInfo.token || undefined);
    gwApi.enterFastReconnect();
  } catch { /* ignore */ }
}

function checkSvcTransitionDone() {
  if (!_transition) return;
  const elapsed = Date.now() - _transitionStart;
  if (_transition === "stopping") {
    if (!status.running || elapsed >= TRANSITION_TIMEOUT) {
      _transition = null;
      _wsReconnectTriggered = false;
    }
  } else {
    if (status.running && !_wsReconnectTriggered) {
      _wsReconnectTriggered = true;
      reconnectGatewayWs();
    }
    if ((status.running && getState().connected) || elapsed >= TRANSITION_TIMEOUT) {
      _transition = null;
      _wsReconnectTriggered = false;
    }
  }
}

function resetSvcTimerToNormal(page: HTMLElement) {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = setInterval(() => refreshPage(page), NORMAL_POLL_INTERVAL);
}

function updatePageUI(page: HTMLElement) {
  const remote = isRemote();
  const dot = page.querySelector("#svc-dot") as HTMLElement;
  const state = page.querySelector("#svc-state") as HTMLElement;
  const actions = page.querySelector("#svc-actions") as HTMLElement;
  const portEl = page.querySelector("#svc-port") as HTMLElement;
  const versionEl = page.querySelector("#svc-version") as HTMLElement;
  const modeEl = page.querySelector("#svc-mode") as HTMLElement;
  const pidEl = page.querySelector("#svc-pid") as HTMLElement;

  if (dot) dot.className = `status-dot ${getDotClass()}`;
  if (state) {
    state.textContent = getStateText();
    state.style.color = getStateColor();
  }
  if (actions) actions.innerHTML = getActionsHtml();
  if (portEl) portEl.textContent = String(gatewayInfo.port);
  if (versionEl) versionEl.textContent = status.version || "--";
  if (modeEl) modeEl.textContent = remote ? "远程模式" : gatewayInfo.mode;
  if (pidEl) pidEl.textContent = remote ? "--" : (status.pid ? String(status.pid) : "--");
}

async function refreshPage(page: HTMLElement) {
  await refreshState();
  syncFromGlobal();
  if (_transition) {
    checkSvcTransitionDone();
    if (_transition) return;
    resetSvcTimerToNormal(page);
  }
  updatePageUI(page);
}

export async function render(): Promise<HTMLElement> {
  syncFromGlobal();
  const page = buildPage();

  // 订阅全局状态变化，自动刷新 UI
  unsubState?.();
  unsubState = subscribe(() => {
    if (_transition) return;
    syncFromGlobal();
    updatePageUI(page);
  });

  refreshTimer = setInterval(() => refreshPage(page), NORMAL_POLL_INTERVAL);
  return page;
}

export function cleanup() {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
  unsubState?.();
  unsubState = null;
}
