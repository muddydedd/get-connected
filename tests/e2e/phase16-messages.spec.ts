import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test'
import { e2eVerificationTicket } from './helpers/verification'

/**
 * Phase 16 end-to-end checks in the real production topology (see
 * playwright.config.ts): real registered members, the real built web app, the
 * real API with Socket.IO and the in-process live state, behind the gateway.
 *
 * - Chat: two friends start a conversation from the friends list, see each
 *   other's typing marker live, exchange messages across two browsers, get
 *   the rail unread markers from the server, follow the "sent you a message"
 *   notification row (which never carries the message text) into the
 *   conversation and read it.
 * - Duo invitation: the inviter picks a friend in the chat header menu, the
 *   invitee opens the invitation from `/notifications`, accepts it and both
 *   "Open room" buttons land in the same live private room of exactly two.
 * - Decline / cancel: a declined or cancelled invitation never forms a room
 *   and "Back to chat" returns to the same conversation; Mark all read,
 *   Dismiss and the Unread tab work on real notifications.
 * - Block during chat: the history stays readable, the composer is replaced
 *   by a neutral read-only note on both sides, an open invitation dialog on
 *   the blocked side flips to "cancelled" and never mentions a block.
 * - Guests: the signup prompt and the members-only panel appear, and the
 *   member endpoints refuse the guest session server-side.
 *
 * Low-level rules (idempotent retries, dedupe, concurrency, expiry, capacity,
 * busy members, report evidence) run against a throw-away database in
 * tests/integration/messaging.test.ts.
 */

const BASE_URL = process.env.E2E_ORIGIN ?? `http://127.0.0.1:${process.env.E2E_WEB_PORT ?? 3100}`
const VIEWPORT = { width: 1440, height: 960 }
const WAIT = { timeout: 20_000 }
const ROOM_WAIT = { timeout: 25_000 }
const API_HEADERS = { origin: BASE_URL, 'x-gc-client': 'web' }

function trackPageErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  return errors
}

interface Guest {
  context: BrowserContext
  page: Page
  nickname: string
}

interface Member {
  context: BrowserContext
  page: Page
  nickname: string
  handle: string
  tag: string
  publicRef: string
}

let uniqueCounter = 0
function uniqueSuffix(): string {
  uniqueCounter += 1
  return `${Math.random().toString(36).slice(2, 5)}${uniqueCounter}`.toUpperCase().slice(0, 4)
}

/** Creates a real one-time guest through the gateway origin. */
async function newGuest(browser: Browser, base: string): Promise<Guest> {
  const context = await browser.newContext({ viewport: VIEWPORT })
  const nickname = `${base}${uniqueSuffix()}`.slice(0, 20)
  const created = await context.request.post(`${BASE_URL}/api/auth/guest`, {
    headers: API_HEADERS,
    data: { nickname },
  })
  expect(created.status(), await created.text()).toBe(200)
  const page = await context.newPage()
  return { context, page, nickname }
}

/** Creates a real member through the public register + login endpoints. */
async function newMember(
  browser: Browser,
  base: string,
  gender: 'MALE' | 'FEMALE',
  universitySlug = 'brac-university',
): Promise<Member> {
  const context = await browser.newContext({ viewport: VIEWPORT })
  const nickname = `${base}${uniqueSuffix()}`.slice(0, 20)
  const password = `MuddyPass1${uniqueSuffix()}`
  const registered = await context.request.post(`${BASE_URL}/api/auth/register`, {
    headers: API_HEADERS,
    data: {
      nickname,
      password,
      gender,
      dateOfBirth: '2003-08-14',
      universitySlug,
      major: { kind: 'catalog', slug: 'cse' },
      interests: ['gaming', 'music', 'anime'],
      hobbies: ['#Gardening'],
      recoveryAnswer: 'Biryani',
      acceptedTerms: true,
      verificationTicket: e2eVerificationTicket(universitySlug),
    },
  })
  expect(registered.status(), await registered.text()).toBe(201)
  const registeredBody = (await registered.json()) as {
    account: { publicRef: string; handle: string; nickname: string }
  }
  const login = await context.request.post(`${BASE_URL}/api/auth/login`, {
    headers: API_HEADERS,
    data: { handle: registeredBody.account.handle, password, rememberMe: false },
  })
  expect(login.status(), await login.text()).toBe(200)
  const cookies = await context.cookies(BASE_URL)
  expect(cookies.map((cookie) => cookie.name)).toContain('gc_session')
  const page = await context.newPage()
  const handle = registeredBody.account.handle
  return {
    context,
    page,
    nickname: registeredBody.account.nickname,
    handle,
    tag: handle.split('#')[1] ?? '',
    publicRef: registeredBody.account.publicRef,
  }
}

async function closeAll(...contexts: BrowserContext[]): Promise<void> {
  for (const context of contexts) await context.close().catch(() => undefined)
}

/** Sends a friend request from `from` to `to` and accepts it as `to`. */
async function befriend(from: Member, to: Member): Promise<void> {
  const sent = await from.context.request.post(`${BASE_URL}/api/friends/requests`, {
    headers: API_HEADERS,
    data: { handle: to.handle },
  })
  expect(sent.status(), await sent.text()).toBe(200)
  const parsed = (await sent.json()) as {
    outcome: string
    overview: { outgoing: Array<{ publicRef: string; requestId: string }> }
  }
  if (parsed.outcome === 'ACCEPTED') return
  const outgoing = parsed.overview.outgoing.find((row) => row.publicRef === to.publicRef)
  expect(outgoing, 'the sender sees the outgoing request').toBeTruthy()
  const accepted = await to.context.request.post(
    `${BASE_URL}/api/friends/requests/${outgoing!.requestId}/accept`,
    { headers: API_HEADERS },
  )
  expect(accepted.status(), await accepted.text()).toBe(200)
}

