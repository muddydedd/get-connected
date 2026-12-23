import { Writable } from 'node:stream'
import { createInterface } from 'node:readline'
import {
  ADMIN_CODE_LENGTH,
  ADMIN_RECOVERY_CODE_COUNT,
  normalizeHandle,
  normalizeRecoveryCode,
} from '@getconnected/contracts'
import {
  authRepository,
  encryptTotpSecret,
  generateOwnerRecoveryCodes,
  generateTotpSecret,
  hashSecret,
  matchTotpStep,
  otpauthUri,
  ownerAdminRepository,
  verifySecret,
} from '@getconnected/db'

/**
 * Out-of-band owner provisioning library (Phase 20, P20.01).
 *
 * Used only by `tools/owner-cli.mjs` on the operator's machine with direct
 * database access. There is no HTTP route or public elevation path: the owner
 * is whoever this CLI last provisioned, and the database's unique
 * `owner_slot` guarantees at most one owner at a time.
 *
 * Commands:
 *   provision <handle#TAG>   make an existing active member the single owner
 *                            and enrol a fresh authenticator + recovery codes
 *   rotate <handle#TAG>      replace the current owner's authenticator + codes
 *   recover <handle#TAG>     re-enrol using the account password AND one
 *                            unused recovery code (lost authenticator)
 *   status                   show the owner account and MFA state (no secrets)
 */

export const OWNER_CLI_COMMANDS = ['provision', 'rotate', 'recover', 'status', 'help']

export class OwnerCliError extends Error {}

/** Parse argv (without node/script) into a command request. */
export function parseOwnerCliArgs(argv) {
  const [rawCommand = 'help', ...rest] = argv
  const command = rawCommand.toLowerCase()
  if (!OWNER_CLI_COMMANDS.includes(command)) {
    return {
      ok: false,
      error: `Unknown command "${rawCommand}". Use one of: ${OWNER_CLI_COMMANDS.join(', ')}.`,
    }
  }
  if (command === 'help' || command === 'status') {
    if (rest.length > 0) return { ok: false, error: `"${command}" takes no arguments.` }
    return { ok: true, command }
  }
  if (rest.length !== 1 || !rest[0] || rest[0].startsWith('-')) {
    return { ok: false, error: `Usage: node tools/owner-cli.mjs ${command} <nickname#TAG>` }
  }
  return { ok: true, command, handle: rest[0] }
}

export function ownerCliHelp() {
  return [
    'getconnected owner CLI (out-of-band provisioning; no network access needed)',
    '',
    'Usage:',
    '  node tools/owner-cli.mjs provision <nickname#TAG>   Make an existing active member the single owner (replaces any previous owner)',
    '  node tools/owner-cli.mjs rotate <nickname#TAG>      Issue a new authenticator secret + recovery codes for the current owner',
    '  node tools/owner-cli.mjs recover <nickname#TAG>     Re-enrol the current owner with password + one unused recovery code',
    '  node tools/owner-cli.mjs status                     Show the owner account and MFA state (no secrets)',
    '',
    'Every enrolment asks for the account password, shows a new authenticator key ONCE,',
    'asks for a current 6-digit code to confirm, then prints 10 single-use recovery codes ONCE.',
    'Nothing is stored in plaintext: the TOTP secret is AES-256-GCM encrypted with APP_SECRET',
    'and recovery codes are stored as Argon2id hashes. See docs/OWNER-ADMIN.md.',
    '',
  ].join('\n')
}

/**
 * Line prompter. Visible prompts echo; hidden prompts (passwords) read with a
 * muted output so nothing is echoed on a TTY. Non-TTY stdin still works for
 * scripted use and tests.
 */
