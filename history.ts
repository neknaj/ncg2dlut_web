import { init, advance, key, record, restore, type Revision } from "../ncg2dlut_vcs/index.ts";

const ready = init();
ready.catch(() => {});
const database = new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open("ncg2dlut-history", 3);
  request.onupgradeneeded = event => {
    if (event.oldVersion < 1) {
      const store = request.result.createObjectStore("versions", { keyPath: "id" });
      store.createIndex("time", "time");
      request.result.createObjectStore("heads");
    }
    if (event.oldVersion < 3) request.result.createObjectStore("operations", { keyPath: "id" }).createIndex("repo", "repo");
    if (event.oldVersion < 2) request.transaction!.objectStore("versions").createIndex("repo", "repo");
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
    if (item && key(item) === local) return item.bytes;
  }
  throw new Error("このブラウザーに該当する回路履歴がありません");
}

export async function versions() {
  const db = await database;
  return new Promise<Revision[]>((resolve, reject) => {
    const list: Revision[] = [];
    const req = db.transaction("versions").objectStore("versions").index("time").openCursor(null, "prev");
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor || list.length >= 100) return resolve(list);
      list.push(cursor.value);
      cursor.continue();
    };
  });
}

export function workspace(local: string | null, notify: (s: string) => void) {
  let base: Revision | undefined;
  let queue = Promise.resolve();
  async function save(bytes: Uint8Array, message: string) {
    await ready;
    const db = await database;
    if (!base && local) {
      const item: Revision | undefined = await read(db.transaction("versions").objectStore("versions").get(local.split(".")[2] ?? ""));
      // A shared URL cannot write to an unrelated local change.
      if (item && restore(item, local, bytes)) base = item;
    }
    const tx = db.transaction(["heads", "versions", "operations"], "readwrite");
    const heads = tx.objectStore("heads");
    const result = await new Promise<ReturnType<typeof advance>>((resolve, reject) => {
      const request = heads.get(base?.change ?? "");
      let next: ReturnType<typeof advance>;
      request.onsuccess = () => {
        try { next = advance(base, request.result, bytes, message); }
        catch (error) { tx.abort(); reject(error); return; }
        if (next.write) {
          const kind = next.fork ? "fork" : message ? "checkpoint" : "save";
          try {
            tx.objectStore("operations").add(record([next.revision], base?.id, next.revision.id, kind));
          } catch (error) { tx.abort(); reject(error); return; }
          tx.objectStore("versions").add(next.revision);
          heads.put(next.revision.id, next.revision.change);
        }
      };
      tx.oncomplete = () => resolve(next);
      tx.onabort = () => reject(tx.error);
    });
    base = result.revision;
    if (result.fork) notify("元の版から自動分岐しました");
    return key(base);
  }
  return (bytes: Uint8Array, message = "") => {
    const task = queue.then(() => save(bytes, message));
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
export async function appendProject(rows: Revision[], after: string, kind: string, base?: Revision) {
  const db = await database;
  if (!rows.length) return;
  const op = record(rows, base?.id, after, kind);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(["heads", "versions", "operations"], "readwrite");
    const heads = tx.objectStore("heads");
    const store = tx.objectStore("versions");
    const insert = () => {
      for (const row of rows) store.add(row);
      for (const [change, tip] of op.heads) heads.add(tip, change);
      tx.objectStore("operations").add(op);
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("編集中に先頭が変わりました。最新版を開いてください。"));
    if (base) {
      const req = heads.get(base.change);
      req.onsuccess = () => req.result === base.id ? insert() : tx.abort();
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