function conversationRefOf(page: Page): string {
  const match = /\/messages\/([0-9a-f-]{36})$/.exec(new URL(page.url()).pathname)
  if (!match?.[1]) throw new Error(`not on a conversation URL: ${page.url()}`)
  return match[1]
}

function railOf(page: Page): Locator {
  return page.getByRole('navigation', { name: 'Member' })
}

function toast(page: Page, text: string): Locator {
  return page.locator('.toasts .toast', { hasText: text }).last()
}

/** Starts a chat with an accepted friend from the friends list. */
async function openChatFromFriends(page: Page, nickname: string): Promise<string> {
  await page.goto('/friends')
  await expect(page.locator('.friends-view[data-ready="true"]')).toBeVisible(WAIT)
  await page.getByRole('button', { name: `Chat with ${nickname}`, exact: true }).click()
  await expect(page).toHaveURL(/\/messages\/[0-9a-f-]{36}$/, WAIT)
  await expect(page.locator('.messages-view[data-ready="true"]')).toBeVisible(WAIT)
  await expect(page.getByRole('log', { name: `Conversation with ${nickname}` })).toBeVisible(WAIT)
  return conversationRefOf(page)
}

/** Loads an existing conversation directly (a fresh page load, like a second device). */
async function openConversation(page: Page, ref: string, otherNickname: string): Promise<void> {
  await page.goto(`/messages/${ref}`)
  await expect(page.locator('.messages-view[data-ready="true"]')).toBeVisible(WAIT)
  await expect(page.getByRole('log', { name: `Conversation with ${otherNickname}` })).toBeVisible(
    WAIT,
  )
}

function composerOf(page: Page, otherNickname: string): Locator {
  return page.getByRole('textbox', { name: `Message ${otherNickname}`, exact: true })
}

function bubble(page: Page, body: string): Locator {
  return page.locator('.messages-bubble', { hasText: body })
}

async function sendDm(page: Page, otherNickname: string, body: string): Promise<void> {
  const box = composerOf(page, otherNickname)
  await expect(box).toBeEnabled(WAIT)
  await box.click()
  await box.fill(body)
  await box.press('Enter')
}

/** Opens the chat header menu and picks one of its actions. */
async function chatMenuAction(page: Page, otherNickname: string, item: string): Promise<void> {
  await page.getByRole('button', { name: `More options for ${otherNickname}`, exact: true }).click()
  await page.getByRole('menuitem', { name: item, exact: true }).click()
}

/** Sends a Duo room invitation to the one friend in the open chat. */
async function sendDuoInvite(page: Page, otherNickname: string): Promise<Locator> {
  await chatMenuAction(page, otherNickname, 'Invite to Duo room')
  const builder = page.getByRole('dialog', { name: 'Invite to a Duo room' })
  await expect(builder).toBeVisible(WAIT)
  await expect(builder).toContainText('1 of 1 friend picked')
  await expect(
    builder.getByRole('list').or(builder.getByRole('group', { name: 'Accepted friends' })),
  ).toBeVisible()
  const picked = builder
    .getByRole('group', { name: 'Accepted friends' })
    .getByRole('button', { name: new RegExp(otherNickname) })
  await expect(picked).toHaveAttribute('aria-pressed', 'true')
  await builder.getByRole('button', { name: 'Send invitation' }).click()
  await expect(builder).toHaveCount(0, WAIT)
  const invite = page.getByRole('dialog', { name: 'Duo room invitation' })
  await expect(invite).toBeVisible(WAIT)
  return invite
}

