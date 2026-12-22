import { invoke } from "@tauri-apps/api/core";

export const isApp = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const KEY = "gridnote:";

/** Sheets are JSON files in the app's data folder, or localStorage when opened in a browser. */
export async function loadAll(): Promise<string[]> {
  if (isApp) return invoke<string[]>("load_sheets");
  return Object.keys(localStorage).filter((k) => k.startsWith(KEY)).map((k) => localStorage.getItem(k)!);
}
export async function save(id: string, json: string): Promise<void> {
  if (isApp) await invoke("save_sheet", { id, json });
  else localStorage.setItem(KEY + id, json);
}
export async function remove(id: string): Promise<void> {
  if (isApp) await invoke("remove_sheet", { id });
  else localStorage.removeItem(KEY + id);
}
export const region = async () => (isApp ? invoke<string>("region").catch(() => navigator.language) : navigator.language);

export async function exportFile(name: string, bytes: Uint8Array): Promise<void> {
  if (isApp) return void (await invoke("export_file", { name, bytes: Array.from(bytes) }));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([bytes as BlobPart]));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
export function openLink(url: string) {
  if (!/^(https?:\/\/|mailto:)/i.test(url)) return;
  if (isApp) void invoke("open_link", { url });
  else window.open(url, "_blank", "noopener");
}
