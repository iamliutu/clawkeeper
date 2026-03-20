const STORAGE_KEY = "openclaw.connection.profile";

export type ConnectionType = "local" | "remote";

export interface ConnectionProfile {
  type: ConnectionType;
  token: string | null;
  port: number;
  host: string;
}

const DEFAULT_PROFILE: ConnectionProfile = {
  type: "local",
  token: null,
  port: 18789,
  host: "127.0.0.1",
};

export function loadProfile(): ConnectionProfile {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PROFILE };
    const parsed = JSON.parse(raw) as ConnectionProfile;
    if (parsed.type !== "local" && parsed.type !== "remote") return { ...DEFAULT_PROFILE };
    return { ...DEFAULT_PROFILE, ...parsed };
  } catch {
    return { ...DEFAULT_PROFILE };
  }
}

export function saveProfile(profile: ConnectionProfile) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
}

export function clearProfile() {
  localStorage.removeItem(STORAGE_KEY);
}

export function isRemoteMode(): boolean {
  return loadProfile().type === "remote";
}

export const CACHE_TTL_LOCAL = 60 * 1000;        // 本地模式 1 分钟
export const CACHE_TTL_REMOTE = 60 * 60 * 1000;  // 远程模式 60 分钟

export function getCacheTTL(): number {
  return isRemoteMode() ? CACHE_TTL_REMOTE : CACHE_TTL_LOCAL;
}
