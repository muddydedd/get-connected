# Chess rules, clocks and edge cases

The authoritative Chess engine for Phase 19 is `apps/api/src/games/chess.ts`
over the pinned `chess.js@1.4.0` engine (BSD-2-Clause, server-side only; the
browser never bundles it and never decides a rule). Shared data shapes and
time-control presets live in `packages/contracts/src/chess.ts`; transport
schemas in `packages/contracts/src/games.ts`. The screen is
`/room/:id/chess` (design screen 12) and the in-room stage.

## 1. Seats and colours

- Chess is a **Duo-only** game. Seat 0 is White and moves first; seat 1 is
  Black. Seats follow room join order and are fixed for the whole game.
- Assignment is server-side and sealed: a client never names a seat or a
  colour. `legalActions` for a viewer only ever contains moves for that
  viewer's own colour, and `game:action` is always applied with the
  authenticated caller's seat.
- A Chess invitation in a Squad room is refused with `GAME_UNAVAILABLE` by the
  adapter registry (which never seats Chess there), by the service, and by
  `gameAllowedInRoom('CHESS', 'squad') === false` in the shared contract.
- Rematches keep the same seats (the same colours). When a game finishes the
  final snapshot is frozen and kept for the rematch vote.

## 2. Intentions

`game:action` carries one scalar intention (`{ type, ... }`):

| type           | fields                                                     | who may send it                               |
| -------------- | ---------------------------------------------------------- | --------------------------------------------- |
| `MOVE`         | `from`, `to`, optional `promotion` (`q` / `r` / `b` / `n`) | the seat whose turn it is                     |
| `OFFER_DRAW`   | —                                                          | either seat while the game is playing         |
| `ACCEPT_DRAW`  | —                                                          | the seat that did **not** make the open offer |
| `DECLINE_DRAW` | —                                                          | the seat that did **not** make the open offer |

`from` and `to` are squares `a1`-`h8`. The service validates, in order: room
membership, active game, game id, version, replayed action id, seat,
membership in `view.legalActions` and finally the adapter. A promotion move is
listed once per choice (`{type:'MOVE', from:'b7', to:'a8', promotion:'q'|'r'|'b'|'n'}`);
omitting `promotion` on a promoting pawn, naming `k`/`p`, or attaching
`promotion` to a move that does not promote is refused with `ILLEGAL_ACTION`.
Any other extra field is refused too. Refusals never change the board, the
version or the clocks.

## 3. Board state and why it is only a move list

The stored board is `{ variant:'chess', moves:[{from,to,promotion?}], clock,
drawOfferBy, finished }`. `chess.js` instances are not JSON-safe, so every
call **replays the accepted move list from the standard starting position**.
This is what preserves:

- the start position and the complete accepted history across reconnects,
  process restarts and separate API workers;
- threefold repetition, which depends on the whole position history and not
  only on the current FEN;
- castling rights and en-passant eligibility, which follow from the history.

The public snapshot (`chessSnapshotSchema`) carries `fen`, `turn`,
`turnSeat`, `check`, `phase`, the move list in SAN plus from/to/colour/piece/
capture/promotion/check/checkmate per ply, `lastMove`, `captured`, `clock`,
`drawOfferBy` and `finished`. `captured.w` lists White's lost pieces (taken by
Black) and `captured.b` lists Black's lost pieces (taken by White), each in
capture order. A corrupt stored move list never produces a board.

## 4. Rules

All ordinary chess rules are enforced by `chess.js`: legal move generation,
check and pins (a pinned piece may only move along the pin line; a pinned
knight cannot move), checkmate, stalemate, castling, en passant and
promotion. Server-side specifics:

- **Castling** is the king's move `e1 -> g1`, `e1 -> c1`, `e8 -> g8` or
  `e8 -> c8`; the rook moves with it. It requires the rook to be on its home
  square with rights intact, the squares between empty, and the king's start,
  path and destination (`e1/f1/g1` or `e1/d1/c1`) free of attack. The rook's
  path square `b1`/`b8` must be empty but **may** be attacked.
- **En passant** is offered only on the immediately following move. Any other
  accepted move lets the right lapse for good.
- **Promotion** offers exactly four choices — queen, rook, bishop, knight —
  and the chosen piece is recorded in the move list so replay and the FEN
  agree. Underpromotion is a normal, accepted move.
