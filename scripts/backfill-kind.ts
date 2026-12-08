// Fills `cards.kind` (word | phrase) on cards saved before the column existed, with the same
// non-AI guess the server uses for cards saved without a kind (guessKind in shared/schema.ts).
// Prints what it would do; pass --apply to write. Rows written = cards with no kind yet.
//
//   node scripts/backfill-kind.ts --local [--persist-to .wrangler/demo] [--apply]
//   node scripts/backfill-kind.ts --remote [--apply]     # production: ask the owner first
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { guessKind, type CardDraft, type Mode } from '../shared/schema.ts'

const args = process.argv.slice(2)
const target = args.includes('--remote') ? '--remote' : args.includes('--local') ? '--local' : null
if (!target) throw new Error('Pass --local or --remote')
const persist = args.includes('--persist-to') ? ['--persist-to', args[args.indexOf('--persist-to') + 1]] : []
const apply = args.includes('--apply')

const d1 = (extra: string[]) =>
  execFileSync('npx', ['wrangler', 'd1', 'execute', 'nihongo-coach', target, ...persist, ...extra], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })

type Row = { id: string; mode: Mode; source: string | null; draft: string }
const [{ results }] = JSON.parse(
  d1(['--json', '--command', 'SELECT id, mode, source, draft FROM cards WHERE kind IS NULL']),
) as [{ results: Row[] }]

const ids = { word: [] as string[], phrase: [] as string[] }
for (const r of results) {
  const draft = JSON.parse(r.draft) as CardDraft
  ids[draft.kind ?? guessKind(r.mode, r.source, draft)].push(r.id)
}
console.log(`${results.length} cards without a kind: ${ids.word.length} word, ${ids.phrase.length} phrase`)
if (!results.length || !apply) {
  if (results.length) console.log('Dry run; pass --apply to write.')
  process.exit(0)
}

// IDs are UUIDs from crypto.randomUUID, so they are safe to inline.
const sql = (['word', 'phrase'] as const)
  .filter((k) => ids[k].length)
  .map((k) => `UPDATE cards SET kind = '${k}' WHERE kind IS NULL AND id IN (${ids[k].map((id) => `'${id}'`).join(',')});`)
  .join('\n')
const file = join(mkdtempSync(join(tmpdir(), 'backfill-kind-')), 'backfill.sql')
writeFileSync(file, sql)
d1(['--file', file])
console.log('Done.')
