import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { GatewayClient, type EventFrame, type HelloOk } from "./gateway-ws";

export interface EnvCheckResult {
  ok: boolean;
  version: string | null;
  detail: string;
}

export interface OpenClawStatus {
  installed: boolean;
  running: boolean;
  version: string | null;
  edition: string | null;
  pid: number | null;
  port: number | null;
  uptime: string | null;
}

export interface GatewayInfo {
  port: number;
  mode: string;
  bind: string;
  auth_mode: string;
  token: string | null;
  config_path: string | null;
}

export interface InstallProgress {
  line: string;
  progress: number;
  done: boolean;
  success: boolean;
}

export interface ChannelPairingRequest {
  id: string;
  code: string;
  createdAt: string;
  lastSeenAt: string;
  approved?: boolean;
  meta?: { name?: string; accountId?: string };
}

export interface AgentInfo {
  id: string;
  identityName?: string;
  identityEmoji?: string;
  model?: string;
  fallbacks?: string[];
  workspace?: string;
  isDefault?: boolean;
}

type Value = unknown;

export interface StoreSearchResult {
  slug: string;
  displayName?: string;
  description: string;
  version?: string;
  score?: number;
  homepage?: string;
  downloads?: number;
  stars?: number;
  owner?: string;
  source: "skillhub" | "clawhub";
}