- **Check** is reported on the snapshot (`check`) and on each move
  (`moves[n].check`, `checkmate`). A move that leaves or puts the mover's own
  king in check is never legal, so the mover's own king is never in check when
  it is their turn to be shown a verdict.

## 5. Draws: automatic and by agreement

After every accepted move the engine evaluates endings in this **priority
order** and ends the game on the first that applies:

1. **Checkmate** — decisive. The side that is checkmate (the side to move) is
   the loser; the other seat wins with rank 1 and the loser rank 2.
2. **Stalemate** — draw, automatic.
3. **Insufficient material** — draw, automatic: king vs king, king + bishop vs
   king, king + knight vs king, and king + bishop vs king + bishop with both
   bishops on same-coloured squares. King + two knights vs king, bishops on
   opposite colours and any pawn or rook or queen are **not** insufficient
   (mate is possible); play continues.
4. **Threefold repetition** — draw, automatic, on the **third** occurrence of
   the same position (same side to move, same piece placement, same castling
   and en-passant rights). It is not a claim: the game ends the moment the
   third occurrence appears.
5. **Fifty-move rule** — draw, automatic, at **100 half-moves** (50 moves by
   each side) without a pawn move or capture. It is not a claim.
6. **Agreement** — draw when one seat offers and the other accepts.

There is deliberately **no manual "claim draw" command**: the two claim-style
draws are settled automatically by the engine, which removes any dispute over
whether a claim was made in time. Stalemate and insufficient material are
likewise automatic. A player who wants a draw in any other position offers
one; the opponent may accept or decline.

Draw offers:

- Either seat may offer at any time while the game is playing, including while
  it is the opponent's turn. Only one offer can be open; the offerer cannot
  offer again, accept or decline it.
- The opponent may `ACCEPT_DRAW` (game ends `agreement`, both seats `DRAW` with
  `rank: null`) or `DECLINE_DRAW` (the offer is cleared and play continues).
- Any accepted `MOVE` clears an open offer. Because the offerer cannot move
  before the opponent, this is how an offer lapses after a move.
- A draw offer never pauses the clocks. If the offerer's clock runs out before
  an answer, the game ends on **timeout**, not as a draw.
- A draw offer made before a mating move is cleared by that move: mate
  outranks agreement.
- The order above means a checkmate delivered on the 100th half-move (or on a
  third repetition) is checkmate, not a draw.

## 6. Clocks (P19.03)

Time control is chosen in the invitation and mutually agreed when the invitee
accepts: `timeControl: { initialSeconds, incrementSeconds }` (30 s – 2 h
initial, 0 – 60 s increment) or `null` for an untimed game. `timeControl`
omitted on `INVITE`/`REMATCH` means the adapter default — **Blitz 5 + 0**
(`{initialSeconds:300, incrementSeconds:0}`) for Chess. `null` means untimed.
A `timeControl` sent for a game without clocks (Ludo, the test race) is refused
with `GAME_UNAVAILABLE`. Both seats see the same `invite.timeControl` before
accepting. Rematch invitations carry the clock chosen for the new game.

- **Server-owned**: only the server's `now()` (never a device wall time)
  decides elapsed time and deadlines. Clients render from `serverTime` and
  `clock.runningSince`.
- At kickoff both clocks hold `initialMs` and White's clock starts
  (`runningSince = startedAt`).
- On an accepted move the engine subtracts `now - runningSince` from the
  **mover's** remaining time, adds the increment to the mover, and sets
  `runningSince = now` so the opponent's clock starts. Elapsed time is clamped
  at zero (a request that arrives "before" the last move never adds time).
  Increments accumulate: remaining time may exceed the initial budget.
- The snapshot clock is `{initialMs, incrementMs, whiteMs, blackMs,
runningSince}` with the remaining times as of `runningSince`. Remaining time
  is displayed down to tenths under 20 s; the server holds millisecond
  precision.
- **Deadline**: the side to move flags when `now >= runningSince + remaining`.
  The loser's clock is set to zero and the opponent wins by `timeout` (rank 1),
  the flagger is rank 2.
- **One timer per room**: the service keeps a single timer per room for the
  earliest of the invitation deadline and the adapter's clock deadline. When
  it fires, or whenever the room lock is taken for any request (`sync`,
  `command`, `action`), `reconcileLocked` resolves a due deadline **before**
  the request itself is evaluated.
