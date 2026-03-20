import { api, gwApi } from "../lib/api";
import { renderDropdown, getDropdownValue, setDropdownValue } from "../lib/dropdown";
import { showConfirm, showAlert } from "../lib/confirm";
import { el, escapeHtml } from "../lib/utils";



const API_TYPES = [
  { value: "openai-completions", label: "OpenAI 兼容 (最常用)" },
  { value: "anthropic-messages", label: "Anthropic 原生" },
  { value: "openai-responses", label: "OpenAI Responses" },
  { value: "google-gemini", label: "Google Gemini" },
];

const PROVIDER_PRESETS: { key: string; label: string; baseUrl: string; api: string; site?: string; desc?: string }[] = [
  { key: "siliconflow", label: "硅基流动", baseUrl: "https://api.siliconflow.cn/v1", api: "openai-completions", site: "https://cloud.siliconflow.cn/i/PFrw2an5", desc: "高性价比推理平台，支持 DeepSeek、Qwen 等开源模型" },
  { key: "volcengine", label: "火山引擎", baseUrl: "https://ark.cn-beijing.volces.com/api/v3", api: "openai-completions", site: "https://volcengine.com/L/Ph1OP5I3_GY", desc: "字节跳动旗下云平台，支持豆包等模型" },
  { key: "aliyun", label: "阿里云百炼", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", api: "openai-completions", site: "https://www.aliyun.com/benefit/ai/aistar?userCode=keahn2zr&clubBiz=subTask..12435175..10263..", desc: "阿里云 AI 大模型平台，支持通义千问全系列" },
  { key: "zhipu", label: "智谱 AI", baseUrl: "https://open.bigmodel.cn/api/paas/v4", api: "openai-completions", site: "https://www.bigmodel.cn/glm-coding?ic=3F6F9XYKTS", desc: "国产大模型领军企业，支持 GLM-4 全系列" },
  { key: "minimax", label: "MiniMax", baseUrl: "https://api.minimax.chat/v1", api: "openai-completions", site: "https://platform.minimaxi.com/subscribe/coding-plan?code=7pUc5oLo4K&source=link", desc: "国产多模态大模型，支持 MiniMax-Text 系列" },
  { key: "openai", label: "OpenAI 官方", baseUrl: "https://api.openai.com/v1", api: "openai-completions" },
  { key: "anthropic", label: "Anthropic 官方", baseUrl: "https://api.anthropic.com", api: "anthropic-messages" },
  { key: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", api: "openai-completions" },
  { key: "google", label: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta", api: "google-gemini" },
  { key: "nvidia", label: "NVIDIA NIM", baseUrl: "https://integrate.api.nvidia.com/v1", api: "openai-completions", desc: "英伟达推理平台，支持 Llama、Mistral 等模型" },
  { key: "ollama", label: "Ollama (本地)", baseUrl: "http://127.0.0.1:11434/v1", api: "openai-completions" },
  { key: "custom", label: "自定义", baseUrl: "", api: "openai-completions" },
];

interface ModelEntry {
  id: string;
  name?: string;
  contextWindow?: number;
  reasoning?: boolean;
  input?: string[];
  latency?: number | null;
  lastTestAt?: number;
  testStatus?: string;
  testError?: string;
}

interface ProviderEntry {
  baseUrl?: string;
  apiKey?: string;
  api?: string;
  models?: ModelEntry[];
}

interface PageState {
  config: Record<string, unknown> | null;
  activeProvider: string | null;
  expanded: boolean;
}

let _saveTimer: ReturnType<typeof setTimeout> | null = null;
let _originalProviderKeys: string[] = [];

function getApiTypeLabel(apiType: string): string {
  return API_TYPES.find(t => t.value === apiType)?.label || apiType || "未知";
}

function getProviders(config: Record<string, unknown>): Record<string, ProviderEntry> {
  const models = config?.models as Record<string, unknown> | undefined;
  return (models?.providers as Record<string, ProviderEntry>) || {};
}

function getCurrentPrimary(config: Record<string, unknown>): string {
  const agents = config?.agents as Record<string, unknown> | undefined;
  const defaults = agents?.defaults as Record<string, unknown> | undefined;
  const model = defaults?.model as Record<string, unknown> | undefined;
  return (model?.primary as string) || "";
}

function setPrimary(config: Record<string, unknown>, full: string) {
  if (!config.agents) config.agents = {};
  const agents = config.agents as Record<string, unknown>;
  if (!agents.defaults) agents.defaults = {};
  const defaults = agents.defaults as Record<string, unknown>;
  if (!defaults.model) defaults.model = {};
  (defaults.model as Record<string, unknown>).primary = full;
}

function collectAllModels(config: Record<string, unknown>): { provider: string; modelId: string; full: string }[] {
  const result: { provider: string; modelId: string; full: string }[] = [];
  const providers = getProviders(config);
  for (const [pk, pv] of Object.entries(providers)) {
    for (const m of pv.models || []) {
      if (m.id) result.push({ provider: pk, modelId: m.id, full: `${pk}/${m.id}` });
    }
  }
  return result;
}

function applyDefaultModel(config: Record<string, unknown>) {
  const allModels = collectAllModels(config);
  if (!config.agents) config.agents = {};
  const agents = config.agents as Record<string, unknown>;
  if (!agents.defaults) agents.defaults = {};
  const defaults = agents.defaults as Record<string, unknown>;
  if (!defaults.model) defaults.model = {};
  const model = defaults.model as Record<string, unknown>;

  if (!allModels.length) {
    model.primary = null;
    model.fallbacks = [];
    defaults.models = {};
    return;
  }

  let primary = getCurrentPrimary(config);
  if (!primary || !allModels.some(m => m.full === primary)) {
    setPrimary(config, allModels[0].full);
    primary = allModels[0].full;
  }
  const fallbacks = allModels.filter(m => m.full !== primary).map(m => m.full);
  model.primary = primary;
  model.fallbacks = fallbacks;
  const modelsMap: Record<string, Record<string, never>> = {};
  modelsMap[primary] = {};
  for (const fb of fallbacks) modelsMap[fb] = {};
  defaults.models = modelsMap;
}

let _saving = false;
let _pendingSave = false;

function autoSave(state: PageState) {
  clearTimeout(_saveTimer!);
  if (_saving) {
    _pendingSave = true;
    return;
  }
  _saveTimer = setTimeout(() => doAutoSave(state), 1000);
}

function buildSaveConfig(config: Record<string, unknown>): Record<string, unknown> {
  const clone = JSON.parse(JSON.stringify(config));
  const providers = (clone?.models as Record<string, unknown>)?.providers as Record<string, ProviderEntry> | undefined;
  if (providers) {
    for (const pv of Object.values(providers)) {
      if (pv.models) {
        pv.models = pv.models.map(m => {
          const clean: ModelEntry = { id: m.id, name: m.name || m.id };
          if (m.contextWindow) clean.contextWindow = m.contextWindow;
          if (m.reasoning) clean.reasoning = m.reasoning;
          if (m.input) clean.input = m.input;
          return clean;
        });
      }
    }
  }
  return clone;
}

async function doAutoSave(state: PageState) {
  if (_saving) { _pendingSave = true; return; }
  _saving = true;
  _pendingSave = false;
  try {
    if (!state.config) return;
    if (!gwApi.isConnected) {
      showAlert("OpenClaw 未连接，无法保存");
      return;
    }
    applyDefaultModel(state.config);
    const toSave = buildSaveConfig(state.config);
    const models = (toSave as Record<string, unknown>).models as Record<string, unknown> | undefined;
    const currentProviders = models?.providers as Record<string, unknown> | undefined;
    if (currentProviders) {
      for (const key of _originalProviderKeys) {
        if (!(key in currentProviders)) {
          currentProviders[key] = null;
        }
      }
    }
    _originalProviderKeys = Object.keys(currentProviders || {}).filter(k => currentProviders![k] !== null);
    const patch = {
      models,
      agents: (toSave as Record<string, unknown>).agents,
    };
    const fullConfig = await gwApi.configGet();
    if (models !== undefined) fullConfig.models = models;
    if (patch.agents !== undefined) fullConfig.agents = patch.agents;
    await gwApi.configSet(fullConfig);
  } catch (e) {
    console.error("[models] autoSave failed:", e);
    showAlert(`保存失败: ${e}`);
  } finally {
    _saving = false;
    if (_pendingSave) {
      _pendingSave = false;
      _saveTimer = setTimeout(() => doAutoSave(state), 2000);
    }
  }
}

// ===== Section build =====

function buildSection(): HTMLElement {
  return el(`<div>
    <!-- 模型服务商 -->
    <div class="settings-section">
      <div class="settings-title" style="display:flex;justify-content:space-between;align-items:center;">
        模型服务商
        <button class="btn btn-sm btn-primary" id="btn-add-provider">+ 添加服务商</button>
      </div>

      <div id="provider-tabs"></div>

      <div id="default-model-bar"></div>

      <div id="providers-list"></div>
    </div>

    <!-- Provider Modal -->
    <div class="modal-overlay" id="provider-modal">
      <div class="modal" style="width:460px;">
        <div class="modal-header"><div class="modal-title" id="provider-modal-title">添加服务商</div></div>
        <div class="modal-body">
          <div style="margin-bottom:14px;" id="preset-row">
            <div style="display:flex;gap:6px;flex-wrap:wrap;" id="preset-btns">
              ${PROVIDER_PRESETS.map(p => `<button class="preset-chip" data-preset="${p.key}">${p.label}</button>`).join("")}
            </div>
            <div id="preset-desc-box" style="display:none;margin-top:8px;padding:8px 12px;border:1px solid var(--card-border);border-radius:8px;background:var(--code-bg);font-size:12px;line-height:1.6;">
              <span id="preset-desc-text"></span>
              <a id="preset-site-link" href="#" target="_blank" rel="noopener" style="display:none;margin-left:4px;color:var(--blue);text-decoration:none;white-space:nowrap;"></a>
            </div>
          </div>
          <div style="margin-bottom:10px;">
            <label style="font-size:13px;color:var(--text-dim);display:block;margin-bottom:4px;">服务商名称</label>
            <input id="prov-name" type="text" placeholder="自定义标识名，用于区分不同来源"
              style="width:100%;padding:5px 10px;border:1px solid var(--card-border);border-radius:6px;background:var(--code-bg);color:var(--text);font-size:13px;outline:none;">
          </div>
          <div style="margin-bottom:10px;">
            <label style="font-size:13px;color:var(--text-dim);display:block;margin-bottom:4px;">接口地址</label>
            <input id="prov-url" type="text" placeholder="模型服务的 API 地址，通常以 /v1 结尾，Ollama 可直接填 http://127.0.0.1:11434"
              style="width:100%;padding:5px 10px;border:1px solid var(--card-border);border-radius:6px;background:var(--code-bg);color:var(--text);font-size:13px;outline:none;font-family:monospace;">
          </div>
          <div style="margin-bottom:10px;">
            <label style="font-size:13px;color:var(--text-dim);display:block;margin-bottom:4px;">密钥 (API Key)</label>
            <input id="prov-key" type="password" placeholder="sk-..."
              style="width:100%;padding:5px 10px;border:1px solid var(--card-border);border-radius:6px;background:var(--code-bg);color:var(--text);font-size:13px;outline:none;font-family:monospace;">
            <div style="font-size:12px;color:var(--text-dim);margin-top:4px;">访问服务所需的密钥，留空表示无需认证</div>
          </div>
          <div style="margin-bottom:12px;">
            <label style="font-size:13px;color:var(--text-dim);display:block;margin-bottom:4px;">接口类型</label>
            ${renderDropdown({ id: "prov-api", className: "cdd-full", options: API_TYPES.map(t => ({ value: t.value, label: t.label })) })}
          </div>
        </div>
        <div class="modal-footer">
          <button class="btn btn-sm" id="prov-cancel">取消</button>
          <button class="btn btn-sm btn-blue" id="prov-save">确定</button>
        </div>
      </div>
    </div>



    <!-- API Key Input Modal -->
    <div class="modal-overlay" id="apikey-modal">
      <div class="modal" style="width:420px;">
        <div class="modal-header"><div class="modal-title">输入 API Key</div></div>
        <div class="modal-body">
          <div style="margin-bottom:12px;">
            <label style="font-size:13px;color:var(--text-dim);display:block;margin-bottom:4px;">请输入该服务商的 API Key 以获取模型列表</label>
            <input id="apikey-input" type="password" placeholder="sk-..."
              style="width:100%;padding:8px 12px;border:1px solid var(--card-border);border-radius:6px;background:var(--code-bg);color:var(--text);font-size:14px;outline:none;font-family:monospace;">
            <div style="font-size:12px;color:var(--text-dim);margin-top:4px;">此密钥仅用于本次获取模型列表，不会保存到配置</div>
          </div>
        </div>
        <div class="modal-footer">
          <button class="btn btn-sm" id="apikey-cancel">取消</button>
          <button class="btn btn-sm btn-blue" id="apikey-confirm">确定</button>
        </div>
      </div>
    </div>

    <!-- Remote Models Modal -->
    <div class="modal-overlay" id="remote-modal">
      <div class="modal" style="width:500px;max-height:80vh;display:flex;flex-direction:column;">
        <div class="modal-header"><div class="modal-title" id="remote-modal-title">远程模型列表</div></div>
        <div class="modal-body" style="flex:1;overflow:hidden;display:flex;flex-direction:column;">
          <div style="margin-bottom:8px;display:flex;gap:8px;align-items:center;">
            <input type="text" id="remote-filter" placeholder="搜索模型..."
              style="flex:1;padding:6px 10px;border:1px solid var(--card-border);border-radius:6px;background:var(--code-bg);color:var(--text);font-size:13px;outline:none;">
            <button class="btn btn-sm" id="remote-toggle-all">全选</button>
          </div>
          <div id="remote-model-list" style="flex:1;overflow-y:auto;max-height:50vh;"></div>
          <div id="remote-selected-count" style="font-size:12px;color:var(--text-dim);margin-top:8px;">已选 0 个</div>
        </div>
        <div class="modal-footer">
          <button class="btn btn-sm" id="remote-cancel">取消</button>
          <button class="btn btn-sm btn-blue" id="remote-confirm">添加选中</button>
        </div>
      </div>
    </div>

    <!-- Model Edit Modal -->
    <div class="modal-overlay" id="model-edit-modal">
      <div class="modal" style="width:420px;">
        <div class="modal-header"><div class="modal-title" id="model-edit-title">编辑模型</div></div>
        <div class="modal-body">
          <div style="margin-bottom:12px;">
            <label style="font-size:13px;color:var(--text-dim);display:block;margin-bottom:4px;">模型 ID</label>
            <input id="edit-mdl-id" type="text"
              style="width:100%;padding:8px 12px;border:1px solid var(--card-border);border-radius:6px;background:var(--code-bg);color:var(--text);font-size:14px;outline:none;font-family:monospace;">
          </div>
          <div style="margin-bottom:12px;">
            <label style="font-size:13px;color:var(--text-dim);display:block;margin-bottom:4px;">显示名称</label>
            <input id="edit-mdl-name" type="text"
              style="width:100%;padding:8px 12px;border:1px solid var(--card-border);border-radius:6px;background:var(--code-bg);color:var(--text);font-size:14px;outline:none;">
          </div>
          <div style="margin-bottom:12px;">
            <label style="font-size:13px;color:var(--text-dim);display:block;margin-bottom:4px;">上下文长度</label>
            <input id="edit-mdl-ctx" type="number"
              style="width:100%;padding:8px 12px;border:1px solid var(--card-border);border-radius:6px;background:var(--code-bg);color:var(--text);font-size:14px;outline:none;">
          </div>
          <div style="margin-bottom:12px;">
            <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-dim);cursor:pointer;">
              <input type="checkbox" id="edit-mdl-reasoning"> 推理模型
            </label>
          </div>
        </div>
        <div class="modal-footer">
          <button class="btn btn-sm" id="edit-mdl-cancel">取消</button>
          <button class="btn btn-sm btn-blue" id="edit-mdl-save">保存</button>
        </div>
      </div>
    </div>
  </div>`);
}

// ===== Rendering =====

function renderDefaultBar(page: HTMLElement, state: PageState) {
  const bar = page.querySelector("#default-model-bar") as HTMLElement;
  if (!state.config) { bar.innerHTML = ""; return; }
  const providers = getProviders(state.config);
  const keys = Object.keys(providers);
  if (!keys.length) { bar.innerHTML = ""; return; }

  if (!state.activeProvider || !keys.includes(state.activeProvider)) {
    state.activeProvider = keys[0];
  }
  const activeKey = state.activeProvider!;
  const p = providers[activeKey];
  const models = p.models || [];

  const primary = getCurrentPrimary(state.config);
  const providerModels = models.map(m => ({ ...m, full: `${activeKey}/${m.id}` }));
  const providerPrimary = providerModels.find(m => m.full === primary);
  const providerFallbacks = providerModels.filter(m => m.full !== primary);
  const safePrimary = providerPrimary ? escapeHtml(providerPrimary.id) : "已使用其他服务商提供的模型";
  const safeActiveKey = escapeHtml(activeKey);

  bar.innerHTML = `
    <div style="margin-bottom:16px;padding:14px 16px;background:var(--card-bg);border:1px solid var(--card-border);border-top:none;border-radius:0 0 8px 8px;margin-top:-1px;">
      ${providerModels.length ? `
      <!-- Primary + fallbacks -->
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">
        <span style="font-size:13px;color:var(--text-dim);">主模型：</span>
        <code style="font-size:13px;color:var(--green)">${safePrimary}</code>
      </div>
      ${providerFallbacks.length ? `<div style="font-size:12px;color:var(--text-dim);line-height:1.6;">
        <span>已启用模型：</span>${providerFallbacks.map(f => `<code style="background:var(--code-bg);padding:1px 6px;border-radius:3px;font-size:11px;margin:2px 2px;">${escapeHtml(f.full.split("/").slice(1).join("/"))}</code>`).join(" ")}
      </div>` : ""}` : ""}
      <!-- Actions row -->
      <div style="display:flex;align-items:center;justify-content:space-between;margin-top:8px;">
        <div style="font-size:11px;color:var(--text-dim);">${providerModels.length ? "主模型不可用时，系统会自动切换到备选模型" : "暂无模型，请获取模型列表"}</div>
        <div style="display:flex;gap:6px;align-items:center;">
          <button class="btn btn-sm" data-action="edit-provider" data-key="${safeActiveKey}">编辑</button>
          <button class="btn btn-sm" data-action="fetch-models" data-key="${safeActiveKey}">获取模型列表</button>
          <button class="btn btn-sm" style="color:var(--red);" data-action="delete-provider" data-key="${safeActiveKey}">删除</button>
          ${models.length ? `<button class="btn btn-sm" id="btn-toggle-models" style="min-width:70px;">${state.expanded ? "收起模型 ▲" : "展开模型 ▼"}</button>` : ""}
        </div>
      </div>
    </div>`;

  // Bind actions in bar
  bar.querySelector("#btn-toggle-models")?.addEventListener("click", () => {
    state.expanded = !state.expanded;
    renderDefaultBar(page, state);
    renderProviders(page, state);
  });
  bar.querySelectorAll("button[data-action]").forEach(btn => {
    const b = btn as HTMLElement;
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      handleAction(b.dataset.action!, b, b.dataset.key!, page, state);
    });
  });
}

function renderProviders(page: HTMLElement, state: PageState) {
  // Render tabs
  const tabsEl = page.querySelector("#provider-tabs") as HTMLElement;
  const listEl = page.querySelector("#providers-list") as HTMLElement;
  if (!state.config) { tabsEl.innerHTML = ""; listEl.innerHTML = ""; return; }
  const providers = getProviders(state.config);
  const keys = Object.keys(providers);
  const primary = getCurrentPrimary(state.config);

  if (!keys.length) {
    tabsEl.innerHTML = "";
    listEl.innerHTML = "";
    return;
  }

  if (!state.activeProvider || !keys.includes(state.activeProvider)) {
    state.activeProvider = keys[0];
  }
  const activeKey = state.activeProvider!;

  // Tabs
  const tabs = keys.map(key => {
    const isActive = key === activeKey;
    return `<button class="provider-tab" data-tab-key="${escapeHtml(key)}" style="padding:7px 16px;font-size:13px;cursor:pointer;white-space:nowrap;position:relative;bottom:-1px;border:1px solid ${isActive ? "var(--card-border)" : "transparent"};border-bottom:1px solid ${isActive ? "var(--card-bg)" : "var(--card-border)"};border-radius:${isActive ? "6px 6px 0 0" : "0"};background:${isActive ? "var(--card-bg)" : "transparent"};color:${isActive ? "var(--text)" : "var(--text-dim)"};font-weight:${isActive ? "600" : "400"};">${escapeHtml(key)}</button>`;
  }).join("");
  tabsEl.innerHTML = `<div style="display:flex;gap:0;border-bottom:1px solid var(--card-border);">${tabs}</div>`;

  // Bind tab clicks
  tabsEl.querySelectorAll(".provider-tab").forEach(tab => {
    tab.addEventListener("click", () => {
      state.activeProvider = (tab as HTMLElement).dataset.tabKey!;
      renderDefaultBar(page, state);
      renderProviders(page, state);
    });
  });

  // Model list (only when expanded)
  if (!state.expanded) {
    listEl.innerHTML = "";
    return;
  }

  const models = (providers[activeKey]?.models || []) as ModelEntry[];
  listEl.innerHTML = models.length === 0
    ? `<div style="padding:12px 16px;color:var(--text-dim);font-size:13px;border:1px dashed var(--card-border);border-radius:6px;text-align:center;background:var(--card-bg);">暂无模型，点击「获取模型列表」添加</div>`
    : `<div style="display:flex;flex-direction:column;gap:8px;">${models.map(m => {
        const full = `${activeKey}/${m.id}`;
        const isPrimary = full === primary;
        const safeModelId = escapeHtml(m.id);
        const safeFull = escapeHtml(full);
        const safeActiveKey = escapeHtml(activeKey);
        let testTag = "";
        if (m.testStatus === "fail") {
          testTag = `<span style="font-size:11px;padding:1px 6px;border-radius:4px;background:rgba(255,60,60,0.15);color:var(--red);" title="${escapeHtml(m.testError || "")}">不可用</span>`;
        } else if (m.latency != null) {
          const color = m.latency < 3000 ? "var(--green)" : m.latency < 8000 ? "var(--yellow)" : "var(--red)";
          testTag = `<span style="font-size:11px;padding:1px 6px;border-radius:4px;background:rgba(255,255,255,0.06);color:${color};">${(m.latency / 1000).toFixed(1)}s</span>`;
        }
        const tags: string[] = [];
        if (isPrimary) tags.push('<span style="font-size:11px;background:var(--green);color:#fff;padding:1px 6px;border-radius:4px;">主模型</span>');
        if (m.reasoning) tags.push('<span style="font-size:11px;background:rgba(100,100,255,0.15);color:var(--blue);padding:1px 6px;border-radius:4px;">推理</span>');
        if (testTag) tags.push(testTag);
        const meta: string[] = [];
        if (m.contextWindow) meta.push((m.contextWindow / 1000) + "K 上下文");
        return `<div data-model-id="${safeModelId}" data-full="${safeFull}" style="display:flex;align-items:flex-start;justify-content:space-between;padding:10px 14px;background:var(--card-bg);border:1px solid var(--card-border);border-radius:6px;border-left:3px solid ${isPrimary ? "var(--green)" : "transparent"};${isPrimary ? "background:rgba(76,175,80,0.06);" : ""}">
          <div style="flex:1;min-width:0;">
            <div style="font-size:14px;font-weight:500;font-family:monospace;">${safeModelId}</div>
            ${tags.length ? `<div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:6px;">${tags.join("")}</div>` : ""}
            ${meta.length ? `<div style="font-size:12px;color:var(--text-dim);margin-top:4px;">${meta.join(" · ")}</div>` : ""}
          </div>
          <div style="display:flex;gap:6px;align-items:center;flex-shrink:0;margin-left:12px;">
            <button class="btn btn-sm" data-action="test-model" data-key="${safeActiveKey}" data-mid="${safeModelId}">测试</button>
            ${!isPrimary ? `<button class="btn btn-sm" data-action="set-primary" data-key="${safeActiveKey}" data-full="${safeFull}">设为主模型</button>` : ""}
            <button class="btn btn-sm" data-action="edit-model" data-key="${safeActiveKey}" data-mid="${safeModelId}">编辑</button>
            <button class="btn btn-sm" style="color:var(--red);" data-action="delete-model" data-key="${safeActiveKey}" data-mid="${safeModelId}">删除</button>
          </div>
        </div>`;
      }).join("")}</div>`;

  // Bind model action buttons
  listEl.querySelectorAll("button[data-action]").forEach(btn => {
    const b = btn as HTMLElement;
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      handleAction(b.dataset.action!, b, b.dataset.key!, page, state);
    });
  });
}

