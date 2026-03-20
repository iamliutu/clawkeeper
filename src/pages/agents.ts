import { api, gwApi, type AgentInfo, type SkillStatusEntry } from "../lib/api";
import { renderDropdown, getDropdownValue } from "../lib/dropdown";
import { showConfirm, showAlert } from "../lib/confirm";
import { loadProfile, getCacheTTL } from "../lib/connection-profile";
import { subscribe, getState } from "../lib/gateway-state";
import { emojiPickerHtml, initEmojiPicker, getEmojiPickerValue } from "../lib/emoji-picker";
import { el, escapeHtml } from "../lib/utils";

type ConfigAgent = { id?: string; workspace?: string; model?: string | { primary?: string; fallbacks?: string[] }; default?: boolean; skills?: string[] };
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
type PendingOp =
  | { type: "create"; id: string; name: string; emoji: string; model: string; fallbacks?: string[]; workspace: string }
  | { type: "edit"; id: string; name?: string; emoji?: string; model?: string; fallbacks?: string[] }
  | { type: "delete"; id: string };

let agents: AgentInfo[] = [];
let unsubState: (() => void) | null = null;
let perAgentSkills: Record<string, [number, number]> = {};
let perAgentSkillDetails: Record<string, SkillSummary[]> = {};
let cachedConfig: Record<string, unknown> | null = null;
let lastFetchTs = 0;
let pendingOps: PendingOp[] = [];
let currentPage: HTMLElement | null = null;
let agentsSnapshot: AgentInfo[] | null = null;
let skillsSnapshot: Record<string, [number, number]> | null = null;
let dirtyIds: Set<string> = new Set();
let saving = false;

function saveToLocalCache(data: AgentInfo[], skills: Record<string, [number, number]>) {
  const ts = Date.now();
  lastFetchTs = ts;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ agents: data, skills, skillDetails: perAgentSkillDetails, ts }));
  } catch { /* ignore */ }
}

function loadFromLocalCache(): { agents: AgentInfo[]; skills: Record<string, [number, number]>; skillDetails: Record<string, SkillSummary[]>; ts: number } | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { agents: AgentInfo[]; skills: Record<string, [number, number]>; skillDetails?: Record<string, SkillSummary[]>; ts: number };
    if (!parsed?.ts || !Array.isArray(parsed.agents)) return null;
    return { agents: parsed.agents, skills: parsed.skills || {}, skillDetails: parsed.skillDetails || {}, ts: parsed.ts };
  } catch { return null; }
}

function isCacheFresh(): boolean {
  const cache = loadFromLocalCache();
  if (!cache) return false;
  return Date.now() - cache.ts < getCacheTTL();
}

function formatTimeAgo(ts: number): string {
  const diff = Math.floor((Date.now() - ts) / 1000);
  if (diff < 60) return "刚刚更新";
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前更新`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前更新`;
  return `${Math.floor(diff / 86400)} 天前更新`;
}

function getAgentSkillsCount(agentId: string): [number, number] {
  return perAgentSkills[agentId] || [0, 0];
}

function renderSkillIcons(agentId: string): string {
  const details = perAgentSkillDetails[agentId];
  if (!details || !details.length) {
    const [e] = getAgentSkillsCount(agentId);
    return `技能：已学会 ${e} 个`;
  }
  const eligible = details.filter(s => s.eligible);
  if (!eligible.length) return `<span style="margin-right:4px;">技能：</span><span style="font-size:12px;color:var(--text-dim);">无可用技能</span>`;
  const icons = eligible.map(s =>
    `<span class="skill-icon" title="${escapeHtml(s.name)}&#10;${escapeHtml(s.description)}">${escapeHtml(s.emoji)}</span>`
  ).join("");
  return `<span style="margin-right:4px;">技能：</span>${icons}`;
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
    const activeSkills = result.skills.filter(s => !s.disabled);
    const enabledSkills = allowlist
      ? activeSkills.filter(s => allowlist.includes(s.name))
      : activeSkills;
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
    const modelCfg = cfg?.model;
    const fallbacks = (typeof modelCfg === "object" && Array.isArray(modelCfg?.fallbacks))
      ? modelCfg.fallbacks as string[]
      : [];
    return {
      id: a.id,
      identityName: identity?.name || a.identity?.name || a.name || "",
      identityEmoji: identity?.emoji || a.identity?.emoji || "",
      model: (typeof modelCfg === "string" ? modelCfg : modelCfg?.primary) || defaultModel,
      fallbacks,
      workspace: cfg?.workspace || defaultWorkspace,
      isDefault: a.id === agentsList.defaultId || cfg?.default === true,
    } satisfies AgentInfo;
  });
}

