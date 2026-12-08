import type { Page } from '@shared/page'
import type { Passage, PassageCounts, PassageKind, PassageState, PassageStatus, PassageSummary, SavedWord, UpdatePassageRequest } from '@shared/reading'
import type {
  AskRequest,
  Card,
  PracticeKind,
  PracticeReply,
  PracticeScenario,
  PracticeSession,
  PracticeTurn,
  ReviewQueue,
  ReviewRating,
  ReviewStats,
  TtsRequest,
} from '@shared/schema'
import { parse as parsePartialJson } from 'partial-json'

const TOKEN_KEY = 'nihongo-coach-token'

export function getToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? ''
  } catch {
    return ''
  }
}

export function setToken(token: string) {
  try {
    localStorage.setItem(TOKEN_KEY, token)
  } catch {
    // private mode: token lives only for this page load
  }
}

// A friend's own OpenAI API key. It stays on this device and is sent only with requests that
// may call the AI; the server uses it for that request and does not store it.
const OPENAI_KEY = 'nihongo-coach-openai-key'

export function getOpenAiKey(): string {
  try {
    return localStorage.getItem(OPENAI_KEY) ?? ''
  } catch {
    return ''
  }
}

export function setOpenAiKey(key: string) {
  try {
    if (key) localStorage.setItem(OPENAI_KEY, key)
    else localStorage.removeItem(OPENAI_KEY)
  } catch {
    // private mode: the key cannot be kept
  }
}

// The account a token belongs to. A friend (needsOpenAiKey) brings their own OpenAI API key.
export type Me = { id: string; name: string; role: 'owner' | 'friend'; needsOpenAiKey: boolean }

const NEW_PER_DAY_KEY = 'nihongo-coach-new-per-day'

export function getNewPerDay(): number {
  try {
    const n = Number(localStorage.getItem(NEW_PER_DAY_KEY))
    return localStorage.getItem(NEW_PER_DAY_KEY) !== null && Number.isFinite(n) ? n : 20
  } catch {
    return 20
  }
}

export function setNewPerDay(n: number) {
  try {
    localStorage.setItem(NEW_PER_DAY_KEY, String(n))
  } catch {
    // private mode: falls back to the default
  }
}

// "Today" follows this device's clock; the new-card limit is a per-device setting.
const reviewQuery = () => `tz=${-new Date().getTimezoneOffset()}&new=${getNewPerDay()}`

