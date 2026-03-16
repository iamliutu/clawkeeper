import { api, gwApi, type OpenClawStatus, type GatewayInfo, type InstallProgress } from "../lib/api";
import { renderDropdown, onDropdownChange, setDropdownValue, getDropdownValue } from "../lib/dropdown";
import { showConfirm, showAlert } from "../lib/confirm";
import { renderModelsSection, cleanupModels } from "./models";
import { loadProfile } from "../lib/connection-profile";
import { getState, subscribe, refreshState } from "../lib/gateway-state";
import { el, escapeHtml } from "../lib/utils";

let status: OpenClawStatus;
let gwInfo: GatewayInfo;
let openclawConfig: Record<string, unknown> = {};
let unlistenUninstall: (() => void) | null = null;
let tokenVisible = false;
let dirty = false;
let currentPage: HTMLElement | null = null;
let unsubState: (() => void) | null = null;

function syncFromGlobal() {
  const s = getState();
  status = s.status;
  gwInfo = s.gwInfo;
  if (Object.keys(s.config).length > 0) openclawConfig = s.config;
}

// Pending changes buffer - all modifications are staged here until user clicks save
interface PendingChanges {
  gateway: {
    port?: number;
    mode?: string;
    bind?: string;
    "auth.mode"?: string;
    "auth.token"?: string;
    "auth.password"?: string;
  };
  toolsProfile?: string;
  sessionsVisibility?: string;
}

let pending: PendingChanges = { gateway: {} };

// Local config file cache (for gateway config section when GW is not running)
let _localConfigCache: Record<string, unknown> | null = null;
let _localConfigTs = 0;
const LOCAL_CONFIG_TTL = 60_000;

async function loadLocalConfig(): Promise<Record<string, unknown>> {
  const now = Date.now();
  if (_localConfigCache && now - _localConfigTs < LOCAL_CONFIG_TTL) return _localConfigCache;
  try {
    _localConfigCache = await api.readOpenclawConfig();
    _localConfigTs = now;
  } catch {
    _localConfigCache = _localConfigCache || {};
  }
  return _localConfigCache!;
}

function invalidateLocalConfigCache() {
  _localConfigCache = null;
  _localConfigTs = 0;
}

interface ChannelConfig {
  enabled?: boolean;
  [key: string]: unknown;
}

interface ChannelField {
  key: string;
  label: string;
  placeholder: string;
  secret?: boolean;
}

interface ChannelTypeDef {
  value: string;
  label: string;
  plugin?: string;
  fields: ChannelField[];
}

const CHANNEL_TYPES: ChannelTypeDef[] = [
  {
    value: "feishu", label: "飞书", plugin: "@openclaw/feishu",
    fields: [
      { key: "appId", label: "App ID", placeholder: "cli_xxx" },
      { key: "appSecret", label: "App Secret", placeholder: "飞书应用密钥", secret: true },
      { key: "botName", label: "机器人名称", placeholder: "我的 AI 助手（可选）" },
    ],
  },
  {
    value: "dingtalk", label: "钉钉", plugin: "openclaw-channel-dingtalk",
    fields: [
      { key: "clientId", label: "Client ID (AppKey)", placeholder: "钉钉应用 AppKey" },
      { key: "clientSecret", label: "Client Secret (AppSecret)", placeholder: "钉钉应用密钥", secret: true },
      { key: "robotCode", label: "Robot Code", placeholder: "机器人编码（可选）" },
    ],
  },
  {
    value: "wecom", label: "企微", plugin: "openclaw-channel-wecom",
    fields: [
      { key: "corpId", label: "Corp ID", placeholder: "企业 ID" },
      { key: "agentId", label: "Agent ID", placeholder: "应用 AgentId" },
      { key: "secret", label: "Secret", placeholder: "应用密钥", secret: true },
    ],
  },
  {
    value: "qq", label: "QQ", plugin: "openclaw-channel-qq",
    fields: [
      { key: "appId", label: "App ID", placeholder: "QQ 机器人 AppID" },
      { key: "appSecret", label: "App Secret", placeholder: "QQ 机器人密钥", secret: true },
    ],
  },

];

const GATEWAY_BIND_OPTIONS = [
  { value: "loopback", label: "本机回环" },
  { value: "lan", label: "局域网" },
  { value: "0.0.0.0", label: "全网监听" },
  { value: "auto", label: "自动" },
  { value: "tailnet", label: "Tailscale 网络" },
  { value: "custom", label: "自定义" },
];

const GATEWAY_AUTH_OPTIONS = [
  { value: "token", label: "访问令牌" },
  { value: "password", label: "密码认证" },
  { value: "none", label: "无认证" },
  { value: "trusted-proxy", label: "受信代理" },
];

let channelsConfig: Record<string, ChannelConfig> = {};
let pluginStatus: Record<string, boolean> = {};
let unlistenPluginInstall: (() => void) | null = null;

function loadChannelsConfig() {
  const raw = openclawConfig.channels as Record<string, ChannelConfig> | undefined;
  channelsConfig = raw && typeof raw === "object" && !Array.isArray(raw) ? { ...raw } : {};
}

function resetPending() {
  pending = { gateway: {} };
  dirty = false;
}

function markDirty() {
  dirty = true;
  if (currentPage) {
    const bar = currentPage.querySelector("#save-bar") as HTMLElement;
    if (bar) bar.style.display = "flex";
  }
}

function getPackageName(): string {
  return "openclaw";
}

function getOpenclawInfoHtml(): string {
  return status.installed
    ? `${escapeHtml(getPackageName())}<span>版本 ${escapeHtml(status.version || "未知")}</span>`
    : `OpenClaw<span>未安装</span>`;
}

function maskToken(token: string | null): string {
  if (!token) return "未设置（首次启动时自动生成）";
  return "••••••••••••••••";
}

function isRemoteMode(): boolean {
  return gwInfo.mode === "远程模式";
}

function isRemoteConnection(): boolean {
  return loadProfile().type === "remote";
}

function toolsProfileHint(profile: string): string {
  switch (profile) {
    case "full": return "无限制，Agent 可使用所有工具";
    case "coding": return "文件读写、运行命令、会话、记忆";
    case "messaging": return "仅消息收发、会话列表和历史";
    case "minimal": return "仅允许查看会话状态";
    case "lockdown": return "仅消息和记忆搜索，强制沙箱";
    default: return "自定义工具配置";
  }
}

function getToolsProfile(): string {
  const tools = openclawConfig.tools as Record<string, unknown> | undefined;
  return (tools?.profile as string) || "full";
}

function getSessionsVisibility(): string {
  const tools = openclawConfig.tools as Record<string, unknown> | undefined;
  const sessions = tools?.sessions as Record<string, unknown> | undefined;
  return (sessions?.visibility as string) || "all";
}