function getPendingState(id: string): "create" | "edit" | null {
  if (!dirtyIds.has(id)) return null;
  const op = pendingOps.find(o => o.id === id);
  if (!op) return null;
  return op.type === "create" ? "create" : op.type === "edit" ? "edit" : null;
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
  const fallbackCount = agent.fallbacks?.length || 0;
  const fallbackLabel = fallbackCount > 0 ? ` <span style="color:var(--text-dim);font-size:12px;">(+${fallbackCount} 备选)</span>` : "";

  const pendingState = getPendingState(agent.id);
  const borderStyle = pendingState === "create"
    ? "border-left:3px solid var(--green);"
    : pendingState === "edit"
    ? "border-left:3px solid var(--blue);"
    : "";
  const badge = pendingState === "create"
    ? '<span style="font-size:11px;color:var(--green);border:1px solid var(--green);border-radius:4px;padding:0 6px;margin-left:6px;">待新建</span>'
    : pendingState === "edit"
    ? '<span style="font-size:11px;color:var(--blue);border:1px solid var(--blue);border-radius:4px;padding:0 6px;margin-left:6px;">已修改</span>'
    : "";

  return `<div class="agent-card" data-id="${safeId}" style="${borderStyle}">
    <div class="agent-card-header">
      <div style="display:flex;align-items:center;gap:8px;">
        <span class="agent-name">${safeName}（${safeDisplayTitle}）</span>
        ${isDefault ? '<span class="agent-badge">默认</span>' : ""}
        ${badge}
      </div>
      <div style="display:flex;gap:6px;">
        <button class="btn btn-sm" data-action="edit" data-id="${safeId}">✏️ 编辑</button>
        ${agent.workspace && loadProfile().type !== "remote" ? `<button class="btn btn-sm" data-action="open-workspace" data-id="${safeId}" data-path="${safeWorkspace}">📂 工作区</button>` : ""}
        ${!isDefault ? `<button class="btn btn-sm" style="color:var(--red);" data-action="delete" data-id="${safeId}">🗑️ 删除</button>` : ""}
      </div>
    </div>
    <div class="agent-info">模型：${safeModel}${fallbackLabel}</div>
    <div class="agent-info" data-skills-for="${safeId}">${renderSkillIcons(agent.id)}</div>

  </div>`;
}