export const api = {
  checkNode: () => invoke<EnvCheckResult>("check_node"),
  checkNpm: () => invoke<EnvCheckResult>("check_npm"),
  checkNetwork: () => invoke<EnvCheckResult>("check_network"),

  getNpmRegistry: () => invoke<string>("get_npm_registry"),
  setNpmRegistry: (url: string) => invoke<void>("set_npm_registry", { url }),
  testMirrorLatency: (url: string) => invoke<number>("test_mirror_latency", { url }),
  fetchPackageVersions: (packageName: string) =>
    invoke<string[]>("fetch_package_versions", { packageName }),

  installPackage: (packageName: string, version: string) =>
    invoke<boolean>("install_package", { packageName, version }),
  onInstallProgress: (handler: (p: InstallProgress) => void): Promise<UnlistenFn> =>
    listen<InstallProgress>("install-progress", (e) => handler(e.payload)),

  uninstallPackage: (packageName: string) =>
    invoke<boolean>("uninstall_package", { packageName }),
  onUninstallProgress: (handler: (p: InstallProgress) => void): Promise<UnlistenFn> =>
    listen<InstallProgress>("uninstall-progress", (e) => handler(e.payload)),
  cleanupUserData: () => invoke<string>("cleanup_user_data"),

  getOpenClawStatus: () => invoke<OpenClawStatus>("get_openclaw_status"),
  startGateway: () => invoke<string>("start_gateway"),
  stopGateway: () => invoke<string>("stop_gateway"),
  restartGateway: () => invoke<string>("restart_gateway"),
  readOpenclawConfig: () => invoke<Record<string, unknown>>("read_openclaw_config"),
  writeOpenclawConfig: (config: Record<string, unknown>) => invoke<void>("write_openclaw_config", { config }),
  getGatewayInfo: () => invoke<GatewayInfo>("get_gateway_info"),
  updateGatewayConfig: (key: string, value: string) => invoke<void>("update_gateway_config", { key, value }),
  getAgentCount: () => invoke<[number, string]>("get_agent_count"),
  checkModelConfigured: () => invoke<boolean>("check_model_configured"),
  testModel: (baseUrl: string, apiKey: string, modelId: string) =>
    invoke<string>("test_model", { baseUrl, apiKey, modelId }),
  listRemoteModels: (baseUrl: string, apiKey: string) =>
    invoke<string[]>("list_remote_models", { baseUrl, apiKey }),

  openDirectory: (path: string) => invoke<void>("open_directory", { path }),
  getSkillsCount: () => invoke<[number, number]>("get_skills_count"),
  listAgents: () => invoke<AgentInfo[]>("list_agents"),
  addAgent: (name: string, model: string, workspace: string | null) =>
    invoke<AgentInfo[]>("add_agent", { name, model, workspace }),
  deleteAgent: (id: string) => invoke<string>("delete_agent", { id }),
  updateAgentIdentity: (id: string, name: string | null, emoji: string | null) =>
    invoke<string>("update_agent_identity", { id, name, emoji }),
  updateAgentModel: (id: string, model: string) =>
    invoke<string>("update_agent_model", { id, model }),
  getAgentChannels: (id: string) =>
    invoke<unknown[]>("get_agent_channels", { id }),
  setAgentChannels: (id: string, channels: unknown[]) =>
    invoke<string>("set_agent_channels", { id, channels }),
  checkPluginInstalled: (pluginName: string) =>
    invoke<boolean>("check_plugin_installed", { pluginName }),
  installOpenclawPlugin: (pluginName: string) =>
    invoke<boolean>("install_openclaw_plugin", { pluginName }),
  onPluginInstallProgress: (handler: (p: InstallProgress) => void): Promise<UnlistenFn> =>
    listen<InstallProgress>("plugin-install-progress", (e) => handler(e.payload)),
  readChannelPairing: (channel: string) =>
    invoke<{ version: number; requests: ChannelPairingRequest[] }>("read_channel_pairing", { channel }),
  removeChannelPairing: (channel: string, userId: string) =>
    invoke<void>("remove_channel_pairing", { channel, userId }),
  approveChannelPairing: (channel: string, code: string) =>
    invoke<string>("approve_channel_pairing", { channel, code }),
  readChannelAllowFrom: (channel: string) =>
    invoke<{ id: string; accountId: string }[]>("read_channel_allow_from", { channel }),

  // --- Channel CLI (embedded terminal) ---
  runChannelCli: (command: string) =>
    invoke<boolean>("run_channel_cli", { command }),
  sendChannelCliInput: (input: string) =>
    invoke<void>("send_channel_cli_input", { input }),
  cancelChannelCli: () =>
    invoke<void>("cancel_channel_cli"),
  onChannelCliOutput: (handler: (line: string) => void): Promise<UnlistenFn> =>
    listen<string>("channel-cli-output", (e) => handler(e.payload)),
  onChannelCliDone: (handler: (success: boolean) => void): Promise<UnlistenFn> =>
    listen<boolean>("channel-cli-done", (e) => handler(e.payload)),

  // --- Open system terminal ---
  openSystemTerminal: (command: string) =>
    invoke<void>("open_system_terminal", { command }),

  // --- Skills Store (Tauri invoke) ---
  skillsList: () => invoke<Value>("skills_list"),
  skillsSkillHubCheck: () => invoke<{ installed: boolean; version?: string }>("skills_skillhub_check"),
  skillsSkillHubSetup: () => invoke<{ success: boolean; output: string }>("skills_skillhub_setup"),
  skillsSkillHubSearch: (query: string) => invoke<StoreSearchResult[]>("skills_skillhub_search", { query }),
  skillsSkillHubEnrich: (names: string[]) => invoke<Record<string, { description: string; homepage: string; downloads: number; stars: number }>>("skills_skillhub_enrich", { names }),
  skillsSkillHubInstall: (slug: string) => invoke<{ success: boolean; slug: string; output: string }>("skills_skillhub_install", { slug }),
  skillsClawHubSearch: (query: string) => invoke<StoreSearchResult[]>("skills_clawhub_search", { query }),
  skillsClawHubInstall: (slug: string) => invoke<{ success: boolean; slug: string; output: string }>("skills_clawhub_install", { slug }),
  skillsUninstall: (name: string) => invoke<{ success: boolean; name: string }>("skills_uninstall", { name }),
};

// --- Gateway WebSocket RPC types ---

export interface SkillStatusEntry {
  name: string;
  description: string;
  source: string;
  bundled: boolean;
  filePath: string;
  baseDir: string;
  skillKey: string;
  primaryEnv?: string;
  emoji?: string;
  homepage?: string;
  always: boolean;
  disabled: boolean;
  blockedByAllowlist: boolean;
  eligible: boolean;
  requirements: { bins: string[]; env: string[]; os: string[]; anyBins?: string[] };
  missing: { bins: string[]; env: string[]; os: string[]; anyBins?: string[] };
  configChecks: { key: string; ok: boolean; message?: string }[];
  install: { label: string; bins?: string[] }[];
}

