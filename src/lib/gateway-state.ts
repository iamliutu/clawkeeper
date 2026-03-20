import { api, gwApi, type OpenClawStatus, type GatewayInfo } from "./api";
import { loadProfile } from "./connection-profile";

export interface GatewayState {
  /** WS 是否已连接 */
  connected: boolean;
  /** 连接模式 */
  isRemote: boolean;
  /** OpenClaw 本地安装/运行状态 */
  status: OpenClawStatus;
  /** Gateway 配置信息 */
  gwInfo: GatewayInfo;
  /** openclaw.json 全量配置（需要 WS 连接后才有值） */
  config: Record<string, unknown>;
}

const DEFAULT_STATUS: OpenClawStatus = {
  installed: false, running: false, version: null, edition: null, pid: null, port: null, uptime: null,
};

const DEFAULT_GW_INFO: GatewayInfo = {
  port: 18789, mode: "本地模式", bind: "loopback", auth_mode: "token", token: null, config_path: null,
};

let _state: GatewayState = {
  connected: false,
  isRemote: loadProfile().type === "remote",
  status: { ...DEFAULT_STATUS },
  gwInfo: { ...DEFAULT_GW_INFO },
  config: {},
};

type Listener = (state: GatewayState) => void;
const _listeners: Listener[] = [];
let _initialized = false;

function notify() {
  console.log(`[gw-state] notify: connected=${_state.connected}, running=${_state.status.running}, listeners=${_listeners.length}`);
  const snapshot = getState();
  for (const fn of _listeners) {
    try { fn(snapshot); } catch { /* ignore */ }
  }
}

export function getState(): GatewayState {
  return { ..._state, status: { ..._state.status }, gwInfo: { ..._state.gwInfo }, config: _state.config };
}

export function subscribe(fn: Listener): () => void {
  _listeners.push(fn);
  return () => {
    const i = _listeners.indexOf(fn);
    if (i >= 0) _listeners.splice(i, 1);
  };
}

/** 主动刷新状态，dashboard 启动/停止后调用 */
export async function refreshState(): Promise<GatewayState> {
  console.log(`[gw-state] refreshState start: isConnected=${gwApi.isConnected}`);
  _state.isRemote = loadProfile().type === "remote";
  _state.connected = gwApi.isConnected;

  if (gwApi.isConnected) {
    try {
      const [health, config] = await Promise.all([
        gwApi.health() as Promise<Record<string, unknown>>,
        gwApi.configGet(),
      ]);
      _state.connected = true;
      _state.status.running = true;
      _state.status.installed = true;

      const ver =
        gwApi.hello?.server?.version ||
        ((health?.server as Record<string, unknown>)?.version as string | undefined) ||
        (health?.version as string | undefined);
      if (ver) _state.status.version = ver;

      console.log(`[gw-state] refreshState configGet result:`, JSON.stringify(config, null, 2));
      _state.config = config;
      applyConfigToGwInfo(config);
    } catch (e) {
      console.error(`[gw-state] refreshState failed:`, e);
      _state.connected = false;
      _state.status.running = false;
    }
  }

  if (!_state.isRemote && !_state.connected) {
    try {
      const s = await api.getOpenClawStatus();
      _state.status = s;
      const gw = await api.getGatewayInfo().catch(() => null);
      if (gw) Object.assign(_state.gwInfo, gw);
    } catch { /* keep current */ }
  } else if (_state.isRemote && !_state.connected) {
    _state.status.running = false;
  }

  notify();
  return getState();
}

function applyConfigToGwInfo(config: Record<string, unknown>) {
  const gwCfg = config?.gateway as Record<string, unknown> | undefined;
  if (gwCfg) {
    if (typeof gwCfg.port === "number") _state.gwInfo.port = gwCfg.port;
    if (typeof gwCfg.bind === "string") _state.gwInfo.bind = gwCfg.bind;
    if (typeof gwCfg.mode === "string") {
      const modeMap: Record<string, string> = { local: "本地模式", remote: "远程模式" };
      _state.gwInfo.mode = modeMap[gwCfg.mode] || gwCfg.mode;
    }
    const gwAuth = gwCfg.auth as Record<string, unknown> | undefined;
    if (gwAuth) {
      if (typeof gwAuth.mode === "string") _state.gwInfo.auth_mode = gwAuth.mode;
      if (typeof gwAuth.token === "string") _state.gwInfo.token = gwAuth.token;
    }
  }
  const authCfg = config?.auth as Record<string, unknown> | undefined;
  if (authCfg?.token && typeof authCfg.token === "string") _state.gwInfo.token = authCfg.token;
}

/** 应用启动时在 main.ts 调用一次 */
export function initGatewayState() {
  if (_initialized) return;
  _initialized = true;

  const profile = loadProfile();
  _state.isRemote = profile.type === "remote";

  // 全局监听连接/断开事件（注册一次，在 connect 之前）
  gwApi.onHello(async () => {
    console.log(`[gw-state] onHello`);
    _state.connected = true;
    _state.status.running = true;
    _state.status.installed = true;
    if (gwApi.hello?.server?.version) _state.status.version = gwApi.hello.server.version;
    notify();
    try {
      const config = await gwApi.configGet();
      console.log(`[gw-state] configGet result:`, JSON.stringify(config, null, 2));
      _state.config = config;
      applyConfigToGwInfo(config);
      notify();
    } catch (e) { console.error(`[gw-state] configGet failed:`, e); }
  });

  gwApi.onClose(() => {
    console.log(`[gw-state] onClose: isRemote=${_state.isRemote}, was running=${_state.status.running}`);
    _state.connected = false;
    if (_state.isRemote) {
      _state.status.running = false;
    }
    notify();
  });

  // 建立 WS 连接
  if (profile.type === "remote") {
    gwApi.connect(`ws://${profile.host || "127.0.0.1"}:${profile.port}`, profile.token || undefined);
  } else {
    // 本地模式：先检查进程是否运行，运行中才连 WS
    api.getOpenClawStatus().then(s => {
      _state.status = s;
      notify();
      if (s.running) {
        api.getGatewayInfo().then(gw => {
          Object.assign(_state.gwInfo, gw);
          gwApi.connect(`ws://127.0.0.1:${gw.port}`, gw.token || undefined);
        }).catch(() => {
          gwApi.connect("ws://127.0.0.1:18789");
        });
      }
    }).catch(() => {});
  }
}

/** 更新 isRemote 标记（仪表盘切换模式后调用） */
export function setRemoteMode(isRemote: boolean) {
  _state.isRemote = isRemote;
  notify();
}
