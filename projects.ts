import { historyLayout, type HistoryLine } from "../ncg2dlut_vcs/index.ts";
import { address, fragment, type createBinary, type Design } from "./binary.ts";
import { catalog, changeProject, derive, key, localBytes, type CatalogEntry } from "./history.ts";
import { groupProjects, projectList, projectTime, projectEntry, setupSort } from "./project-list.ts";
import { loadLut } from "@neknaj/ncg2dlut-wat";
import { previewGlyph, wiringOnly } from "./editor.ts";

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => el<HTMLButtonElement>(id);
const pageSize = 64, rowHeight = 48;
const time = new Intl.DateTimeFormat("ja-JP", {
  month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
});
const short = (id: string) => id.slice(0, 6);
const color = (lane: number) => "hsl(" + (200 + 137 * lane) % 360 + " 80% 68%)";
let generation = 0;

const lutApi = loadLut();
function preview(board: Design, api: Awaited<typeof lutApi>) {
  const view = el("version-map");
  const {width, height, luts} = board;
  const first = Math.max(0,luts.findIndex(lut=>lut!==0n));
  const symbols=new Map<bigint,ReturnType<typeof previewGlyph>>();
  function draw(actual:boolean, focusX=first%width+.5, focusY=Math.floor(first/width)+.5) {
    view.onscroll=null;
    view.replaceChildren();
    const pitch = actual ? 48 : Math.min(64,view.clientWidth / width,view.clientHeight / height);
    const layer = document.createElement("div");
    layer.classList.toggle("actual",actual);
    layer.style.width = width*pitch+"px";
    layer.style.height = height*pitch+"px";
    view.append(layer);
    button("map-fit").setAttribute("aria-pressed",String(!actual));
    button("map-normal").setAttribute("aria-pressed",String(actual));
    el("map-zoom").textContent = actual ? "48 px/セル" : +(pitch/48*100).toPrecision(3)+"%";
    view.scrollLeft=focusX*pitch-view.clientWidth/2;
    view.scrollTop=focusY*pitch-view.clientHeight/2;
    layer.onclick=e=>{
      const r=layer.getBoundingClientRect();
      draw(!actual,(e.clientX-r.left)/pitch,(e.clientY-r.top)/pitch);
    };
    if (pitch<10) {
      // Keep long, narrow circuits legible even when a row is subpixel.
      const canvas=layer.appendChild(document.createElement("canvas"));
      canvas.width=Math.ceil(width*pitch*2);canvas.height=Math.ceil(height*pitch*2);
      canvas.style.cssText="display:block;width:100%;height:100%";
      const ctx=canvas.getContext("2d")!;
      const size=Math.max(1,2*pitch-Number(pitch>=3));
      const wire=new Map<bigint,boolean>();
      for (let i=0;i<luts.length;i++) {
        if (!luts[i]) continue;
        if (!wire.has(luts[i]) && wire.size<512) wire.set(luts[i],wiringOnly(luts[i],api));
        ctx.fillStyle=wire.get(luts[i]) ? "#76c6ff" : "#f2ad57";
        ctx.fillRect((i%width)*pitch*2,Math.floor(i/width)*pitch*2,size,size);
      }
      return;
    }
    // At 100% build only the cells visible in the scroll window.
    function windowCells(){
      const fragment=document.createDocumentFragment();
      const right=Math.min(width,Math.ceil((view.scrollLeft+view.clientWidth)/pitch));
      const bottom=Math.min(height,Math.ceil((view.scrollTop+view.clientHeight)/pitch));
      const left=Math.floor(view.scrollLeft/pitch);
      for(let y=Math.floor(view.scrollTop/pitch);y<bottom;y++) for(let x=left;x<right;x++){
        const item=fragment.appendChild(document.createElement("i"));
        item.style.cssText="left:"+x*pitch+"px;top:"+y*pitch+"px;width:"+pitch+"px;height:"+pitch+"px";
        const lut=luts[y*width+x];
        if (!lut) continue;
        const symbol=symbols.get(lut) ?? previewGlyph(lut,api);
        if (symbols.size<512) symbols.set(lut,symbol);
        item.style.backgroundImage=symbol.image;
        item.title="("+(x+1)+", "+(y+1)+")\n"+symbol.description;
      }
      layer.replaceChildren(fragment);
    }
    view.onscroll=windowCells;
    windowCells();
  }
  button("map-fit").onclick=()=>draw(false);
  button("map-normal").onclick=()=>draw(true);
  draw(Math.min(view.clientWidth/width,view.clientHeight/height)<16);
}

