function el(html: string): HTMLElement {
  const t = document.createElement("template");
  t.innerHTML = html.trim();
  return t.content.firstElementChild as HTMLElement;
}

function buildPage(): HTMLElement {

  const page = el(`<div>
    <h1 class="page-title">安排工作</h1>
    <p class="page-desc">给虚拟员工分配任务。员工么，就是你给活就干，没活就摸鱼。</p>

    <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;">

      <!-- 方式一：绑定通道（推荐） -->
      <div class="card" style="padding:20px;position:relative;overflow:hidden;">
        <span style="position:absolute;top:12px;right:-30px;background:var(--accent);color:#fff;font-size:11px;font-weight:600;padding:2px 36px;transform:rotate(45deg);letter-spacing:1px;">推荐</span>
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:16px;">
          <span style="font-size:24px;width:44px;height:44px;display:flex;align-items:center;justify-content:center;background:rgba(59,130,246,0.1);border-radius:10px;">
            <svg viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg" width="22" height="22" fill="rgb(59,130,246)"><path d="M640 0H384C277.12 0 192 85.12 192 192v640c0 106.88 85.12 192 192 192h256c106.88 0 192-85.12 192-192V192C832 85.12 746.88 0 640 0zM512 896a48 48 0 1 1 0-96 48 48 0 0 1 0 96zm256-160H256V192h512v544z"/></svg>
          </span>
          <div>
            <div style="font-size:15px;font-weight:600;color:var(--text);">通过社交软件</div>
            <div style="font-size:12px;color:var(--text-dim);margin-top:2px;">飞书 / 钉钉 / 企微 / QQ 等</div>
          </div>
        </div>
        <div style="font-size:13px;color:var(--text-dim);line-height:1.7;">
          在设置中绑定消息通道后，可以直接在日常使用的社交软件中与虚拟员工聊天，随时随地安排工作任务。
        </div>
        <div style="margin-top:14px;padding:10px 14px;background:var(--code-bg);border-radius:8px;font-size:12px;color:var(--text-dim);line-height:1.6;">
          适合正式使用<br>在设置页面绑定通道
        </div>
      </div>

      <!-- 方式二：面板 -->
      <div class="card" style="padding:20px;">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:16px;">
          <span style="font-size:24px;width:44px;height:44px;display:flex;align-items:center;justify-content:center;background:rgba(76,175,80,0.1);border-radius:10px;">
            <svg viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg" width="22" height="22" fill="var(--green)"><path d="M928 64H96C42.98 64 0 106.98 0 160v576c0 53.02 42.98 96 96 96h288l96 128 96-128h352c53.02 0 96-42.98 96-96V160c0-53.02-42.98-96-96-96zM288 480a48 48 0 1 1 0-96 48 48 0 0 1 0 96zm224 0a48 48 0 1 1 0-96 48 48 0 0 1 0 96zm224 0a48 48 0 1 1 0-96 48 48 0 0 1 0 96z"/></svg>
          </span>
          <div>
            <div style="font-size:15px;font-weight:600;color:var(--text);">通过面板聊天</div>
            <div style="font-size:12px;color:var(--text-dim);margin-top:2px;">使用 OpenClaw 内置 Web 面板</div>
          </div>
        </div>
        <div style="font-size:13px;color:var(--text-dim);line-height:1.7;">
          打开 Gateway 自带的 Control UI 面板，在聊天界面中直接与虚拟员工对话，下达工作指令。
        </div>
        <div style="margin-top:14px;padding:10px 14px;background:var(--code-bg);border-radius:8px;font-size:12px;color:var(--text-dim);line-height:1.6;">
          适合临时体验<br>在仪表盘的面板中进入
        </div>
      </div>

    </div>

    <!-- 使用提示 -->
    <div class="card" style="margin-top:16px;padding:16px 20px;">
      <div style="font-size:14px;font-weight:600;color:var(--text);margin-bottom:12px;">使用提示</div>
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px;">
        <div style="padding:12px;background:var(--code-bg);border-radius:8px;">
          <div style="font-size:20px;margin-bottom:6px;">1</div>
          <div style="font-size:13px;font-weight:500;color:var(--text);margin-bottom:4px;">启动 Gateway</div>
          <div style="font-size:12px;color:var(--text-dim);line-height:1.5;">确保 OpenClaw Gateway 已启动并正常运行</div>
        </div>
        <div style="padding:12px;background:var(--code-bg);border-radius:8px;">
          <div style="font-size:20px;margin-bottom:6px;">2</div>
          <div style="font-size:13px;font-weight:500;color:var(--text);margin-bottom:4px;">选择方式</div>
          <div style="font-size:12px;color:var(--text-dim);line-height:1.5;">通过面板直接聊天，或在 IM 通道中发消息</div>
        </div>
        <div style="padding:12px;background:var(--code-bg);border-radius:8px;">
          <div style="font-size:20px;margin-bottom:6px;">3</div>
          <div style="font-size:13px;font-weight:500;color:var(--text);margin-bottom:4px;">下达指令</div>
          <div style="font-size:12px;color:var(--text-dim);line-height:1.5;">用自然语言描述任务，虚拟员工会自动执行</div>
        </div>
      </div>
    </div>
  </div>`);

  return page;
}

export function render(): HTMLElement {
  return buildPage();
}

export function cleanup() {}