// Carries the HTTP status so callers can tell "not configured" (501) from other failures.
export class ApiError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const openAiKey = init.method && init.method !== 'GET' ? getOpenAiKey() : ''
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${getToken()}`, ...(openAiKey && { 'X-OpenAI-Key': openAiKey }), ...init.headers },
  })
  if (res.status === 401) throw new ApiError('Token 錯誤，請從右上角 ☰ → 設定 重新輸入', 401)
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new ApiError(typeof body.error === 'string' ? body.error : `請求失敗 (${res.status})`, res.status)
  }
  return res
}

const json = (body: unknown, method = 'POST'): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

// ?cursor=&limit= of a paged list; `queue` (YYYY-MM-DD) asks for that day's 今日 queue only.
export type PageParams = { cursor?: string; limit?: number; queue?: string }

const query = (params: Record<string, string | number | undefined>) =>
  new URLSearchParams(Object.entries(params).flatMap(([k, v]) => (v === undefined || v === '' ? [] : [[k, String(v)]])))

export const api = {
  me: async (): Promise<Me> => (await request('/me')).json(),
  ask: async (req: AskRequest): Promise<Card> => (await request('/ask', json(req))).json(),
  cards: async (
    params: { group?: string; kind?: string; category?: string; q?: string; cursor?: string; limit?: string } = {},
  ): Promise<{ cards: Card[]; nextCursor: string | null }> => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v) as [string, string][])
    return (await request(`/cards?${qs}`)).json()
  },
  card: async (id: string): Promise<Card> => (await request(`/cards/${id}`)).json(),
  // Streams the card as it is generated: onPartial gets the half-written card each time
  // more JSON arrives; resolves with the saved card (accents filled) at the end.
  askStream: (req: AskRequest, onPartial: (card: Partial<Card>) => void): Promise<Card> =>
    stream('/ask?stream=1', req, 'card', onPartial),
  deleteCard: async (id: string) => {
    await request(`/cards/${id}`, { method: 'DELETE' })
  },
  transcribe: async (audio: Blob): Promise<string> => {
    const form = new FormData()
    form.append('audio', audio, `speech.${audio.type.includes('mp4') ? 'mp4' : 'webm'}`)
    return (await (await request('/transcribe', { method: 'POST', body: form })).json()).text
  },
  reviewQueue: async (): Promise<ReviewQueue> => (await request(`/review/queue?${reviewQuery()}`)).json(),
  reviewCount: async (): Promise<ReviewStats> => (await request(`/review/count?${reviewQuery()}`)).json(),
  review: async (id: string, rating: ReviewRating): Promise<ReviewStats> =>
    (await request(`/review/${id}?${reviewQuery()}`, json({ rating }))).json(),
  tts: async (req: TtsRequest): Promise<Blob> => (await request('/tts', json(req))).blob(),
  // Every passage, archived ones too: the 讀音 list filters and counts them on the device.
  passages: async (params: PageParams & { status?: PassageStatus } = {}): Promise<Page<PassageSummary>> =>
    (await request(`/reading?${query(params)}`)).json(),
  passageCounts: async (): Promise<PassageCounts> => (await request('/reading/counts')).json(),
  updatePassage: async (id: string, req: UpdatePassageRequest): Promise<PassageState> =>
    (await request(`/reading/${id}`, json(req, 'PATCH'))).json(),
  archiveReadPassages: async (): Promise<string[]> => (await (await request('/reading/archive-read', { method: 'POST' })).json()).ids,
  passage: async (id: string): Promise<Passage> => (await request(`/reading/${id}`)).json(),
  newPassage: async (kind?: PassageKind): Promise<Passage> => (await request('/reading', json({ kind }))).json(),
  saveReadingCards: async (id: string, words: number[]): Promise<SavedWord[]> =>
    (await request(`/reading/${id}/cards`, json({ words }))).json(),

  practiceList: async (params: PageParams = {}): Promise<Page<PracticeSummary>> => (await request(`/practice?${query(params)}`)).json(),
  practice: async (id: string): Promise<PracticeSession> => (await request(`/practice/${id}`)).json(),
  startPractice: (kind: PracticeKind | undefined, onPartial: (s: DeepPartial<PracticeScenario>) => void): Promise<PracticeSession> =>
    stream('/practice', { kind }, 'session', onPartial),
  replyPractice: (
    id: string,
    text: string,
    onPartial: (r: DeepPartial<PracticeReply>) => void,
  ): Promise<{ turn: PracticeTurn; done: boolean }> => stream(`/practice/${id}/turns`, { text }, 'turn', onPartial),
  saveTurnCard: async (turnId: string): Promise<Card> =>
    (await request(`/practice/turns/${turnId}/card`, { method: 'POST' })).json(),
}

export type DeepPartial<T> = T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T

export type PracticeSummary = Pick<
  PracticeSession,
  'id' | 'kind' | 'theme' | 'scenario' | 'done' | 'createdAt' | 'source' | 'preparedFor' | 'openedAt'
> & { dailyKey: string | null }

// Reads a streamJob response (worker/index.ts): onPartial gets the half-written JSON each time
// more arrives; resolves with the data of the final `event`.
async function stream<P, T>(path: string, body: unknown, event: string, onPartial: (partial: P) => void): Promise<T> {
  const res = await request(path, json(body))
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  let text = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += value
    let end
    while ((end = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      const name = /^event: (.*)$/m.exec(block)?.[1]
      const data = JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? 'null')
      if (name === 'delta') {
        text += data
        try {
          onPartial(parsePartialJson(text))
        } catch {
          // not parseable yet; wait for more text
        }
      } else if (name === 'reset') text = ''
      else if (name === event) return data
      else if (name === 'error') throw new Error(data)
    }
  }
  throw new Error('連線中斷，請再試一次')
}
