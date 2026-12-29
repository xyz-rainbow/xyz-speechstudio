export type LiveHistorySpeaker = "user" | "assistant";
export type LiveHistoryParameter = string | number | boolean;

export interface LiveHistorySegment {
  startSeconds: number;
  endSeconds?: number;
  speaker: LiveHistorySpeaker;
  text: string;
}

export interface StoredLiveTake {
  id: string;
  title: string;
  createdAt: string;
  durationSeconds: number;
  mode: "live_call" | "session";
  model?: string;
  backchannel?: string;
  eop?: number;
  parameters: Record<string, LiveHistoryParameter>;
  userAudio?: Blob;
  assistantAudio?: Blob;
  stereoAudio?: Blob;
  transcript: LiveHistorySegment[];
  transcriptTiming?: "window";
  pinned?: boolean;
}

const storeName = "takes";
const recordsName = "records";
const dbName = "xyz-speech-studio-live-history";
const settingsName = "settings";
const limitKey = "retentionLimit";

export function liveHistoryParameters(values: Readonly<Record<string, unknown>>) {
  const result: Record<string, LiveHistoryParameter> = {};
  const keys = [
    "backchannel", "eop_bias", "seed", "temperature", "top_k", "top_p",
    "guidance_scale", "language", "device", "speak_first", "max_tokens",
    "vad_threshold", "microphone_mode", "model", "quant", "stt_model",
  ];
  for (const key of keys) {
    const value = values[key];
    if (typeof value === "string" || typeof value === "boolean" ||
        (typeof value === "number" && Number.isFinite(value))) result[key] = value;
  }
  return result;
}

async function openHistory(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, 3);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(recordsName)) db.createObjectStore(recordsName, { keyPath: "id" });
      if (!db.objectStoreNames.contains(storeName)) db.createObjectStore(storeName, { keyPath: "id" });
      if (!db.objectStoreNames.contains(settingsName)) db.createObjectStore(settingsName);
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error("Could not open Live History"));
  });
}

async function operation<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
  name = storeName,
): Promise<T> {
  const db = await openHistory();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(name, mode);
      const request = run(tx.objectStore(name));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = tx.onerror = () => reject(tx.error ?? request.error ?? new Error("Live History transaction failed"));
    });
  } finally {
    db.close();
  }
}

export async function listLiveTakes(): Promise<StoredLiveTake[]> {
  const takes = await operation<StoredLiveTake[]>("readonly", (store) => store.getAll());
  return takes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function saveLiveTake(take: StoredLiveTake): Promise<void> {
  await manage("save", take);
}

export async function deleteLiveTake(id: string): Promise<void> {
  await manage("delete", id);
}

export function expiredLiveTakeIds(takes: readonly Pick<StoredLiveTake, "id" | "createdAt" | "pinned">[], limit: number | null): string[] {
  if (limit === null) return [];
  return takes.filter(take => !take.pinned)
    .sort((a,b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
    .slice(limit).map(take => take.id);
}

export async function readLiveTakeLimit(): Promise<number | null> {
  const db = await openHistory();
  try {
    return await new Promise((resolve,reject) => {
      const tx = db.transaction(settingsName);
      const request = tx.objectStore(settingsName).get(limitKey);
      tx.oncomplete = () => resolve(request.result ?? null);
      tx.onabort = tx.onerror = () => reject(tx.error ?? request.error);
    });
  } finally { db.close(); }
}

export async function setLiveTakeLimit(limit: number | null): Promise<void> {
  if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 1000)) throw new RangeError("Invalid history limit");
  await manage("limit", limit);
}
export async function setLiveTakePinned(id: string, pinned: boolean): Promise<void> {
  await manage("pin", [id,pinned]);
}
export async function clearUnpinnedLiveTakes(): Promise<void> {
  await manage("clear", null);
}

async function manage(action: "save"|"delete"|"limit"|"pin"|"clear", payload: StoredLiveTake|string|number|null|[string,boolean]): Promise<void> {
  const db = await openHistory();
  try {
    await new Promise<void>((resolve,reject) => {
      const tx = db.transaction([storeName,settingsName],"readwrite");
      const takes = tx.objectStore(storeName);
      const settings = tx.objectStore(settingsName);
      const all = takes.getAll();
      const previous = settings.get(limitKey);
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(tx.error ?? new Error("Live History transaction failed"));
      previous.onsuccess = () => {
        const rows = all.result as StoredLiveTake[];
        const limit = action === "limit" ? payload as number|null : (previous.result ?? null) as number|null;
        if (action === "clear") {
          for (const row of rows) if (!row.pinned) takes.delete(row.id);
          return;
        }
        if (action === "delete") {
          const row = rows.find(item => item.id === payload);
          if (row?.pinned) { tx.abort(); return; }
          if (row) takes.delete(row.id);
          return;
        }
        if (action === "limit") settings.put(limit,limitKey);
        if (action === "pin") {
          const [id,pinned] = payload as [string,boolean];
          const row = rows.find(item => item.id === id);
          if (!row) return;
          row.pinned = pinned;
          takes.put(row);
        }
        if (action === "save") {
          const take = payload as StoredLiveTake;
          const index = rows.findIndex(item => item.id === take.id);
          if (index >= 0) {
            take.pinned = rows[index].pinned;
            rows[index] = take;
          } else rows.push(take);
          takes.put(take);
        }
        for (const id of expiredLiveTakeIds(rows,limit)) takes.delete(id);
      };
    });
  } finally { db.close(); }
}


export type LiveRecord = Pick<StoredLiveTake, "id" | "title" | "createdAt" | "durationSeconds"> & { audio: Blob };

export function saveLiveRecord(record: LiveRecord) {
  return operation("readwrite", store => store.add(record), recordsName);
}

export async function listLiveRecords(): Promise<LiveRecord[]> {
  const rows = await operation<LiveRecord[]>("readonly", store => store.getAll(), recordsName);
  return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function deleteLiveRecord(id: string) {
  return operation("readwrite", store => store.delete(id), recordsName);
}

export async function saveLiveTranscript(id: string, transcript: LiveHistorySegment[], signal: AbortSignal): Promise<void> {
  const db = await openHistory();
  try {
    await new Promise<void>((resolve, reject) => {
      if (signal.aborted) { reject(new Error("Canceled")); return; }
      const tx = db.transaction(storeName, "readwrite");
      const store = tx.objectStore(storeName);
      const req = store.get(id);
      const abort = () => { try { tx.abort(); } catch { /* transaction already closed */ } };
      signal.addEventListener("abort", abort, { once: true });
      tx.oncomplete = () => { signal.removeEventListener("abort", abort); resolve(); };
      tx.onabort = () => { signal.removeEventListener("abort", abort); reject(tx.error ?? new Error("History transcription not saved")); };
      req.onsuccess = () => {
        const row = req.result as StoredLiveTake | undefined;
        if (!row || signal.aborted) { tx.abort(); return; }
        store.put({ ...row, transcript, transcriptTiming: "window" });
      };
    });
  } finally { db.close(); }
}