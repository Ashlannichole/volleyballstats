import { useState, useEffect, useCallback, useRef } from 'react'
import type { Player, PlayerStats, SetStats, Match, SavedLineup, PracticeSession, Position, TeamGameTeam } from '../types'
import { EMPTY_STATS, POSITION_LABELS, POSITION_COLORS } from '../types'
import { loadLineups, saveLineups } from '../utils/storage'
import LineupPlanner from './LineupPlanner'

interface Props {
  players: Player[]
  onSaveMatch: (match: Match) => void
  onGameStartedChange?: (started: boolean) => void
  isPro?: boolean
  teamName?: string
  recMode?: boolean
  sponsors?: string[]
  showSponsors?: boolean
  bestOf5?: boolean
  // Past matches, used to power the Lineup & Rotations suggestions panel
  matches?: Match[]
  // Practice mode: replaces pre-match fields + saves as PracticeSession instead of Match
  practiceMode?: boolean
  onSavePractice?: (session: PracticeSession) => void
  // 0 vs 18 scoring variant (practiceMode only): `players` is the 0-side's
  // roster, tracked with real per-player stats same as a normal scrimmage.
  // The 0-side scores on its own kills/aces/blocks (already SCORES_OUR_POINT)
  // and the 18-side only "scores" on the 0-side's own errors (already
  // SCORES_THEIR_POINT) — so the existing scoring engine already produces
  // the right numbers. This flag just relabels the scoreboard, disables the
  // manual +1-their-point tap (18-side never gets credit for its own kills),
  // suppresses the normal volleyball set-complete check, and auto-decides a
  // winner at 25 points or 7 errors instead.
  zeroVsEighteen?: boolean
  zveZeroTeam?: TeamGameTeam
  zveEighteenTeam?: TeamGameTeam
  // On Fire! / Jinx! full-screen run popups — on by default
  celebrationAnimations?: boolean
  // Auto-credit the on-court setter with an assist on every kill — on by default
  autoAssist?: boolean
}

const COURT_LAYOUT = [
  [3, 2, 1], // front row: P4 P3 P2
  [4, 5, 0], // back row:  P5 P6 P1
]
const POSITION_NUMS = ['P1', 'P2', 'P3', 'P4', 'P5', 'P6']
const FRONT_ROW_SLOTS = new Set(COURT_LAYOUT[0])

// Substitution rule for a set: max subs allowed, and how many used before
// the warning toast pops up (fires with 5 remaining).
const MAX_SUBS = 15
const SUB_WARNING_AT = 10

// Base/functional defensive position each rotational slot releases to once
// the serve is live — keyed off the current occupant's own tagged position.
// Front row: outside → P4, middle → P3, setter/opposite (whichever is up) → P2.
// Back row: outside/DS → middle back (P6), middle/libero → left back (P5),
// setter/opposite (whichever is back) → right back (P1).
function getBaseSlot(position: Position, isFrontRow: boolean): number | null {
  if (isFrontRow) {
    switch (position) {
      case 'outside':  return 3 // P4
      case 'middle':   return 2 // P3
      case 'setter':
      case 'opposite': return 1 // P2
      default:         return null // libero/ds shouldn't be front row
    }
  }
  switch (position) {
    case 'outside':
    case 'ds':        return 5 // P6
    case 'middle':
    case 'libero':    return 4 // P5
    case 'setter':
    case 'opposite':  return 0 // P1
    default:          return null
  }
}

interface StatChipDef {
  key: keyof PlayerStats
  label: string
  color: string
  bg: string
  isErrorTrigger?: boolean
}

const CHIP_ROWS: StatChipDef[][] = [
  [
    { key: 'kills',          label: 'KILL', color: 'text-green-300',  bg: 'bg-green-900/40 border-green-600/40' },
    { key: 'attackErrors',   label: 'ERR',  color: 'text-red-300',    bg: 'bg-red-900/40 border-red-600/40',    isErrorTrigger: true },
    { key: 'attackAttempts', label: 'ATT',  color: 'text-pb-300',     bg: 'bg-pb-900/20 border-pb-600/30' },
    { key: 'aces',           label: 'ACE',  color: 'text-yellow-300', bg: 'bg-yellow-900/30 border-yellow-600/30' },
  ],
  [
    { key: 'digs',           label: 'DIG',  color: 'text-cyan-300',   bg: 'bg-cyan-900/30 border-cyan-600/30' },
    { key: 'digErrors',      label: 'DE',   color: 'text-red-400',    bg: 'bg-red-900/30 border-red-700/30' },
    { key: 'settingAssists', label: 'AST',  color: 'text-orange-300', bg: 'bg-orange-900/30 border-orange-600/30' },
    { key: 'serveErrors',    label: 'SE',   color: 'text-red-400',    bg: 'bg-red-900/30 border-red-700/30',    isErrorTrigger: true },
  ],
  [
    { key: 'soloBlocks',     label: 'BS',   color: 'text-vr-300',     bg: 'bg-vr-900/30 border-vr-600/30' },
    { key: 'blockAssists',   label: 'BA',   color: 'text-vr-200',     bg: 'bg-vr-900/20 border-vr-600/20' },
  ],
]

const SCORES_OUR_POINT   = new Set<keyof PlayerStats>(['kills', 'aces', 'soloBlocks', 'blockAssists'])
const SCORES_THEIR_POINT = new Set<keyof PlayerStats>(['attackErrors', 'serveErrors', 'digErrors'])

interface PendingError {
  playerId: string
  type: 'attack' | 'serve' | 'pass'
}

const ATTACK_ERROR_TYPES = [
  { label: 'Missed Hit',  key: 'atkErrMissed'   as keyof PlayerStats, emoji: '💨' },
  { label: 'Blocked',     key: 'atkErrBlocked'  as keyof PlayerStats, emoji: '🤚' },
  { label: 'Hit Out',     key: 'atkErrOut'      as keyof PlayerStats, emoji: '↗️' },
  { label: 'Into Net',    key: 'atkErrNet'      as keyof PlayerStats, emoji: '🔀' },
]
const SERVE_ERROR_TYPES = [
  { label: 'Missed Serve', key: 'srvErrMissed'  as keyof PlayerStats, emoji: '💨' },
  { label: 'Into Net',     key: 'srvErrNet'     as keyof PlayerStats, emoji: '🔀' },
  { label: 'Long / Out',   key: 'srvErrOut'     as keyof PlayerStats, emoji: '↗️' },
  { label: 'Foot Fault',   key: 'srvErrFoot'    as keyof PlayerStats, emoji: '👟' },
]
const PASS_ZERO_TYPES = [
  { label: 'Shank',       key: 'passZeroShank'    as keyof PlayerStats, emoji: '🙈' },
  { label: 'Server Aced', key: 'passZeroAce'      as keyof PlayerStats, emoji: '🔥' },
  { label: 'Overpass',    key: 'passZeroOverpass' as keyof PlayerStats, emoji: '🔄' },
]

// Snapshot for undo history
interface Snapshot {
  sets: SetStats[]
  ourScore: number
  theirScore: number
  weAreServing: boolean | null
  rotation: (string | null)[]
  servingRun: number
  serveLocked: boolean
  awaitingReceive: boolean
  positionOverrides: Record<string, Position>
  dsInheritedSlots: Record<string, number>
}

const ZVE_SCORE_GOAL = 25
const ZVE_ERROR_GOAL = 7

