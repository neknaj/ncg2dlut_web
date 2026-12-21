import { historyLayout, type Entry, type HistoryLine } from "../ncg2dlut_vcs/index.ts";
import { address, fragment, type createBinary, type Design } from "./binary.ts";
import { catalog, derive, key, localBytes } from "./history.ts";

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => el<HTMLButtonElement>(id);
const pageSize = 64, rowHeight = 44;
const time = new Intl.DateTimeFormat("ja-JP", {
  month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
});
const short = (id: string) => id.slice(0, 6);
const color = (lane: number) => "hsl(" + (200 + 137 * lane) % 360 + " 80% 68%)";
let generation = 0;

function preview(board: Design) {
  const canvas = el<HTMLCanvasElement>("version-map");
  const ctx = canvas.getContext("2d")!;
  const {width, height, luts} = board;
  const pitch = Math.min(canvas.width / width, canvas.height / height);
  const x = (canvas.width - width * pitch) / 2;
  const y = (canvas.height - height * pitch) / 2;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#191919";
  ctx.fillRect(x, y, width * pitch, height * pitch);
  ctx.fillStyle = "#ccc";
  const size = Math.max(1, pitch - (pitch >= 8 ? 2 : 0));
  for (let i = 0; i < luts.length; i++) {
    if (luts[i]) ctx.fillRect(x + i % width * pitch, y + Math.floor(i / width) * pitch, size, size);
  }
}

// Draw continuous lanes across rows and clip edges at page boundaries.
function graph(lines: HistoryLine[], start: number, end: number) {
  const ord = new Map(lines.map((line, i) => [line.id, i]));
  const x = (lane: number) => lane * 15 + 11;
  const y = (i: number) => (i - start + .5) * rowHeight;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const height = (end - start) * rowHeight;
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("height", String(height));
  let maxLane = 0;
  for (let i = 0; i < end; ++i) {
    const line = lines[i];
    for (const [parent, lane] of line.parents) {
      const j = ord.get(parent)!;
      if (j < start) continue;
      maxLane = Math.max(maxLane, lane);
      const edge = document.createElementNS(svg.namespaceURI, "path");
      const from = i < start ? 0 : y(i);
      const to = Math.min(y(j), height);
      const bend = Math.min(from + rowHeight * .8, to);
      edge.setAttribute("d", i < start ? `M${x(lane)},0V${to}` :
        `M${x(line.lane)},${from}C${x(line.lane)},${from+18} ${x(lane)},${bend-18} ${x(lane)},${bend}V${to}`);
      edge.setAttribute("fill", "none");
      edge.setAttribute("stroke", color(lane));
      edge.setAttribute("stroke-width", "2");
      svg.append(edge);
    }
    if (i >= start) maxLane = Math.max(maxLane, line.lane);
  }
  lines.slice(start, end).forEach((line, n) => {
    const dot = document.createElementNS(svg.namespaceURI, "circle");
    dot.setAttribute("cx", String(x(line.lane)));
    dot.setAttribute("cy", String(y(n + start)));
    dot.setAttribute("r", line.tip ? "5" : "3");
    dot.setAttribute("fill", color(line.lane));
    svg.append(dot);
  });
  const width = x(maxLane) + 12;
  svg.setAttribute("width", String(width));
  return {svg, width};
}

