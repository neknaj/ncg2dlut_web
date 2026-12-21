import { init, advance, key, record, restore, startFrom, type Entry, type Operation, type Revision } from "../ncg2dlut_vcs/index.ts";

const ready = init();
ready.catch(() => {});
const database = new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open("ncg2dlut-history", 5);
  request.onupgradeneeded = event => {
    if (event.oldVersion < 1) {
      const store = request.result.createObjectStore("versions", { keyPath: "id" });
      store.createIndex("time", "time");
      request.result.createObjectStore("heads");
    }
    if (event.oldVersion < 3) request.result.createObjectStore("operations", { keyPath: "id" }).createIndex("repo", "repo");
    if (event.oldVersion < 2) request.transaction!.objectStore("versions").createIndex("repo", "repo");
    if (event.oldVersion < 5) request.result.createObjectStore("projectInfo", { keyPath: "repo" });
    if (event.oldVersion < 4) {
      request.result.createObjectStore("projectNames");
      const catalog = request.result.createObjectStore("catalog", { keyPath: "id" });
      catalog.createIndex("repo", "repo");
      // Migrate one snapshot at a time. No circuit data is duplicated.
      const tx = request.transaction!;
      const ops = tx.objectStore("operations").getAll();
      ops.onsuccess = () => {
        const forks = new Set((ops.result as Operation[]).filter(o => o.kind === "fork").map(o => o.after));
        const req = tx.objectStore("versions").openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) return;
          catalog.add(metadata(cursor.value, forks.has(cursor.value.id)));
          cursor.continue();
        };
      };
    }
  };
  request.onsuccess = () => {
    request.result.onversionchange = () => request.result.close();
    resolve(request.result);
  };
  request.onerror = () => reject(request.error);
  request.onblocked = () => reject(new Error("履歴を開けません"));
});
database.catch(() => {}); // Saving reports errors; circuit URLs still work.

function read<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function localBytes(local: string | null) {
  if (local) {
    const db = await database;
    const item: Revision | undefined = await read(db.transaction("versions").objectStore("versions").get(local.split(".")[2] ?? ""));
    if (item && key(item) === local) {
      const {buffer, byteOffset, byteLength} = item.bytes;
      return buffer instanceof ArrayBuffer ? new Uint8Array(buffer,byteOffset,byteLength) : item.bytes.slice();
    }
  }
  throw new Error("このブラウザーに該当する回路履歴がありません");
}

function metadata(row: Revision, fork = false): Entry {
  const {id, repo, change, time, message, parent, extraParents} = row;
  return {id, repo, change, time, message, parent, extraParents: extraParents ?? [], fork};
}

export type ProjectInfo = { repo: string; opened?: number; last?: string; trashed?: number };
export type CatalogEntry = Entry & {view?: string};

// Keep the local instrument settings alongside the preview metadata. They
// don't affect the circuit bytes, change ID, Git object or branch topology.
export async function saveView(local: string, view: string) {
  const db = await database;
  await new Promise<void>((resolve,reject) => {
    const tx = db.transaction("catalog","readwrite");
    const store = tx.objectStore("catalog");
    const find = store.get(local.split(".")[2]);
    find.onsuccess = () => {
      const row: CatalogEntry | undefined = find.result;
      if (row && key(row)===local && (row.view ?? "")!==view) store.put({...row,view});
    };
    tx.oncomplete=()=>resolve();
    tx.onabort=()=>reject(tx.error);
  });
}

export async function catalog() {
  await ready;
  const db = await database;
  const tx = db.transaction(["catalog", "projectNames", "projectInfo"]);
  const names = tx.objectStore("projectNames");
  const [rows, keys, titles, info] = await Promise.all([
    read<CatalogEntry[]>(tx.objectStore("catalog").getAll()),
    read(names.getAllKeys()), read<string[]>(names.getAll()),
    read<ProjectInfo[]>(tx.objectStore("projectInfo").getAll()),
  ]);
  return { rows, names: new Map(keys.map((repo, i) => [String(repo), titles[i]])),
    info: new Map(info.map(item => [item.repo, item])) };
}

