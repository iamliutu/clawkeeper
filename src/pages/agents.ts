import { api, gwApi, type AgentInfo, type SkillStatusEntry } from "../lib/api";
import { renderDropdown, getDropdownValue } from "../lib/dropdown";
import { showConfirm, showAlert } from "../lib/confirm";
import { loadProfile } from "../lib/connection-profile";
import { subscribe, getState } from "../lib/gateway-state";
import { emojiPickerHtml, initEmojiPicker, getEmojiPickerValue } from "../lib/emoji-picker";
import { el, escapeHtml } from "../lib/utils";

type ConfigAgent = { id?: string; workspace?: string; model?: { primary?: string }; default?: boolean; skills?: string[] };
type SkillSummary = { name: string; emoji: string; description: string; eligible: boolean };

interface TalentMarketItem {
  id: string;
  emoji: string;
  name: string;
  description: string;
}

const TALENT_MARKET: TalentMarketItem[] = [
  { id: "media-ops", emoji: "📱", name: "自媒体运营", description: "多平台内容创作与自动化运营管家，帮你轻松管理社交媒体账号。" },
  { id: "customer-service", emoji: "🎧", name: "客服", description: "7×24 智能客服，快速响应客户咨询，提升服务满意度。" },
  { id: "sales", emoji: "💼", name: "销售", description: "自动化销售线索跟进与客户关系管理，助力业绩增长。" },
];

const CACHE_KEY = "clawkeeper-agents-cache";
const CACHE_TTL = 60 * 1000; // 60 seconds

let agents: AgentInfo[] = [];
let refreshTimer: ReturnType<typeof setInterval> | null = null;
let unsubState: (() => void) | null = null;
let perAgentSkills: Record<string, [number, number]> = {};
let perAgentSkillDetails: Record<string, SkillSummary[]> = {};
let cachedConfig: Record<string, unknown> | null = null;

function saveToLocalCache(data: AgentInfo[], skills: Record<string, [number, number]>) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ agents: data, skills, ts: Date.now() }));
  } catch { /* ignore */ }
}

function loadFromLocalCache(): { agents: AgentInfo[]; skills: Record<string, [number, number]> } | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { agents: AgentInfo[]; skills: Record<string, [number, number]>; ts: number };
    if (!parsed?.ts || Date.now() - parsed.ts > CACHE_TTL) return null;
    if (!Array.isArray(parsed.agents)) return null;
    return { agents: parsed.agents, skills: parsed.skills || {} };
  } catch { return null; }
}

function getAgentSkillsCount(agentId: string): [number, number] {
  return perAgentSkills[agentId] || [0, 0];
}

function renderSkillIcons(agentId: string): string {
  const details = perAgentSkillDetails[agentId];
  if (!details || !details.length) {
    const [e, ne] = getAgentSkillsCount(agentId);
    return `技能：已学会 ${e} 个（其他 ${ne} 个不可用）`;
  }
  const eligible = details.filter(s => s.eligible);
  const notEligible = details.filter(s => !s.eligible);
  const icons = eligible.map(s =>
    `<span class="skill-icon" title="${escapeHtml(s.name)}&#10;${escapeHtml(s.description)}">${escapeHtml(s.emoji)}</span>`
  ).join("");
  const suffix = notEligible.length > 0
    ? `<span style="margin-left:6px;font-size:12px;color:var(--text-dim);">（其他 ${notEligible.length} 个不可用）</span>`
    : "";
  return `<span style="margin-right:4px;">技能：</span>${icons}${suffix}`;
}

async function fetchAgentSkills(agentId: string): Promise<[number, number]> {
  try {
    const result = await gwApi.skillsStatus(agentId);
    const config = cachedConfig || await gwApi.configGet();
    const agentsList = (config?.agents as Record<string, unknown>)?.list as ConfigAgent[] | undefined;
    const agentCfg = agentsList?.find(a => a.id === agentId);
    const allowlist = Array.isArray((agentCfg as Record<string, unknown>)?.skills)
      ? (agentCfg as Record<string, unknown>).skills as string[]
      : null;
    const enabledSkills = allowlist
      ? result.skills.filter(s => allowlist.includes(s.name))
      : result.skills;
    const eligible = enabledSkills.filter(s => s.eligible).length;
    const notEligible = enabledSkills.length - eligible;
    perAgentSkills[agentId] = [eligible, notEligible];
    perAgentSkillDetails[agentId] = enabledSkills.map(s => ({
      name: s.name,
      emoji: s.emoji || "🔧",
      description: s.description || "",
      eligible: s.eligible,
    }));
    return [eligible, notEligible];
  } catch {
    return perAgentSkills[agentId] || [0, 0];
  }
}

