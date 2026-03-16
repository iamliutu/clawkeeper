import { escapeHtml } from "./utils";

const EMOJI_CATEGORIES: { label: string; icon: string; emojis: string[] }[] = [
  {
    label: "常用",
    icon: "⭐",
    emojis: [
      "😀","😎","🤖","👨‍💻","👩‍💻","🧑‍💻","🤓","🧠","💡","🔥",
      "⚡","🚀","✨","🎯","🎨","🔧","🛠️","⚙️","📦","📝",
      "📚","🔍","🌐","💬","🤝","👾","🐱","🐶","🦊","🐼",
    ],
  },
  {
    label: "表情",
    icon: "😊",
    emojis: [
      "😀","😃","😄","😁","😆","😅","🤣","😂","🙂","😊",
      "😇","🥰","😍","🤩","😘","😗","😋","😛","😜","🤪",
      "😎","🤓","🧐","🤔","🤫","🤭","😏","😌","😴","🤤",
      "😷","🤒","🤕","🤢","🤮","🥴","😵","🤯","🥳","🥸",
      "😈","👿","💀","☠️","👻","👽","👾","🤖","💩","😺",
    ],
  },
  {
    label: "人物",
    icon: "👤",
    emojis: [
      "👶","👧","🧒","👦","👩","🧑","👨","👵","🧓","👴",
      "👨‍💻","👩‍💻","🧑‍💻","👨‍🔬","👩‍🔬","👨‍🎨","👩‍🎨","👨‍🏫","👩‍🏫","👨‍🚀",
      "👩‍🚀","🧑‍🚀","🥷","🧙","🧙‍♂️","🧙‍♀️","🦸","🦸‍♂️","🦸‍♀️","🦹",
      "👮","🕵️","💂","👷","🤴","👸","👳","👲","🧕","🤵",
      "👰","🤰","🫄","🤱","👼","🎅","🤶","🧑‍🎄","🧛","🧟",
    ],
  },
  {
    label: "动物",
    icon: "🐾",
    emojis: [
      "🐶","🐱","🐭","🐹","🐰","🦊","🐻","🐼","🐻‍❄️","🐨",
      "🐯","🦁","🐮","🐷","🐸","🐵","🙈","🙉","🙊","🐔",
      "🐧","🐦","🐤","🦆","🦅","🦉","🦇","🐺","🐗","🐴",
      "🦄","🐝","🐛","🦋","🐌","🐞","🐜","🪲","🐢","🐍",
      "🦎","🦖","🦕","🐙","🦑","🦐","🦞","🐠","🐟","🐬",
    ],
  },
  {
    label: "物品",
    icon: "💻",
    emojis: [
      "💻","🖥️","🖨️","⌨️","🖱️","💾","💿","📱","📞","☎️",
      "📺","📻","🎙️","🎚️","🎛️","⏰","⏳","📡","🔋","🔌",
      "💡","🔦","🕯️","🧯","🪣","🔧","🔨","⚒️","🛠️","⚙️",
      "🔩","🧲","🔬","🔭","📐","📏","✂️","📎","📌","📍",
      "🔑","🗝️","🔒","🔓","📁","📂","📊","📈","📉","📋",
    ],
  },
  {
    label: "符号",
    icon: "💠",
    emojis: [
      "❤️","🧡","💛","💚","💙","💜","🖤","🤍","🤎","💔",
      "💯","💢","💥","💫","💦","💨","🕳️","💣","💬","👁️‍🗨️",
      "⭐","🌟","✨","⚡","🔥","💧","🌊","🎵","🎶","🔔",
      "📣","📢","✅","❌","❓","❗","⚠️","🚫","♻️","🔰",
      "⚜️","🔱","🏁","🚩","🎌","🏴","🏳️","🏳️‍🌈","🔴","🟠",
    ],
  },
  {
    label: "自然",
    icon: "🌿",
    emojis: [
      "🌸","💮","🏵️","🌹","🥀","🌺","🌻","🌼","🌷","🌱",
      "🪴","🌲","🌳","🌴","🌵","🌾","🌿","☘️","🍀","🍁",
      "🍂","🍃","🍄","🌍","🌎","🌏","🌕","🌙","⭐","🌟",
      "🌈","☀️","🌤️","⛅","🌥️","🌦️","🌧️","⛈️","🌩️","🌪️",
      "❄️","☃️","⛄","🔥","💧","🌊","🏔️","⛰️","🌋","🏝️",
    ],
  },
  {
    label: "食物",
    icon: "🍕",
    emojis: [
      "🍎","🍐","🍊","🍋","🍌","🍉","🍇","🍓","🫐","🍈",
      "🍒","🍑","🥭","🍍","🥥","🥝","🍅","🍆","🥑","🥦",
      "🌽","🌶️","🫑","🥒","🥬","🥕","🧄","🧅","🥔","🍠",
      "🍕","🍔","🍟","🌭","🍿","🧂","🥚","🍳","🧈","🥞",
      "🧇","🥓","🥩","🍗","🍖","🌮","🌯","🫔","🥙","🧆",
    ],
  },
];