async function getModelOptions(): Promise<{ value: string; label: string }[]> {
  const models: { value: string; label: string }[] = [];
  try {
    const config = gwApi.isConnected ? await gwApi.configGet() : {};
    const providers = (config?.models as Record<string, unknown>)?.providers as Record<string, { models?: { id: string; name?: string }[] }> | undefined;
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

function buildFallbackSelect(models: { value: string; label: string }[], selected?: string): string {
  if (!models.length) return "";
  const opts = [{ value: "", label: "不设置" }, ...models];
  return renderDropdown({ id: "agent-fallback-select", className: "cdd-full", options: opts, selected: selected || "" });
}

function getFallbackValue(): string {
  return getDropdownValue("agent-fallback-select") || "";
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
        <div style="display:flex;align-items:center;gap:10px;">
          👥 我的员工
          <span id="agents-last-fetch" style="font-size:12px;color:var(--text-dim);font-weight:400;"></span>
          <span id="btn-refresh-agents" style="cursor:pointer;font-size:14px;opacity:0.6;display:${gwApi.isConnected ? "inline" : "none"};" title="刷新">🔄</span>
        </div>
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
          <button class="btn btn-sm btn-blue" id="edit-confirm">确定</button>
        </div>
      </div>
    </div>

    <!-- Save bar -->
    <div id="agents-save-bar" style="display:none;position:fixed;bottom:0;left:var(--sidebar-width,220px);right:0;padding:14px 24px;background:linear-gradient(135deg,#2e1a1a,#3e1616);border-top:2px solid var(--red);align-items:center;justify-content:space-between;z-index:100;box-shadow:0 -4px 20px rgba(0,0,0,0.3);">
      <div style="display:flex;align-items:center;gap:10px;">
        <div style="width:8px;height:8px;border-radius:50%;background:var(--red);animation:pulse 1.5s infinite;"></div>
        <span id="agents-save-bar-text" style="font-size:14px;font-weight:500;color:#fff;">有未保存的修改</span>
      </div>
      <div style="display:flex;gap:10px;">
        <button class="btn btn-sm" id="agents-btn-discard" style="color:#ccc;border-color:rgba(255,255,255,0.2);">放弃修改</button>
        <button class="btn btn-sm" id="agents-btn-save" style="background:var(--red);border-color:var(--red);color:#fff;font-weight:600;padding:6px 16px;">保存</button>
      </div>
    </div>

  </div>`);

  bindEvents(page);
  return page;
}

function fieldRow(label: string, content: string, rawLabel = false): string {
  return `<div style="margin-bottom:12px;">
    <label style="font-size:13px;color:var(--text-dim);display:block;margin-bottom:4px;">${rawLabel ? label : escapeHtml(label)}</label>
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
    fieldRow("Agent ID<span id=\"new-agent-id-hint\" style=\"font-size:12px;margin-left:8px;color:var(--red);display:none;\"></span>", inputHtml("new-agent-id", "例如：translator（小写字母、数字、下划线、连字符）"), true),
    fieldRow("名称", inputHtml("new-agent-name", "例如：翻译助手")),
    fieldRow("Emoji", emojiPickerHtml("new-agent-emoji", "点击选择（可选）")),
    fieldRow("模型", buildModelSelect(models)),
    fieldRow("备选模型", buildFallbackSelect(models)),
    fieldRow("工作区路径", inputHtml("new-agent-workspace", "留空则自动创建（可选，绝对路径）")),
  ].join("");

  initEmojiPicker(body, "new-agent-emoji");

  const idInput = body.querySelector("#new-agent-id") as HTMLInputElement;
  const idHint = body.querySelector("#new-agent-id-hint") as HTMLElement;
  idInput.addEventListener("input", () => {
    const v = idInput.value.trim();
    if (!v || /^[a-z0-9_-]+$/.test(v)) {
      idHint.style.display = "none";
      idHint.textContent = "";
    } else {
      idHint.textContent = "只能包含小写字母、数字、下划线和连字符";
      idHint.style.display = "inline";
    }
  });

  page.querySelector("#create-agent-modal")?.classList.add("open");
  idInput.focus();
}

function handleCreate(page: HTMLElement) {
  const id = (page.querySelector("#new-agent-id") as HTMLInputElement)?.value.trim();
  const name = (page.querySelector("#new-agent-name") as HTMLInputElement)?.value.trim();
  const emoji = getEmojiPickerValue("new-agent-emoji");
  const model = getDropdownValue("agent-model-select") || "";
  const fallback = getFallbackValue();
  const fallbacks = fallback ? [fallback] : [];
  const workspace = (page.querySelector("#new-agent-workspace") as HTMLInputElement)?.value.trim();

  if (!id) { showAlert("请输入 Agent ID"); return; }
  if (!/^[a-z0-9_-]+$/.test(id)) { showAlert("Agent ID 只能包含小写字母、数字、下划线和连字符"); return; }
  if (agents.some(a => a.id === id) || pendingOps.some(o => o.type === "create" && o.id === id)) {
    showAlert("该 Agent ID 已存在"); return;
  }

  addPendingOp(page, { type: "create", id, name, emoji, model, fallbacks, workspace });
  page.querySelector("#create-agent-modal")?.classList.remove("open");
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
    fields.push(fieldRow("备选模型", buildFallbackSelect(models, agent.fallbacks?.[0])));
  }

  const displayWorkspace = agent.workspace || `~/.openclaw/workspace-${agentId}`;
  fields.push(fieldRow("工作区",
    `<div style="padding:8px 12px;border:1px solid var(--card-border);border-radius:6px;background:var(--code-bg);color:var(--text-dim);font-size:13px;font-family:monospace;">${escapeHtml(displayWorkspace)}</div>
     <div style="font-size:11px;color:var(--text-dim);margin-top:4px;">工作区路径创建时指定，不可修改</div>`
  ));

  body.innerHTML = fields.join("");
  body.dataset.agentId = agentId;
  initEmojiPicker(body, "edit-agent-emoji");
  page.querySelector("#edit-agent-modal")?.classList.add("open");
}

