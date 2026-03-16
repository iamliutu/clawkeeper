import { loadOrCreateDeviceIdentity, signDevicePayload, type DeviceIdentity } from "./device-identity";

const PROTOCOL_VERSION = 3;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const REQUEST_TIMEOUT_MESSAGE = "Gateway 响应超时，请检查连接状态";
const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;
const MIN_HEARTBEAT_INTERVAL_MS = 15_000;
const MAX_HEARTBEAT_INTERVAL_MS = 60_000;
const HEARTBEAT_FAILURE_LIMIT = 2;
const HEARTBEAT_CLOSE_CODE = 4001;

function normalizeTimeoutMs(timeoutMs?: number): number {
  return typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0
    ? timeoutMs
    : DEFAULT_REQUEST_TIMEOUT_MS;
}

function resolveHeartbeatIntervalMs(tickIntervalMs?: number): number {
  if (typeof tickIntervalMs !== "number" || !Number.isFinite(tickIntervalMs) || tickIntervalMs <= 0) {
    return DEFAULT_HEARTBEAT_INTERVAL_MS;
  }
  return Math.min(Math.max(Math.round(tickIntervalMs), MIN_HEARTBEAT_INTERVAL_MS), MAX_HEARTBEAT_INTERVAL_MS);
}

function getClientPlatform(): string {
  const uaPlatform = (navigator as Navigator & {
    userAgentData?: { platform?: string };
  }).userAgentData?.platform;
  const legacyPlatform = Reflect.get(navigator, "platform");
  if (typeof uaPlatform === "string" && uaPlatform) return uaPlatform;
  if (typeof legacyPlatform === "string" && legacyPlatform) return legacyPlatform;
  return "unknown";
}

type DeviceAuthEntry = {
  token: string;
  role: string;
  scopes: string[];
  updatedAtMs: number;
};

type DeviceAuthStore = {
  version: 1;
  deviceId: string;
  tokens: Record<string, DeviceAuthEntry>;
};

const AUTH_STORAGE_KEY = "openclaw.device.auth.v1";

function loadDeviceAuthToken(deviceId: string, role: string): string | null {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const store = JSON.parse(raw) as DeviceAuthStore;
    if (!store || store.version !== 1 || store.deviceId !== deviceId) return null;
    return store.tokens[role]?.token ?? null;
  } catch { return null; }
}

function storeDeviceAuthToken(deviceId: string, role: string, token: string, scopes: string[]) {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    const existing = raw ? JSON.parse(raw) as DeviceAuthStore : null;
    const store: DeviceAuthStore = {
      version: 1,
      deviceId,
      tokens: existing && existing.deviceId === deviceId ? { ...existing.tokens } : {},
    };
    store.tokens[role] = { token, role, scopes: [...new Set(scopes)].sort(), updatedAtMs: Date.now() };
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(store));
  } catch { /* best-effort */ }
}

function clearDeviceAuthToken(deviceId: string, role: string) {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return;
    const store = JSON.parse(raw) as DeviceAuthStore;
    if (!store || store.version !== 1 || store.deviceId !== deviceId) return;
    delete store.tokens[role];
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(store));
  } catch { /* best-effort */ }
}

function normalizeMetadata(value?: string | null): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return trimmed ? trimmed.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32)) : "";
}

function buildAuthPayloadV3(params: {
  deviceId: string;
  clientId: string;
  clientMode: string;
  role: string;
  scopes: string[];
  signedAtMs: number;
  token: string | null;
  nonce: string;
  platform?: string | null;
  deviceFamily?: string | null;
}): string {
  return [
    "v3",
    params.deviceId,
    params.clientId,
    params.clientMode,
    params.role,
    params.scopes.join(","),
    String(params.signedAtMs),
    params.token ?? "",
    params.nonce,
    normalizeMetadata(params.platform),
    normalizeMetadata(params.deviceFamily),
  ].join("|");
}

export type EventFrame = {
  type: "event";
  event: string;
  payload?: unknown;
  seq?: number;
  stateVersion?: { presence: number; health: number };
};

