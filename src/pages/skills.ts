import { api, gwApi, type SkillStatusEntry, type StoreSearchResult } from "../lib/api";
import { showAlert } from "../lib/confirm";
import { isRemoteMode } from "../lib/connection-profile";
import { getState, subscribe } from "../lib/gateway-state";
import { el, escapeHtml } from "../lib/utils";

let unsubState: (() => void) | null = null;
let _allSkills: SkillStatusEntry[] = [];
let _activeSubTab = "eligible";
let _searchSource: "skillhub" | "clawhub" = "skillhub";
let _searchResults: StoreSearchResult[] = [];


function renderSkillCard(s: SkillStatusEntry): string {
  const emoji = s.emoji || "📦";
  const name = escapeHtml(s.name);
  const desc = escapeHtml(s.description || "");
  const source = escapeHtml(s.bundled ? "捆绑" : (s.source || "自定义"));
  const missingBins = s.missing?.bins || [];
  const missingEnv = s.missing?.env || [];

  let missingHtml = "";
  if (missingBins.length) missingHtml += `<div style="font-size:11px;color:var(--yellow);margin-top:4px;">缺少命令: ${missingBins.map(b => `<code style="background:var(--code-bg);padding:1px 6px;border-radius:3px;">${escapeHtml(b)}</code>`).join(" ")}</div>`;
  if (missingEnv.length) missingHtml += `<div style="font-size:11px;color:var(--yellow);margin-top:2px;">缺少环境变量: ${missingEnv.map(e => `<code style="background:var(--code-bg);padding:1px 6px;border-radius:3px;">${escapeHtml(e)}</code>`).join(" ")}</div>`;

  const installBtns = !s.eligible && !s.disabled && s.install?.length
    ? s.install.map(opt => `<button class="btn btn-sm btn-green skill-install-dep" data-skill="${escapeHtml(s.name)}" data-install='${escapeHtml(JSON.stringify(opt))}' style="font-size:11px;padding:2px 10px;">${escapeHtml(opt.label)}</button>`).join(" ")
    : "";

  const toggleLabel = s.disabled ? "启用" : "禁用";
  const toggleAction = s.disabled ? "enable" : "disable";
  const homepageLink = s.homepage
    ? `<a href="${escapeHtml(s.homepage)}" target="_blank" rel="noopener" style="color:var(--blue);font-size:11px;text-decoration:none;">主页</a>`
    : "";

  return `<div class="skill-card" data-skill-name="${name}" data-skill-desc="${escapeHtml(s.description || "")}">
    <div style="display:flex;align-items:flex-start;gap:10px;">
      <span style="font-size:22px;line-height:1;flex-shrink:0;margin-top:2px;">${emoji}</span>
      <div style="flex:1;min-width:0;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span style="font-size:14px;font-weight:600;">${name}</span>
          <span style="font-size:11px;color:var(--text-dim);background:var(--code-bg);padding:1px 8px;border-radius:10px;">${source}</span>
          ${homepageLink}
        </div>
        <div style="font-size:12px;color:var(--text-dim);margin-top:4px;line-height:1.5;">${desc}</div>
        ${missingHtml}
      </div>
      <div style="display:flex;gap:6px;align-items:center;flex-shrink:0;">
        ${installBtns}
        <button class="btn btn-sm skill-toggle" data-skill-key="${escapeHtml(s.skillKey)}" data-action="${toggleAction}">${toggleLabel}</button>
      </div>
    </div>
  </div>`;
}

function getFilteredSkills(tab: string): SkillStatusEntry[] {
  switch (tab) {
    case "eligible": return _allSkills.filter(s => s.eligible && !s.disabled);
    case "missing": return _allSkills.filter(s => !s.eligible && !s.disabled && !s.blockedByAllowlist);
    case "disabled": return _allSkills.filter(s => s.disabled);
    case "blocked": return _allSkills.filter(s => s.blockedByAllowlist && !s.disabled);
    default: return _allSkills;
  }
}

