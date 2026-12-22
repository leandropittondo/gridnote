type Child = Node | string | null | undefined | false;
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, any> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "html") el.innerHTML = v;
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...(children.filter((c) => c !== null && c !== undefined && c !== false) as (Node | string)[]));
  return el;
}
export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

const P: Record<string, string> = {
  sidebar: '<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="M9 4.5v15"/>',
  compose: '<path d="M20 12v5.5a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.500v-11A2.500 2.500 0 0 1 6.500 4H12"/><path d="m18.400 3.600 2 2L12 14l-2.700.700L10 12z"/>',
  search: '<circle cx="11" cy="11" r="6.500"/><path d="m16 16 4.500 4.500"/>',
  format: '<path d="m3 18 4.500-12L12 18M4.500 14h6"/><circle cx="17" cy="14.500" r="3.500"/><path d="M20.500 11v7"/>',
  check: '<circle cx="12" cy="12" r="8.500"/><path d="m8.500 12.300 2.500 2.500 4.700-5.300"/>',
  sum: '<path d="M17.500 7V5h-11l6 7-6 7h11v-2"/>',
  more: '<circle cx="12" cy="12" r="8.500"/><path d="M8.500 12h.01M12 12h.01M15.500 12h.01" stroke-width="2.200"/>',
  trash: '<path d="M5 7h14M10 7V4.500h4V7M7 7l.800 12.500h8.400L17 7"/>',
  close: '<path d="m7 7 10 10M17 7 7 17"/>',
  up: '<path d="m7 14 5-5 5 5"/>', down: '<path d="m7 10 5 5 5-5"/>',
  left: '<path d="M4 6h16M4 12h10M4 18h13"/>', center: '<path d="M4 6h16M7 12h10M5.500 18h13"/>', right: '<path d="M4 6h16M10 12h10M7 18h13"/>',
  wrap: '<path d="M4 6h16M4 12h13a3 3 0 0 1 0 6h-4m0 0 2-2m-2 2 2 2M4 18h5"/>',
  pin: '<path d="M9 4h6l-1 6 3 3.500H7L10 10zM12 13.500V20"/>',
  back: '<path d="m14 6-6 6 6 6"/>',
};
export const icon = (name: string) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name]}</svg>`;

let open: { el: HTMLElement; close: () => void } | null = null;
export const closePopover = () => open?.close();

/** Shows el at a point, kept on screen, until a click outside or Escape. */
export function popover(el: HTMLElement, x: number, y: number, opts: { right?: boolean; owner?: HTMLElement; onclose?: () => void } = {}) {
  closePopover();
  el.classList.add("popover");
  document.body.append(el);
  const { width, height } = el.getBoundingClientRect();
  if (opts.right) x -= width;
  el.style.left = Math.max(8, Math.min(x, innerWidth - width - 8)) + "px";
  el.style.top = Math.max(8, Math.min(y, innerHeight - height - 8)) + "px";
  const away = (e: Event) => { const t = e.target as Node; if (!el.contains(t) && !opts.owner?.contains(t)) close(); };
  const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); close(); } };
  const close = () => {
    el.remove();
    removeEventListener("pointerdown", away, true);
    removeEventListener("keydown", key, true);
    removeEventListener("blur", close);
    open = null;
    opts.onclose?.();
  };
  addEventListener("pointerdown", away, true);
  addEventListener("keydown", key, true);
  addEventListener("blur", close);
  open = { el, close };
}

export type Item = { label: string; key?: string; danger?: boolean; off?: boolean; checked?: boolean; run: () => void } | "-" | false;
export function menu(items: Item[], x: number, y: number, opts: { right?: boolean; owner?: HTMLElement } = {}) {
  const el = h("div", { class: "menu", role: "menu", tabindex: -1 }), before = document.activeElement as HTMLElement | null;
  for (const it of items) {
    if (!it) continue;
    if (it === "-") { el.append(h("hr")); continue; }
    el.append(h("button", { role: "menuitem", class: it.danger ? "danger" : "", disabled: it.off, onclick: () => { closePopover(); it.run(); } },
      h("span", { class: "tick" }, it.checked ? "✓" : ""), h("span", { class: "label" }, it.label), it.key ? h("kbd", {}, it.key) : null));
  }
  popover(el, x, y, { ...opts, onclose: () => before?.focus({ preventScroll: true }) });
  el.focus({ preventScroll: true });
  const move = (d: number) => {
    const all = [...el.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")], i = all.indexOf(document.activeElement as HTMLButtonElement);
    all[(i + d + all.length) % all.length]?.focus();
  };
  el.addEventListener("keydown", (e) => { if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); move(e.key === "ArrowDown" ? 1 : i0(el)); } });
}
const i0 = (el: HTMLElement) => (el.contains(document.activeElement) ? -1 : 0);

let toastEl: HTMLElement | null = null;
export function toast(text: string, action?: { label: string; run: () => void }) {
  toastEl?.remove();
  const el = (toastEl = h("div", { class: "toast", role: "status" }, text));
  if (action) el.append(h("button", { onclick: () => { el.remove(); action.run(); } }, action.label));
  document.body.append(el);
  setTimeout(() => el.remove(), 5000);
}