// ===== Actions =====

async function handleAction(action: string, btn: HTMLElement, providerKey: string, page: HTMLElement, state: PageState) {
  if (!state.config) return;
  const providers = getProviders(state.config);
  const provider = providers[providerKey];

  switch (action) {
    case "edit-provider":
      openProviderModal(page, state, providerKey);
      break;
    case "fetch-models":
      if (provider) await fetchRemoteModels(btn, page, state, providerKey);
      break;
    case "delete-provider":
      if (!await showConfirm(`确定删除「${providerKey}」及其所有模型？`)) return;
      delete providers[providerKey];
      if (state.activeProvider === providerKey) state.activeProvider = null;
      renderProviders(page, state);
      renderDefaultBar(page, state);
      autoSave(state);
      break;
    case "set-primary":
      setPrimary(state.config, btn.dataset.full!);
      renderProviders(page, state);
      renderDefaultBar(page, state);
      autoSave(state);
      break;
    case "test-model":
      if (provider) await doTestModel(btn, state, providerKey, btn.dataset.mid!, page);
      break;
    case "edit-model":
      if (provider) openModelEditModal(page, state, providerKey, btn.dataset.mid!);
      break;
    case "delete-model":
      if (!provider) return;
      if (!await showConfirm(`确定删除模型「${btn.dataset.mid}」？`)) return;
      provider.models = (provider.models || []).filter(m => m.id !== btn.dataset.mid);
      renderProviders(page, state);
      renderDefaultBar(page, state);
      autoSave(state);
      break;
  }
}

