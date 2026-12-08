import { and, desc, eq, inArray, isNull, like, lt, not, or, type SQL } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import { guessKind, PRACTICE_SOURCES, type Card, type CardGroup, type CardKind, type SaveCardRequest } from '../../shared/schema'
import { cards } from '../db/schema'
import { lookupAccents } from './accent'
import type { AppEnv } from './auth'

type Row = typeof cards.$inferSelect

export const toCard = (r: Row): Card => ({
  ...r.draft,
  id: r.id,
  mode: r.mode,
  source: r.source,
  input: r.input,
  kind: r.kind ?? r.draft.kind ?? guessKind(r.mode, r.source, r.draft),
  wordAccents: r.wordAccents,
  createdAt: r.createdAt,
})

export async function saveCard(env: AppEnv, input: SaveCardRequest): Promise<Card> {
  const source = input.source ?? null
  const kind = input.draft.kind ?? guessKind(input.mode, source, input.draft)
  const draft = { ...input.draft, kind }
  const row: Row = {
    id: crypto.randomUUID(),
    userId: env.user.id,
    mode: input.mode,
    source,
    input: input.input,
    ja: draft.ja,
    category: draft.category,
    kind,
    draft,
    wordAccents: await lookupAccents(env.DB, draft.words),
    createdAt: new Date().toISOString(),
    dueAt: null,
    stability: null,
    difficulty: null,
    reps: 0,
    lapses: 0,
    state: 0,
    learningSteps: 0,
    scheduledDays: 0,
    elapsedDays: 0,
    lastReviewAt: null,
  }
  await drizzle(env.DB).insert(cards).values(row)
  return toCard(row)
}

// 練習 cards are those saved by practice (會話 corrections, 讀音 words); everything else is 我問的.
export const groupFilter = (group: CardGroup): SQL | undefined =>
  group === 'practice'
    ? inArray(cards.source, PRACTICE_SOURCES)
    : or(isNull(cards.source), not(inArray(cards.source, PRACTICE_SOURCES)))

export type CardFilters = { category?: string; group?: CardGroup; kind?: CardKind; q?: string }

export async function getCard(env: AppEnv, id: string): Promise<Row | null> {
  return (await drizzle(env.DB).select().from(cards).where(and(eq(cards.id, id), eq(cards.userId, env.user.id))).get()) ?? null
}

export async function deleteCard(env: AppEnv, id: string) {
  await drizzle(env.DB).delete(cards).where(and(eq(cards.id, id), eq(cards.userId, env.user.id)))
}

// Newest first. `cursor` is the `nextCursor` of the previous page; it is null on the last page.
export async function listCards(
  env: AppEnv,
  { category, group, kind, q, cursor, limit = 200 }: CardFilters & { cursor?: string; limit?: number },
): Promise<{ cards: Card[]; nextCursor: string | null }> {
  const filters: (SQL | undefined)[] = [eq(cards.userId, env.user.id)]
  if (category) filters.push(eq(cards.category, category))
  if (group) filters.push(groupFilter(group))
  if (kind) filters.push(eq(cards.kind, kind))
  if (q) filters.push(or(like(cards.ja, `%${q}%`), like(cards.input, `%${q}%`), like(cards.draft, `%${q}%`)))
  if (cursor) {
    const [createdAt, id] = cursor.split('|')
    filters.push(or(lt(cards.createdAt, createdAt), and(eq(cards.createdAt, createdAt), lt(cards.id, id ?? ''))))
  }
  // One extra row tells us whether another page exists.
  const rows = await drizzle(env.DB)
    .select()
    .from(cards)
    .where(and(...filters))
    .orderBy(desc(cards.createdAt), desc(cards.id))
    .limit(limit + 1)
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  return { cards: page.map(toCard), nextCursor: rows.length > limit && last ? `${last.createdAt}|${last.id}` : null }
}
