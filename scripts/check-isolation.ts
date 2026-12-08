// Proves that accounts cannot see or change each other's data, through the API and the MCP server.
// Runs the real Worker in Miniflare with an empty in-memory D1 and all migrations applied; no network.
//
//   node scripts/check-isolation.ts
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'

let failed = 0
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? `  (${detail})` : ''}`)
  if (!ok) failed++
}

const bundle = await build({
  entryPoints: ['worker/index.ts'],
  bundle: true,
  format: 'esm',
  write: false,
  platform: 'neutral',
  mainFields: ['module', 'main'],
  conditions: ['workerd', 'worker', 'browser'],
  external: ['node:*', 'cloudflare:*'],
  logLevel: 'error',
})

const OWNER = 'owner-token'
const OWNER_MCP = 'owner-mcp-token'
const text = (value: string) => ({ type: 'text' as const, value })
const mf = new Miniflare({
  workers: [
    {
      config: {
        name: 'nihongo-coach-isolation',
        compatibilityDate: '2026-10-01',
        compatibilityFlags: ['nodejs_compat'],
        manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: bundle.outputFiles[0].text } } },
        env: {
          DB: { type: 'd1', id: 'isolation' },
          APP_TOKEN: text(OWNER),
          MCP_TOKEN: text(OWNER_MCP),
          // The owner has a server key (never used here: no test reaches OpenAI).
          OPENAI_API_KEY: text('sk-owner-not-real'),
          OPENAI_MODEL_LOOKUP: text('none'),
        },
      },
    },
  ],
})

try {
  const db = await mf.getD1Database('DB')
  for (const file of readdirSync('migrations').filter((f) => f.endsWith('.sql')).sort()) {
    for (const statement of readFileSync(`migrations/${file}`, 'utf8').split('--> statement-breakpoint')) {
      if (statement.trim()) await db.prepare(statement).run()
    }
  }

  const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
  const now = new Date().toISOString()
  const addUser = (id: string, token: string, mcp: string, disabled = 0) =>
    db
      .prepare('INSERT INTO users (id, name, token_hash, mcp_token_hash, role, disabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(id, id, sha256(token), sha256(mcp), 'friend', disabled, now)
      .run()
  const A = 'token-a'
  const B = 'token-b'
  await addUser('a', A, 'mcp-a')
  await addUser('b', B, 'mcp-b')
  await addUser('gone', 'token-gone', 'mcp-gone', 1)

  type Init = { method?: string; body?: unknown; key?: string }
  const api = (token: string, path: string, { method, body, key }: Init = {}) =>
    mf.dispatchFetch(`http://localhost/api${path}`, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...(key && { 'X-OpenAI-Key': key }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  const json = async <T = any>(token: string, path: string, init?: Init): Promise<T> => (await api(token, path, init)).json() as Promise<T>
  const status = async (token: string, path: string, init?: Init) => {
    const res = await api(token, path, init)
    await res.arrayBuffer()
    return res.status
  }
  const mcp = async (token: string, name: string, args: unknown) => {
    const res = await mf.dispatchFetch(`http://localhost/mcp/${token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    })
    if (res.status !== 200) return { status: res.status, text: await res.text() }
    const body = (await res.json()) as { result: { content: { text: string }[] } }
    return { status: 200, text: body.result.content[0].text }
  }

  const draft = (ja: string) => ({
    ja,
    reading: 'てすと',
    zh: '測試',
    en: 'test',
    nuance: '測試用',
    politeness: 'neutral',
    category: '工作・會議',
    kind: 'word',
    examples: [
      { ja: `${ja}です。`, reading: 'てすとです。', zh: '是測試。' },
      { ja: `${ja}でした。`, reading: 'てすとでした。', zh: '曾是測試。' },
    ],
    words: [{ surface: ja, reading: 'てすと' }],
    correction: null,
  })
  const card = (ja: string) => ({ mode: 'lookup', input: ja, draft: draft(ja) })
  const cardIds = async (token: string) => (await json<{ cards: { id: string }[] }>(token, '/cards')).cards.map((c) => c.id)

  // ---- Sign-in
  check('wrong token is refused', (await status('nope', '/me')) === 401)
  check('disabled user is refused', (await status('token-gone', '/me')) === 401)
  check('disabled user is refused on MCP', (await mcp('mcp-gone', 'list_cards', {})).status === 404)
  check('an API token does not open MCP', (await mcp(A, 'list_cards', {})).status === 404)
  check('an MCP token does not open the API', (await status('mcp-a', '/me')) === 401)
  check('owner token is the owner', (await json(OWNER, '/me')).role === 'owner')
  const meA = await json(A, '/me')
  check('friend token is that friend', meA.id === 'a' && meA.role === 'friend' && meA.needsOpenAiKey === true)

  // ---- Cards
  const a1 = await json(A, '/cards', { body: card('甲') })
  const b1 = await json(B, '/cards', { body: card('乙') })
  const o1 = await json(OWNER, '/cards', { body: card('丙') })
  // A row written before accounts existed has no user_id in its INSERT: it must land with the owner.
  await db
    .prepare(
      `INSERT INTO cards (id, mode, input, ja, category, draft, word_accents, created_at)
       SELECT 'legacy', mode, input, ja, category, draft, word_accents, created_at FROM cards WHERE id = ?`,
    )
    .bind(a1.id)
    .run()

  const listA = await cardIds(A)
  const listB = await cardIds(B)
  const listO = await cardIds(OWNER)
  check("A's list has only A's card", listA.length === 1 && listA[0] === a1.id, listA.join(','))
  check("B's list has only B's card", listB.length === 1 && listB[0] === b1.id, listB.join(','))
  check('owner sees their card and the pre-accounts row, not friends’', listO.length === 2 && listO.includes(o1.id) && listO.includes('legacy'))
  check("B cannot read A's card", (await status(B, `/cards/${a1.id}`)) === 404)
  check("A cannot read the owner's card", (await status(A, `/cards/${o1.id}`)) === 404)
  check("owner cannot read A's card", (await status(OWNER, `/cards/${a1.id}`)) === 404)
  check('search does not cross accounts', (await json(B, `/cards?q=${encodeURIComponent('甲')}`)).cards.length === 0)

  await status(B, `/cards/${a1.id}`, { method: 'DELETE' })
  check("B's delete leaves A's card", (await status(A, `/cards/${a1.id}`)) === 200)

  // ---- Review
  check("B cannot review A's card", (await status(B, `/review/${a1.id}`, { body: { rating: 3 } })) === 404)
  const afterB = await db.prepare('SELECT reps, state FROM cards WHERE id = ?').bind(a1.id).first<{ reps: number; state: number }>()
  check("A's SRS state is untouched", afterB?.reps === 0 && afterB.state === 0)
  check('A reviews their own card', (await status(A, `/review/${a1.id}`, { body: { rating: 3 } })) === 200)
  const statsA = await json(A, '/review/count')
  const statsB = await json(B, '/review/count')
  const statsO = await json(OWNER, '/review/count')
  check("A's review counts for A only", statsA.reviewedToday === 1 && statsB.reviewedToday === 0 && statsO.reviewedToday === 0)
  check('streak is per account', statsA.streak === 1 && statsB.streak === 0)
  const queueB = await json<{ cards: { id: string }[] }>(B, '/review/queue')
  check("B's review queue has only B's card", queueB.cards.length === 1 && queueB.cards[0].id === b1.id)
  const logOwner = await db.prepare('SELECT user_id FROM review_logs').first<{ user_id: string }>()
  check('the review log is tagged with its user', logOwner?.user_id === 'a')

  // ---- MCP
  const savedByMcp = await mcp('mcp-b', 'save_card', card('丁'))
  check('B saves a card through MCP', savedByMcp.status === 200 && savedByMcp.text.includes('丁'), savedByMcp.text.slice(0, 80))
  check("B's MCP card is B's", (await cardIds(B)).length === 2 && (await cardIds(A)).length === 1 && (await cardIds(OWNER)).length === 2)
  const mcpA = await mcp('mcp-a', 'list_cards', {})
  check("A's MCP list has only A's cards", mcpA.text.includes('甲') && !mcpA.text.includes('乙') && !mcpA.text.includes('丁') && !mcpA.text.includes('丙'))
  const mcpO = await mcp(OWNER_MCP, 'list_cards', {})
  check("owner's MCP list has only the owner's cards", mcpO.text.includes('丙') && !mcpO.text.includes('乙') && !mcpO.text.includes('丁'))
  check('MCP search does not cross accounts', (await mcp('mcp-a', 'list_cards', { query: '乙' })).text === 'No cards found.')

  // ---- Practice drills (seeded directly: making one in the app needs OpenAI)
  const scenario = { title: 'A の練習', situation: 's', userRole: 'u', partnerRole: 'p', goal: 'g', partner: { ja: 'こんにちは', zh: '你好' } }
  const reply = { verdict: 'unnatural', natural: 'よろしくお願いします', explanation: '說明', partner: { ja: 'はい', zh: '好' }, wrapUp: null }
  await db
    .prepare('INSERT INTO practice_sessions (id, user_id, kind, theme, scenario, done, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)')
    .bind('drill-a', 'a', 'work', 't', JSON.stringify(scenario), now)
    .run()
  await db
    .prepare('INSERT INTO practice_turns (id, session_id, idx, text, reply, created_at) VALUES (?, ?, 1, ?, ?, ?)')
    .bind('turn-a', 'drill-a', 'よろしく', JSON.stringify(reply), now)
    .run()
  check('A reads their drill', (await json(A, '/practice/drill-a')).turns?.length === 1)
  check("B cannot read A's drill", (await status(B, '/practice/drill-a')) === 404)
  check("B's drill list is empty", (await json(B, '/practice')).items.length === 0)
  check("owner's drill list is empty", (await json(OWNER, '/practice')).items.length === 0)
  check("A's drill list has it", (await json(A, '/practice')).items.length === 1)
  // With a key present the request gets past the key check, so 404 is the ownership check.
  check("B cannot reply in A's drill", (await status(B, '/practice/drill-a/turns', { body: { text: 'はい' }, key: 'sk-test' })) === 404)
  check("B cannot save A's correction as a card", (await status(B, '/practice/turns/turn-a/card', { method: 'POST', key: 'sk-test' })) === 404)
  check("owner cannot save A's correction as a card", (await status(OWNER, '/practice/turns/turn-a/card', { method: 'POST' })) === 404)
  const turns = await db.prepare('SELECT count(*) AS n FROM practice_turns').first<{ n: number }>()
  check("A's drill has no new turn", turns?.n === 1)

  // ---- Reading passages
  const passage = {
    title: 'A の文章',
    topic: '測試',
    category: '工作・會議',
    sentences: [{ speaker: null, tokens: [{ text: '重複', reading: 'ちょうふく' }, { text: 'です。', reading: '' }], zh: '重複。' }],
    words: [{ surface: '重複', lemma: '重複', reading: 'ちょうふく', zh: '重複', en: 'duplication', note: '', example: { ja: '重複する', reading: 'ちょうふくする', zh: '重複' } }],
  }
  const addPassage = (id: string, user: string) =>
    db
      .prepare('INSERT INTO passages (id, user_id, kind, topic, draft, created_at, read_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(id, user, 'news', passage.topic, JSON.stringify(passage), now, now)
      .run()
  await addPassage('passage-a', 'a')
  await addPassage('passage-b', 'b')
  check('A reads their passage', (await json(A, '/reading/passage-a')).title === passage.title)
  check("B cannot read A's passage", (await status(B, '/reading/passage-a')) === 404)
  check("B's passage list has only B's", (await json(B, '/reading?status=all')).items.map((p: { id: string }) => p.id).join() === 'passage-b')
  check("owner's passage list is empty", (await json(OWNER, '/reading?status=all')).items.length === 0)
  check('passage counts are per account', (await json(B, '/reading/counts')).read === 1 && (await json(OWNER, '/reading/counts')).read === 0)
  check("B cannot change A's passage", (await status(B, '/reading/passage-a', { method: 'PATCH', body: { archived: true } })) === 404)
  check("B cannot save cards from A's passage", (await status(B, '/reading/passage-a/cards', { body: { words: [0] } })) === 404)
  const archived = await json<{ ids: string[] }>(B, '/reading/archive-read', { method: 'POST' })
  check('B archiving all read passages archives only B’s', archived.ids.join() === 'passage-b')
  check("A's passage is still not archived", (await json(A, '/reading/passage-a')).archivedAt === null)
  // The same word saved by B must not make A's passage show it as saved.
  await status(B, '/reading/passage-b/cards', { body: { words: [0] } })
  check("B's reading card does not mark A's word as saved", (await json(A, '/reading/passage-a')).saved.length === 0)

  // ---- What friends cannot use
  check('prepared drills are owner-only', (await status(A, '/practice/prepared', { body: {} })) === 403)
  check('prepared passages are owner-only', (await status(A, '/reading/prepared', { body: {} })) === 403)
  const noKey = await api(A, '/ask', { body: { mode: 'lookup', text: '甲' } })
  check('a friend without their own OpenAI key gets a clear 403', noKey.status === 403 && ((await noKey.json()) as { error: string }).error.includes('OpenAI API key'))
  check('a friend without a key cannot start a drill', (await status(A, '/practice', { body: {} })) === 403)
  check('a friend without a key cannot make a passage', (await status(A, '/reading', { body: {} })) === 403)

  // ---- Nothing leaked into the wrong account along the way
  const perUser = await db.prepare('SELECT user_id, count(*) AS n FROM cards GROUP BY user_id ORDER BY user_id').all<{ user_id: string; n: number }>()
  check(
    'card rows per account: a=1, b=3, owner=2',
    perUser.results.map((r) => `${r.user_id}=${r.n}`).join(' ') === 'a=1 b=3 owner=2',
    perUser.results.map((r) => `${r.user_id}=${r.n}`).join(' '),
  )
} finally {
  await mf.dispose()
}

if (failed) {
  console.error(`\n${failed} isolation check(s) failed`)
  process.exit(1)
}
console.log('\nAccounts are isolated.')