// ===== Provider modal =====

let _editingProviderKey: string | null = null;

function openProviderModal(page: HTMLElement, state: PageState, editKey: string | null) {
  _editingProviderKey = editKey;
  const modal = page.querySelector("#provider-modal") as HTMLElement;
  const title = page.querySelector("#provider-modal-title") as HTMLElement;
  const nameInput = page.querySelector("#prov-name") as HTMLInputElement;
  const urlInput = page.querySelector("#prov-url") as HTMLInputElement;
  const keyInput = page.querySelector("#prov-key") as HTMLInputElement;
  const presetRow = page.querySelector("#preset-row") as HTMLElement;

  const descBox = page.querySelector("#preset-desc-box") as HTMLElement;
  page.querySelectorAll("#preset-btns .preset-chip").forEach(b => b.classList.remove("active"));
  if (descBox) descBox.style.display = "none";

  if (editKey && state.config) {
    const p = getProviders(state.config)[editKey];
    title.textContent = `编辑 ${editKey}`;
    nameInput.value = editKey;
    nameInput.disabled = true;
    urlInput.value = p?.baseUrl || "";
    keyInput.value = "";
    setDropdownValue("prov-api", p?.api || "openai-completions");
    presetRow.style.display = "none";
  } else {
    title.textContent = "添加服务商";
    nameInput.value = "";
    nameInput.disabled = false;
    urlInput.value = "";
    keyInput.value = "";
    setDropdownValue("prov-api", "openai-completions");
    presetRow.style.display = "block";
  }
  modal.classList.add("open");
}