function buildChannelCard(chKey: string, chConf: ChannelConfig): string {
  const typeDef = CHANNEL_TYPES.find(t => t.value === chKey);
  const label = typeDef?.label || chKey;
  const enabled = chConf.enabled !== false;
  const accounts = chConf.accounts as Record<string, Record<string, unknown>> | undefined;
  const hasCredentials = typeDef ? typeDef.fields.some(f => {
    if (accounts) {
      return Object.values(accounts).some(acc => !!acc[f.key]);
    }
    return !!(chConf as Record<string, unknown>)[f.key];
  }) : false;

  const pluginName = typeDef?.plugin;
  const pluginInstalled = pluginName ? pluginStatus[pluginName] : true;
  const safeChannelKey = escapeHtml(chKey);
  const safeLabel = escapeHtml(label);
  const safePluginName = escapeHtml(pluginName || "");
  const pluginBadge = pluginName
    ? (pluginInstalled === true
      ? `<span style="font-size:11px;padding:1px 8px;border-radius:4px;background:rgba(76,175,80,0.12);color:var(--green);">插件已安装</span>`
      : pluginInstalled === false
        ? `<span style="font-size:11px;padding:1px 8px;border-radius:4px;background:rgba(255,100,100,0.12);color:var(--red);">插件未安装</span>`
        : `<span style="font-size:11px;color:var(--text-dim);">插件: ${safePluginName}</span>`)
    : "";

  return `<div class="setting-row" data-ch-key="${safeChannelKey}" style="flex-direction:column;align-items:stretch;gap:10px;">
    <div style="display:flex;justify-content:space-between;align-items:center;">
      <div style="display:flex;align-items:center;gap:8px;">
        <span style="font-size:14px;font-weight:600;">${safeLabel}</span>
        <span style="font-size:11px;padding:1px 8px;border-radius:4px;background:${enabled ? "rgba(76,175,80,0.15)" : "rgba(255,255,255,0.06)"};color:${enabled ? "var(--green)" : "var(--text-dim)"};">${enabled ? "已启用" : "已禁用"}</span>
        ${hasCredentials ? '<span style="font-size:11px;padding:1px 8px;border-radius:4px;background:rgba(100,100,255,0.12);color:var(--blue);">已配置</span>' : '<span style="font-size:11px;padding:1px 8px;border-radius:4px;background:rgba(255,200,0,0.12);color:var(--yellow);">待配置</span>'}
        ${pluginBadge}
      </div>
      <div style="display:flex;gap:6px;align-items:center;">
        ${pluginName && !pluginInstalled ? `<button class="btn btn-sm btn-green" data-ch-action="install-plugin" data-ch-key="${safeChannelKey}">安装插件</button>` : ""}
        <button class="btn btn-sm" data-ch-action="members" data-ch-key="${safeChannelKey}">成员列表</button>
        <button class="btn btn-sm" data-ch-action="toggle" data-ch-key="${safeChannelKey}">${enabled ? "禁用" : "启用"}</button>
        <button class="btn btn-sm" data-ch-action="edit" data-ch-key="${safeChannelKey}">配置</button>
        <button class="btn btn-sm" style="color:var(--red);" data-ch-action="delete" data-ch-key="${safeChannelKey}">移除</button>
      </div>
    </div>
  </div>`;
}

function buildChannelsList(): string {
  const keys = Object.keys(channelsConfig);
  if (!keys.length) {
    return '<div style="color:var(--text-dim);text-align:center;padding:20px;border:1px dashed var(--card-border);border-radius:8px;">暂无绑定通道，点击右上方「+ 添加通道」开始配置飞书/钉钉/企微/QQ等渠道</div>';
  }
  return keys.map(k => buildChannelCard(k, channelsConfig[k])).join("");
}

function injectModelsGwTag(container: HTMLElement) {
  if (gwApi.isConnected) return;
  const title = container.querySelector(".settings-title");
  if (title && !title.querySelector(".gw-dis-tag")) {
    title.setAttribute("style", (title.getAttribute("style") || "") + ";display:flex;align-items:center;gap:8px;");
    const tag = document.createElement("span");
    tag.className = "gw-dis-tag";
    tag.style.cssText = "font-size:11px;padding:1px 8px;border-radius:4px;background:rgba(255,200,0,0.12);color:var(--yellow);";
    tag.textContent = "OpenClaw 未连接";
    title.appendChild(tag);
  }
}

function updateGatewayAuthUi(page: HTMLElement, authMode: string, isRemote: boolean) {
  const tokenMainRow = page.querySelector("#token-main-row") as HTMLElement | null;
  const passwordRow = page.querySelector("#auth-password-row") as HTMLElement | null;
  const noneWarning = page.querySelector("#auth-none-warning") as HTMLElement | null;

  if (tokenMainRow) {
    tokenMainRow.style.display = !isRemote || authMode === "token" ? "flex" : "none";
  }
  if (passwordRow) {
    passwordRow.style.display = isRemote && authMode === "password" ? "flex" : "none";
  }
  if (noneWarning) {
    noneWarning.style.display = isRemote && authMode === "none" ? "block" : "none";
  }
}

