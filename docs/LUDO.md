# Ludo rules and board coordinates

Phase 18 (`P18.01`–`P18.03`). This document is the single written rule set for
multiplayer Ludo on getconnected. The server adapter
(`apps/api/src/games/ludo.ts`) implements exactly these rules and is the only
authority on the board; browsers submit intentions only.

## 1. Board

The board is a **15 × 15 grid** (rows and columns numbered 1–15 from the
top-left). Four homes sit in the corners (6 × 6 cells each), the centre diamond
occupies rows 7–9 and columns 7–9, and the four arms carry the shared track and
the private home lanes.

Colours and their corners:

| Colour | Corner       | Home base (rows / columns) | Start cell (row, col) | Start offset |
| ------ | ------------ | -------------------------- | --------------------- | ------------ |
| red    | top-left     | 1–6 / 1–6                  | (7, 2)                | 0            |
| green  | top-right    | 1–6 / 10–15                | (2, 9)                | 13           |
| blue   | bottom-right | 10–15 / 10–15              | (9, 14)               | 26           |
| yellow | bottom-left  | 10–15 / 1–6                | (14, 7)               | 39           |

The start cells are coloured with their colour. Each colour's home lane is the
five coloured cells that lead to the centre:

| Colour | Home lane cells, progress 51 → 55 (row, col) |
| ------ | -------------------------------------------- |
| red    | (8, 2), (8, 3), (8, 4), (8, 5), (8, 6)       |
| green  | (2, 8), (3, 8), (4, 8), (5, 8), (6, 8)       |
| blue   | (8, 14), (8, 13), (8, 12), (8, 11), (8, 10)  |
| yellow | (14, 8), (13, 8), (12, 8), (11, 8), (10, 8)  |

The centre square (row 8, column 8) is the finish. It is drawn as the centre
diamond with the four triangular sectors; a token that reaches progress 56 is
home and is shown in its sector.

### 1.1 The 52-cell clockwise shared track

Offsets 0–51 run clockwise. A token on relative progress `p` (0–50) for a seat
whose colour has start offset `s` occupies absolute track offset

```
absolute = (s + p) mod 52
```

The complete coordinate table (absolute offset → row, column):

| Offset | Cell     | Offset | Cell      | Offset | Cell      | Offset | Cell     |
| ------ | -------- | ------ | --------- | ------ | --------- | ------ | -------- |
| 0      | (7, 2)   | 13     | (2, 9)    | 26     | (9, 14)   | 39     | (14, 7)  |
| 1      | (7, 3)   | 14     | (3, 9)    | 27     | (9, 13)   | 40     | (13, 7)  |
| 2      | (7, 4)   | 15     | (4, 9)    | 28     | (9, 12)   | 41     | (12, 7)  |
| 3      | (7, 5)   | 16     | (5, 9)    | 29     | (9, 11)   | 42     | (11, 7)  |
| 4      | (7, 6)   | 17     | (6, 9)    | 30     | (9, 10)   | 43     | (10, 7)  |
| 5      | (6, 7)   | 18     | (7, 10)   | 31     | (10, 9)   | 44     | (9, 6)   |
| 6      | (5, 7)   | 19     | (7, 11)   | 32     | (11, 9)   | 45     | (9, 5)   |
| 7      | (4, 7)   | 20     | (7, 12)   | 33     | (12, 9)   | 46     | (9, 4)   |
| 8      | (3, 7) ★ | 21     | (7, 13) ★ | 34     | (13, 9) ★ | 47     | (9, 3) ★ |
| 9      | (2, 7)   | 22     | (7, 14)   | 35     | (14, 9)   | 48     | (9, 2)   |
| 10     | (1, 7)   | 23     | (7, 15)   | 36     | (15, 9)   | 49     | (9, 1)   |
| 11     | (1, 8)   | 24     | (8, 15)   | 37     | (15, 8)   | 50     | (8, 1)   |
| 12     | (1, 9)   | 25     | (9, 15)   | 38     | (15, 7)   | 51     | (7, 1)   |

★ = marked safe star. The four coloured start cells are offsets 0 (red),
13 (green), 26 (blue) and 39 (yellow).