// Draw continuous lanes across rows and clip edges at page boundaries.
function graph(lines: HistoryLine[], start: number, end: number, colors: Map<string,string>) {
  const ord = new Map(lines.map((line, i) => [line.id, i]));
  const x = (lane: number) => lane * 22 + 14;
  const y = (i: number) => (i - start + .5) * rowHeight;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const height = (end - start) * rowHeight;
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("height", String(height));
  let maxLane = 0;
  for (let i = 0; i < end; ++i) {
    const line = lines[i];
    for (const [n,[parent, lane]] of line.parents.entries()) {
      const j = ord.get(parent)!;
      if (j < start) continue;
      maxLane = Math.max(maxLane, lane);
      const edge = document.createElementNS(svg.namespaceURI, "path");
      const from = y(i), to = y(j);
      // Keep the same cubic on either page of a page break. SVG clips
      // the off-page section instead of bending an edge to fit the page.
      edge.setAttribute("d", line.lane === lane ? `M${x(lane)},${from}V${to}` :
        `M${x(line.lane)},${from}C${x(line.lane)},${from+20} ${x(lane)},${from+12} ${x(lane)},${from+32}V${to}`);
      edge.setAttribute("fill", "none");
      edge.setAttribute("stroke", colors.get(n ? lines[j].branch : line.branch)!);
      edge.setAttribute("stroke-width", "2.5");
      svg.append(edge);
    }
    if (i >= start) maxLane = Math.max(maxLane, line.lane);
  }
  lines.slice(start, end).forEach((line, n) => {
    const dot = document.createElementNS(svg.namespaceURI, "circle");
    dot.setAttribute("cx", String(x(line.lane)));
    dot.setAttribute("cy", String(y(n + start)));
    const ink = colors.get(line.branch)!;
    dot.setAttribute("r", line.tip ? "6" : "4.5");
    dot.setAttribute("fill", line.tip ? "#111" : ink);
    dot.setAttribute("stroke", ink);
    dot.setAttribute("stroke-width",line.tip ? "3" : "1");
    svg.append(dot);
  });
  const width = x(maxLane) + 16;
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
  const sort = el<HTMLSelectElement>("project-order");
  const bin = button("project-bin");
  const trash = button("trash-project"), restore = button("restore-project"), purge = button("delete-project");
  let inBin = false;
  let snapshot = await catalog();
  if (request !== generation) return;
  setupSort(sort);
  let groups = groupProjects(snapshot);
  let byId = new Map(snapshot.rows.map(row => [row.id,row]));
  let repo = "", lines: HistoryLine[] = [], start = 0;
  const tips = el<HTMLSelectElement>("branch-tip");
  const colors = new Map<string,string>();
  function branchName(line: HistoryLine) {
    const root = byId.get(line.branch)!;
    return root.parent ? root.message || "分岐 " + short(root.id) : "main";
  }
  function jump(id:string) {
    const index=lines.findIndex(l=>l.id===id);
    if (index>=0) page(index);
  }
  tips.onchange=()=>jump(tips.value);
  let selected: CatalogEntry | undefined, serial = 0;
  let mode: "branch" | "orphan" = "branch";
  const fail = (e: unknown) => { status.textContent = String(e); };
  function cancel() {
    form.hidden = true;
    branch.parentElement!.hidden = inBin;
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
    tips.value=line.tip ? line.id : "";
    const parents=el("version-parents");
    parents.textContent=line.parents.length ? (line.parents.length>1?"合流元 ":"親の版 ") : "初版";
    for(const [id] of line.parents) {
      const parent=byId.get(id)!;
      const go=parents.appendChild(document.createElement("button"));
      go.textContent=short(id);
      go.title=time.format(parent.time)+"　"+(parent.message||"自動保存");
      go.onclick=()=>jump(id);
    }
    el("version-caption").textContent = "読込中…";
    el("version-map").replaceChildren();
    status.textContent = "";
    const valid = () => generation === request && serial === token && dialog.open;
    void localBytes(key(row)).then(async bytes => {
      if (!valid()) return;
      const board = codec.decode(bytes);
      const api=await lutApi;
      if (!valid()) return;
      preview(board,api);
      el("version-caption").textContent = board.width + " × " + board.height + "　" +
        new Date(row.time).toLocaleString("ja-JP") + "　" + short(row.id);
      if (inBin) return;
      link.href = address(key(row), "") + (row.view ?? "");
      branch.disabled = orphan.disabled = false;
      const hash = await fragment(new Uint8Array(bytes));
      if (valid()) link.href = address(key(row), hash) + (row.view ?? "");
    }).catch(e => { if (valid()) fail(e); });
  }
  function page(index: number) {
    start = Math.floor(index / pageSize) * pageSize;
    const end = Math.min(start + pageSize, lines.length);
    const {svg, width} = graph(lines, start, end, colors);
    const list = document.createElement("div");
    list.style.setProperty("--lanes", width + "px");
    list.style.setProperty("--row", rowHeight + "px");
    list.append(svg);
    for (const line of lines.slice(start, end)) {
      const row = byId.get(line.id)!;
      const action = document.createElement("button");
      action.dataset.id = row.id;
      if (row.id === revision) action.setAttribute("aria-current", "page");
      const label = action.appendChild(document.createElement("span"));
      label.textContent = (row.id === revision ? "編集中　" : "") +
        (line.parents.length>1 ? "合流　" : row.fork ? "分岐　" : "") + (row.message || "自動保存");
      const meta = action.appendChild(document.createElement("small"));
      meta.textContent = time.format(row.time) + "　";
      const branchLabel = meta.appendChild(document.createElement("b"));
      branchLabel.textContent = branchName(line) + (line.tip ? " 先頭" : "");
      branchLabel.style.color = colors.get(line.branch)!;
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
    const active = groups.get(id)!;
    lines = historyLayout(active.rows);
    colors.clear();
    tips.replaceChildren(new Option("分岐を選択",""));
    for (const line of [...lines].reverse()) {
      if (colors.has(line.branch)) continue;
      colors.set(line.branch,color(colors.size));
    }
    for (const line of lines) {
      if (line.tip) tips.add(new Option(branchName(line)+"　"+short(line.id),line.id));
    }
    el("branch-nav").hidden = colors.size<=1;
    el("history-name").textContent = active.name;
    el("revision-count").textContent = lines.length + " 版　" + colors.size + " ブランチ";
    for (const item of projects.querySelectorAll("button")) item.setAttribute("aria-pressed", String(item.dataset.repo === id));
    const tip = id === current ? revision : projectEntry(active,sort.value).id;
    page(Math.max(0, lines.findIndex(l => l.id === tip)));
  }
  function listProjects() {
    projects.replaceChildren();
    const filtered = projectList(groups,sort.value,search.value,inBin);
    const count = [...groups.values()].filter(p=>p.info?.trashed).length;
    bin.textContent = inBin ? "一覧に戻る" : "ごみ箱 ("+count+")";
    bin.setAttribute("aria-pressed",String(inBin));
    for (const group of filtered) {
      const {repo:id, name, rows:all} = group;
      const item = projects.appendChild(document.createElement("button"));
      item.dataset.repo = id;
      item.setAttribute("aria-pressed", String(repo === id));
      item.appendChild(document.createElement("span")).textContent = name;
      item.appendChild(document.createElement("small")).textContent =
        (id === current ? "編集中　" : "") + time.format(projectTime(group,sort.value)) + "　" + all.length + " 版";
      item.onclick = () => project(id);
    }
    for (const section of dialog.querySelectorAll<HTMLElement>(".history-body > section:not(:first-child)"))
      section.hidden = !filtered.length;
    trash.hidden = inBin || !filtered.length;
    restore.hidden = purge.hidden = !inBin || !filtered.length;
    link.hidden = inBin;
    if (!filtered.length) {
      repo = "";
      serial++;
      selected = undefined;
      entries.replaceChildren();
      el("version-map").replaceChildren();
      projects.textContent = inBin && !count ? "ごみ箱は空です" : "該当する回路がありません";
    } else if (!filtered.some(p=>p.repo===repo)) {
      project(filtered.find(p=>p.repo===current)?.repo ?? filtered[0].repo);
    }
  }
  async function change(action: "trash" | "restore" | "delete") {
    const active = groups.get(repo);
    if (!active || trash.disabled) return;
    const here = repo === current;
    if (here && !saved()) { status.textContent = "保存完了を待ってください"; return; }
    const target = "「"+active.name+"」の全 "+active.rows.length+" 版";
    if (action==="trash" && !confirm(target+"をごみ箱に移動しますか？"+
        (here ? "\n編集中の回路を閉じて開始画面に戻ります。" : ""))) return;
    if (action==="delete" && !confirm(target+"を完全に削除しますか？\nこのブラウザーの回路と履歴を削除します。復元できません。")) return;
    trash.disabled = restore.disabled = purge.disabled = true;
    try {
      await changeProject(active.repo,snapshot,action);
      if (here && action!=="restore") { location.replace(location.pathname); return; }
      const next = await catalog();
      if (generation !== request || !dialog.open) return;
      snapshot = next;
      groups = groupProjects(snapshot);
      byId = new Map(snapshot.rows.map(row=>[row.id,row]));
      repo = "";
      listProjects();
      status.textContent = active.name + (action==="delete" ? " を削除しました" :
        action==="trash" ? " をごみ箱に移動しました" : " を復元しました");
    } catch (error) { fail(error); }
    finally { trash.disabled = restore.disabled = purge.disabled = false; }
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
      const source = selected;
      const item = await derive(source, mode, name.value);
      const next = address(key(item), await fragment(new Uint8Array(item.bytes))) + (source.view ?? "");
      if (hash !== location.hash || !saved() || !dialog.open || generation !== request) return;
      dialog.close();
      location.hash = next;
    } catch (error) { fail(error); }
    finally { submit.disabled = false; }
  };
  search.value = "";
  search.oninput = listProjects;
  sort.onchange = listProjects;
  bin.onclick = () => {
    inBin = !inBin;
    status.textContent = search.value = "";
    listProjects();
  };
  trash.onclick = () => void change("trash");
  restore.onclick = () => void change("restore");
  purge.onclick = () => void change("delete");
  button("newer").onclick = () => page(start - pageSize);
  button("older").onclick = () => page(start + pageSize);
  entries.replaceChildren();
  status.textContent = "";
  dialog.showModal();
  listProjects();
  dialog.onclose=()=>{
    const map=el("version-map");
    map.onscroll=null;
    map.replaceChildren();
    button("map-fit").onclick=button("map-normal").onclick=null;
  };
}