export default function LiveGame({ players, onSaveMatch, onGameStartedChange, isPro = false, teamName = 'My Team', recMode = false, sponsors = [], showSponsors = false, bestOf5 = false, practiceMode = false, onSavePractice, celebrationAnimations = true, autoAssist = true, matches = [], zeroVsEighteen = false, zveZeroTeam, zveEighteenTeam }: Props) {
  const [gameStarted, setGameStarted]       = useState(false)
  const [tournament, setTournament]         = useState('')
  const [opponent, setOpponent]             = useState('')
  // Practice-mode fields
  const [practiceName, setPracticeName]     = useState('')
  const [teamLabel, setTeamLabel]           = useState('')
  const [practiceNotes, setPracticeNotes]   = useState('')
  // Two-coach paired scrimmage: 'A' creates and gets a code, 'B' joins with
  // it. Confirms both coaches are tracking the same scrimmage, and lets
  // either side's stats merge into one session once both have ended.
  const [pairCode, setPairCode]             = useState<string | null>(null)
  const [pairSide, setPairSide]             = useState<'A' | 'B' | null>(null)
  const [pairStep, setPairStep]             = useState<'choose' | 'join'>('choose')
  const [pairJoinInput, setPairJoinInput]   = useState('')
  const [pairBusy, setPairBusy]             = useState(false)
  const [pairError, setPairError]           = useState('')
  const [endingBusy, setEndingBusy]         = useState(false)
  const [ourScore, setOurScore]             = useState(0)
  const [theirScore, setTheirScore]         = useState(0)
  const [ourTimeouts, setOurTimeouts]       = useState(0)
  const [theirTimeouts, setTheirTimeouts]   = useState(0)
  const [weAreServing, setWeAreServing]     = useState<boolean | null>(null)
  // True from the moment we lose serve until the first pass rating is
  // recorded this rally — drives the enlarged serve-receive pass buttons.
  const [awaitingReceive, setAwaitingReceive] = useState(false)
  const [rotation, setRotation]             = useState<(string | null)[]>([null,null,null,null,null,null])
  const [showRotationEditor, setShowRotationEditor] = useState(false)
  const [assigningSlot, setAssigningSlot]   = useState<number | null>(null)
  const [currentSet, setCurrentSet]         = useState(0)
  const [sets, setSets]                     = useState<SetStats[]>([buildSetStats(players)])
  const [expandedPlayer, setExpandedPlayer] = useState<string | null>(null)
  const [showEndDialog, setShowEndDialog]   = useState(false)
  const [pendingError, setPendingError]     = useState<PendingError | null>(null)
  const [history, setHistory]               = useState<Snapshot[]>([])
  const [rotationToast, setRotationToast]   = useState(false)
  const [subCount, setSubCount]             = useState(0)
  const [showSubAlert, setShowSubAlert]     = useState(false)
  const [subbingOutSlot, setSubbingOutSlot] = useState<number | null>(null)
  // liberoId = who is on court, partnerId = who they replaced (sitting on bench)
  const [liberoPair, setLiberoPair]         = useState<{ liberoId: string; partnerId: string } | null>(null)
  const [liberoToast, setLiberoToast]       = useState(false)

  // Mid-game position reassignments (e.g. out of subs, moving someone to
  // setter) — keyed by player id, overrides their roster position for the
  // rest of THIS live game only; the roster itself is never touched.
  const [positionOverrides, setPositionOverrides] = useState<Record<string, Position>>({})
  const [positionPickerFor, setPositionPickerFor] = useState<string | null>(null)

  // DS defensive slot inheritance: when a DS subs in for a setter/opposite/middle
  // in the back row, they should display at that player's defensive position (P1 or P5)
  // rather than always defaulting to their own base slot (P6).
  const [dsInheritedSlots, setDsInheritedSlots] = useState<Record<string, number>>({})

  // Starting rotation snapshot for the current set — used for "Restart" lineup option
  const [setStartRotation, setSetStartRotation] = useState<(string | null)[] | null>(null)

  // One starting-lineup snapshot per set, parallel to `sets` — saved onto the
  // Match so coaches can later see what lineup they ran against a given
  // opponent, and who performed best with it.
  const [lineupHistory, setLineupHistory] = useState<(string | null)[][]>([])

  // Pool vs bracket classification for match saves
  const [matchType, setMatchType] = useState<'pool' | 'bracket' | null>(null)

  // Spectator link (Pro only, match mode only)
  const [spectatorCode, setSpectatorCode]   = useState<string | null>(null)
  const [showShareModal, setShowShareModal] = useState(false)
  const [completedSetScores, setCompletedSetScores] = useState<{our: number; their: number}[]>([])

  // Live stats panel
  const [showLiveStats, setShowLiveStats]   = useState(false)

  // Auto set-end banner
  const [setCompleteAlert, setSetCompleteAlert] = useState(false)

  // Lineup choice shown before a new set starts
  const [showSetLineupChoice, setShowSetLineupChoice] = useState(false)

  // Serve-lock: true when it's our serve and no attempt has been recorded yet
  const [serveLocked, setServeLocked] = useState(false)

  // Timeout notification for spectator view
  const [lastTimeout, setLastTimeout] = useState<{ team: 'us' | 'them'; takenAt: number } | null>(null)

  // Serving streak celebration
  const [streakAlert, setStreakAlert] = useState<{ name: string; count: number } | null>(null)

  // Opponent run celebration (the fun "uh oh" counterpart to streakAlert)
  const [jinxAlert, setJinxAlert] = useState<{ count: number } | null>(null)

  // Most recent auto-credited assist (drives the quick-swap toast below the
  // court grid, and lets the very next correction on that same kill also
  // reverse the assist it produced)
  const [lastAutoAssist, setLastAutoAssist] = useState<{ hitterId: string; assisterId: string } | null>(null)

  // Current consecutive serving run for the active server
  const [servingRun, setServingRun] = useState(0)

  // Score run tracking
  const [scoreRun, setScoreRun] = useState<{ team: 'us' | 'them'; count: number } | null>(null)
  const prevScoresRef = useRef({ our: 0, their: 0 })

  // Lineup builder (pre-match)
  const [preLineup, setPreLineup]           = useState<(string | null)[]>([null,null,null,null,null,null])
  const [pickingSlot, setPickingSlot]       = useState<number | null>(null)
  const [savedLineups, setSavedLineups]     = useState<SavedLineup[]>(loadLineups)
  const [saveLineupName, setSaveLineupName] = useState('')
  const [showSaveForm, setShowSaveForm]     = useState(false)

  // Lineup & Rotations panel — click-through rotation preview + stat-based
  // suggestions, usable both before the set starts and live mid-game
  const [showLineupPlanner, setShowLineupPlanner] = useState(false)

  // Push state to spectator endpoint whenever score/rotation changes
  const pushSpectatorState = useCallback((code: string, ended = false) => {
    const playerById = Object.fromEntries(players.map(p => [p.id, p]))
    const namedRotation = rotation.map(id => id && playerById[id] ? playerById[id].name : null)
    fetch('/api/spectator-push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code,
        teamName,
        opponent,
        ourScore,
        theirScore,
        setNumber: currentSet + 1,
        rotation: namedRotation,
        weAreServing: weAreServing ?? false,
        previousSets: completedSetScores,
        updatedAt: Date.now(),
        ended,
        sponsors: showSponsors ? sponsors : [],
        timeout: lastTimeout,
      }),
    }).catch(() => {})
  }, [players, rotation, opponent, teamName, ourScore, theirScore, currentSet, weAreServing, completedSetScores, sponsors, showSponsors, lastTimeout])

  useEffect(() => {
    if (spectatorCode && gameStarted && !practiceMode) {
      pushSpectatorState(spectatorCode)
    }
  }, [ourScore, theirScore, rotation, weAreServing, currentSet, pushSpectatorState])

  // Auto-dismiss streak celebration
  useEffect(() => {
    if (!streakAlert) return
    const t = setTimeout(() => setStreakAlert(null), 3500)
    return () => clearTimeout(t)
  }, [streakAlert])

  // Auto-dismiss jinx celebration
  useEffect(() => {
    if (!jinxAlert) return
    const t = setTimeout(() => setJinxAlert(null), 3500)
    return () => clearTimeout(t)
  }, [jinxAlert])

  // Auto-dismiss the assist quick-swap toast
  useEffect(() => {
    if (!lastAutoAssist) return
    const t = setTimeout(() => setLastAutoAssist(null), 4000)
    return () => clearTimeout(t)
  }, [lastAutoAssist])

  // Push immediately when a timeout is called so spectators see it right away
  useEffect(() => {
    if (spectatorCode && gameStarted && !practiceMode && lastTimeout) {
      pushSpectatorState(spectatorCode)
    }
  }, [lastTimeout, pushSpectatorState])

  // Auto set-end: deciding set plays to 15, all others to 25 — doesn't apply
  // to 0 vs 18, which has its own win condition (25 points or 7 errors).
  useEffect(() => {
    if (!gameStarted || zeroVsEighteen) return
    const hi = Math.max(ourScore, theirScore)
    const lo = Math.min(ourScore, theirScore)
    const limit = currentSet === (bestOf5 ? 4 : 2) ? 15 : 25
    if (hi >= limit && hi - lo >= 2) setSetCompleteAlert(true)
  }, [ourScore, theirScore, currentSet, bestOf5, zeroVsEighteen])

  // Score run tracking — the opponent hitting a 5-point run pops the Jinx! celebration
  useEffect(() => {
    if (!gameStarted) return
    const prev = prevScoresRef.current
    if (ourScore > prev.our) {
      setScoreRun(r => r?.team === 'us' ? { team: 'us', count: r.count + 1 } : { team: 'us', count: 1 })
    } else if (theirScore > prev.their) {
      setScoreRun(r => {
        const newCount = r?.team === 'them' ? r.count + 1 : 1
        if (celebrationAnimations && newCount >= 5 && newCount % 5 === 0) {
          setJinxAlert({ count: newCount })
        }
        return { team: 'them', count: newCount }
      })
    }
    prevScoresRef.current = { our: ourScore, their: theirScore }
  }, [ourScore, theirScore, celebrationAnimations])

  function startSpectatorShare() {
    const code = Math.random().toString(36).slice(2, 8).toUpperCase()
    setSpectatorCode(code)
    setShowShareModal(true)
    // Push immediately so parents see the score right away, not just on next point
    pushSpectatorState(code)
  }

  // ── Paired scrimmage (two coaches, two iPads) ───────────────────────────────

  async function createPairedScrimmage() {
    setPairBusy(true); setPairError('')
    try {
      const res = await fetch('/api/scrimmage-pair?action=create', { method: 'POST' })
      if (!res.ok) throw new Error((await res.text()) || `HTTP ${res.status}`)
      const json = await res.json() as { code: string }
      setPairCode(json.code)
      setPairSide('A')
    } catch (e) {
      setPairError(e instanceof Error ? e.message : 'Could not start a paired session.')
    } finally {
      setPairBusy(false)
    }
  }

  async function joinPairedScrimmage() {
    const code = pairJoinInput.trim().toUpperCase()
    if (!code) return
    setPairBusy(true); setPairError('')
    try {
      const res = await fetch('/api/scrimmage-pair?action=join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      })
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `HTTP ${res.status}`)
      setPairCode(code)
      setPairSide('B')
    } catch (e) {
      setPairError(e instanceof Error ? e.message : 'Could not join that session.')
    } finally {
      setPairBusy(false)
    }
  }

  function unpairScrimmage() {
    setPairCode(null); setPairSide(null); setPairStep('choose'); setPairJoinInput(''); setPairError('')
  }

  function buildSetStats(ps: Player[]): SetStats {
    const s: SetStats = {}
    for (const p of ps) s[p.id] = EMPTY_STATS()
    return s
  }

  // Save current state before any mutation so we can undo it
  function snapshot() {
    setHistory(prev => [...prev.slice(-19), {
      sets, ourScore, theirScore, weAreServing, rotation, servingRun, serveLocked, awaitingReceive, positionOverrides, dsInheritedSlots
    }])
  }

  function undo() {
    setHistory(prev => {
      if (prev.length === 0) return prev
      const snap = prev[prev.length - 1]
      setSets(snap.sets)
      setOurScore(snap.ourScore)
      setTheirScore(snap.theirScore)
      setWeAreServing(snap.weAreServing)
      setRotation(snap.rotation)
      setServingRun(snap.servingRun)
      setServeLocked(snap.serveLocked)
      setAwaitingReceive(snap.awaitingReceive)
      setPositionOverrides(snap.positionOverrides)
      setDsInheritedSlots(snap.dsInheritedSlots)
      return prev.slice(0, -1)
    })
  }

  // Current effective position for a player, honoring any mid-game override.
  function effectivePosition(p: Player): Position {
    return positionOverrides[p.id] ?? p.position
  }

  function setPositionOverride(playerId: string, pos: Position) {
    snapshot()
    setPositionOverrides(prev => ({ ...prev, [playerId]: pos }))
    setPositionPickerFor(null)
  }

  function clearPositionOverride(playerId: string) {
    snapshot()
    setPositionOverrides(prev => {
      const next = { ...prev }
      delete next[playerId]
      return next
    })
    setPositionPickerFor(null)
  }

  // Increment serving run for the current server (rotation[0]) and update their maxServingRun
  function bumpServingRun() {
    const serverId = rotation[0]
    const newRun = servingRun + 1
    setServingRun(newRun)
    if (serverId) {
      setSets(prev => prev.map((s, i) => {
        if (i !== currentSet) return s
        const ps = s[serverId] ?? EMPTY_STATS()
        if (newRun > (ps.maxServingRun ?? 0)) {
          return { ...s, [serverId]: { ...ps, maxServingRun: newRun } }
        }
        return s
      }))
      if (celebrationAnimations && newRun >= 5 && newRun % 5 === 0) {
        const server = players.find(p => p.id === serverId)
        if (server) setStreakAlert({ name: server.name.split(' ')[0], count: newRun })
      }
    }
  }

  function resetServingRun() {
    setServingRun(0)
  }

  // Clockwise: P2→P1, P3→P2, P4→P3, P5→P4, P6→P5, P1→P6
  function doRotate(currentRotation: (string | null)[]) {
    const n = [...currentRotation]
    n.push(n.shift()!)
    return n
  }

  // Inverse of doRotate — used to send the girls back to their previous spots
  // when a mistaken point that triggered a side-out gets corrected.
  function undoRotate(currentRotation: (string | null)[]) {
    const n = [...currentRotation]
    n.unshift(n.pop()!)
    return n
  }

  // After any rotation, if libero lands in P4 (slot 3, front row) swap them out automatically
  function checkLiberoRotation(rot: (string | null)[], pair: typeof liberoPair): (string | null)[] {
    if (!pair) return rot
    if (rot[3] === pair.liberoId) {
      const next = [...rot]
      next[3] = pair.partnerId
      setLiberoToast(true)
      setTimeout(() => setLiberoToast(false), 2500)
      return next
    }
    return rot
  }

  function showRotationToastBriefly() {
    setRotationToast(true)
    setTimeout(() => setRotationToast(false), 2000)
  }

  // Match format derived values
  const setsToWin   = bestOf5 ? 3 : 2
  const ourSetsWon  = completedSetScores.filter(s => s.our > s.their).length
  const theirSetsWon = completedSetScores.filter(s => s.their > s.our).length

  // 0 vs 18: ourScore is the 0-side's points (goal 25), theirScore is its
  // error count (goal 7) — whichever threshold is hit first decides it.
  const zveWinner: 'zero' | 'eighteen' | null = !zeroVsEighteen ? null
    : ourScore >= ZVE_SCORE_GOAL ? 'zero'
    : theirScore >= ZVE_ERROR_GOAL ? 'eighteen'
    : null

  // Manual score tap — handles side-out rotation just like stat-based scoring
  function addOurPoint() {
    snapshot()
    setOurScore(s => s + 1)
    if (weAreServing === false) {
      setRotation(prev => checkLiberoRotation(doRotate(prev), liberoPair))
      setWeAreServing(true)
      setAwaitingReceive(false)
      resetServingRun()
      showRotationToastBriefly()
    } else {
      bumpServingRun()
    }
    setServeLocked(true)
  }

  function addTheirPoint() {
    snapshot()
    setTheirScore(s => s + 1)
    // A new serve is coming from them either way — re-arm the receive window
    // even if they were already serving (i.e. this isn't a fresh side-out).
    setAwaitingReceive(true)
    if (weAreServing === true) {
      setWeAreServing(false)
      setServeLocked(false)
      resetServingRun()
    }
  }

  // Raw per-player stat bump, shared by adjust() and the auto-assist credit
  function bumpStat(playerId: string, key: keyof PlayerStats, delta: number) {
    setSets(prev => prev.map((s, i) => {
      if (i !== currentSet) return s
      const ps = { ...s[playerId] }
      const val = Math.max(0, (ps[key] as number) + delta)
      return { ...s, [playerId]: { ...ps, [key]: val } }
    }))
  }

  // Whoever is currently on court tagged as the setter — used to auto-credit
  // the assist on a kill unless the coach reassigns it via the quick-swap toast.
  function findOnCourtSetter(excludeId?: string): Player | undefined {
    return players.find(p => p.id !== excludeId && effectivePosition(p) === 'setter' && rotation.includes(p.id))
  }

  function adjust(playerId: string, key: keyof PlayerStats, delta: number) {
    snapshot()
    bumpStat(playerId, key, delta)

    if (delta > 0) {
      if (SCORES_OUR_POINT.has(key)) {
        setOurScore(s => s + 1)
        if (weAreServing === false) {
          // Side-out: we scored while receiving → rotate + take serve
          setRotation(prev => checkLiberoRotation(doRotate(prev), liberoPair))
          setWeAreServing(true)
          setAwaitingReceive(false)
          resetServingRun()
          showRotationToastBriefly()
        } else {
          bumpServingRun()
        }
        setServeLocked(true)
      }
      if (SCORES_THEIR_POINT.has(key)) {
        setTheirScore(s => s + 1)
        // A new serve is coming from them either way — re-arm the receive
        // window even if they were already serving.
        setAwaitingReceive(true)
        if (weAreServing === true) {
          setWeAreServing(false)
          setServeLocked(false)
          resetServingRun()
        }
      }
      // Auto-credit the on-court setter with the assist on every kill
      if (key === 'kills' && autoAssist) {
        const setter = findOnCourtSetter(playerId)
        if (setter) {
          bumpStat(setter.id, 'settingAssists', 1)
          setLastAutoAssist({ hitterId: playerId, assisterId: setter.id })
        }
      }
    } else if (delta < 0) {
      // Undo score on minus (corrections)
      if (SCORES_OUR_POINT.has(key)) {
        setOurScore(s => Math.max(0, s - 1))
        // If this correction is reversing the very point that just won us the
        // serve via side-out (no points scored on this run yet), send the
        // rotation back to where it was before that side-out.
        if (weAreServing === true && servingRun === 0) {
          setRotation(prev => undoRotate(prev))
          setWeAreServing(false)
          setAwaitingReceive(true)
        }
      }
      if (SCORES_THEIR_POINT.has(key)) {
        setTheirScore(s => Math.max(0, s - 1))
        if (weAreServing === false && servingRun === 0) {
          setWeAreServing(true)
          setAwaitingReceive(false)
        }
      }
      // Reverse the auto-credited assist too, if this correction is undoing
      // the exact kill that produced it
      if (key === 'kills' && lastAutoAssist?.hitterId === playerId) {
        bumpStat(lastAutoAssist.assisterId, 'settingAssists', -1)
        setLastAutoAssist(null)
      }
    }
  }

  // Quick-swap: move the auto-credited assist from the toast onto a
  // different on-court player, in one tap.
  function reassignAssist(newAssisterId: string) {
    if (!lastAutoAssist) return
    snapshot()
    bumpStat(lastAutoAssist.assisterId, 'settingAssists', -1)
    bumpStat(newAssisterId, 'settingAssists', 1)
    setLastAutoAssist(null)
  }

  // Swipe-to-record on a player's card — right = kill, left = attack error.
  // Horizontal (not vertical) so it never fights the court grid's own
  // vertical scrolling.
  const SWIPE_THRESHOLD = 70
  const SWIPE_MAX = 110
  const swipeStartRef = useRef<{ x: number; y: number; playerId: string; dragging: boolean } | null>(null)
  const [swipeState, setSwipeState] = useState<{ playerId: string; dx: number } | null>(null)

  function handleSwipeStart(e: React.PointerEvent, playerId: string) {
    swipeStartRef.current = { x: e.clientX, y: e.clientY, playerId, dragging: false }
  }
  function handleSwipeMove(e: React.PointerEvent, playerId: string) {
    const start = swipeStartRef.current
    if (!start || start.playerId !== playerId) return
    const dx = e.clientX - start.x
    const dy = e.clientY - start.y
    if (!start.dragging) {
      if (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(dy)) return
      start.dragging = true
      e.currentTarget.setPointerCapture(e.pointerId)
    }
    e.preventDefault()
    setSwipeState({ playerId, dx: Math.max(-SWIPE_MAX, Math.min(SWIPE_MAX, dx)) })
  }
  function handleSwipeEnd(playerId: string) {
    const start = swipeStartRef.current
    swipeStartRef.current = null
    const dx = start?.dragging && swipeState?.playerId === playerId ? swipeState.dx : 0
    setSwipeState(null)
    if (dx >= SWIPE_THRESHOLD) {
      adjust(playerId, 'kills', 1)
    } else if (dx <= -SWIPE_THRESHOLD) {
      const trueSlot = rotation.indexOf(playerId)
      const isBackRow = trueSlot !== -1 && !FRONT_ROW_SLOTS.has(trueSlot)
      if (isBackRow) {
        // Back row on defense — record the dig error directly, no picker,
        // to keep pace with the swipe-right kill shortcut.
        adjust(playerId, 'digErrors', 1)
      } else {
        setPendingError({ playerId, type: 'attack' })
      }
    }
  }

  function adjustPass(playerId: string, rating: number, autoScore = true) {
    snapshot()
    setSets(prev => prev.map((s, i) => {
      if (i !== currentSet) return s
      const ps = { ...s[playerId] }
      return { ...s, [playerId]: { ...ps, passRatingTotal: ps.passRatingTotal + rating, passAttempts: ps.passAttempts + 1 } }
    }))
    // A pass has now been recorded this rally — the enlarged serve-receive
    // buttons go back to normal size until we're next receiving.
    setAwaitingReceive(false)
    if (rating === 0 && autoScore) {
      setTheirScore(s => s + 1)
      // They keep (or regain) serve, so the next rally is another receive.
      setAwaitingReceive(true)
      if (weAreServing === true) {
        setWeAreServing(false)
        setServeLocked(false)
        resetServingRun()
      }
    }
  }

  function commitError(playerId: string, mainKey: keyof PlayerStats, subKey: keyof PlayerStats) {
    // snapshot is called inside adjust()
    adjust(playerId, mainKey, 1)
    setSets(prev => prev.map((s, i) => {
      if (i !== currentSet) return s
      const ps = { ...s[playerId] }
      return { ...s, [playerId]: { ...ps, [subKey]: (ps[subKey] as number) + 1 } }
    }))
    setPendingError(null)
  }

  function commitPassZero(playerId: string, subKey: keyof PlayerStats) {
    const isOverpass = subKey === 'passZeroOverpass'
    adjustPass(playerId, 0, !isOverpass)
    setSets(prev => prev.map((s, i) => {
      if (i !== currentSet) return s
      const ps = { ...s[playerId] }
      return { ...s, [playerId]: { ...ps, [subKey]: (ps[subKey] as number) + 1 } }
    }))
    setPendingError(null)
  }

  function recordServeAttempt(playerId: string) {
    adjust(playerId, 'serveAttempts', 1)
    setServeLocked(false)
  }

  function nextSet() {
    setCompletedSetScores(prev => [...prev, { our: ourScore, their: theirScore }])
    setSets(prev => [...prev, buildSetStats(players)])
    setCurrentSet(c => c + 1)
    setOurScore(0)
    setTheirScore(0)
    setOurTimeouts(0)
    setTheirTimeouts(0)
    setSubCount(0)
    setLiberoPair(null)
    setScoreRun(null)
    prevScoresRef.current = { our: 0, their: 0 }
    setServeLocked(weAreServing === true)
    setAwaitingReceive(weAreServing === false)
    setLastTimeout(null)
    setServingRun(0)
    setHistory([])
    setLastAutoAssist(null)
  }

  // Applies the coach's lineup choice (kept / restarted / cleared / a saved
  // lineup) after advancing to the new set.
  function goToNextSet(lineupChoice: 'keep' | 'clear' | 'restart' | SavedLineup) {
    nextSet()
    let newStart: (string | null)[]
    if (lineupChoice === 'clear') {
      newStart = [null, null, null, null, null, null]
      setRotation(newStart)
      setSetStartRotation(null)
    } else if (lineupChoice === 'restart') {
      newStart = setStartRotation ? [...setStartRotation] : [null, null, null, null, null, null]
      setRotation([...newStart])
      setSetStartRotation([...newStart])
    } else if (lineupChoice === 'keep') {
      newStart = [...rotation]
      setSetStartRotation(newStart)
    } else {
      newStart = [...lineupChoice.slots]
      setRotation(newStart)
      setSetStartRotation(newStart)
    }
    setLineupHistory(prev => [...prev, newStart])
    setDsInheritedSlots({})
    setShowSetLineupChoice(false)
  }

  function doSub(outSlot: number, inPlayerId: string) {
    const outPlayerId = rotation[outSlot]
    const outPlayer = players.find(p => p.id === outPlayerId)
    const inPlayer  = players.find(p => p.id === inPlayerId)
    const isLiberoSub = outPlayer?.position === 'libero' || inPlayer?.position === 'libero'

    // DS inherits the defensive display slot of whoever they're replacing in
    // the back row, so e.g. a DS covering for OPP shows at right back (P1)
    // instead of always defaulting to middle back (P6).
    setDsInheritedSlots(prev => {
      const next = { ...prev }
      // Clear override for the player leaving the court
      if (outPlayerId) delete next[outPlayerId]
      // Set override for the incoming DS if they're replacing a back-row player
      // whose base defensive slot differs from the DS default (P6)
      if (inPlayer?.position === 'ds' && outPlayer && !FRONT_ROW_SLOTS.has(outSlot)) {
        const outBase = getBaseSlot(effectivePosition(outPlayer), false)
        const dsBase  = getBaseSlot('ds', false) // = 5 (P6)
        if (outBase !== null && outBase !== dsBase) {
          next[inPlayerId] = outBase
        }
      }
      return next
    })

    assignPlayerToSlot(outSlot, inPlayerId)

    // Track libero pair so we can auto-swap them out when they reach P4
    if (inPlayer?.position === 'libero' && outPlayerId) {
      setLiberoPair({ liberoId: inPlayerId, partnerId: outPlayerId })
    } else if (outPlayer?.position === 'libero') {
      // Libero manually sent back to bench — clear the pair
      setLiberoPair(null)
    }

    if (!isLiberoSub && !recMode) {
      const next = subCount + 1
      setSubCount(next)
      if (next >= SUB_WARNING_AT) setShowSubAlert(true)
    }
    setSubbingOutSlot(null)
  }

  function startGame() {
    if (practiceMode) {
      if (!practiceName.trim() || players.length === 0) return
    } else {
      if (!opponent.trim() || players.length === 0 || weAreServing === null) return
    }
    setRotation([...preLineup])
    setSetStartRotation([...preLineup])
    setLineupHistory([[...preLineup]])
    setSets([buildSetStats(players)])
    setHistory([])
    setServeLocked(weAreServing === true)
    setAwaitingReceive(weAreServing === false)
    setGameStarted(true)
    onGameStartedChange?.(true)
  }

  function applyLineup(lineup: SavedLineup) {
    setPreLineup([...lineup.slots])
  }

  function saveCurrentLineup() {
    if (!saveLineupName.trim()) return
    const lineup: SavedLineup = {
      id: crypto.randomUUID(),
      name: saveLineupName.trim(),
      slots: [...preLineup],
    }
    const updated = [...savedLineups, lineup]
    setSavedLineups(updated)
    saveLineups(updated)
    setSaveLineupName('')
    setShowSaveForm(false)
  }

  function deleteLineup(id: string) {
    const updated = savedLineups.filter(l => l.id !== id)
    setSavedLineups(updated)
    saveLineups(updated)
  }

  function assignPreSlot(slot: number, playerId: string | null) {
    setPreLineup(prev => {
      const next = [...prev]
      if (playerId) {
        const existing = next.indexOf(playerId)
        if (existing !== -1) next[existing] = next[slot]
      }
      next[slot] = playerId
      return next
    })
    setPickingSlot(null)
  }

  function assignPlayerToSlot(slot: number, playerId: string | null) {
    snapshot()
    setRotation(prev => {
      const next = [...prev]
      if (playerId) {
        const existing = next.indexOf(playerId)
        if (existing !== -1) next[existing] = next[slot]
      }
      next[slot] = playerId
      return next
    })
    setAssigningSlot(null)
  }

  // Used by the Lineup & Rotations panel to save whichever 6 slots it's
  // currently showing (pre-match preLineup, or the live rotation) as a
  // reusable SavedLineup — same storage the pre-match builder already uses.
  function saveLineupNamed(name: string, slotsToSave: (string | null)[]) {
    const lineup: SavedLineup = { id: crypto.randomUUID(), name, slots: [...slotsToSave] }
    // Functional update so this is safe to call several times in the same
    // tick (e.g. importing multiple lineups from a sheet paste at once) —
    // each call then correctly builds on the previous one's result instead
    // of all of them reading the same stale `savedLineups` closure.
    setSavedLineups(prev => {
      const updated = [...prev, lineup]
      saveLineups(updated)
      return updated
    })
  }

  async function confirmEnd() {
    if (spectatorCode && !practiceMode) pushSpectatorState(spectatorCode, true)
    setSpectatorCode(null)
    if (practiceMode && onSavePractice) {
      let mergedSets = sets
      let mergedLabel = teamLabel.trim()

      if (pairCode && pairSide) {
        setEndingBusy(true)
        try {
          await fetch('/api/scrimmage-pair?action=push', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: pairCode, side: pairSide, teamLabel: teamLabel.trim(), sets }),
          })
          const res = await fetch(`/api/scrimmage-pair?action=pull&code=${pairCode}`)
          if (res.ok) {
            const json = await res.json() as {
              a: { teamLabel: string; sets: SetStats[] } | null
              b: { teamLabel: string; sets: SetStats[] } | null
            }
            const other = pairSide === 'A' ? json.b : json.a
            if (other) {
              const setCount = Math.max(sets.length, other.sets.length)
              mergedSets = Array.from({ length: setCount }, (_, i) => ({
                ...(other.sets[i] ?? {}),
                ...(sets[i] ?? {}),
              }))
              mergedLabel = [teamLabel.trim(), other.teamLabel].filter(Boolean).join(' + ') || mergedLabel
            }
          }
        } catch {
          // Offline / the other coach hasn't pushed yet — fall back to this
          // side's own stats rather than block saving.
        } finally {
          setEndingBusy(false)
        }
      }

      onSavePractice({
        id: crypto.randomUUID(),
        date: new Date().toISOString().split('T')[0],
        name: practiceName.trim(),
        teamLabel: mergedLabel,
        notes: practiceNotes.trim(),
        scrimmages: mergedSets,
        ...(zeroVsEighteen ? {
          drillType: 'zero_vs_eighteen' as const,
          zeroVsEighteen: {
            zeroTeam: zveZeroTeam ?? { name: '0-Side', playerIds: players.map(p => p.id) },
            eighteenTeam: zveEighteenTeam ?? { name: '18-Side', playerIds: [] },
            scoreGoal: ZVE_SCORE_GOAL, errorGoal: ZVE_ERROR_GOAL,
            score: ourScore, errors: theirScore,
            winner: zveWinner,
          },
        } : {}),
      })
    } else {
      const allSetScores = [...completedSetScores, { our: ourScore, their: theirScore }]
      const setsWon  = allSetScores.filter(s => s.our > s.their).length
      const setsLost = allSetScores.filter(s => s.their > s.our).length
      onSaveMatch({
        id: crypto.randomUUID(),
        date: new Date().toISOString().split('T')[0],
        tournament: tournament.trim(),
        opponent: opponent.trim(),
        ourScore: String(setsWon),
        theirScore: String(setsLost),
        sets,
        notes: '',
        setScores: allSetScores,
        lineups: lineupHistory,
        ...(matchType ? { matchType } : {}),
      })
    }
    setGameStarted(false)
    onGameStartedChange?.(false)
    setTournament('')
    setOpponent('')
    setPracticeName('')
    setTeamLabel('')
    setPracticeNotes('')
    setOurScore(0); setTheirScore(0)
    setOurTimeouts(0); setTheirTimeouts(0)
    setWeAreServing(null)
    setAwaitingReceive(false)
    setCurrentSet(0)
    setSets([buildSetStats(players)])
    setCompletedSetScores([])
    setRotation([null,null,null,null,null,null])
    setPreLineup([null,null,null,null,null,null])
    setLineupHistory([])
    setHistory([])
    setPositionOverrides({})
    setDsInheritedSlots({})
    setSetStartRotation(null)
    setMatchType(null)
    setSubCount(0)
    setLiberoPair(null)
    setScoreRun(null)
    setStreakAlert(null)
    setJinxAlert(null)
    setLastAutoAssist(null)
    setSetCompleteAlert(false)
    prevScoresRef.current = { our: 0, their: 0 }
    setServingRun(0)
    setShowEndDialog(false)
    unpairScrimmage()
  }

  const setStats = sets[currentSet]
  const onCourtIds = new Set(rotation.filter(Boolean) as string[])
  const benchPlayers = players.filter(p => !onCourtIds.has(p.id))

  // Show base/functional positions once the ball is live; show strict
  // rotational order whenever overlap rules actually apply — our own brief
  // pre-serve window, and the whole time we're waiting to receive serve
  // (from the moment they score until our first pass is recorded this
  // rally), since that's exactly the window where receiving out of order
  // would be an illegal rotation.
  const showBasePositions = weAreServing === false
    ? !awaitingReceive
    : !(serveLocked && weAreServing === true)
  const displaySlots: (number | null)[] = [null, null, null, null, null, null]
  if (showBasePositions) {
    rotation.forEach((playerId, trueSlot) => {
      if (!playerId) return
      const player = players.find(p => p.id === playerId)
      // DS inherits the defensive slot of whoever they replaced (if set)
      const base = dsInheritedSlots[playerId] !== undefined
        ? dsInheritedSlots[playerId]
        : player ? getBaseSlot(effectivePosition(player), FRONT_ROW_SLOTS.has(trueSlot)) : null
      const gridSlot = base !== null ? base : trueSlot
      displaySlots[gridSlot] = trueSlot
    })
  } else {
    for (let i = 0; i < 6; i++) displaySlots[i] = i
  }

  // ── Pre-match screen ──────────────────────────────────────────────────────
  const preOnCourtIds = new Set(preLineup.filter(Boolean) as string[])
  const preOnCourtCount = preOnCourtIds.size

  if (!gameStarted) {
    return (
      <div className="overflow-y-auto p-4 max-w-lg mx-auto flex flex-col gap-5 pb-8">
        <div className="text-center mt-3">
          <p className="text-vr-400 text-xs font-bold uppercase tracking-widest mb-1">{teamName} Volleyball</p>
          <h2 className="text-3xl font-bold text-white">{practiceMode ? 'New Scrimmage' : 'New Match'}</h2>
        </div>

        {players.length === 0 && (
          <p className="text-yellow-400 text-center text-sm bg-yellow-900/20 rounded-xl p-3">
            Add players to your roster first.
          </p>
        )}

        {practiceMode ? (
          <>
            {/* Practice name */}
            <div>
              <label className="block text-gray-300 text-sm mb-1">Session Name</label>
              <input
                className="w-full bg-navy-700 border border-white/20 rounded-xl px-4 py-4 text-white text-xl outline-none focus:border-pb-500"
                placeholder="e.g. Pre-tournament scrimmage"
                value={practiceName}
                onChange={e => setPracticeName(e.target.value)}
              />
            </div>

            {/* Team label for two-coach tracking */}
            <div>
              <label className="block text-gray-300 text-sm mb-1">
                Team Side <span className="text-gray-500 text-xs">(optional — for two-coach tracking)</span>
              </label>
              <div className="grid grid-cols-3 gap-2">
                {['', 'Black', 'White'].map(side => (
                  <button key={side} onClick={() => setTeamLabel(side)}
                    className={`tap-btn py-3 rounded-xl font-bold text-sm border-2 transition-colors ${
                      teamLabel === side ? 'bg-vr-700 border-vr-400 text-white' : 'bg-navy-700 border-white/10 text-gray-400'
                    }`}>
                    {side === '' ? 'All Players' : `Team ${side}`}
                  </button>
                ))}
              </div>
              {teamLabel && (
                <p className="text-gray-500 text-xs mt-2">
                  📱 Two coaches can each track one team — pair below to merge your stats automatically, or just match the session name on both iPads.
                </p>
              )}
            </div>

            {/* Pair with another iPad */}
            <div>
              <label className="block text-gray-300 text-sm mb-1">
                Pair With Another iPad <span className="text-gray-500 text-xs">(optional — merges both coaches' stats when either of you ends the scrimmage)</span>
              </label>
              {!pairCode ? (
                pairStep === 'choose' ? (
                  <div className="grid grid-cols-2 gap-2">
                    <button onClick={createPairedScrimmage} disabled={pairBusy}
                      className="tap-btn py-3 rounded-xl font-bold text-sm border-2 bg-navy-700 border-white/10 text-gray-300 disabled:opacity-50">
                      Create Session
                    </button>
                    <button onClick={() => { setPairStep('join'); setPairError('') }} disabled={pairBusy}
                      className="tap-btn py-3 rounded-xl font-bold text-sm border-2 bg-navy-700 border-white/10 text-gray-300 disabled:opacity-50">
                      Join Session
                    </button>
                  </div>
                ) : (
                  <div className="flex gap-2">
                    <input
                      className="flex-1 bg-navy-700 border border-white/20 rounded-xl px-3 py-3 text-white text-lg tracking-[0.15em] text-center uppercase outline-none focus:border-pb-500"
                      placeholder="CODE" maxLength={8}
                      value={pairJoinInput}
                      onChange={e => setPairJoinInput(e.target.value)}
                    />
                    <button onClick={joinPairedScrimmage} disabled={pairBusy || !pairJoinInput.trim()}
                      className="tap-btn px-5 rounded-xl font-bold text-sm bg-vr-700 text-white disabled:opacity-50">
                      Join
                    </button>
                    <button onClick={() => setPairStep('choose')} className="tap-btn text-gray-500 text-xs px-2">←</button>
                  </div>
                )
              ) : (
                <div className="flex items-center gap-2 bg-navy-700 border border-vr-500/40 rounded-xl px-3 py-2.5">
                  <span className="text-green-400 text-xs">🔗</span>
                  <span className="text-white text-sm font-bold">Paired · code {pairCode}</span>
                  <button onClick={unpairScrimmage} className="tap-btn ml-auto text-gray-500 text-xs underline">Unpair</button>
                </div>
              )}
              {pairError && <p className="text-red-400 text-xs mt-1.5">{pairError}</p>}
              {pairCode && (
                <p className="text-gray-500 text-xs mt-2">
                  {pairSide === 'A'
                    ? "Share this code with the other coach's iPad — they tap \"Join Session\" and enter it."
                    : "Joined! When either of you ends the scrimmage, both sides' stats combine into one session."}
                </p>
              )}
            </div>

            {/* Notes */}
            <div>
              <label className="block text-gray-300 text-sm mb-1">Notes <span className="text-gray-500">(optional)</span></label>
              <input
                className="w-full bg-navy-700 border border-white/20 rounded-xl px-4 py-2 text-white text-sm outline-none focus:border-pb-500"
                placeholder="e.g. Working on serve receive"
                value={practiceNotes}
                onChange={e => setPracticeNotes(e.target.value)}
              />
            </div>
          </>
        ) : (
          <>
            {/* Tournament */}
            <div>
              <label className="block text-gray-300 text-sm mb-1">Tournament <span className="text-gray-500">(optional)</span></label>
              <input
                className="w-full bg-navy-700 border border-white/20 rounded-xl px-4 py-3 text-white text-base outline-none focus:border-pb-500"
                placeholder="e.g. Spring Kickoff Classic"
                value={tournament}
                onChange={e => setTournament(e.target.value)}
              />
            </div>

            {/* Match type */}
            <div>
              <label className="block text-gray-300 text-sm mb-1.5">Match Type <span className="text-gray-500">(optional)</span></label>
              <div className="grid grid-cols-2 gap-2">
                {(['pool', 'bracket'] as const).map(t => (
                  <button key={t} onClick={() => setMatchType(matchType === t ? null : t)}
                    className={`tap-btn py-2.5 rounded-xl font-semibold text-sm border transition-colors ${
                      matchType === t
                        ? t === 'pool' ? 'bg-pb-700 border-pb-500 text-white' : 'bg-vr-700 border-vr-500 text-white'
                        : 'bg-navy-700 border-white/10 text-gray-400'
                    }`}>
                    {t === 'pool' ? '🌊 Pool Play' : '🏆 Bracket Play'}
                  </button>
                ))}
              </div>
            </div>

            {/* Opponent */}
            <div>
              <label className="block text-gray-300 text-sm mb-1">Opponent</label>
              <input
                className="w-full bg-navy-700 border border-white/20 rounded-xl px-4 py-4 text-white text-xl outline-none focus:border-pb-500"
                placeholder="e.g. Lincoln 14U"
                value={opponent}
                onChange={e => setOpponent(e.target.value)}
              />
            </div>

            {/* Who serves first? */}
            <div>
              <label className="block text-gray-300 text-sm mb-2">Who serves first?</label>
              <div className="grid grid-cols-2 gap-3">
                <button onClick={() => setWeAreServing(true)}
                  className={`tap-btn py-4 rounded-2xl font-bold text-base border-2 flex flex-col items-center gap-1 transition-colors ${
                    weAreServing === true ? 'bg-vr-700 border-vr-400 text-white' : 'bg-navy-700 border-white/10 text-gray-400'
                  }`}>
                  <span className="text-2xl">🏐</span>
                  <span>We Serve</span>
                </button>
                <button onClick={() => setWeAreServing(false)}
                  className={`tap-btn py-4 rounded-2xl font-bold text-base border-2 flex flex-col items-center gap-1 transition-colors ${
                    weAreServing === false ? 'bg-navy-600 border-gray-400 text-white' : 'bg-navy-700 border-white/10 text-gray-400'
                  }`}>
                  <span className="text-2xl">🏐</span>
                  <span>They Serve</span>
                </button>
              </div>
            </div>
          </>
        )}

        {/* ── LINEUP BUILDER ─────────────────────────────────────────────── */}
        <div>
          <div className="flex items-center justify-between mb-2">
            <label className="text-gray-300 text-sm font-medium">
              Starting Lineup <span className="text-gray-500 text-xs">({preOnCourtCount}/6 set)</span>
            </label>
            <div className="flex gap-2">
              <button onClick={() => setShowLineupPlanner(true)}
                className="tap-btn text-vr-300 text-xs border border-vr-600/40 px-2 py-1 rounded-lg font-bold">
                📋 Rotations &amp; Suggestions
              </button>
              <button onClick={() => setPreLineup([null,null,null,null,null,null])}
                className="tap-btn text-gray-500 text-xs border border-white/10 px-2 py-1 rounded-lg">
                Clear
              </button>
            </div>
          </div>

          {/* Saved lineups row */}
          {savedLineups.length > 0 && (
            <div className="mb-3">
              <p className="text-gray-500 text-xs mb-1.5">Saved lineups — tap to load</p>
              <div className="flex flex-wrap gap-2">
                {savedLineups.map(l => (
                  <div key={l.id} className="flex items-center gap-1">
                    <button onClick={() => applyLineup(l)}
                      className="tap-btn bg-navy-700 border border-vr-600/40 text-vr-300 text-xs font-semibold px-3 py-1.5 rounded-xl">
                      {l.name}
                    </button>
                    <button onClick={() => deleteLineup(l.id)}
                      className="tap-btn text-gray-600 text-xs w-5 h-5 flex items-center justify-center rounded-full hover:text-red-400">
                      ×
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Court diagram — 2 rows × 3 cols mirroring actual layout */}
          <div className="bg-navy-800 border border-white/10 rounded-2xl p-3">
            {/* Net */}
            <div className="flex items-center gap-2 mb-2">
              <div className="flex-1 h-px bg-pb-600/40" />
              <span className="text-pb-500/60 text-[10px] font-bold uppercase tracking-widest">Net</span>
              <div className="flex-1 h-px bg-pb-600/40" />
            </div>

            {/* Front row: P4 P3 P2 */}
            <div className="grid grid-cols-3 gap-2 mb-2">
              {[3, 2, 1].map(slotIdx => {
                const pid = preLineup[slotIdx]
                const p = players.find(pl => pl.id === pid)
                const isServer = slotIdx === 0 && weAreServing === true
                return (
                  <button key={slotIdx} onClick={() => setPickingSlot(slotIdx)}
                    className={`tap-btn rounded-xl p-2 min-h-[72px] flex flex-col items-center justify-center border-2 transition-colors ${
                      p ? 'bg-navy-700 border-vr-500/50' : 'bg-navy-900/60 border-dashed border-white/10'
                    } ${isServer ? 'border-yellow-400/70' : ''}`}>
                    <span className="text-white/20 text-[10px] mb-1">P{slotIdx + 1}</span>
                    {p ? (
                      <>
                        <span className="text-pb-400 font-black text-sm">#{p.number}</span>
                        <span className="text-white text-xs font-medium truncate w-full text-center leading-tight mt-0.5">{p.name.split(' ')[0]}</span>
                        <span className={`text-[9px] font-bold px-1 py-0.5 rounded-full text-white mt-0.5 ${POSITION_COLORS[p.position]}`}>
                          {POSITION_LABELS[p.position]}
                        </span>
                        {isServer && <span className="text-yellow-400 text-[10px] mt-0.5">server</span>}
                      </>
                    ) : (
                      <span className="text-white/20 text-lg">+</span>
                    )}
                  </button>
                )
              })}
            </div>

            {/* Back row: P5 P6 P1 */}
            <div className="grid grid-cols-3 gap-2">
              {[4, 5, 0].map(slotIdx => {
                const pid = preLineup[slotIdx]
                const p = players.find(pl => pl.id === pid)
                const isServer = slotIdx === 0 && weAreServing === true
                return (
                  <button key={slotIdx} onClick={() => setPickingSlot(slotIdx)}
                    className={`tap-btn rounded-xl p-2 min-h-[72px] flex flex-col items-center justify-center border-2 transition-colors ${
                      p ? 'bg-navy-700 border-vr-500/50' : 'bg-navy-900/60 border-dashed border-white/10'
                    } ${isServer ? 'border-yellow-400/70' : ''}`}>
                    <span className="text-white/20 text-[10px] mb-1">P{slotIdx + 1}</span>
                    {p ? (
                      <>
                        <span className="text-pb-400 font-black text-sm">#{p.number}</span>
                        <span className="text-white text-xs font-medium truncate w-full text-center leading-tight mt-0.5">{p.name.split(' ')[0]}</span>
                        <span className={`text-[9px] font-bold px-1 py-0.5 rounded-full text-white mt-0.5 ${POSITION_COLORS[p.position]}`}>
                          {POSITION_LABELS[p.position]}
                        </span>
                        {isServer && <span className="text-yellow-400 text-[10px] mt-0.5">server</span>}
                      </>
                    ) : (
                      <span className="text-white/20 text-lg">+</span>
                    )}
                  </button>
                )
              })}
            </div>

            <p className="text-center text-gray-600 text-[10px] mt-2">Tap any slot to assign a player · P1 = server</p>
          </div>

          {/* Save lineup controls */}
          {!showSaveForm ? (
            <button onClick={() => setShowSaveForm(true)}
              className="tap-btn mt-2 w-full border border-white/10 text-gray-400 text-sm py-2 rounded-xl">
              + Save this lineup for later
            </button>
          ) : (
            <div className="mt-2 flex gap-2">
              <input
                className="flex-1 bg-navy-700 border border-white/20 rounded-xl px-3 py-2 text-white text-sm outline-none focus:border-pb-500"
                placeholder="Lineup name (e.g. Base Rotation)"
                value={saveLineupName}
                onChange={e => setSaveLineupName(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && saveCurrentLineup()}
              />
              <button onClick={saveCurrentLineup}
                className="tap-btn bg-vr-600 text-white text-sm font-bold px-4 rounded-xl">
                Save
              </button>
              <button onClick={() => setShowSaveForm(false)}
                className="tap-btn text-gray-500 text-sm px-2">
                ✕
              </button>
            </div>
          )}
        </div>

        <button
          disabled={practiceMode
            ? (!practiceName.trim() || players.length === 0)
            : (!opponent.trim() || players.length === 0 || weAreServing === null)}
          onClick={startGame}
          className="tap-btn w-full bg-vr-600 disabled:opacity-40 text-white font-bold py-5 rounded-2xl text-xl"
        >
          {practiceMode ? 'Start Scrimmage' : 'Start Match'}
        </button>

        {/* ── PLAYER PICKER SHEET ──────────────────────────────────────────── */}
        {pickingSlot !== null && (
          <div className="fixed inset-0 z-50 flex items-end bg-black/70" onClick={() => setPickingSlot(null)}>
            <div className="w-full bg-navy-800 border-t border-white/10 rounded-t-2xl p-4 max-h-[70vh] overflow-y-auto overscroll-y-contain" onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-white font-bold text-lg">Assign to P{pickingSlot + 1}</h3>
                <button onClick={() => setPickingSlot(null)} className="text-gray-400 text-2xl tap-btn">×</button>
              </div>
              <button onClick={() => assignPreSlot(pickingSlot, null)}
                className="tap-btn w-full bg-navy-700 border border-red-500/20 rounded-xl p-3 text-left text-red-400 text-sm mb-2">
                Remove / leave empty
              </button>
              {players.map(p => {
                const isInLineup = preOnCourtIds.has(p.id) && preLineup[pickingSlot] !== p.id
                return (
                  <button key={p.id} onClick={() => assignPreSlot(pickingSlot, p.id)}
                    className={`tap-btn w-full border rounded-xl p-3 flex items-center gap-3 mb-1.5 ${
                      preLineup[pickingSlot] === p.id ? 'bg-vr-800 border-vr-500' : 'bg-navy-700 border-white/10'
                    }`}>
                    <span className="text-pb-400 font-bold text-base">#{p.number}</span>
                    <span className="text-white font-medium flex-1">{p.name}</span>
                    <span className={`text-xs font-bold px-2 py-0.5 rounded-full text-white ${POSITION_COLORS[p.position]}`}>
                      {POSITION_LABELS[p.position]}
                    </span>
                    {isInLineup && (
                      <span className="text-yellow-500 text-xs">
                        P{preLineup.indexOf(p.id) + 1}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {showLineupPlanner && (
          <LineupPlanner
            players={players}
            matches={matches}
            slots={preLineup}
            onAssign={assignPreSlot}
            effectivePositionOf={p => p.position}
            savedLineups={savedLineups}
            onSaveLineup={saveLineupNamed}
            onDeleteLineup={deleteLineup}
            tournamentName={practiceMode ? practiceName : tournament}
            onClose={() => setShowLineupPlanner(false)}
          />
        )}
      </div>
    )
  }

  // ── Live match view ───────────────────────────────────────────────────────
  return (
    <div className="flex flex-col h-full bg-navy-900 select-none">

      {/* ── ROTATION TOAST ───────────────────────────────────────────────── */}
      {rotationToast && (
        <div className="absolute top-28 left-1/2 -translate-x-1/2 z-50 bg-vr-600 text-white font-bold px-5 py-2 rounded-full text-sm shadow-lg animate-bounce pointer-events-none">
          ⟳ Rotation! New server in P1
        </div>
      )}
      {liberoToast && (
        <div className="absolute top-40 left-1/2 -translate-x-1/2 z-50 bg-pb-600 text-white font-bold px-5 py-2 rounded-full text-sm shadow-lg animate-bounce pointer-events-none">
          ↕ Libero out — partner back in P4
        </div>
      )}

      {/* ── SCOREBOARD ───────────────────────────────────────────────────── */}
      <div className="bg-navy-800 border-b border-white/10 px-3 py-2 shrink-0">
        <div className="flex items-center gap-2">

          {/* Viking Roots */}
          <div className="flex-1 flex flex-col items-center">
            <div className="flex items-center gap-1 flex-wrap justify-center">
              {weAreServing && <span className="text-sm animate-pulse">🏐</span>}
              <p className={`text-xs font-bold tracking-wide ${weAreServing ? 'text-pb-300' : 'text-pb-400/60'}`}>
                {zeroVsEighteen ? '0-SIDE' : teamName.toUpperCase()}
              </p>
              {scoreRun?.team === 'us' && scoreRun.count >= 3 && (
                <span className="text-[10px] font-black bg-pb-900/60 border border-pb-500/50 text-pb-300 px-1.5 py-0.5 rounded-full">
                  🔥{scoreRun.count}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 mt-0.5">
              <div className="flex gap-1">
                {[0,1].map(i => (
                  <button key={i} onClick={() => {
                    const next = ourTimeouts === i+1 ? i : i+1
                    if (next > ourTimeouts) setLastTimeout({ team: 'us', takenAt: Date.now() })
                    setOurTimeouts(next)
                  }}
                    className={`tap-btn w-3 h-3 rounded-full border ${i < ourTimeouts ? 'bg-vr-500 border-vr-400' : 'bg-transparent border-white/30'}`} />
                ))}
              </div>
              <button onClick={addOurPoint}
                className="tap-btn text-4xl font-black text-white leading-none w-14 text-center">
                {String(ourScore).padStart(2, '0')}
              </button>
              <button onClick={() => {
                snapshot()
                setOurScore(s => Math.max(0, s - 1))
                if (weAreServing === true && servingRun === 0) {
                  setRotation(prev => undoRotate(prev))
                  setWeAreServing(false)
                  setAwaitingReceive(true)
                }
              }}
                className="tap-btn text-gray-600 text-xs px-1">−</button>
            </div>
            {zeroVsEighteen && <p className="text-gray-500 text-[9px] mt-0.5">of {ZVE_SCORE_GOAL}</p>}
          </div>

          {/* Center */}
          <div className="flex flex-col items-center shrink-0 px-1">
            <div className="flex gap-1 mb-1">
              {sets.map((_, i) => (
                <button key={i} onClick={() => setCurrentSet(i)}
                  className={`tap-btn w-7 h-7 rounded-lg text-xs font-bold ${i === currentSet ? 'bg-vr-600 text-white' : 'bg-navy-600 text-gray-400'}`}>
                  S{i+1}
                </button>
              ))}
              <button onClick={() => setShowSetLineupChoice(true)} className="tap-btn w-7 h-7 rounded-lg text-xs font-bold bg-navy-600 text-gray-400 border border-white/10">+</button>
            </div>
            <span className="text-gray-500 text-base font-bold leading-none">VS</span>
          </div>

          {/* Opponent */}
          <div className="flex-1 flex flex-col items-center">
            <div className="flex items-center gap-1 flex-wrap justify-center">
              <p className={`text-xs font-bold tracking-wide truncate ${!weAreServing ? 'text-gray-300' : 'text-gray-500'}`}>
                {zeroVsEighteen ? 'ERRORS' : opponent.toUpperCase()}
              </p>
              {weAreServing === false && <span className="text-sm animate-pulse">🏐</span>}
              {scoreRun?.team === 'them' && scoreRun.count >= 3 && (
                <span className="text-[10px] font-black bg-red-900/60 border border-red-500/50 text-red-300 px-1.5 py-0.5 rounded-full">
                  🔥{scoreRun.count}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 mt-0.5">
              <button onClick={() => {
                snapshot()
                setTheirScore(s => Math.max(0, s - 1))
                if (weAreServing === false && servingRun === 0) {
                  setWeAreServing(true)
                  setAwaitingReceive(false)
                }
              }}
                className="tap-btn text-gray-600 text-xs px-1">−</button>
              <button onClick={zeroVsEighteen ? undefined : addTheirPoint} disabled={zeroVsEighteen}
                className="tap-btn text-4xl font-black text-white leading-none w-14 text-center disabled:cursor-default">
                {String(theirScore).padStart(2, '0')}
              </button>
              <div className="flex gap-1">
                {[0,1].map(i => (
                  <button key={i} onClick={() => {
                    const next = theirTimeouts === i+1 ? i : i+1
                    if (next > theirTimeouts) setLastTimeout({ team: 'them', takenAt: Date.now() })
                    setTheirTimeouts(next)
                  }}
                    className={`tap-btn w-3 h-3 rounded-full border ${i < theirTimeouts ? 'bg-gray-400 border-gray-300' : 'bg-transparent border-white/30'}`} />
                ))}
              </div>
            </div>
            {zeroVsEighteen && <p className="text-gray-500 text-[9px] mt-0.5">of {ZVE_ERROR_GOAL}</p>}
          </div>

          <div className="flex flex-col gap-1 shrink-0">
            {isPro && !practiceMode && (
              <button onClick={() => spectatorCode ? setShowShareModal(true) : startSpectatorShare()}
                className={`tap-btn text-xs font-bold px-2 py-1 rounded-lg ${
                  spectatorCode ? 'bg-pb-700 text-white' : 'bg-navy-600 border border-white/10 text-gray-400'
                }`}>
                {spectatorCode ? '📡 Live' : '📡'}
              </button>
            )}
            <button onClick={() => setShowEndDialog(true)}
              className="tap-btn bg-green-800 text-white text-xs font-bold px-2 py-2 rounded-lg">
              END
            </button>
          </div>
        </div>
      </div>

      {zeroVsEighteen && zveWinner && (
        <div className={`px-3 py-2 text-center text-sm font-bold shrink-0 ${
          zveWinner === 'zero' ? 'bg-green-900/40 border-b border-green-600/50 text-green-300' : 'bg-red-900/30 border-b border-red-600/40 text-red-300'
        }`}>
          {zveWinner === 'zero' ? `🏆 0-side wins! Reached ${ZVE_SCORE_GOAL} points first.` : `🏆 18-side wins! 0-side hit ${ZVE_ERROR_GOAL} errors.`}
        </div>
      )}

      {/* ── SERVE TOGGLE + UNDO + ROTATION ────────────────────────────────── */}
      <div className="bg-navy-800/60 border-b border-white/5 px-3 py-1.5 flex items-center gap-2 shrink-0">
        {/* Serve toggle */}
        <button
          onClick={() => {
            const next = !weAreServing
            setWeAreServing(next)
            setServeLocked(next)
            setAwaitingReceive(!next)
          }}
          className={`tap-btn px-3 py-1 rounded-lg text-xs font-bold border ${
            weAreServing ? 'bg-vr-700 border-vr-500 text-white' : 'bg-navy-600 border-white/10 text-gray-400'
          }`}
        >
          {weAreServing ? '🏐 Our Serve' : '🏐 Their Serve'}
        </button>

        <button onClick={() => { snapshot(); setRotation(prev => checkLiberoRotation(doRotate(prev), liberoPair)) }}
          className="tap-btn bg-navy-600 border border-white/10 px-3 py-1 rounded-lg text-gray-300 text-xs font-bold">
          ⟳ Rotate
        </button>

        <button onClick={() => { snapshot(); setRotation(prev => undoRotate(prev)) }}
          title="Rotate the lineup back one position — e.g. to line up your first server when receiving"
          className="tap-btn bg-navy-600 border border-white/10 px-3 py-1 rounded-lg text-gray-300 text-xs font-bold">
          ⟲ Rotate Back
        </button>

        <button onClick={() => setShowRotationEditor(r => !r)}
          className={`tap-btn px-3 py-1 rounded-lg text-xs font-bold border ${showRotationEditor ? 'bg-vr-700 border-vr-500 text-white' : 'bg-navy-600 border-white/10 text-gray-300'}`}>
          ✎ Edit
        </button>

        <button onClick={() => setShowLineupPlanner(true)}
          className="tap-btn bg-navy-600 border border-white/10 px-3 py-1 rounded-lg text-gray-300 text-xs font-bold">
          📋 Lineup
        </button>

        {recMode ? (
          <div className="px-3 py-1 rounded-lg text-xs font-bold border bg-green-900/30 border-green-600/40 text-green-300">
            REC
          </div>
        ) : (
          <div className={`px-3 py-1 rounded-lg text-xs font-bold border ${subCount >= SUB_WARNING_AT ? 'bg-red-900/40 border-red-500/60 text-red-300' : 'bg-navy-600 border-white/10 text-gray-400'}`}>
            Subs {subCount}/{MAX_SUBS}
          </div>
        )}

        <button
          onClick={() => setShowLiveStats(true)}
          className="tap-btn bg-navy-600 border border-white/10 px-3 py-1 rounded-lg text-gray-300 text-xs font-bold"
        >
          📊 Stats
        </button>

        {/* Undo */}
        <button
          onClick={undo}
          disabled={history.length === 0}
          className="tap-btn ml-auto bg-navy-600 border border-white/10 disabled:opacity-30 px-3 py-1 rounded-lg text-gray-300 text-xs font-bold flex items-center gap-1"
        >
          ↩ Undo
          {history.length > 0 && (
            <span className="bg-vr-600 text-white text-[9px] rounded-full w-4 h-4 flex items-center justify-center font-bold">
              {history.length}
            </span>
          )}
        </button>
      </div>

      {/* ── AUTO-SCORE LEGEND ─────────────────────────────────────────────── */}
      <div className="bg-navy-900 border-b border-white/5 px-3 py-1 flex items-center gap-3 text-[10px] shrink-0">
        <span className="text-gray-600">Auto:</span>
        <span className="text-green-400">KILL/ACE/BS → +1 us</span>
        <span className="text-red-400">ERR/SE/DE/Pass 0 → +1 them</span>
        <span className={`ml-auto font-bold whitespace-nowrap ${showBasePositions ? 'text-pb-400' : 'text-vr-400'}`}>
          {showBasePositions ? '⛹ Base' : '🔢 Rotation'}
        </span>
      </div>

      {/* ── AUTO-ASSIST QUICK-SWAP TOAST ──────────────────────────────────── */}
      {lastAutoAssist && (() => {
        const hitter = players.find(p => p.id === lastAutoAssist.hitterId)
        const assister = players.find(p => p.id === lastAutoAssist.assisterId)
        const alternates = players.filter(p =>
          rotation.includes(p.id) && p.id !== lastAutoAssist.hitterId && p.id !== lastAutoAssist.assisterId
        )
        return (
          <div className="bg-vr-900/60 border-b border-vr-600/30 px-3 py-1.5 flex items-center gap-2 text-xs shrink-0 overflow-x-auto">
            <span className="text-gray-400 shrink-0">Kill #{hitter?.number}</span>
            <span className="text-gray-600 shrink-0">→</span>
            <span className="text-white font-bold shrink-0">Assist #{assister?.number}</span>
            {alternates.length > 0 && (
              <>
                <span className="text-gray-600 shrink-0">not right?</span>
                <div className="flex items-center gap-1 shrink-0">
                  {alternates.map(p => (
                    <button key={p.id} onClick={() => reassignAssist(p.id)}
                      className="tap-btn bg-navy-700 border border-white/10 rounded-lg px-2 py-0.5 text-gray-300 text-[11px] font-semibold">
                      #{p.number}
                    </button>
                  ))}
                </div>
              </>
            )}
            <button onClick={() => setLastAutoAssist(null)} className="tap-btn ml-auto text-gray-600 shrink-0">✕</button>
          </div>
        )
      })()}

      {/* ── COURT GRID ────────────────────────────────────────────────────── */}
      <div className="flex-1 overflow-y-auto overscroll-contain p-2">
        <div className="grid grid-rows-2 gap-2 mb-2">
          {COURT_LAYOUT.map((row, rowIdx) => (
            <div key={rowIdx} className="grid grid-cols-3 gap-2">
              {row.map((gridSlot) => {
                const slotIdx = displaySlots[gridSlot] ?? gridSlot
                const playerId = rotation[slotIdx]
                const player = players.find(p => p.id === playerId)
                const ps = playerId ? setStats[playerId] : null
                const posLabel = POSITION_NUMS[slotIdx]
                const isServer = slotIdx === 0 && weAreServing === true
                const isExpanded = expandedPlayer === playerId

                if (!playerId || !player || !ps) {
                  return (
                    <button key={gridSlot}
                      onClick={() => { setAssigningSlot(slotIdx); setShowRotationEditor(true) }}
                      className="tap-btn bg-navy-800/60 border-2 border-dashed border-white/10 rounded-2xl p-3 flex flex-col items-center justify-center min-h-[160px]">
                      <span className="text-white/20 text-2xl mb-1">+</span>
                      <span className="text-white/20 text-xs">{posLabel}</span>
                    </button>
                  )
                }

                const isServeLocked = serveLocked && weAreServing === true
                const isLocked = isServeLocked && !isServer
                const swipeEnabled = !isLocked && !(isServer && isServeLocked)
                const dragDx = swipeState?.playerId === playerId ? swipeState.dx : 0

                return (
                  <div key={gridSlot}
                    className={`relative border rounded-2xl overflow-hidden flex flex-col transition-opacity ${
                      isLocked ? 'opacity-40' : ''
                    } ${
                      isServer
                        ? 'bg-vr-900/60 border-vr-500/60'
                        : isExpanded
                          ? 'bg-navy-700 border-vr-500/40'
                          : 'bg-navy-700 border-white/10'
                    }`}
                    style={swipeEnabled ? { touchAction: 'pan-y' } : undefined}
                    onPointerDown={swipeEnabled ? e => handleSwipeStart(e, playerId) : undefined}
                    onPointerMove={swipeEnabled ? e => handleSwipeMove(e, playerId) : undefined}
                    onPointerUp={swipeEnabled ? () => handleSwipeEnd(playerId) : undefined}
                    onPointerCancel={swipeEnabled ? () => handleSwipeEnd(playerId) : undefined}>

                    {/* Swipe reveal — right = KILL, left = attack ERROR (front row) or DIG ERROR (back row) */}
                    {swipeEnabled && dragDx !== 0 && (
                      <div className={`absolute inset-0 flex items-center ${dragDx > 0 ? 'justify-start bg-green-800/70' : 'justify-end bg-red-900/70'}`}>
                        <span className={`text-white font-black text-xs px-3 ${dragDx > 0 ? '' : 'ml-auto'}`}
                          style={{ opacity: Math.min(1, Math.abs(dragDx) / SWIPE_THRESHOLD) }}>
                          {dragDx > 0 ? '✓ KILL' : FRONT_ROW_SLOTS.has(slotIdx) ? 'ATK ERR ✗' : 'DIG ERR ✗'}
                        </span>
                      </div>
                    )}

                    <div className="flex flex-col"
                      style={{
                        transform: `translateX(${dragDx}px)`,
                        transition: dragDx === 0 ? 'transform 0.2s ease-out' : 'none',
                      }}>

                    {/* Card header */}
                    <div className={`flex items-center gap-2 px-2.5 pt-2 pb-1.5 border-b border-white/5 ${isServer ? 'bg-vr-800/40' : ''}`}>
                      <div className={`w-8 h-8 rounded-full border flex items-center justify-center shrink-0 ${isServer ? 'bg-vr-600 border-vr-400' : 'bg-vr-800 border-vr-500/40'}`}>
                        <span className="text-pb-400 font-black text-sm">#{player.number}</span>
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1">
                          {isServer && <span className="text-xs">🏐</span>}
                          <p className="text-white font-bold text-sm leading-tight truncate">{player.name}</p>
                        </div>
                        <button onClick={() => setPositionPickerFor(player.id)}
                          className={`tap-btn text-xs font-bold px-1.5 py-0.5 rounded-full text-white ${POSITION_COLORS[effectivePosition(player)]} ${
                            positionOverrides[player.id] ? 'ring-1 ring-yellow-300/70' : ''
                          }`}>
                          {POSITION_LABELS[effectivePosition(player)]}
                        </button>
                      </div>
                      <div className="flex flex-col items-center gap-1 shrink-0">
                        <span className="text-white/20 text-[10px]">{posLabel}</span>
                        <button
                          onClick={() => setSubbingOutSlot(slotIdx)}
                          className="tap-btn bg-pb-700/50 border border-pb-500/40 text-pb-300 text-[10px] font-bold px-2 py-0.5 rounded-lg leading-tight">
                          SUB
                        </button>
                        <button onClick={() => setExpandedPlayer(isExpanded ? null : playerId)}
                          className={`tap-btn text-[10px] ${isExpanded ? 'text-vr-400' : 'text-gray-600'}`}>
                          {isExpanded ? '▲' : '▼'}
                        </button>
                      </div>
                    </div>

                    {/* Stat chips — replaced by SERVE button when this player is serving and locked */}
                    {isServer && isServeLocked ? (
                      <div className="flex-1 flex items-center justify-center px-2 py-3">
                        <button
                          onClick={() => recordServeAttempt(playerId)}
                          className="tap-btn w-full py-3 rounded-xl bg-vr-700 border-2 border-vr-400 text-white font-black text-sm tracking-wide">
                          🏐 SERVE
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className={`px-2 pt-1.5 pb-1 flex flex-col gap-1 ${isLocked ? 'pointer-events-none' : ''}`}>
                          {CHIP_ROWS.map((row, ri) => (
                            <div key={ri} className={`grid gap-1 ${row.length === 2 ? 'grid-cols-2' : row.length === 3 ? 'grid-cols-3' : 'grid-cols-4'}`}>
                              {row.map(chip => (
                                <button key={chip.key}
                                  onClick={() => {
                                    if (chip.isErrorTrigger) {
                                      setPendingError({ playerId, type: chip.key === 'attackErrors' ? 'attack' : 'serve' })
                                    } else {
                                      adjust(playerId, chip.key, 1)
                                    }
                                  }}
                                  onContextMenu={e => { e.preventDefault(); adjust(playerId, chip.key, -1) }}
                                  className={`tap-btn border rounded-lg py-1 px-0.5 text-center ${chip.bg}`}>
                                  <p className={`text-xs font-bold leading-none ${chip.color}`}>{ps[chip.key] as number}</p>
                                  <p className="text-white/30 text-[9px] leading-none mt-0.5">{chip.label}</p>
                                </button>
                              ))}
                            </div>
                          ))}
                        </div>

                        {/* Pass rating — enlarged only while awaiting serve receive; back to normal size the moment anyone passes */}
                        <div className={`px-2 pb-2 ${isLocked ? 'pointer-events-none' : ''}`}>
                          <div className={`flex items-center ${awaitingReceive ? 'gap-1.5' : 'gap-1'}`}>
                            <span className={`text-gray-600 w-6 shrink-0 ${awaitingReceive ? 'text-xs' : 'text-[10px]'}`}>PA</span>
                            <span className={`text-pb-400 font-bold w-8 ${awaitingReceive ? 'text-sm' : 'text-xs'}`}>
                              {ps.passAttempts > 0 ? (ps.passRatingTotal / ps.passAttempts).toFixed(1) : '—'}
                            </span>
                            <div className={`flex flex-1 ${awaitingReceive ? 'gap-1.5' : 'gap-1'}`}>
                              {[0,1,2,3].map(r => (
                                <button key={r}
                                  onClick={() => r === 0 ? setPendingError({ playerId, type: 'pass' }) : adjustPass(playerId, r)}
                                  className={`tap-btn flex-1 border font-bold ${
                                    awaitingReceive ? 'rounded-lg text-base font-black py-2' : 'rounded text-xs py-1'
                                  } ${
                                    r === 0 ? 'border-red-600/60 bg-red-900/30 text-red-300' :
                                    r === 1 ? 'border-orange-700/50 bg-orange-900/20 text-orange-300' :
                                    r === 2 ? 'border-yellow-700/50 bg-yellow-900/20 text-yellow-300' :
                                    'border-green-700/50 bg-green-900/20 text-green-300'
                                  }`}>{r}</button>
                              ))}
                            </div>
                          </div>
                        </div>
                      </>
                    )}

                    {/* Expanded extras */}
                    {isExpanded && (
                      <div className="border-t border-white/10 px-2 py-2 bg-navy-800/60">
                        <div className="grid grid-cols-2 gap-1 text-xs mb-2">
                          {([
                            { label: 'Atk Att', key: 'attackAttempts' as keyof PlayerStats },
                            { label: 'Srv Att', key: 'serveAttempts'  as keyof PlayerStats },
                            { label: 'Blk Ast', key: 'blockAssists'   as keyof PlayerStats },
                            { label: 'Set Err', key: 'settingErrors'  as keyof PlayerStats },
                          ]).map(({ label, key }) => (
                            <div key={key} className="flex items-center justify-between bg-navy-700 rounded-lg px-2 py-1">
                              <span className="text-gray-500">{label}</span>
                              <div className="flex items-center gap-1.5">
                                <button onClick={() => adjust(playerId, key, -1)} className="tap-btn text-gray-500 w-5 h-5 flex items-center justify-center rounded bg-navy-600 text-xs">−</button>
                                <span className="text-white font-bold w-5 text-center">{ps[key] as number}</span>
                                <button onClick={() => adjust(playerId, key, 1)}  className="tap-btn text-white w-5 h-5 flex items-center justify-center rounded bg-vr-700 text-xs">+</button>
                              </div>
                            </div>
                          ))}
                        </div>

                        {/* Error breakdown */}
                        {(ps.attackErrors > 0 || ps.serveErrors > 0 || (ps.passZeroShank + ps.passZeroAce + ps.passZeroOverpass) > 0) && (
                          <div className="bg-navy-900/50 rounded-lg p-2 mb-2">
                            <p className="text-gray-600 text-[10px] font-bold uppercase mb-1">Error Breakdown</p>
                            {ps.attackErrors > 0 && (
                              <div className="flex flex-wrap gap-1 mb-1">
                                {([['Missed', ps.atkErrMissed], ['Blocked', ps.atkErrBlocked], ['Out', ps.atkErrOut], ['Net', ps.atkErrNet]] as [string,number][])
                                  .filter(([,v]) => v > 0).map(([l,v]) => (
                                  <span key={l} className="text-[10px] bg-red-900/40 text-red-300 px-1.5 py-0.5 rounded">{l}: {v}</span>
                                ))}
                              </div>
                            )}
                            {ps.serveErrors > 0 && (
                              <div className="flex flex-wrap gap-1 mb-1">
                                {([['Missed', ps.srvErrMissed], ['Net', ps.srvErrNet], ['Out', ps.srvErrOut], ['Foot', ps.srvErrFoot]] as [string,number][])
                                  .filter(([,v]) => v > 0).map(([l,v]) => (
                                  <span key={l} className="text-[10px] bg-red-900/30 text-red-400 px-1.5 py-0.5 rounded">{l}: {v}</span>
                                ))}
                              </div>
                            )}
                            {(ps.passZeroShank + ps.passZeroAce + ps.passZeroOverpass) > 0 && (
                              <div className="flex flex-wrap gap-1">
                                {([['Shank', ps.passZeroShank], ['Aced', ps.passZeroAce], ['Overpass', ps.passZeroOverpass]] as [string,number][])
                                  .filter(([,v]) => v > 0).map(([l,v]) => (
                                  <span key={l} className="text-[10px] bg-orange-900/30 text-orange-300 px-1.5 py-0.5 rounded">{l}: {v}</span>
                                ))}
                              </div>
                            )}
                          </div>
                        )}

                        <button onClick={() => {
                          if (ps.passAttempts > 0) {
                            const avg = ps.passRatingTotal / ps.passAttempts
                            setSets(prev => prev.map((s, i) => i !== currentSet ? s : {
                              ...s, [playerId]: { ...s[playerId], passRatingTotal: Math.max(0, ps.passRatingTotal - avg), passAttempts: ps.passAttempts - 1 }
                            }))
                            if (Math.round(avg) === 0) setTheirScore(s => Math.max(0, s - 1))
                          }
                        }} className="tap-btn w-full text-center text-gray-500 text-xs border border-white/10 rounded-lg py-1">
                          Undo last pass
                        </button>
                      </div>
                    )}
                    </div>
                  </div>
                )
              })}
            </div>
          ))}
        </div>

        {/* Bench */}
        {benchPlayers.length > 0 && (
          <div className="mt-1">
            <p className="text-gray-600 text-xs font-bold uppercase tracking-widest mb-1.5 px-1">Bench</p>
            <div className="flex gap-2 overflow-x-auto pb-1">
              {benchPlayers.map(p => {
                const ps = setStats[p.id]
                return (
                  <div key={p.id} className="bg-navy-800 border border-white/10 rounded-xl p-2.5 shrink-0 w-32">
                    <div className="flex items-center gap-1.5 mb-1.5">
                      <span className="text-pb-400 font-bold text-sm">#{p.number}</span>
                      <span className={`text-xs font-bold px-1.5 py-0.5 rounded-full text-white ${POSITION_COLORS[p.position]}`}>
                        {POSITION_LABELS[p.position]}
                      </span>
                    </div>
                    <p className="text-white text-xs font-medium truncate mb-2">{p.name}</p>
                    <div className="grid grid-cols-2 gap-1">
                      {([
                        { key: 'kills' as keyof PlayerStats, label: 'K', color: 'text-green-400' },
                        { key: 'digs'  as keyof PlayerStats, label: 'D', color: 'text-cyan-400' },
                      ]).map(({ key, label, color }) => (
                        <button key={key} onClick={() => adjust(p.id, key, 1)}
                          className="tap-btn bg-navy-700 border border-white/10 rounded-lg py-1 text-center">
                          <p className={`font-bold text-sm ${color}`}>{ps ? ps[key] as number : 0}</p>
                          <p className="text-gray-600 text-[9px]">{label}</p>
                        </button>
                      ))}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>

      {/* ── ERROR TYPE PICKER ─────────────────────────────────────────────── */}
      {pendingError && (
        <div className="fixed inset-0 z-50 flex items-end bg-black/70" onClick={() => setPendingError(null)}>
          <div className="w-full bg-navy-800 border-t border-white/10 rounded-t-2xl p-5" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-1">
              <h3 className="text-white font-bold text-lg">
                {pendingError.type === 'attack' ? '⚡ Attack Error' : pendingError.type === 'serve' ? '🏐 Serve Error' : '0 Pass — What happened?'}
              </h3>
              <button onClick={() => setPendingError(null)} className="text-gray-500 text-2xl tap-btn">×</button>
            </div>
            <p className="text-gray-500 text-xs mb-4">Select the error type to record the stat + auto-score.</p>
            <div className="grid grid-cols-2 gap-3">
              {(pendingError.type === 'attack' ? ATTACK_ERROR_TYPES : pendingError.type === 'serve' ? SERVE_ERROR_TYPES : PASS_ZERO_TYPES).map(opt => (
                <button key={String(opt.key)}
                  onClick={() => {
                    if (pendingError.type === 'pass') {
                      commitPassZero(pendingError.playerId, opt.key)
                    } else {
                      commitError(pendingError.playerId, pendingError.type === 'attack' ? 'attackErrors' : 'serveErrors', opt.key)
                    }
                  }}
                  className="tap-btn bg-navy-700 border border-red-500/20 hover:border-red-500/50 rounded-2xl p-4 flex flex-col items-center gap-2">
                  <span className="text-3xl">{opt.emoji}</span>
                  <span className="text-white font-semibold text-sm">{opt.label}</span>
                  {opt.key === 'passZeroOverpass' && (
                    <span className="text-gray-500 text-[10px]">no auto-point</span>
                  )}
                </button>
              ))}
            </div>
            <button onClick={() => setPendingError(null)} className="tap-btn w-full mt-4 py-3 rounded-xl border border-white/10 text-gray-500 text-sm">
              Cancel (don't record)
            </button>
          </div>
        </div>
      )}

      {/* ── ROTATION EDITOR ──────────────────────────────────────────────── */}
      {showRotationEditor && (
        <div className="fixed inset-0 z-50 flex items-end bg-black/70" onClick={() => { setShowRotationEditor(false); setAssigningSlot(null) }}>
          <div className="w-full bg-navy-800 border-t border-white/10 rounded-t-2xl p-4 max-h-[60vh] overflow-y-auto overscroll-y-contain" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-white font-bold text-lg">
                {assigningSlot !== null ? `Assign player to ${POSITION_NUMS[assigningSlot]}` : 'Rotation / Subs'}
              </h3>
              <button onClick={() => { setShowRotationEditor(false); setAssigningSlot(null) }} className="text-gray-400 text-2xl tap-btn">×</button>
            </div>
            {assigningSlot === null && (
              <div className="grid grid-cols-3 gap-2 mb-4">
                {COURT_LAYOUT.flat().map(slotIdx => {
                  const pid = rotation[slotIdx]
                  const p = players.find(pl => pl.id === pid)
                  return (
                    <button key={slotIdx} onClick={() => setAssigningSlot(slotIdx)}
                      className={`tap-btn bg-navy-700 border rounded-xl p-3 text-left ${slotIdx === 0 && weAreServing ? 'border-vr-500/60' : 'border-white/10'}`}>
                      <div className="flex items-center gap-1 mb-1">
                        <p className="text-white/30 text-xs">{POSITION_NUMS[slotIdx]}</p>
                        {slotIdx === 0 && weAreServing && <span className="text-xs">🏐</span>}
                      </div>
                      {p ? (
                        <>
                          <p className="text-white font-semibold text-sm truncate">{p.name}</p>
                          <p className="text-pb-400 text-xs">#{p.number}</p>
                        </>
                      ) : <p className="text-white/20 text-sm">— empty —</p>}
                    </button>
                  )
                })}
              </div>
            )}
            {assigningSlot !== null && (
              <div className="space-y-2">
                <button onClick={() => assignPlayerToSlot(assigningSlot, null)}
                  className="tap-btn w-full bg-navy-700 border border-red-500/20 rounded-xl p-3 text-left text-red-400 text-sm">
                  Remove player from this slot
                </button>
                {players.map(p => (
                  <button key={p.id} onClick={() => assignPlayerToSlot(assigningSlot, p.id)}
                    className={`tap-btn w-full bg-navy-700 border rounded-xl p-3 flex items-center gap-3 ${rotation[assigningSlot] === p.id ? 'border-vr-500' : 'border-white/10'}`}>
                    <span className="text-pb-400 font-bold">#{p.number}</span>
                    <span className="text-white font-medium">{p.name}</span>
                    <span className={`ml-auto text-xs font-bold px-2 py-0.5 rounded-full text-white ${POSITION_COLORS[p.position]}`}>
                      {POSITION_LABELS[p.position]}
                    </span>
                    {onCourtIds.has(p.id) && rotation[assigningSlot] !== p.id && (
                      <span className="text-yellow-500 text-xs">on court</span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── POSITION OVERRIDE ────────────────────────────────────────────── */}
      {positionPickerFor && (() => {
        const p = players.find(pl => pl.id === positionPickerFor)
        if (!p) return null
        const current = effectivePosition(p)
        const isOverridden = !!positionOverrides[p.id]
        return (
          <div className="fixed inset-0 z-50 flex items-end bg-black/70" onClick={() => setPositionPickerFor(null)}>
            <div className="w-full bg-navy-800 border-t border-white/10 rounded-t-2xl p-4" onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between mb-1">
                <h3 className="text-white font-bold text-lg">{p.name} is playing as</h3>
                <button onClick={() => setPositionPickerFor(null)} className="text-gray-400 text-2xl tap-btn">×</button>
              </div>
              <p className="text-gray-500 text-xs mb-4">For this game only — her roster position doesn't change.</p>
              <div className="grid grid-cols-3 gap-2 mb-3">
                {(Object.keys(POSITION_LABELS) as Position[]).map(pos => (
                  <button key={pos} onClick={() => setPositionOverride(p.id, pos)}
                    className={`tap-btn py-3 rounded-xl text-sm font-bold border-2 ${
                      current === pos ? `${POSITION_COLORS[pos]} border-white/40 text-white` : 'bg-navy-700 border-white/10 text-gray-400'
                    }`}>
                    {POSITION_LABELS[pos]}
                  </button>
                ))}
              </div>
              {isOverridden && (
                <button onClick={() => clearPositionOverride(p.id)}
                  className="tap-btn w-full text-gray-500 text-xs underline py-1">
                  Reset to her normal position ({POSITION_LABELS[p.position]})
                </button>
              )}
            </div>
          </div>
        )
      })()}

      {/* ── SUB PICKER ───────────────────────────────────────────────────── */}
      {subbingOutSlot !== null && (() => {
        const outPlayer = players.find(p => p.id === rotation[subbingOutSlot])
        const eligible  = players.filter(p => !onCourtIds.has(p.id))
        return (
          <div className="fixed inset-0 z-50 flex items-end bg-black/70" onClick={() => setSubbingOutSlot(null)}>
            <div className="w-full bg-navy-800 border-t border-white/10 rounded-t-2xl p-4 max-h-[65vh] overflow-y-auto overscroll-y-contain" onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between mb-1">
                <h3 className="text-white font-bold text-lg">Sub In For</h3>
                <button onClick={() => setSubbingOutSlot(null)} className="text-gray-400 text-2xl tap-btn">×</button>
              </div>
              {outPlayer && (
                <div className="flex items-center gap-2 bg-navy-700 rounded-xl px-3 py-2 mb-3">
                  <span className="text-red-400 text-xs font-bold">OUT</span>
                  <span className="text-pb-400 font-bold">#{outPlayer.number}</span>
                  <span className="text-white font-medium">{outPlayer.name}</span>
                  <span className={`ml-auto text-xs font-bold px-2 py-0.5 rounded-full text-white ${POSITION_COLORS[effectivePosition(outPlayer)]}`}>
                    {POSITION_LABELS[effectivePosition(outPlayer)]}
                  </span>
                </div>
              )}

              <div className="flex items-center justify-between mb-2">
                <p className="text-gray-500 text-xs">Select player coming IN from bench:</p>
                <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${subCount >= SUB_WARNING_AT - 1 ? 'bg-red-900/50 text-red-300' : 'bg-navy-600 text-gray-400'}`}>
                  {subCount}/{MAX_SUBS} subs used
                </span>
              </div>

              {eligible.length === 0 ? (
                <p className="text-gray-500 text-sm text-center py-4">No bench players available.</p>
              ) : (
                <div className="space-y-2">
                  {eligible.map(p => {
                    const isLibero = p.position === 'libero'
                    return (
                      <button key={p.id} onClick={() => doSub(subbingOutSlot, p.id)}
                        className="tap-btn w-full bg-navy-700 border border-white/10 hover:border-green-500/50 rounded-xl p-3 flex items-center gap-3">
                        <span className="text-green-400 text-xs font-bold">IN</span>
                        <span className="text-pb-400 font-bold">#{p.number}</span>
                        <span className="text-white font-medium flex-1 text-left">{p.name}</span>
                        <span className={`text-xs font-bold px-2 py-0.5 rounded-full text-white ${POSITION_COLORS[p.position]}`}>
                          {POSITION_LABELS[p.position]}
                        </span>
                        {isLibero && (
                          <span className="text-vr-300 text-[10px] font-bold">FREE</span>
                        )}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        )
      })()}

      {/* ── SUB LIMIT ALERT ──────────────────────────────────────────────── */}
      {showSubAlert && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4">
          <div className="bg-navy-800 border-2 border-red-500/60 rounded-2xl p-6 w-full max-w-sm text-center">
            <div className="text-5xl mb-3">⚠️</div>
            <h3 className="text-xl font-bold text-white mb-2">Substitution Limit Reached</h3>
            <p className="text-red-300 font-semibold text-lg mb-1">{subCount} subs used — {Math.max(0, MAX_SUBS - subCount)} remaining</p>
            <p className="text-gray-400 text-sm mb-5">
              You have {Math.max(0, MAX_SUBS - subCount)} substitutions left this set ({MAX_SUBS} max).
              Libero swaps are still free and unlimited.
            </p>
            <button onClick={() => setShowSubAlert(false)}
              className="tap-btn w-full bg-red-700 text-white font-bold py-3 rounded-xl">
              Got it
            </button>
          </div>
        </div>
      )}

      {/* ── SET COMPLETE ALERT ───────────────────────────────────────────── */}
      {setCompleteAlert && (() => {
        const weWonSet = ourScore > theirScore
        const hypoOurWins  = ourSetsWon  + (weWonSet ? 1 : 0)
        const hypoTheirWins = theirSetsWon + (weWonSet ? 0 : 1)
        const matchOver = hypoOurWins >= setsToWin || hypoTheirWins >= setsToWin
        const matchWinner = hypoOurWins >= setsToWin ? teamName : opponent
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
            <div className="bg-navy-800 border border-vr-700/50 rounded-2xl p-6 w-full max-w-sm text-center">
              <p className="text-4xl mb-3">{weWonSet ? '🏆' : '😤'}</p>
              <h3 className="text-xl font-bold text-white mb-1">
                {matchOver ? 'Match Complete!' : `Set ${currentSet + 1} Complete`}
              </h3>
              <p className="text-pb-400 text-2xl font-black mb-1">{ourScore} – {theirScore}</p>
              {matchOver ? (
                <>
                  <p className="text-gray-400 text-sm mb-1">
                    {matchWinner} wins the match!
                  </p>
                  <p className="text-gray-600 text-xs mb-5">
                    Sets: {hypoOurWins}–{hypoTheirWins}
                  </p>
                  <div className="flex gap-3">
                    <button onClick={() => setSetCompleteAlert(false)}
                      className="tap-btn flex-1 py-3 rounded-xl border border-white/20 text-gray-300 font-semibold text-sm">
                      Keep Playing
                    </button>
                    <button onClick={() => { setSetCompleteAlert(false); confirmEnd() }}
                      className="tap-btn flex-1 py-3 rounded-xl bg-vr-600 text-white font-bold text-sm">
                      Save Match
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p className="text-gray-400 text-sm mb-1">
                    {weWonSet ? `${teamName} win the set!` : `${opponent} wins the set.`}
                  </p>
                  <p className="text-gray-600 text-xs mb-5">
                    Sets: {hypoOurWins}–{hypoTheirWins} · first to {setsToWin} wins
                  </p>
                  <div className="flex gap-3">
                    <button onClick={() => setSetCompleteAlert(false)}
                      className="tap-btn flex-1 py-3 rounded-xl border border-white/20 text-gray-300 font-semibold text-sm">
                      Keep Playing
                    </button>
                    <button onClick={() => { setSetCompleteAlert(false); setShowSetLineupChoice(true) }}
                      className="tap-btn flex-1 py-3 rounded-xl bg-vr-600 text-white font-bold text-sm">
                      Start Set {currentSet + 2}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        )
      })()}

      {/* ── NEXT-SET LINEUP CHOICE ───────────────────────────────────────── */}
      {showSetLineupChoice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="bg-navy-800 border border-vr-700/50 rounded-2xl p-6 w-full max-w-sm">
            <h3 className="text-xl font-bold text-white mb-1 text-center">Set {currentSet + 2} Lineup</h3>
            <p className="text-gray-400 text-sm mb-4 text-center">How should the lineup start this set?</p>

            <div className="flex flex-col gap-2">
              <button onClick={() => goToNextSet('keep')}
                className="tap-btn w-full py-3 rounded-xl bg-vr-600 text-white font-bold text-sm">
                Keep Current Lineup
              </button>
              {setStartRotation && (
                <button onClick={() => goToNextSet('restart')}
                  className="tap-btn w-full py-3 rounded-xl bg-pb-700 border border-pb-500/50 text-white font-bold text-sm">
                  Restart — Use This Set's Starting Lineup
                </button>
              )}
              <button onClick={() => goToNextSet('clear')}
                className="tap-btn w-full py-3 rounded-xl border border-white/20 text-gray-300 font-semibold text-sm">
                Clear Lineup — Start Fresh
              </button>
            </div>

            {savedLineups.length > 0 && (
              <div className="mt-4">
                <p className="text-gray-500 text-xs mb-1.5">Or load a saved lineup</p>
                <div className="flex flex-wrap gap-2">
                  {savedLineups.map(l => (
                    <button key={l.id} onClick={() => goToNextSet(l)}
                      className="tap-btn bg-navy-700 border border-vr-600/40 text-vr-300 text-xs font-semibold px-3 py-1.5 rounded-xl">
                      {l.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <button onClick={() => setShowSetLineupChoice(false)}
              className="tap-btn w-full mt-4 text-gray-500 text-xs">
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* ── LIVE STATS PANEL ─────────────────────────────────────────────── */}
      {showLiveStats && (() => {
        // Aggregate stats across all sets played so far
        const totals = players.map(p => {
          const s = sets.reduce((acc, set) => {
            const ps = set[p.id]
            if (!ps) return acc
            return {
              kills:          acc.kills          + ps.kills,
              passRatingTotal: acc.passRatingTotal + ps.passRatingTotal,
              passAttempts:   acc.passAttempts   + ps.passAttempts,
              serveAttempts:  acc.serveAttempts  + ps.serveAttempts,
              serveErrors:    acc.serveErrors    + ps.serveErrors,
            }
          }, { kills: 0, passRatingTotal: 0, passAttempts: 0, serveAttempts: 0, serveErrors: 0 })
          const passAvg = s.passAttempts > 0 ? (s.passRatingTotal / s.passAttempts).toFixed(2) : '—'
          const servePct = s.serveAttempts > 0
            ? Math.round(((s.serveAttempts - s.serveErrors) / s.serveAttempts) * 100) + '%'
            : '—'
          const onCourt = rotation.includes(p.id)
          return { p, kills: s.kills, passAvg, servePct, onCourt }
        }).sort((a, b) => b.kills - a.kills)

        // Team totals across all sets
        const teamKills  = totals.reduce((n, t) => n + t.kills, 0)
        const teamAces   = sets.reduce((n, set) => n + players.reduce((m, p) => m + (set[p.id]?.aces ?? 0), 0), 0)
        const teamAtkErr = sets.reduce((n, set) => n + players.reduce((m, p) => m + (set[p.id]?.attackErrors ?? 0), 0), 0)
        const teamSrvErr = sets.reduce((n, set) => n + players.reduce((m, p) => m + (set[p.id]?.serveErrors ?? 0), 0), 0)
        const teamErrors = teamAtkErr + teamSrvErr

        return (
          <div className="fixed inset-0 z-50 flex items-end bg-black/70" onClick={() => setShowLiveStats(false)}>
            <div className="w-full max-w-lg mx-auto bg-navy-800 rounded-t-3xl pb-8 max-h-[80vh] flex flex-col"
              onClick={e => e.stopPropagation()}>
              <div className="px-4 pt-4 pb-2 flex items-center justify-between shrink-0">
                <p className="text-white font-bold">Live Team Stats</p>
                <p className="text-gray-500 text-xs">All sets combined</p>
              </div>
              {/* Team totals strip */}
              <div className="grid grid-cols-3 gap-2 px-4 pb-3 shrink-0">
                {[
                  { label: 'Kills',  value: teamKills,  color: 'text-green-400'  },
                  { label: 'Errors', value: teamErrors, color: 'text-red-400',
                    sub: `${teamAtkErr} atk · ${teamSrvErr} srv` },
                  { label: 'Aces',   value: teamAces,   color: 'text-yellow-400' },
                ].map(({ label, value, color, sub }) => (
                  <div key={label} className="bg-navy-700 border border-white/10 rounded-xl py-2 text-center">
                    <p className={`text-2xl font-black ${color}`}>{value}</p>
                    <p className="text-gray-500 text-[10px] font-bold uppercase tracking-wide">{label}</p>
                    {sub && <p className="text-gray-600 text-[9px] mt-0.5">{sub}</p>}
                  </div>
                ))}
              </div>
              {/* Serving streak leaderboard */}
              {(() => {
                const streaks = players
                  .map(p => ({
                    name: p.name.split(' ')[0],
                    best: sets.reduce((max, s) => Math.max(max, s[p.id]?.maxServingRun ?? 0), 0),
                    current: rotation[0] === p.id ? servingRun : 0,
                  }))
                  .filter(x => x.best > 0)
                  .sort((a, b) => b.best - a.best)
                if (streaks.length === 0) return null
                return (
                  <div className="px-4 pb-3 shrink-0">
                    <p className="text-gray-600 text-[10px] font-bold uppercase tracking-wide mb-1.5">🔥 Serving Streaks</p>
                    <div className="flex flex-wrap gap-2">
                      {streaks.map(({ name, best, current }) => (
                        <div key={name} className="bg-navy-700 border border-white/10 rounded-xl px-3 py-1.5 flex items-center gap-2">
                          <span className="text-white text-xs font-semibold">{name}</span>
                          <span className="text-red-400 font-black text-sm">{best}</span>
                          {current > 0 && <span className="text-orange-400 text-[10px] font-bold">({current} now)</span>}
                        </div>
                      ))}
                    </div>
                  </div>
                )
              })()}
              {/* Header row */}
              <div className="grid grid-cols-4 px-4 pb-1 shrink-0">
                <p className="text-gray-600 text-xs col-span-1">Player</p>
                <p className="text-gray-600 text-xs text-center">K</p>
                <p className="text-gray-600 text-xs text-center">Pass</p>
                <p className="text-gray-600 text-xs text-center">Srv%</p>
              </div>
              <div className="overflow-y-auto flex-1 px-4 space-y-1">
                {totals.map(({ p, kills, passAvg, servePct, onCourt }) => (
                  <div key={p.id} className={`grid grid-cols-4 items-center py-2 rounded-lg px-2 ${onCourt ? 'bg-vr-900/30 border border-vr-700/30' : 'bg-navy-700/40'}`}>
                    <div className="col-span-1 flex items-center gap-1.5 min-w-0">
                      <span className={`text-[9px] font-bold px-1 py-0.5 rounded shrink-0 ${onCourt ? 'bg-vr-600 text-white' : 'bg-navy-600 text-gray-500'}`}>
                        {onCourt ? 'ON' : 'BN'}
                      </span>
                      <span className="text-white text-xs font-medium truncate">{p.name.split(' ')[0]}</span>
                    </div>
                    <p className="text-green-400 font-bold text-sm text-center">{kills}</p>
                    <p className="text-cyan-400 text-sm text-center">{passAvg}</p>
                    <p className="text-yellow-400 text-sm text-center">{servePct}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )
      })()}

      {/* ── SERVING STREAK FIREWORKS ─────────────────────────────────────── */}
      {streakAlert && (() => {
        const PARTICLES = [
          { color: '#f87171', angle: 0   }, { color: '#fb923c', angle: 30  },
          { color: '#facc15', angle: 60  }, { color: '#4ade80', angle: 90  },
          { color: '#60a5fa', angle: 120 }, { color: '#c084fc', angle: 150 },
          { color: '#f87171', angle: 180 }, { color: '#fb923c', angle: 210 },
          { color: '#facc15', angle: 240 }, { color: '#4ade80', angle: 270 },
          { color: '#60a5fa', angle: 300 }, { color: '#c084fc', angle: 330 },
        ]
        return (
          <>
            <style>{`
              @keyframes fw-pop {
                0%   { transform: scale(0.4); opacity: 0 }
                60%  { transform: scale(1.08); opacity: 1 }
                100% { transform: scale(1); opacity: 1 }
              }
              @keyframes fw-out {
                0%   { transform: rotate(var(--a)) translateY(0)    scale(1);   opacity: 1 }
                80%  { opacity: 1 }
                100% { transform: rotate(var(--a)) translateY(-90px) scale(0.3); opacity: 0 }
              }
              @keyframes fw-pulse {
                0%, 100% { transform: scale(1) }
                50%       { transform: scale(1.18) }
              }
            `}</style>
            <div
              className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50"
              onClick={() => setStreakAlert(null)}
            >
              <div style={{ animation: 'fw-pop 0.35s ease-out forwards' }}
                className="relative bg-navy-900 border-2 border-orange-500/60 rounded-3xl px-10 py-8 text-center shadow-2xl mx-6">

                {/* Firework particles */}
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  {PARTICLES.map(({ color, angle }, i) => (
                    <div key={i} className="absolute w-3 h-3 rounded-full"
                      style={{
                        backgroundColor: color,
                        '--a': `${angle}deg`,
                        animation: `fw-out 0.9s ease-out ${0.15 + i * 0.04}s both`,
                      } as React.CSSProperties} />
                  ))}
                </div>

                {/* Fire emoji */}
                <div className="text-6xl mb-3 leading-none"
                  style={{ animation: 'fw-pulse 0.6s ease-in-out infinite' }}>
                  🔥
                </div>

                <p className="text-orange-400 font-black text-xl tracking-wide uppercase mb-1">
                  On Fire!
                </p>
                <p className="text-white font-bold text-2xl mb-0.5">{streakAlert.name}</p>
                <p className="text-gray-300 text-base">
                  {streakAlert.count} serves in a row!
                </p>
                <p className="text-gray-600 text-xs mt-4">tap to dismiss</p>
              </div>
            </div>
          </>
        )
      })()}

      {/* ── OPPONENT RUN "JINX!" POPUP ───────────────────────────────────── */}
      {jinxAlert && (() => {
        // Puffs of purple smoke curling up from behind the card
        const SMOKE = [
          { color: '#a855f7', left: '12%', size: 60, delay: 0.00 },
          { color: '#c026d3', left: '30%', size: 80, delay: 0.12 },
          { color: '#7c3aed', left: '50%', size: 95, delay: 0.24 },
          { color: '#d946ef', left: '68%', size: 75, delay: 0.36 },
          { color: '#9333ea', left: '85%', size: 65, delay: 0.48 },
          { color: '#a855f7', left: '40%', size: 55, delay: 0.60 },
          { color: '#c026d3', left: '60%', size: 60, delay: 0.72 },
        ]
        return (
          <>
            <style>{`
              @keyframes jx-pop {
                0%   { transform: scale(0.4) rotate(-8deg); opacity: 0 }
                60%  { transform: scale(1.08) rotate(3deg); opacity: 1 }
                100% { transform: scale(1) rotate(0deg); opacity: 1 }
              }
              @keyframes jx-smoke {
                0%   { transform: translateY(10px) scale(0.3); opacity: 0 }
                20%  { opacity: 0.75 }
                100% { transform: translateY(-110px) scale(1.9); opacity: 0 }
              }
              @keyframes jx-aura {
                0%, 100% { opacity: 0.45; transform: scale(1) }
                50%       { opacity: 0.75; transform: scale(1.12) }
              }
              @keyframes jx-glow {
                0%, 100% { box-shadow: 0 0 30px 4px rgba(168,85,247,0.45), 0 0 70px 10px rgba(192,38,211,0.25) }
                50%       { box-shadow: 0 0 45px 8px rgba(192,38,211,0.6), 0 0 90px 16px rgba(147,51,234,0.35) }
              }
              @keyframes jx-wiggle {
                0%, 100% { transform: rotate(-8deg) }
                50%       { transform: rotate(8deg) }
              }
            `}</style>
            <div
              className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60"
              onClick={() => setJinxAlert(null)}
            >
              {/* Ambient purple aura behind everything */}
              <div className="absolute w-64 h-64 rounded-full pointer-events-none"
                style={{
                  background: 'radial-gradient(circle, rgba(192,38,211,0.55) 0%, rgba(126,34,206,0.25) 45%, transparent 75%)',
                  filter: 'blur(18px)',
                  animation: 'jx-aura 1.8s ease-in-out infinite',
                }} />

              <div style={{
                animation: 'jx-pop 0.35s ease-out forwards, jx-glow 1.6s ease-in-out 0.35s infinite',
                background: 'radial-gradient(circle at 50% 0%, rgba(126,34,206,0.35), transparent 60%), #150a24',
              }}
                className="relative border-2 border-fuchsia-500/60 rounded-3xl px-10 py-8 text-center mx-6 overflow-hidden">

                {/* Smoke puffs curling up from the card */}
                <div className="absolute inset-x-0 bottom-0 h-full pointer-events-none">
                  {SMOKE.map(({ color, left, size, delay }, i) => (
                    <div key={i} className="absolute bottom-0 rounded-full"
                      style={{
                        left,
                        width: size,
                        height: size,
                        marginLeft: -size / 2,
                        background: `radial-gradient(circle, ${color} 0%, transparent 70%)`,
                        filter: 'blur(6px)',
                        opacity: 0,
                        animation: `jx-smoke 1.8s ease-out ${delay}s infinite`,
                      }} />
                  ))}
                </div>

                {/* Jinx emoji */}
                <div className="relative text-6xl mb-3 leading-none"
                  style={{ animation: 'jx-wiggle 0.6s ease-in-out infinite' }}>
                  😵‍💫
                </div>

                <p className="relative text-fuchsia-300 font-black text-xl tracking-widest uppercase mb-1"
                  style={{ textShadow: '0 0 12px rgba(217,70,239,0.8)' }}>
                  ✨ Jinx! ✨
                </p>
                <p className="relative text-white font-bold text-2xl mb-0.5">{opponent || 'They'}</p>
                <p className="relative text-purple-200 text-base">
                  {jinxAlert.count} in a row — time to break it!
                </p>
                <p className="relative text-purple-400/60 text-xs mt-4">tap to dismiss</p>
              </div>
            </div>
          </>
        )
      })()}

      {/* ── SPECTATOR SHARE MODAL ────────────────────────────────────────── */}
      {showShareModal && spectatorCode && (
        <div className="fixed inset-0 z-50 flex items-end bg-black/70" onClick={() => setShowShareModal(false)}>
          <div className="w-full max-w-lg mx-auto bg-navy-800 rounded-t-3xl p-6 pb-10" onClick={e => e.stopPropagation()}>
            <div className="w-10 h-1 rounded-full bg-white/20 mx-auto mb-5" />
            <p className="text-pb-400 text-xs font-bold uppercase tracking-widest text-center mb-1">📡 Live Spectator Link</p>
            <p className="text-white font-bold text-lg text-center mb-4">Share with parents & fans</p>

            <div className="bg-navy-700 border border-white/10 rounded-xl p-4 mb-4">
              <p className="text-gray-500 text-xs mb-1">Share this link:</p>
              <p className="text-pb-300 font-mono text-sm break-all">
                {window.location.origin}/spectator?code={spectatorCode}
              </p>
            </div>

            <button
              onClick={() => {
                navigator.clipboard?.writeText(`${window.location.origin}/spectator?code=${spectatorCode}`)
                  .catch(() => {})
              }}
              className="tap-btn w-full bg-vr-600 text-white font-bold py-4 rounded-xl mb-3"
            >
              Copy Link
            </button>

            <div className="bg-navy-700/50 rounded-xl p-3 mb-4">
              <p className="text-gray-400 text-xs text-center">
                Spectators see: score, rotation, opponent name only.<br />
                No player stats are visible. Updates every 5 seconds.
              </p>
            </div>

            <button
              onClick={() => { setSpectatorCode(null); setShowShareModal(false) }}
              className="tap-btn w-full text-red-400 border border-red-500/20 py-3 rounded-xl text-sm"
            >
              Stop Sharing
            </button>
          </div>
        </div>
      )}

      {/* ── END MATCH ────────────────────────────────────────────────────── */}
      {showEndDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="bg-navy-800 border border-vr-700/50 rounded-2xl p-6 w-full max-w-sm">
            <h3 className="text-xl font-bold text-white mb-1">{practiceMode ? 'End Scrimmage?' : 'End Match?'}</h3>
            <p className="text-pb-400 text-sm mb-4">
              {practiceMode ? practiceName.trim() || 'Scrimmage' : `${teamName} ${ourScore} – ${theirScore} ${opponent}`}
            </p>
            <p className="text-gray-400 text-sm mb-1">{sets.length} set{sets.length !== 1 ? 's' : ''} tracked.</p>
            {practiceMode && pairCode && (
              <p className="text-gray-500 text-xs mb-4">
                🔗 Paired — your stats will combine with the other coach's when you end.
              </p>
            )}
            <div className="flex gap-3 mt-4">
              <button onClick={() => setShowEndDialog(false)} disabled={endingBusy}
                className="tap-btn flex-1 py-3 rounded-xl border border-white/20 text-gray-300 font-semibold disabled:opacity-50">Keep Playing</button>
              <button onClick={confirmEnd} disabled={endingBusy}
                className="tap-btn flex-1 py-3 rounded-xl bg-green-700 text-white font-bold disabled:opacity-70">
                {endingBusy ? 'Merging…' : 'Save & End'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showLineupPlanner && (
        <LineupPlanner
          players={players}
          matches={matches}
          slots={rotation}
          onAssign={assignPlayerToSlot}
          effectivePositionOf={effectivePosition}
          weAreServing={weAreServing}
          savedLineups={savedLineups}
          onSaveLineup={saveLineupNamed}
          onDeleteLineup={deleteLineup}
          tournamentName={practiceMode ? practiceName : tournament}
          onClose={() => setShowLineupPlanner(false)}
        />
      )}
    </div>
  )
}
