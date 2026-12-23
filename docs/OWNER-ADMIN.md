# Owner administration runbook (Phase 20)

getconnected has exactly **one owner**. The owner is created out of band with a
local CLI that talks directly to the database; there is no public route,
sign-up option, role editor or invite path that can create or promote an
owner. The database enforces the single slot with a unique `owner_slot` column
plus the `users_owner_slot_check` constraint (`role = 'OWNER'` iff
`owner_slot IS TRUE`).

The owner console lives at `/admin/login` and is protected by a **separate**
short-lived session:

- `gc_admin` — `HttpOnly`, `SameSite=Strict`, `Path=/`, 30-minute cookie backed
  by an `admin_sessions` row (hashed token, expiry, revocation). It is not a
  member session and never grants access to member-only pages or sockets.
- Login requires **account ID + password + authenticator code** (TOTP) or a
  single-use recovery code.
- High-impact actions (revealing masked personal fields, suspension, timed or
  permanent ban, lifting a penalty, restoring an account, resolving an appeal,
  confirmed deletion) require a fresh authenticator/recovery code within the
  last 5 minutes, or a code supplied with that action.
- The ordinary member login, password reset, recovery verification and
  recovery-code regeneration flows all **refuse the owner account**.

## Prerequisites

1. PostgreSQL is running (for the local database: `node tools/local-pg.mjs start`).
2. The repository `.env` has `DATABASE_URL` and `APP_SECRET`. `APP_SECRET`
   encrypts the TOTP secret at rest (AES-256-GCM, key derived from
   `APP_SECRET`). Changing or losing `APP_SECRET` invalidates the stored
   authenticator secret; the owner must then run `recover` or `rotate` with a
   recovery code from the same machine.
3. The future owner already has an ordinary, active member account. Create it
   through the normal sign-up page (`/signup`) with the real person's details;
   the CLI never creates accounts or chooses passwords.

> Never paste a password, authenticator secret, recovery code or `.env` value
> into chat, tickets, screenshots, shell history or logs. The CLI prompts for
> secrets without echoing them and never prints `APP_SECRET` or `DATABASE_URL`.

## 1. Enrol the owner (first time)

```powershell
node tools/owner-cli.mjs provision "Nickname#TAG"
```

The CLI will:

1. Ask for the account password (hidden). Wrong credentials and non-active
   accounts fail with a generic message.
2. Generate a fresh 160-bit TOTP secret and print it **once** as an
   `otpauth://totp/getconnected:Nickname#TAG?...` URI plus the base32 secret.
   Add it to an authenticator app (Google Authenticator, Microsoft
   Authenticator, 1Password, Aegis, …) on the owner's device.
3. Ask for the current 6-digit code to confirm enrolment; a wrong code aborts
   without changing anything.
4. In one transaction: demote any previous owner (signed out everywhere, old
   MFA material deleted), promote this account, store the AES-256-GCM encrypted
   TOTP secret, store Argon2id hashes of **10 single-use recovery codes**, and
   revoke every existing member session and admin session of the account.
5. Print the 10 recovery codes **once**. Write them down or store them in a
   password manager offline. They cannot be retrieved later.

Then open `/admin/login`, enter the account ID (`Nickname#TAG`), password and
the 6-digit authenticator code.

## 2. Rotate the authenticator (scheduled or suspected leak)

```powershell
node tools/owner-cli.mjs rotate "Nickname#TAG"
```

Same interactive flow as enrolment, for the **current** owner only. It issues
a new authenticator secret and 10 new recovery codes, invalidates all old
codes and signs out every member and admin session. Use it when a device is
replaced or when the secret or recovery codes may have been exposed.

## 3. Recover a lost authenticator

If the owner still has the account password and at least one unused recovery
code:

```powershell
node tools/owner-cli.mjs recover "Nickname#TAG"
```

The CLI asks for the account password, one unused owner recovery code (it is
consumed immediately) and then runs the normal enrolment flow (new secret,
confirmation code, new recovery codes, all sessions revoked). The old
authenticator is no longer valid afterwards.

If **both** the authenticator and all recovery codes are lost, the operator
with server access re-runs `provision "Nickname#TAG"` on the same account.
That is the break-glass path: it requires the account password and database
access, replaces all MFA material, and is recorded in the append-only audit
log (`admin.owner.provision`). Treat that audit entry as a security event.

## 4. Check state

```powershell
node tools/owner-cli.mjs status
```

Prints the owner handle and status, whether MFA is enrolled, enrolment and
rotation times, whether the authenticator has been used, how many recovery
codes remain and how many admin sessions are active. It never prints secrets.

## 5. Owner console operations