function renderSubTabContent(page: HTMLElement) {
  const container = page.querySelector("#skills-cards") as HTMLElement;
  if (!container) return;
  const skills = getFilteredSkills(_activeSubTab);
  if (!skills.length) {
    const msgs: Record<string, string> = {
      eligible: "暂无可用技能",
      missing: "没有缺少依赖的技能",
      disabled: "没有已禁用的技能",
      blocked: "没有被白名单阻止的技能",
    };
    container.innerHTML = `<div style="color:var(--text-dim);text-align:center;padding:24px;">${msgs[_activeSubTab] || "无数据"}</div>`;
    return;
  }
  container.innerHTML = skills.map(s => renderSkillCard(s)).join("");
  bindSkillActions(page);
}

function updateSubTabs(page: HTMLElement) {
  const eligible = _allSkills.filter(s => s.eligible && !s.disabled);
  const missing = _allSkills.filter(s => !s.eligible && !s.disabled && !s.blockedByAllowlist);
  const disabled = _allSkills.filter(s => s.disabled);
  const blocked = _allSkills.filter(s => s.blockedByAllowlist && !s.disabled);

  const counts: Record<string, number> = {
    eligible: eligible.length, missing: missing.length,
    disabled: disabled.length, blocked: blocked.length,
  };

  page.querySelectorAll(".skill-sub-tab").forEach(tab => {
    const t = tab as HTMLElement;
    const key = t.dataset.tab!;
    const countEl = t.querySelector(".skill-tab-count") as HTMLElement;
    if (countEl) countEl.textContent = String(counts[key] || 0);
    t.classList.toggle("active", key === _activeSubTab);
  });

  // Hide blocked tab if empty
  const blockedTab = page.querySelector('.skill-sub-tab[data-tab="blocked"]') as HTMLElement | null;
  if (blockedTab) blockedTab.style.display = blocked.length ? "" : "none";

  const summary = page.querySelector("#skills-summary") as HTMLElement | null;
  if (summary) summary.textContent = `共 ${_allSkills.length} 个 Skills`;
}

async function loadSkillsList(page: HTMLElement) {
  const container = page.querySelector("#skills-cards") as HTMLElement;
  if (!container) return;
  if (!gwApi.isConnected) {
    _allSkills = [];
    updateSubTabs(page);
    container.innerHTML = `<div style="color:var(--text-dim);text-align:center;padding:24px;">Gateway 未连接，请先启动 OpenClaw</div>`;
    return;
  }
  container.innerHTML = `<div style="color:var(--text-dim);text-align:center;padding:24px;">加载中...</div>`;
  try {
    const data = await gwApi.skillsStatus();
    _allSkills = data.skills || [];
    // Enrich with SkillHub descriptions (non-blocking)
    if (_allSkills.length) {
      const names = _allSkills.map(s => s.name);
      api.skillsSkillHubEnrich(names).then(enrichMap => {
        console.log("[skills] enrich map keys:", Object.keys(enrichMap).length, "skill names:", names.slice(0, 5));
        let changed = false;
        for (const s of _allSkills) {
          const info = enrichMap[s.name];
          if (info?.description) {
            s.description = info.description;
            changed = true;
          }
          if (info?.homepage && !s.homepage) {
            s.homepage = info.homepage;
            changed = true;
          }
        }
        if (changed) renderSubTabContent(page);
      }).catch(e => console.warn("[skills] enrich failed:", e));
    }
    updateSubTabs(page);
    renderSubTabContent(page);
  } catch (e) {
    _allSkills = [];
    updateSubTabs(page);
    container.innerHTML = `<div style="color:var(--red);text-align:center;padding:24px;">加载失败: ${escapeHtml(String(e))}</div>`;
  }
}

function bindSkillActions(page: HTMLElement) {
  page.querySelectorAll(".skill-toggle").forEach(btn => {
    btn.addEventListener("click", async () => {
      const b = btn as HTMLButtonElement;
      const skillKey = b.dataset.skillKey!;
      const action = b.dataset.action!;
      b.disabled = true;
      b.textContent = "处理中...";
      try {
        await gwApi.skillsUpdate(skillKey, { enabled: action === "enable" });
        await loadSkillsList(page);
      } catch (e) {
        showAlert(`操作失败: ${e}`);
        b.disabled = false;
        b.textContent = action === "enable" ? "启用" : "禁用";
      }
    });
  });
  page.querySelectorAll(".skill-install-dep").forEach(btn => {
    btn.addEventListener("click", async () => {
      const b = btn as HTMLButtonElement;
      const skillName = b.dataset.skill!;
      let spec: { label: string; bins?: string[] };
      try { spec = JSON.parse(b.dataset.install!); } catch { return; }
      b.disabled = true;
      b.textContent = "安装中...";
      try {
        await gwApi.skillsInstall(skillName);
        await loadSkillsList(page);
      } catch (e) {
        showAlert(`安装失败: ${e}`);
        b.disabled = false;
        b.textContent = spec.label || "重试";
      }
    });
  });
}

