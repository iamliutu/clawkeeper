export type ThemeMode = "dark" | "light" | "auto";

let mediaQuery: MediaQueryList | null = null;
let mediaHandler: ((e: MediaQueryListEvent) => void) | null = null;

function getSystemTheme(): "dark" | "light" {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "dark";
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function applyResolved(resolved: "dark" | "light") {
  document.documentElement.setAttribute("data-theme", resolved);
}

function setupMediaListener() {
  cleanupMediaListener();
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
  mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
  mediaHandler = () => {
    if (getMode() === "auto") applyResolved(getSystemTheme());
  };
  mediaQuery.addEventListener("change", mediaHandler);
}

function cleanupMediaListener() {
  if (mediaQuery && mediaHandler) {
    mediaQuery.removeEventListener("change", mediaHandler);
  }
  mediaQuery = null;
  mediaHandler = null;
}

export function getMode(): ThemeMode {
  const saved = localStorage.getItem("theme");
  if (saved === "dark" || saved === "light" || saved === "auto") return saved;
  return "auto";
}

export function initTheme() {
  const mode = getMode();
  if (mode === "auto") {
    applyResolved(getSystemTheme());
    setupMediaListener();
  } else {
    applyResolved(mode);
  }
}

export function toggleTheme(): ThemeMode {
  const order: ThemeMode[] = ["dark", "light", "auto"];
  const current = getMode();
  const next = order[(order.indexOf(current) + 1) % order.length];
  localStorage.setItem("theme", next);
  if (next === "auto") {
    applyResolved(getSystemTheme());
    setupMediaListener();
  } else {
    cleanupMediaListener();
    applyResolved(next);
  }
  return next;
}

export function getTheme(): string {
  return document.documentElement.getAttribute("data-theme") || "dark";
}