type PickerState = {
  container: HTMLElement;
  inputEl: HTMLElement;
  value: string;
  onChange?: (emoji: string) => void;
};

const pickers = new Map<string, PickerState>();

function buildPickerHtml(id: string, value: string, placeholder: string): string {
  const safeId = escapeHtml(id);
  const safeValue = escapeHtml(value);
  const display = value ? escapeHtml(value) : `<span style="color:var(--text-dim);font-size:13px;">${escapeHtml(placeholder)}</span>`;
  return `<div class="emoji-picker" id="epk-${safeId}" data-value="${safeValue}">
    <div class="emoji-picker-input" id="epk-input-${safeId}">
      <span class="emoji-picker-display">${display}</span>
      <span class="emoji-picker-arrow">▾</span>
    </div>
    <div class="emoji-picker-popup" id="epk-popup-${safeId}">
      <div class="emoji-picker-tabs" id="epk-tabs-${safeId}">
        ${EMOJI_CATEGORIES.map((c, i) =>
          `<span class="emoji-picker-tab${i === 0 ? " active" : ""}" data-cat="${i}" title="${escapeHtml(c.label)}">${escapeHtml(c.icon)}</span>`
        ).join("")}
      </div>
      <div class="emoji-picker-grid" id="epk-grid-${safeId}">
        ${renderGrid(0)}
      </div>
      <div class="emoji-picker-footer">
        <button class="emoji-picker-clear" id="epk-clear-${safeId}">清除</button>
      </div>
    </div>
  </div>`;
}

function renderGrid(catIndex: number): string {
  const cat = EMOJI_CATEGORIES[catIndex];
  if (!cat) return "";
  return cat.emojis.map(e => `<span class="emoji-picker-cell" data-emoji="${escapeHtml(e)}">${escapeHtml(e)}</span>`).join("");
}

export function emojiPickerHtml(id: string, placeholder: string, value = ""): string {
  return buildPickerHtml(id, value, placeholder);
}

export function initEmojiPicker(
  container: HTMLElement,
  id: string,
  onChange?: (emoji: string) => void,
): void {
  const root = container.querySelector(`#epk-${id}`) as HTMLElement;
  if (!root) return;

  const inputEl = root.querySelector(`#epk-input-${id}`) as HTMLElement;
  const popup = root.querySelector(`#epk-popup-${id}`) as HTMLElement;
  const grid = root.querySelector(`#epk-grid-${id}`) as HTMLElement;
  const tabs = root.querySelector(`#epk-tabs-${id}`) as HTMLElement;
  const clearBtn = root.querySelector(`#epk-clear-${id}`) as HTMLElement;
  const display = inputEl.querySelector(".emoji-picker-display") as HTMLElement;

  const existingVal = root.dataset.value || "";
  const state: PickerState = { container: root, inputEl, value: existingVal, onChange };
  pickers.set(id, state);

  inputEl.addEventListener("click", (e) => {
    e.stopPropagation();
    const isOpen = root.classList.contains("open");
    closeAllPickers();
    if (!isOpen) root.classList.add("open");
  });

  tabs.addEventListener("click", (e) => {
    const tab = (e.target as HTMLElement).closest(".emoji-picker-tab") as HTMLElement | null;
    if (!tab) return;
    const catIdx = parseInt(tab.dataset.cat || "0", 10);
    tabs.querySelectorAll(".emoji-picker-tab").forEach(t => t.classList.remove("active"));
    tab.classList.add("active");
    grid.innerHTML = renderGrid(catIdx);
  });

  grid.addEventListener("click", (e) => {
    const cell = (e.target as HTMLElement).closest(".emoji-picker-cell") as HTMLElement | null;
    if (!cell) return;
    const emoji = cell.dataset.emoji || "";
    state.value = emoji;
    root.dataset.value = emoji;
    display.innerHTML = emoji;
    root.classList.remove("open");
    onChange?.(emoji);
  });

  clearBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    state.value = "";
    root.dataset.value = "";
    display.innerHTML = `<span style="color:var(--text-dim);font-size:13px;">点击选择</span>`;
    root.classList.remove("open");
    onChange?.("");
  });

  popup.addEventListener("click", (e) => e.stopPropagation());
}

export function getEmojiPickerValue(id: string): string {
  const state = pickers.get(id);
  if (state) return state.value;
  const root = document.querySelector(`#epk-${id}`) as HTMLElement | null;
  return root?.dataset.value || "";
}

function closeAllPickers() {
  document.querySelectorAll(".emoji-picker.open").forEach(el => el.classList.remove("open"));
}

document.addEventListener("click", () => closeAllPickers());
