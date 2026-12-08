import { z } from 'zod'

// One page of a newest-first list. `nextCursor` goes back as `?cursor=` for the next page; null on the last page.
export type Page<T> = { items: T[]; nextCursor: string | null }

export const PAGE_SIZE = 20
export const MAX_PAGE_SIZE = 100

// ?cursor=&limit= of the paged lists. `queue=YYYY-MM-DD` narrows it to the prepared items for that date
// that have not been opened yet (the 今日 queue).
export const PageQuery = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(PAGE_SIZE),
  queue: z.iso.date().optional(),
})
export type PageQuery = z.infer<typeof PageQuery>