### 1.2 Safe cells

The eight safe absolute offsets are

```
0, 8, 13, 21, 26, 34, 39, 47
```

That is: the four coloured start cells and the four marked stars. Occupants of
a safe cell are never sent to base. All other shared-track cells are unsafe.

### 1.3 Relative progress and finishing distance

Each token of a seat has an integer position:

| Position  | Meaning                                                              |
| --------- | -------------------------------------------------------------------- |
| `-1`      | In the home base (yard).                                             |
| `0`       | On this seat's start cell (needs a six to enter).                    |
| `1`–`50`  | On the shared track, that many clockwise steps after the start cell. |
| `51`–`55` | In this seat's home lane, first through fifth home-lane cell.        |
| `56`      | Home (finish).                                                       |

- Shared-track cell for progress `p` in 0–50: `(startOffset + p) mod 52`; the
  coordinate comes from the table above.
- Home-lane cell for progress `p` in 51–55: home-lane index `p - 51`.
- Progress `56` is the finish; the token is done and can never move again.

**Exact finishing distance.** From the start cell (progress 0) a token needs
**exactly 56 steps** to reach home: 50 steps along the shared track to progress
50, then 6 steps into and through the home lane (progress 51–56). Entering from
base with a six places the token on the start cell (progress 0) and does not
count as one of those 56 steps, so a token that is still in base needs a six to
enter and then 56 more pips. A move that would take a token past 56 is illegal
(exact roll to finish, no overshoot).

## 2. Seats, colours and turn order

- **Squad** rooms play with four seats. Seat `n` (0–3) plays, in order: red,
  green, blue, yellow, with start offsets 0, 13, 26 and 39.
- **Duo** rooms play with two seats and opposite colours: seat 0 is red
  (offset 0) and seat 1 is blue (offset 26).
- Each seat has four tokens, numbered 0–3 for life. Seat assignments are fixed
  when the game starts and never change during a game.
- Seats act in ascending order, cycling: Duo `0 → 1 → 0`; Squad
  `0 → 1 → 2 → 3 → 0`. A seat that has completed all four tokens is ranked and
  is skipped in every later turn cycle.

## 3. Turn states

An active game is always in exactly one of two explicit states:

- `awaiting_roll` — the turn holder must submit `{ type: 'ROLL' }`. No token
  may move.
- `awaiting_move` — the server has rolled a die value (1–6) that has at least
  one legal token move; the turn holder must submit
  `{ type: 'MOVE', token: n }` with `n` in 0–3.

The die value lives in server state only. A client can never name a die, skip
a turn, or choose a position. A finished game has snapshot phase `finished`
and no legal actions.

## 4. Rolling

- Rolls are uniform over 1–6, generated on the server with cryptographic
  randomness (`node:crypto.randomInt(1, 7)`). Deterministic dice can be injected
  only through the adapter's test option; production always uses the
  cryptographic source.
- **Six entry or move.** In `awaiting_move` with a six, a token in base may
  enter on its own start cell (progress 0), and any token already on the board
  may advance six. Both are offered when legal.
- **Third consecutive six.** If the turn holder rolls a third six in a row
  within the same chain of turns, that roll is forfeited: no token moves, the
  die is cleared, the six streak resets and the turn passes to the next
  unranked seat.
- **No legal move.** If the rolled value has no legal token move (for example a
  1–5 with every token still in base, or every token would overshoot home),
  the turn ends immediately and passes to the next unranked seat. This also
  applies after a six with no legal move: the streak resets and no extra roll
  is granted for a roll that could not be played.
- **Rolling twice.** A `ROLL` while in `awaiting_move` is illegal; a `MOVE`
  while in `awaiting_roll` is illegal. The service additionally refuses stale
  versions, replayed action ids and duplicate submissions.

## 5. Moving

With die value `d` and token at position `p`:

- `p = -1` (base): legal only when `d = 6`; the token moves to `0`.
- `0 ≤ p ≤ 50`: legal when `p + d ≤ 56`; the token moves to `p + d`.
- `51 ≤ p ≤ 55`: legal when `p + d ≤ 56`; the token moves to `p + d`.
- `p = 56` (home): never legal.
- Any other token index or any other action shape is illegal.