export function createPrompter({ input = process.stdin, output = process.stdout } = {}) {
  const terminal = Boolean(input.isTTY && output.isTTY)
  const muted = new Writable({
    write(_chunk, _encoding, callback) {
      callback()
    },
  })
  let active = null

  function ensure(mutedMode) {
    if (active && active.muted === mutedMode) return active.rl
    if (active) {
      active.rl.close()
      active = null
    }
    const rl = createInterface({
      input,
      output: mutedMode ? muted : output,
      terminal,
      crlfDelay: Infinity,
    })
    active = { rl, muted: mutedMode }
    return rl
  }

  function ask(question) {
    const rl = ensure(false)
    return new Promise((resolve, reject) => {
      rl.once('close', () =>
        reject(new OwnerCliError('Input ended before the prompt was answered.')),
      )
      rl.question(question, (answer) => resolve(answer))
    })
  }

  function askHidden(question) {
    if (!terminal) return ask(question)
    const rl = ensure(true)
    output.write(question)
    return new Promise((resolve, reject) => {
      rl.once('close', () =>
        reject(new OwnerCliError('Input ended before the prompt was answered.')),
      )
      rl.question('', (answer) => {
        output.write('\n')
        resolve(answer)
      })
    })
  }

  function close() {
    if (active) {
      active.rl.close()
      active = null
    }
  }

  return { ask, askHidden, close, terminal }
}

async function findActiveAccount(prisma, handle) {
  const parsed = normalizeHandle(handle)
  if (!parsed) throw new OwnerCliError('Use a complete account handle like nickname#TAG.')
  const account = await authRepository.findLoginAccountByTag(prisma, parsed.tag)
  if (!account || account.nicknameLookup !== parsed.lookup) {
    throw new OwnerCliError('Account ID or password is incorrect.')
  }
  return account
}

async function provePassword(account, password) {
  const ok = await verifySecret(account.passwordHash, password)
  if (!ok || account.status !== 'ACTIVE') {
    throw new OwnerCliError('Account ID or password is incorrect.')
  }
}

function safeError(error) {
  if (error instanceof OwnerCliError) return error.message
  return 'The owner operation failed. Check the database connection and try again.'
}

/**
 * Runs one CLI command. Returns `{ ok, code, ... }` and never throws for
 * expected failures; secrets are only written to `output` at one-time display.
 */
