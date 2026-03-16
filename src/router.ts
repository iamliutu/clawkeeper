import { escapeHtml } from "./lib/utils";

type RouteLoader = () => Promise<RouteModule>;

interface RouteModule {
  render: () => HTMLElement | string | Promise<HTMLElement | string>;
  cleanup?: () => void;
}

const routes: Record<string, RouteLoader> = {};
const moduleCache: Record<string, RouteModule> = {};
let contentEl: HTMLElement | null = null;
let loadId = 0;
let currentCleanup: (() => void) | null = null;
let defaultRoute = "/dashboard";

export function registerRoute(path: string, loader: RouteLoader) {
  routes[path] = loader;
}

export function navigate(path: string) {
  window.location.hash = path;
}

export function initRouter(el: HTMLElement) {
  contentEl = el;
  window.addEventListener("hashchange", () => loadRoute());
  loadRoute();
}

export function getCurrentRoute(): string {
  return window.location.hash.slice(1) || defaultRoute;
}

async function loadRoute() {
  const hash = window.location.hash.slice(1) || defaultRoute;
  const loader = routes[hash];
  if (!loader || !contentEl) return;

  const thisLoad = ++loadId;

  if (currentCleanup) {
    try { currentCleanup(); } catch (_) {}
    currentCleanup = null;
  }

  contentEl.innerHTML = "";

  let mod = moduleCache[hash];
  if (!mod) {
    contentEl.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:200px"><span class="spinner"></span></div>`;
    try {
      mod = await loader();
    } catch (e) {
      if (thisLoad === loadId) {
        contentEl.innerHTML = `<div style="padding:40px;text-align:center;color:var(--red)">页面加载失败: ${escapeHtml(String(e))}</div>`;
      }
      return;
    }
    moduleCache[hash] = mod;
  }

  if (thisLoad !== loadId) return;

  const page = await mod.render();
  if (thisLoad !== loadId) return;

  contentEl.innerHTML = "";
  if (typeof page === "string") {
    contentEl.innerHTML = page;
  } else if (page instanceof HTMLElement) {
    contentEl.appendChild(page);
  }

  currentCleanup = mod.cleanup || null;

  document.querySelectorAll(".nav-item").forEach((item) => {
    const el = item as HTMLElement;
    el.classList.toggle("active", el.dataset.route === hash);
  });
}
