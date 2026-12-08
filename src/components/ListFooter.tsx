// The end of a paged list (usePagedList): the infinite-scroll sentinel, then loading, retry or end of list.
// `shown` is how many items the list shows, so an empty list keeps its own empty state.
export function ListFooter({
  list: { sentinel, loading, error, done, retry },
  shown,
}: {
  list: { sentinel: (el: HTMLElement | null) => void; loading: boolean; error: string; done: boolean; retry: () => void }
  shown: number
}) {
  return (
    <>
      <div ref={sentinel} />
      {loading ? (
        <p className="py-4 text-center text-sm text-gray-400">載入中…</p>
      ) : error ? (
        <div className="py-2 text-center text-sm">
          <p className="text-red-700">{error}</p>
          <button onClick={retry} className="h-11 px-4 text-gray-500">
            重試
          </button>
        </div>
      ) : (
        done && shown > 0 && <p className="py-4 text-center text-xs text-gray-400">已經到底了</p>
      )}
    </>
  )
}