export async function runOwnerCli(argv, options) {
  const { prisma, env, output = process.stdout } = options
  const now = options.now ?? (() => new Date())
  const prompter = options.prompter ?? createPrompter({ output })
  const ownsPrompter = !options.prompter
  const write = (line = '') => output.write(`${line}\n`)

  const parsed = parseOwnerCliArgs(argv)
  if (!parsed.ok) {
    write(`error: ${parsed.error}`)
    return { ok: false, code: 2 }
  }
  if (parsed.command === 'help') {
    write(ownerCliHelp())
    return { ok: true, code: 0 }
  }

  try {
    if (!env?.APP_SECRET) {
      throw new OwnerCliError(
        'APP_SECRET is not configured; owner MFA cannot be encrypted or verified.',
      )
    }

    if (parsed.command === 'status') {
      const owner = await prisma.user.findFirst({
        where: { role: 'OWNER' },
        select: {
          id: true,
          publicRef: true,
          nickname: true,
          tag: true,
          status: true,
          ownerCredential: {
            select: { enrolledAt: true, rotatedAt: true, totpLastUsedStep: true },
          },
        },
      })
      if (!owner) {
        write('No owner is provisioned yet. Run: node tools/owner-cli.mjs provision <nickname#TAG>')
        return { ok: true, code: 0, owner: null }
      }
      const recoveryRemaining = await ownerAdminRepository.countUnusedOwnerRecoveryCodes(
        prisma,
        owner.id,
      )
      const activeAdminSessions = await prisma.adminSession.count({
        where: { userId: owner.id, revokedAt: null, expiresAt: { gt: now() } },
      })
      const handle = `${owner.nickname}#${owner.tag}`
      write(`Owner: ${handle} (${owner.status})`)
      write(`MFA: ${owner.ownerCredential ? 'enrolled' : 'NOT ENROLLED'}`)
      if (owner.ownerCredential) {
        write(`  enrolled at: ${owner.ownerCredential.enrolledAt.toISOString()}`)
        if (owner.ownerCredential.rotatedAt) {
          write(`  last rotated: ${owner.ownerCredential.rotatedAt.toISOString()}`)
        }
        write(
          `  authenticator used: ${owner.ownerCredential.totpLastUsedStep === null ? 'no' : 'yes'}`,
        )
      }
      write(`Unused recovery codes: ${recoveryRemaining} of ${ADMIN_RECOVERY_CODE_COUNT}`)
      write(`Active admin sessions: ${activeAdminSessions}`)
      return {
        ok: true,
        code: 0,
        owner: {
          handle,
          status: owner.status,
          enrolled: Boolean(owner.ownerCredential),
          recoveryRemaining,
          activeAdminSessions,
        },
      }
    }

    // provision | rotate | recover
    const account = await findActiveAccount(prisma, parsed.handle)
    if (parsed.command === 'rotate' && account.role !== 'OWNER') {
      throw new OwnerCliError(
        'That account is not the current owner. Use "provision" to assign the owner.',
      )
    }
    if (parsed.command === 'recover' && account.role !== 'OWNER') {
      throw new OwnerCliError('That account is not the current owner.')
    }
    const password = await prompter.askHidden('Account password: ')
    await provePassword(account, password)

    if (parsed.command === 'recover') {
      const entered = normalizeRecoveryCode(await prompter.ask('One unused recovery code: '))
      const codes = await ownerAdminRepository.listUnusedOwnerRecoveryCodes(prisma, account.id)
      let matched = null
      for (const candidate of codes) {
        if (await verifySecret(candidate.codeHash, entered)) {
          matched = candidate
          break
        }
      }
      if (!matched) throw new OwnerCliError('That recovery code is not valid or was already used.')
      const consumed = await ownerAdminRepository.consumeOwnerRecoveryCode(prisma, {
        id: matched.id,
        userId: account.id,
        at: now(),
      })
      if (!consumed) throw new OwnerCliError('That recovery code is not valid or was already used.')
      write('Recovery code accepted. Enrolling a new authenticator.')
    }

    const secret = generateTotpSecret()
    const handle = `${account.nickname}#${account.tag}`
    const uri = otpauthUri(secret, handle)
    write('')
    write(
      'Add this key to your authenticator app now. It is shown ONCE and cannot be retrieved later:',
    )
    write(`  Account: ${handle}`)
    write(`  Secret:  ${secret}`)
    write(`  URI:     ${uri}`)
    write('')
    const code = (
      await prompter.ask(`Enter the ${ADMIN_CODE_LENGTH}-digit code from the authenticator: `)
    ).trim()
    if (matchTotpStep(secret, code, now().getTime()) === null) {
      throw new OwnerCliError(
        'That code did not match the new authenticator key. Nothing was changed.',
      )
    }

    const recoveryCodes = generateOwnerRecoveryCodes()
    const recoveryCodeHashes = await Promise.all(
      recoveryCodes.map((recoveryCode) => hashSecret(normalizeRecoveryCode(recoveryCode))),
    )
    const secretCiphertext = encryptTotpSecret(secret, env.APP_SECRET)
    const mode = parsed.command === 'provision' ? 'provision' : 'rotate'
    const result = await ownerAdminRepository.provisionOwnerAccount(prisma, {
      userId: account.id,
      secretCiphertext,
      recoveryCodeHashes,
      at: now(),
      mode,
    })

    write('')
    write(
      parsed.command === 'provision'
        ? `Owner provisioned: ${handle}`
        : parsed.command === 'rotate'
          ? `Owner authenticator rotated: ${handle}`
          : `Owner recovered and re-enrolled: ${handle}`,
    )
    write('All member sessions and owner console sessions were signed out.')
    write('')
    write('Recovery codes (each works ONCE; store them offline now, they will not be shown again):')
    for (const recoveryCode of recoveryCodes) write(`  ${recoveryCode}`)
    write('')
    write(
      'Next: open /admin/login and sign in with your account ID, password and authenticator code.',
    )
    return {
      ok: true,
      code: 0,
      owner: { handle, userId: result.userId, publicRef: result.publicRef },
      recoveryCodes,
    }
  } catch (error) {
    if (
      !(error instanceof OwnerCliError) &&
      !(error && typeof error === 'object' && 'kind' in error)
    ) {
      // Unexpected: never echo stack traces or secrets; the message may name the DB.
      write(`error: owner operation failed (${error instanceof Error ? error.name : 'unknown'}).`)
      return { ok: false, code: 1 }
    }
    write(`error: ${safeError(error)}`)
    return { ok: false, code: 1 }
  } finally {
    if (ownsPrompter) prompter.close()
  }
}
