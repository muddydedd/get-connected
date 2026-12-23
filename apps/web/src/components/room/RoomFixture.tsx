'use client'

import { useEffect, useState } from 'react'
import { GameInviteOverlay } from '@/components/games/GameInviteOverlay'
import { Avatar, AvatarStack } from '@/components/ui/Avatar'
import { WarningOverlay } from '@/components/moderation/WarningOverlay'
import { PixelIcon } from '@/components/PixelIcon'
import { ReportDialog } from '@/components/safety/ReportDialog'
import { Header } from '@/components/shell/Header'
import {
  readVisualQaFixture,
  type GameInviteQaFixture,
  type ReportQaFixture,
} from '@/lib/qa-fixture'
import { useAccountGate } from '@/components/auth/use-account-gate'
import { useGateStore } from '@/stores/gate'
import { useSessionStore } from '@/stores/session'

/**
 * Isolated room fixtures (references 09, 10, 48 and 49).
 *
 * Rendered ONLY when `window.__GC_QA__.room` is installed by a visual capture
 * or an isolated E2E spec; a real visitor always gets the live room. Three
 * variants share one layout:
 *
 *  - `duo`   reference 09: 45px live avatar + `Nadia#Y82A` / `BRACU · F`, one
 *            message column without avatars or sender labels, `Nadia is
 *            typing…`;
 *  - `squad` references 10 and 49: overlapping avatar group + `Squad` /
 *            `4 connected`, labelled incoming rows and `Rafi is typing…`;
 *  - `warning` (Phase 13, reference 48): the squad scene under the private
 *            final-warning overlay.
 */

export type RoomFixtureKind = 'duo' | 'squad'

interface FixturePerson {
  readonly key: 'av-02' | 'av-03' | 'av-04'
  readonly name: string
  readonly meta: string
}

/* Reference 10/49: Nadia is the kitty portrait (`av-02`), Rafi is the
   silver-haired anime cell at 50% 0% (`av-03`) and Tisha is the mascots cell
   at 33.33% 33.33% (`av-04`). */
const PEOPLE: Readonly<Record<'nadia' | 'rafi' | 'tisha', FixturePerson>> = {
  nadia: { key: 'av-02', name: 'Nadia', meta: 'Nadia \u00b7 BRACU \u00b7 F' },
  rafi: { key: 'av-03', name: 'Rafi', meta: 'Rafi \u00b7 BUET \u00b7 M' },
  tisha: { key: 'av-04', name: 'Tisha', meta: 'Tisha \u00b7 DU \u00b7 F' },
}

type FixtureLine =
  | {
      readonly id: string
      readonly side: 'in'
      readonly from: keyof typeof PEOPLE
      readonly text: string
    }
  | { readonly id: string; readonly side: 'out'; readonly text: string }

const SQUAD_LINES: readonly FixtureLine[] = [
  { id: 'm1', side: 'in', from: 'nadia', text: 'Hey! Anyone here into anime?' },
  { id: 'm2', side: 'out', text: 'Just finished Haikyu!!' },
  { id: 'm3', side: 'in', from: 'rafi', text: 'The soundtrack is so good.' },
  { id: 'm4', side: 'in', from: 'tisha', text: 'Anyone up for a game of Ludo?' },
  { id: 'm5', side: 'in', from: 'nadia', text: 'I\u2019m in!' },
]

const DUO_LINES: readonly FixtureLine[] = [
  { id: 'd1', side: 'in', from: 'nadia', text: 'Hey! Anyone here into anime?' },
  { id: 'd2', side: 'out', text: 'Just finished Haikyu!!' },
  { id: 'd3', side: 'in', from: 'nadia', text: 'The soundtrack is so good.' },
  { id: 'd4', side: 'out', text: 'Anyone up for a game of Chess?' },
  { id: 'd5', side: 'in', from: 'nadia', text: 'I\u2019m in!' },
]

const STACK = [{ avatarKey: 'av-02' }, { avatarKey: 'av-03' }, { avatarKey: 'av-04' }] as const

function FixtureComposer() {
  return (
    <div className="input room-fixture__composer" aria-hidden="true">
      <PixelIcon name="bubble" size={20} />
      <div className="u-grow room-fixture__placeholder">{'Message\u2026'}</div>
      <PixelIcon name="send" size={21} className="room-fixture__send" />
    </div>
  )
}