function parseConfig(config: Record<string, unknown>) {
  const configAgents = (config?.agents as Record<string, unknown>)?.list as ConfigAgent[] | undefined;
  const configMap = new Map<string, ConfigAgent>();
  if (Array.isArray(configAgents)) {
    for (const entry of configAgents) {
      if (entry?.id) configMap.set(entry.id, entry);
    }
  }
  const defaults = (config?.agents as Record<string, unknown>)?.defaults as Record<string, unknown> | undefined;
  const model = defaults?.model as Record<string, unknown> | undefined;
  const defaultModel = (model?.primary as string) || "";
  const defaultWorkspace = (defaults?.workspace as string) || "";
  return { configMap, defaultModel, defaultWorkspace };
}

async function loadAgentsViaRpc(): Promise<AgentInfo[]> {
  const [agentsList, config] = await Promise.all([
    gwApi.agentsList(),
    gwApi.configGet(),
  ]);
  cachedConfig = config;
  const { configMap, defaultModel, defaultWorkspace } = parseConfig(config);

  const identities = await Promise.all(
    agentsList.agents.map(a =>
      gwApi.request<{ agentId: string; name?: string; emoji?: string }>("agent.identity.get", { agentId: a.id }).catch((): { agentId: string; name?: string; emoji?: string } => ({ agentId: a.id }))
    )
  );
  const identityMap = new Map(identities.map(i => [i.agentId, i]));

  return agentsList.agents.map(a => {
    const cfg = configMap.get(a.id);
    const identity = identityMap.get(a.id);
    return {
      id: a.id,
      identityName: identity?.name || a.identity?.name || a.name || "",
      identityEmoji: identity?.emoji || a.identity?.emoji || "",
      model: cfg?.model?.primary || defaultModel,
      workspace: cfg?.workspace || defaultWorkspace,
      isDefault: a.id === agentsList.defaultId || cfg?.default === true,
    } satisfies AgentInfo;
  });
}

function buildAgentCard(agent: AgentInfo): string {
  const isDefault = agent.isDefault || agent.id === "main";
  const name = agent.identityName ? agent.identityName.split(",")[0].trim() : "";
  const emoji = agent.identityEmoji || "";
  const displayTitle = emoji ? `${emoji} ${agent.id}` : agent.id;
  const safeId = escapeHtml(agent.id);
  const safeName = escapeHtml(name);
  const safeDisplayTitle = escapeHtml(displayTitle);
  const safeWorkspace = escapeHtml(agent.workspace || "");
  const safeModel = escapeHtml(agent.model || "未设置");

  return `<div class="agent-card" data-id="${safeId}">
    <div class="agent-card-header">
      <div style="display:flex;align-items:center;gap:8px;">
        <span class="agent-name">${safeName}（${safeDisplayTitle}）</span>
        ${isDefault ? '<span class="agent-badge">默认</span>' : ""}
      </div>
      <div style="display:flex;gap:6px;">
        <button class="btn btn-sm" data-action="edit" data-id="${safeId}">✏️ 编辑</button>
        ${agent.workspace && loadProfile().type !== "remote" ? `<button class="btn btn-sm" data-action="open-workspace" data-id="${safeId}" data-path="${safeWorkspace}">📂 工作区</button>` : ""}
        ${!isDefault ? `<button class="btn btn-sm" style="color:var(--red);" data-action="delete" data-id="${safeId}">🗑️ 删除</button>` : ""}
      </div>
    </div>
    <div class="agent-info">模型：${safeModel}</div>
    <div class="agent-info" data-skills-for="${safeId}">${renderSkillIcons(agent.id)}</div>

  </div>`;
}