function buildPage(): HTMLElement {
  const _gwDis = !gwApi.isConnected;
  const _remote = isRemoteConnection();
  const currentAuthMode = gwInfo.auth_mode || "token";
  const gwDisStyle = _gwDis ? 'style="opacity:0.45;pointer-events:none;"' : "";
  const gwDisTag = _gwDis ? '<span style="font-size:11px;padding:1px 8px;border-radius:4px;background:rgba(255,200,0,0.12);color:var(--yellow);">OpenClaw 未连接</span>' : "";
  const localDisStyle = _remote ? 'style="opacity:0.45;pointer-events:none;"' : "";
  const localDisTag = _remote ? '<span style="font-size:11px;padding:1px 8px;border-radius:4px;background:rgba(255,200,0,0.12);color:var(--yellow);">远程模式不可用</span>' : "";
  const _gwCfgDis = _remote || status.running;
  const gwCfgDisStyle = _gwCfgDis ? 'style="opacity:0.45;pointer-events:none;"' : "";
  const gwCfgDisTag = _gwCfgDis
    ? (_remote
      ? '<span style="font-size:11px;padding:1px 8px;border-radius:4px;background:rgba(255,200,0,0.12);color:var(--yellow);">远程模式不可用</span>'
      : '<span style="font-size:11px;padding:1px 8px;border-radius:4px;background:rgba(255,200,0,0.12);color:var(--yellow);">请先停止 Gateway</span>')
    : "";
  const safeConfigPath = escapeHtml(gwInfo.config_path || "~/.openclaw/openclaw.json");

  const page = el(`<div style="padding-bottom:60px;">
    <h1 class="page-title">设置</h1>
    <p class="page-desc">管理模型、Gateway 和系统配置</p>

    <div id="models-section-container" ${gwDisStyle}></div>

    <!-- Agent 工具权限 -->
    <div class="settings-section" ${gwDisStyle}>
      <div class="settings-title" style="display:flex;align-items:center;gap:8px;">Agent 工具权限（全局默认）${gwDisTag}</div>
      <div class="settings-group">
        <div class="setting-row">
          <div class="setting-label">工具权限级别<span id="tools-profile-hint">${toolsProfileHint(getToolsProfile())}</span></div>
          <div class="setting-value">
            ${renderDropdown({ id: "tools-profile-select", className: "cdd-sm", options: [
              { value: "full", label: "full — 全部工具" },
              { value: "coding", label: "coding — 编程相关" },
              { value: "messaging", label: "messaging — 仅消息" },
              { value: "minimal", label: "minimal — 最小化" },
              { value: "lockdown", label: "lockdown — 安全锁定" },
            ], selected: getToolsProfile() })}
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-label">会话可见性<span>控制 Agent 是否能查看其他会话的上下文</span></div>
          <div class="setting-value">
            ${renderDropdown({ id: "sessions-visibility-select", className: "cdd-sm", options: [
              { value: "all", label: "所有会话可见" }, { value: "own", label: "仅自己的会话" }
            ], selected: getSessionsVisibility() })}
          </div>
        </div>
      </div>
    </div>

    <!-- 绑定通道 -->
    <div class="settings-section" ${gwDisStyle}>
      <div class="settings-title" style="display:flex;justify-content:space-between;align-items:center;">
        <span style="display:flex;align-items:center;gap:8px;">绑定通道${gwDisTag}</span>
        <div style="display:flex;gap:8px;align-items:center;">
          ${renderDropdown({ id: "new-channel-type", className: "cdd-sm", options: CHANNEL_TYPES.filter(t => !channelsConfig[t.value]).map(t => ({ value: t.value, label: t.label })) })}
          <button class="btn btn-sm btn-primary" id="btn-add-channel">+ 添加通道</button>
        </div>
      </div>
      <div class="settings-group" id="channels-list">
        ${buildChannelsList()}
      </div>
    </div>

    <!-- Gateway 配置 -->
    <div class="settings-section" ${gwCfgDisStyle}>
      <div class="settings-title" style="display:flex;align-items:center;gap:8px;">Gateway 配置${gwCfgDisTag}</div>
      <div class="settings-group">
        <div class="setting-row">
          <div class="setting-label">监听端口<span>Gateway 服务监听的端口号，默认 18789</span></div>
          <div class="setting-value" id="port-display">
            <code style="background:var(--code-bg);padding:2px 8px;border-radius:4px;" id="gw-port">${gwInfo.port}</code>
            <button class="btn btn-sm" id="btn-edit-port">修改</button>
          </div>
          <div class="setting-value" id="port-edit" style="display:none;">
            <input type="number" id="port-input" value="${gwInfo.port}" min="1024" max="65535"
              style="width:80px;padding:3px 8px;border:1px solid var(--card-border);border-radius:4px;background:var(--code-bg);color:var(--text);font-size:13px;font-family:monospace;outline:none;">
            <button class="btn btn-sm btn-green" id="btn-port-ok">确定</button>
            <button class="btn btn-sm" id="btn-port-cancel">取消</button>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-label">访问模式<span id="gw-mode-hint">${isRemoteMode() ? "允许其他设备通过网络连接 Gateway（WebUI、IDE 等）" : "仅本机可访问 Gateway，飞书/钉钉/企微/QQ等渠道不受影响"}</span></div>
          <div class="setting-value">
            ${renderDropdown({ id: "gw-mode-select", className: "cdd-sm", options: [
              { value: "local", label: "本地模式" }, { value: "remote", label: "远程模式" }
            ], selected: isRemoteMode() ? "remote" : "local" })}
          </div>
        </div>
        <div class="setting-row" id="token-main-row" style="display:${!isRemoteMode() || currentAuthMode === "token" ? "flex" : "none"};">
          <div class="setting-label">访问密钥 (Token)<span>浏览器访问 Gateway 时需在 URL 中携带此 Token</span></div>
          <div class="setting-value">
            <code style="background:var(--code-bg);padding:2px 8px;border-radius:4px;display:inline-block;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:middle;" id="gw-token-main">${maskToken(gwInfo.token)}</code>
            <button class="btn btn-sm" id="btn-toggle-token-main" style="${gwInfo.token ? "" : "display:none;"}">显示</button>
            <button class="btn btn-sm" id="btn-copy-token" style="${gwInfo.token ? "" : "display:none;"}">复制</button>
          </div>
        </div>
      </div>
      <div class="settings-group" id="remote-settings" style="display:${isRemoteMode() ? "block" : "none"};margin-top:0;border-top:1px dashed var(--card-border);padding-top:12px;">
        <div style="padding:8px 12px;margin-bottom:12px;background:var(--warn-bg);border:1px solid var(--warn-border);border-radius:6px;font-size:12px;color:var(--yellow);line-height:1.5;">
          远程模式会将 Gateway 暴露到网络，请确保已配置认证并了解安全风险
        </div>
        <div class="setting-row">
          <div class="setting-label">网络范围<span>控制哪些网络中的设备可以连接 Gateway</span></div>
          <div class="setting-value">
            ${renderDropdown({ id: "gw-bind-select", className: "cdd-sm", options: GATEWAY_BIND_OPTIONS, selected: gwInfo.bind })}
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-label">认证方式<span>请选择 Gateway 的认证方式，无认证仅建议用于本机回环</span></div>
          <div class="setting-value">
            ${renderDropdown({ id: "gw-auth-select", className: "cdd-sm", options: GATEWAY_AUTH_OPTIONS, selected: currentAuthMode })}
          </div>
        </div>

        <div id="auth-none-warning" style="display:${isRemoteMode() && currentAuthMode === "none" ? "block" : "none"};margin:0 0 12px;padding:12px 14px;background:rgba(255,200,0,0.12);border:1px solid rgba(255,100,100,0.35);border-radius:8px;color:var(--yellow);font-size:13px;line-height:1.6;">
          <strong style="color:#ffd27a;">警告：</strong>无认证模式下任何人都可以访问您的 Gateway，仅建议在本地回环模式下使用。
        </div>

        <div class="setting-row" id="auth-password-row" style="display:${currentAuthMode === "password" ? "flex" : "none"};">
          <div class="setting-label">访问密码<span>客户端连接时需输入此密码</span></div>
          <div class="setting-value" id="pw-display">
            <code style="background:var(--code-bg);padding:2px 8px;border-radius:4px;" id="gw-password">••••••</code>
            <button class="btn btn-sm" id="btn-edit-password">修改</button>
          </div>
          <div class="setting-value" id="pw-edit" style="display:none;">
            <input type="password" id="pw-input" placeholder="输入新密码"
              style="width:160px;padding:3px 8px;border:1px solid var(--card-border);border-radius:4px;background:var(--code-bg);color:var(--text);font-size:13px;outline:none;">
            <button class="btn btn-sm btn-green" id="btn-pw-ok">确定</button>
            <button class="btn btn-sm" id="btn-pw-cancel">取消</button>
          </div>
        </div>
      </div>
    </div>

    <!-- 配置文件 -->
    <div class="settings-section" ${localDisStyle}>
      <div class="settings-title" style="display:flex;align-items:center;gap:8px;">配置文件${localDisTag}</div>
      <div class="settings-group">
        <div class="setting-row">
          <div class="setting-label">openclaw.json<span id="config-path">${safeConfigPath}</span></div>
          <div class="setting-value">
            <button class="btn btn-sm" id="btn-open-config">打开目录</button>
          </div>
        </div>
      </div>
    </div>

    <!-- OpenClaw 管理 -->
    <div class="settings-section" ${isRemoteConnection() ? 'style="opacity:0.45;pointer-events:none;"' : ""}>
      <div class="settings-title" style="display:flex;align-items:center;gap:8px;">
        OpenClaw 管理
        ${isRemoteConnection() ? '<span style="font-size:11px;padding:1px 8px;border-radius:4px;background:rgba(255,200,0,0.12);color:var(--yellow);">远程模式不可用</span>' : ""}
      </div>
      <div class="settings-group">
        <div class="setting-row">
          <div class="setting-label" id="settings-openclaw-info">${getOpenclawInfoHtml()}</div>
          <div class="setting-value" id="settings-openclaw-actions">
            ${status.installed
              ? `<button class="btn btn-sm" style="color:var(--red);border-color:var(--warn-border);" id="btn-uninstall">卸载</button>`
              : `<span style="font-size:13px;color:var(--text-dim);">请先在仪表盘安装</span>`
            }
          </div>
        </div>
      </div>
    </div>

    <!-- Save bar (sticky bottom) -->
    <div id="save-bar" style="display:none;position:fixed;bottom:0;left:var(--sidebar-width,220px);right:0;padding:14px 24px;background:linear-gradient(135deg,#2e1a1a,#3e1616);border-top:2px solid var(--red);align-items:center;justify-content:space-between;z-index:100;box-shadow:0 -4px 20px rgba(0,0,0,0.3);">
      <div style="display:flex;align-items:center;gap:10px;">
        <div style="width:8px;height:8px;border-radius:50%;background:var(--red);animation:pulse 1.5s infinite;"></div>
        <span style="font-size:14px;font-weight:500;color:#fff;">有未保存的修改，修改将会重启 OpenClaw</span>
      </div>
      <div style="display:flex;gap:10px;">
        <button class="btn btn-sm" id="btn-discard" style="color:#ccc;border-color:rgba(255,255,255,0.2);">放弃修改</button>
        <button class="btn btn-sm" id="btn-save-all" style="background:var(--red);border-color:var(--red);color:#fff;font-weight:600;padding:6px 16px;">保存</button>
      </div>
    </div>

    <!-- Uninstall Confirm Modal -->
    <div class="modal-overlay" id="uninstall-confirm-modal">
      <div class="modal" style="width:420px;">
        <div class="modal-header"><div class="modal-title">确认卸载</div></div>
        <div class="modal-body">
          <div style="margin-bottom:12px;font-size:14px;">确定要卸载 <strong>${getPackageName()}</strong> 吗？</div>
          <div style="font-size:13px;color:var(--text-dim);line-height:1.6;">
            此操作将执行 <code style="background:var(--code-bg);padding:1px 6px;border-radius:4px;">npm uninstall -g ${getPackageName()}</code>
          </div>
          ${status.running ? `<div style="margin-top:12px;padding:10px 14px;background:var(--warn-bg);border:1px solid var(--warn-border);border-radius:8px;font-size:13px;color:var(--yellow);">⚠ Gateway 正在运行，卸载前将自动停止</div>` : ""}
          <label style="display:flex;align-items:center;gap:8px;margin-top:14px;font-size:13px;cursor:pointer;">
            <input type="checkbox" id="uninstall-cleanup" />
            同时删除用户数据（~/.openclaw/，含配置、会话、密钥等）
          </label>
          <div id="uninstall-cleanup-warn" style="display:none;margin-top:6px;padding:8px 12px;background:var(--warn-bg);border:1px solid var(--warn-border);border-radius:6px;font-size:12px;color:var(--red);">⚠ 此操作不可恢复，所有配置、聊天记录、凭据将被永久删除</div>
        </div>
        <div class="modal-footer">
          <button class="btn btn-sm" id="uninstall-cancel">取消</button>
          <button class="btn btn-sm" style="background:var(--red);border-color:var(--red);color:#fff;" id="uninstall-confirm">确认卸载</button>
        </div>
      </div>
    </div>

    <!-- Uninstall Progress Modal -->
    <div class="modal-overlay" id="uninstall-progress-modal">
      <div class="modal">
        <div class="modal-header">
          <div class="modal-title">卸载 OpenClaw</div>
          <div class="modal-status" id="uninstall-status">正在卸载...</div>
          <div class="modal-progress"><div class="modal-progress-bar" id="uninstall-bar"></div></div>
        </div>
        <div class="modal-log" id="uninstall-log"></div>
        <div class="modal-footer"><button class="btn btn-sm" id="uninstall-close" disabled>关闭</button></div>
      </div>
    </div>

    <!-- Channel Members Modal -->
    <div class="modal-overlay" id="channel-members-modal">
      <div class="modal" style="width:480px;">
        <div class="modal-header"><div class="modal-title" id="channel-members-title">成员列表</div></div>
        <div class="modal-body" id="channel-members-body" style="max-height:400px;overflow-y:auto;">
          <div style="text-align:center;padding:20px;color:var(--text-dim);">加载中...</div>
        </div>
        <div class="modal-footer">
          <button class="btn btn-sm" id="ch-members-close">关闭</button>
        </div>
      </div>
    </div>

    <!-- Channel Edit Modal -->
    <div class="modal-overlay" id="channel-edit-modal">
      <div class="modal" style="width:480px;">
        <div class="modal-header"><div class="modal-title" id="channel-edit-title">配置通道</div></div>
        <div class="modal-body" id="channel-edit-body"></div>
        <div class="modal-footer">
          <button class="btn btn-sm" id="ch-edit-cancel">取消</button>
          <button class="btn btn-sm btn-blue" id="ch-edit-save">保存</button>
        </div>
      </div>
    </div>
  </div>`);

  currentPage = page;
  bindEvents(page);
  return page;
}