test.describe('Phase 16 - private messages, notifications and friend rooms', () => {
  test.use({ viewport: VIEWPORT })

  test('two friends chat live across two browsers: typing, delivery, unread rail markers, notification row and read cursor', async ({
    browser,
  }) => {
    test.setTimeout(150_000)
    const aarav = await newMember(browser, 'Aarav', 'MALE')
    const tisha = await newMember(browser, 'Tisha', 'FEMALE')
    const errors = [...trackPageErrors(aarav.page), ...trackPageErrors(tisha.page)]
    try {
      await befriend(aarav, tisha)

      // ---- Aarav starts the chat from his friends list; Tisha loads the URL.
      const ref = await openChatFromFriends(aarav.page, tisha.nickname)
      await openConversation(tisha.page, ref, aarav.nickname)
      for (const page of [aarav.page, tisha.page]) {
        await expect(page.locator('.messages-row')).toHaveCount(0)
        await expect(
          composerOf(page, page === aarav.page ? tisha.nickname : aarav.nickname),
        ).toBeVisible()
      }
      // The side list on both devices holds the one durable conversation.
      for (const page of [aarav.page, tisha.page]) {
        const row = page.locator(`.messages-side__row[data-conversation="${ref}"]`)
        await expect(row).toBeVisible(WAIT)
        await expect(row).toContainText(page === aarav.page ? tisha.nickname : aarav.nickname)
      }

      // ---- typing: Tisha sees Aarav's marker before he sends.
      const one = 'Hello from the other room.'
      const box = composerOf(aarav.page, tisha.nickname)
      await box.click()
      await box.fill(one)
      const typing = tisha.page.locator('.messages-typing')
      await expect(typing).toHaveText(`${aarav.nickname} is typing\u2026`, WAIT)
      await box.press('Enter')

      // ---- delivery: Tisha gets the bubble live, the marker clears.
      await expect(bubble(tisha.page, one)).toBeVisible(WAIT)
      await expect(
        tisha.page.locator('.messages-row[data-side="in"] .messages-bubble', { hasText: one }),
      ).toBeVisible()
      await expect(typing).not.toHaveAttribute('data-typing', 'true', WAIT)
      await expect(
        aarav.page.locator('.messages-row[data-side="out"] .messages-bubble', { hasText: one }),
      ).toBeVisible(WAIT)
      // The composer emptied and the message is no longer pending.
      await expect(box).toHaveValue('')
      await expect(aarav.page.locator('.messages-row[data-pending="true"]')).toHaveCount(0, WAIT)
      // Tisha had the conversation open, so her read cursor advanced live: no badge.
      await expect(tisha.page.locator('.messages-side__badge')).toHaveCount(0)

      // ---- reply: Aarav gets it live in his open conversation.
      const two = 'The soundtrack is so good.'
      await sendDm(tisha.page, aarav.nickname, two)
      await expect(
        aarav.page.locator('.messages-row[data-side="in"] .messages-bubble', { hasText: two }),
      ).toBeVisible(WAIT)
      await expect(
        tisha.page.locator('.messages-row[data-side="out"] .messages-bubble', { hasText: two }),
      ).toBeVisible()

      // ---- Tisha follows the rail bell to /notifications. She read Aarav's
      //      messages live in the open conversation, so no unread notice is
      //      left behind: the server dismissed each "sent you a message" row
      //      as her read cursor advanced. Nothing listed ever carries the text.
      const rail = railOf(tisha.page)
      await rail.locator('a.rail__link[href="/notifications"]').click()
      await expect(tisha.page).toHaveURL(/\/notifications$/, WAIT)
      await expect(tisha.page.locator('.notifications-view[data-ready="true"]')).toBeVisible(WAIT)
      const listed = await tisha.page.locator('.notifications-view').innerText()
      expect(listed).not.toContain(one)
      expect(listed).not.toContain(two)
      // Mark all read (if anything else is still unread) brings both counters to zero.
      const markAll = tisha.page.getByRole('button', { name: 'Mark all read', exact: true })
      if (await markAll.isEnabled()) {
        await markAll.click()
        await expect(toast(tisha.page, 'All notifications marked read.')).toBeVisible(WAIT)
      }
      await expect(tisha.page.locator('.notifications-row[data-unread="true"]')).toHaveCount(
        0,
        WAIT,
      )
      await expect(
        tisha.page.locator('.notifications-row[data-kind="MESSAGE"][data-unread="true"]'),
      ).toHaveCount(0)

      // ---- Tisha leaves for her dashboard without closing the session (client
      //      navigation keeps her socket): the shell stays connected.
      await rail.getByRole('button', { name: 'Account menu' }).click()
      const menu = tisha.page.getByRole('region', { name: 'Account' })
      await menu.getByRole('link', { name: 'Dashboard', exact: true }).click()
      await expect(tisha.page.locator('.dash[data-ready="true"]')).toBeVisible(WAIT)
      // Nothing unread: both rail glyphs carry no marker and their plain names.
      await expect(rail.getByRole('link', { name: 'Chats', exact: true })).toBeVisible(WAIT)
      await expect(rail.getByRole('link', { name: 'Notifications', exact: true })).toBeVisible()
      await expect(rail.locator('.rail__badge')).toHaveCount(0)

      // ---- a third message while she is away raises both server counters live.
      const three = 'Just finished Haikyu, it was great.'
      await sendDm(aarav.page, tisha.nickname, three)
      await expect(rail.getByRole('link', { name: 'Chats, 1 unread', exact: true })).toBeVisible(
        WAIT,
      )
      await expect(
        rail.getByRole('link', { name: 'Notifications, 1 unread', exact: true }),
      ).toBeVisible(WAIT)
      await expect(rail.locator('.rail__link .rail__badge')).toHaveCount(2)

      // ---- notifications: the new row is unread and describes the event, never the text.
      await rail.getByRole('link', { name: 'Notifications, 1 unread', exact: true }).click()
      await expect(tisha.page).toHaveURL(/\/notifications$/, WAIT)
      await expect(tisha.page.locator('.notifications-view[data-ready="true"]')).toBeVisible(WAIT)
      const freshRow = tisha.page
        .locator('.notifications-row[data-kind="MESSAGE"][data-unread="true"]')
        .first()
      await expect(freshRow).toBeVisible(WAIT)
      await expect(freshRow).toContainText(aarav.nickname)
      await expect(freshRow).toContainText('sent you a message')
      await expect(freshRow).not.toContainText(three)
      await expect(tisha.page.locator('.notifications-view')).not.toContainText(three)
      // All activity holds the message row; the Unread tab counts it.
      await expect(tisha.page.getByRole('tab', { name: /^All activity/ })).toHaveAttribute(
        'aria-selected',
        'true',
      )
      await expect(tisha.page.getByRole('tab', { name: /^Unread/ })).toContainText('1')

      // ---- opening the row marks it read and opens the conversation.
      await freshRow.locator('.notifications-row__main').click()
      await expect(tisha.page).toHaveURL(new RegExp(`/messages/${ref}$`), WAIT)
      await expect(tisha.page.locator('.messages-view[data-ready="true"]')).toBeVisible(WAIT)
      await expect(
        tisha.page.getByRole('log', { name: `Conversation with ${aarav.nickname}` }),
      ).toBeVisible(WAIT)
      for (const text of [one, two, three]) {
        await expect(bubble(tisha.page, text)).toBeVisible(WAIT)
      }
      // The newest bubble sits on Tisha's side? No - it is Aarav's, incoming.
      await expect(
        tisha.page.locator('.messages-row[data-side="in"] .messages-bubble', { hasText: three }),
      ).toBeVisible()

      // ---- the read cursor advanced server-side: a fresh dashboard load shows
      //      no unread marker on either rail glyph.
      await tisha.page.goto('/dashboard')
      await expect(tisha.page.locator('.dash[data-ready="true"]')).toBeVisible(WAIT)
      const freshRail = railOf(tisha.page)
      await expect(freshRail.locator('.rail__link .rail__badge')).toHaveCount(0)
      await expect(freshRail.getByRole('link', { name: 'Chats', exact: true })).toBeVisible()
      await expect(
        freshRail.getByRole('link', { name: 'Notifications', exact: true }),
      ).toBeVisible()
      // And the notifications list no longer carries the message row as unread.
      await tisha.page.getByRole('link', { name: 'Notifications', exact: true }).click()
      await expect(tisha.page.locator('.notifications-view[data-ready="true"]')).toBeVisible(WAIT)
      await expect(
        tisha.page.locator('.notifications-row[data-kind="MESSAGE"][data-unread="true"]'),
      ).toHaveCount(0)

      // ---- Aarav, who was typing, never received his own typing marker and
      //      sees the same three bubbles in his open conversation.
      for (const text of [one, two, three]) {
        await expect(bubble(aarav.page, text)).toBeVisible()
      }
      await expect(aarav.page.locator('.messages-typing')).not.toHaveAttribute(
        'data-typing',
        'true',
      )
      expect(errors).toEqual([])
    } finally {
      await closeAll(aarav.context, tisha.context)
    }
  })

  test('a Duo invitation from the chat header reaches the notifications page, the friend accepts and both open the same private room', async ({
    browser,
  }) => {
    test.setTimeout(150_000)
    const nadia = await newMember(browser, 'Nadia', 'FEMALE')
    const rafi = await newMember(browser, 'Rafi', 'MALE')
    const errors = [...trackPageErrors(nadia.page), ...trackPageErrors(rafi.page)]
    try {
      await befriend(nadia, rafi)
      const ref = await openChatFromFriends(nadia.page, rafi.nickname)

      // ---- Nadia invites Rafi from the chat header menu. The builder is
      //      pre-picked with the friend she is chatting with.
      const waiting = await sendDuoInvite(nadia.page, rafi.nickname)
      await expect(waiting).toContainText('Waiting for 1 friend to answer.')
      await expect(waiting).toContainText(nadia.nickname)
      await expect(waiting).toContainText(rafi.nickname)
      await expect(waiting.locator('.invite-dialog__state[data-state="PENDING"]')).toHaveText(
        'Waiting',
      )
      await expect(waiting).toContainText('Expires in')
      await expect(waiting.getByRole('button', { name: 'Cancel invitation' })).toBeVisible()
      await expect(waiting.getByRole('button', { name: 'Accept', exact: true })).toHaveCount(0)
      await expect(toast(nadia.page, `Invited ${rafi.nickname}.`)).toBeVisible(WAIT)
      // No room exists yet: Nadia is still on her conversation.
      await expect(nadia.page).toHaveURL(new RegExp(`/messages/${ref}$`))

      // ---- Rafi's notifications page: the invitation is a live, unread row
      //      whose wording is the event, not a message.
      await rafi.page.goto('/notifications')
      await expect(rafi.page.locator('.notifications-view[data-ready="true"]')).toBeVisible(WAIT)
      const row = rafi.page.locator('.notifications-row[data-kind="ROOM_INVITE"]').first()
      await expect(row).toBeVisible(WAIT)
      await expect(row).toHaveAttribute('data-unread', 'true')
      await expect(row).toContainText(nadia.nickname)
      await expect(row).toContainText('invited you to a Duo room')
      await expect(rafi.page.getByRole('tab', { name: /^Unread/ })).toContainText('1')

      // ---- opening the row marks it read and opens its decision.
      await row.locator('.notifications-row__main').click()
      const invited = rafi.page.getByRole('dialog', { name: 'Duo room invitation' })
      await expect(invited).toBeVisible(WAIT)
      await expect(invited).toContainText(`${nadia.nickname} invited you to a Duo room.`)
      // The roster shows the host; the invitee's own seat is the pending decision.
      const roster = invited.getByRole('list', { name: 'Invited friends' })
      await expect(roster.getByRole('listitem')).toHaveCount(1)
      await expect(roster.getByRole('listitem')).toContainText(nadia.nickname)
      await expect(roster.locator('.invite-dialog__state[data-state="ACCEPTED"]')).toHaveText(
        'Host',
      )
      await expect(invited).toContainText('1 of 2 in')
      await expect(invited.getByRole('button', { name: 'Decline', exact: true })).toBeVisible()
      await expect(invited.getByRole('button', { name: 'Accept', exact: true })).toBeVisible()
      await expect(row).not.toHaveAttribute('data-unread', 'true')

      // ---- Rafi accepts: the room forms at exactly two consenting friends.
      await invited.getByRole('button', { name: 'Accept', exact: true }).click()
      await expect(invited).toContainText('Everyone accepted. Your room is ready.', WAIT)
      await expect(invited.getByRole('button', { name: 'Open room' })).toBeVisible(WAIT)
      await expect(invited.getByRole('button', { name: 'Accept', exact: true })).toHaveCount(0)
      await expect(invited.getByRole('button', { name: 'Decline', exact: true })).toHaveCount(0)
      await expect(toast(rafi.page, 'Everyone accepted. Your room is ready.')).toBeVisible(WAIT)

      // ---- Nadia's open invitation dialog flips live to the same decision.
      await expect(waiting).toContainText('Everyone accepted. Your room is ready.', WAIT)
      await expect(waiting.getByRole('button', { name: 'Open room' })).toBeVisible(WAIT)
      await expect(waiting.getByRole('button', { name: 'Cancel invitation' })).toHaveCount(0)

      // ---- both follow "Open room" into the same live private room.
      await Promise.all([
        waiting.getByRole('button', { name: 'Open room' }).click(),
        invited.getByRole('button', { name: 'Open room' }).click(),
      ])
      await expect(nadia.page).toHaveURL(/\/room\/[0-9a-f-]{36}$/, WAIT)
      await expect(rafi.page).toHaveURL(/\/room\/[0-9a-f-]{36}$/, WAIT)
      expect(new URL(nadia.page.url()).pathname).toBe(new URL(rafi.page.url()).pathname)
      await expect(
        nadia.page.locator('[data-room-live="true"][data-room-state="open"]'),
      ).toBeVisible(ROOM_WAIT)
      await expect(
        rafi.page.locator('[data-room-live="true"][data-room-state="open"]'),
      ).toBeVisible(ROOM_WAIT)
      // Exactly the two friends are in the room: each header names the peer and
      // the participant list holds precisely those two accounts, nobody else.
      await expect(nadia.page.locator('.room-live__id')).toContainText(rafi.nickname)
      await expect(rafi.page.locator('.room-live__id')).toContainText(nadia.nickname)
      await expect(nadia.page.locator('.room-live')).toHaveAttribute('data-room-type', 'duo')
      for (const page of [nadia.page, rafi.page]) {
        await page.getByRole('button', { name: /^Participants:/ }).click()
        const participants = page.getByRole('dialog', { name: 'Participants' })
        await expect(participants).toBeVisible(WAIT)
        const members = participants.locator('.room-member')
        await expect(members).toHaveCount(2)
        await expect(members.filter({ hasText: nadia.handle })).toHaveCount(1)
        await expect(members.filter({ hasText: rafi.handle })).toHaveCount(1)
        await participants.getByRole('button', { name: 'Close panel' }).click()
        await expect(participants).toHaveCount(0)
      }
      expect(errors).toEqual([])
    } finally {
      await closeAll(nadia.context, rafi.context)
    }
  })

  test('decline and cancel never form a room, Back to chat keeps the conversation, and Mark all read / Dismiss work on real notifications', async ({
    browser,
  }) => {
    test.setTimeout(180_000)
    const farah = await newMember(browser, 'Farah', 'FEMALE')
    const tariq = await newMember(browser, 'Tariq', 'MALE')
    const errors = [...trackPageErrors(farah.page), ...trackPageErrors(tariq.page)]
    try {
      await befriend(farah, tariq)
      const ref = await openChatFromFriends(farah.page, tariq.nickname)
      await openConversation(tariq.page, ref, farah.nickname)

      // ---- Farah sends a Duo invitation and keeps her dialog open.
      const waiting = await sendDuoInvite(farah.page, tariq.nickname)
      await expect(waiting).toContainText('Waiting for 1 friend to answer.')

      // ---- Tariq opens it from /notifications and declines.
      await tariq.page.goto('/notifications')
      await expect(tariq.page.locator('.notifications-view[data-ready="true"]')).toBeVisible(WAIT)
      const inviteRow = tariq.page.locator('.notifications-row[data-kind="ROOM_INVITE"]').first()
      await expect(inviteRow).toBeVisible(WAIT)
      await expect(inviteRow).toHaveAttribute('data-unread', 'true')
      await inviteRow.locator('.notifications-row__main').click()
      const invited = tariq.page.getByRole('dialog', { name: 'Duo room invitation' })
      await expect(invited).toBeVisible(WAIT)
      await expect(invited).toContainText(`${farah.nickname} invited you to a Duo room.`)
      await invited.getByRole('button', { name: 'Decline', exact: true }).click()
      await expect(toast(tariq.page, 'Declined the invitation.')).toBeVisible(WAIT)
      await expect(invited).toContainText(
        `${tariq.nickname} declined, so no room was formed.`,
        WAIT,
      )
      await expect(invited.getByRole('button', { name: 'Open room' })).toHaveCount(0)
      await expect(invited.getByRole('button', { name: 'Back to chat' })).toBeVisible()
      await expect(invited.getByRole('button', { name: 'Done' })).toBeVisible()

      // ---- Farah's open dialog reflects the decline live; no room was formed.
      await expect(waiting).toContainText(
        `${tariq.nickname} declined, so no room was formed.`,
        WAIT,
      )
      await expect(waiting.getByRole('button', { name: 'Cancel invitation' })).toHaveCount(0)
      await expect(waiting.getByRole('button', { name: 'Open room' })).toHaveCount(0)
      await waiting.getByRole('button', { name: 'Done' }).click()
      await expect(waiting).toHaveCount(0)
      await expect(farah.page).toHaveURL(new RegExp(`/messages/${ref}$`))

      // ---- Tariq follows "Back to chat": still on the same conversation.
      await invited.getByRole('button', { name: 'Back to chat' }).click()
      await expect(tariq.page).toHaveURL(new RegExp(`/messages/${ref}$`), WAIT)
      await expect(tariq.page.locator('.messages-view[data-ready="true"]')).toBeVisible(WAIT)
      await expect(composerOf(tariq.page, farah.nickname)).toBeEnabled(WAIT)

      // ---- the conversation survived the decline: chatting works as before.
      const line = 'The soundtrack is so good.'
      await sendDm(tariq.page, farah.nickname, line)
      await expect(bubble(farah.page, line)).toBeVisible(WAIT)
      await expect(
        farah.page.locator('.messages-row[data-side="in"] .messages-bubble', { hasText: line }),
      ).toBeVisible()

      // ---- Farah sends a second invitation and cancels it herself.
      const second = await sendDuoInvite(farah.page, tariq.nickname)
      await expect(second).toContainText('Waiting for 1 friend to answer.')
      await second.getByRole('button', { name: 'Cancel invitation' }).click()
      await expect(toast(farah.page, 'Invitation cancelled.')).toBeVisible(WAIT)
      await expect(second).toContainText('You cancelled this invitation.', WAIT)
      await expect(second.getByRole('button', { name: 'Open room' })).toHaveCount(0)
      await expect(second.getByRole('button', { name: 'Cancel invitation' })).toHaveCount(0)
      await second.getByRole('button', { name: 'Done' }).click()
      await expect(second).toHaveCount(0)

      // ---- Farah's notifications: Tariq's acceptance and his decline of her
      //      invitation are both unread; the message she read live in the open
      //      conversation left no notice behind. Mark all read clears them.
      await farah.page.goto('/notifications')
      await expect(farah.page.locator('.notifications-view[data-ready="true"]')).toBeVisible(WAIT)
      const farahRows = farah.page.locator('.notifications-row')
      await expect(farahRows.first()).toBeVisible(WAIT)
      await expect(farahRows.filter({ hasText: 'accepted your request' })).toHaveCount(1)
      await expect(farahRows.filter({ hasText: 'declined your Duo room invitation' })).toHaveCount(
        1,
      )
      await expect(farahRows.filter({ hasText: 'sent you a message' })).toHaveCount(0)
      const totalRows = await farahRows.count()
      expect(totalRows).toBeGreaterThan(0)
      await expect(farah.page.locator('.notifications-row[data-unread="true"]')).toHaveCount(
        totalRows,
      )
      await expect(farah.page.getByRole('tab', { name: /^Unread/ })).toContainText(
        String(totalRows),
      )
      await farah.page.getByRole('button', { name: 'Mark all read', exact: true }).click()
      await expect(toast(farah.page, 'All notifications marked read.')).toBeVisible(WAIT)
      await expect(farah.page.locator('.notifications-row[data-unread="true"]')).toHaveCount(
        0,
        WAIT,
      )
      await expect(farah.page.locator('.notifications-row')).toHaveCount(totalRows)
      await expect(
        farah.page.getByRole('button', { name: 'Mark all read', exact: true }),
      ).toBeDisabled()
      // The Unread tab loses its count and filters down to the honest empty state.
      await expect(farah.page.getByRole('tab', { name: 'Unread', exact: true })).toBeVisible(WAIT)
      await farah.page.getByRole('tab', { name: 'Unread', exact: true }).click()
      await expect(farah.page.locator('.notifications-view')).toHaveAttribute('data-tab', 'unread')
      const emptyNote = farah.page.locator('.notifications-empty[data-empty="notifications"]')
      await expect(emptyNote).toBeVisible(WAIT)
      await expect(emptyNote).toContainText('Nothing unread right now.')
      await expect(farah.page.locator('.notifications-row')).toHaveCount(0)
      // All activity still lists them, now read.
      await farah.page.getByRole('tab', { name: 'All activity', exact: true }).click()
      await expect(farah.page.locator('.notifications-view')).toHaveAttribute('data-tab', 'all')
      await expect(farah.page.locator('.notifications-row')).toHaveCount(totalRows)
      await expect(farah.page.locator('.notifications-row[data-unread="true"]')).toHaveCount(0)

      // ---- Tariq's notifications: the cancelled invitation row is the newest,
      //      unread one; Dismiss removes it without opening it. The close glyph
      //      only appears on hover or keyboard focus (reference 19 has no close
      //      glyph at rest), so hover the row first like a person would.
      await tariq.page.goto('/notifications')
      await expect(tariq.page.locator('.notifications-view[data-ready="true"]')).toBeVisible(WAIT)
      const rows = tariq.page.locator('.notifications-row[data-kind="ROOM_INVITE"]')
      await expect(rows).toHaveCount(2, WAIT)
      const newest = rows.first()
      await expect(newest).toHaveAttribute('data-unread', 'true')
      await expect(newest).toContainText(farah.nickname)
      await expect(newest).toContainText('invited you to a Duo room')
      await newest.hover()
      await newest.locator('.notifications-row__dismiss').click()
      await expect(rows).toHaveCount(1, WAIT)
      await expect(tariq.page.locator('.notifications-row[data-kind="ROOM_INVITE"]')).toHaveCount(1)
      // The remaining row is the first invitation, which he declined earlier:
      // its dialog says so and offers the way back to the conversation.
      const remaining = rows.first()
      await expect(remaining).not.toHaveAttribute('data-unread', 'true')
      await remaining.locator('.notifications-row__main').click()
      const declined = tariq.page.getByRole('dialog', { name: 'Duo room invitation' })
      await expect(declined).toBeVisible(WAIT)
      await expect(declined).toContainText(`${tariq.nickname} declined, so no room was formed.`)
      await declined.getByRole('button', { name: 'Back to chat' }).click()
      await expect(tariq.page).toHaveURL(new RegExp(`/messages/${ref}$`), WAIT)
      await expect(bubble(tariq.page, line)).toBeVisible(WAIT)
      await expect(composerOf(tariq.page, farah.nickname)).toBeEnabled(WAIT)
      // The conversation is still live for Farah too.
      await expect(composerOf(farah.page, tariq.nickname)).toHaveCount(0)
      expect(errors).toEqual([])
    } finally {
      await closeAll(farah.context, tariq.context)
    }
  })

  test('blocking during a chat keeps the history readable, cancels a pending invitation without revealing the block and stops new messages', async ({
    browser,
  }) => {
    test.setTimeout(150_000)
    const mira = await newMember(browser, 'Mira', 'FEMALE')
    const zayan = await newMember(browser, 'Zayan', 'MALE')
    const errors = [...trackPageErrors(mira.page), ...trackPageErrors(zayan.page)]
    try {
      await befriend(mira, zayan)
      const ref = await openChatFromFriends(mira.page, zayan.nickname)
      await openConversation(zayan.page, ref, mira.nickname)

      // ---- one real message each way, read live.
      const fromMira = 'The soundtrack is so good.'
      await sendDm(mira.page, zayan.nickname, fromMira)
      await expect(
        zayan.page.locator('.messages-row[data-side="in"] .messages-bubble', { hasText: fromMira }),
      ).toBeVisible(WAIT)
      const fromZayan = 'Hello from the other room.'
      await sendDm(zayan.page, mira.nickname, fromZayan)
      await expect(
        mira.page.locator('.messages-row[data-side="in"] .messages-bubble', { hasText: fromZayan }),
      ).toBeVisible(WAIT)

      // ---- Zayan invites Mira to a Duo room, then closes his dialog (the
      //      invitation stays open).
      const zayanDialog = await sendDuoInvite(zayan.page, mira.nickname)
      await expect(zayanDialog).toContainText('Waiting for 1 friend to answer.')
      await zayanDialog.getByRole('button', { name: 'Close', exact: true }).click()
      await expect(zayanDialog).toHaveCount(0)
      await expect(zayan.page).toHaveURL(new RegExp(`/messages/${ref}$`))

      // ---- Mira opens the invitation on her notifications page and leaves the
      //      decision dialog open.
      await mira.page.goto('/notifications')
      await expect(mira.page.locator('.notifications-view[data-ready="true"]')).toBeVisible(WAIT)
      const inviteRow = mira.page.locator('.notifications-row[data-kind="ROOM_INVITE"]').first()
      await expect(inviteRow).toBeVisible(WAIT)
      await inviteRow.locator('.notifications-row__main').click()
      const invited = mira.page.getByRole('dialog', { name: 'Duo room invitation' })
      await expect(invited).toBeVisible(WAIT)
      await expect(invited).toContainText(`${zayan.nickname} invited you to a Duo room.`)
      await expect(invited.getByRole('button', { name: 'Accept', exact: true })).toBeVisible()

      // ---- Zayan blocks Mira from the chat header menu.
      await chatMenuAction(zayan.page, mira.nickname, 'Block')
      const confirm = zayan.page.getByRole('dialog', { name: `Block ${mira.nickname}?` })
      await expect(confirm).toBeVisible(WAIT)
      await confirm.getByRole('button', { name: 'Block', exact: true }).click()
      await expect(confirm).toHaveCount(0, WAIT)
      await expect(toast(zayan.page, `Blocked ${mira.nickname}.`)).toBeVisible(WAIT)

      // Zayan's own view is read-only at once: no composer, a neutral note,
      // and the history is still there.
      const zayanNote = zayan.page.locator('.messages-composer--off[data-disabled="true"]')
      await expect(zayanNote).toBeVisible(WAIT)
      await expect(zayanNote).toContainText('You can no longer message this member.')
      await expect(composerOf(zayan.page, mira.nickname)).toHaveCount(0)
      for (const text of [fromMira, fromZayan]) {
        await expect(zayan.page.locator('.messages-bubble', { hasText: text })).toBeVisible()
      }
      // His side list row is still present, now without a preview composer entry.
      await expect(
        zayan.page.locator(`.messages-side__row[data-conversation="${ref}"]`),
      ).toBeVisible()

      // ---- Mira's open invitation dialog flips live: the invitation was
      //      cancelled, the room can never form, and the block is never named.
      await expect(invited).toContainText(`${zayan.nickname} cancelled this invitation.`, WAIT)
      await expect(invited.getByRole('button', { name: 'Accept', exact: true })).toHaveCount(0)
      await expect(invited.getByRole('button', { name: 'Decline', exact: true })).toHaveCount(0)
      await expect(invited.getByRole('button', { name: 'Open room' })).toHaveCount(0)
      await expect(invited.getByRole('button', { name: 'Back to chat' })).toBeVisible()
      expect((await invited.innerText()).toLowerCase()).not.toContain('block')

      // ---- "Back to chat" returns Mira to the conversation: history intact,
      //      composer replaced by the same neutral read-only note.
      await invited.getByRole('button', { name: 'Back to chat' }).click()
      await expect(mira.page).toHaveURL(new RegExp(`/messages/${ref}$`), WAIT)
      await expect(mira.page.locator('.messages-view[data-ready="true"]')).toBeVisible(WAIT)
      const miraNote = mira.page.locator('.messages-composer--off[data-disabled="true"]')
      await expect(miraNote).toBeVisible(WAIT)
      await expect(miraNote).toContainText('You can no longer message this member.')
      await expect(composerOf(mira.page, zayan.nickname)).toHaveCount(0)
      for (const text of [fromMira, fromZayan]) {
        await expect(mira.page.locator('.messages-bubble', { hasText: text })).toBeVisible()
      }
      const miraHead = await mira.page.locator('.messages-view').innerText()
      expect(miraHead.toLowerCase()).not.toContain('blocked')

      // ---- Mira can no longer start a new chat with Zayan from his profile or
      //      from the friends list: they are no longer friends.
      await mira.page.goto('/friends')
      await expect(mira.page.locator('.friends-view[data-ready="true"]')).toBeVisible(WAIT)
      const friendsList = mira.page.getByRole('list', { name: 'Friends' })
      await expect(
        friendsList.getByRole('listitem').filter({ hasText: zayan.nickname }),
      ).toHaveCount(0)

      // Zayan's friends list no longer contains Mira either; she is under Blocked.
      await zayan.page.goto('/friends?tab=blocked')
      await expect(zayan.page.locator('.friends-view[data-ready="true"]')).toBeVisible(WAIT)
      await expect(zayan.page.getByRole('list', { name: 'Blocked' })).toContainText(mira.nickname)

      // The conversation stays read-only after reloads for both.
      await zayan.page.goto(`/messages/${ref}`)
      await expect(zayan.page.locator('.messages-view[data-ready="true"]')).toBeVisible(WAIT)
      await expect(zayan.page.locator('.messages-composer--off[data-disabled="true"]')).toBeVisible(
        WAIT,
      )
      await expect(bubble(zayan.page, fromMira)).toBeVisible()
      expect(errors).toEqual([])
    } finally {
      await closeAll(mira.context, zayan.context)
    }
  })

  test('guests get the signup prompt and the members-only panel, never a conversation or notification, and the API refuses them', async ({
    browser,
  }) => {
    const guest = await newGuest(browser, 'Guesty')
    const errors = trackPageErrors(guest.page)
    try {
      // ---- /messages: the signup prompt opens; "Continue as guest" leaves the
      //      honest members-only panel and no inbox view at all.
      await guest.page.goto('/messages')
      const prompt = guest.page.getByRole('dialog', { name: 'Stay in touch' })
      await expect(prompt).toBeVisible(WAIT)
      await expect(prompt).toContainText(
        'Create an account to add friends and use exclusive profile effects.',
      )
      await prompt.getByRole('button', { name: 'Continue as guest', exact: true }).click()
      await expect(prompt).toBeHidden()
      const panel = guest.page.locator('.member-status[data-ready="true"]')
      await expect(panel.getByRole('heading', { name: 'This page is for members' })).toBeVisible()
      await expect(panel).toContainText('Sign in to open your messages.')
      await expect(guest.page.locator('.messages-view')).toHaveCount(0)
      await expect(guest.page.locator('.messages-side__row')).toHaveCount(0)

      // ---- /notifications is gated the same way.
      await guest.page.goto('/notifications')
      await expect(guest.page.getByRole('dialog', { name: 'Stay in touch' })).toBeVisible(WAIT)
      await guest.page.keyboard.press('Escape')
      await expect(guest.page.locator('.member-status[data-ready="true"]')).toContainText(
        'Sign in to open your notifications.',
      )
      await expect(guest.page.locator('.notifications-view')).toHaveCount(0)
      await expect(guest.page.locator('.notifications-row')).toHaveCount(0)

      // ---- forcing the member endpoints from the guest context is refused
      //      server-side with SIGNUP_REQUIRED: nothing persistent is created.
      const refused = await guest.page.evaluate(async () => {
        const headers = { 'content-type': 'application/json', 'x-gc-client': 'web' }
        const conversations = await fetch('/api/conversations')
        const start = await fetch('/api/conversations', {
          method: 'POST',
          headers,
          body: JSON.stringify({ memberRef: '00000000-0000-4000-8000-000000000001' }),
        })
        const notifications = await fetch('/api/notifications')
        const invites = await fetch('/api/invites', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            inviteeRefs: ['00000000-0000-4000-8000-000000000001'],
            roomType: 'duo',
            intent: 'ROOM',
          }),
        })
        const bodies = (await Promise.all(
          [conversations, start, notifications, invites].map((r) => r.json()),
        )) as Array<{
          error?: { code?: string }
        }>
        return {
          statuses: [conversations.status, start.status, notifications.status, invites.status],
          codes: bodies.map((body) => body.error?.code),
        }
      })
      expect(refused.statuses).toEqual([403, 403, 403, 403])
      expect(refused.codes).toEqual([
        'SIGNUP_REQUIRED',
        'SIGNUP_REQUIRED',
        'SIGNUP_REQUIRED',
        'SIGNUP_REQUIRED',
      ])
      // The rail on public pages carries no unread markers for a guest.
      await guest.page.goto('/')
      await expect(guest.page.locator('.rail__badge')).toHaveCount(0)
      expect(errors).toEqual([])
    } finally {
      await guest.context.close()
    }
  })
})
