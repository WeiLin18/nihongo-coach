// Invited accounts: add, list, disable, enable.
//
//   npm run user:add -- <name> [--profile "JLPT N3, designer in Osaka"]
//   npm run user:list
//   npm run user:disable -- <name>
//   node scripts/users.ts enable <name>
//
// Runs against the local dev database. Add --demo for the demo database (npm run demo),
// or --remote for production. The tokens are printed once; only their SHA-256 hashes are stored.
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'

process.on('uncaughtException', (err) => {
  console.error(err.message)
  process.exit(1)
})

const DB = 'nihongo-coach'
const args = process.argv.slice(2)
const flag = (name: string) => {
  const i = args.indexOf(name)
  if (i === -1) return false
  args.splice(i, 1)
  return true
}
const option = (name: string) => {
  const i = args.indexOf(name)
  if (i === -1) return undefined
  const [, value] = args.splice(i, 2)
  if (value === undefined) throw new Error(`${name} needs a value`)
  return value
}

const remote = flag('--remote')
const demo = flag('--demo')
const profile = option('--profile')
const [command, name] = args

const target = remote ? ['--remote'] : demo ? ['--local', '--persist-to', '.wrangler/demo'] : ['--local']
const where = remote ? 'production' : demo ? 'the demo database' : 'the local dev database'

const quote = (s: string) => `'${s.replaceAll("'", "''")}'`
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
const newToken = () => `nc_${randomBytes(32).toString('base64url')}`

function sql<T = Record<string, unknown>>(statement: string): T[] {
  const out = execFileSync('npx', ['wrangler', 'd1', 'execute', DB, ...target, '--json', '--command', statement], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  return JSON.parse(out.slice(out.indexOf('[')))[0].results
}

function needName(): string {
  if (!name || !/^[\w.-]{1,40}$/.test(name)) throw new Error('Give a name: letters, digits, "_", "-" or ".", at most 40.')
  if (name === 'owner') throw new Error('"owner" is the built-in account (APP_TOKEN / MCP_TOKEN).')
  return name
}

function setDisabled(disabled: boolean) {
  const n = needName()
  const changed = sql(`UPDATE users SET disabled = ${disabled ? 1 : 0} WHERE name = ${quote(n)} RETURNING id`)
  if (changed.length === 0) throw new Error(`No user named ${n} in ${where}.`)
  console.log(`${n} is ${disabled ? 'disabled: their tokens stop working at once. Their data is kept' : 'enabled again'} (${where}).`)
}

switch (command) {
  case 'add': {
    const n = needName()
    if (profile && profile.length > 300) throw new Error('--profile is at most 300 characters.')
    const token = newToken()
    const mcpToken = newToken()
    sql(
      `INSERT INTO users (id, name, token_hash, mcp_token_hash, role, profile, disabled, created_at) VALUES (${[
        quote(randomUUID()),
        quote(n),
        quote(sha256(token)),
        quote(sha256(mcpToken)),
        quote('friend'),
        profile ? quote(profile) : 'NULL',
        '0',
        quote(new Date().toISOString()),
      ].join(', ')})`,
    )
    console.log(`Added ${n} to ${where}. These tokens are shown only this once:

  App token (☰ → 設定 in the app):  ${token}
  MCP token (https://<host>/mcp/<token>):  ${mcpToken}

${n} also needs their own OpenAI API key for the AI features; they paste it in 設定 and it stays on their device.`)
    break
  }
  case 'list': {
    const rows = sql<{ name: string; role: string; disabled: number; created_at: string; profile: string | null; cards: number }>(
      `SELECT name, role, disabled, created_at, profile,
        (SELECT count(*) FROM cards WHERE cards.user_id = users.id) AS cards
       FROM users ORDER BY created_at`,
    )
    console.log(`Users in ${where} (the owner signs in with APP_TOKEN and is not listed):`)
    if (rows.length === 0) console.log('  none')
    for (const r of rows) {
      console.log(
        `  ${r.name}  ${r.role}  ${r.disabled ? 'disabled' : 'active'}  ${r.cards} cards  since ${r.created_at.slice(0, 10)}${r.profile ? `  — ${r.profile}` : ''}`,
      )
    }
    break
  }
  case 'disable':
    setDisabled(true)
    break
  case 'enable':
    setDisabled(false)
    break
  default:
    console.error('Usage: node scripts/users.ts <add|list|disable|enable> [name] [--profile "…"] [--demo | --remote]')
    process.exit(1)
}