async function getModelOptions(): Promise<{ value: string; label: string }[]> {
  const models: { value: string; label: string }[] = [];
  try {
    const config = gwApi.isConnected ? await gwApi.configGet() : {};
    const providers = (config?.models as Record<string, unknown>)?.providers as Record<string, { models?: { id: string; name?: string }[] }> | undefined;
    console.log("[agents] getModelOptions: providers=", providers ? Object.keys(providers) : "none");
    if (providers) {
      for (const [pk, pv] of Object.entries(providers)) {
        for (const m of pv.models || []) {
          if (m.id) models.push({ value: `${pk}/${m.id}`, label: `${pk}/${m.id}` });
        }
      }
    }
  } catch { /* ignore */ }
  return models;
}

function buildModelSelect(models: { value: string; label: string }[], selected?: string): string {
  if (!models.length) return `<div style="font-size:13px;color:var(--yellow);">请先在设置页面添加模型</div>`;
  return renderDropdown({ id: "agent-model-select", className: "cdd-full", options: models, selected });
}

function loadingPlaceholder(): string {
  return `<div class="agent-card" style="opacity:0.5;pointer-events:none;">
    <div class="agent-card-header">
      <div style="display:flex;align-items:center;gap:8px;">
        <span class="agent-name" style="background:var(--card-border);border-radius:4px;color:transparent;">loading...</span>
      </div>
    </div>
    <div class="agent-info" style="color:var(--text-dim);">加载中...</div>
    <div class="agent-info" style="background:var(--card-border);border-radius:4px;width:60%;height:16px;"></div>
    <div class="agent-info" style="background:var(--card-border);border-radius:4px;width:80%;height:16px;"></div>
  </div>`;
}

function renderGrid(): string {
  if (agents.length) return agents.map(a => buildAgentCard(a)).join("");
  return '<div style="color:var(--text-dim);padding:20px;text-align:center;">暂无 Agent</div>';
}

function buildTalentMarketCard(item: TalentMarketItem): string {
  return `<div class="talent-card talent-card-coming" data-talent-id="${item.id}">
    <div class="talent-avatar">${item.emoji}</div>
    <div class="talent-name">${item.name}</div>
    <div class="talent-desc">${item.description}</div>
    <span class="talent-coming-tag">待上线</span>
  </div>`;
}

function buildTalentMarket(): string {
  return `<div class="settings-section">
    <div class="settings-title">🏪 人才市场</div>
    <div class="talent-market-scroll">
      ${TALENT_MARKET.map(t => buildTalentMarketCard(t)).join("")}
    </div>
  </div>`;
}

function buildPage(): HTMLElement {
  const page = el(`<div>
    <div class="page-header">
      <div class="page-header-left">
        <h1 class="page-title">虚拟员工</h1>
        <p class="page-desc" style="margin-bottom:0;">就是常说的Agent。新员工像个眼神清澈的大学生，需要你教他怎么做。</p>
      </div>
    </div>

    ${buildTalentMarket()}

    <div class="settings-section">
      <div class="settings-title" style="display:flex;justify-content:space-between;align-items:center;">
        👥 我的员工
        <button class="btn btn-primary btn-sm" id="btn-create-agent">+ 新建员工</button>
      </div>
      <div id="agent-grid" class="agent-grid">
        ${loadingPlaceholder()}
      </div>
    </div>

    <!-- Create Agent Modal -->
    <div class="modal-overlay" id="create-agent-modal">
      <div class="modal" style="width:460px;">
        <div class="modal-header"><div class="modal-title">新建员工</div></div>
        <div class="modal-body" id="create-modal-body"></div>
        <div class="modal-footer">
          <button class="btn btn-sm" id="create-cancel">取消</button>
          <button class="btn btn-sm btn-blue" id="create-confirm">确定</button>
        </div>
      </div>
    </div>

    <!-- Edit Agent Modal -->
    <div class="modal-overlay" id="edit-agent-modal">
      <div class="modal" style="width:460px;">
        <div class="modal-header"><div class="modal-title" id="edit-modal-title">编辑 Agent</div></div>
        <div class="modal-body" id="edit-modal-body"></div>
        <div class="modal-footer">
          <button class="btn btn-sm" id="edit-cancel">取消</button>
          <button class="btn btn-sm btn-blue" id="edit-confirm">保存</button>
        </div>
      </div>
    </div>


  </div>`);

  bindEvents(page);
  return page;
}

