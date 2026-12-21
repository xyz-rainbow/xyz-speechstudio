import { History, Archive } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { activeHistoryTurn, historyTime, parseRetentionLimit, confirmRetentionReduction, type HistoryTurn } from './liveHistoryTimeline'

export type HistoryTake = {
  id: string
  title?: string
  pinned?: boolean
  createdAt: string
  userAudioUrl?: string
  assistantAudioUrl?: string
  transcript: HistoryTurn[]
  model?: string
  quant?: string
  mode?: string
  parameters?: Record<string, string | number | boolean>
  backchannel?: string
  eop?: number
}

export type LiveHistoryProps = {
  takes: HistoryTake[]
  retentionLimit?: number | null
  onTogglePin?: (id: string, pinned: boolean) => void | Promise<void>
  onSetRetentionLimit?: (limit: number | null) => void | Promise<void>
  onClearUnpinned?: () => void | Promise<void>
  onExport: (id: string) => void | Promise<void>
  onDelete: (id: string) => void | Promise<void>
}

const control = 'rounded-lg border border-white/15 px-3 py-2 disabled:opacity-40'


const samplingKeys = new Set(['temperature','top_p','top_k','min_p','typical_p','max_tokens','max_new_tokens','seed','repetition_penalty','repeat_penalty','presence_penalty','frequency_penalty','do_sample','mirostat','mirostat_tau','mirostat_eta','num_predict'])