function bindEvents(page: HTMLElement) {
  // === Port edit (local staging) ===
  page.querySelector("#btn-edit-port")?.addEventListener("click", () => {
    (page.querySelector("#port-display") as HTMLElement).style.display = "none";
    (page.querySelector("#port-edit") as HTMLElement).style.display = "flex";
    (page.querySelector("#port-input") as HTMLInputElement).focus();
  });
  page.querySelector("#btn-port-cancel")?.addEventListener("click", () => {
    (page.querySelector("#port-display") as HTMLElement).style.display = "flex";
    (page.querySelector("#port-edit") as HTMLElement).style.display = "none";
  });
  page.querySelector("#btn-port-ok")?.addEventListener("click", () => {
    const val = parseInt((page.querySelector("#port-input") as HTMLInputElement).value.trim());
    if (isNaN(val) || val < 1024 || val > 65535) { showAlert("端口号需在 1024-65535 之间"); return; }
    pending.gateway.port = val;
    (page.querySelector("#gw-port") as HTMLElement).textContent = String(val);
    (page.querySelector("#port-display") as HTMLElement).style.display = "flex";
    (page.querySelector("#port-edit") as HTMLElement).style.display = "none";
    markDirty();
  });

  // === Mode switch (local staging) ===
  onDropdownChange("gw-mode-select", (mode) => {
    const remotePanel = page.querySelector("#remote-settings") as HTMLElement;
    const hint = page.querySelector("#gw-mode-hint") as HTMLElement;
    pending.gateway.mode = mode;
    if (mode === "local") {
      pending.gateway.bind = "loopback";
      remotePanel.style.display = "none";
      updateGatewayAuthUi(page, pending.gateway["auth.mode"] || gwInfo.auth_mode || "token", false);
      hint.textContent = "仅本机可访问 Gateway，飞书/钉钉/企微/QQ等渠道不受影响";
    } else {
      if (!pending.gateway.bind || pending.gateway.bind === "loopback") {
        pending.gateway.bind = gwInfo.bind !== "loopback" ? gwInfo.bind : "lan";
        setDropdownValue("gw-bind-select", pending.gateway.bind);
      }
      remotePanel.style.display = "block";
      const authMode = pending.gateway["auth.mode"] || gwInfo.auth_mode || "token";
      updateGatewayAuthUi(page, authMode, true);
      hint.textContent = "允许其他设备通过网络连接 Gateway（WebUI、IDE 等）";
    }
    markDirty();
  });

  // === Remote sub-settings (local staging) ===
  onDropdownChange("gw-bind-select", (val) => {
    pending.gateway.bind = val;
    markDirty();
  });
  onDropdownChange("gw-auth-select", (val) => {
    pending.gateway["auth.mode"] = val;
    updateGatewayAuthUi(page, val, pending.gateway.mode ? pending.gateway.mode === "remote" : isRemoteMode());
    markDirty();
  });

  // === Token toggle & copy ===
  page.querySelector("#btn-toggle-token-main")?.addEventListener("click", () => {
    if (!gwInfo.token) return;
    tokenVisible = !tokenVisible;
    (page.querySelector("#gw-token-main") as HTMLElement).textContent = tokenVisible ? gwInfo.token : maskToken(gwInfo.token);
    (page.querySelector("#btn-toggle-token-main") as HTMLElement).textContent = tokenVisible ? "隐藏" : "显示";
  });
  page.querySelector("#btn-copy-token")?.addEventListener("click", () => {
    if (!gwInfo.token) return;
    navigator.clipboard.writeText(gwInfo.token).then(() => {
      const btn = page.querySelector("#btn-copy-token") as HTMLElement;
      btn.textContent = "已复制";
      setTimeout(() => { btn.textContent = "复制"; }, 1500);
    });
  });

  // === Password edit (local staging) ===
  page.querySelector("#btn-edit-password")?.addEventListener("click", () => {
    (page.querySelector("#pw-display") as HTMLElement).style.display = "none";
    (page.querySelector("#pw-edit") as HTMLElement).style.display = "flex";
    (page.querySelector("#pw-input") as HTMLInputElement).focus();
  });
  page.querySelector("#btn-pw-cancel")?.addEventListener("click", () => {
    (page.querySelector("#pw-display") as HTMLElement).style.display = "flex";
    (page.querySelector("#pw-edit") as HTMLElement).style.display = "none";
  });
  page.querySelector("#btn-pw-ok")?.addEventListener("click", () => {
    const val = (page.querySelector("#pw-input") as HTMLInputElement).value;
    if (!val) { showAlert("密码不能为空"); return; }
    pending.gateway["auth.password"] = val;
    (page.querySelector("#pw-display") as HTMLElement).style.display = "flex";
    (page.querySelector("#pw-edit") as HTMLElement).style.display = "none";
    (page.querySelector("#gw-password") as HTMLElement).textContent = "••••••（已修改）";
    markDirty();
  });

  // === Tools profile (local staging) ===
  onDropdownChange("tools-profile-select", (val) => {
    pending.toolsProfile = val;
    (page.querySelector("#tools-profile-hint") as HTMLElement).textContent = toolsProfileHint(val);
    markDirty();
  });

  // === Sessions visibility (local staging) ===
  onDropdownChange("sessions-visibility-select", (val) => {
    pending.sessionsVisibility = val;
    markDirty();
  });

  // === Open config directory (immediate, no save needed) ===
  page.querySelector("#btn-open-config")?.addEventListener("click", async () => {
    try {
      const { homeDir } = await import("@tauri-apps/api/path");
      let dir = gwInfo.config_path?.replace(/[/\\][^/\\]+$/, "");
      if (!dir) dir = (await homeDir()) + ".openclaw";
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("open_directory", { path: dir });
    } catch (e) {
      showAlert(`无法打开目录: ${e}`);
    }
  });

  // === Save bar ===
  page.querySelector("#btn-save-all")?.addEventListener("click", () => saveAll(page));
  page.querySelector("#btn-discard")?.addEventListener("click", () => discardAll(page));

  // === Uninstall ===
  page.querySelector("#btn-uninstall")?.addEventListener("click", () => {
    page.querySelector("#uninstall-confirm-modal")?.classList.add("open");
  });
  page.querySelector("#uninstall-cancel")?.addEventListener("click", () => {
    page.querySelector("#uninstall-confirm-modal")?.classList.remove("open");
  });

  page.querySelector("#uninstall-cleanup")?.addEventListener("change", (e) => {
    const warn = page.querySelector("#uninstall-cleanup-warn") as HTMLElement;
    if (warn) warn.style.display = (e.target as HTMLInputElement).checked ? "block" : "none";
  });
  page.querySelector("#uninstall-confirm")?.addEventListener("click", () => {
    const cleanup = (page.querySelector("#uninstall-cleanup") as HTMLInputElement)?.checked || false;
    page.querySelector("#uninstall-confirm-modal")?.classList.remove("open");
    doUninstall(page, cleanup);
  });
  page.querySelector("#uninstall-close")?.addEventListener("click", () => {
    page.querySelector("#uninstall-progress-modal")?.classList.remove("open");
  });


  // === Channels ===
  page.querySelector("#btn-add-channel")?.addEventListener("click", () => {
    const type = getDropdownValue("new-channel-type") || "feishu";
    if (channelsConfig[type]) {
      showAlert(`通道「${CHANNEL_TYPES.find(t => t.value === type)?.label || type}」已存在，请直接编辑`);
      return;
    }
    openChannelEditModal(page, type, true);
  });

  bindChannelActions(page);

  // Channel edit modal
  page.querySelector("#ch-edit-cancel")?.addEventListener("click", () => {
    page.querySelector("#channel-edit-modal")?.classList.remove("open");
  });

  page.querySelector("#ch-edit-save")?.addEventListener("click", () => saveChannelEdit(page));

  // Channel members modal
  page.querySelector("#ch-members-close")?.addEventListener("click", () => {
    page.querySelector("#channel-members-modal")?.classList.remove("open");
  });

}