// Compare the catalog again inside the write transaction. A new revision,
// rename or restore in another tab invalidates the user's confirmation.
export async function changeProject(repo: string, snapshot: Awaited<ReturnType<typeof catalog>>,
    action: "trash" | "restore" | "delete") {
  const rows = snapshot.rows.filter(r => r.repo === repo);
  const expected = new Set(rows.map(r => r.id));
  const trashed = snapshot.info.get(repo)?.trashed;
  if (!rows.length || (action === "trash") === !!trashed) throw new Error("操作対象の回路を確認してください");
  const db = await database;
  const stores = ["projectNames", "projectInfo", "catalog", "versions", "operations", "heads"];
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(stores, "readwrite");
    const info = tx.objectStore("projectInfo");
    const projects = tx.objectStore("projectNames");
    const ids = tx.objectStore("catalog").index("repo").getAllKeys(repo);
    const name = projects.get(repo);
    const state = info.get(repo);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("別のタブで回路が変更された。履歴を開き直してください。"));
    state.onsuccess = () => {
      if (ids.result.length !== expected.size || ids.result.some(id => !expected.has(String(id))) ||
          name.result !== snapshot.names.get(repo) || state.result?.trashed !== trashed) {
        tx.abort();
        return;
      }
      if (action !== "delete") {
        info.put({...state.result, repo, trashed: action === "trash" ? Date.now() : undefined});
        return;
      }
      info.delete(repo);
      projects.delete(repo);
      for (const store of ["versions","operations","catalog"]) {
        const data = tx.objectStore(store);
        const keys = data.index("repo").getAllKeys(repo);
        keys.onsuccess = () => { for (const key of keys.result) data.delete(key); };
      }
      const heads = tx.objectStore("heads");
      for (const change of new Set(rows.map(r => r.change))) {
        const head = heads.get(change);
        head.onsuccess = () => { if (expected.has(head.result)) heads.delete(change); };
      }
    };
  });
}

export async function projectName(repo: string): Promise<string | undefined> {
  const db = await database;
  return read(db.transaction("projectNames").objectStore("projectNames").get(repo));
}

export async function renameProject(repo: string, name: string) {
  const db = await database;
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(["projectNames","projectInfo","catalog"], "readwrite");
    const names = tx.objectStore("projectNames");
    const state = tx.objectStore("projectInfo").get(repo);
    const item = tx.objectStore("catalog").index("repo").getKey(repo);
    item.onsuccess = () => {
      if (!item.result || state.result?.trashed) { tx.abort(); return; }
      if (name.trim()) names.put(name.trim(), repo);
      else names.delete(repo);
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("別のタブで回路が削除されました"));
  });
}

export async function derive(entry: Entry, mode: "branch" | "orphan", name: string) {
  await ready;
  const db = await database;
  const source: Revision | undefined = await read(db.transaction("versions").objectStore("versions").get(entry.id));
  if (!source || key(source) !== key(entry)) throw new Error("元の版を取得できません");
  const fork = mode === "branch";
  const row = startFrom(source, mode, fork ? name.trim() : "");
  await appendProject([row], row.id, fork ? "fork" : "new", fork ? source : undefined, fork ? "" : name.trim());
  return row;
}