function handleEdit(page: HTMLElement) {
  const body = page.querySelector("#edit-modal-body") as HTMLElement;
  const agentId = body.dataset.agentId;
  if (!agentId) return;

  const agent = agents.find(a => a.id === agentId);
  if (!agent) return;

  const name = (page.querySelector("#edit-agent-name") as HTMLInputElement)?.value.trim();
  const emoji = getEmojiPickerValue("edit-agent-emoji");
  const model = getDropdownValue("agent-model-select") || "";
  const fallback = getFallbackValue();
  const fallbacks = fallback ? [fallback] : [];

  const nameChanged = name && name !== (agent.identityName || "").split(",")[0].trim();
  const emojiChanged = emoji !== (agent.identityEmoji || "");
  const primaryChanged = model && model !== agent.model;
  const fallbacksChanged = JSON.stringify(fallbacks) !== JSON.stringify(agent.fallbacks || []);
  const modelChanged = primaryChanged || fallbacksChanged;

  if (!nameChanged && !emojiChanged && !modelChanged) {
    page.querySelector("#edit-agent-modal")?.classList.remove("open");
    return;
  }

  const op: PendingOp = { type: "edit", id: agentId };
  if (nameChanged) op.name = name;
  if (emojiChanged) op.emoji = emoji;
  if (modelChanged) {
    op.model = model || agent.model;
    op.fallbacks = fallbacks;
  }
  addPendingOp(page, op);
  page.querySelector("#edit-agent-modal")?.classList.remove("open");
}



function updateLastFetchLabel(page: HTMLElement) {
  const label = page.querySelector("#agents-last-fetch") as HTMLElement | null;
  if (label && lastFetchTs) label.textContent = formatTimeAgo(lastFetchTs);
}

function hasPending(): boolean {
  return pendingOps.length > 0;
}

function showSaveBar(page: HTMLElement) {
  const bar = page.querySelector("#agents-save-bar") as HTMLElement | null;
  if (bar) bar.style.display = hasPending() ? "flex" : "none";
}

function describePendingOps(): string {
  const parts: string[] = [];
  const creates = pendingOps.filter(o => o.type === "create").length;
  const edits = pendingOps.filter(o => o.type === "edit").length;
  const deletes = pendingOps.filter(o => o.type === "delete").length;
  if (creates) parts.push(`新建 ${creates} 个`);
  if (edits) parts.push(`修改 ${edits} 个`);
  if (deletes) parts.push(`删除 ${deletes} 个`);
  return parts.join("，");
}

function updateSaveBarText(page: HTMLElement) {
  const text = page.querySelector("#agents-save-bar-text") as HTMLElement | null;
  if (text) text.textContent = `有未保存的修改（${describePendingOps()}）`;
}

function takeSnapshot() {
  if (!agentsSnapshot) {
    agentsSnapshot = agents.map(a => ({ ...a }));
    skillsSnapshot = { ...perAgentSkills };
  }
}

function clearSnapshot() {
  agentsSnapshot = null;
  skillsSnapshot = null;
  dirtyIds.clear();
}

function addPendingOp(page: HTMLElement, op: PendingOp) {
  takeSnapshot();

  if (op.type === "edit") {
    // Check if there's a pending create for this id — merge into create op
    const createIdx = pendingOps.findIndex(o => o.type === "create" && o.id === op.id);
    if (createIdx >= 0) {
      const createOp = pendingOps[createIdx] as PendingOp & { type: "create" };
      if (op.name !== undefined) createOp.name = op.name;
      if (op.emoji !== undefined) createOp.emoji = op.emoji;
      if (op.model !== undefined) createOp.model = op.model;
      if (op.fallbacks !== undefined) createOp.fallbacks = op.fallbacks;
    } else {
      // Merge into existing edit op, not replace
      const editIdx = pendingOps.findIndex(o => o.type === "edit" && o.id === op.id);
      if (editIdx >= 0) {
        const existing = pendingOps[editIdx] as PendingOp & { type: "edit" };
        if (op.name !== undefined) existing.name = op.name;
        if (op.emoji !== undefined) existing.emoji = op.emoji;
        if (op.model !== undefined) existing.model = op.model;
        if (op.fallbacks !== undefined) existing.fallbacks = op.fallbacks;
      } else {
        pendingOps.push(op);
      }
    }
    const agent = agents.find(a => a.id === op.id);
    if (agent) {
      if (op.name !== undefined) agent.identityName = op.name;
      if (op.emoji !== undefined) agent.identityEmoji = op.emoji;
      if (op.model !== undefined) agent.model = op.model;
      if (op.fallbacks !== undefined) agent.fallbacks = op.fallbacks;
    }
    dirtyIds.add(op.id);
  } else if (op.type === "delete") {
    // If deleting a pending create, just remove both — no server call needed
    const wasCreate = pendingOps.some(o => o.type === "create" && o.id === op.id);
    pendingOps = pendingOps.filter(o => !(o.id === op.id));
    if (!wasCreate) pendingOps.push(op);
    agents = agents.filter(a => a.id !== op.id);
    dirtyIds.add(op.id);
  } else if (op.type === "create") {
    pendingOps.push(op);
    agents.push({
      id: op.id,
      identityName: op.name,
      identityEmoji: op.emoji,
      model: op.model,
      fallbacks: op.fallbacks || [],
      workspace: op.workspace || `~/.openclaw/workspace-${op.id}`,
      isDefault: false,
    });
    dirtyIds.add(op.id);
  }

  const grid = page.querySelector("#agent-grid") as HTMLElement;
  if (grid) grid.innerHTML = renderGrid();
  updateSaveBarText(page);
  showSaveBar(page);
}