let _editingChannelKey = "";

function openChannelEditModal(page: HTMLElement, chKey: string, isNew: boolean) {
  _editingChannelKey = chKey;
  const typeDef = CHANNEL_TYPES.find(t => t.value === chKey);
  const label = typeDef?.label || chKey;
  const existing = channelsConfig[chKey] || {};
  const accounts = existing.accounts as Record<string, Record<string, unknown>> | undefined;
  const mainAccount = accounts?.main || {};

  (page.querySelector("#channel-edit-title") as HTMLElement).textContent = isNew ? `添加${label}通道` : `配置${label}通道`;

  let html = "";
  const fields = typeDef?.fields || [];
  const body = page.querySelector("#channel-edit-body") as HTMLElement;

  if (typeDef?.plugin) {
    const safePluginName = escapeHtml(typeDef.plugin);
    const installed = pluginStatus[typeDef.plugin];
    if (installed) {
      html += `<div style="padding:10px 14px;margin-bottom:14px;background:rgba(76,175,80,0.08);border:1px solid rgba(76,175,80,0.2);border-radius:8px;font-size:12px;color:var(--green);line-height:1.5;">
        ✓ 插件 <code style="background:var(--code-bg);padding:1px 6px;border-radius:3px;">${safePluginName}</code> 已安装
      </div>`;
    } else {
      html += `<div id="ch-edit-plugin-hint" style="padding:10px 14px;margin-bottom:14px;background:rgba(255,200,0,0.08);border:1px solid rgba(255,200,0,0.2);border-radius:8px;font-size:12px;color:var(--yellow);line-height:1.5;">
        需要先安装插件: <code style="background:var(--code-bg);padding:1px 6px;border-radius:3px;">${safePluginName}</code>
        <button class="btn btn-sm btn-green" id="ch-edit-install-plugin" data-plugin="${safePluginName}" style="margin-left:10px;font-size:11px;padding:2px 10px;">安装插件</button>
      </div>`;
    }
  }

  for (const field of fields) {
    const val = (mainAccount[field.key] as string) || (existing[field.key] as string) || "";
    html += `<div style="margin-bottom:12px;">
      <label style="font-size:13px;color:var(--text-dim);display:block;margin-bottom:4px;">${escapeHtml(field.label)}</label>
      <input class="ch-field-input" data-field="${escapeHtml(field.key)}" type="${field.secret ? "password" : "text"}" value="${escapeHtml(val)}" placeholder="${escapeHtml(field.placeholder)}"
        style="width:100%;padding:8px 12px;border:1px solid var(--card-border);border-radius:6px;background:var(--code-bg);color:var(--text);font-size:14px;outline:none;font-family:monospace;">
    </div>`;
  }

  html += `<div>
    <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-dim);cursor:pointer;">
      <input type="checkbox" id="ch-edit-enabled" ${existing.enabled !== false ? "checked" : ""}> 启用此通道
    </label>
  </div>`;

  body.innerHTML = html;
  page.querySelector("#channel-edit-modal")?.classList.add("open");

  // 绑定弹窗内的安装插件按钮
  const installBtn = page.querySelector("#ch-edit-install-plugin") as HTMLButtonElement | null;
  if (installBtn) {
    installBtn.addEventListener("click", async () => {
      const plugin = installBtn.dataset.plugin!;
      await doInstallPlugin(page, plugin);
    });
  }
}

