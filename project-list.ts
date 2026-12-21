import type {catalog, CatalogEntry, ProjectInfo} from "./history.ts";

export type Project = {
  repo: string;
  name: string;
  rows: CatalogEntry[];
  created: number;
  updated: number;
  info?: ProjectInfo;
};

const sortOptions = [
  ["updated", "更新日が新しい順"], ["old", "更新日が古い順"],
  ["name", "名前順"], ["created", "作成日が新しい順"],
  ["first", "作成日が古い順"], ["recent", "最近開いた順"],
];
const collator = new Intl.Collator("ja", {numeric:true, sensitivity:"base"});
const normalize = (s: string) => s.normalize("NFKC").toLocaleLowerCase("ja-JP");

export function setupSort(select: HTMLSelectElement) {
  select.replaceChildren(...sortOptions.map(([value,label]) => new Option(label,value)));
  select.value = "updated";
}

export function groupProjects({rows, names, info}: Awaited<ReturnType<typeof catalog>>) {
  const groups = new Map<string,Project>();
  for (const row of rows) {
    const {repo, time} = row;
    let project = groups.get(repo);
    if (!project) {
      project = {repo, name:names.get(repo) || "無題 " + repo.slice(0,6),
        rows:[], created:time, updated:time, info:info.get(repo)};
      groups.set(repo,project);
    }
    project.rows.push(row);
    project.created = Math.min(project.created,time);
    project.updated = Math.max(project.updated,time);
  }
  for (const {rows} of groups.values()) rows.sort((a,b) => b.time - a.time);
  return groups;
}

export function projectList(groups: Map<string,Project>, order: string, text: string, trash=false) {
  const query = normalize(text.trim());
  const result = [...groups.values()].filter(p => !!p.info?.trashed === trash &&
    (!query || normalize(p.name).includes(query) || p.repo.toLowerCase().startsWith(query)));
  return result.sort((a,b) => {
    const byName = () => collator.compare(a.name,b.name);
    const diff = order === "name" ? byName() :
      order === "created" ? b.created - a.created :
      order === "first" ? a.created - b.created :
      order === "recent" ? (b.info?.opened ?? 0) - (a.info?.opened ?? 0) :
      order === "old" ? a.updated - b.updated : b.updated - a.updated;
    return diff || b.updated - a.updated || byName() || a.repo.localeCompare(b.repo);
  });
}

export function projectTime(project: Project, order: string) {
  if (order === "created" || order === "first") return project.created;
  if (order === "recent" && project.info?.opened) return project.info.opened;
  return project.updated;
}

export function projectEntry(project: Project, order: string) {
  if (order === "recent") {
    const last = project.rows.find(r => r.id === project.info?.last);
    if (last) return last;
  }
  return project.rows[0];
}