function formatCount(n: number): string {
  if (n >= 10000) return (n / 1000).toFixed(1) + "k";
  if (n >= 1000) return (n / 1000).toFixed(1) + "k";
  return String(n);
}

function renderSearchResult(item: StoreSearchResult): string {
  const slug = escapeHtml(item.slug);
  const name = escapeHtml(item.displayName || item.slug);
  const desc = escapeHtml(item.description || "");
  const sourceLabel = item.source === "skillhub" ? "SkillHub" : "ClawHub";
  const versionTag = item.version ? `<span style="font-size:11px;color:var(--text-dim);background:var(--code-bg);padding:1px 8px;border-radius:10px;">v${escapeHtml(item.version)}</span>` : "";
  const statsHtml = (item.downloads != null || item.stars != null)
    ? `<div style="display:flex;gap:10px;margin-top:4px;font-size:11px;color:var(--text-dim);">${item.downloads != null ? `<span>⬇ ${formatCount(item.downloads)}</span>` : ""}${item.stars ? `<span>⭐ ${formatCount(item.stars)}</span>` : ""}${item.owner ? `<span>by ${escapeHtml(item.owner)}</span>` : ""}</div>`
    : "";
  const homepageLink = item.homepage
    ? `<a href="${escapeHtml(item.homepage)}" target="_blank" rel="noopener" style="color:var(--blue);font-size:11px;text-decoration:none;">主页</a>`
    : "";
  return `<div class="skill-card">
    <div style="display:flex;align-items:flex-start;gap:10px;">
      <span style="font-size:22px;line-height:1;flex-shrink:0;margin-top:2px;">📦</span>
      <div style="flex:1;min-width:0;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span style="font-size:14px;font-weight:600;">${name}</span>
          <span style="font-size:11px;color:var(--text-dim);background:var(--code-bg);padding:1px 8px;border-radius:10px;">${sourceLabel}</span>
          ${versionTag}
          ${homepageLink}
          ${name.toLowerCase() !== slug ? `<span style="font-size:11px;color:var(--text-dim);">${slug}</span>` : ""}
        </div>
        ${desc ? `<div style="font-size:12px;color:var(--text-dim);margin-top:4px;line-height:1.5;">${desc}</div>` : ""}
        ${statsHtml}
      </div>
      <div style="display:flex;gap:6px;align-items:center;flex-shrink:0;">
        <button class="btn btn-sm btn-primary store-install-btn" data-slug="${slug}" data-source="${escapeHtml(item.source)}" style="font-size:12px;padding:4px 14px;">${isRemoteMode() ? "复制命令" : "安装"}</button>
      </div>
    </div>
  </div>`;
}

function bindStoreInstallActions(page: HTMLElement) {
  page.querySelectorAll(".store-install-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      const b = btn as HTMLButtonElement;
      const slug = b.dataset.slug!;
      const source = b.dataset.source!;
      if (isRemoteMode()) {
        const cmd = `npx -y clawhub install ${slug} --force --workdir ~/.openclaw`;
        await navigator.clipboard.writeText(cmd);
        b.textContent = "已复制 ✓";
        setTimeout(() => { b.textContent = "复制命令"; }, 2000);
        return;
      }
      b.disabled = true;
      b.textContent = "安装中...";
      try {
        if (source === "skillhub") {
          await api.skillsSkillHubInstall(slug);
        } else {
          await api.skillsClawHubInstall(slug);
        }
        b.textContent = "已安装 ✓";
        b.classList.remove("btn-primary");
        await loadSkillsList(page);
      } catch (e) {
        showAlert(`安装失败: ${e}`);
        b.disabled = false;
        b.textContent = "安装";
      }
    });
  });
}