async function saveChannelEdit(page: HTMLElement) {
  const chKey = _editingChannelKey;
  if (!chKey) return;

  const typeDef = CHANNEL_TYPES.find(t => t.value === chKey);
  const fields = typeDef?.fields || [];
  const enabled = (page.querySelector("#ch-edit-enabled") as HTMLInputElement).checked;

  const existing = channelsConfig[chKey] || {};
  const newConf: ChannelConfig = { ...existing, enabled };

  // Collect field values into accounts.main (OpenClaw convention)
  const accountFields: Record<string, string> = {};
  let hasAccountField = false;
  page.querySelectorAll(".ch-field-input").forEach(input => {
    const inp = input as HTMLInputElement;
    const key = inp.dataset.field!;
    const val = inp.value.trim();
    if (val) {
      accountFields[key] = val;
      hasAccountField = true;
    }
  });

  if (hasAccountField) {
    if (!newConf.accounts || typeof newConf.accounts !== "object") {
      newConf.accounts = {};
    }
    const accounts = newConf.accounts as Record<string, Record<string, unknown>>;
    accounts.main = { ...(accounts.main || {}), ...accountFields };
  } else {
    for (const [k, v] of Object.entries(accountFields)) {
      (newConf as Record<string, unknown>)[k] = v;
    }
  }

  channelsConfig[chKey] = newConf;
  page.querySelector("#channel-edit-modal")?.classList.remove("open");
  refreshChannelsList(page);
  await saveChannelsConfig();
}

function refreshChannelsList(page: HTMLElement) {
  const list = page.querySelector("#channels-list") as HTMLElement;
  if (list) {
    list.innerHTML = buildChannelsList();
    bindChannelActions(page);
  }
}

function bindChannelActions(page: HTMLElement) {
  page.querySelectorAll("[data-ch-action]").forEach(btn => {
    const b = btn as HTMLElement;
    b.addEventListener("click", async (e) => {
      e.stopPropagation();
      const action = b.dataset.chAction!;
      const key = b.dataset.chKey!;
      if (action === "edit") {
        openChannelEditModal(page, key, false);
      } else if (action === "install-plugin") {
        const typeDef = CHANNEL_TYPES.find(t => t.value === key);
        if (typeDef?.plugin) {
          await doInstallPlugin(page, typeDef.plugin);
        }
      } else if (action === "toggle") {
        const ch = channelsConfig[key];
        if (ch) ch.enabled = ch.enabled === false;
        refreshChannelsList(page);
        await saveChannelsConfig();
      } else if (action === "members") {
        openChannelMembersModal(page, key);
      } else if (action === "delete") {
        const label = CHANNEL_TYPES.find(t => t.value === key)?.label || key;
        if (!await showConfirm(`确定移除通道「${label}」？`)) return;
        delete channelsConfig[key];
        refreshChannelsList(page);
        await saveChannelsConfig();
      }
    });
  });
}

async function openChannelMembersModal(page: HTMLElement, chKey: string) {
  const label = CHANNEL_TYPES.find(t => t.value === chKey)?.label || chKey;
  const titleEl = page.querySelector("#channel-members-title") as HTMLElement;
  const bodyEl = page.querySelector("#channel-members-body") as HTMLElement;
  titleEl.textContent = `${label} — 成员列表`;
  bodyEl.innerHTML = `<div style="text-align:center;padding:20px;color:var(--text-dim);">加载中...</div>`;
  page.querySelector("#channel-members-modal")?.classList.add("open");

  try {
    const [pairingData, allowFromList] = await Promise.all([
      api.readChannelPairing(chKey),
      api.readChannelAllowFrom(chKey),
    ]);
    const pendingRequests = pairingData.requests || [];
    const approvedIds = new Set(allowFromList.map(m => m.id));

    interface MemberItem { id: string; name: string; approved: boolean; code?: string; accountId?: string }
    const members: MemberItem[] = [];

    // Approved members from allowFrom
    for (const m of allowFromList) {
      const matchReq = pendingRequests.find(r => r.id === m.id);
      const displayName = matchReq?.meta?.name || ("***" + m.id.slice(-6));
      members.push({ id: m.id, name: displayName, approved: true, accountId: m.accountId });
    }
    // Pending requests (not yet approved)
    for (const r of pendingRequests) {
      if (!approvedIds.has(r.id)) {
        members.push({ id: r.id, name: r.meta?.name || r.id, approved: false, code: r.code });
      }
    }

    if (!members.length) {
      bodyEl.innerHTML = `<div style="text-align:center;padding:20px;color:var(--text-dim);">暂无成员</div>`;
      return;
    }
    bodyEl.innerHTML = members.map(m => {
      const safeName = escapeHtml(m.name);
      const safeId = escapeHtml(m.id);
      const safeCode = escapeHtml(m.code || "");
      const safeAccountId = m.accountId ? escapeHtml(m.accountId) : "";
      const safeChannelKey = escapeHtml(chKey);
      const statusBadge = m.approved
        ? `<span style="font-size:11px;padding:1px 8px;border-radius:4px;background:rgba(76,175,80,0.15);color:var(--green);">已通过</span>`
        : `<span style="font-size:11px;padding:1px 8px;border-radius:4px;background:rgba(255,200,0,0.12);color:var(--yellow);">待批准</span>`;
      const approveBtn = m.approved
        ? ""
        : `<button class="btn btn-sm btn-green" data-member-approve="${safeCode}" data-member-ch="${safeChannelKey}">通过</button>`;
      const accountTag = m.accountId ? `<span style="font-size:11px;color:var(--text-dim);">${safeAccountId}</span>` : "";
      return `<div style="display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid var(--card-border);">
        <div style="display:flex;flex-direction:column;gap:4px;">
          <div style="display:flex;align-items:center;gap:6px;">
            <span style="font-size:14px;font-weight:500;">${safeName}</span>
            ${accountTag}
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          ${statusBadge}
          ${approveBtn}
          <button class="btn btn-sm" style="color:var(--red);" data-member-remove="${safeId}" data-member-ch="${safeChannelKey}">移除</button>
        </div>
      </div>`;
    }).join("");

    bodyEl.querySelectorAll("[data-member-approve]").forEach(btn => {
      btn.addEventListener("click", async () => {
        const code = (btn as HTMLElement).dataset.memberApprove!;
        const ch = (btn as HTMLElement).dataset.memberCh!;
        (btn as HTMLButtonElement).disabled = true;
        (btn as HTMLButtonElement).textContent = "处理中...";
        try {
          await api.approveChannelPairing(ch, code);
          openChannelMembersModal(page, ch);
        } catch (e) {
          showAlert(`批准失败: ${e}`);
          (btn as HTMLButtonElement).disabled = false;
          (btn as HTMLButtonElement).textContent = "通过";
        }
      });
    });

    bodyEl.querySelectorAll("[data-member-remove]").forEach(btn => {
      btn.addEventListener("click", async () => {
        const userId = (btn as HTMLElement).dataset.memberRemove!;
        const ch = (btn as HTMLElement).dataset.memberCh!;
        const memberName = members.find(m => m.id === userId)?.name || userId;
        if (!await showConfirm(`确定移除成员「${memberName}」？`)) return;
        try {
          await api.removeChannelPairing(ch, userId);
          openChannelMembersModal(page, ch);
        } catch (e) {
          showAlert(`移除失败: ${e}`);
        }
      });
    });
  } catch (e) {
    bodyEl.innerHTML = `<div style="text-align:center;padding:20px;color:var(--red);">加载失败: ${escapeHtml(String(e))}</div>`;
  }
}

