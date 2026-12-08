import { and, eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import type { Context, MiddlewareHandler } from 'hono'
import { OWNER_ID, users } from '../db/schema'

export type User = { id: string; name: string; role: 'owner' | 'friend'; profile: string | null }

// What every query and AI call gets: the bindings plus the signed-in user.
// OPENAI_API_KEY is the server's key for the owner and the friend's own key (or '') for a friend.
export type AppEnv = Env & { user: User }
export type HonoEnv = { Bindings: Env; Variables: { app: AppEnv } }

const OWNER: User = { id: OWNER_ID, name: 'owner', role: 'owner', profile: null }

// A friend sends their own OpenAI API key in this header; it is used for that request and never stored or logged.
export const OPENAI_KEY_HEADER = 'X-OpenAI-Key'

export async function sha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// Compares two hashes without stopping at the first different character.
function sameHash(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

// The user a token belongs to. `kind` picks the API bearer token or the MCP path token.
// The owner's token is the APP_TOKEN / MCP_TOKEN secret; a friend's is looked up by its hash.
export async function authenticate(env: Env, token: string, kind: 'api' | 'mcp'): Promise<User | null> {
  if (!token) return null
  const hash = await sha256(token)
  const ownerToken = kind === 'api' ? env.APP_TOKEN : env.MCP_TOKEN
  if (ownerToken && sameHash(hash, await sha256(ownerToken))) return OWNER
  const column = kind === 'api' ? users.tokenHash : users.mcpTokenHash
  const row = await drizzle(env.DB)
    .select({ id: users.id, name: users.name, role: users.role, profile: users.profile })
    .from(users)
    .where(and(eq(column, hash), eq(users.disabled, false)))
    .get()
  return row ?? null
}

export const appEnv = (env: Env, user: User, openaiKey = ''): AppEnv => ({
  ...env,
  user,
  OPENAI_API_KEY: user.role === 'owner' ? env.OPENAI_API_KEY : openaiKey,
})

type Limiter = { limit: (o: { key: string }) => Promise<{ success: boolean }> }
// The rate-limit bindings are optional, so the Worker also runs where they are not configured.
type Limits = { API_LIMIT?: Limiter; AUTH_LIMIT?: Limiter }

const allowed = async (limiter: Limiter | undefined, key: string) => !limiter || (await limiter.limit({ key })).success

const TOO_MANY = '請求太頻繁，請稍等一分鐘再試'

// Wrong tokens are limited by IP address; returns false once that address has sent too many.
export async function failedAuthAllowed(c: Context<HonoEnv>): Promise<boolean> {
  return allowed((c.env as Limits).AUTH_LIMIT, c.req.header('CF-Connecting-IP') ?? 'unknown')
}

export async function userAllowed(env: Env, user: User): Promise<boolean> {
  return allowed((env as Limits).API_LIMIT, user.id)
}

// Bearer token → user. Sets c.var.app for the routes.
export const requireUser: MiddlewareHandler<HonoEnv> = async (c, next) => {
  const token = /^Bearer +(.+)$/i.exec(c.req.header('Authorization') ?? '')?.[1]?.trim() ?? ''
  const user = await authenticate(c.env, token, 'api')
  if (!user) {
    if (!(await failedAuthAllowed(c))) return c.json({ error: TOO_MANY }, 429)
    return c.json({ error: 'Unauthorized' }, 401)
  }
  if (!(await userAllowed(c.env, user))) return c.json({ error: TOO_MANY }, 429)
  c.set('app', appEnv(c.env, user, c.req.header(OPENAI_KEY_HEADER)?.trim()))
  await next()
}

// The reply for an AI route that has no key to call OpenAI with, or null when there is one.
export function missingAiKey(c: Context<HonoEnv>) {
  const app = c.var.app
  if (app.OPENAI_API_KEY) return null
  return app.user.role === 'owner'
    ? c.json({ error: 'OPENAI_API_KEY not set' }, 501)
    : c.json({ error: 'AI 功能需要你自己的 OpenAI API key，請到右上角 ☰ → 設定 貼上' }, 403)
}

// Prepared daily content (/jp-daily) is the owner's only.
export const ownerOnly = (c: Context<HonoEnv>) =>
  c.var.app.user.role === 'owner' ? null : c.json({ error: '這個功能只開放給站主' }, 403)
