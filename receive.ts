import { appendProject, key, projectRows } from "./history.ts";
import { address, fragment, type createBinary } from "./binary.ts";
import { importBundle } from "../ncg2dlut_vcs/import.ts";
import { importDag, integrate } from "../ncg2dlut_vcs/integrate.ts";

export function setupReceive(codec: Awaited<ReturnType<typeof createBinary>>, saved: () => boolean) {
  const input = document.querySelector<HTMLInputElement>("#incoming")!;
  const field = document.querySelector<HTMLFieldSetElement>("#receive")!;
  const ref = document.querySelector<HTMLSelectElement>("#ref")!;
  const strategy = document.querySelector<HTMLSelectElement>("#strategy")!;
  const button = document.querySelector<HTMLButtonElement>("#apply-bundle")!;
  const status = document.querySelector<HTMLElement>("#preview")!;
  const fileName = document.querySelector<HTMLElement>("#bundle-name")!;
  const dialog = document.querySelector<HTMLDialogElement>("#history")!;
  let data: Awaited<ReturnType<typeof importBundle>> | undefined;
  function preview() {
    const tip = data?.commits.find(c => c.id === ref.value);
    button.disabled = !tip;
    if (!tip) return;
    const board = codec.decode(tip.bytes);
    status.textContent = [tip.id.slice(0,10), board.width + "×" + board.height,
      tip.message.split("\n")[0].slice(0,100), data!.commits.length + " 件の履歴"].join("  ");
  }
  ref.onchange = preview;
  async function load(file?: File) {
    data = undefined;
    fileName.textContent = file && file !== input.files?.[0] ? file.name : "";
    ref.replaceChildren();
    button.disabled = true;
    status.textContent = "";
    if (!file) return;
    field.disabled = true;
    try {
      status.textContent = "履歴を検査中…";
      if (file.size > 64 * 1024 * 1024) throw new Error("Bundle の上限は64 MiBです");
      const parsed = await importBundle(new Uint8Array(await file.arrayBuffer()));
      for (const c of parsed.commits) codec.decode(c.bytes);
      data = parsed;
      ref.add(new Option("HEAD", data.head));
      for (const [name, oid] of data.refs) {
        if (name.startsWith("refs/heads/")) ref.add(new Option(name.slice(11), oid));
      }
      preview();
    } catch (error) {
      status.textContent = String(error);
      input.value = "";
    } finally { field.disabled = false; }
  }
  input.onchange = () => void load(input.files?.[0]);
  button.onclick = async () => {
    if (!data) return;
    const mode = strategy.value;
    const hash = location.hash;
    field.disabled = true;
    try {
      const local = new URLSearchParams(hash.slice(1)).get("l");
      const repo = mode === "new" ? crypto.randomUUID() : local?.split(".")[0];
      if (!repo || !saved()) throw new Error("現在の回路の保存完了を待ってください");
      const rows = await projectRows(repo);
      const base = rows.find(r => key(r) === local);
      const incoming = importDag(repo, rows, data.commits);
      const remote = incoming.ids.get(ref.value);
      if (!remote) throw new Error("選択した版がありません");
      const history = rows.concat(incoming.added);
      let head = remote;
      const added = [...incoming.added];
      if (mode !== "new") {
        if (!base || !(mode === "override" || mode === "merge" || mode === "rebase"))
          throw new Error("現在の版を開き直してください");
        const result = integrate(history, base.id, remote, mode, codec);
        added.push(...result.added);
        head = result.head;
      }
      const item = added.find(r => r.id === head) ?? rows.find(r => r.id === head);
      if (!item) throw new Error("統合結果がありません");
      const board = codec.decode(item.bytes);
      const next = address(key(item), await fragment(new Uint8Array(item.bytes)));
      if (hash !== location.hash || !saved() || !dialog.open) throw new Error("画面が変わったため取込を中止しました");
      if (!confirm(strategy.selectedOptions[0].text + " / " + ref.selectedOptions[0].text +
          "\n" + board.width + "×" + board.height + "、追加する版 " + added.length + " 件\nこの結果を保存して開きますか？")) return;
      await appendProject(added, head, mode, base);
      dialog.close();
      if (location.hash === hash) location.hash = next;
      data = undefined;
      ref.replaceChildren();
      button.disabled = true;
      status.textContent = "";
      input.value = "";
      fileName.textContent = "";
    } catch (error) { status.textContent = String(error); }
    finally { field.disabled = false; }
  };
  return async (file?: File) => {
    const local = new URLSearchParams(location.hash.slice(1)).has("l");
    strategy.disabled = !local;
    if (!local || file) strategy.value = "new";
    if (!file) return;
    input.value = "";
    field.closest("details")!.open = true;
    field.scrollIntoView({block:"nearest"});
    await load(file);
    if (dialog.open) field.scrollIntoView({block:"nearest"});
  };
}
