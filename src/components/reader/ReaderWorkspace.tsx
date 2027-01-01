import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bookmark, BookOpen, Library, List, Mic, Play, Plus, Search, Square, Trash2, X } from "lucide-react";
import { clsx } from "clsx";
import { useI18n } from "../../i18n";
import type { AppSettings, CatalogModelEntry, VoiceProfile } from "../../types";
import {
  cancelTtsSynthesis,
  clearPlaySession,
  notify,
  startPlaySession,
  synthesizeSessionChunk,
} from "../../services/api";
import {
  addReaderBookmark,
  clearReaderCache,
  deleteReaderBookmark,
  deleteReaderDocument,
  fetchReaderAdapters,
  fetchReaderCacheStats,
  fetchReaderDocument,
  fetchReaderDocuments,
  importReaderFile,
  importReaderText,
  importReaderUrl,
  updateReaderProgress,
  type ReaderAdapterInfo,
  type ReaderCacheStats,
  type ReaderDocument,
  type ReaderDocumentSummary,
} from "../../services/readerApi";
import { BorderBeamButton } from "../BorderBeamButton";
import { ChunkedAudioPlayer, type AudioChunkItem, type ChunkedAudioPlayerHandle, type PlayerBookmarkMark } from "../ChunkedAudioPlayer";
import { GlassCard } from "../GlassCard";
import { StudioSelect, type StudioSelectOption } from "../StudioSelect";
import { ReaderImportModal } from "./ReaderImportModal";
import {
  alignBackendChunksToSource,
  buildSessionPayload,
  createSessionQueue,
  decideNavigationAction,
  resolvePlaybackPosition,
  type ReaderPlaybackSession,
} from "./readerPlayback";
import "./readerStudio.css";

type ReaderTab = "read" | "library" | "index" | "voice";
type VisualStructure = "paragraphs" | "sentences" | "book";
type HighlightTheme = "cyber" | "cyan" | "emerald" | "amber" | "rose" | "underline";
type ClickPlayMode = "sentence" | "word";

interface ReaderPrefs {
  fontSize: number;
  structure: VisualStructure;
  highlight: HighlightTheme;
  autoScroll: boolean;
  clickPlayMode: ClickPlayMode;
  volume: number;
  muted: boolean;
}

const PREFS_KEY = "speechstudio_reader_prefs_v1";
const DEFAULT_PREFS: ReaderPrefs = {
  fontSize: 15,
  structure: "paragraphs",
  highlight: "cyber",
  autoScroll: true,
  clickPlayMode: "sentence",
  volume: 1,
  muted: false,
};

function loadPrefs(): ReaderPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    return { ...DEFAULT_PREFS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_PREFS;
  }
}

interface WordToken {
  value: string;
  isSpace: boolean;
  offset: number;
}

function tokenizeWords(text: string, baseOffset = 0): WordToken[] {
  const tokens: WordToken[] = [];
  const re = /(\s+|[^\s]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    tokens.push({ value: match[0], isSpace: /^\s+$/.test(match[0]), offset: baseOffset + match.index });
  }
  return tokens;
}

function splitSentences(text: string): { text: string; start: number }[] {
  const parts: { text: string; start: number }[] = [];
  const re = /[^.!?:;]+[.!?:;]*\s*/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    if (!match[0]) break;
    parts.push({ text: match[0], start: match.index });
  }
  return parts.length ? parts : [{ text, start: 0 }];
}

function sentenceStartForOffset(text: string, charOffset: number): number {
  const parts = splitSentences(text);
  for (const part of parts) {
    if (charOffset >= part.start && charOffset < part.start + part.text.length) {
      return part.start;
    }
  }
  return 0;
}

interface Props {
  active: boolean;
  baseUrl: string;
  catalog: CatalogModelEntry[];
  settings: AppSettings;
  profiles: VoiceProfile[];
  selectedProfileId: string;
  incomingSeed?: { text: string; title: string; source: "transcriber" | "synthesize"; nonce: number } | null;
  onConsumeSeed?: () => void;
  onSelectProfile: (id: string) => void;
  onSaveSettings: (next: AppSettings) => Promise<void>;
}

