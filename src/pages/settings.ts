import { api, gwApi, type OpenClawStatus, type GatewayInfo, type InstallProgress } from "../lib/api";
import { renderDropdown, onDropdownChange, getDropdownValue } from "../lib/dropdown";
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
let channelsDirty = false;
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
  guide?: string[];
  guideFooter?: string;
  desc?: string;
  pairingChannel?: string;
  cliCommand?: string;
}

const CHANNEL_TYPES: ChannelTypeDef[] = [
  {
    value: "feishu", label: "飞书", plugin: "@larksuite/openclaw-lark",
    desc: "飞书/Lark 企业消息集成，支持文档、多维表格、日历等飞书生态能力",
    pairingChannel: "feishu",
    cliCommand: "npx -y @larksuite/openclaw-lark install && npx -y @larksuite/openclaw-lark doctor --fix",
    guide: [
      '前往 <a href="https://open.feishu.cn/app" target="_blank" rel="noopener" style="color:var(--blue);">飞书开放平台</a>，创建企业自建应用，在「应用能力」中添加机器人能力',
      "在「凭证与基础信息」页面获取 App ID 和 App Secret",
      '进入「权限管理」，参照 <a href="https://open.larkoffice.com/document/server-docs/application-scope/scope-list" target="_blank" rel="noopener" style="color:var(--blue);">权限列表</a> 开通所需权限（im:message 等）',
      "进入「事件订阅」，选择「使用长连接（WebSocket）」模式，订阅「接收消息」和「卡片回调」事件",
      "将 App ID 和 App Secret 填入下方表单，保存后发消息给机器人获取配对码",
      "在「成员列表」中粘贴配对码完成绑定",
    ],
    guideFooter: '国际版 Lark 用户请将域名切换为 lark。详细教程：<a href="https://bytedance.larkoffice.com/docx/MFK7dDFLFoVlOGxWCv5cTXKmnMh" target="_blank" rel="noopener" style="color:var(--blue);">OpenClaw 飞书官方插件使用指南</a>',
    fields: [
      { key: "appId", label: "App ID", placeholder: "cli_xxxxxxxxxx" },
      { key: "appSecret", label: "App Secret", placeholder: "飞书应用密钥", secret: true },
      { key: "domain", label: "域名", placeholder: "feishu（国际版选 lark，可选）" },
    ],
  },
  {
    value: "dingtalk", label: "钉钉", plugin: "@dingtalk-real-ai/dingtalk-connector",
    desc: "钉钉企业内部应用 + 机器人 Stream 模式接入",
    pairingChannel: "dingtalk-connector",
    guide: [
      '前往 <a href="https://open-dev.dingtalk.com/" target="_blank" rel="noopener" style="color:var(--blue);">钉钉开放平台</a> 创建企业内部应用，并添加机器人能力',
      "消息接收模式必须选择 Stream 模式，不要选 Webhook",
      "在「凭证与基础信息」页面复制 Client ID 和 Client Secret",
      "在「权限管理」中至少确认已开通 Card.Streaming.Write、Card.Instance.Write、qyapi_robot_sendmsg",
      "在钉钉侧发布应用版本，并确认应用可见范围包含测试成员",
      "保存后在钉钉中向机器人发消息，获取配对码，在「成员列表」中完成绑定",
    ],
    fields: [
      { key: "clientId", label: "Client ID (AppKey)", placeholder: "dingxxxxxxxxxx" },
      { key: "clientSecret", label: "Client Secret (AppSecret)", placeholder: "钉钉应用密钥", secret: true },
      { key: "robotCode", label: "Robot Code", placeholder: "机器人编码（可选）" },
    ],
  },
  {
    value: "wecom", label: "企微", plugin: "@wecom/wecom-openclaw-plugin",
    desc: "企业微信智能机器人接入，支持长连接模式",
    cliCommand: "npx -y @wecom/wecom-openclaw-cli install && npx -y @wecom/wecom-openclaw-cli doctor --fix",
    guide: [
      "打开企业微信客户端，进入工作台->智能机器人，点击创建机器人->手动创建",
      "进入创建页面后，选择API模式创建（页面提示「如需使用自有系统获取成员与机器人的聊天并输出回复，可切换至API模式创建」）",
      "在API配置页面，选择连接方式为「使用长连接」（无需域名/IP即可接收消息并返回结果，区别于URL回调方式）",
      "配置完成后，页面将自动生成并展示Bot ID和Secret，妥善保存该信息（后续关联OpenClaw需使用）",
      "补充配置机器人可见范围，其余项保持默认即可，API模式暂不支持预览与调试，直接保存机器人配置",
      "长连接智能机器人支持接收/发送“文字、图片、图文混排、音频、视频、文件”格式消息",
    ],
    guideFooter: '详细教程：<a href="https://open.work.weixin.qq.com/help2/pc/cat?doc_id=21657" target="_blank" rel="noopener" style="color:var(--blue);">OpenClaw 接入企业微信智能机器人</a>',
    fields: [
      { key: "botId", label: "Bot ID", placeholder: "智能机器人 Bot ID" },
      { key: "secret", label: "Secret", placeholder: "智能机器人 Secret", secret: true },
    ],
  },
  {
    value: "qq", label: "QQ", plugin: "@sliverp/qqbot@latest",
    desc: "内置 QQ 机器人接入能力，通过 QQ 开放平台快速启用",
    guide: [
      '使用手机 QQ 扫描二维码，<a href="https://q.qq.com/qqbot/openclaw/login.html" target="_blank" rel="noopener" style="color:var(--blue);">打开 QQ 机器人开放平台</a> 完成注册登录',
      "点击「创建机器人」，设置机器人名称和头像",
      "创建完成后，在机器人详情页复制 AppID 和 AppSecret（AppSecret 仅显示一次，请妥善保存）",
      "将 AppID 和 AppSecret 填入下方表单，保存后 Gateway 自动重载生效",
    ],
    fields: [
      { key: "appId", label: "AppID", placeholder: "如 1903224859" },
      { key: "appSecret", label: "AppSecret", placeholder: "如 cisldqspngYlyPdc", secret: true },
    ],
  },
  // {
  //   value: "telegram", label: "Telegram",
  //   desc: "通过 BotFather 创建机器人，用 Bot Token 接入",
  //   guide: [
  //     '在 Telegram 中搜索 <a href="https://t.me/BotFather" target="_blank" rel="noopener" style="color:var(--blue);">@BotFather</a>，发送 /newbot 创建机器人',
  //     "按提示设置机器人名称和用户名，成功后 BotFather 会返回 Bot Token",
  //     '获取你的 Telegram 用户 ID：发送消息给 <a href="https://t.me/userinfobot" target="_blank" rel="noopener" style="color:var(--blue);">@userinfobot</a> 即可查看',
  //     "将 Bot Token 和用户 ID 填入下方表单，保存即可",
  //   ],
  //   fields: [
  //     { key: "botToken", label: "Bot Token", placeholder: "123456:ABC-DEF...", secret: true },
  //     { key: "allowedUsers", label: "允许的用户 ID", placeholder: "多个用逗号分隔，如 12345, 67890" },
  //   ],
  // },
  // {
  //   value: "discord", label: "Discord",
  //   desc: "通过 Discord Developer Portal 创建 Bot 应用接入",
  //   guide: [
  //     '前往 <a href="https://discord.com/developers/applications" target="_blank" rel="noopener" style="color:var(--blue);">Discord Developer Portal</a>，点击 New Application 创建应用',
  //     "进入应用 → 左侧 Bot 页面 → 点击 Reset Token 生成 Bot Token，并开启 Message Content Intent",
  //     "左侧 OAuth2 → URL Generator，勾选 bot 权限，复制链接将 Bot 邀请到你的服务器",
  //     "将 Bot Token 和服务器 ID 填入下方表单，保存即可",
  //   ],
  //   fields: [
  //     { key: "token", label: "Bot Token", placeholder: "MTIz...", secret: true },
  //     { key: "guildId", label: "服务器 ID", placeholder: "右键服务器 → 复制服务器 ID（可选）" },
  //     { key: "channelId", label: "频道 ID", placeholder: "不填则监听所有频道（可选）" },
  //   ],
  // },
];

