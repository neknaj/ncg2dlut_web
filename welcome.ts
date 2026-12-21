import {catalog, key} from "./history.ts";
import {createCircuit} from "./circuit.ts";
import {address} from "./binary.ts";

import {groupProjects, projectEntry, projectList, projectTime, setupSort} from "./project-list.ts";

const limit = 6;
async function listRecent() {
  const list = document.querySelector("#recent-projects")!;
  const groups = groupProjects(await catalog());
  const search = document.querySelector<HTMLInputElement>("#recent-search")!;
  const order = document.querySelector<HTMLSelectElement>("#recent-order")!;
  const time = new Intl.DateTimeFormat("ja-JP",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"});
  function update() {
    list.replaceChildren();
    const filtered = projectList(groups,order.value,search.value);
    for (const project of filtered.slice(0,limit)) {
      const row = projectEntry(project,order.value);
      const link = list.appendChild(document.createElement("a"));
      link.href = address(key(row), "") + (row.view ?? "");
      link.appendChild(document.createElement("span")).textContent = project.name;
      link.appendChild(document.createElement("small")).textContent = time.format(projectTime(project,order.value));
      link.title = project.name + "　保存日時 " + time.format(row.time) + "　" + row.message;
    }
    if (!filtered.length) list.textContent = search.value ?
      "該当する回路がありません" : "このブラウザーで保存した回路がここに並ぶ。";
  }
  search.oninput = order.onchange = update;
  update();
}

async function tutorial(dialog: HTMLDialogElement) {
  const demo = document.querySelector("#wire-demo")!;
  const toggle = demo.querySelector("button")!;
  const value = demo.querySelector("output")!;
  const circuit = await createCircuit(8, 1);
  if (!dialog.open) { circuit.dispose(); return; }
  const cells = Array.from({length:8}, (_, i) => {
    circuit.setLut(i+1,1,0x2222222200000000n);
    const arrow = demo.querySelector("span")!.appendChild(document.createElement("i"));
    arrow.textContent = "→";
    return arrow;
  });
  let high = false, remaining = 0;
  let timer: number | undefined;
  toggle.disabled = false;
  toggle.onclick = () => {
    high = !high;
    toggle.setAttribute("aria-pressed", String(high));
    circuit.setInput("left", 1, high);
    remaining = cells.length;
    if (timer !== undefined) return;
    timer = window.setInterval(() => {
      circuit.step();
      cells.forEach((cell,i) => cell.classList.toggle("high", !!circuit.getState(i+1,1)));
      const out = circuit.getOutput("right",1);
      value.textContent = out ? "1" : "0";
      value.classList.toggle("high",out);
      if (--remaining === 0) { clearInterval(timer); timer = undefined; }
    },120);
  };
  dialog.addEventListener("close", () => {
    clearInterval(timer);
    toggle.onclick = null;
    circuit.dispose();
  }, {once:true});
}

export function welcomeScreen(dialog: HTMLDialogElement) {
  setupSort(document.querySelector<HTMLSelectElement>("#recent-order")!);
  dialog.showModal();
  const list = document.querySelector("#recent-projects")!;
  const refresh = () => {
    void listRecent().catch(() => { list.textContent = "このブラウザーの履歴を読み込めなかった。"; });
  };
  refresh();
  window.addEventListener("focus",refresh);
  const history = document.querySelector<HTMLDialogElement>("#history")!;
  history.addEventListener("close",refresh);
  dialog.addEventListener("close", () => {
    window.removeEventListener("focus",refresh);
    history.removeEventListener("close",refresh);
  }, {once:true});
  void tutorial(dialog).catch(e => { document.querySelector("#welcome-error")!.textContent = String(e); });
}