export function workspace(local: string | null, notify: (s: string) => void, initialName = "") {
  let base: Revision | undefined;
  let opened = false;
  let queue = Promise.resolve();
  async function save(bytes: Uint8Array, message: string) {
    await ready;
    const db = await database;
    if (!base && local) {
      const item: Revision | undefined = await read(db.transaction("versions").objectStore("versions").get(local.split(".")[2] ?? ""));
      // A shared URL cannot write to an unrelated local change.
      if (item && restore(item, local, bytes)) base = item;
    }
    const tx = db.transaction(["heads", "versions", "operations", "catalog", "projectInfo", "projectNames"], "readwrite");
    const heads = tx.objectStore("heads");
    const result = await new Promise<ReturnType<typeof advance>>((resolve, reject) => {
      const state = tx.objectStore("projectInfo").get(base?.repo ?? "");
      const request = heads.get(base?.change ?? "");
      let next: ReturnType<typeof advance>;
      request.onsuccess = () => {
        if (base && (!request.result || state.result?.trashed)) {
          // The old graph was deleted in another tab. Keep these edits in a
          // new project with its own root, without dangling parent links.
          base = undefined;
          notify("元の回路が削除されたため、編集中の回路を新規プロジェクトとして保存する。");
        }
        try { next = advance(base, base ? request.result : undefined, bytes, message); }
        catch (error) { tx.abort(); reject(error); return; }
        if (!opened || next.write) {
          const row = next.revision;
          tx.objectStore("projectInfo").put({repo:row.repo, opened:Date.now(), last:row.id});
        }
        if (next.write) {
          // A project's name and its first revision must commit together.
          if (!opened && !base && initialName) tx.objectStore("projectNames").add(initialName, next.revision.repo);
          const kind = next.fork ? "fork" : message ? "checkpoint" : "save";
          try {
            tx.objectStore("operations").add(record([next.revision], base?.id, next.revision.id, kind));
          } catch (error) { tx.abort(); reject(error); return; }
          tx.objectStore("versions").add(next.revision);
          tx.objectStore("catalog").add(metadata(next.revision, next.fork));
          heads.put(next.revision.id, next.revision.change);
        }
      };
      tx.oncomplete = () => resolve(next);
      tx.onabort = () => reject(tx.error);
    });
    base = result.revision;
    opened = true;
    if (result.fork) notify("元の版から自動分岐しました");
    return key(base);
  }
  return (bytes: Promise<Uint8Array>, message = "") => {
    // Enqueue at edit time. A faster encode (for example after a resize)
    // must still follow an earlier revision of the same project.
    const task = queue.then(async () => save(await bytes, message));
    queue = task.then(() => {}, () => {});
    return task;
  };
}

export { key };

export async function projectRows(repo: string): Promise<Revision[]> {
  const db = await database;
  return read(db.transaction("versions").objectStore("versions").index("repo").getAll(repo));
}

// A concurrent save must never be superseded by an integration preview.
export async function appendProject(rows: Revision[], after: string, kind: string, base?: Revision, title = "") {
  const db = await database;
  if (!rows.length) return;
  const op = record(rows, base?.id, after, kind);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(["heads", "versions", "operations", "catalog", "projectNames", "projectInfo"], "readwrite");
    const heads = tx.objectStore("heads");
    const store = tx.objectStore("versions");
    const insert = () => {
      for (const row of rows) {
        store.add(row);
        tx.objectStore("catalog").add(metadata(row, kind === "fork"));
      }
      if (title) tx.objectStore("projectNames").add(title, op.repo);
      for (const [change, tip] of op.heads) heads.add(tip, change);
      tx.objectStore("operations").add(op);
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("編集中に先頭が変わりました。最新版を開いてください。"));
    if (base) {
      const state = tx.objectStore("projectInfo").get(base.repo);
      const req = heads.get(base.change);
      req.onsuccess = () => !state.result?.trashed && req.result && (kind==="fork" || req.result===base.id) ? insert() : tx.abort();
    } else insert();
  });
}

export async function exportProject(local: string) {
  await ready;
  const [repo, , id] = local.split(".");
  const db = await database;
  const rows: Revision[] = await read(db.transaction("versions").objectStore("versions").index("repo").getAll(repo));
  const { bundle } = await import("../ncg2dlut_vcs/bundle.ts");
  return bundle(rows, id);
}