- **Move / timeout race**: a move that arrives at or after the flag is never
  accepted. The reconcile step settles the timeout first and the late move is
  answered `GAME_CONFLICT` with the finished views attached. A move that
  arrives even 1 ms before the deadline is accepted normally. The result is
  dated at the deadline instant (not at the later moment a sync noticed it),
  and because everything happens under the per-room lock, only one outcome can
  win.
- **Untimed games** have `clock: null`, no deadline and no timer; only draws,
  checkmate, stalemate, repetition, the fifty-move rule and resignation end
  them.
- **Disconnect policy**: clocks are real time and are never paused for a
  disconnect. A player who loses their connection keeps losing time; if they
  do not return before their flag falls they lose on time. Reconnecting (or a
  fresh tab) receives the authoritative clock in `game:update`/`game:sync`
  and computes the display from `serverTime`. A game is only aborted without
  result when a seat actually leaves the room (`room:leave` → `aborted`,
  `abortReason:'left'`), which is the existing Phase 17/18 room policy.
- When a game ends for any reason the clock stops (`runningSince: null`), the
  timer is cleared and no later timeout is possible.

## 7. Resignation and outcomes

- `RESIGN` (a lifecycle command, allowed for either seated player while the
  game is active) ends the game as a forfeit: `status:'FORFEIT'`,
  `reason:'resign'`, the resigner is `LOSS` with rank 2 (last), the opponent
  `WIN` with `rank: null`. Before the final snapshot is frozen the engine's
  `concede` hook stops the clock and records `finished: {reason:'resign',
winnerSeat}` in the Chess snapshot, so the frozen board agrees with the
  outcome. Resignation at any time — including while a draw offer is open —
  is final. A `RESIGN` arriving at or after the flag is answered after the
  timeout has already been settled (the reconcile runs first); the result is
  the timeout.
- Outcome mapping:

| ending                | `outcome.status` | `outcome.reason`        | standings                                      |
| --------------------- | ---------------- | ----------------------- | ---------------------------------------------- |
| checkmate             | `FINISHED`       | `checkmate`             | winner `WIN` rank 1, loser `LOSS` rank 2       |
| timeout               | `FINISHED`       | `timeout`               | winner `WIN` rank 1, flagger `LOSS` rank 2     |
| stalemate             | `FINISHED`       | `stalemate`             | both `DRAW`, `rank: null`                      |
| insufficient material | `FINISHED`       | `insufficient_material` | both `DRAW`, `rank: null`                      |
| threefold repetition  | `FINISHED`       | `threefold_repetition`  | both `DRAW`, `rank: null`                      |
| fifty-move rule       | `FINISHED`       | `fifty_move_rule`       | both `DRAW`, `rank: null`                      |
| agreed draw           | `FINISHED`       | `agreement`             | both `DRAW`, `rank: null`                      |
| resignation           | `FORFEIT`        | `resign`                | winner `WIN` rank null, resigner `LOSS` rank 2 |

- Every result is settled in PostgreSQL **exactly once** through
  `gameRepository.settleGame` under a unique `(game_type, game_key)` where the
  key is the game's own id; draws settle with `rank: null` for both seats;
  guest seats carry no user id. A rematch mints a new game id and therefore
  settles separately. Aborted games (`room:leave`, membership change) are
  never settled.

## 8. Rendering notes (screen 12)

The approved DOM board is the source of truth: 576 px board in a 988 px play
area (576 px board + 89 px gutter + right column), 8×8 cells of 72 px with a
54 px `Segoe UI Symbol` glyph, light `#eed9bd`, dark `#855f61`, last-move
`#bd8277`, white pieces ink `#fff8ec` / stroke `#56424a`, black pieces ink
`#201b24` / stroke `#110c14`, coordinates in the left column (`8…1`) and
bottom row (`a…h`). Both colours use the solid Unicode chess glyphs
(U+265A-U+265F); colour comes from the ink and stroke. Cells outside the last
move keep the approved colours even when a piece is selected; selection,
legal-target highlights and check alerts are rendered as additional markers
that never replace the approved resting colours. Promotion opens a picker
with queen, rook, bishop and knight. The optional Three.js layer only adds
move depth/motion on top of the resting board and is disposed after the
animation; without WebGL or with reduced motion the DOM board alone is fully
playable.