async function checkAllPlugins() {
  if (!gwApi.isConnected) return;
  try {
    const result = await gwApi.channelsStatus() as { channelOrder?: string[] };
    const loadedChannels = new Set(result.channelOrder || []);
    // Also check plugins.installs from config for installed-but-not-loaded plugins
    const installs = (openclawConfig?.plugins as Record<string, unknown>)?.installs as Record<string, unknown> | undefined;
    for (const t of CHANNEL_TYPES) {
      if (t.plugin) {
        pluginStatus[t.plugin] = loadedChannels.has(t.value) || !!installs?.[t.value];
      }
    }
  } catch {
    // Fallback: check config plugins.installs
    const installs = (openclawConfig?.plugins as Record<string, unknown>)?.installs as Record<string, unknown> | undefined;
    for (const t of CHANNEL_TYPES) {
      if (t.plugin) {
        pluginStatus[t.plugin] = !!installs?.[t.value];
      }
    }
  }
}

function showRemoteInstallHint(page: HTMLElement, pluginName: string) {
  page.querySelector("#channel-edit-modal")?.classList.remove("open");

  const statusEl = page.querySelector("#uninstall-status") as HTMLElement;
  const barEl = page.querySelector("#uninstall-bar") as HTMLElement;
  const logEl = page.querySelector("#uninstall-log") as HTMLElement;
  const closeBtn = page.querySelector("#uninstall-close") as HTMLButtonElement;
  const titleEl = page.querySelector("#uninstall-progress-modal .modal-title") as HTMLElement;

  page.querySelector("#uninstall-progress-modal")!.classList.add("open");
  titleEl.textContent = `安装插件 ${pluginName}`;
  statusEl.textContent = "远程模式 — 请在服务器上手动安装";
  statusEl.className = "modal-status";
  barEl.style.width = "100%";
  barEl.classList.remove("done");
  const cmd = `npm install -g ${pluginName}`;
  logEl.textContent = `当前为远程连接，无法本地安装插件。\n请在 Gateway 所在服务器上执行以下命令：\n\n  ${cmd}\n\n安装完成后重启 Gateway 即可生效。`;
  closeBtn.disabled = false;
}

async function doInstallPlugin(page: HTMLElement, pluginName: string) {
  if (isRemoteConnection()) {
    showRemoteInstallHint(page, pluginName);
    return;
  }

  page.querySelector("#channel-edit-modal")?.classList.remove("open");

  const statusEl = page.querySelector("#uninstall-status") as HTMLElement;
  const barEl = page.querySelector("#uninstall-bar") as HTMLElement;
  const logEl = page.querySelector("#uninstall-log") as HTMLElement;
  const closeBtn = page.querySelector("#uninstall-close") as HTMLButtonElement;
  const titleEl = page.querySelector("#uninstall-progress-modal .modal-title") as HTMLElement;

  page.querySelector("#uninstall-progress-modal")!.classList.add("open");
  titleEl.textContent = `安装插件 ${pluginName}`;
  statusEl.textContent = "正在安装...";
  statusEl.className = "modal-status";
  barEl.style.width = "5%";
  barEl.classList.remove("done");
  logEl.textContent = "";
  closeBtn.disabled = true;

  unlistenPluginInstall?.();
  const unlisten = await api.onPluginInstallProgress((p) => {
    if (p.line) { logEl.textContent += p.line + "\n"; logEl.scrollTop = logEl.scrollHeight; }
    barEl.style.width = `${p.progress}%`;
    if (p.done) {
      barEl.style.width = "100%";
      if (p.success) {
        barEl.classList.add("done");
        statusEl.textContent = "安装完成";
        statusEl.className = "modal-status done";
        pluginStatus[pluginName] = true;
        refreshChannelsList(page);
      } else {
        statusEl.textContent = "安装失败";
        statusEl.className = "modal-status error";
      }
      closeBtn.disabled = false;
    }
  });
  unlistenPluginInstall = unlisten;

  try {
    const success = await api.installOpenclawPlugin(pluginName);
    if (closeBtn.disabled) {
      barEl.style.width = "100%";
      if (success) {
        barEl.classList.add("done");
        statusEl.textContent = "安装完成";
        statusEl.className = "modal-status done";
        pluginStatus[pluginName] = true;
        refreshChannelsList(page);
      } else {
        statusEl.textContent = "安装失败";
        statusEl.className = "modal-status error";
      }
      closeBtn.disabled = false;
    }
  } catch (e) {
    statusEl.textContent = `安装出错: ${e}`;
    statusEl.className = "modal-status error";
    closeBtn.disabled = false;
  }
}

async function saveChannelsConfig() {
  if (!gwApi.isConnected) { showAlert("OpenClaw 未连接，无法保存"); return; }
  try {
    await gwApi.configPatch({ channels: { ...channelsConfig } });
    await refreshState();
    syncFromGlobal();
  } catch (e) {
    showAlert(`保存通道配置失败: ${e}`);
  }
}