export interface SkillsStatusResult {
  workspaceDir: string;
  managedSkillsDir: string;
  skills: SkillStatusEntry[];
}

export interface AgentSummary {
  id: string;
  name?: string;
  identity?: {
    name?: string;
    theme?: string;
    emoji?: string;
    avatar?: string;
    avatarUrl?: string;
  };
}

export interface AgentsListResult {
  defaultId: string;
  mainKey: string;
  scope: "per-sender" | "global";
  agents: AgentSummary[];
}

export interface ModelChoice {
  id: string;
  name: string;
  provider: string;
  contextWindow?: number;
  reasoning?: boolean;
}

export interface ModelsListResult {
  models: ModelChoice[];
}

export interface ToolCatalogEntry {
  id: string;
  label: string;
  description: string;
  source: "core" | "plugin";
  pluginId?: string;
  optional?: boolean;
  defaultProfiles: string[];
}

export interface ToolCatalogGroup {
  id: string;
  label: string;
  source: "core" | "plugin";
  pluginId?: string;
  tools: ToolCatalogEntry[];
}

export interface ToolsCatalogResult {
  agentId: string;
  profiles: { id: string; label: string }[];
  groups: ToolCatalogGroup[];
}

// --- Singleton Gateway Client ---

let _gwClient: GatewayClient | null = null;
let _gwHello: HelloOk | null = null;
let _gwConnected = false;
let _gwReadyPromise: Promise<void> | null = null;
let _gwReadyResolve: (() => void) | null = null;
const _gwEventListeners: Array<(evt: EventFrame) => void> = [];
const _gwHelloListeners: Array<(hello: HelloOk) => void> = [];
const _gwCloseListeners: Array<(info: { code: number; reason: string }) => void> = [];