function fieldRow(label: string, content: string): string {
  return `<div style="margin-bottom:12px;">
    <label style="font-size:13px;color:var(--text-dim);display:block;margin-bottom:4px;">${escapeHtml(label)}</label>
    ${content}
  </div>`;
}

function inputHtml(id: string, placeholder: string, value = "", extra = ""): string {
  return `<input id="${escapeHtml(id)}" type="text" placeholder="${escapeHtml(placeholder)}" value="${escapeHtml(value)}"
    style="width:100%;padding:8px 12px;border:1px solid var(--card-border);border-radius:6px;background:var(--code-bg);color:var(--text);font-size:14px;outline:none;" ${extra}>`;
}

async function openCreateModal(page: HTMLElement) {
  const models = await getModelOptions();
  if (!models.length) {
    showAlert("请先在设置页面添加模型");
    return;
  }

  const body = page.querySelector("#create-modal-body") as HTMLElement;
  body.innerHTML = [
    fieldRow("Agent ID", inputHtml("new-agent-id", "例如：translator（小写字母、数字、下划线、连字符）") +
      '<div id="new-agent-id-hint" style="font-size:12px;margin-top:4px;min-height:16px;"></div>'),
    fieldRow("名称", inputHtml("new-agent-name", "例如：翻译助手")),
    fieldRow("Emoji", emojiPickerHtml("new-agent-emoji", "点击选择（可选）")),
    fieldRow("模型", buildModelSelect(models)),
    fieldRow("工作区路径", inputHtml("new-agent-workspace", "留空则自动创建（可选，绝对路径）")),
  ].join("");

  initEmojiPicker(body, "new-agent-emoji");

  const idInput = body.querySelector("#new-agent-id") as HTMLInputElement;
  const idHint = body.querySelector("#new-agent-id-hint") as HTMLElement;
  idInput.addEventListener("input", () => {
    const v = idInput.value.trim();
    if (!v) {
      idHint.textContent = "";
      idHint.style.color = "";
    } else if (/^[a-z0-9_-]+$/.test(v)) {
      idHint.textContent = "✓ 格式正确";
      idHint.style.color = "var(--green)";
    } else {
      idHint.textContent = "只能包含小写字母、数字、下划线和连字符";
      idHint.style.color = "var(--red)";
    }
  });

  page.querySelector("#create-agent-modal")?.classList.add("open");
  idInput.focus();
}

