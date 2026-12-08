import { CARD_GROUP_LABELS, CARD_GROUPS, CATEGORIES, MODE_LABELS, type Card, type CardGroup } from '@shared/schema'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { KindBadge } from '../components/CardView'
import { api } from '../lib/api'

const PAGE_SIZE = 30

// Shown instead of the mode for practice cards: a 會話 correction is not something the learner asked to fix.
const PRACTICE_SOURCE_LABELS: Record<string, string> = { practice: '會話練習', reading: '讀音練習' }

// Which filters + search a loaded list belongs to, so pages from an old search are never mixed in.
type List = { key: string; cards: Card[]; nextCursor: string | null }

export function Cards() {
  const [group, setGroup] = useState<CardGroup | ''>('')
  const [wordsOnly, setWordsOnly] = useState(false)
  const [category, setCategory] = useState('')
  const [q, setQ] = useState('')
  const [list, setList] = useState<List | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const currentKey = useRef('')
  const sentinel = useRef<HTMLDivElement>(null)
  const key = `${group}\n${wordsOnly}\n${category}\n${q}`

  // No cursor loads the first page and replaces the list; a cursor appends the next page.
  const fetchPage = useCallback(
    (cursor?: string) => {
      const key = `${group}\n${wordsOnly}\n${category}\n${q}`
      setLoading(true)
      setError('')
      api.cards({ group, kind: wordsOnly ? 'word' : '', category, q, cursor, limit: String(PAGE_SIZE) }).then(
        (page) => {
          if (key !== currentKey.current) return
          setList((prev) => ({
            key,
            cards: cursor && prev ? [...prev.cards, ...page.cards] : page.cards,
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
    [group, wordsOnly, category, q],
  )

  useEffect(() => {
    currentKey.current = key
    const t = setTimeout(() => fetchPage(), 250)
    return () => clearTimeout(t)
  }, [key, fetchPage])

  // Load the next page when the end of the list comes near. Observing again after each page
  // fires at once if the sentinel is still on screen, so short pages keep loading.
  const nextCursor = list?.key === key && !loading && !error ? list.nextCursor : null
  useEffect(() => {
    const el = sentinel.current
    if (!el || !nextCursor) return
    const observer = new IntersectionObserver(([entry]) => entry.isIntersecting && fetchPage(nextCursor), {
      rootMargin: '400px',
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [nextCursor, fetchPage])

  const cards = list?.cards

  return (
    <div className="space-y-3">
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="搜尋"
        className="w-full rounded-lg border p-2"
      />
      <div className="grid grid-cols-3 gap-1 rounded-lg bg-gray-100 p-1">
        {(['', ...CARD_GROUPS] as const).map((g) => (
          <button
            key={g}
            type="button"
            aria-pressed={group === g}
            onClick={() => setGroup(g)}
            className={`rounded-md py-2 text-sm ${group === g ? 'bg-raised font-semibold shadow' : 'text-gray-500'}`}
          >
            {g ? CARD_GROUP_LABELS[g] : '全部'}
          </button>
        ))}
      </div>
      <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1">
        <button
          type="button"
          aria-pressed={wordsOnly}
          onClick={() => setWordsOnly(!wordsOnly)}
          className={`shrink-0 rounded-full px-3 py-1 text-sm ${wordsOnly ? 'bg-sky-700 text-page' : 'bg-sky-50 text-sky-700'}`}
        >
          單詞
        </button>
        <span className="my-1 w-px shrink-0 bg-gray-200" aria-hidden />
        {['', ...CATEGORIES].map((c) => (
          <button
            key={c}
            onClick={() => setCategory(c)}
            className={`shrink-0 rounded-full px-3 py-1 text-sm ${category === c ? 'bg-gray-900 text-white' : 'bg-gray-100'}`}
          >
            {c || '全部'}
          </button>
        ))}
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {cards?.length === 0 && <p className="py-8 text-center text-gray-400">還沒有卡片</p>}
      <ul className="divide-y">
        {cards?.map((card) => (
          <li key={card.id}>
            <Link to={`/cards/${card.id}`} className="block py-3">
              <p className="flex items-center gap-2 font-medium">
                <span className="min-w-0 truncate">{card.ja}</span>
                {card.kind === 'word' && <KindBadge />}
              </p>
              <p className="truncate text-sm text-gray-500">{card.zh}</p>
              <p className="text-xs text-gray-400">
                {card.category}・{(card.source && PRACTICE_SOURCE_LABELS[card.source]) || MODE_LABELS[card.mode]}
              </p>
            </Link>
          </li>
        ))}
      </ul>
      <div ref={sentinel} />
      {loading && cards && <p className="py-4 text-center text-sm text-gray-400">載入中…</p>}
      {error && list?.key === key && list.nextCursor && (
        <button onClick={() => fetchPage(list.nextCursor!)} className="w-full py-3 text-sm text-gray-500">
          重試
        </button>
      )}
    </div>
  )
}
