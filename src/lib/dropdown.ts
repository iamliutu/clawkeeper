import { escapeHtml } from "./utils";

export interface DropdownOption {
  value: string;
  label: string;
}

export interface DropdownConfig {
  id: string;
  options: DropdownOption[];
  selected?: string;
  className?: string;
  style?: string;
  placeholder?: string;
}

// Global event delegation - handles all dropdowns automatically
let delegationInstalled = false;
const changeHandlers = new Map<string, (value: string) => void>();

function installDelegation() {
  if (delegationInstalled) return;
  delegationInstalled = true;

  document.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;

    // Check if clicked on a trigger
    const trigger = target.closest(".cdd-trigger");
    if (trigger) {
      const dd = trigger.closest(".cdd") as HTMLElement;
      if (!dd) return;
      e.stopPropagation();
      // Close all other dropdowns
      document.querySelectorAll(".cdd.open").forEach(d => {
        if (d !== dd) d.classList.remove("open");
      });
      dd.classList.toggle("open");
      return;
    }

    // Check if clicked on a menu item
    const item = target.closest(".cdd-item") as HTMLElement;
    if (item) {
      const dd = item.closest(".cdd") as HTMLElement;
      if (!dd) return;
      const value = item.dataset.value ?? "";
      const id = dd.id;
      setDropdownValue(id, value);
      dd.classList.remove("open");
      const handler = changeHandlers.get(id);
      if (handler) handler(value);
      return;
    }

    // Clicked outside - close all
    document.querySelectorAll(".cdd.open").forEach(d => d.classList.remove("open"));
  });
}

/** Generate HTML for a custom dropdown */
export function renderDropdown(cfg: DropdownConfig): string {
  installDelegation();
  const sel = cfg.options.find(o => o.value === cfg.selected);
  const label = sel ? sel.label : (cfg.placeholder || cfg.options[0]?.label || "");
  const cls = cfg.className ? ` ${cfg.className}` : "";
  const style = cfg.style ? ` style="${cfg.style}"` : "";
  return `<div class="cdd${cls}" id="${escapeHtml(cfg.id)}" data-value="${escapeHtml(sel?.value ?? cfg.options[0]?.value ?? "")}"${style}>
    <div class="cdd-trigger">
      <span class="cdd-label">${escapeHtml(label)}</span>
      <svg class="cdd-arrow" width="12" height="12" viewBox="0 0 12 12"><path fill="currentColor" d="M6 8L1 3h10z"/></svg>
    </div>
    <div class="cdd-menu">
      ${cfg.options.map(o =>
        `<div class="cdd-item${o.value === (sel?.value ?? cfg.options[0]?.value) ? " active" : ""}" data-value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</div>`
      ).join("")}
    </div>
  </div>`;
}

/** Update dropdown options dynamically */
export function updateDropdownOptions(id: string, options: DropdownOption[], selected?: string): void {
  const el = document.getElementById(id);
  if (!el) return;
  const menu = el.querySelector(".cdd-menu") as HTMLElement;
  const label = el.querySelector(".cdd-label") as HTMLElement;
  if (!menu || !label) return;

  const sel = options.find(o => o.value === selected) || options[0];
  el.dataset.value = sel?.value ?? "";
  label.textContent = sel?.label ?? "";
  menu.innerHTML = options.map(o =>
    `<div class="cdd-item${o.value === sel?.value ? " active" : ""}" data-value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</div>`
  ).join("");
}

/** Get selected value */
export function getDropdownValue(id: string): string {
  return document.getElementById(id)?.dataset.value ?? "";
}

/** Set selected value programmatically */
export function setDropdownValue(id: string, value: string): void {
  const el = document.getElementById(id);
  if (!el) return;
  el.dataset.value = value;
  const label = el.querySelector(".cdd-label") as HTMLElement;
  const items = el.querySelectorAll(".cdd-item");
  items.forEach(item => {
    const div = item as HTMLElement;
    const isActive = div.dataset.value === value;
    div.classList.toggle("active", isActive);
    if (isActive && label) label.textContent = div.textContent ?? "";
  });
}

/** Bind change handler. Call after DOM is ready. */
export function onDropdownChange(id: string, handler: (value: string) => void): () => void {
  installDelegation();
  changeHandlers.set(id, handler);
  return () => { changeHandlers.delete(id); };
}