export function LiveHistory({ takes, onExport, onDelete, retentionLimit, onTogglePin, onSetRetentionLimit, onClearUnpinned }: LiveHistoryProps) {
  const [selected, setSelected] = useState<string>()
  const [confirm, setConfirm] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [limitDraft, setLimitDraft] = useState<string>()
  const [storageConfirm, setStorageConfirm] = useState<'clear' | 'limit'>()
  const unpinned = takes.filter(item => !item.pinned).length
  const limitText = limitDraft ?? (retentionLimit == null ? '' : String(retentionLimit))
  const nextLimit = parseRetentionLimit(limitText)
  const validLimit = nextLimit !== undefined
  const needsLimitConfirm = validLimit && confirmRetentionReduction(nextLimit, retentionLimit, unpinned)
   const take = takes.find(item => item.id === selected) ?? takes[0]
  const params = Object.entries(take?.parameters ?? {}).filter(([key, value]) => samplingKeys.has(key.replace(/[A-Z]/g, c => '_'+c.toLowerCase())) && (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && /^-?\d{1,12}(\.\d{1,12})?$/.test(value))))

  async function run(action: (id: string) => void | Promise<void>, id: string) {
    setBusy(true); setError('')
    try { await action(id); setConfirm(undefined) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'No se pudo completar la acción.') }
    finally { setBusy(false) }
  }

  return <section className={takes.length ? "grid min-h-0 gap-4 p-4 lg:grid-cols-[16rem_1fr]" : "flex min-h-[23rem] flex-col gap-4 p-2 sm:p-4"} aria-label="Historial de llamadas">
    <aside className="space-y-2">
      {(onSetRetentionLimit || onClearUnpinned) && <details className="space-y-2">
        <summary className="w-fit cursor-pointer rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-white/85 hover:border-violet-400/40">Conservación</summary>
        <p className="text-sm opacity-75">Las llamadas fijadas están protegidas y no cuentan para el límite.</p>
        {onSetRetentionLimit && <div className="space-y-2">
          <label className="block">Máximo sin fijar
            <input className={control + ' w-full'} type="number" min="1" max="1000" step="1" placeholder="Sin límite"
              value={limitText} onChange={event => { setLimitDraft(event.target.value); setStorageConfirm(undefined) }} />
          </label>
          {!validLimit && <p role="alert">Escribe un límite entre 1 y 1000, o déjalo vacío.</p>}
          {storageConfirm === 'limit' && <p role="status">Reducir el límite puede eliminar ahora las llamadas sin fijar más antiguas.</p>}
          <button className={control} disabled={busy || !validLimit || nextLimit === (retentionLimit ?? null)}
            onClick={() => {
              if (nextLimit === undefined) return
              if (needsLimitConfirm && storageConfirm !== 'limit') { setStorageConfirm('limit'); return }
              void run(async () => { await onSetRetentionLimit(nextLimit); setLimitDraft(undefined); setStorageConfirm(undefined) }, '')
            }}>{storageConfirm === 'limit' ? 'Confirmar límite' : 'Guardar límite'}</button>
        </div>}
        {onClearUnpinned && <div className="space-y-2">
          {storageConfirm === 'clear' && <p role="status">Se eliminarán {unpinned} llamadas sin fijar.</p>}
          <button className={control} disabled={busy || !unpinned} onClick={() => {
            if (storageConfirm !== 'clear') { setStorageConfirm('clear'); return }
            void run(async () => { await onClearUnpinned(); setStorageConfirm(undefined) }, '')
          }}>{storageConfirm === 'clear' ? 'Confirmar limpieza' : 'Limpiar sin fijar'}</button>
        </div>}
        {storageConfirm && <button className={control} disabled={busy} onClick={() => setStorageConfirm(undefined)}>Cancelar</button>}
      </details>}
      <h2 className="text-lg font-semibold">Historial</h2>

      {takes.map(item => <button key={item.id} type="button"
        aria-pressed={take?.id === item.id}
        className={control + ' block w-full text-left aria-pressed:bg-white/15'}
        onClick={() => { setSelected(item.id); setConfirm(undefined); setError('') }}>
        {item.title || new Date(item.createdAt).toLocaleString()}{item.pinned && <span className="ml-2 text-xs">Fijada</span>}
      </button>)}
    </aside>
    {!takes.length && <div className="flex flex-1 items-center justify-center">
      <div className="w-full max-w-sm rounded-[1.75rem] border border-violet-300/20 bg-gradient-to-br from-violet-500/10 to-cyan-400/5 px-6 py-8 text-center shadow-xl shadow-violet-950/15">
        <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-2xl border border-violet-300/25 bg-violet-400/10 text-violet-200">
          <Archive className="h-5 w-5" aria-hidden="true" />
        </div>
        <p className="font-medium">Todavía no hay llamadas guardadas</p>
        <p className="mx-auto mt-1.5 max-w-[25ch] text-sm opacity-70">Pulsa Grabar durante una llamada para guardarla aquí.</p>
        <p className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-white/10 px-2.5 py-1 text-xs opacity-80">
          <History className="h-3 w-3" aria-hidden="true" /> Solo en este dispositivo
        </p>
      </div>
    </div>}
    {take && <div className="min-w-0 space-y-3">
      <dl className="flex flex-wrap gap-4 text-sm">
        <div><dt>Modelo</dt><dd>{take.model ?? 'Sin registro'}</dd></div>
        <div><dt>Cuantización</dt><dd>{take.quant ?? 'Sin registro'}</dd></div><div><dt>Modo</dt><dd>{take.mode ?? 'Sin registro'}</dd></div><div><dt>Backchannel</dt><dd>{take.backchannel ?? 'Sin registro'}</dd></div>
        <div><dt>EOP</dt><dd>{take.eop ?? 'Sin registro'}</dd></div>
      </dl>
      <HistoryPlayer key={take.id} take={take} />{params.length > 0 && <details className="rounded-lg border border-white/10 p-3"><summary>Parámetros efectivos</summary><dl className="mt-2 grid grid-cols-2 gap-2 text-sm">{params.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{String(value)}</dd></div>)}</dl></details>}
      <div className="flex flex-wrap gap-2">
        <button className={control} disabled={busy} onClick={() => void run(onExport, take.id)}>Descargar</button>
                {onTogglePin && <button className={control} disabled={busy} aria-pressed={!!take.pinned}
          onClick={() => void run(id => onTogglePin(id, !take.pinned), take.id)}>{take.pinned ? 'Desfijar' : 'Fijar'}</button>}
        {take.pinned ? <span className="self-center text-sm opacity-75">Desfija la llamada para eliminarla.</span> : confirm !== take.id
          ? <button className={control} disabled={busy} onClick={() => setConfirm(take.id)}>Eliminar</button>
          : <><button className={control} disabled={busy} onClick={() => void run(onDelete, take.id)}>Confirmar eliminación</button>
            <button className={control} disabled={busy} onClick={() => setConfirm(undefined)}>Cancelar</button></>}
      </div>

    </div>}
    {error && <p role="alert">{error}</p>}
  </section>
}

