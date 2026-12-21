import {useCallback,useEffect,useRef,useState} from "react";
import {LiveHistory, type HistoryTake} from "../components/LiveHistory";
import type {RecordedHistory} from "./historyAudioRecorder";
import {type StoredLiveTake, type LiveHistoryParameter, listLiveTakes, readLiveTakeLimit,
  setLiveTakeLimit, setLiveTakePinned, deleteLiveTake, clearUnpinnedLiveTakes,
  saveLiveTake} from "./liveHistoryStore";
import {downloadLiveTake} from "./liveHistoryExport";

type Handle = {completed:Promise<RecordedHistory>; stop:()=>Promise<RecordedHistory>; discard:()=>void};
type Meta = Pick<StoredLiveTake,"title"|"mode"|"model"|"backchannel"|"eop"> & {parameters: Record<string,LiveHistoryParameter>};
type Pending = {handle: Handle; saved: Promise<void>};

export function useCallRecording() {
  const pending = useRef<Pending|null>(null);
  const request = useRef(0);
  const [recording,setRecording] = useState(false);
  const [busy,setBusy] = useState(false);
  const [recordingNotice,setNotice] = useState("");
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; request.current++; pending.current?.handle.discard(); pending.current = null; };
  },[]);
  const stop = useCallback(async () => {
    request.current++;
    const current = pending.current;
    if (!current) return;
    try { await current.handle.stop(); await current.saved; } catch { /* reported by completion */ }
  },[]);
  const start = useCallback(async (open:()=>Promise<Handle>, meta:Meta) => {
    if (pending.current || busy) return;
    const token = ++request.current;
    setNotice(""); setBusy(true);
    try {
      const handle = await open();
      if (token !== request.current || !mounted.current) { handle.discard(); return; }
      const createdAt = new Date().toISOString();
      const id = crypto.randomUUID();
      setRecording(true);
      const saved = handle.completed.then(async (result) => {
        if (!result.frames) return;
        await saveLiveTake({...meta,...(result.partial ? {title: meta.title + " (grabación parcial)"} : {}),id,createdAt,durationSeconds:result.frames/result.sampleRate,
          userAudio:result.microphone,assistantAudio:result.assistant,transcript:[]});
        if (mounted.current) setNotice(result.partial ? "Grabación parcial guardada: no se pudo capturar todo el audio del asistente." : result.limitReached ? "Guardada. La grabación de prueba alcanzó 5 minutos." : "Grabación guardada en Historial.");
      }).catch(() => {
        if (mounted.current) setNotice("No se pudo guardar la grabación.");
      }).finally(() => {
        if (pending.current?.handle === handle) pending.current = null;
        if (mounted.current) setRecording(false);
      });
      pending.current = {handle,saved};
    } catch {
      if (mounted.current && token === request.current) setNotice("No se pudo iniciar. Prueba de nuevo cuando termine de hablar.");
    } finally {
      if (mounted.current) setBusy(false);
    }
  },[busy]);
  return {start, stop, recording, busy, recordingNotice};
}

export function LocalHistoryPanel() {
  const [rows,setRows] = useState<StoredLiveTake[]>([]);
  const [takes,setTakes] = useState<HistoryTake[]>([]);
  const [limit,setLimit] = useState<number|null>(null);
  const [readError,setReadError] = useState(false);
  const reload = useCallback(async () => {
    const [next,nextLimit] = await Promise.all([listLiveTakes(),readLiveTakeLimit()]);
    setRows(next); setLimit(nextLimit); setReadError(false);
  },[]);
  useEffect(() => { void reload().catch(() => setReadError(true)); },[reload]);
  useEffect(() => {
    const urls:string[] = [];
    const url = (blob?:Blob) => { if (!blob) return undefined; const value = URL.createObjectURL(blob); urls.push(value); return value; };
    setTakes(rows.map(({userAudio,assistantAudio,stereoAudio,...row}) => ({
      ...row,quant:typeof row.parameters.quant === "string" ? row.parameters.quant : undefined,
      userAudioUrl:url(userAudio),assistantAudioUrl:url(assistantAudio)
    })));
    return () => urls.forEach(value => URL.revokeObjectURL(value));
  },[rows]);
  return <div className="w-full">
    {readError && <p role="alert">No se pudo abrir el historial local.</p>}
    <LiveHistory takes={takes} retentionLimit={limit}
      onTogglePin={async (id,pinned) => { await setLiveTakePinned(id,pinned); await reload(); }}
      onSetRetentionLimit={async (n) => { await setLiveTakeLimit(n); await reload(); }}
      onClearUnpinned={async () => { await clearUnpinnedLiveTakes(); await reload(); }}
      onDelete={async id => { await deleteLiveTake(id); await reload(); }}
      onExport={async id => { const take = rows.find(row => row.id === id); if (take) await downloadLiveTake(take); }} />
  </div>;
}

