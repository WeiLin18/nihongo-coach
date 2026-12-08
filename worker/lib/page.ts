import { and, desc, eq, isNull, lt, or, type SQL } from 'drizzle-orm'
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core'
import type { Page } from '../../shared/page'

// Cursor pagination over `created_at` + `id`, newest first (the same scheme as the card list).
// The id breaks ties between rows saved in the same millisecond, so no row is skipped or repeated.
type Cols = { createdAt: SQLiteColumn; id: SQLiteColumn }

// Rows after `cursor` (the previous page's last `createdAt|id`).
export function afterCursor({ createdAt, id }: Cols, cursor?: string): SQL | undefined {
  if (!cursor) return undefined
  const [at, rowId] = cursor.split('|')
  return or(lt(createdAt, at), and(eq(createdAt, at), lt(id, rowId ?? '')))
}

export const newestFirst = ({ createdAt, id }: Cols) => [desc(createdAt), desc(id)]

// Prepared items for `date` not opened yet: the 今日 queue.
export const inQueue = (cols: { preparedFor: SQLiteColumn; openedAt: SQLiteColumn }, date?: string) =>
  date ? and(eq(cols.preparedFor, date), isNull(cols.openedAt)) : undefined

// Query `limit + 1` rows; the extra one tells whether another page exists.
export function toPage<T extends { createdAt: string; id: string }>(rows: T[], limit: number): Page<T> {
  const items = rows.slice(0, limit)
  const last = items.at(-1)
  return { items, nextCursor: rows.length > limit && last ? `${last.createdAt}|${last.id}` : null }
}
