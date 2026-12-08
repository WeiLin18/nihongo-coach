import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { api, ApiError, getNewPerDay, getOpenAiKey, getToken, setNewPerDay, setOpenAiKey, setToken, type Me } from '../lib/api'
import { getTheme, setTheme, type Theme } from '../lib/theme'

const THEMES: { value: Theme; label: string }[] = [
  { value: 'system', label: '跟隨系統' },
  { value: 'light', label: '淺色' },
  { value: 'dark', label: '深色' },
]

// Applies at once and is stored on this device only, like the token.
function ThemePicker() {
  const [theme, setThemeValue] = useState(getTheme)
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-medium">外觀</h2>
      <div className="grid grid-cols-3 gap-1 rounded-lg bg-gray-100 p-1">
        {THEMES.map((t) => (
          <button
            key={t.value}
            type="button"
            aria-pressed={theme === t.value}
            onClick={() => {
              setTheme(t.value)
              setThemeValue(t.value)
            }}
            className={`rounded-md py-2 text-sm ${theme === t.value ? 'bg-raised font-semibold shadow' : 'text-gray-500'}`}
          >
            {t.label}
          </button>
        ))}
      </div>
    </section>
  )
}

const ROLE_LABELS = { owner: '站主', friend: '受邀帳號' }

export function Settings() {
  const navigate = useNavigate()
  const [value, setValue] = useState(getToken)
  const [openAiKey, setOpenAiKeyValue] = useState(getOpenAiKey)
  const [newPerDay, setNewPerDayValue] = useState(String(getNewPerDay()))
  // The account of the saved token: undefined while loading or when there is no token, null when it is refused.
  const [me, setMe] = useState<Me | null>()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!getToken()) return
    let stale = false
    api.me().then(
      (m) => !stale && setMe(m),
      () => !stale && setMe(null),
    )
    return () => {
      stale = true
    }
  }, [])

  const signedInAs = me && getToken() === value.trim() ? me : undefined

  return (
    <div className="space-y-8">
      <form
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault()
          setError('')
          setSaving(true)
          setToken(value.trim())
          setOpenAiKey(openAiKey.trim())
          const n = Math.round(Number(newPerDay))
          if (Number.isFinite(n) && n >= 0) setNewPerDay(n)
          try {
            // Checks the token and tells whose account it is before leaving the page.
            const account = await api.me()
            setMe(account)
            if (account.needsOpenAiKey && !openAiKey.trim()) setError('已登入。AI 功能還需要你自己的 OpenAI API key，請貼在下面再儲存一次。')
            else navigate('/')
          } catch (err) {
            setMe(null)
            setError(err instanceof ApiError && err.status === 401 ? 'Token 不正確，請確認後再試一次。' : (err as Error).message)
          } finally {
            setSaving(false)
          }
        }}
      >
        <section className="space-y-1 rounded-lg bg-gray-100 p-3 text-sm">
          <h2 className="font-medium">帳號</h2>
          {signedInAs ? (
            <p>
              目前登入：<span className="font-semibold">{signedInAs.name}</span>
              <span className="text-gray-500">（{ROLE_LABELS[signedInAs.role]}）</span>
            </p>
          ) : (
            <p className="text-gray-500">{me === null ? 'Token 不正確，尚未登入。' : getToken() ? '確認中…' : '尚未登入，請貼上 token。'}</p>
          )}
          <p className="text-xs text-gray-500">要切換帳號，把下面的 token 換成另一個再儲存。每個帳號的卡片和練習各自分開。</p>
        </section>
        <label htmlFor="token" className="block text-sm font-medium">
          Token
        </label>
        <p className="text-xs text-gray-500">貼上站主給你的 token（站主本人用 APP_TOKEN），只會存在這台裝置。</p>
        <input
          id="token"
          type="password"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="w-full rounded-lg border p-2"
          autoComplete="off"
        />
        {(me?.needsOpenAiKey || openAiKey) && (
          <>
            <label htmlFor="openai-key" className="block text-sm font-medium">
              OpenAI API key
            </label>
            <p className="text-xs text-gray-500">
              受邀帳號的 AI 功能（查詢、會話、讀音、語音輸入）用你自己的 OpenAI API key，費用算在你的 OpenAI
              帳戶。它只存在這台裝置，使用時會經過這個網站的伺服器轉送給 OpenAI，伺服器不會儲存。
            </p>
            <input
              id="openai-key"
              type="password"
              value={openAiKey}
              onChange={(e) => setOpenAiKeyValue(e.target.value)}
              placeholder="sk-…"
              className="w-full rounded-lg border p-2"
              autoComplete="off"
            />
          </>
        )}
        <label htmlFor="new-per-day" className="block text-sm font-medium">
          每天新卡片數
        </label>
        <p className="text-xs text-gray-500">複習時每天最多加入幾張還沒練過的卡片。</p>
        <input
          id="new-per-day"
          type="number"
          min={0}
          inputMode="numeric"
          value={newPerDay}
          onChange={(e) => setNewPerDayValue(e.target.value)}
          className="w-24 rounded-lg border p-2"
        />
        {error && (
          <p role="alert" className="text-sm text-red-700">
            {error}
          </p>
        )}
        <button disabled={saving} className="block rounded-lg bg-gray-900 px-4 py-2 text-white disabled:opacity-50">
          {saving ? '確認中…' : '儲存'}
        </button>
      </form>
      <ThemePicker />
    </div>
  )
}