export type ResponseFrame = {
  type: "res";
  id: string;
  ok: boolean;
  payload?: unknown;
  error?: { code: string; message: string; details?: unknown };
};

export type HelloOk = {
  type: "hello-ok";
  protocol: number;
  server?: { version?: string; connId?: string };
  features?: { methods?: string[]; events?: string[] };
  snapshot?: unknown;
  auth?: { deviceToken?: string; role?: string; scopes?: string[]; issuedAtMs?: number };
  policy?: { tickIntervalMs?: number };
};

export class GatewayRequestError extends Error {
  readonly gatewayCode: string;
  readonly details?: unknown;
  constructor(error: { code: string; message: string; details?: unknown }) {
    super(error.message);
    this.name = "GatewayRequestError";
    this.gatewayCode = error.code;
    this.details = error.details;
  }
}

type Pending = {
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
  timeoutId: number | null;
};

export type GatewayClientOptions = {
  url: string;
  token?: string;
  password?: string;
  onHello?: (hello: HelloOk) => void;
  onEvent?: (evt: EventFrame) => void;
  onClose?: (info: { code: number; reason: string; error?: { code: string; message: string } }) => void;
  onGap?: (info: { expected: number; received: number }) => void;
};

export class GatewayClient {
  private ws: WebSocket | null = null;
  private pending = new Map<string, Pending>();
  private closed = false;
  private lastSeq: number | null = null;
  private connectNonce: string | null = null;
  private connectSent = false;
  private connectTimer: number | null = null;
  private backoffMs = 800;
  private fastReconnectRemaining = 0;
  private static readonly FAST_RECONNECT_INTERVAL = 300;
  private static readonly FAST_RECONNECT_MAX = 50;
  private pendingConnectError: { code: string; message: string } | undefined;
  private heartbeatTimer: number | null = null;
  private heartbeatIntervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS;
  private heartbeatDeadlineAt = 0;
  private heartbeatFailures = 0;
  private heartbeatInFlight = false;

  constructor(private opts: GatewayClientOptions) {}

  start() {
    this.closed = false;
    this.doConnect();
  }

  stop() {
    this.closed = true;
    this.clearConnectTimer();
    this.stopHeartbeat();
    this.ws?.close();
    this.ws = null;
    this.pendingConnectError = undefined;
    this.flushPending(new Error("gateway client stopped"));
  }

  get connected() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  private doConnect() {
    if (this.closed) return;
    this.stopHeartbeat();
    this.ws = new WebSocket(this.opts.url);
    this.ws.addEventListener("open", () => this.queueConnect());
    this.ws.addEventListener("message", (ev) => this.handleMessage(String(ev.data ?? "")));
    this.ws.addEventListener("close", (ev) => {
      const reason = String(ev.reason ?? "");
      const connectError = this.pendingConnectError;
      this.pendingConnectError = undefined;
      this.clearConnectTimer();
      this.stopHeartbeat();
      this.ws = null;
      this.flushPending(new Error(`gateway closed (${ev.code}): ${reason}`));
      this.opts.onClose?.({ code: ev.code, reason, error: connectError });
      this.scheduleReconnect();
    });
    this.ws.addEventListener("error", () => {});
  }

  enterFastReconnect() {
    this.fastReconnectRemaining = GatewayClient.FAST_RECONNECT_MAX;
    this.backoffMs = GatewayClient.FAST_RECONNECT_INTERVAL;
  }

  private exitFastReconnect() {
    this.fastReconnectRemaining = 0;
    this.backoffMs = 800;
  }

  private scheduleReconnect() {
    if (this.closed) return;
    if (this.fastReconnectRemaining > 0) {
      this.fastReconnectRemaining--;
      window.setTimeout(() => this.doConnect(), GatewayClient.FAST_RECONNECT_INTERVAL);
      if (this.fastReconnectRemaining <= 0) this.exitFastReconnect();
    } else {
      const delay = this.backoffMs;
      this.backoffMs = Math.min(this.backoffMs * 1.7, 15_000);
      window.setTimeout(() => this.doConnect(), delay);
    }
  }