async function handleCreate(page: HTMLElement) {
  const id = (page.querySelector("#new-agent-id") as HTMLInputElement)?.value.trim();
  const name = (page.querySelector("#new-agent-name") as HTMLInputElement)?.value.trim();
  const emoji = getEmojiPickerValue("new-agent-emoji");
  const model = getDropdownValue("agent-model-select") || "";
  const workspace = (page.querySelector("#new-agent-workspace") as HTMLInputElement)?.value.trim();

  if (!id) { showAlert("请输入 Agent ID"); return; }
  if (!/^[a-z0-9_-]+$/.test(id)) { showAlert("Agent ID 只能包含小写字母、数字、下划线和连字符"); return; }

  const btn = page.querySelector("#create-confirm") as HTMLButtonElement;
  btn.disabled = true;
  btn.textContent = "创建中...";

  try {
    await gwApi.request("agents.create", {
      name: id,
      workspace: workspace || `~/.openclaw/workspace-${id}`,
      emoji: emoji || undefined,
    });

    if (name || model) {
      try {
        const updateParams: Record<string, unknown> = { agentId: id };
        if (name) updateParams.name = name;
        if (model) updateParams.model = model;
        await gwApi.agentsUpdate(updateParams);
      } catch { /* ignore */ }
    }

    if (name || emoji) {
      try {
        const snapshot = await gwApi.configGetSnapshot();
        const hash = snapshot.hash as string | undefined;
        const identity: Record<string, unknown> = {};
        if (name) identity.name = name;
        if (emoji) identity.emoji = emoji;
        const patch = { agents: { list: [{ id, identity }] } };
        await gwApi.request("config.patch", { raw: JSON.stringify(patch), baseHash: hash });
      } catch { /* ignore config update failure */ }
    }

    page.querySelector("#create-agent-modal")?.classList.remove("open");
    await refreshAgents(page);
  } catch (e) {
    showAlert(`创建失败: ${e}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "确定";
  }
}

async function openEditModal(page: HTMLElement, agentId: string) {
  const agent = agents.find(a => a.id === agentId);
  if (!agent) return;

  const models = await getModelOptions();
  const name = agent.identityName ? agent.identityName.split(",")[0].trim() : "";

  (page.querySelector("#edit-modal-title") as HTMLElement).textContent = `编辑 Agent — ${agentId}`;

  const body = page.querySelector("#edit-modal-body") as HTMLElement;
  const fields = [
    fieldRow("名称", inputHtml("edit-agent-name", "例如：翻译助手", name)),
    fieldRow("Emoji", emojiPickerHtml("edit-agent-emoji", "点击选择", agent.identityEmoji || "")),
  ];

  if (models.length) {
    fields.push(fieldRow("模型", buildModelSelect(models, agent.model)));
  }

  fields.push(fieldRow("工作区",
    `<div style="padding:8px 12px;border:1px solid var(--card-border);border-radius:6px;background:var(--code-bg);color:var(--text-dim);font-size:13px;font-family:monospace;">${escapeHtml(agent.workspace || "未设置")}</div>
     <div style="font-size:11px;color:var(--text-dim);margin-top:4px;">工作区路径创建时指定，不可修改</div>`
  ));

  body.innerHTML = fields.join("");
  body.dataset.agentId = agentId;
  initEmojiPicker(body, "edit-agent-emoji");
  page.querySelector("#edit-agent-modal")?.classList.add("open");
}

async function handleEdit(page: HTMLElement) {
  const body = page.querySelector("#edit-modal-body") as HTMLElement;
  const agentId = body.dataset.agentId;
  if (!agentId) return;

  const agent = agents.find(a => a.id === agentId);
  if (!agent) return;

  const name = (page.querySelector("#edit-agent-name") as HTMLInputElement)?.value.trim();
  const emoji = getEmojiPickerValue("edit-agent-emoji");
  const model = getDropdownValue("agent-model-select") || "";

  const btn = page.querySelector("#edit-confirm") as HTMLButtonElement;
  btn.disabled = true;
  btn.textContent = "保存中...";

  try {
    const nameChanged = name && name !== (agent.identityName || "").split(",")[0].trim();
    const emojiChanged = emoji !== (agent.identityEmoji || "");
    const modelChanged = model && model !== agent.model;

    const updateParams: Record<string, unknown> = { agentId };
    if (nameChanged) updateParams.name = name;
    if (modelChanged) updateParams.model = model;

    if (nameChanged || modelChanged) {
      await gwApi.agentsUpdate(updateParams);
    }

    if (nameChanged || emojiChanged) {
      const snapshot = await gwApi.configGetSnapshot();
      const hash = snapshot.hash as string | undefined;
      const identity: Record<string, unknown> = {};
      if (nameChanged) identity.name = name;
      if (emojiChanged) identity.emoji = emoji || null;
      const patch = { agents: { list: [{ id: agentId, identity }] } };
      await gwApi.request("config.patch", { raw: JSON.stringify(patch), baseHash: hash });
    }

    page.querySelector("#edit-agent-modal")?.classList.remove("open");
    await refreshAgents(page);
  } catch (e) {
    showAlert(`更新失败: ${e}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "保存";
  }
}



function bindEvents(page: HTMLElement) {
  // Create
  page.querySelector("#btn-create-agent")?.addEventListener("click", () => openCreateModal(page));
  page.querySelector("#create-cancel")?.addEventListener("click", () => page.querySelector("#create-agent-modal")?.classList.remove("open"));
  page.querySelector("#create-confirm")?.addEventListener("click", () => handleCreate(page));

  // Edit
  page.querySelector("#edit-cancel")?.addEventListener("click", () => page.querySelector("#edit-agent-modal")?.classList.remove("open"));
  page.querySelector("#edit-confirm")?.addEventListener("click", () => handleEdit(page));

  // Agent card actions (delegated)
  page.querySelector("#agent-grid")?.addEventListener("click", async (e) => {
    const btn = (e.target as HTMLElement).closest("[data-action]") as HTMLElement | null;
    if (!btn) return;
    const action = btn.dataset.action;

    if (action === "open-workspace") {
      e.preventDefault();
      const path = btn.dataset.path;
      if (path) api.openDirectory(path).catch(() => {});
      return;
    }

    const id = btn.dataset.id;
    if (!id) return;

    if (action === "edit") openEditModal(page, id);
    else if (action === "delete") {
      if (!await showConfirm(`确定删除 Agent「${id}」？\n\n此操作将删除该 Agent 的所有数据和会话。`)) return;
      try {
        await gwApi.request("agents.delete", { agentId: id });
        await refreshAgents(page);
      } catch (e) {
        showAlert(`删除失败: ${e}`);
      }
    }
  });
}

async function refreshAgents(page: HTMLElement) {
  if (gwApi.isConnected) {
    try {
      agents = await loadAgentsViaRpc();
      const grid = page.querySelector("#agent-grid") as HTMLElement;
      if (grid) grid.innerHTML = renderGrid();
      await fetchSkillsForAllAgents(page);
      saveToLocalCache(agents, perAgentSkills);
      return;
    } catch { /* fall through to cache */ }
  }
  // WS unavailable - try local cache
  const cache = loadFromLocalCache();
  if (cache) {
    agents = cache.agents;
    perAgentSkills = cache.skills;
  }
  const grid = page.querySelector("#agent-grid") as HTMLElement;
  if (grid) grid.innerHTML = renderGrid();
}

async function fetchSkillsForAllAgents(page: HTMLElement) {
  const promises = agents.map(async (agent) => {
    const counts = await fetchAgentSkills(agent.id);
    const el = page.querySelector(`[data-skills-for="${agent.id}"]`);
    if (el) el.innerHTML = renderSkillIcons(agent.id);
  });
  await Promise.all(promises);
}

export async function render(): Promise<HTMLElement> {
  agents = [];
  perAgentSkills = {};
  cachedConfig = null;

  const page = buildPage();

  const fetchFreshData = async () => {
    try {
      agents = await loadAgentsViaRpc();
      const grid = page.querySelector("#agent-grid") as HTMLElement;
      if (grid) grid.innerHTML = renderGrid();
      await fetchSkillsForAllAgents(page);
      saveToLocalCache(agents, perAgentSkills);
    } catch { /* keep cached view */ }
  };

  const grid = page.querySelector("#agent-grid") as HTMLElement;
  if (gwApi.isConnected) {
    const cache = loadFromLocalCache();
    if (cache) {
      agents = cache.agents;
      perAgentSkills = cache.skills;
      if (grid) grid.innerHTML = renderGrid();
    }
    fetchFreshData();
  } else {
    if (grid) grid.innerHTML = '<div style="color:var(--text-dim);padding:20px;text-align:center;">OpenClaw 未连接</div>';
  }

  // 订阅全局状态变化
  let prevConnected = getState().connected;
  console.log(`[agents] subscribe init: prevConnected=${prevConnected}`);
  unsubState?.();
  unsubState = subscribe((s) => {
    console.log(`[agents] subscribe callback: connected=${s.connected}, prevConnected=${prevConnected}, running=${s.status.running}`);
    if (s.connected && !prevConnected) {
      console.log(`[agents] connected → fetchFreshData`);
      fetchFreshData();
    } else if (!s.connected && prevConnected) {
      console.log(`[agents] disconnected → show 未连接`);
      const grid = page.querySelector("#agent-grid") as HTMLElement;
      if (grid) grid.innerHTML = '<div style="color:var(--text-dim);padding:20px;text-align:center;">OpenClaw 未连接</div>';
    }
    prevConnected = s.connected;
  });

  refreshTimer = setInterval(() => refreshAgents(page), 15000);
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