| Screen    | Route              | Purpose                                                                                                                                                                                                                     |
| --------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign in   | `/admin/login`     | Owner credentials + authenticator or recovery code                                                                                                                                                                          |
| Overview  | `/admin`           | Links to the four tools (no metrics here; metrics arrive in Phase 21)                                                                                                                                                       |
| Members   | `/admin/users`     | Search/filter/paginate the member directory, open a member drawer: facts, masked personal fields with audited reveal, moderation history, actions (warn, suspend, timed/permanent ban, lift, restore, note) and audit trail |
| Reports   | `/admin/reports`   | Status tabs, search, authorize evidence, transition status, owner notes, issue actions                                                                                                                                      |
| Feedback  | `/admin/feedback`  | Inbox/reviewed/archived tabs with category, rating and text filters; mark reviewed, archive                                                                                                                                 |
| Penalties | `/admin/penalties` | Active sanctions with countdowns, appeals tab, history; lift a penalty with a reason, grant or deny an appeal with a resolution note                                                                                        |

Notes for operators:

- **Owner account protection.** No action targets the owner account
  (`409 OWNER_PROTECTED`), and no endpoint changes roles. A second owner cannot
  be created through the API or the database (`owner_slot` unique).
- **Confirmation codes.** When the console asks for an authenticator/recovery
  code for a high-impact action, the same code cannot be replayed: each TOTP
  step is accepted once, and recovery codes are single-use.
- **Immediate enforcement.** Suspensions and bans revoke the member's sessions
  and end their live sockets, matchmaking queue entries, room seats and game
  state at once. Timed sanctions restore the account automatically on the
  server clock when they expire; lifting or granting an appeal restores it
  immediately when no other active owner sanction remains.
- **Confirmed deletion** (Phase 22, P22.01). The owner can permanently delete a
  member from the user detail dialog. The action needs a fresh second factor
  (TOTP or an unused recovery code), a reason, and works only while the
  environment reports `deletion.available: true`. One database transaction
  removes the account and everything that cascades with it (profile, settings,
  interests/hobbies, sessions, recovery codes, friendships, friend requests,
  blocks, direct conversations and their messages, invitations, notifications
  addressed to the member, match history, the member's own appeals, pending
  deletion requests) and keeps safety history without a link to the person:
  reports and evidence keep with `reporter_user_id`/`target_user_id` set to
  NULL, moderation events, penalties, settled game seats and feedback keep
  with NULL user links, and pending room invitations that only this member had
  not answered are cancelled. The member's live sockets receive
  `session:revoked` (`reason: 'deleted'`), the admin console is told to refresh
  users, and the response is `{ user: null, status: null, message: 'Account
permanently deleted.' }`. The owner account itself is protected
  (`409 OWNER_PROTECTED`). A refused request (missing or replayed second
  factor, empty or over-long reason) returns an error and writes nothing, so a
  member row is never left half-deleted; a successful deletion appends
  `admin.user.delete` with the owner as actor and the target reference inside
  the same transaction. The member's optional deletion note is not stored.
  The `CLEANUP_NOT_READY` code is retired (kept defined so older clients stay
  readable) and a member's own confirmed deletion now runs for real from
  Account settings (`POST /api/settings/account/delete`, see
  `docs/CONTRACTS.md` 27).
- **Audit.** Every sign-in, reveal, sanction, lift, appeal decision, report or
  feedback transition and every confirmed deletion (owner or self-service)
  appends an audit event (actor, action, target reference, reason, timestamp).
  Secrets, codes, passwords and evidence text are never written to audit rows.
- **Sign out** from the console (or simply wait 30 minutes) ends the admin
  session; live console sockets leave the notification room immediately.

## Troubleshooting

| Symptom                                                                     | Meaning / action                                                                                                                                         |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Account ID, password or authenticator code is incorrect."                  | Generic failure: wrong handle/password/code, code already used, or the account is not an active owner. Check the device clock, then use a recovery code. |
| "Too many owner sign-in attempts. Please wait a few minutes and try again." | 5 failed attempts lock that account ID for 15 minutes; an IP-level window also applies. Wait, then retry.                                                |
| "Confirm this action with a current authenticator code or recovery code."   | The 5-minute fresh-MFA window has lapsed; enter a code in the confirmation dialog.                                                                       |
| CLI says the code did not match                                             | The device clock is probably skewed. Fix time sync (TOTP allows ±30 s) and re-run; nothing was changed.                                                  |
| Locked out of `/admin/login` after changing `APP_SECRET`                    | Run `node tools/owner-cli.mjs recover` (needs a recovery code) or `rotate` on the server.                                                                |