  private clearConnectTimer() {
    if (this.connectTimer !== null) {
      window.clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private clearPendingTimeout(pending: Pending | undefined) {
    if (!pending || pending.timeoutId === null) return;
    window.clearTimeout(pending.timeoutId);
    pending.timeoutId = null;
  }

  private flushPending(err: Error) {
    for (const [, p] of this.pending) {
      this.clearPendingTimeout(p);
      p.reject(err);
    }
    this.pending.clear();
  }

  private startHeartbeat(hello: HelloOk) {
    this.stopHeartbeat();
    this.heartbeatIntervalMs = resolveHeartbeatIntervalMs(hello.policy?.tickIntervalMs);
    this.heartbeatFailures = 0;
    this.heartbeatInFlight = false;
    this.heartbeatDeadlineAt = 0;
    this.heartbeatTimer = window.setInterval(() => {
      void this.runHeartbeat();
    }, this.heartbeatIntervalMs);
    this.touchHeartbeat(true);
  }

  private stopHeartbeat() {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.heartbeatInFlight = false;
    this.heartbeatFailures = 0;
    this.heartbeatDeadlineAt = 0;
  }

  private touchHeartbeat(force = false) {
    if (!force && this.heartbeatTimer === null) return;
    this.heartbeatDeadlineAt = Date.now() + this.heartbeatIntervalMs;
    this.heartbeatFailures = 0;
  }

  private closeForHeartbeat(reason: string) {
    if (!this.ws) return;
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
      this.ws.close(HEARTBEAT_CLOSE_CODE, reason);
    }
  }

  private async runHeartbeat() {
    if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (this.heartbeatInFlight) return;
    if (Date.now() < this.heartbeatDeadlineAt) return;

    this.heartbeatInFlight = true;
    try {
      await this.request("health", {}, Math.min(this.heartbeatIntervalMs, DEFAULT_REQUEST_TIMEOUT_MS));
      this.touchHeartbeat(true);
    } catch (err) {
      if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const isTimeout = err instanceof Error && err.message === REQUEST_TIMEOUT_MESSAGE;
      this.heartbeatFailures += 1;
      if (isTimeout || this.heartbeatFailures >= HEARTBEAT_FAILURE_LIMIT) {
        this.closeForHeartbeat(isTimeout ? "heartbeat timeout" : "heartbeat failed");
      }
    } finally {
      this.heartbeatInFlight = false;
    }
  }

  private async sendConnect() {
    if (this.connectSent) return;
    this.connectSent = true;
    this.clearConnectTimer();

    const isSecureContext = typeof crypto !== "undefined" && !!crypto.subtle;
    const scopes = ["operator.admin", "operator.approvals", "operator.pairing"];
    const role = "operator";
    let deviceIdentity: DeviceIdentity | null = null;
    let canFallbackToShared = false;
    const explicitToken = this.opts.token?.trim() || undefined;
    let authToken = explicitToken;
    let deviceToken: string | undefined;

    if (isSecureContext) {
      deviceIdentity = await loadOrCreateDeviceIdentity();
      const storedToken = loadDeviceAuthToken(deviceIdentity.deviceId, role);
      deviceToken = !(explicitToken || this.opts.password?.trim())
        ? (storedToken ?? undefined)
        : undefined;
      canFallbackToShared = Boolean(deviceToken && explicitToken);
    }
    authToken = explicitToken ?? deviceToken;

    const auth = authToken || this.opts.password
      ? { token: authToken, password: this.opts.password }
      : undefined;

    let device: {
      id: string;
      publicKey: string;
      signature: string;
      signedAt: number;
      nonce: string;
    } | undefined;

    if (isSecureContext && deviceIdentity) {
      const signedAtMs = Date.now();
      const nonce = this.connectNonce ?? "";
      const clientPlatform = getClientPlatform();
      const payload = buildAuthPayloadV3({
        deviceId: deviceIdentity.deviceId,
        clientId: "openclaw-control-ui",
        clientMode: "ui",
        role,
        scopes,
        signedAtMs,
        token: authToken ?? null,
        nonce,
        platform: clientPlatform,
      });
      const signature = await signDevicePayload(deviceIdentity.privateKey, payload);
      device = {
        id: deviceIdentity.deviceId,
        publicKey: deviceIdentity.publicKey,
        signature,
        signedAt: signedAtMs,
        nonce,
      };
    }

    const params = {
      minProtocol: PROTOCOL_VERSION,
      maxProtocol: PROTOCOL_VERSION,
      client: {
        id: "openclaw-control-ui",
        displayName: "ClawKeeper",
        version: "clawkeeper-1.0",
        platform: getClientPlatform(),
        mode: "ui",
      },
      role,
      scopes,
      device,
      caps: ["tool-events"],
      auth,
      userAgent: navigator.userAgent,
      locale: navigator.language,
    };

    void this.request<HelloOk>("connect", params)
      .then((hello) => {
        if (hello?.auth?.deviceToken && deviceIdentity) {
          storeDeviceAuthToken(
            deviceIdentity.deviceId,
            hello.auth.role ?? role,
            hello.auth.deviceToken,
            hello.auth.scopes ?? [],
          );
        }
        this.startHeartbeat(hello);
        this.exitFastReconnect();
        this.backoffMs = 800;
        this.opts.onHello?.(hello);
      })
      .catch((err: unknown) => {
        if (err instanceof GatewayRequestError) {
          this.pendingConnectError = { code: err.gatewayCode, message: err.message };
        }
        if (canFallbackToShared && deviceIdentity) {
          clearDeviceAuthToken(deviceIdentity.deviceId, role);
        }
        this.ws?.close(4008, "connect failed");
      });
  }

  private handleMessage(raw: string) {
    this.touchHeartbeat();
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { return; }

    const frame = parsed as { type?: unknown };
    if (frame.type === "event") {
      const evt = parsed as EventFrame;
      if (evt.event === "connect.challenge") {
        const payload = evt.payload as { nonce?: unknown } | undefined;
        const nonce = payload && typeof payload.nonce === "string" ? payload.nonce : null;
        if (nonce) {
          this.connectNonce = nonce;
          void this.sendConnect();
        }
        return;
      }
      const seq = typeof evt.seq === "number" ? evt.seq : null;
      if (seq !== null) {
        if (this.lastSeq !== null && seq > this.lastSeq + 1) {
          this.opts.onGap?.({ expected: this.lastSeq + 1, received: seq });
        }
        this.lastSeq = seq;
      }
      try { this.opts.onEvent?.(evt); } catch (err) { console.error("[gateway] event handler error:", err); }
      return;
    }

    if (frame.type === "res") {
      const res = parsed as ResponseFrame;
      const pending = this.pending.get(res.id);
      if (!pending) return;
      this.pending.delete(res.id);
      this.clearPendingTimeout(pending);
      if (res.ok) {
        pending.resolve(res.payload);
      } else {
        pending.reject(new GatewayRequestError({
          code: res.error?.code ?? "UNAVAILABLE",
          message: res.error?.message ?? "request failed",
          details: res.error?.details,
        }));
      }
    }
  }

  request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("gateway not connected"));
    }
    const id = crypto.randomUUID();
    const frame = { type: "req", id, method, params };
    const requestTimeoutMs = normalizeTimeoutMs(timeoutMs);
    const p = new Promise<T>((resolve, reject) => {
      const pending: Pending = {
        resolve: (v) => resolve(v as T),
        reject,
        timeoutId: null,
      };
      pending.timeoutId = window.setTimeout(() => {
        const current = this.pending.get(id);
        if (!current) return;
        this.pending.delete(id);
        this.clearPendingTimeout(current);
        current.reject(new Error(REQUEST_TIMEOUT_MESSAGE));
      }, requestTimeoutMs);
      this.pending.set(id, pending);
    });
    this.ws.send(JSON.stringify(frame));
    return p;
  }

  private queueConnect() {
    this.connectNonce = null;
    this.connectSent = false;
    this.clearConnectTimer();
    this.connectTimer = window.setTimeout(() => { void this.sendConnect(); }, 750);
  }
}