async function saveProvider(page: HTMLElement, state: PageState) {
  const name = (page.querySelector("#prov-name") as HTMLInputElement).value.trim();
  const url = (page.querySelector("#prov-url") as HTMLInputElement).value.trim();
  const key = (page.querySelector("#prov-key") as HTMLInputElement).value.trim();
  const apiType = getDropdownValue("prov-api");
  if (!name) { showAlert("请填写服务商名称"); return; }

  if (!state.config!.models) state.config!.models = {};
  const models = state.config!.models as Record<string, unknown>;
  if (!models.providers) models.providers = {};
  const providers = models.providers as Record<string, ProviderEntry>;

  const isNew = !_editingProviderKey;

  if (_editingProviderKey) {
    const p = providers[_editingProviderKey];
    if (p) { p.baseUrl = url; if (key) p.apiKey = key; p.api = apiType; }
  } else {
    providers[name] = { baseUrl: url, apiKey: key, api: apiType, models: [] };
  }

  page.querySelector("#provider-modal")!.classList.remove("open");
  if (isNew) state.activeProvider = name;
  renderProviders(page, state);
  renderDefaultBar(page, state);

  if (isNew && key) {
    const fetchBtn = page.querySelector(`[data-action="fetch-models"][data-key="${name}"]`) as HTMLElement | null;
    if (fetchBtn) {
      await fetchRemoteModels(fetchBtn, page, state, name, key);
    }
  } else {
    autoSave(state);
  }
}