export const gwApi = {
  connect(url: string, token?: string, password?: string) {
    if (_gwClient) _gwClient.stop();
    _gwConnected = false;
    _gwHello = null;
    _gwReadyPromise = new Promise<void>(r => { _gwReadyResolve = r; });
    _gwClient = new GatewayClient({
      url,
      token,
      password,
      onHello: (hello) => {
        _gwConnected = true;
        _gwHello = hello;
        _gwReadyResolve?.();
        for (const fn of _gwHelloListeners) fn(hello);
      },
      onEvent: (evt) => {
        for (const fn of _gwEventListeners) fn(evt);
      },
      onClose: (info) => {
        _gwConnected = false;
        for (const fn of _gwCloseListeners) fn(info);
      },
    });
    _gwClient.start();
  },

  disconnect() {
    _gwClient?.stop();
    _gwClient = null;
    _gwConnected = false;
    _gwHello = null;
    _gwReadyResolve?.();
    _gwReadyPromise = null;
    _gwReadyResolve = null;
  },

  get isConnected() { return _gwConnected; },
  get hello() { return _gwHello; },

  /** Wait for WebSocket to be connected (with timeout). Returns true if connected. */
  async waitReady(timeoutMs = 3000): Promise<boolean> {
    if (_gwConnected) return true;
    if (!_gwReadyPromise) return false;
    const timeout = new Promise<void>(r => setTimeout(r, timeoutMs));
    await Promise.race([_gwReadyPromise, timeout]);
    return _gwConnected;
  },

  onHello(fn: (hello: HelloOk) => void) {
    _gwHelloListeners.push(fn);
    return () => { const i = _gwHelloListeners.indexOf(fn); if (i >= 0) _gwHelloListeners.splice(i, 1); };
  },
  onEvent(fn: (evt: EventFrame) => void) {
    _gwEventListeners.push(fn);
    return () => { const i = _gwEventListeners.indexOf(fn); if (i >= 0) _gwEventListeners.splice(i, 1); };
  },
  onClose(fn: (info: { code: number; reason: string }) => void) {
    _gwCloseListeners.push(fn);
    return () => { const i = _gwCloseListeners.indexOf(fn); if (i >= 0) _gwCloseListeners.splice(i, 1); };
  },

  enterFastReconnect() {
    _gwClient?.enterFastReconnect();
  },

  async request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    if (!_gwClient) throw new Error("gateway not connected");
    return _gwClient.request<T>(method, params, timeoutMs);
  },

  // Typed RPC helpers
  // --- Agent ---
  agentsList: () => gwApi.request<AgentsListResult>("agents.list", {}),
  agentsCreate: (params: Record<string, unknown>) => gwApi.request("agents.create", params),
  agentsUpdate: (params: Record<string, unknown>) => gwApi.request("agents.update", params),
  agentsDelete: (agentId: string) => gwApi.request("agents.delete", { agentId }),

  // --- Models / Skills / Tools ---
  modelsList: () => gwApi.request<ModelsListResult>("models.list", {}),
  skillsStatus: (agentId?: string) => gwApi.request<SkillsStatusResult>("skills.status", { agentId }),
  skillsInstall: (name: string, installId?: string) =>
    gwApi.request<{ ok: boolean; message: string; stdout: string; stderr: string; code: number }>("skills.install", { name, installId: installId ?? crypto.randomUUID() }),
  skillsUpdate: (skillKey: string, params: { enabled?: boolean; apiKey?: string; env?: Record<string, string> }) =>
    gwApi.request("skills.update", { skillKey, ...params }),
  toolsCatalog: (agentId?: string) => gwApi.request<ToolsCatalogResult>("tools.catalog", { agentId, includePlugins: true }),

  // --- Config ---
  /** Returns the unwrapped config object (not the full snapshot). */
  configGet: async (): Promise<Record<string, unknown>> => {
    const snapshot = await gwApi.request<Record<string, unknown>>("config.get", {});
    return (snapshot?.config as Record<string, unknown>) ?? snapshot;
  },
  /** Returns the full ConfigFileSnapshot (with hash, raw, etc.). */
  configGetSnapshot: () => gwApi.request<Record<string, unknown>>("config.get", {}),
  /** Replace the entire config with a new JSON object. */
  configSet: async (config: Record<string, unknown>) => {
    const snapshot = await gwApi.request<Record<string, unknown>>("config.get", {});
    return gwApi.request("config.set", { raw: JSON.stringify(config, null, 2), baseHash: snapshot?.hash });
  },
  /** Merge-patch: deep-merge a partial config object into the existing config. */
  configPatch: async (partial: Record<string, unknown>) => {
    const snapshot = await gwApi.request<Record<string, unknown>>("config.get", {});
    return gwApi.request("config.patch", { raw: JSON.stringify(partial, null, 2), baseHash: snapshot?.hash });
  },
  /** Apply config and trigger restart/reload. */
  configApply: async (partial: Record<string, unknown>) => {
    const snapshot = await gwApi.request<Record<string, unknown>>("config.get", {});
    return gwApi.request("config.apply", { raw: JSON.stringify(partial, null, 2), baseHash: snapshot?.hash });
  },

  // --- Sessions ---
  sessionsList: (params?: { limit?: number; offset?: number }) => gwApi.request("sessions.list", params ?? {}),
  sessionsDelete: (key: string) => gwApi.request("sessions.delete", { key }),
  sessionsPatch: (key: string, patch: Record<string, unknown>) => gwApi.request("sessions.patch", { key, ...patch }),
  sessionsReset: (key: string) => gwApi.request("sessions.reset", { key }),

  // --- Channels ---
  channelsStatus: () => gwApi.request("channels.status", {}),
  channelsLogout: (channel: string) => gwApi.request("channels.logout", { channel }),

  // --- Usage ---
  usageCost: () => gwApi.request("usage.cost", {}),

  // --- System ---
  health: (timeoutMs?: number) => gwApi.request("health", {}, timeoutMs),
  updateRun: () => gwApi.request("update.run", {}),
};