const GATEWAY_BIND_OPTIONS = [
  { value: "loopback", label: "本机回环 (127.0.0.1)" },
  { value: "lan", label: "局域网 (0.0.0.0)" },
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
let _deletedChannelKeys: Set<string> = new Set();
let pluginStatus: Record<string, boolean> = {};
let _pendingBindings: Record<string, string> = {};
let unlistenPluginInstall: (() => void) | null = null;

function loadChannelsConfig() {
  const raw = openclawConfig.channels as Record<string, ChannelConfig> | undefined;
  channelsConfig = raw && typeof raw === "object" && !Array.isArray(raw) ? { ...raw } : {};
}

function resetPending() {
  pending = { gateway: {} };
  dirty = false;
  channelsDirty = false;
  _deletedChannelKeys.clear();
  _pendingBindings = {};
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
  if (!token) {
    if (gwInfo.auth_mode === "none") return "当前为无认证模式";
    if (gwInfo.auth_mode === "password") return "当前为密码认证模式";
    return "未设置（首次启动时自动生成）";
  }
  return "••••••••••••••••";
}

function isRemoteMode(): boolean {
  return gwInfo.mode === "远程模式" || gwInfo.mode === "remote";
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

function injectModelsGwTag(_container: HTMLElement) {
  // Global banner handles this now — no per-section tags needed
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
  const _connected = gwApi.isConnected;
  const _remote = isRemoteConnection();
  const currentAuthMode = gwInfo.auth_mode || "token";

  // Unified disable: WS not connected → disable RPC-dependent sections
  const gwDisStyle = !_connected ? 'style="opacity:0.45;pointer-events:none;"' : "";
  const localOnlyDisStyle = _remote ? 'style="opacity:0.45;pointer-events:none;"' : "";
  // Gateway config: remote needs WS; local needs installed (can write file when stopped)
  const _gwCfgDis = (_remote && !_connected) || (!_remote && !status.installed);
  const gwCfgDisStyle = _gwCfgDis ? 'style="opacity:0.45;pointer-events:none;"' : "";
  // Global banner message
  const globalBanner = !_connected
    ? `<div id="settings-global-banner" style="padding:10px 16px;margin-bottom:16px;background:var(--warn-bg);border:1px solid var(--warn-border);border-radius:8px;font-size:13px;color:var(--yellow);display:flex;align-items:center;gap:8px;">
        <span>⚠️</span><span>${_remote ? "Gateway 未连接，部分设置不可用" : status.installed ? "Gateway 未启动，部分设置需要启动后才能修改" : "OpenClaw 未安装，请先在仪表盘安装"}</span>
      </div>`
    : "";
  const safeConfigPath = escapeHtml(gwInfo.config_path || "~/.openclaw/openclaw.json");

  const page = el(`<div style="padding-bottom:60px;">
    <h1 class="page-title">设置</h1>
    <p class="page-desc">管理模型、Gateway 和系统配置</p>

    ${globalBanner}

    <div id="models-section-container" ${gwDisStyle}></div>

    <!-- Agent 工具权限 -->
    <div class="settings-section" ${gwDisStyle}>
      <div class="settings-title">Agent 工具权限（全局默认）</div>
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
        <span>绑定通道</span>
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
      <div class="settings-title">Gateway 配置</div>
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
    <div class="settings-section">
      <div class="settings-title">配置文件</div>
      <div class="settings-group">
        <div class="setting-row">
          <div class="setting-label">openclaw.json<span id="config-path">${safeConfigPath}</span></div>
          <div class="setting-value">
            <button class="btn btn-sm" id="btn-show-config">查看内容</button>
            <button class="btn btn-sm" id="btn-open-config" ${_remote ? 'style="display:none;"' : ""}>打开目录</button>
          </div>
        </div>
        <div id="config-content-wrap" style="display:none;margin-top:8px;">
          <pre id="config-content" style="max-height:400px;overflow:auto;padding:12px;border:1px solid var(--card-border);border-radius:8px;background:var(--code-bg);color:var(--text);font-size:12px;line-height:1.6;white-space:pre-wrap;word-break:break-all;margin:0;"></pre>
        </div>
      </div>
    </div>

    <!-- OpenClaw 管理 -->
    <div class="settings-section" ${localOnlyDisStyle}>
      <div class="settings-title">OpenClaw 管理</div>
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
      <div class="modal" style="width:560px;max-height:80vh;display:flex;flex-direction:column;">
        <div class="modal-header"><div class="modal-title" id="channel-edit-title">配置通道</div></div>
        <div class="modal-body" id="channel-edit-body" style="overflow-y:auto;flex:1;"></div>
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
      remotePanel.style.display = "none";
      updateGatewayAuthUi(page, pending.gateway["auth.mode"] || gwInfo.auth_mode || "token", false);
      hint.textContent = "仅本机可访问 Gateway，飞书/钉钉/企微/QQ等渠道不受影响";
    } else {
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

  // === Show config content ===
  page.querySelector("#btn-show-config")?.addEventListener("click", async () => {
    const wrap = page.querySelector("#config-content-wrap") as HTMLElement;
    const pre = page.querySelector("#config-content") as HTMLElement;
    const btn = page.querySelector("#btn-show-config") as HTMLElement;
    if (wrap.style.display !== "none") {
      wrap.style.display = "none";
      btn.textContent = "查看内容";
      return;
    }
    btn.textContent = "加载中...";
    try {
      let config: Record<string, unknown>;
      if (gwApi.isConnected) {
        config = await gwApi.configGet();
      } else {
        config = await api.readOpenclawConfig();
      }
      pre.textContent = JSON.stringify(config, null, 2);
      wrap.style.display = "block";
      btn.textContent = "收起";
    } catch (e) {
      showAlert(`读取配置失败: ${e}`);
      btn.textContent = "查看内容";
    }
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
    flushQueuedRebuild();
  });

  page.querySelector("#ch-edit-save")?.addEventListener("click", () => saveChannelEdit(page));

  // Channel members modal
  page.querySelector("#ch-members-close")?.addEventListener("click", () => {
    page.querySelector("#channel-members-modal")?.classList.remove("open");
  });

}

let _editingChannelKey = "";


function isChannelEditModalOpen(page: HTMLElement | null): boolean {
  return !!page?.querySelector("#channel-edit-modal")?.classList.contains("open");
}

function flushQueuedRebuild() {
  if (_rebuildQueued && !_rebuilding && currentPage?.parentElement) {
    void rebuildCurrentPage();
  }
}



function buildManualModeHtml(typeDef: ChannelTypeDef | undefined, chKey: string, existing: ChannelConfig, mainAccount: Record<string, unknown>): string {
  let html = "";
  const fields = typeDef?.fields || [];

  if (typeDef?.guide?.length) {
    html += `<details style="margin-bottom:14px;border:1px solid var(--card-border);border-radius:8px;background:var(--code-bg);overflow:hidden;">
      <summary style="padding:10px 14px;cursor:pointer;font-size:13px;font-weight:500;color:var(--text);user-select:none;">接入步骤（点击展开）</summary>
      <div style="padding:6px 14px 14px;font-size:12px;color:var(--text-dim);line-height:1.8;">
        <ol style="margin:0;padding-left:18px;">
          ${typeDef.guide.map(s => `<li style="margin-bottom:4px;">${s}</li>`).join("")}
        </ol>
        ${typeDef.guideFooter ? `<div style="margin-top:8px;padding-top:8px;border-top:1px dashed var(--card-border);font-size:11px;">${typeDef.guideFooter}</div>` : ""}
      </div>
    </details>`;
  }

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

  return html;
}

async function openChannelEditModal(page: HTMLElement, chKey: string, isNew: boolean) {
  _editingChannelKey = chKey;
  const typeDef = CHANNEL_TYPES.find(t => t.value === chKey);
  const label = typeDef?.label || chKey;
  const safeChannelLabel = escapeHtml(label);
  const existing = channelsConfig[chKey] || {};
  const accounts = existing.accounts as Record<string, Record<string, unknown>> | undefined;
  const mainAccount = accounts?.main || {};
  const hasCliMode = !!typeDef?.cliCommand;

  (page.querySelector("#channel-edit-title") as HTMLElement).textContent = isNew ? `添加${label}通道` : `配置${label}通道`;

  const body = page.querySelector("#channel-edit-body") as HTMLElement;
  const saveBtn = page.querySelector("#ch-edit-save") as HTMLElement;
  let html = "";

  if (hasCliMode) {
    // Mode tabs
    const tabStyle = (active: boolean) => `padding:7px 16px;font-size:13px;cursor:pointer;border:1px solid ${active ? "var(--card-border)" : "transparent"};border-bottom:1px solid ${active ? "var(--card-bg)" : "var(--card-border)"};border-radius:${active ? "6px 6px 0 0" : "0"};background:${active ? "var(--card-bg)" : "transparent"};color:${active ? "var(--text)" : "var(--text-dim)"};font-weight:${active ? "600" : "400"};`;
    html += `<div style="display:flex;gap:0;border-bottom:1px solid var(--card-border);margin-bottom:14px;">
      <button class="ch-mode-tab" data-mode="auto" style="${tabStyle(true)}">自动配置</button>
      <button class="ch-mode-tab" data-mode="manual" style="${tabStyle(false)}">手动配置</button>
    </div>`;

    // Auto mode — local: open terminal; remote: show command to copy
    const safeCmd = escapeHtml(typeDef!.cliCommand!);
    if (isRemoteConnection()) {
      html += `<div id="ch-auto-mode">
        <div style="padding:20px 16px;">
          <div style="font-size:14px;color:var(--text);margin-bottom:8px;">请在 Gateway 服务器的终端中执行以下命令：</div>
          <div style="position:relative;margin-bottom:12px;">
            <pre id="ch-auto-cmd" style="background:var(--code-bg);border:1px solid var(--card-border);border-radius:8px;padding:12px 44px 12px 12px;font-family:'Cascadia Code','Consolas','Courier New',monospace;font-size:13px;color:var(--text);white-space:pre-wrap;word-break:break-all;margin:0;user-select:all;">${safeCmd}</pre>
            <button class="btn btn-sm" id="ch-auto-copy" style="position:absolute;top:8px;right:8px;font-size:11px;padding:2px 8px;">复制</button>
          </div>
          <div style="font-size:12px;color:var(--text-dim);line-height:1.6;">远程模式下无法直接打开终端，请通过 SSH 或其他方式登录 Gateway 所在服务器执行上述命令，完成后切换到「手动配置」填写信息。</div>
        </div>
      </div>`;
    } else {
      html += `<div id="ch-auto-mode">
        <div style="text-align:center;padding:24px 16px;">
          <div style="font-size:14px;color:var(--text);margin-bottom:8px;">自动运行${safeChannelLabel}接入工具，按提示即可完成配置</div>
          <div style="font-size:12px;color:var(--text-dim);margin-bottom:16px;">点击下方按钮将打开系统命令行窗口，请在终端中跟随提示操作</div>
          <button class="btn btn-primary" id="ch-auto-start" style="padding:8px 24px;font-size:14px;">打开命令行开始配置</button>
          <div id="ch-auto-status" style="margin-top:12px;font-size:12px;display:none;"></div>
        </div>
      </div>`;
    }

    // Manual mode (hidden)
    html += `<div id="ch-manual-mode" style="display:none;">`;
    html += buildManualModeHtml(typeDef, chKey, existing, mainAccount);

    // Agent binding + enabled checkbox in manual mode
    const channelKey = typeDef?.pairingChannel || chKey;
    const bindings = (openclawConfig.bindings || []) as { agentId?: string; match?: { channel?: string } }[];
    const currentBinding = bindings.find(b => b.match?.channel === channelKey)?.agentId || "";
    let agentOptions = '<option value="">默认（main）</option>';
    if (gwApi.isConnected) {
      try {
        const result = await gwApi.agentsList();
        for (const a of result.agents || []) {
          const aLabel = a.identity?.name || a.name || a.id;
          const selected = currentBinding === a.id ? " selected" : "";
          agentOptions += `<option value="${escapeHtml(a.id)}"${selected}>${escapeHtml(a.id)}${a.id !== aLabel ? " — " + escapeHtml(aLabel) : ""}</option>`;
        }
      } catch { /* ignore */ }
    }
    html += `<div style="margin-bottom:12px;margin-top:4px;padding-top:12px;border-top:1px dashed var(--card-border);">
      <label style="font-size:13px;color:var(--text-dim);display:block;margin-bottom:4px;">绑定 Agent</label>
      <select id="ch-edit-agent-binding" style="width:100%;padding:6px 10px;border:1px solid var(--card-border);border-radius:6px;background:var(--code-bg);color:var(--text);font-size:13px;outline:none;">
        ${agentOptions}
      </select>
      <div style="font-size:11px;color:var(--text-dim);margin-top:4px;">选择该渠道消息路由到哪个 Agent 处理，留空则使用默认 Agent</div>
    </div>`;
    html += `<div>
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-dim);cursor:pointer;">
        <input type="checkbox" id="ch-edit-enabled" ${existing.enabled !== false ? "checked" : ""}> 启用此通道
      </label>
    </div>`;
    html += `</div>`; // close ch-manual-mode

    body.innerHTML = html;
    saveBtn.style.display = "none";

    // Bind mode tab switching
    body.querySelectorAll(".ch-mode-tab").forEach(tab => {
      tab.addEventListener("click", () => {
        const mode = (tab as HTMLElement).dataset.mode!;
        body.querySelectorAll(".ch-mode-tab").forEach(t => {
          const isActive = (t as HTMLElement).dataset.mode === mode;
          (t as HTMLElement).style.cssText = `padding:7px 16px;font-size:13px;cursor:pointer;border:1px solid ${isActive ? "var(--card-border)" : "transparent"};border-bottom:1px solid ${isActive ? "var(--card-bg)" : "var(--card-border)"};border-radius:${isActive ? "6px 6px 0 0" : "0"};background:${isActive ? "var(--card-bg)" : "transparent"};color:${isActive ? "var(--text)" : "var(--text-dim)"};font-weight:${isActive ? "600" : "400"};`;
        });
        const autoEl = body.querySelector("#ch-auto-mode") as HTMLElement;
        const manualEl = body.querySelector("#ch-manual-mode") as HTMLElement;
        if (mode === "auto") {
          autoEl.style.display = "";
          manualEl.style.display = "none";
          saveBtn.style.display = "none";
        } else {
          autoEl.style.display = "none";
          manualEl.style.display = "";
          saveBtn.style.display = "";
        }
      });
    });

    // Bind copy button (remote mode)
    body.querySelector("#ch-auto-copy")?.addEventListener("click", () => {
      navigator.clipboard.writeText(typeDef!.cliCommand!).then(() => {
        const btn = body.querySelector("#ch-auto-copy") as HTMLButtonElement;
        btn.textContent = "已复制";
        setTimeout(() => { btn.textContent = "复制"; }, 1500);
      }).catch(() => {});
    });

    // Bind auto-config start — open system terminal (local mode)
    body.querySelector("#ch-auto-start")?.addEventListener("click", async () => {
      const statusEl = body.querySelector("#ch-auto-status") as HTMLElement;
      const startBtn = body.querySelector("#ch-auto-start") as HTMLButtonElement;
      try {
        startBtn.disabled = true;
        startBtn.textContent = "正在打开...";
        await api.openSystemTerminal(typeDef!.cliCommand!);
        statusEl.style.display = "";
        statusEl.style.color = "var(--green)";
        statusEl.textContent = "已打开命令行窗口，请在终端中完成操作后关闭此对话框";
        startBtn.textContent = "重新打开命令行";
        startBtn.disabled = false;
      } catch (e) {
        statusEl.style.display = "";
        statusEl.style.color = "var(--red)";
        statusEl.textContent = `打开失败: ${e}`;
        startBtn.textContent = "重试";
        startBtn.disabled = false;
      }
    });

  } else {
    // Regular mode (no CLI) — existing logic
    if (typeDef?.guide?.length) {
      html += `<details style="margin-bottom:14px;border:1px solid var(--card-border);border-radius:8px;background:var(--code-bg);overflow:hidden;">
        <summary style="padding:10px 14px;cursor:pointer;font-size:13px;font-weight:500;color:var(--text);user-select:none;">接入步骤（点击展开）</summary>
        <div style="padding:6px 14px 14px;font-size:12px;color:var(--text-dim);line-height:1.8;">
          <ol style="margin:0;padding-left:18px;">
            ${typeDef.guide.map(s => `<li style="margin-bottom:4px;">${s}</li>`).join("")}
          </ol>
          ${typeDef.guideFooter ? `<div style="margin-top:8px;padding-top:8px;border-top:1px dashed var(--card-border);font-size:11px;">${typeDef.guideFooter}</div>` : ""}
        </div>
      </details>`;
    }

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

    const fields = typeDef?.fields || [];
    for (const field of fields) {
      const val = (mainAccount[field.key] as string) || (existing[field.key] as string) || "";
      html += `<div style="margin-bottom:12px;">
        <label style="font-size:13px;color:var(--text-dim);display:block;margin-bottom:4px;">${escapeHtml(field.label)}</label>
        <input class="ch-field-input" data-field="${escapeHtml(field.key)}" type="${field.secret ? "password" : "text"}" value="${escapeHtml(val)}" placeholder="${escapeHtml(field.placeholder)}"
          style="width:100%;padding:8px 12px;border:1px solid var(--card-border);border-radius:6px;background:var(--code-bg);color:var(--text);font-size:14px;outline:none;font-family:monospace;">
      </div>`;
    }

    const channelKey = typeDef?.pairingChannel || chKey;
    const bindings = (openclawConfig.bindings || []) as { agentId?: string; match?: { channel?: string } }[];
    const currentBinding = bindings.find(b => b.match?.channel === channelKey)?.agentId || "";
    let agentOptions = '<option value="">默认（main）</option>';
    if (gwApi.isConnected) {
      try {
        const result = await gwApi.agentsList();
        for (const a of result.agents || []) {
          const aLabel = a.identity?.name || a.name || a.id;
          const selected = currentBinding === a.id ? " selected" : "";
          agentOptions += `<option value="${escapeHtml(a.id)}"${selected}>${escapeHtml(a.id)}${a.id !== aLabel ? " — " + escapeHtml(aLabel) : ""}</option>`;
        }
      } catch { /* ignore */ }
    }
    html += `<div style="margin-bottom:12px;margin-top:4px;padding-top:12px;border-top:1px dashed var(--card-border);">
      <label style="font-size:13px;color:var(--text-dim);display:block;margin-bottom:4px;">绑定 Agent</label>
      <select id="ch-edit-agent-binding"
        style="width:100%;padding:6px 10px;border:1px solid var(--card-border);border-radius:6px;background:var(--code-bg);color:var(--text);font-size:13px;outline:none;">
        ${agentOptions}
      </select>
      <div style="font-size:11px;color:var(--text-dim);margin-top:4px;">选择该渠道消息路由到哪个 Agent 处理，留空则使用默认 Agent</div>
    </div>`;

    html += `<div>
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-dim);cursor:pointer;">
        <input type="checkbox" id="ch-edit-enabled" ${existing.enabled !== false ? "checked" : ""}> 启用此通道
      </label>
    </div>`;

    body.innerHTML = html;
    saveBtn.style.display = "";
  }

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

  // Collect agent binding
  const bindingSelect = page.querySelector("#ch-edit-agent-binding") as HTMLSelectElement | null;
  if (bindingSelect) {
    const agentId = bindingSelect.value;
    const typeDef2 = CHANNEL_TYPES.find(t => t.value === chKey);
    const channelKey = typeDef2?.pairingChannel || chKey;
    _pendingBindings[channelKey] = agentId;
  }

  page.querySelector("#channel-edit-modal")?.classList.remove("open");
  flushQueuedRebuild();
  refreshChannelsList(page);
  channelsDirty = true;
  markDirty();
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
        channelsDirty = true;
        markDirty();
      } else if (action === "members") {
        openChannelMembersModal(page, key);
      } else if (action === "delete") {
        const label = CHANNEL_TYPES.find(t => t.value === key)?.label || key;
        if (!await showConfirm(`确定移除通道「${label}」？`)) return;

        delete channelsConfig[key];
        _deletedChannelKeys.add(key);
        refreshChannelsList(page);
        channelsDirty = true;
        markDirty();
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
  flushQueuedRebuild();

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
  flushQueuedRebuild();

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

function showRestartOverlay(page: HTMLElement) {
  let overlay = page.querySelector("#settings-restart-overlay") as HTMLElement | null;
  if (!overlay) {
    overlay = el(`<div id="settings-restart-overlay" style="position:fixed;inset:0;z-index:200;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;">
      <div style="background:var(--card-bg);border:1px solid var(--card-border);border-radius:12px;padding:32px 48px;text-align:center;box-shadow:0 8px 32px rgba(0,0,0,0.4);">
        <div class="spinner" style="width:28px;height:28px;margin:0 auto 16px;"></div>
        <div style="font-size:15px;color:var(--text);font-weight:500;">正在重启 Gateway…</div>
        <div style="font-size:13px;color:var(--text-dim);margin-top:6px;">请稍候，重启完成后自动恢复</div>
      </div>
    </div>`);
    page.appendChild(overlay);
  }
}

function hideRestartOverlay(page: HTMLElement) {
  page.querySelector("#settings-restart-overlay")?.remove();
}

function waitForReconnect(timeoutMs = 15000): Promise<boolean> {
  return new Promise(resolve => {
    if (gwApi.isConnected) {
      let phase: "waitDisconnect" | "waitReconnect" = "waitDisconnect";
      const unsub = gwApi.onClose(() => {
        phase = "waitReconnect";
        gwApi.enterFastReconnect();
      });
      const unsubHello = gwApi.onHello(() => {
        if (phase === "waitReconnect") {
          cleanup();
          resolve(true);
        }
      });
      const timer = window.setTimeout(() => {
        cleanup();
        resolve(gwApi.isConnected);
      }, timeoutMs);
      const cleanup = () => {
        unsub();
        unsubHello();
        clearTimeout(timer);
      };
    } else {
      gwApi.enterFastReconnect();
      const unsubHello = gwApi.onHello(() => {
        cleanup();
        resolve(true);
      });
      const timer = window.setTimeout(() => {
        cleanup();
        resolve(false);
      }, timeoutMs);
      const cleanup = () => {
        unsubHello();
        clearTimeout(timer);
      };
    }
  });
}

async function saveAll(page: HTMLElement) {
  const saveBtn = page.querySelector("#btn-save-all") as HTMLButtonElement;
  saveBtn.disabled = true;
  saveBtn.textContent = "保存中...";

  try {
    let restarting = false;
    const rpcPatch: Record<string, unknown> = {};

    // Gateway config → merge into RPC patch
    const gwEntries = Object.entries(pending.gateway).filter(([, v]) => v !== undefined);
    if (gwEntries.length) {
      const gwPatch: Record<string, unknown> = {};
      for (const [key, val] of gwEntries) {
        if (key === "port") gwPatch.port = Number(val);
        else if (key === "mode") gwPatch.mode = val;
        else if (key === "bind") gwPatch.bind = val;
        else if (key === "auth.mode") {
          if (!gwPatch.auth) gwPatch.auth = {};
          (gwPatch.auth as Record<string, unknown>).mode = val;
        } else if (key === "auth.token") {
          if (!gwPatch.auth) gwPatch.auth = {};
          (gwPatch.auth as Record<string, unknown>).token = val;
        } else if (key === "auth.password") {
          if (!gwPatch.auth) gwPatch.auth = {};
          (gwPatch.auth as Record<string, unknown>).password = val;
        }
      }
      rpcPatch.gateway = gwPatch;
    }

    // Tools/sessions config
    if (pending.toolsProfile || pending.sessionsVisibility) {
      const toolsPatch: Record<string, unknown> = {};
      if (pending.toolsProfile) toolsPatch.profile = pending.toolsProfile;
      if (pending.sessionsVisibility) toolsPatch.sessions = { visibility: pending.sessionsVisibility };
      rpcPatch.tools = toolsPatch;
    }

    // Channels config
    if (channelsDirty) {
      const channelsPatch: Record<string, ChannelConfig | null> = { ...channelsConfig };
      for (const key of _deletedChannelKeys) {
        channelsPatch[key] = null;
      }
      rpcPatch.channels = channelsPatch;
    }

    // Agent bindings
    if (Object.keys(_pendingBindings).length > 0) {
      const existingBindings = (openclawConfig.bindings || []) as { agentId?: string; match?: { channel?: string } }[];
      const newBindings = existingBindings.filter(b => !_pendingBindings[b.match?.channel || ""]);
      for (const [channelKey, agentId] of Object.entries(_pendingBindings)) {
        if (agentId) {
          newBindings.push({ agentId, match: { channel: channelKey } });
        }
      }
      rpcPatch.bindings = newBindings;
    }

    if (Object.keys(rpcPatch).length > 0) {
      if (!gwApi.isConnected) {
        // Fallback: write gateway config via Rust invoke when GW not running (local mode only)
        if (rpcPatch.gateway && !getState().isRemote) {
          for (const [key, val] of gwEntries) {
            await api.updateGatewayConfig(key, String(val));
          }
          invalidateLocalConfigCache();
        } else {
          showAlert("OpenClaw 未连接，无法保存配置");
          saveBtn.disabled = false;
          saveBtn.textContent = "保存";
          return;
        }
      } else {
        const result = await gwApi.request<{ restart?: boolean }>("config.patch", {
          raw: JSON.stringify(rpcPatch),
          baseHash: (await gwApi.configGetSnapshot()).hash,
        });
        if (result?.restart) restarting = true;
        openclawConfig = await gwApi.configGet().catch(() => openclawConfig);
      }
    }

    resetPending();
    (page.querySelector("#save-bar") as HTMLElement).style.display = "none";

    if (restarting) {
      showRestartOverlay(page);
      const reconnected = await waitForReconnect();
      hideRestartOverlay(page);
      if (!reconnected) {
        showAlert("Gateway 重启超时，请手动检查");
      }
    }

    await refreshState();
    syncFromGlobal();
    saveBtn.textContent = "保存";
    saveBtn.disabled = false;
  } catch (e) {
    hideRestartOverlay(page);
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
    if (isChannelEditModalOpen(target)) {
      _rebuildQueued = true;
      _rebuilding = false;
      return;
    }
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
    void rebuildCurrentPage();
  }
}

export async function render(): Promise<HTMLElement> {
  tokenVisible = false;
  resetPending();
  channelsConfig = {};
  _deletedChannelKeys.clear();
  pluginStatus = {};
  _rebuilding = false;
  _rebuildQueued = false;
  _localConfigCache = null;
  _localConfigTs = 0;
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
        if (isChannelEditModalOpen(currentPage)) {
          _rebuildQueued = true;
          return;
        }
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
      if (isChannelEditModalOpen(currentPage)) {
        _rebuildQueued = true;
        return;
      }
      void rebuildCurrentPage();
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