export function RoomFixture({
  kind = 'squad',
  warning,
  report,
  gameInvite,
}: {
  kind?: RoomFixtureKind
  warning?: { ruleLabel?: string; lifelinesRemaining?: number; finalWarning?: boolean }
  report?: ReportQaFixture
  gameInvite?: GameInviteQaFixture
}) {
  const { requireAccount } = useAccountGate()
  const openGate = useGateStore((state) => state.openGate)
  const role = useSessionStore((state) => state.session.role)
  const status = useSessionStore((state) => state.status)
  const hydrate = useSessionStore((state) => state.hydrate)
  const [mounted, setMounted] = useState(false)
  // Hiding the fixture warning only clears this local flag; the reference
  // state for a real caller is always the server's lifeline record.
  const [warningHidden, setWarningHidden] = useState(false)
  // The fixture invitation is answered locally; it never reaches a server.
  const [inviteHidden, setInviteHidden] = useState(false)

  useEffect(() => {
    setMounted(true)
    void hydrate()
  }, [hydrate])

  // Reference 49 shows the prompt opened by a guest's restricted action. The
  // fixture can open it on mount once the visitor is known to be a guest.
  useEffect(() => {
    if (!mounted || status === 'idle' || status === 'loading') return
    if (role !== 'guest') return
    if (readVisualQaFixture()?.room?.openPrompt === true) openGate('friends')
  }, [mounted, status, role, openGate])

  const duo = kind === 'duo'
  const lines = duo ? DUO_LINES : SQUAD_LINES
  // The dimmed, blurred backdrop is only the stage for the two overlays that
  // sit over the Squad scene: the guest signup prompt (reference 49) and the
  // private moderation warning (reference 48). The resting references 09/10
  // render crisp.
  const blurred =
    readVisualQaFixture()?.room?.openPrompt === true ||
    (warning !== undefined && !warningHidden) ||
    report !== undefined ||
    (gameInvite !== undefined && !inviteHidden)

  return (
    <div
      className="room-fixture"
      data-fixture="true"
      data-fixture-kind={kind}
      data-ready={mounted ? 'true' : 'false'}
    >
      <div className="room-fixture__page" data-blur={blurred ? 'true' : 'false'}>
        <Header>
          <div className="u-row room-fixture__nav">
            <span className="room-fixture__sound">
              <PixelIcon name="sound" size={17} />
              Sound
            </span>
            <button type="button" className="btn ghost sm">
              Leave room
            </button>
          </div>
        </Header>
        <div className="room-fixture__wrap">
          <div className="room-fixture__chat" data-fixture-chat="true">
            <div className="u-between room-fixture__head">
              {duo ? (
                <div className="u-row room-fixture__duo-title">
                  <Avatar avatarKey="av-02" size={45} live />
                  <div className="room-fixture__name">
                    <b>
                      Nadia<span className="mut room-fixture__tag">#Y82A</span>
                    </b>
                    <small>{'BRACU  \u00b7  F'}</small>
                  </div>
                </div>
              ) : (
                <div className="u-row room-fixture__title">
                  <AvatarStack items={STACK} size={40} />
                  <div className="room-fixture__name">
                    <h3>Squad</h3>
                    <small>4 connected</small>
                  </div>
                </div>
              )}
              <div className="rail" aria-hidden="true">
                <PixelIcon name="music" size={23} />
                <PixelIcon name="more" size={21} />
              </div>
            </div>
            <div className="line" />
            <div className="u-center">
              <small>Matched over music and gaming</small>
            </div>
            <div className="room-fixture__messages" role="log" aria-label="Fixture chat messages">
              {lines.map((line) =>
                line.side === 'in' && !duo ? (
                  <div key={line.id} className="u-row room-fixture__msg" data-side="in">
                    <button
                      type="button"
                      className="room-fixture__person"
                      aria-label={`Add ${PEOPLE[line.from].name} as a friend`}
                      onClick={() => {
                        requireAccount('friends')
                      }}
                    >
                      <Avatar avatarKey={PEOPLE[line.from].key} size={31} />
                    </button>
                    <div className="room-fixture__col">
                      <small>{PEOPLE[line.from].meta}</small>
                      <div className="room-fixture__bubble">{line.text}</div>
                    </div>
                  </div>
                ) : (
                  <div
                    key={line.id}
                    className="u-row room-fixture__msg"
                    data-side={line.side}
                    data-plain={duo ? 'true' : undefined}
                  >
                    <div className="room-fixture__col">
                      <div
                        className={
                          line.side === 'out'
                            ? 'room-fixture__bubble room-fixture__bubble--self'
                            : 'room-fixture__bubble'
                        }
                      >
                        {line.text}
                      </div>
                    </div>
                  </div>
                ),
              )}
            </div>
            <div className="u-grow" />
            <small>{duo ? 'Nadia is typing\u2026' : 'Rafi is typing\u2026'}</small>
            <FixtureComposer />
          </div>
        </div>
      </div>
      <p className="sr-only">
        {duo
          ? 'Isolated Duo chat fixture for the Phase 14 visual review. Real rooms are live at this route for matched visitors.'
          : 'Isolated chat fixture for the Phase 07 guest prompt test. Real rooms are live at this route for matched visitors.'}
      </p>
      {warning && !warningHidden ? (
        <WarningOverlay
          variant="fixture"
          warning={{
            ruleLabel: warning.ruleLabel ?? 'Abusive language',
            lifelinesRemaining: warning.lifelinesRemaining ?? 0,
            finalWarning: warning.finalWarning ?? true,
          }}
          onDismiss={() => setWarningHidden(true)}
        />
      ) : null}
      {report ? (
        <ReportDialog
          open
          fixture
          target={{
            kind: 'member',
            ref: 'rafi-fixture-target',
            nickname: report.targetNickname ?? 'Rafi',
            tag: report.targetTag ?? 'R81X',
            meta: report.targetMeta ?? 'BUET  \u00b7  M',
            avatarKey: 'av-03',
          }}
          roomId="squad-fixture-room"
          evidence={[{ messageId: 'rafi-fixture-message', body: 'The soundtrack is so good.' }]}
          initialCategory={report.category ?? 'HARASSMENT'}
          initialReason={
            report.reason ?? 'They kept sending personal insults after I asked them to stop.'
          }
          initialEvidenceSelected={report.includeEvidence ?? true}
          initialBlock={report.block ?? false}
          onClose={() => undefined}
        />
      ) : null}
      {gameInvite && !inviteHidden ? (
        <GameInviteOverlay
          variant="fixture"
          inviterName={gameInvite.inviter ?? 'Nadia'}
          gameType={gameInvite.gameType ?? 'CHESS'}
          onAccept={() => setInviteHidden(true)}
          onDecline={() => setInviteHidden(true)}
          onDismiss={() => setInviteHidden(true)}
        />
      ) : null}
    </div>
  )
}
