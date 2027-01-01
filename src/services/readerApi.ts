export interface ReaderAdapterInfo {
  name: string;
  family: string;
  extensions: string[];
  phase: number;
  available: boolean;
}

export interface ReaderBookmark {
  id: string;
  chapter: number;
  chunk: number;
  char_offset: number;
  note?: string;
  created_at?: string;
}

export interface ReaderChapter {
  title: string;
  chunks: string[];
}

export interface ReaderDocumentSummary {
  id: string;
  title: string;
  format: string;
  adapter: string;
  source: string;
  created_at: string;
  chapter_count: number;
  bookmark_count: number;
  total_chars: number;
  last_chapter: number;
  last_chunk: number;
  last_char_offset: number;
  progress_chars: number;
}

export interface ReaderDocument {
  id: string;
  title: string;
  format: string;
  adapter: string;
  source: string;
  created_at: string;
  original_path?: string;
  chapters: ReaderChapter[];
  last_chapter: number;
  last_chunk: number;
  last_char_offset: number;
  bookmarks: ReaderBookmark[];
  total_chars: number;
}

async function readerJson<T>(baseUrl: string, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) {
    let detail = `${res.status}`;
    try {
      const data = await res.json();
      detail = data?.detail || detail;
    } catch {
      /* ignore */
    }
    throw new Error(detail);
  }
  return res.json() as Promise<T>;
}

export async function fetchReaderAdapters(baseUrl: string): Promise<ReaderAdapterInfo[]> {
  const data = await readerJson<{ adapters: ReaderAdapterInfo[] }>(baseUrl, "/api/reader/adapters");
  return data.adapters || [];
}

export async function fetchReaderDocuments(baseUrl: string): Promise<ReaderDocumentSummary[]> {
  const data = await readerJson<{ documents: ReaderDocumentSummary[] }>(baseUrl, "/api/reader/documents");
  return data.documents || [];
}

export async function fetchReaderDocument(baseUrl: string, docId: string): Promise<ReaderDocument> {
  return readerJson<ReaderDocument>(baseUrl, `/api/reader/documents/${encodeURIComponent(docId)}`);
}

export async function importReaderFile(baseUrl: string, filePath: string, maxChunkChars = 360): Promise<ReaderDocument> {
  return readerJson<ReaderDocument>(baseUrl, "/api/reader/import", {
    method: "POST",
    body: JSON.stringify({ path: filePath, source: "file", max_chunk_chars: maxChunkChars }),
  });
}

export async function importReaderText(
  baseUrl: string,
  text: string,
  title: string,
  source: "paste" | "transcriber" | "synthesize" = "paste",
  maxChunkChars = 360
): Promise<ReaderDocument> {
  return readerJson<ReaderDocument>(baseUrl, "/api/reader/import", {
    method: "POST",
    body: JSON.stringify({ text, title, source, max_chunk_chars: maxChunkChars }),
  });
}

export async function importReaderUrl(
  baseUrl: string,
  url: string,
  maxChunkChars = 360
): Promise<ReaderDocument> {
  return readerJson<ReaderDocument>(baseUrl, "/api/reader/import", {
    method: "POST",
    body: JSON.stringify({ url, source: "url", max_chunk_chars: maxChunkChars }),
  });
}

export async function updateReaderProgress(
  baseUrl: string,
  docId: string,
  chapter: number,
  chunk: number,
  charOffset: number
): Promise<ReaderDocumentSummary> {
  return readerJson<ReaderDocumentSummary>(baseUrl, `/api/reader/documents/${encodeURIComponent(docId)}/progress`, {
    method: "PATCH",
    body: JSON.stringify({ chapter, chunk, char_offset: charOffset }),
  });
}

export async function addReaderBookmark(
  baseUrl: string,
  docId: string,
  chapter: number,
  chunk: number,
  charOffset: number,
  note = ""
): Promise<{ bookmark: ReaderBookmark; bookmarks: ReaderBookmark[] }> {
  return readerJson(baseUrl, `/api/reader/documents/${encodeURIComponent(docId)}/bookmarks`, {
    method: "POST",
    body: JSON.stringify({ chapter, chunk, char_offset: charOffset, note }),
  });
}

export async function deleteReaderBookmark(
  baseUrl: string,
  docId: string,
  bookmarkId: string
): Promise<{ bookmarks: ReaderBookmark[] }> {
  return readerJson(
    baseUrl,
    `/api/reader/documents/${encodeURIComponent(docId)}/bookmarks/${encodeURIComponent(bookmarkId)}`,
    { method: "DELETE" }
  );
}

export async function deleteReaderDocument(baseUrl: string, docId: string): Promise<void> {
  await readerJson(baseUrl, `/api/reader/documents/${encodeURIComponent(docId)}`, { method: "DELETE" });
}

export interface ReaderCacheStats {
  bytes: number;
  files: number;
  max_bytes: number;
}

export async function fetchReaderCacheStats(baseUrl: string): Promise<ReaderCacheStats> {
  return readerJson<ReaderCacheStats>(baseUrl, "/api/reader/cache");
}

export async function clearReaderCache(baseUrl: string): Promise<{ removed: number; bytes: number; files: number }> {
  return readerJson(baseUrl, "/api/reader/cache", { method: "DELETE" });
}