// ===== Remote models =====

let _remoteProviderKey: string | null = null;
let _remoteIds: string[] = [];
let _remoteExistingIds: Set<string> = new Set();
let _apikeyResolve: ((key: string | null) => void) | null = null;

function promptApiKey(page: HTMLElement): Promise<string | null> {
  return new Promise(resolve => {
    _apikeyResolve = resolve;
    (page.querySelector("#apikey-input") as HTMLInputElement).value = "";
    page.querySelector("#apikey-modal")!.classList.add("open");
    (page.querySelector("#apikey-input") as HTMLInputElement).focus();
  });
}

async function fetchRemoteModels(btn: HTMLElement, page: HTMLElement, state: PageState, providerKey: string, providedApiKey?: string) {
  const provider = getProviders(state.config!)[providerKey];
  if (!provider) return;

  let apiKey: string | null;
  if (providedApiKey) {
    apiKey = providedApiKey;
  } else {
    apiKey = await promptApiKey(page);
    if (!apiKey) return;
  }

  btn.textContent = "获取中...";
  (btn as HTMLButtonElement).disabled = true;

  try {
    const ids = await api.listRemoteModels(provider.baseUrl || "", apiKey);
    btn.textContent = "获取模型列表";
    (btn as HTMLButtonElement).disabled = false;

    _remoteProviderKey = providerKey;
    _remoteIds = ids;
    _remoteExistingIds = new Set((provider.models || []).map(m => m.id));

    (page.querySelector("#remote-modal-title") as HTMLElement).textContent = `远程模型列表 — ${providerKey} (${ids.length} 个)`;
    renderRemoteList(page, "");
    page.querySelector("#remote-modal")!.classList.add("open");
    (page.querySelector("#remote-filter") as HTMLInputElement).value = "";
    (page.querySelector("#remote-filter") as HTMLInputElement).focus();
  } catch (e) {
    console.error("[models] fetchRemoteModels failed:", e);
    btn.textContent = "获取模型列表";
    (btn as HTMLButtonElement).disabled = false;
    showAlert(`获取模型列表失败: ${e}`);
  }
}