function HistoryPlayer({ take }: { take: HistoryTake }) {
  const user = useRef<HTMLAudioElement>(null)
  const assistant = useRef<HTMLAudioElement>(null)
  const playing = useRef(false)
  const [active, setActive] = useState(false)
  const [duration, setDuration] = useState(0)
  const [position, setPosition] = useState(0)
  const [mode, setMode] = useState<'both' | 'user' | 'assistant'>('both')
  const [error, setError] = useState('')
  const turns = useMemo(() => [...take.transcript].sort((a, b) => a.startSeconds - b.startSeconds), [take.transcript])
  const tracks = () => [user.current, assistant.current].filter((audio): audio is HTMLAudioElement => audio !== null)
  const clock = () => tracks().reduce<HTMLAudioElement | null>((best, audio) =>
    !best || (audio.duration || 0) > (best.duration || 0) ? audio : best, null)

  function pause() {
    playing.current = false
    tracks().forEach(audio => audio.pause())
    setActive(false)
  }

  function seek(value: number) {
    tracks().forEach(audio => {
      audio.currentTime = Math.min(value, Number.isFinite(audio.duration) ? audio.duration : value)
      if (playing.current && audio.paused && !audio.ended) void audio.play().catch(() => pause())
    })
    setPosition(value)
  }

  async function toggle() {
    if (playing.current) { pause(); return }
    if (position >= duration) seek(0)
    setError('')
    playing.current = true
    try {
      await Promise.all(tracks().filter(audio => !audio.ended).map(audio => audio.play()))
      setActive(playing.current)
    } catch {
      pause()
      setError('No se pudo reproducir el audio de esta llamada.')
    }
  }

  useEffect(() => {
    if (!active) return
    let frame = 0
    const tick = () => {
      const lead = clock()
      if (!lead || lead.ended) { pause(); return }
      const time = lead.currentTime
      for (const track of tracks()) {
        if (track !== lead && !track.ended && Math.abs(track.currentTime - time) > .10 &&
            Number.isFinite(track.duration) && time < track.duration) track.currentTime = time
      }
      setPosition(time)
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [active])

  function metadata() { setDuration(Math.max(0, ...tracks().map(audio => Number.isFinite(audio.duration) ? audio.duration : 0))) }

  const highlighted = activeHistoryTurn(turns, position)
  return <div className="space-y-3 rounded-xl border border-white/10 p-3">
    {take.userAudioUrl && <audio ref={user} src={take.userAudioUrl} preload="metadata" muted={mode === 'assistant'} onLoadedMetadata={metadata} />}
    {take.assistantAudioUrl && <audio ref={assistant} src={take.assistantAudioUrl} preload="metadata" muted={mode === 'user'} onLoadedMetadata={metadata} />}
    <div className="flex flex-wrap items-center gap-3">
      <button className={control} disabled={!duration} onClick={() => void toggle()}>{active ? 'Pausa' : 'Reproducir'}</button>
      <label>Canales <select className={control} value={mode} onChange={event => setMode(event.target.value as typeof mode)}>
        <option value="both">Todos los disponibles</option>
        <option value="user" disabled={!take.userAudioUrl}>Solo tú</option>
        <option value="assistant" disabled={!take.assistantAudioUrl}>Solo Clara</option>
      </select></label>
      <span>{historyTime(position)} / {historyTime(duration)}</span>
      <input className="w-full" aria-label="Posición de reproducción" type="range" min={0} max={duration || 1}
        step={0.01} value={Math.min(position, duration)} disabled={!duration} onChange={event => seek(Number(event.target.value))} />
    </div>
    {error && <p role="alert">{error}</p>}
    {!take.userAudioUrl && !take.assistantAudioUrl && <p>No se guardó audio en esta llamada.</p>}
    <h3 className="font-semibold">Transcripción</h3>
    {!turns.length && <p className="opacity-70">No hay transcripción guardada.</p>}
    <ol className="max-h-80 space-y-1 overflow-auto">
      {turns.map((turn, i) => <li key={i}>
        <button className={control + ' w-full text-left aria-[current=true]:bg-white/15'}
          aria-current={highlighted === i} disabled={!duration} onClick={() => seek(Math.min(turn.startSeconds, duration))}>
          <span className="mr-2 font-mono">{historyTime(turn.startSeconds)}</span>
          <strong className="mr-2">{turn.speaker === 'user' ? 'Tú' : 'Clara'}</strong>{turn.text}
        </button>
      </li>)}
    </ol>
  </div>
}