async function saveAll(page: HTMLElement) {
  const saveBtn = page.querySelector("#btn-save-all") as HTMLButtonElement;
  saveBtn.disabled = true;
  saveBtn.textContent = "保存中...";

  try {
    // Gateway config: write to local file via Tauri commands (only available in local mode, GW stopped)
    const gwEntries = Object.entries(pending.gateway).filter(([, v]) => v !== undefined);
    if (gwEntries.length) {
      for (const [key, val] of gwEntries) {
        await api.updateGatewayConfig(key, String(val));
      }
      invalidateLocalConfigCache();
    }

    // Tools/sessions config: write via WS RPC (requires GW connected)
    if (pending.toolsProfile || pending.sessionsVisibility) {
      if (!gwApi.isConnected) {
        showAlert("OpenClaw 未连接，无法保存工具权限配置");
        saveBtn.disabled = false;
        saveBtn.textContent = "保存";
        return;
      }
      const toolsPatch: Record<string, unknown> = {};
      if (pending.toolsProfile) toolsPatch.profile = pending.toolsProfile;
      if (pending.sessionsVisibility) toolsPatch.sessions = { visibility: pending.sessionsVisibility };
      await gwApi.configPatch({ tools: toolsPatch });
      openclawConfig = await gwApi.configGet();
    }

    await refreshState();
    syncFromGlobal();
    resetPending();
    (page.querySelector("#save-bar") as HTMLElement).style.display = "none";
    saveBtn.textContent = "保存";
    saveBtn.disabled = false;
  } catch (e) {
    showAlert(`保存失败: ${e}`);
    saveBtn.textContent = "保存";
    saveBtn.disabled = false;
  }
}

async function discardAll(_page: HTMLElement) {
  resetPending();
  tokenVisible = false;
  invalidateLocalConfigCache();
  await refreshState();
  syncFromGlobal();
  loadChannelsConfig();
  rebuildCurrentPage();
}

async function doUninstall(page: HTMLElement, cleanup = false) {
  const statusEl = page.querySelector("#uninstall-status") as HTMLElement;
  const barEl = page.querySelector("#uninstall-bar") as HTMLElement;
  const logEl = page.querySelector("#uninstall-log") as HTMLElement;
  const closeBtn = page.querySelector("#uninstall-close") as HTMLButtonElement;

  page.querySelector("#uninstall-progress-modal")!.classList.add("open");
  statusEl.textContent = "正在卸载...";
  statusEl.className = "modal-status";
  barEl.style.width = "10%";
  barEl.classList.remove("done");
  logEl.textContent = "";
  closeBtn.disabled = true;

  unlistenUninstall?.();
  const unlisten = await api.onUninstallProgress((p: InstallProgress) => {
    if (p.line) { logEl.textContent += p.line + "\n"; logEl.scrollTop = logEl.scrollHeight; }
    barEl.style.width = `${p.progress}%`;
    if (p.done) {
      barEl.style.width = "100%";
      if (p.success) { barEl.classList.add("done"); statusEl.textContent = "卸载完成"; statusEl.className = "modal-status done"; }
      else { statusEl.textContent = "卸载失败"; statusEl.className = "modal-status error"; }
      closeBtn.disabled = false;
      refreshOpenclawInfo(page);
    }
  });
  unlistenUninstall = unlisten;

  try {
    const success = await api.uninstallPackage(getPackageName());
    if (success && cleanup) {
      logEl.textContent += "\n正在清理用户数据...\n";
      try {
        const msg = await api.cleanupUserData();
        logEl.textContent += msg + "\n";
      } catch (e) {
        logEl.textContent += `清理用户数据失败: ${e}\n`;
      }
      logEl.scrollTop = logEl.scrollHeight;
    }
    if (closeBtn.disabled) {
      barEl.style.width = "100%";
      if (success) { barEl.classList.add("done"); statusEl.textContent = cleanup ? "卸载完成，用户数据已清理" : "卸载完成"; statusEl.className = "modal-status done"; }
      else { statusEl.textContent = "卸载失败"; statusEl.className = "modal-status error"; }
      closeBtn.disabled = false;
      await refreshOpenclawInfo(page);
    }
  } catch (e) { statusEl.textContent = `卸载出错: ${e}`; statusEl.className = "modal-status error"; closeBtn.disabled = false; }
}

async function refreshOpenclawInfo(page: HTMLElement) {
  await refreshState();
  syncFromGlobal();
  const infoEl = page.querySelector("#settings-openclaw-info") as HTMLElement;
  const actionsEl = page.querySelector("#settings-openclaw-actions") as HTMLElement;
  if (infoEl) {
    infoEl.innerHTML = getOpenclawInfoHtml();
  }
  if (actionsEl) {
    actionsEl.innerHTML = status.installed
      ? `<button class="btn btn-sm" style="color:var(--red);border-color:var(--warn-border);" id="btn-uninstall">卸载</button>`
      : `<span style="font-size:13px;color:var(--green);">✓ 已成功卸载</span>`;
    page.querySelector("#btn-uninstall")?.addEventListener("click", () => {
      page.querySelector("#uninstall-confirm-modal")?.classList.add("open");
    });
  }
}

let _rebuilding = false;
let _rebuildQueued = false;

async function rebuildCurrentPage() {
  if (_rebuilding) { _rebuildQueued = true; return; }
  _rebuilding = true;
  try {
    syncFromGlobal();
    if (gwApi.isConnected) {
      loadChannelsConfig();
      await checkAllPlugins();
    }
    const target = currentPage;
    if (!target?.parentElement) { _rebuilding = false; return; }
    const fresh = buildPage();
    target.parentElement.replaceChild(fresh, target);
    const mc = fresh.querySelector("#models-section-container");
    if (mc) {
      const section = await renderModelsSection(gwApi.isConnected ? openclawConfig : undefined);
      mc.appendChild(section);
      injectModelsGwTag(mc as HTMLElement);
    }
  } catch { /* ignore */ }
  _rebuilding = false;
  if (_rebuildQueued) {
    _rebuildQueued = false;
    rebuildCurrentPage();
  }
}

export async function render(): Promise<HTMLElement> {
  tokenVisible = false;
  resetPending();
  channelsConfig = {};
  syncFromGlobal();

  const page = buildPage();

  // 嵌入模型配置区块
  const container = page.querySelector("#models-section-container");
  if (container) {
    renderModelsSection(gwApi.isConnected ? openclawConfig : undefined).then(section => {
      if (container.parentElement) {
        container.appendChild(section);
        injectModelsGwTag(container as HTMLElement);
      }
    });
  }

  // 本地模式：预加载本地配置文件缓存
  if (!isRemoteConnection()) {
    loadLocalConfig().catch(() => {});
  }

  // 如果已连接，异步加载完整配置后刷新
  if (gwApi.isConnected) {
    (async () => {
      try {
        openclawConfig = await gwApi.configGet();
        syncFromGlobal();
        loadChannelsConfig();
        await checkAllPlugins();
        const parent = page.parentElement;
        if (parent) {
          const fresh = buildPage();
          parent.replaceChild(fresh, page);
          const mc = fresh.querySelector("#models-section-container");
          if (mc) {
            const section = await renderModelsSection(openclawConfig);
            mc.appendChild(section);
          }
        }
      } catch { /* ignore */ }
    })();
  }

  // 订阅全局状态变化，自动重建页面
  let prevConnected = getState().connected;
  unsubState?.();
  unsubState = subscribe((s) => {
    if (s.connected !== prevConnected) {
      prevConnected = s.connected;
      rebuildCurrentPage();
    }
  });

  return page;
}

export function cleanup() {
  unlistenUninstall?.();
  unlistenUninstall = null;
  unlistenPluginInstall?.();
  unlistenPluginInstall = null;
  unsubState?.();
  unsubState = null;
  currentPage = null;
  invalidateLocalConfigCache();
  cleanupModels();
}