async function doSearch(page: HTMLElement) {
  const input = page.querySelector("#skill-search-input") as HTMLInputElement;
  const results = page.querySelector("#skill-search-results") as HTMLElement;
  if (!input || !results) return;
  const q = input.value.trim();
  if (!q) { results.innerHTML = ""; _searchResults = []; return; }

  results.innerHTML = `<div style="color:var(--text-dim);padding:12px;font-size:13px;">搜索中...</div>`;
  try {
    let items: StoreSearchResult[];
    if (_searchSource === "skillhub") {
      items = await api.skillsSkillHubSearch(q);
    } else {
      items = await api.skillsClawHubSearch(q);
    }
    _searchResults = items;
    if (!items.length) {
      results.innerHTML = `<div style="color:var(--text-dim);padding:16px;text-align:center;font-size:13px;">未找到相关技能</div>`;
      return;
    }
    results.innerHTML = items.map(renderSearchResult).join("");
    bindStoreInstallActions(page);
  } catch (e) {
    _searchResults = [];
    results.innerHTML = `<div style="color:var(--red);padding:12px;font-size:13px;">搜索失败: ${escapeHtml(String(e))}</div>`;
  }
}

function switchSearchSource(page: HTMLElement, source: "skillhub" | "clawhub") {
  _searchSource = source;
  const results = page.querySelector("#skill-search-results") as HTMLElement;
  if (results) { results.innerHTML = ""; _searchResults = []; }
}

function switchMainTab(page: HTMLElement, tab: "installed" | "search") {
  page.querySelectorAll(".skill-main-tab").forEach(t => (t as HTMLElement).classList.toggle("active", t.getAttribute("data-main-tab") === tab));
  (page.querySelector("#tab-installed") as HTMLElement).style.display = tab === "installed" ? "" : "none";
  (page.querySelector("#tab-search") as HTMLElement).style.display = tab === "search" ? "" : "none";

  const remoteHint = page.querySelector("#search-remote-hint") as HTMLElement | null;
  if (tab === "search" && isRemoteMode()) {
    if (remoteHint) remoteHint.style.display = "";
  } else {
    if (remoteHint) remoteHint.style.display = "none";
  }
}