**Stacking and blockades.** Any number of tokens — own or opposing — may share
a cell (base, track or home lane). There are no blockades: a stack never stops
another token from landing on or passing through its cell.

**Captures.** After a legal move ends on shared-track progress `q` (0–50), let
`absolute = (startOffset + q) mod 52`. If `absolute` is **not** one of the
eight safe offsets, every opposing token that is on the shared track at the
same `absolute` offset is sent to base (`-1`). Own tokens on the cell stay.
Tokens on safe cells are never captured, and tokens in home lanes or at home
cannot be captured. More than one opposing token can be captured at once when
opponents are stacked on the same unsafe cell.

**Invalid tokens.** A move naming a token that is not in the server's legal
list is refused with `ILLEGAL_ACTION` and changes nothing: the die, the
`awaiting_move` state and the turn remain valid for the same player.

## 6. Extra rolls (bonuses do not stack)

After a legal move, the turn holder rolls again **once** when either

- the die was a six, or
- the move captured at least one opposing token.

If both happened, that is still exactly one extra roll — bonuses never stack.
Otherwise the turn passes to the next unranked seat.

The six streak counts consecutive sixes rolled by the same player without the
turn ending. A non-six roll resets the streak to 0 (even when its capture grants
an extra roll). A capture extra roll keeps whatever streak the player had:
after a six that captured, the streak is still 1, so another six makes it 2 and
a following six would be the forfeited third.

## 7. Finishing, ranking and the end of the game

- When a seat's fourth token reaches progress 56, that seat is ranked next, in
  the order seats complete.
- After a seat is ranked, play continues with the next unranked seat; the
  ranked seat takes no further turns. Any bonus roll it would have earned is
  discarded because it has no tokens left to move.
- The game ends as soon as only one unranked seat remains. That last seat is
  appended to the ranking without playing further, so every seat has a unique
  final rank 1..N (Duo: 1–2; Squad: 1–4).
- The final outcome has reason `all_ranked`: rank 1 is the winner (`WIN`), all
  other seats are `LOSS` with their finishing rank. A seat that resigns (handled
  by the shared runtime) forfeits with rank N and the others win.

## 8. Public snapshot

`publicSnapshot(state)` returns the same JSON-safe object to every seat:

```jsonc
{
  "variant": "ludo",
  "seats": 4,
  "colours": ["red", "green", "blue", "yellow"], // Duo: ["red", "blue"]
  "tokens": [[-1, -1, -1, -1], [3, -1, -1, -1], ...], // [seat][token] → position
  "turnSeat": 0,            // null once finished
  "phase": "awaiting_roll", // awaiting_roll | awaiting_move | finished
  "die": null,              // 1-6 only while awaiting_move
  "sixStreak": 0,
  "ranked": [],             // seat numbers in finishing order
  "moveCount": 0,
  "rollCount": 0,
  "lastAction": { "type": "ROLL", "seat": 0, "die": 6, "forfeited": false, "endedTurn": false },
  "lastCue": "dice"         // dice | move | capture | null (drives sound cues)
}
```

Legal intentions come from the personalized `GameView.legalActions`, not from
the snapshot: `[{ "type": "ROLL" }]` in `awaiting_roll` for the turn holder,
the legal `[{ "type": "MOVE", "token": n }, ...]` list in `awaiting_move`, and
`[]` for everyone else.

## 9. Rendering mapping (screen 11)

The browser maps the snapshot onto the approved 570 px 15 × 15 board:

- token position `-1` → its base slot (slot index = token number);
- `0–50` → the track cell `((startOffset + position) mod 52)` from the table;
- `51–55` → the colour's home-lane cell `position - 51`;
- `56` → the colour's sector of the centre diamond.

Bases sit top-left red, top-right green, bottom-right blue, bottom-left yellow;
Duo reuses the same board with only the red and blue bases active. The marked
stars are at offsets 8 (3, 7), 21 (7, 13), 34 (13, 9) and 47 (9, 3).
