/**
 * Owner provisioning helper for integration tests (Phase 20, P20.01).
 *
 * Drives the real out-of-band CLI library (`tools/owner-cli-lib.mjs`) with a
 * scripted prompter: the password and recovery-code answers are supplied by
 * the test, and the authenticator code is derived from the key the CLI prints
 * for that enrolment. Nothing here is a back door into the API: the only way
 * an owner session is created is `POST /api/admin/auth/login` with the
 * enrolled secret / recovery code.
 */
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { totpCode, type PrismaClient } from '@getconnected/db'
import { repoRoot } from './test-db.js'

interface OwnerCliResult {
  ok: boolean
  code: number
  owner?:
    | {
        handle: string
        status?: string
        enrolled?: boolean
        recoveryRemaining?: number
        activeAdminSessions?: number
      }
    | null
  recoveryCodes?: string[]
}

interface OwnerCliPrompter {
  ask(question: string): Promise<string>
  askHidden(question: string): Promise<string>
  close(): void
}

interface OwnerCliOptions {
  prisma: PrismaClient
  env: { APP_SECRET: string }
  output: { write(chunk: string): unknown }
  prompter: OwnerCliPrompter
  now?: () => Date
}

type RunOwnerCli = (argv: string[], options: OwnerCliOptions) => Promise<OwnerCliResult>

let cliModule: Promise<RunOwnerCli> | null = null

function loadOwnerCli(): Promise<RunOwnerCli> {
  cliModule ??= import(pathToFileURL(resolve(repoRoot, 'tools/owner-cli-lib.mjs')).href).then(
    (mod: { runOwnerCli: RunOwnerCli }) => mod.runOwnerCli,
  )
  return cliModule
}

export interface ScriptedOwnerCliInput {
  readonly prisma: PrismaClient
  readonly appSecret: string
  readonly argv: readonly string[]
  readonly password: string
  /** Answer for the "One unused recovery code" prompt (recover command). */
  readonly recoveryCode?: string
  /** Override the code typed at the authenticator prompt. */
  readonly code?: string | ((secret: string, nowMs: number) => string)
  readonly now?: () => Date
}

export interface ScriptedOwnerCliResult {
  readonly result: OwnerCliResult
  readonly output: string
  readonly secret: string | null
  readonly recoveryCodes: string[]
  readonly passwordPrompts: number
}

const SECRET_LINE = /Secret:\s+([A-Z2-7]+)/
const RECOVERY_LINE = /^ {2}([A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4})\s*$/gm

export async function runOwnerCliScripted(
  input: ScriptedOwnerCliInput,
): Promise<ScriptedOwnerCliResult> {
  const run = await loadOwnerCli()
  const now = input.now ?? (() => new Date())
  let output = ''
  let passwordPrompts = 0
  const prompter: OwnerCliPrompter = {
    async askHidden() {
      passwordPrompts += 1
      return input.password
    },
    async ask() {
      const match = SECRET_LINE.exec(output)
      // No key has been displayed yet: this is the recovery-code prompt.
      if (!match) return input.recoveryCode ?? ''
      const secret = match[1] ?? ''
      if (typeof input.code === 'function') return input.code(secret, now().getTime())
      if (typeof input.code === 'string') return input.code
      return totpCode(secret, now().getTime())
    },
    close() {
      // The scripted prompter owns no streams.
    },
  }
  const result = await run([...input.argv], {
    prisma: input.prisma,
    env: { APP_SECRET: input.appSecret },
    output: {
      write(chunk: string) {
        output += chunk
        return true
      },
    },
    prompter,
    now,
  })
  const secret = SECRET_LINE.exec(output)?.[1] ?? null
  const recoveryCodes =
    result.recoveryCodes ?? [...output.matchAll(RECOVERY_LINE)].map((match) => match[1] ?? '')
  return { result, output, secret, recoveryCodes, passwordPrompts }
}

export interface MemberFixture {
  readonly id: string
  readonly publicRef: string
  readonly handle: string
  readonly password: string
}

export interface EnrolledOwnerFixture {
  readonly userId: string
  readonly publicRef: string
  readonly handle: string
  readonly secret: string
  readonly recoveryCodes: string[]
}

/** Runs `owner-cli provision <handle>` for an existing member and asserts it worked. */
export async function provisionOwnerFixture(input: {
  prisma: PrismaClient
  appSecret: string
  member: MemberFixture
  now?: () => Date
}): Promise<EnrolledOwnerFixture> {
  const run = await runOwnerCliScripted({
    prisma: input.prisma,
    appSecret: input.appSecret,
    argv: ['provision', input.member.handle],
    password: input.member.password,
    ...(input.now ? { now: input.now } : {}),
  })
  if (!run.result.ok || !run.secret || run.recoveryCodes.length !== 10) {
    throw new Error(`owner provision failed:\n${run.output}`)
  }
  return {
    userId: input.member.id,
    publicRef: input.member.publicRef,
    handle: input.member.handle,
    secret: run.secret,
    recoveryCodes: run.recoveryCodes,
  }
}