export async function render(): Promise<HTMLElement> {
  _allSkills = [];
  _activeSubTab = "eligible";
  _searchSource = "skillhub";
  _searchResults = [];

  const page = el(`<div>
    <h1 class="page-title">Skills</h1>
    <p class="page-desc">管理已安装的 Skills，或从社区搜索安装新技能</p>

    <!-- Main tabs -->
    <div style="display:flex;gap:0;border-bottom:2px solid var(--card-border);margin-bottom:16px;">
      <div class="skill-main-tab active" data-main-tab="installed" style="padding:8px 20px;cursor:pointer;font-size:14px;font-weight:500;border-bottom:2px solid transparent;margin-bottom:-2px;">已安装</div>
      <div class="skill-main-tab" data-main-tab="search" style="padding:8px 20px;cursor:pointer;font-size:14px;color:var(--text-dim);border-bottom:2px solid transparent;margin-bottom:-2px;">搜索安装</div>
    </div>

    <!-- Installed tab -->
    <div id="tab-installed">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
        <div style="display:flex;gap:0;border:1px solid var(--card-border);border-radius:8px;overflow:hidden;" id="skill-sub-tabs">
          <div class="skill-sub-tab active" data-tab="eligible" style="padding:5px 14px;cursor:pointer;font-size:12px;border-right:1px solid var(--card-border);">✓ 可用 <span class="skill-tab-count">0</span></div>
          <div class="skill-sub-tab" data-tab="missing" style="padding:5px 14px;cursor:pointer;font-size:12px;border-right:1px solid var(--card-border);">✗ 缺依赖 <span class="skill-tab-count">0</span></div>
          <div class="skill-sub-tab" data-tab="disabled" style="padding:5px 14px;cursor:pointer;font-size:12px;border-right:1px solid var(--card-border);">⏸ 已禁用 <span class="skill-tab-count">0</span></div>
          <div class="skill-sub-tab" data-tab="blocked" style="padding:5px 14px;cursor:pointer;font-size:12px;display:none;">🚫 已阻止 <span class="skill-tab-count">0</span></div>
        </div>
        <div style="display:flex;gap:8px;align-items:center;">
          <span id="skills-summary" style="font-size:12px;color:var(--text-dim);"></span>
          <input id="skill-filter-input" type="text" placeholder="过滤 Skills..."
            style="width:150px;padding:4px 10px;border:1px solid var(--card-border);border-radius:6px;background:var(--code-bg);color:var(--text);font-size:12px;outline:none;">
          <button class="btn btn-sm" id="btn-refresh-skills">刷新</button>
        </div>
      </div>
      <div id="skills-cards">
        <div style="color:var(--text-dim);text-align:center;padding:24px;">加载中...</div>
      </div>
    </div>

    <!-- Search tab -->
    <div id="tab-search" style="display:none;">
      <div id="search-remote-hint" style="display:none;margin-bottom:12px;padding:10px 14px;background:rgba(255,200,0,0.1);border:1px solid rgba(255,200,0,0.3);border-radius:8px;color:var(--yellow);font-size:13px;">
        远程模式 — 可搜索技能，点击「复制命令」后请在远程服务器上执行安装命令
      </div>
      <div id="search-body">
        <!-- Search bar with source dropdown -->
        <div style="display:flex;gap:8px;align-items:center;margin-bottom:12px;">
          <select id="skill-source-select" style="padding:7px 10px;border:1px solid var(--card-border);border-radius:8px;background:var(--code-bg);color:var(--text);font-size:13px;outline:none;cursor:pointer;">
            <option value="skillhub">SkillHub (国内加速)</option>
            <option value="clawhub">ClawHub (原版)</option>
          </select>
          <input id="skill-search-input" type="text" placeholder="搜索技能，如 weather / github / tavily"
            style="flex:1;padding:7px 12px;border:1px solid var(--card-border);border-radius:8px;background:var(--code-bg);color:var(--text);font-size:13px;outline:none;">
          <button class="btn btn-sm btn-primary" id="btn-skill-search" style="padding:6px 16px;">搜索</button>
        </div>



        <div id="skill-search-results"></div>
      </div>
    </div>
  </div>`);

  // Main tab switching
  page.querySelectorAll(".skill-main-tab").forEach(tab => {
    tab.addEventListener("click", () => switchMainTab(page, (tab as HTMLElement).dataset.mainTab as "installed" | "search"));
  });

  // Sub tab switching
  page.querySelectorAll(".skill-sub-tab").forEach(tab => {
    tab.addEventListener("click", () => {
      _activeSubTab = (tab as HTMLElement).dataset.tab!;
      updateSubTabs(page);
      renderSubTabContent(page);
    });
  });

  // Filter
  page.querySelector("#skill-filter-input")?.addEventListener("input", (e) => {
    const q = ((e.target as HTMLInputElement).value || "").trim().toLowerCase();
    page.querySelectorAll(".skill-card").forEach(card => {
      const c = card as HTMLElement;
      const name = (c.dataset.skillName || "").toLowerCase();
      const desc = (c.dataset.skillDesc || "").toLowerCase();
      c.style.display = (!q || name.includes(q) || desc.includes(q)) ? "" : "none";
    });
  });

  page.querySelector("#btn-refresh-skills")!.addEventListener("click", () => loadSkillsList(page));
  page.querySelector("#btn-skill-search")!.addEventListener("click", () => doSearch(page));
  page.querySelector("#skill-search-input")!.addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Enter") doSearch(page);
  });

  // Search source switching
  page.querySelector("#skill-source-select")!.addEventListener("change", (e) => {
    switchSearchSource(page, (e.target as HTMLSelectElement).value as "skillhub" | "clawhub");
  });

  loadSkillsList(page);

  let prevConnected = getState().connected;
  unsubState?.();
  unsubState = subscribe((s) => {
    if (s.connected !== prevConnected) {
      prevConnected = s.connected;
      loadSkillsList(page);
    }
  });

  return page;
}

export function cleanup() {
  unsubState?.();
  unsubState = null;
  _allSkills = [];
  _searchResults = [];
}