function renderRemoteList(page: HTMLElement, filter: string) {
  const listEl = page.querySelector("#remote-model-list") as HTMLElement;
  const filtered = filter ? _remoteIds.filter(id => id.toLowerCase().includes(filter.toLowerCase())) : _remoteIds;

  listEl.innerHTML = filtered.map(id => {
    const exists = _remoteExistingIds.has(id);
    const safeId = escapeHtml(id);
    return `<label style="display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:4px;cursor:pointer;${exists ? "opacity:0.5;" : ""}">
      <input type="checkbox" class="remote-cb" data-id="${safeId}" ${exists ? "disabled" : ""}>
      <code style="font-size:13px;">${safeId}</code>
      ${exists ? '<span style="font-size:11px;color:var(--text-dim);">(已添加)</span>' : ""}
    </label>`;
  }).join("");

  updateRemoteCount(page);
}

function updateRemoteCount(page: HTMLElement) {
  const n = (page.querySelector("#remote-model-list") as HTMLElement).querySelectorAll(".remote-cb:checked").length;
  (page.querySelector("#remote-selected-count") as HTMLElement).textContent = `已选 ${n} 个`;
}

// ===== Model edit modal =====

let _editModelProvider: string | null = null;
let _editModelId: string | null = null;

function openModelEditModal(page: HTMLElement, state: PageState, providerKey: string, modelId: string) {
  _editModelProvider = providerKey;
  _editModelId = modelId;
  const provider = getProviders(state.config!)[providerKey];
  const model = (provider?.models || []).find(m => m.id === modelId);
  if (!model) return;

  (page.querySelector("#model-edit-title") as HTMLElement).textContent = `编辑模型: ${modelId}`;
  (page.querySelector("#edit-mdl-id") as HTMLInputElement).value = model.id;
  (page.querySelector("#edit-mdl-name") as HTMLInputElement).value = model.name || "";
  (page.querySelector("#edit-mdl-ctx") as HTMLInputElement).value = model.contextWindow ? String(model.contextWindow) : "";
  (page.querySelector("#edit-mdl-reasoning") as HTMLInputElement).checked = !!model.reasoning;
  page.querySelector("#model-edit-modal")!.classList.add("open");
}

