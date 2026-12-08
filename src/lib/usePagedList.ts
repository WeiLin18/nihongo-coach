import { MAX_PAGE_SIZE, PAGE_SIZE, type Page } from '@shared/page'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

// Which filter a loaded list belongs to, so pages of an old filter are never mixed in.
type List<T> = { key: string; items: T[]; nextCursor: string | null }

// Kept across visits (by list name), so going back from an item shows the same pages at the same place.
const lists = new Map<string, List<unknown>>()
const scrolls = new Map<string, { key: string; y: number }>()

// A newest-first list loaded a page at a time with infinite scroll, like the card list.
// `load` must be stable (useCallback) and change only with `key`. While `active` is false
// (an item of the list is open on the same page) the list neither loads nor tracks the scroll.
// `scroll: false` leaves the scroll position to another list on the same page.
export function usePagedList<T>({
  name,
  key,
  load,
  active = true,
  pageSize = PAGE_SIZE,
  scroll = true,
}: {
  name: string
  key: string
  load: (cursor: string | undefined, limit: number) => Promise<Page<T>>
  active?: boolean
  pageSize?: number
  scroll?: boolean
}) {
  const [list, setList] = useState(() => (lists.get(name) as List<T> | undefined) ?? null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const currentKey = useRef(key)
  const latest = useRef(list)
  // The element at the end of the list (a callback ref): it coming into view loads the next page.
  const [sentinel, setSentinel] = useState<HTMLElement | null>(null)

  useEffect(() => {
    latest.current = list
    if (list) lists.set(name, list)
  }, [name, list])

  // No cursor loads from the top and replaces the list; a cursor appends the next page.
  const fetchPage = useCallback(
    (cursor?: string, limit = pageSize) => {
      setLoading(true)
      setError('')
      load(cursor, limit).then(
        (page) => {
          if (key !== currentKey.current) return
          setList((prev) => ({
            key,
            items: cursor && prev?.key === key ? [...prev.items, ...page.items] : page.items,
            nextCursor: page.nextCursor,
          }))
          setLoading(false)
        },
        (e: Error) => {
          if (key !== currentKey.current) return
          setError(e.message)
          setLoading(false)
        },
      )
    },
    [key, load, pageSize],
  )

  // Reloads the pages already shown in one request, so the list keeps its length (and scroll position).
  const reload = useCallback(() => {
    const prev = latest.current
    fetchPage(undefined, prev?.key === key ? Math.min(Math.max(prev.items.length, pageSize), MAX_PAGE_SIZE) : pageSize)
  }, [fetchPage, key, pageSize])

  // Load when shown: from the top for a new filter, or refresh what is already shown when coming back.
  useEffect(() => {
    if (!active) return
    currentKey.current = key
    const t = setTimeout(reload)
    return () => clearTimeout(t)
  }, [active, key, reload])

  // Load the next page when the end of the list comes near. Observing again after each page
  // fires at once if the sentinel is still on screen, so short pages keep loading.
  const nextCursor = active && list?.key === key && !loading && !error ? list.nextCursor : null
  useEffect(() => {
    if (!sentinel || !nextCursor) return
    const observer = new IntersectionObserver(([entry]) => entry.isIntersecting && fetchPage(nextCursor), { rootMargin: '400px' })
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [sentinel, nextCursor, fetchPage])

  // Remember the scroll position while the list is shown and go back to it when the list shows again.
  // Leaving the list (opening an item) starts the item at the top. Layout effects, so the position
  // is saved before the next page's height can move it.
  useLayoutEffect(() => {
    if (!active || !scroll) return
    const pos = scrolls.get(name)
    if (pos?.key === currentKey.current && latest.current?.key === pos.key) window.scrollTo(0, pos.y)
    const save = () => scrolls.set(name, { key: currentKey.current, y: window.scrollY })
    window.addEventListener('scroll', save, { passive: true })
    return () => {
      window.removeEventListener('scroll', save)
      window.scrollTo(0, 0)
    }
  }, [active, name, scroll])

  const current = list?.key === key ? list : null
  return {
    items: current?.items,
    // The list has been loaded to its end.
    done: !!current && !current.nextCursor && !loading,
    loading,
    error,
    sentinel: setSentinel,
    retry: () => fetchPage(current?.nextCursor ?? undefined),
    reload,
    // Changes loaded items in place (an optimistic update).
    mutate: (f: (items: T[]) => T[]) => setList((prev) => prev && { ...prev, items: f(prev.items) }),
  }
}