function discardPending(page: HTMLElement) {
  if (agentsSnapshot) {
    agents = agentsSnapshot;
    perAgentSkills = skillsSnapshot || {};
  }
  pendingOps = [];
  clearSnapshot();
  showSaveBar(page);
  const grid = page.querySelector("#agent-grid") as HTMLElement;
  if (grid) grid.innerHTML = renderGrid();
}

function showRestartOverlay(page: HTMLElement) {
  let overlay = page.querySelector("#agents-restart-overlay") as HTMLElement | null;
  if (!overlay) {
    overlay = el(`<div id="agents-restart-overlay" style="position:fixed;inset:0;z-index:200;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;">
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
  page.querySelector("#agents-restart-overlay")?.remove();
}

function waitForReconnect(timeoutMs = 15000): Promise<boolean> {
  return new Promise(resolve => {
    if (gwApi.isConnected) {
      // Not disconnected yet — wait for disconnect first, then reconnect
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
      // Already disconnected — just wait for reconnect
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

async function commitPending(page: HTMLElement) {
  const saveBtn = page.querySelector("#agents-btn-save") as HTMLButtonElement;
  saveBtn.disabled = true;
  saveBtn.textContent = "保存中...";
  saving = true;

  try {
    // Phase 1: agents.create / agents.update / agents.delete
    console.log("[agents] commitPending: ops =", JSON.stringify(pendingOps));
    for (const op of pendingOps) {
      if (op.type === "create") {
        await gwApi.request("agents.create", {
          name: op.id,
          workspace: op.workspace || `~/.openclaw/workspace-${op.id}`,
          emoji: op.emoji || undefined,
        });
        if (op.name) {
          await gwApi.agentsUpdate({ agentId: op.id, name: op.name }).catch(() => {});
        }
      } else if (op.type === "edit") {
        if (op.name !== undefined) {
          await gwApi.agentsUpdate({ agentId: op.id, name: op.name });
        }
      } else if (op.type === "delete") {
        await gwApi.request("agents.delete", { agentId: op.id });
      }
    }

    // Phase 2: merge identity + model changes into one config.patch (may trigger restart)
    let restarting = false;
    const configPatches: Record<string, unknown>[] = [];
    for (const op of pendingOps) {
      if (op.type === "delete") continue;
      const entry: Record<string, unknown> = { id: op.id };
      let hasChanges = false;

      const identity: Record<string, unknown> = {};
      if (op.name !== undefined && op.name) identity.name = op.name;
      if (op.emoji !== undefined) identity.emoji = op.emoji || null;
      if (Object.keys(identity).length > 0) { entry.identity = identity; hasChanges = true; }

      const fallbacks = (op as { fallbacks?: string[] }).fallbacks;
      if (op.model !== undefined || (fallbacks && fallbacks.length > 0)) {
        const primary = op.model || "";
        entry.model = (fallbacks && fallbacks.length > 0) ? { primary, fallbacks } : primary;
        hasChanges = true;
      }

      if (hasChanges) configPatches.push(entry);
    }
    console.log("[agents] Phase 2: configPatches =", JSON.stringify(configPatches));
    if (configPatches.length > 0) {
      try {
        const configSnapshot = await gwApi.configGetSnapshot();
        const patch = { agents: { list: configPatches } };
        console.log("[agents] config.patch payload =", JSON.stringify(patch));
        const result = await gwApi.request<{ restart?: boolean }>("config.patch", {
          raw: JSON.stringify(patch),
          baseHash: configSnapshot.hash,
        });
        console.log("[agents] config.patch result =", JSON.stringify(result));
        if (result?.restart) restarting = true;
      } catch (e) {
        console.error("[agents] config.patch failed:", e);
      }
    }
    console.log("[agents] restarting =", restarting);

    pendingOps = [];
    clearSnapshot();
    showSaveBar(page);

    if (restarting) {
      showRestartOverlay(page);
      const reconnected = await waitForReconnect();
      hideRestartOverlay(page);
      if (!reconnected) {
        showAlert("Gateway 重启超时，请手动检查");
      }
    }

    saving = false;
    await forceRefreshAgents(page);
  } catch (e) {
    saving = false;
    hideRestartOverlay(page);
    showAlert(`保存失败: ${e}`);
  } finally {
    saveBtn.disabled = false;
    saveBtn.textContent = "保存";
  }
}

function bindEvents(page: HTMLElement) {
  // Refresh
  let refreshing = false;
  page.querySelector("#btn-refresh-agents")?.addEventListener("click", async () => {
    if (refreshing) return;
    refreshing = true;
    const icon = page.querySelector("#btn-refresh-agents") as HTMLElement;
    icon.style.opacity = "0.3";
    await forceRefreshAgents(page);
    icon.style.opacity = "0.6";
    refreshing = false;
  });

  // Create
  page.querySelector("#btn-create-agent")?.addEventListener("click", () => openCreateModal(page));
  page.querySelector("#create-cancel")?.addEventListener("click", () => page.querySelector("#create-agent-modal")?.classList.remove("open"));
  page.querySelector("#create-confirm")?.addEventListener("click", () => handleCreate(page));

  // Edit
  page.querySelector("#edit-cancel")?.addEventListener("click", () => page.querySelector("#edit-agent-modal")?.classList.remove("open"));
  page.querySelector("#edit-confirm")?.addEventListener("click", () => handleEdit(page));

  // Save bar
  page.querySelector("#agents-btn-discard")?.addEventListener("click", () => discardPending(page));
  page.querySelector("#agents-btn-save")?.addEventListener("click", () => commitPending(page));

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
      if (!await showConfirm(`确定删除 Agent「${id}」？\n\n保存后将删除该 Agent 的所有数据和会话。`)) return;
      addPendingOp(page, { type: "delete", id });
    }
  });
}

async function forceRefreshAgents(page: HTMLElement) {
  if (!gwApi.isConnected) return;
  try {
    agents = await loadAgentsViaRpc();
    const grid = page.querySelector("#agent-grid") as HTMLElement;
    if (grid) grid.innerHTML = renderGrid();
    await fetchSkillsForAllAgents(page);
    saveToLocalCache(agents, perAgentSkills);
    updateLastFetchLabel(page);
  } catch { /* keep cached view */ }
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
  perAgentSkillDetails = {};
  cachedConfig = null;
  pendingOps = [];
  agentsSnapshot = null;
  skillsSnapshot = null;
  dirtyIds.clear();

  const page = buildPage();
  currentPage = page;
  const grid = page.querySelector("#agent-grid") as HTMLElement;

  if (gwApi.isConnected) {
    const cache = loadFromLocalCache();
    if (cache) {
      agents = cache.agents;
      perAgentSkills = cache.skills;
      perAgentSkillDetails = cache.skillDetails;
      lastFetchTs = cache.ts;
      if (grid) grid.innerHTML = renderGrid();
      updateLastFetchLabel(page);
    }
    if (!isCacheFresh()) {
      await forceRefreshAgents(page);
    }
  } else {
    if (grid) grid.innerHTML = '<div style="color:var(--text-dim);padding:20px;text-align:center;">OpenClaw 未连接</div>';
  }

  let prevConnected = getState().connected;
  unsubState?.();
  unsubState = subscribe((s) => {
    if (saving) return;
    const refreshBtn = page.querySelector("#btn-refresh-agents") as HTMLElement | null;
    if (refreshBtn) refreshBtn.style.display = s.connected ? "inline" : "none";
    if (s.connected && !prevConnected) {
      forceRefreshAgents(page);
    } else if (!s.connected && prevConnected) {
      const g = page.querySelector("#agent-grid") as HTMLElement;
      if (g) g.innerHTML = '<div style="color:var(--text-dim);padding:20px;text-align:center;">OpenClaw 未连接</div>';
    }
    prevConnected = s.connected;
  });

  return page;
}

export function cleanup() {
  unsubState?.();
  unsubState = null;
  pendingOps = [];
  currentPage = null;
  agentsSnapshot = null;
  skillsSnapshot = null;
  dirtyIds.clear();
  saving = false;
}
