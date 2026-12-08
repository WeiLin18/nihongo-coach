import { Hono, type Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { streamSSE } from 'hono/streaming'
import { cardToText } from '../shared/format'
import { PageQuery } from '../shared/page'
import {
  CARD_GROUPS,
  CARD_KINDS,
  AskRequest,
  PracticeTurnRequest,
  ReviewRequest,
  SaveCardRequest,
  SavePracticeRequest,
  StartPracticeRequest,
  TtsRequest,
  type Card,
} from '../shared/schema'
import { lookupAccents } from './lib/accent'
import { missingAiKey, ownerOnly, requireUser, type HonoEnv } from './lib/auth'
import { deleteCard, getCard, listCards, saveCard, toCard } from './lib/cards'
import { reviewQueue, reviewStats, submitReview } from './lib/review'
import { mcp } from './mcp'
import { reading } from './reading'
import {
  getPractice,
  listPractice,
  markPracticeOpened,
  replyPractice,
  savePreparedPractice,
  saveTurnCard,
  startPractice,
} from './lib/practice'
import { aiErrorMessage, draftCard, RefusalError, streamCard, type OnDelta } from './lib/ai'
import { transcribe } from './lib/transcribe'
import { synthesize } from './lib/tts'

const app = new Hono<HonoEnv>().basePath('/api')

// Bearer token → user (the owner's APP_TOKEN or an invited friend's token). Routes read c.var.app:
// the bindings plus that user, and every query in worker/lib is limited to their rows.
app.use('*', requireUser)

app.onError((err, c) => {
  if (err instanceof HTTPException) return err.getResponse()
  const aiMessage = aiErrorMessage(err)
  if (aiMessage) return c.json({ error: aiMessage }, err instanceof RefusalError ? 422 : 400)
  console.error(err)
  return c.json({ error: err.message }, 500)
})

// Server-Sent Events: `delta` events carry raw JSON text as the AI writes it,
// then one `event` with the job's result, or an `error` event.
// A `reset` event means the JSON so far is dropped (the request is being retried).
const streamJob = <T>(c: Context<HonoEnv>, event: string, job: (onDelta: OnDelta) => Promise<T>) =>
  streamSSE(c, async (sse) => {
    try {
      const result = await job(async (text, restart) => {
        if (restart) await sse.writeSSE({ event: 'reset', data: 'null' })
        await sse.writeSSE({ event: 'delta', data: JSON.stringify(text) })
      })
      await sse.writeSSE({ event, data: JSON.stringify(result) })
    } catch (err) {
      const aiMessage = aiErrorMessage(err)
      // An OpenAI error about a friend's key is theirs to fix and is not logged.
      if (!aiMessage) console.error(err)
      const message = aiMessage ?? (err as Error).message
      await sse.writeSSE({ event: 'error', data: JSON.stringify(message) })
    }
  })

const respond = (c: Context<HonoEnv>, card: Card) => (c.req.query('format') === 'text' ? c.text(cardToText(card)) : c.json(card))

// Who the token belongs to, for the settings page. A friend has to bring their own OpenAI API key.
app.get('/me', (c) => {
  const { id, name, role } = c.var.app.user
  return c.json({ id, name, role, needsOpenAiKey: role !== 'owner' })
})

// ?format=text returns a plain-text card for iOS Shortcuts
app.post('/ask', async (c) => {
  const parsed = AskRequest.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: parsed.error.issues }, 400)
  const req = parsed.data
  const noKey = missingAiKey(c)
  if (noKey) return noKey

  const meta = { mode: req.mode, source: req.source, input: req.text }

  // ?stream=1: streams the card, ending with a `card` event with the saved card (accents filled).
  if (c.req.query('stream') === '1') {
    return streamJob(c, 'card', async (onDelta) => saveCard(c.var.app, { ...meta, draft: await streamCard(c.var.app, req, onDelta) }))
  }

  const draft = await draftCard(c.var.app, req)
  return respond(c, await saveCard(c.var.app, { ...meta, draft }))
})

// Save a card someone else already wrote (e.g. the /jp Claude Code skill on a subscription),
// so no API call is made here. Pitch accent is still filled from the dictionary.
app.post('/cards', async (c) => {
  const parsed = SaveCardRequest.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: parsed.error.issues }, 400)
  return respond(c, await saveCard(c.var.app, parsed.data))
})

app.get('/cards', async (c) => {
  const { category, q, cursor, group, kind } = c.req.query()
  const limit = Math.min(Math.max(Number(c.req.query('limit')) || 30, 1), 100)
  return c.json(
    await listCards(c.var.app, {
      category,
      q,
      cursor,
      limit,
      group: CARD_GROUPS.find((g) => g === group),
      kind: CARD_KINDS.find((k) => k === kind),
    }),
  )
})

app.get('/cards/:id', async (c) => {
  const row = await getCard(c.var.app, c.req.param('id'))
  if (!row) return c.json({ error: 'not found' }, 404)
  // Re-check the dictionary so cards made before an accent import also get accents.
  return c.json({ ...toCard(row), wordAccents: await lookupAccents(c.var.app.DB, row.draft.words) })
})