export function ReaderWorkspace({
  active,
  baseUrl,
  catalog,
  settings,
  profiles,
  selectedProfileId,
  incomingSeed,
  onConsumeSeed,
  onSelectProfile,
  onSaveSettings,
}: Props) {
  const { t } = useI18n();
  const [tab, setTab] = useState<ReaderTab>("read");
  const [prefs, setPrefs] = useState<ReaderPrefs>(loadPrefs);
  const [adapters, setAdapters] = useState<ReaderAdapterInfo[]>([]);
  const [documents, setDocuments] = useState<ReaderDocumentSummary[]>([]);
  const [activeDoc, setActiveDoc] = useState<ReaderDocument | null>(null);
  const [chapterIdx, setChapterIdx] = useState(0);
  const [chunkIdx, setChunkIdx] = useState(0);
  const [charOffset, setCharOffset] = useState(0);
  const [search, setSearch] = useState("");
  const [familyFilter, setFamilyFilter] = useState<"all" | "documents" | "ebooks" | "web" | "subtitles">("all");
  const [sortBy, setSortBy] = useState<"recent" | "progress" | "title">("recent");
  const [importOpen, setImportOpen] = useState(false);
  const [importInitialTab, setImportInitialTab] = useState<"file" | "url" | "paste">("file");
  const [busy, setBusy] = useState(false);
  const [aaOpen, setAaOpen] = useState(false);
  const [cacheStats, setCacheStats] = useState<ReaderCacheStats | null>(null);
  const [audioChunks, setAudioChunks] = useState<AudioChunkItem[]>([]);
  const [isSynthesizing, setIsSynthesizing] = useState(false);
  const [autoPlayNonce, setAutoPlayNonce] = useState(0);
  const [playbackGen, setPlaybackGen] = useState(0);
  const synthTokenRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const sessionRef = useRef<ReaderPlaybackSession | null>(null);
  const playbackGenRef = useRef(0);
  const lifecycleQueueRef = useRef(createSessionQueue());
  const aaRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<ChunkedAudioPlayerHandle | null>(null);
  const progressTimerRef = useRef<number | null>(null);

  const ttsModels = useMemo(() => catalog.filter((m) => m.kind === "tts" && m.installed), [catalog]);

  const modelOptions: StudioSelectOption[] = useMemo(
    () =>
      ttsModels.map((m) => ({
        value: m.id,
        label: m.name,
        statusColor: "cyan",
      })),
    [ttsModels]
  );

  const profileOptions: StudioSelectOption[] = useMemo(
    () =>
      profiles.map((p) => ({
        value: p.id,
        label: p.name,
        statusColor: "emerald",
      })),
    [profiles]
  );

  const chapterOptions: StudioSelectOption[] = useMemo(
    () =>
      (activeDoc?.chapters || []).map((ch, idx) => ({
        value: String(idx),
        label: ch.title,
      })),
    [activeDoc]
  );

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      /* ignore */
    }
  }, [prefs]);

  useEffect(() => {
    if (!aaOpen) return;
    const onDown = (e: MouseEvent) => {
      if (aaRef.current?.contains(e.target as Node)) return;
      setAaOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [aaOpen]);

  const refreshLibrary = useCallback(async () => {
    if (!baseUrl) return;
    try {
      const [list, adp, cStats] = await Promise.all([
        fetchReaderDocuments(baseUrl),
        fetchReaderAdapters(baseUrl),
        fetchReaderCacheStats(baseUrl).catch(() => null),
      ]);
      setDocuments(list);
      setAdapters(adp);
      if (cStats) setCacheStats(cStats);
      if (!activeDoc && list.length > 0) {
        const doc = await fetchReaderDocument(baseUrl, list[0].id);
        setActiveDoc(doc);
        setChapterIdx(doc.last_chapter);
        setChunkIdx(doc.last_chunk);
        setCharOffset(doc.last_char_offset);
      }
    } catch {
      /* backend starting up */
    }
  }, [baseUrl, activeDoc]);

  useEffect(() => {
    if (active && baseUrl) void refreshLibrary();
  }, [active, baseUrl, refreshLibrary]);

  // Handle "Send to Reader" from Transcriber / Synthesize
  useEffect(() => {
    if (!incomingSeed || !baseUrl) return;
    let cancelled = false;
    void (async () => {
      try {
        const doc = await importReaderText(baseUrl, incomingSeed.text, incomingSeed.title, incomingSeed.source);
        if (cancelled) return;
        setActiveDoc(doc);
        setChapterIdx(0);
        setChunkIdx(0);
        setCharOffset(0);
        setTab("read");
        const list = await fetchReaderDocuments(baseUrl);
        setDocuments(list);
        void notify(settings.notifications_enabled, t("nav.reader"), t("reader.receivedTitle"));
      } catch (err) {
        void notify(settings.notifications_enabled, t("nav.reader"), err instanceof Error ? err.message : String(err));
      } finally {
        onConsumeSeed?.();
      }
    })();
    return () => { cancelled = true; };
  }, [incomingSeed, baseUrl, onConsumeSeed, t]);

  const flatChunks = useMemo(() => {
    if (!activeDoc) return { flat: [] as { chIdx: number; ckIdx: number; text: string; startChar: number }[], totalChars: 1 };
    const flat: { chIdx: number; ckIdx: number; text: string; startChar: number }[] = [];
    let acc = 0;
    activeDoc.chapters.forEach((ch, chI) => {
      ch.chunks.forEach((text, ckI) => {
        flat.push({ chIdx: chI, ckIdx: ckI, text, startChar: acc });
        acc += text.length + 1;
      });
    });
    return { flat, totalChars: Math.max(acc, 1) };
  }, [activeDoc]);

  const flatIdx = useMemo(() => {
    const idx = flatChunks.flat.findIndex((item) => item.chIdx === chapterIdx && item.ckIdx === chunkIdx);
    return idx >= 0 ? idx : 0;
  }, [flatChunks, chapterIdx, chunkIdx]);

  const currentGlobalChar = useMemo(() => {
    const cur = flatChunks.flat[flatIdx];
    return Math.min(flatChunks.totalChars, (cur?.startChar || 0) + charOffset);
  }, [flatChunks, flatIdx, charOffset]);

  const progressPct = Math.min(100, Math.round((currentGlobalChar / flatChunks.totalChars) * 100));

  const persistProgress = useCallback(
    (docId: string, ch: number, ck: number, off: number) => {
      if (!baseUrl) return;
      if (progressTimerRef.current) window.clearTimeout(progressTimerRef.current);
      progressTimerRef.current = window.setTimeout(() => {
        void updateReaderProgress(baseUrl, docId, ch, ck, off).catch(() => {});
      }, 280);
    },
    [baseUrl]
  );

  const stopSynthesis = useCallback(() => {
    synthTokenRef.current++;
    abortRef.current?.abort();
    abortRef.current = null;
    sessionRef.current = null;
    playerRef.current?.pause();
    setAudioChunks([]);
    setIsSynthesizing(false);
    const nextGen = playbackGenRef.current + 1;
    playbackGenRef.current = nextGen;
    setPlaybackGen(nextGen);
    if (baseUrl) {
      const url = baseUrl;
      void lifecycleQueueRef.current.enqueue(async () => {
        await cancelTtsSynthesis(url).catch(() => undefined);
        await clearPlaySession(url).catch(() => undefined);
      });
    }
  }, [baseUrl]);

  const isPlaybackActive = useCallback(
    () => isSynthesizing || Boolean(playerRef.current?.isPlaying()),
    [isSynthesizing]
  );

  const openDocument = async (docId: string) => {
    stopSynthesis();
    try {
      const doc = await fetchReaderDocument(baseUrl, docId);
      setActiveDoc(doc);
      setChapterIdx(doc.last_chapter);
      setChunkIdx(doc.last_chunk);
      setCharOffset(doc.last_char_offset);
      setTab("read");
    } catch (err) {
      void notify(settings.notifications_enabled, t("nav.reader"), err instanceof Error ? err.message : String(err));
    }
  };

  const handleImportPath = async (filePath: string) => {
    stopSynthesis();
    setBusy(true);
    try {
      const doc = await importReaderFile(baseUrl, filePath);
      setActiveDoc(doc);
      setChapterIdx(0);
      setChunkIdx(0);
      setCharOffset(0);
      setImportOpen(false);
      setTab("read");
      setDocuments(await fetchReaderDocuments(baseUrl));
    } catch (err) {
      void notify(settings.notifications_enabled, t("nav.reader"), err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleImportText = async (text: string, title: string) => {
    stopSynthesis();
    setBusy(true);
    try {
      const doc = await importReaderText(baseUrl, text, title, "paste");
      setActiveDoc(doc);
      setChapterIdx(0);
      setChunkIdx(0);
      setCharOffset(0);
      setImportOpen(false);
      setTab("read");
      setDocuments(await fetchReaderDocuments(baseUrl));
    } catch (err) {
      void notify(settings.notifications_enabled, t("nav.reader"), err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleImportUrl = async (url: string) => {
    stopSynthesis();
    setBusy(true);
    try {
      const doc = await importReaderUrl(baseUrl, url);
      setActiveDoc(doc);
      setChapterIdx(0);
      setChunkIdx(0);
      setCharOffset(0);
      setImportOpen(false);
      setTab("read");
      setDocuments(await fetchReaderDocuments(baseUrl));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteDoc = async (docId: string) => {
    if (activeDoc?.id === docId) stopSynthesis();
    try {
      await deleteReaderDocument(baseUrl, docId);
      const list = await fetchReaderDocuments(baseUrl);
      setDocuments(list);
      if (activeDoc?.id === docId) {
        setActiveDoc(list.length ? await fetchReaderDocument(baseUrl, list[0].id) : null);
        setChapterIdx(0);
        setChunkIdx(0);
        setCharOffset(0);
      }
    } catch (err) {
      void notify(settings.notifications_enabled, t("nav.reader"), err instanceof Error ? err.message : String(err));
    }
  };

  const activeBookmark = useMemo(
    () => activeDoc?.bookmarks.find((b) => b.chapter === chapterIdx && b.chunk === chunkIdx) || null,
    [activeDoc, chapterIdx, chunkIdx]
  );

  const toggleBookmark = async () => {
    if (!activeDoc) return;
    try {
      if (activeBookmark) {
        const res = await deleteReaderBookmark(baseUrl, activeDoc.id, activeBookmark.id);
        setActiveDoc({ ...activeDoc, bookmarks: res.bookmarks });
      } else {
        const res = await addReaderBookmark(baseUrl, activeDoc.id, chapterIdx, chunkIdx, currentGlobalChar);
        setActiveDoc({ ...activeDoc, bookmarks: res.bookmarks });
      }
    } catch (err) {
      void notify(settings.notifications_enabled, t("nav.reader"), err instanceof Error ? err.message : String(err));
    }
  };

  const removeBookmark = async (bookmarkId: string) => {
    if (!activeDoc) return;
    try {
      const res = await deleteReaderBookmark(baseUrl, activeDoc.id, bookmarkId);
      setActiveDoc({ ...activeDoc, bookmarks: res.bookmarks });
    } catch (err) {
      void notify(settings.notifications_enabled, t("nav.reader"), err instanceof Error ? err.message : String(err));
    }
  };

  const startReadingFrom = useCallback(
    async (startCkIdx: number, startOffset: number, targetChapterIdx = chapterIdx) => {
      const ch = activeDoc?.chapters[targetChapterIdx];
      if (!activeDoc || !baseUrl || !ch) return;
      const { targetText, spans } = buildSessionPayload(ch.chunks, startCkIdx, startOffset);
      if (!targetText || spans.length === 0) return;

      synthTokenRef.current++;
      const myToken = synthTokenRef.current;
      const targetDocId = activeDoc.id;
      abortRef.current?.abort();
      const abort = new AbortController();
      abortRef.current = abort;
      sessionRef.current = null;
      playerRef.current?.pause();

      setAudioChunks([]);
      setIsSynthesizing(true);
      const nextGen = playbackGenRef.current + 1;
      playbackGenRef.current = nextGen;
      setPlaybackGen(nextGen);

      try {
        const started = await lifecycleQueueRef.current.enqueue(async () => {
          await clearPlaySession(baseUrl).catch(() => undefined);
          if (myToken !== synthTokenRef.current || nextGen !== playbackGenRef.current || abort.signal.aborted) {
            return null;
          }
          return startPlaySession(baseUrl, {
            profile_id: selectedProfileId || "",
            text: targetText,
            language: "auto",
            voice: "",
            force_stop_captions: false,
          });
        });
        if (!started || myToken !== synthTokenRef.current || nextGen !== playbackGenRef.current || abort.signal.aborted) return;

        sessionRef.current = alignBackendChunksToSource(
          targetDocId,
          targetChapterIdx,
          nextGen,
          targetText,
          spans,
          started.chunks
        );
        setAudioChunks(started.chunks.map((text, index) => ({ index, text })));

        const firstRes = await synthesizeSessionChunk(baseUrl, started.session_id, 0, false, abort.signal);
        if (myToken !== synthTokenRef.current || nextGen !== playbackGenRef.current || abort.signal.aborted) return;

        setAudioChunks((prev) =>
          prev.map((item) =>
            item.index === 0
              ? { ...item, audioUrl: `${baseUrl}${firstRes.audio_url}`, durationS: firstRes.duration_s }
              : item
          )
        );
        setAutoPlayNonce((n) => n + 1);

        for (let i = 1; i < started.chunks.length; i++) {
          if (myToken !== synthTokenRef.current || nextGen !== playbackGenRef.current || abort.signal.aborted) return;
          const chunkRes = await synthesizeSessionChunk(baseUrl, started.session_id, i, false, abort.signal);
          if (myToken !== synthTokenRef.current || nextGen !== playbackGenRef.current || abort.signal.aborted) return;
          setAudioChunks((prev) =>
            prev.map((item) =>
              item.index === i
                ? { ...item, audioUrl: `${baseUrl}${chunkRes.audio_url}`, durationS: chunkRes.duration_s }
                : item
            )
          );
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        void notify(settings.notifications_enabled, t("nav.reader"), err instanceof Error ? err.message : String(err));
      } finally {
        if (myToken === synthTokenRef.current) setIsSynthesizing(false);
      }
    },
    [activeDoc, baseUrl, chapterIdx, selectedProfileId, settings.notifications_enabled, t]
  );

  const stepChunk = useCallback(
    (delta: number) => {
      if (!activeDoc || flatChunks.flat.length === 0) return;
      const wasActive = isPlaybackActive();
      const nextIdx = Math.max(0, Math.min(flatChunks.flat.length - 1, flatIdx + delta));
      const target = flatChunks.flat[nextIdx];
      setChapterIdx(target.chIdx);
      setChunkIdx(target.ckIdx);
      setCharOffset(0);
      persistProgress(activeDoc.id, target.chIdx, target.ckIdx, 0);
      if (decideNavigationAction(wasActive) === "restart") {
        void startReadingFrom(target.ckIdx, 0, target.chIdx);
      } else {
        stopSynthesis();
      }
    },
    [activeDoc, flatChunks, flatIdx, isPlaybackActive, persistProgress, startReadingFrom, stopSynthesis]
  );

  const handleWordClick = (ckIdx: number, clickedOffset: number) => {
    if (!activeDoc) return;
    const wasActive = isPlaybackActive();
    const text = activeDoc.chapters[chapterIdx]?.chunks[ckIdx] || "";
    const resolvedOffset = prefs.clickPlayMode === "sentence"
      ? sentenceStartForOffset(text, clickedOffset)
      : clickedOffset;
    setChunkIdx(ckIdx);
    setCharOffset(resolvedOffset);
    persistProgress(activeDoc.id, chapterIdx, ckIdx, resolvedOffset);
    if (decideNavigationAction(wasActive) === "restart") {
      void startReadingFrom(ckIdx, resolvedOffset, chapterIdx);
    } else {
      stopSynthesis();
    }
  };

  // Keyboard shortcuts when Reader is active
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el?.isContentEditable || importOpen) return;
      if (e.code === "Space") {
        if (tag === "BUTTON") return;
        e.preventDefault();
        playerRef.current?.togglePlay();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        stepChunk(1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        stepChunk(-1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setPrefs((p) => ({ ...p, volume: Math.round(Math.min(1, (p.muted ? 0 : p.volume) + 0.05) * 100) / 100, muted: false }));
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        const next = Math.round(Math.max(0, (prefs.muted ? 0 : prefs.volume) - 0.05) * 100) / 100;
        setPrefs((p) => ({ ...p, volume: next, muted: next <= 0 }));
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [active, importOpen, stepChunk, prefs.muted, prefs.volume]);

  // Direct Ctrl+V paste into Reader (when no input/textarea/modal is focused)
  useEffect(() => {
    if (!active || importOpen) return;
    const onPaste = (e: ClipboardEvent) => {
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el?.isContentEditable) return;
      const pasted = e.clipboardData?.getData("text/plain")?.trim();
      if (!pasted) return;
      e.preventDefault();
      const firstLine = pasted.split(/\r?\n/, 1)[0].trim().slice(0, 60);
      void handleImportText(pasted, firstLine || t("reader.pastedTitle"));
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  });

  const handleQuickPaste = async () => {
    try {
      const clip = (await navigator.clipboard.readText()).trim();
      if (clip) {
        const firstLine = clip.split(/\r?\n/, 1)[0].trim().slice(0, 60);
        await handleImportText(clip, firstLine || t("reader.pastedTitle"));
        return;
      }
    } catch {
      /* Fallback to paste tab if clipboard API is denied */
    }
    setImportInitialTab("paste");
    setImportOpen(true);
  };

  const bookmarkMarks: PlayerBookmarkMark[] = useMemo(() => {
    if (!activeDoc) return [];
    return activeDoc.bookmarks.map((bm) => ({
      pct: Math.min(100, Math.max(0, (bm.char_offset / flatChunks.totalChars) * 100)),
      label: bm.note || `${bm.char_offset} car.`,
    }));
  }, [activeDoc, flatChunks.totalChars]);

  const filteredDocs = useMemo(() => {
    const q = search.trim().toLowerCase();
    const docFamily = (format: string): "documents" | "ebooks" | "web" | "subtitles" => {
      const f = format.toLowerCase();
      if (f === "epub" || f === "fb2" || f === "mobi" || f === "azw3") return "ebooks";
      if (f === "html" || f === "htm") return "web";
      if (f === "srt" || f === "vtt" || f === "ass") return "subtitles";
      return "documents";
    };
    const next = documents.filter((d) => {
      if (familyFilter !== "all" && docFamily(d.format) !== familyFilter) return false;
      if (!q) return true;
      return d.title.toLowerCase().includes(q) || d.format.toLowerCase().includes(q);
    });
    if (sortBy === "title") {
      return [...next].sort((a, b) => a.title.localeCompare(b.title));
    }
    if (sortBy === "progress") {
      return [...next].sort((a, b) => {
        const pa = a.total_chars > 0 ? a.progress_chars / a.total_chars : 0;
        const pb = b.total_chars > 0 ? b.progress_chars / b.total_chars : 0;
        return pb - pa;
      });
    }
    return next;
  }, [documents, search, familyFilter, sortBy]);

  const familyFilterOptions: StudioSelectOption[] = useMemo(
    () => [
      { value: "all", label: t("reader.filterAll") },
      { value: "documents", label: t("reader.filterDocuments") },
      { value: "ebooks", label: t("reader.filterEbooks") },
      { value: "web", label: t("reader.filterWeb") },
      { value: "subtitles", label: t("reader.filterSubtitles") },
    ],
    [t]
  );

  const sortOptions: StudioSelectOption[] = useMemo(
    () => [
      { value: "recent", label: t("reader.sortRecent") },
      { value: "progress", label: t("reader.sortProgress") },
      { value: "title", label: t("reader.sortTitle") },
    ],
    [t]
  );

  const lastResumableDoc = useMemo(
    () => documents.find((d) => d.progress_chars > 0) || null,
    [documents]
  );

  const currentChapter = activeDoc?.chapters[chapterIdx] || null;
  const playerChunks = useMemo(
    () => flatChunks.flat.map((item, index) => ({ index, text: item.text })),
    [flatChunks.flat]
  );

  const renderWords = (text: string, baseOffset: number, targetChunkIdx: number, isActiveChunk: boolean) => {
    const tokens = tokenizeWords(text, baseOffset);
    let activeTok = -1;
    if (isActiveChunk) {
      for (let i = 0; i < tokens.length; i++) {
        if (tokens[i].isSpace) continue;
        if (tokens[i].offset <= charOffset && charOffset < tokens[i].offset + tokens[i].value.length) {
          activeTok = i;
          break;
        }
        if (tokens[i].offset >= charOffset) {
          activeTok = i;
          break;
        }
      }
    }
    return {
      hasActive: activeTok !== -1,
      nodes: tokens.map((tok, i) =>
        tok.isSpace ? (
          tok.value
        ) : (
          <span
            key={`${tok.offset}-${i}`}
            data-char-offset={tok.offset}
            onClick={() => handleWordClick(targetChunkIdx, tok.offset)}
            className={clsx("reader-word", i === activeTok && "is-word-active")}
          >
            {tok.value}
          </span>
        )
      ),
    };
  };

  return (
    <div
      className="reader-workspace flex flex-1 min-h-0 flex-col gap-2"
      data-highlight={prefs.highlight}
    >
      {/* Compact segmented tab bar matching TranscriberWorkspace + quick voice profile selector */}
      <GlassCard translucent className="reader-mode-bar shrink-0 px-2.5 py-1.5">
        <div className="reader-mode-spacer" aria-hidden="true" />
        <div
          role="tablist"
          aria-label={t("nav.reader")}
          className="flex max-w-full items-center gap-1 overflow-x-auto rounded-full border p-1"
          style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
        >
          {(
            [
              { id: "read", label: t("reader.tabRead"), Icon: BookOpen },
              { id: "library", label: t("reader.tabLibrary"), Icon: Library },
              { id: "index", label: t("reader.tabIndex"), Icon: List },
              { id: "voice", label: t("reader.tabVoice"), Icon: Mic },
            ] as const
          ).map(({ id, label, Icon }) => {
            const selected = tab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setTab(id)}
                className={clsx(
                  "flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-semibold",
                  selected ? "border-purple-400/55 bg-purple-500/20" : "border-transparent opacity-75 hover:bg-purple-500/10"
                )}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
        <div className="flex min-w-0 items-center justify-end">
          <StudioSelect
            className="w-[175px] max-w-full shrink-0"
            appearance="compact"
            minMenuWidth={0}
            align="right"
            value={selectedProfileId}
            options={profileOptions}
            placeholder={t("synthesize.noProfiles")}
            disabled={profiles.length === 0}
            emptyLabel={t("synthesize.noProfiles")}
            onChange={onSelectProfile}
          />
        </div>
      </GlassCard>

      {/* Main GlassCard */}
      <GlassCard className="flex flex-1 min-h-0 flex-col overflow-hidden">
        {tab === "read" && (
          <>
            <div className="reader-panel-bar flex shrink-0 items-center justify-between">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                {activeDoc && (
                  <span className="shrink-0 rounded-md border border-cyan-400/35 bg-cyan-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-cyan-300">
                    {activeDoc.format}
                  </span>
                )}
                <span className="truncate text-[13px] font-semibold">
                  {activeDoc ? activeDoc.title : t("reader.emptyTitle")}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {activeDoc && activeDoc.chapters.length > 0 && (
                  <StudioSelect
                    className="w-[190px] max-w-full shrink-0"
                    appearance="compact"
                    minMenuWidth={0}
                    align="right"
                    value={String(chapterIdx)}
                    options={chapterOptions}
                    emptyLabel={t("reader.chapters")}
                    onChange={(val) => {
                      const next = parseInt(val, 10);
                      stopSynthesis();
                      setChapterIdx(next);
                      setChunkIdx(0);
                      setCharOffset(0);
                      persistProgress(activeDoc.id, next, 0, 0);
                    }}
                  />
                )}

                <div ref={aaRef} className="relative shrink-0">
                  <button
                    type="button"
                    onClick={() => setAaOpen((v) => !v)}
                    aria-expanded={aaOpen}
                    className={clsx("reader-pill-btn", aaOpen && "is-primary")}
                  >
                    Aa
                  </button>
                  {aaOpen && (
                    <div
                      className="absolute right-0 top-[calc(100%+8px)] z-30 flex w-64 flex-col gap-3 rounded-2xl border p-3 backdrop-blur-xl"
                      style={{
                        borderColor: "var(--border-neon)",
                        backgroundColor: "var(--bg-filter-menu)",
                        boxShadow: "0 18px 42px rgba(0,0,0,0.45)",
                      }}
                    >
                      <div className="flex flex-col gap-1.5">
                        <div className="flex justify-between text-[10.5px] font-semibold" style={{ color: "var(--text-secondary)" }}>
                          <span>{t("reader.fontSize")}</span>
                          <span className="font-mono">{prefs.fontSize}px</span>
                        </div>
                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            className="reader-pill-btn flex-1"
                            onClick={() => setPrefs((p) => ({ ...p, fontSize: Math.max(13, p.fontSize - 1) }))}
                          >
                            A-
                          </button>
                          <button
                            type="button"
                            className="reader-pill-btn flex-1"
                            onClick={() => setPrefs((p) => ({ ...p, fontSize: Math.min(24, p.fontSize + 1) }))}
                          >
                            A+
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <span className="text-[10.5px] font-semibold" style={{ color: "var(--text-secondary)" }}>
                          {t("reader.visualStructure")}
                        </span>
                        <div className="flex gap-1">
                          {(["paragraphs", "sentences", "book"] as const).map((mode) => (
                            <button
                              key={mode}
                              type="button"
                              onClick={() => setPrefs((p) => ({ ...p, structure: mode }))}
                              className={clsx("reader-pill-btn flex-1 text-[11px]", prefs.structure === mode && "is-primary")}
                            >
                              {t(`reader.structure.${mode}`)}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <span className="text-[10.5px] font-semibold" style={{ color: "var(--text-secondary)" }}>
                          {t("reader.highlightTheme")}
                        </span>
                        <div className="grid grid-cols-3 gap-1">
                          {(
                            [
                              { id: "cyber", color: "#a855f7", label: "Cyber" },
                              { id: "cyan", color: "#06b6d4", label: "Cyan" },
                              { id: "emerald", color: "#10b981", label: "Emerald" },
                              { id: "amber", color: "#f59e0b", label: "Amber" },
                              { id: "rose", color: "#f43f5e", label: "Rose" },
                              { id: "underline", color: "transparent", label: "Line" },
                            ] as const
                          ).map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => setPrefs((p) => ({ ...p, highlight: opt.id }))}
                              className={clsx("reader-pill-btn text-[10.5px]", prefs.highlight === opt.id && "is-primary")}
                            >
                              <span
                                className="h-2 w-2 rounded-full border border-white/40"
                                style={{ backgroundColor: opt.color }}
                              />
                              <span>{opt.label}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {activeDoc && (
                  <button
                    type="button"
                    onClick={() => void toggleBookmark()}
                    aria-pressed={Boolean(activeBookmark)}
                    className={clsx("reader-pill-btn", activeBookmark && "is-bookmarked")}
                  >
                    <Bookmark className="h-3.5 w-3.5" fill={activeBookmark ? "currentColor" : "none"} />
                    <span>{activeBookmark ? t("reader.removeBookmark") : t("reader.bookmark")}</span>
                  </button>
                )}

                {activeDoc && (
                  isSynthesizing ? (
                    <BorderBeamButton variant="rose" onClick={stopSynthesis} className="shrink-0 whitespace-nowrap">
                      <Square className="h-3.5 w-3.5" />
                      <span>{t("reader.stop")}</span>
                    </BorderBeamButton>
                  ) : (
                    <BorderBeamButton
                      onClick={() => void startReadingFrom(chunkIdx, charOffset)}
                      className="shrink-0 whitespace-nowrap"
                    >
                      <Play className="h-3.5 w-3.5" />
                      <span>{t("reader.play")}</span>
                    </BorderBeamButton>
                  )
                )}

                <button type="button" onClick={() => void handleQuickPaste()} className="reader-pill-btn">
                  <span>{t("reader.importPasteTab")}</span>
                </button>
                <BorderBeamButton
                  onClick={() => {
                    setImportInitialTab("file");
                    setImportOpen(true);
                  }}
                  className="shrink-0 whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{t("reader.import")}</span>
                </BorderBeamButton>
              </div>
            </div>

            {activeDoc ? (
              <>
                <div
                  className="flex h-7 shrink-0 items-center gap-2.5 border-b px-4 text-[10.5px]"
                  style={{ borderColor: "var(--border-glass)", color: "var(--text-secondary)" }}
                >
                  <span className="font-mono shrink-0">
                    {currentGlobalChar.toLocaleString()} / {flatChunks.totalChars.toLocaleString()} car.
                  </span>
                  <div className="h-1 flex-1 overflow-hidden rounded-full bg-white/10">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-purple-500 to-cyan-400 transition-[width] duration-200"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                  <span className="font-mono shrink-0">{progressPct}%</span>
                </div>

                <div className="ss-scroll flex-1 min-h-0 overflow-y-auto px-6 py-5">
                  <article
                    className="reader-article mx-auto flex max-w-[760px] flex-col gap-2.5"
                    data-structure={prefs.structure}
                    style={{ fontSize: `${prefs.fontSize}px` }}
                  >
                    {currentChapter && (
                      <h2 className="mb-1 text-[1.25em] font-bold tracking-tight">{currentChapter.title}</h2>
                    )}
                    {currentChapter?.chunks.map((text, idx) => {
                      const isCurrent = idx === chunkIdx;
                      const bm = activeDoc.bookmarks.find((b) => b.chapter === chapterIdx && b.chunk === idx);
                      return (
                        <div
                          key={`${chapterIdx}-${idx}`}
                          onClick={(e) => {
                            if ((e.target as HTMLElement).closest(".reader-word, .reader-bm-tag")) return;
                            handleWordClick(idx, 0);
                          }}
                          className={clsx("reader-chunk", isCurrent ? "is-active" : idx < chunkIdx && "is-read")}
                        >
                          {prefs.structure === "sentences"
                            ? splitSentences(text).map((seg, sIdx) => {
                                const rendered = renderWords(seg.text, seg.start, idx, isCurrent);
                                return (
                                  <div
                                    key={`${idx}-${sIdx}`}
                                    className={clsx("reader-sentence-line", rendered.hasActive && "has-active-word")}
                                  >
                                    {rendered.nodes}
                                  </div>
                                );
                              })
                            : renderWords(text, 0, idx, isCurrent).nodes}
                          {bm && (
                            <span
                              className="reader-bm-tag"
                              onClick={(e) => {
                                e.stopPropagation();
                                void removeBookmark(bm.id);
                              }}
                            >
                              <span>{t("reader.bookmark")}</span>
                              <button
                                type="button"
                                aria-label={t("reader.removeBookmark")}
                                className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-full hover:bg-rose-500/25"
                              >
                                <X className="h-2.5 w-2.5" />
                              </button>
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </article>
                </div>
              </>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
                <BookOpen className="h-9 w-9 text-purple-400" />
                <p className="max-w-sm text-sm" style={{ color: "var(--text-secondary)" }}>
                  {t("reader.emptyHint")}
                </p>
                {activeDoc && (
                  isSynthesizing ? (
                    <BorderBeamButton variant="rose" onClick={stopSynthesis} className="shrink-0 whitespace-nowrap">
                      <Square className="h-3.5 w-3.5" />
                      <span>{t("reader.stop")}</span>
                    </BorderBeamButton>
                  ) : (
                    <BorderBeamButton
                      onClick={() => void startReadingFrom(chunkIdx, charOffset)}
                      className="shrink-0 whitespace-nowrap"
                    >
                      <Play className="h-3.5 w-3.5" />
                      <span>{t("reader.play")}</span>
                    </BorderBeamButton>
                  )
                )}

                <button type="button" onClick={() => void handleQuickPaste()} className="reader-pill-btn">
                  <span>{t("reader.importPasteTab")}</span>
                </button>
                <BorderBeamButton
                  onClick={() => {
                    setImportInitialTab("file");
                    setImportOpen(true);
                  }}
                  className="shrink-0 whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{t("reader.import")}</span>
                </BorderBeamButton>
              </div>
            )}
          </>
        )}

        {tab === "library" && (
          <>
            <div className="reader-panel-bar flex shrink-0 items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <div className="flex h-7 w-full max-w-[240px] items-center gap-2 rounded-full border px-3"
                     style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}>
                  <Search className="h-3.5 w-3.5 shrink-0 opacity-60" />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={t("reader.searchPlaceholder")}
                    className="w-full bg-transparent text-xs outline-none"
                  />
                </div>
                <StudioSelect
                  className="w-[140px] shrink-0"
                  appearance="compact"
                  minMenuWidth={0}
                  value={familyFilter}
                  options={familyFilterOptions}
                  onChange={(v) => setFamilyFilter(v as typeof familyFilter)}
                />
                <StudioSelect
                  className="w-[130px] shrink-0"
                  appearance="compact"
                  minMenuWidth={0}
                  value={sortBy}
                  options={sortOptions}
                  onChange={(v) => setSortBy(v as typeof sortBy)}
                />
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {lastResumableDoc && (
                  <button
                    type="button"
                    onClick={() => void openDocument(lastResumableDoc.id)}
                    className="reader-pill-btn"
                  >
                    {t("reader.resumeLast")}
                  </button>
                )}
                <button type="button" onClick={() => void handleQuickPaste()} className="reader-pill-btn">
                  <span>{t("reader.importPasteTab")}</span>
                </button>
                <BorderBeamButton
                  onClick={() => {
                    setImportInitialTab("file");
                    setImportOpen(true);
                  }}
                  className="shrink-0 whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{t("reader.import")}</span>
                </BorderBeamButton>
              </div>
            </div>
            <div className="ss-scroll flex-1 min-h-0 overflow-y-auto p-4">
              {filteredDocs.length === 0 ? (
                <p className="text-xs" style={{ color: "var(--text-muted)" }}>{t("reader.noDocuments")}</p>
              ) : (
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {filteredDocs.map((doc) => {
                    const pct = doc.total_chars > 0 ? Math.min(100, Math.round((doc.progress_chars / doc.total_chars) * 100)) : 0;
                    return (
                      <div
                        key={doc.id}
                        onClick={() => void openDocument(doc.id)}
                        className={clsx(
                          "flex cursor-pointer flex-col gap-2 rounded-[20px] border p-3.5 transition-colors backdrop-blur-md",
                          activeDoc?.id === doc.id ? "border-purple-400/55 bg-purple-500/10" : "hover:border-cyan-400/50"
                        )}
                        style={{
                          borderColor: activeDoc?.id === doc.id ? undefined : "var(--border-glass)",
                          backgroundColor: activeDoc?.id === doc.id ? undefined : "var(--bg-surface-strong)",
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="rounded-md border border-cyan-400/35 bg-cyan-500/15 px-1.5 py-0.5 font-mono text-[10px] uppercase text-cyan-300">
                            {doc.format}
                          </span>
                          <button
                            type="button"
                            aria-label={t("synthesize.delete")}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteDoc(doc.id);
                            }}
                            className="inline-flex h-6 w-6 items-center justify-center rounded-full hover:bg-rose-500/15 hover:text-rose-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <div className="line-clamp-2 text-[13px] font-semibold">{doc.title}</div>
                        <div className="flex justify-between font-mono text-[10.5px]" style={{ color: "var(--text-secondary)" }}>
                          <span>{doc.chapter_count} cap. · {doc.bookmark_count} ★</span>
                          <span>{pct}%</span>
                        </div>
                        <div className="h-1 overflow-hidden rounded-full bg-white/10">
                          <div className="h-full rounded-full bg-gradient-to-r from-purple-500 to-cyan-400" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}

        {tab === "index" && (
          <>
            <div className="reader-panel-bar flex shrink-0 items-center justify-between">
              <span className="truncate text-[13px] font-semibold">{activeDoc?.title || t("reader.tabIndex")}</span>
              {activeDoc && (
                <button type="button" onClick={() => void toggleBookmark()} className="reader-pill-btn">
                  {activeBookmark ? t("reader.removeBookmark") : t("reader.bookmark")}
                </button>
              )}
            </div>
            <div className="ss-scroll grid flex-1 min-h-0 grid-cols-1 gap-3 overflow-y-auto p-4 md:grid-cols-2">
              <div className="flex flex-col gap-2 rounded-2xl border p-3" style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}>
                <div className="flex justify-between text-xs font-semibold" style={{ color: "var(--text-secondary)" }}>
                  <span>{t("reader.chapters")}</span>
                  <span className="font-mono">{activeDoc?.chapters.length || 0}</span>
                </div>
                {activeDoc?.chapters.map((ch, idx) => (
                  <button
                    key={`${ch.title}-${idx}`}
                    type="button"
                    onClick={() => {
                      setChapterIdx(idx);
                      setChunkIdx(0);
                      setCharOffset(0);
                      setTab("read");
                      persistProgress(activeDoc.id, idx, 0, 0);
                    }}
                    className={clsx(
                      "flex h-9 w-full items-center justify-between gap-2 rounded-xl border px-3 text-left text-xs",
                      idx === chapterIdx ? "border-purple-400/55 bg-purple-500/15" : "hover:border-purple-400/35"
                    )}
                    style={{
                      borderColor: idx === chapterIdx ? undefined : "var(--border-glass)",
                      backgroundColor: idx === chapterIdx ? undefined : "var(--bg-input)",
                    }}
                  >
                    <span className="min-w-0 truncate">{ch.title}</span>
                    <span className="font-mono text-[10.5px] shrink-0" style={{ color: "var(--text-muted)" }}>
                      {ch.chunks.length}
                    </span>
                  </button>
                ))}
              </div>
              <div className="flex flex-col gap-2 rounded-2xl border p-3" style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}>
                <div className="flex justify-between text-xs font-semibold" style={{ color: "var(--text-secondary)" }}>
                  <span>{t("reader.bookmarks")}</span>
                  <span className="font-mono">{activeDoc?.bookmarks.length || 0}</span>
                </div>
                {!activeDoc || activeDoc.bookmarks.length === 0 ? (
                  <p className="text-xs" style={{ color: "var(--text-muted)" }}>{t("reader.noBookmarks")}</p>
                ) : (
                  activeDoc.bookmarks.map((bm) => {
                    const snippet = activeDoc.chapters[bm.chapter]?.chunks[bm.chunk] || "";
                    return (
                      <div
                        key={bm.id}
                        onClick={() => {
                          setChapterIdx(bm.chapter);
                          setChunkIdx(bm.chunk);
                          setCharOffset(0);
                          setTab("read");
                        }}
                        className="flex h-9 cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 text-xs"
                        style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
                      >
                        <span className="min-w-0 flex-1 truncate">{snippet.slice(0, 64)}</span>
                        <span className="font-mono text-[10px] shrink-0" style={{ color: "var(--text-muted)" }}>{bm.char_offset}</span>
                        <button
                          type="button"
                          aria-label={t("reader.removeBookmark")}
                          onClick={(e) => {
                            e.stopPropagation();
                            void removeBookmark(bm.id);
                          }}
                          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full hover:bg-rose-500/20 hover:text-rose-300"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </>
        )}

        {tab === "voice" && (
          <>
            <div className="reader-panel-bar flex shrink-0 items-center justify-between">
              <span className="text-[13px] font-semibold">{t("reader.voiceSettings")}</span>
            </div>
            <div className="ss-scroll grid flex-1 min-h-0 grid-cols-1 gap-3 overflow-y-auto p-4 md:grid-cols-2">
              <div className="flex flex-col gap-3 rounded-2xl border p-3.5" style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}>
                <div className="flex flex-col gap-1 text-xs">
                  <span style={{ color: "var(--text-secondary)" }}>{t("synthesize.model")}</span>
                  <StudioSelect
                    className="w-full"
                    appearance="compact"
                    minMenuWidth={0}
                    alwaysSearch
                    ariaLabel={t("synthesize.searchModel")}
                    searchPlaceholder={t("synthesize.searchModel")}
                    emptyLabel={t("synthesize.noSearchResults")}
                    value={settings.active_tts_model}
                    options={modelOptions}
                    onChange={(val) => void onSaveSettings({ ...settings, active_tts_model: val })}
                  />
                </div>

                <div className="flex flex-col gap-1 text-xs">
                  <span style={{ color: "var(--text-secondary)" }}>{t("synthesize.profile")}</span>
                  <StudioSelect
                    className="w-full"
                    appearance="compact"
                    minMenuWidth={0}
                    value={selectedProfileId}
                    options={profileOptions}
                    placeholder={t("synthesize.noProfiles")}
                    disabled={profiles.length === 0}
                    emptyLabel={t("synthesize.noProfiles")}
                    onChange={onSelectProfile}
                  />
                </div>

                <div className="flex flex-col gap-1 text-xs">
                  <span style={{ color: "var(--text-secondary)" }}>{t("reader.clickPlayMode")}</span>
                  <div className="flex gap-1.5">
                    {(["sentence", "word"] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setPrefs((p) => ({ ...p, clickPlayMode: mode }))}
                        className={clsx("reader-pill-btn flex-1", prefs.clickPlayMode === mode && "is-primary")}
                      >
                        {t(`reader.clickPlay.${mode}`)}
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setPrefs((p) => ({ ...p, autoScroll: !p.autoScroll }))}
                  className="flex h-9 w-full items-center justify-between rounded-xl border px-3 text-xs"
                  style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
                >
                  <span>{t("reader.autoScroll")}</span>
                  <span className={prefs.autoScroll ? "text-emerald-400 font-semibold" : "opacity-50"}>
                    {prefs.autoScroll ? "ON" : "OFF"}
                  </span>
                </button>

                <div
                  className="flex h-9 w-full items-center justify-between gap-2 rounded-xl border px-3 text-xs"
                  style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
                >
                  <span className="truncate" style={{ color: "var(--text-secondary)" }}>
                    Cache: {cacheStats ? `${(cacheStats.bytes / (1024 * 1024)).toFixed(1)} MB (${cacheStats.files})` : "0.0 MB"}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      if (!baseUrl) return;
                      void clearReaderCache(baseUrl).then((res) => {
                        setCacheStats({ bytes: res.bytes, files: res.files, max_bytes: cacheStats?.max_bytes ?? 500 * 1024 * 1024 });
                      });
                    }}
                    className="reader-pill-btn text-[11px]"
                  >
                    {t("synthesize.erase")}
                  </button>
                </div>
              </div>

              <div className="flex flex-col gap-2 rounded-2xl border p-3.5" style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}>
                <span className="text-xs font-semibold" style={{ color: "var(--text-secondary)" }}>{t("reader.queue")}</span>
                {flatChunks.flat.slice(Math.max(0, flatIdx - 1), flatIdx + 6).map((item) => {
                  const isCur = item.chIdx === chapterIdx && item.ckIdx === chunkIdx;
                  return (
                    <button
                      key={`${item.chIdx}-${item.ckIdx}`}
                      type="button"
                      onClick={() => {
                        setChapterIdx(item.chIdx);
                        setChunkIdx(item.ckIdx);
                        setCharOffset(0);
                      }}
                      className={clsx(
                        "flex h-9 w-full items-center gap-2 rounded-xl border px-3 text-left text-xs",
                        isCur && "border-purple-400/55 bg-purple-500/15"
                      )}
                      style={{
                        borderColor: isCur ? undefined : "var(--border-glass)",
                        backgroundColor: isCur ? undefined : "var(--bg-input)",
                      }}
                    >
                      <span className="min-w-0 flex-1 truncate">{item.text}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </GlassCard>

      {/* Shared ChunkedAudioPlayer — single component reused across tabs */}
      <ChunkedAudioPlayer
        ref={playerRef}
        chunks={audioChunks.length > 0 ? audioChunks : playerChunks}
        isGenerating={isSynthesizing}
        autoPlayNonce={autoPlayNonce}
        playbackGeneration={playbackGen}
        alwaysVisible
        showChunkCount={false}
        bookmarks={bookmarkMarks}
        volume={prefs.volume}
        muted={prefs.muted}
        onVolumeChange={(volume, muted) => setPrefs((p) => ({ ...p, volume, muted }))}
        onPrevChunk={() => stepChunk(-1)}
        onNextChunk={() => stepChunk(1)}
        onActiveChunkChange={(idx) => {
          const pos = resolvePlaybackPosition(
            sessionRef.current,
            playbackGenRef.current,
            activeDoc?.id ?? null,
            chapterIdx,
            idx,
            0
          );
          if (!pos || !activeDoc) return;
          setChunkIdx(pos.chunkIdx);
          setCharOffset(pos.charOffset);
          persistProgress(activeDoc.id, chapterIdx, pos.chunkIdx, pos.charOffset);
        }}
        onChunkProgress={(idx, ratio) => {
          const pos = resolvePlaybackPosition(
            sessionRef.current,
            playbackGenRef.current,
            activeDoc?.id ?? null,
            chapterIdx,
            idx,
            ratio
          );
          if (!pos) return;
          setChunkIdx(pos.chunkIdx);
          setCharOffset(pos.charOffset);
        }}
      />

      <ReaderImportModal
        key={importOpen ? `open-${importInitialTab}` : "closed"}
        open={importOpen}
        initialTab={importInitialTab}
        adapters={adapters}
        busy={busy}
        onClose={() => setImportOpen(false)}
        onImportPath={handleImportPath}
        onImportText={handleImportText}
        onImportUrl={handleImportUrl}
      />
    </div>
  );
}
