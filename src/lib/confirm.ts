/** Custom confirm dialog for Tauri WebView (native confirm() is not supported) */
export function showConfirm(message: string): Promise<boolean> {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay open";
    overlay.innerHTML = `
      <div class="modal" style="max-width:400px;">
        <div class="modal-header"><div class="modal-title">确认操作</div></div>
        <div class="modal-body" style="font-size:14px;color:var(--text);line-height:1.6;white-space:pre-wrap;">${escapeHtml(message)}</div>
        <div class="modal-footer">
          <button class="btn btn-sm" data-role="cancel">取消</button>
          <button class="btn btn-sm" style="color:var(--red);border-color:var(--red);" data-role="confirm">确定</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const close = (result: boolean) => {
      overlay.remove();
      resolve(result);
    };

    overlay.querySelector("[data-role=cancel]")!.addEventListener("click", () => close(false));
    overlay.querySelector("[data-role=confirm]")!.addEventListener("click", () => close(true));
    (overlay.querySelector("[data-role=confirm]") as HTMLElement).focus();
  });
}

export function showAlert(message: string): Promise<void> {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay open";
    overlay.innerHTML = `
      <div class="modal" style="max-width:400px;">
        <div class="modal-header"><div class="modal-title">提示</div></div>
        <div class="modal-body" style="font-size:14px;color:var(--text);line-height:1.6;white-space:pre-wrap;">${escapeHtml(message)}</div>
        <div class="modal-footer">
          <button class="btn btn-sm btn-blue" data-role="ok">确定</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    overlay.querySelector("[data-role=ok]")!.addEventListener("click", () => { overlay.remove(); resolve(); });
    (overlay.querySelector("[data-role=ok]") as HTMLElement).focus();
  });
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
