export type HistoryTurn = {
  startSeconds: number
  endSeconds?: number
  speaker: 'user' | 'assistant'
  text: string
}

export function activeHistoryTurn(turns: HistoryTurn[], seconds: number) {
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]
    if (seconds >= turn.startSeconds && seconds < (turn.endSeconds ?? turns[i + 1]?.startSeconds ?? Infinity)) return i
  }
  return -1
}

export function historyTime(seconds: number) {
  const t = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0))
  const h = Math.floor(t / 3600)
  const m = Math.floor(t / 60) % 60
  const s = String(t % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

export function parseRetentionLimit(text: string): number | null | undefined {
  const value = text.trim()
  if (!value) return null
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1 || Number(value) > 1000) return undefined
  return Number(value)
}

export function confirmRetentionReduction(next: number | null, current: number | null | undefined, unpinned: number) {
  return next !== null && (next < unpinned || (current != null && next < current))
}