app.delete('/cards/:id', async (c) => {
  await deleteCard(c.var.app, c.req.param('id'))
  return c.body(null, 204)
})

// Conversation practice. POSTs that call the AI always stream (see streamJob).
// ?cursor=&limit= (default 20), ?queue=YYYY-MM-DD (only that day's unopened prepared drills) → { items, nextCursor }.
app.get('/practice', async (c) => {
  const parsed = PageQuery.safeParse(c.req.query())
  if (!parsed.success) return c.json({ error: parsed.error.issues }, 400)
  return c.json(await listPractice(c.var.app, parsed.data))
})

app.post('/practice', async (c) => {
  const parsed = StartPracticeRequest.safeParse(await c.req.json().catch(() => ({})))
  if (!parsed.success) return c.json({ error: parsed.error.issues }, 400)
  const noKey = missingAiKey(c)
  if (noKey) return noKey
  return streamJob(c, 'session', (onDelta) => startPractice(c.var.app, parsed.data.kind, onDelta))
})

// Save a drill someone else already wrote (the /jp-daily skill), without an API call.
// 201 when saved, 200 with the existing drill when this source + date + slot was saved before.
app.post('/practice/prepared', async (c) => {
  const denied = ownerOnly(c)
  if (denied) return denied
  const parsed = SavePracticeRequest.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: parsed.error.issues }, 400)
  const result = await savePreparedPractice(c.var.app, parsed.data)
  return c.json(result, result.created ? 201 : 200)
})

// The app opening a drill takes it out of the 今日 queue; ?peek=1 reads it without that.
app.get('/practice/:id', async (c) => {
  const session = await getPractice(c.var.app, c.req.param('id'))
  if (!session) return c.json({ error: 'not found' }, 404)
  if (session.preparedFor && !session.openedAt && c.req.query('peek') !== '1') await markPracticeOpened(c.var.app, session.id)
  return c.json(session)
})

app.post('/practice/:id/turns', async (c) => {
  const parsed = PracticeTurnRequest.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: parsed.error.issues }, 400)
  const noKey = missingAiKey(c)
  if (noKey) return noKey
  const session = await getPractice(c.var.app, c.req.param('id'))
  if (!session) return c.json({ error: 'not found' }, 404)
  if (session.done) return c.json({ error: '這段會話已經結束了' }, 409)
  return streamJob(c, 'turn', (onDelta) => replyPractice(c.var.app, session, parsed.data.text, onDelta))
})

app.post('/practice/turns/:id/card', async (c) => {
  const noKey = missingAiKey(c)
  if (noKey) return noKey
  const card = await saveTurnCard(c.var.app, c.req.param('id'))
  return card ? c.json(card) : c.json({ error: 'not found' }, 404)
})

// Spaced-repetition review. ?tz= is the client's UTC offset in minutes (for "today"),
// ?new= the number of new cards per day (default 20).
const reviewParams = (c: Context<HonoEnv>) => ({
  tz: Math.min(Math.max(Number(c.req.query('tz')) || 0, -840), 840),
  newPerDay: Math.min(Math.max(Number(c.req.query('new') ?? 20) || 0, 0), 500),
})

app.get('/review/queue', async (c) => {
  const { tz, newPerDay } = reviewParams(c)
  return c.json(await reviewQueue(c.var.app, tz, newPerDay))
})

app.get('/review/count', async (c) => {
  const { tz, newPerDay } = reviewParams(c)
  return c.json(await reviewStats(c.var.app, tz, newPerDay))
})

app.post('/review/:id', async (c) => {
  const parsed = ReviewRequest.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: parsed.error.issues }, 400)
  if (!(await submitReview(c.var.app, c.req.param('id'), parsed.data.rating))) return c.json({ error: 'not found' }, 404)
  const { tz, newPerDay } = reviewParams(c)
  return c.json(await reviewStats(c.var.app, tz, newPerDay))
})

app.post('/transcribe', async (c) => {
  const audio = (await c.req.formData()).get('audio')
  if (!(audio instanceof File)) return c.json({ error: 'audio file required' }, 400)
  const noKey = missingAiKey(c)
  if (noKey) return noKey
  return c.json({ text: await transcribe(c.var.app.OPENAI_API_KEY, audio) })
})

app.post('/tts', async (c) => {
  const parsed = TtsRequest.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: parsed.error.issues }, 400)
  if (!c.env.AZURE_SPEECH_KEY) return c.json({ error: 'AZURE_SPEECH_KEY not set' }, 501)
  return c.body(await synthesize(c.var.app, parsed.data), 200, { 'Content-Type': 'audio/mpeg' })
})

app.route('/reading', reading)

// Claude app connector (MCP), outside /api: it authenticates with a secret path instead of a bearer token.
// The owner's path token is MCP_TOKEN; each invited friend has their own.
export default new Hono<{ Bindings: Env }>().route('/', app).route('/mcp', mcp)