export async function browse(codec: Awaited<ReturnType<typeof createBinary>>, local: string | null,
    saved: () => boolean) {
  const dialog = el<HTMLDialogElement>("history");
  const entries = el("entries"), projects = el("projects"), status = el("history-status");
  const search = el<HTMLInputElement>("project-search"), link = el<HTMLAnchorElement>("open-version");
  const form = el<HTMLFormElement>("derive"), name = el<HTMLInputElement>("derive-name");
  const branch = button("branch-version"), orphan = button("orphan-version");
  const request = ++generation;
  const [current, , revision] = local?.split(".") ?? [];
  const {rows, names} = await catalog();
  if (request !== generation) return;
  const groups = new Map<string, Entry[]>();
  const byId = new Map(rows.map(row => [row.id, row]));
  rows.sort((a,b) => b.time - a.time);
  for (const row of rows) {
    if (!groups.has(row.repo)) groups.set(row.repo, []);
    groups.get(row.repo)!.push(row);
  }
  let repo = "", lines: HistoryLine[] = [], start = 0;
  let selected: Entry | undefined, serial = 0;
  let mode: "branch" | "orphan" = "branch";
  const title = (id: string) => names.get(id) || "無題 " + short(id);
  const fail = (e: unknown) => { status.textContent = String(e); };
  function cancel() {
    form.hidden = true;
    branch.parentElement!.hidden = false;
  }
  function select(line: HistoryLine) {
    const row = byId.get(line.id)!;
    selected = row;
    const token = ++serial;
    cancel();
    link.removeAttribute("href");
    branch.disabled = orphan.disabled = true;
    for (const item of entries.querySelectorAll("button")) {
      item.setAttribute("aria-pressed", String(item.dataset.id === line.id));
    }
    el("selected-version").textContent = row.message || "自動保存";
    el("version-caption").textContent = "読込中…";
    el<HTMLCanvasElement>("version-map").getContext("2d")!.clearRect(0, 0, 480, 260);
    status.textContent = "";
    const valid = () => generation === request && serial === token && dialog.open;
    void localBytes(key(row)).then(async bytes => {
      if (!valid()) return;
      const board = codec.decode(bytes);
      preview(board);
      el("version-caption").textContent = board.width + " × " + board.height + "　" +
        new Date(row.time).toLocaleString("ja-JP") + "　" + short(row.id);
      link.href = address(key(row), "");
      branch.disabled = orphan.disabled = false;
      const hash = await fragment(new Uint8Array(bytes));
      if (valid()) link.href = address(key(row), hash);
    }).catch(e => { if (valid()) fail(e); });
  }
  function page(index: number) {
    start = Math.floor(index / pageSize) * pageSize;
    const end = Math.min(start + pageSize, lines.length);
    const {svg, width} = graph(lines, start, end);
    const list = document.createElement("div");
    list.style.setProperty("--lanes", width + "px");
    list.style.setProperty("--row", rowHeight + "px");
    list.append(svg);
    for (const line of lines.slice(start, end)) {
      const row = byId.get(line.id)!, root = byId.get(line.branch)!;
      const action = document.createElement("button");
      action.dataset.id = row.id;
      if (row.id === revision) action.setAttribute("aria-current", "page");
      const label = action.appendChild(document.createElement("span"));
      label.textContent = (row.id === revision ? "編集中　" : "") +
        (row.fork ? "分岐　" : "") + (row.message || "自動保存");
      const labelBranch = root.parent ? root.message || "分岐 " + short(root.id) : "main";
      action.appendChild(document.createElement("small")).textContent =
        time.format(row.time) + "　" + labelBranch + (line.tip ? " 先頭" : "");
      action.title = row.id + (row.parent ? " ← " + [row.parent, ...row.extraParents ?? []].map(short).join(", ") : "");
      action.onclick = () => select(line);
      list.append(action);
    }
    entries.replaceChildren(list);
    entries.setAttribute("aria-busy", "false");
    button("newer").disabled = start === 0;
    button("older").disabled = end === lines.length;
    el("history-page").textContent = (start + 1) + " – " + end;
    entries.scrollTop = Math.max(0, (index - start - 2) * rowHeight);
    select(lines[index]);
  }
  function project(id: string) {
    repo = id;
    lines = historyLayout(groups.get(id)!);
    el("history-name").textContent = title(id);
    el("revision-count").textContent = lines.length + " 版";
    for (const item of projects.querySelectorAll("button")) item.setAttribute("aria-pressed", String(item.dataset.repo === id));
    page(Math.max(0, lines.findIndex(l => l.id === revision)));
  }
  function listProjects() {
    projects.replaceChildren();
    for (const [id, all] of groups) {
      if (!title(id).toLowerCase().includes(search.value.toLowerCase().trim())) continue;
      const item = projects.appendChild(document.createElement("button"));
      item.dataset.repo = id;
      item.setAttribute("aria-pressed", String(repo === id));
      item.appendChild(document.createElement("span")).textContent = title(id);
      item.appendChild(document.createElement("small")).textContent =
        (id === current ? "編集中　" : "") + time.format(all[0].time) + "　" + all.length + " 版";
      item.onclick = () => project(id);
    }
    if (!projects.childElementCount) projects.textContent = "該当する回路がありません";
  }
  function begin(next: typeof mode) {
    mode = next;
    branch.parentElement!.hidden = true;
    form.hidden = false;
    const fork = mode === "branch";
    el("derive-label").textContent = fork ? "分岐名" : "新しい回路名";
    el("derive-note").textContent = fork ? "元の履歴を残し、この版から別の経路で編集する。" :
      "この版の回路を複製し、新しいプロジェクトの初版にする。元の履歴はそのまま残る。";
    button("create-version").textContent = fork ? "分岐して開く" : "新規作成して開く";
    name.value = "";
    name.focus();
  }
  branch.onclick = () => begin("branch");
  orphan.onclick = () => begin("orphan");
  button("cancel-version").onclick = cancel;
  form.onsubmit = async event => {
    event.preventDefault();
    if (!selected || !name.value.trim()) return;
    if (!saved()) { status.textContent = "現在の回路の保存完了を待ってください"; return; }
    const hash = location.hash;
    const submit = button("create-version");
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      const item = await derive(selected, mode, name.value);
      const next = address(key(item), await fragment(new Uint8Array(item.bytes)));
      if (hash !== location.hash || !saved() || !dialog.open || generation !== request) return;
      dialog.close();
      location.hash = next;
    } catch (error) { fail(error); }
    finally { submit.disabled = false; }
  };
  search.value = "";
  search.oninput = listProjects;
  button("newer").onclick = () => page(start - pageSize);
  button("older").onclick = () => page(start + pageSize);
  listProjects();
  entries.replaceChildren();
  status.textContent = "";
  dialog.showModal();
  if (groups.size) project(groups.has(current) ? current : rows[0].repo);
  else status.textContent = "保存された版がありません";
}