// ===== Test model =====

async function doTestModel(btn: HTMLElement, state: PageState, providerKey: string, modelId: string, page: HTMLElement) {
  const provider = getProviders(state.config!)[providerKey];
  if (!provider) return;
  const model = (provider.models || []).find(m => m.id === modelId);
  if (!model) return;

  const origText = btn.textContent;
  btn.textContent = "测试中...";
  (btn as HTMLButtonElement).disabled = true;

  const start = Date.now();
  try {
    await api.testModel(provider.baseUrl || "", provider.apiKey || "", modelId);
    model.latency = Date.now() - start;
    model.lastTestAt = Date.now();
    model.testStatus = "ok";
    delete model.testError;
  } catch (e) {
    model.latency = null;
    model.lastTestAt = Date.now();
    model.testStatus = "fail";
    model.testError = String(e).slice(0, 100);
  } finally {
    btn.textContent = origText;
    (btn as HTMLButtonElement).disabled = false;
    renderProviders(page, state);
    try {
      if (gwApi.isConnected) {
        await gwApi.configPatch({ models: (state.config as Record<string, unknown>)?.models });
      }
    } catch { /* ignore */ }
  }
}

// ===== Event binding =====

function bindEvents(page: HTMLElement, state: PageState) {
  // Add provider
  page.querySelector("#btn-add-provider")!.addEventListener("click", () => openProviderModal(page, state, null));

  // Provider modal
  page.querySelector("#prov-cancel")!.addEventListener("click", () => page.querySelector("#provider-modal")!.classList.remove("open"));
  page.querySelector("#preset-btns")!.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest("[data-preset]") as HTMLElement;
    if (!btn) return;
    const preset = PROVIDER_PRESETS.find(p => p.key === btn.dataset.preset);
    if (!preset) return;
    page.querySelectorAll("#preset-btns .preset-chip").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    (page.querySelector("#prov-name") as HTMLInputElement).value = preset.key;
    (page.querySelector("#prov-url") as HTMLInputElement).value = preset.baseUrl;
    setDropdownValue("prov-api", preset.api);
    const descBox = page.querySelector("#preset-desc-box") as HTMLElement;
    const descText = page.querySelector("#preset-desc-text") as HTMLElement;
    const siteLink = page.querySelector("#preset-site-link") as HTMLAnchorElement;
    if (preset.desc || preset.site) {
      descBox.style.display = "block";
      descText.textContent = preset.desc || "";
      if (preset.site) {
        siteLink.style.display = "inline";
        siteLink.href = preset.site;
        siteLink.textContent = `→ 访问 ${preset.label}官网`;
      } else {
        siteLink.style.display = "none";
      }
    } else {
      descBox.style.display = "none";
    }
  });
  page.querySelector("#prov-save")!.addEventListener("click", () => saveProvider(page, state));

  // API key modal
  page.querySelector("#apikey-cancel")!.addEventListener("click", () => {
    page.querySelector("#apikey-modal")!.classList.remove("open");
    _apikeyResolve?.(null);
    _apikeyResolve = null;
  });
  page.querySelector("#apikey-confirm")!.addEventListener("click", () => {
    const key = (page.querySelector("#apikey-input") as HTMLInputElement).value.trim();
    page.querySelector("#apikey-modal")!.classList.remove("open");
    _apikeyResolve?.(key || null);
    _apikeyResolve = null;
  });

  // Remote modal
  page.querySelector("#remote-cancel")!.addEventListener("click", () => page.querySelector("#remote-modal")!.classList.remove("open"));
  (page.querySelector("#remote-filter") as HTMLInputElement).addEventListener("input", (e) => {
    renderRemoteList(page, (e.target as HTMLInputElement).value.trim());
  });
  page.querySelector("#remote-toggle-all")!.addEventListener("click", () => {
    const cbs = (page.querySelector("#remote-model-list") as HTMLElement).querySelectorAll(".remote-cb:not(:disabled)") as NodeListOf<HTMLInputElement>;
    const allChecked = [...cbs].every(cb => cb.checked);
    cbs.forEach(cb => { cb.checked = !allChecked; });
    updateRemoteCount(page);
  });
  page.querySelector("#remote-model-list")!.addEventListener("change", () => updateRemoteCount(page));
  page.querySelector("#remote-confirm")!.addEventListener("click", () => {
    const selected = [...(page.querySelector("#remote-model-list") as HTMLElement).querySelectorAll(".remote-cb:checked")].map(cb => (cb as HTMLInputElement).dataset.id!);
    if (!selected.length) { showAlert("请至少选择一个模型"); return; }
    if (!_remoteProviderKey || !state.config) return;

    const provider = getProviders(state.config)[_remoteProviderKey];
    if (!provider.models) provider.models = [];
    for (const id of selected) {
      provider.models.push({ id, name: id, input: ["text", "image"] });
    }
    page.querySelector("#remote-modal")!.classList.remove("open");
    renderProviders(page, state);
    renderDefaultBar(page, state);
    autoSave(state);
  });

  // Model edit modal
  page.querySelector("#edit-mdl-cancel")!.addEventListener("click", () => page.querySelector("#model-edit-modal")!.classList.remove("open"));
  page.querySelector("#edit-mdl-save")!.addEventListener("click", () => {
    if (!_editModelProvider || !_editModelId || !state.config) return;
    const provider = getProviders(state.config)[_editModelProvider];
    const model = (provider?.models || []).find(m => m.id === _editModelId);
    if (!model) return;
    const newId = (page.querySelector("#edit-mdl-id") as HTMLInputElement).value.trim();
    if (!newId) { showAlert("模型 ID 不能为空"); return; }
    model.id = newId;
    model.name = (page.querySelector("#edit-mdl-name") as HTMLInputElement).value.trim() || newId;
    model.contextWindow = parseInt((page.querySelector("#edit-mdl-ctx") as HTMLInputElement).value) || undefined;
    model.reasoning = (page.querySelector("#edit-mdl-reasoning") as HTMLInputElement).checked;
    page.querySelector("#model-edit-modal")!.classList.remove("open");
    renderProviders(page, state);
    renderDefaultBar(page, state);
    autoSave(state);
  });
}

// ===== Exports =====

export async function renderModelsSection(existingConfig?: Record<string, unknown>): Promise<HTMLElement> {
  const state: PageState = { config: null, activeProvider: null, expanded: false };
  const section = buildSection();
  bindEvents(section, state);

  try {
    state.config = existingConfig || (gwApi.isConnected ? await gwApi.configGet() : {});
    const providers = getProviders(state.config!);
    _originalProviderKeys = Object.keys(providers);
  } catch (e) {
    console.error("[models] renderModelsSection: config load failed:", e);
    state.config = {};
  }
  renderDefaultBar(section, state);
  renderProviders(section, state);

  return section;
}

export function cleanupModels() {
  if (_saveTimer) { clearTimeout(_saveTimer); _saveTimer = null; }
}
