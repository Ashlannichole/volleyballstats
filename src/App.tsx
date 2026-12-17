import { useState, useEffect, useRef } from 'react'
import type { Player, Match } from './types'
import {
  loadPlayers, savePlayers, loadMatches, saveMatches, loadPractices, savePractices,
  loadPlayers2, savePlayers2, loadMatches2, saveMatches2, loadPractices2, savePractices2,
  loadPlayerNotes, savePlayerNotes, loadPlayerNotes2, savePlayerNotes2,
  loadTournamentReviews, saveTournamentReviews, loadTournamentReviews2, saveTournamentReviews2,
  loadTombstones, saveTombstones,
} from './utils/storage'
import type { Tombstones } from './utils/storage'
import { loadTier } from './utils/tier'
import type { Tier } from './utils/tier'
import { loadSettings, saveSettings, applyColorVars, loadCoachTeam, saveCoachTeam, DEFAULTS as DEFAULT_SETTINGS } from './utils/settings'
import type { TeamSettings, CoachTeam } from './utils/settings'
import { loadSession, saveSession, pushUserData, pullUserData } from './utils/auth'
import type { Session } from './utils/auth'
import { SEED_PLAYERS, SEED_MATCHES, SEED_PRACTICES } from './utils/seedData'
import AuthScreen from './components/AuthScreen'
import Roster from './components/Roster'
import LiveGame from './components/LiveGame'
import MatchHistory from './components/MatchHistory'
import SeasonStats from './components/SeasonStats'
import SettingsPage from './components/Settings'
import AdBanner from './components/AdBanner'
import Onboarding from './components/Onboarding'
import { useUpgradeModal } from './components/UpgradePrompt'
import Tools from './components/Tools'
import type { PracticeSession, PlayerNote, TournamentReview } from './types'

type Tab = 'roster' | 'live' | 'history' | 'season' | 'tools'

export default function App() {
  const [session, setSession]     = useState<Session | null>(loadSession)
  const [syncing, setSyncing]     = useState(false)
  const [syncError, setSyncError] = useState('')

  const [tab, setTab]           = useState<Tab>('live')
  const [showSettings, setShowSettings] = useState(false)
  const [showOnboarding, setShowOnboarding] = useState(() => !localStorage.getItem('vb_onboarded'))
  const [tier, setTier] = useState<Tier>(loadTier)
  const [teamSettings, setTeamSettings] = useState<TeamSettings>(() => {
    const s = loadSettings()
    const t = loadTier()
    applyColorVars(t === 'pro' ? s : { ...DEFAULT_SETTINGS, colorMode: s.colorMode })
    return s
  })
  const [coachTeam, setCoachTeam] = useState<CoachTeam | null>(loadCoachTeam)
  const [tombstones, setTombstones] = useState<Tombstones>(loadTombstones)
  const tombstonesRef = useRef(tombstones)
  useEffect(() => { tombstonesRef.current = tombstones; saveTombstones(tombstones) }, [tombstones])

  // Team 1 data
  const [players,   setPlayers]   = useState<Player[]>(loadPlayers)
  const [matches,   setMatches]   = useState<Match[]>(loadMatches)
  const [practices, setPractices] = useState<PracticeSession[]>(loadPractices)
  const [playerNotes, setPlayerNotes] = useState<PlayerNote[]>(loadPlayerNotes)
  const [tournamentReviews, setTournamentReviews] = useState<TournamentReview[]>(loadTournamentReviews)

  // Team 2 data (Pro only)
  const [players2,   setPlayers2]   = useState<Player[]>(loadPlayers2)
  const [matches2,   setMatches2]   = useState<Match[]>(loadMatches2)
  const [practices2, setPractices2] = useState<PracticeSession[]>(loadPractices2)
  const [playerNotes2, setPlayerNotes2] = useState<PlayerNote[]>(loadPlayerNotes2)
  const [tournamentReviews2, setTournamentReviews2] = useState<TournamentReview[]>(loadTournamentReviews2)

  const isPro       = tier === 'pro'
  const activeTeam  = isPro ? (teamSettings.activeTeam ?? 1) : 1
  const recMode     = teamSettings.recMode ?? false

  // Active dataset — everything else reads from these
  const activePlayers   = activeTeam === 2 ? players2   : players
  const activeMatches   = activeTeam === 2 ? matches2   : matches
  const activePractices = activeTeam === 2 ? practices2 : practices
  const activePlayerNotes = activeTeam === 2 ? playerNotes2 : playerNotes
  const activeTournamentReviews = activeTeam === 2 ? tournamentReviews2 : tournamentReviews
  const setActivePlayers   = activeTeam === 2 ? setPlayers2   : setPlayers
  const setActiveMatches   = activeTeam === 2 ? setMatches2   : setMatches
  const setActivePractices = activeTeam === 2 ? setPractices2 : setPractices
  const setActivePlayerNotes = activeTeam === 2 ? setPlayerNotes2 : setPlayerNotes
  const setActiveTournamentReviews = activeTeam === 2 ? setTournamentReviews2 : setTournamentReviews

  function handleAddPlayerNote(playerId: string, text: string) {
    setActivePlayerNotes(prev => [...prev, { id: crypto.randomUUID(), playerId, date: new Date().toISOString().split('T')[0], text }])
  }

  function handleDeletePlayerNote(id: string) {
    tombstone('playerNotes', id)
    setActivePlayerNotes(prev => prev.filter(n => n.id !== id))
  }

  // Upserts by tournament name — each tournament has at most one review.
  function handleSaveTournamentReview(review: Omit<TournamentReview, 'id'> & { id?: string }) {
    setActiveTournamentReviews(prev => {
      const existing = prev.find(r => r.tournament === review.tournament)
      if (existing) return prev.map(r => r.tournament === review.tournament ? { ...r, ...review } : r)
      return [...prev, { ...review, id: crypto.randomUUID() }]
    })
  }

  const activeTeamName = isPro
    ? (activeTeam === 2 ? teamSettings.team2Name : teamSettings.teamName)
    : 'My Team'

  const [logo, setLogo] = useState<string>(() => localStorage.getItem('vb_team_logo') ?? '')

  function handleLogoChange(url: string) {
    if (url) localStorage.setItem('vb_team_logo', url)
    else localStorage.removeItem('vb_team_logo')
    setLogo(url)
  }

  // Re-apply colors whenever tier changes — free users get default colors but keep their colorMode
  useEffect(() => {
    applyColorVars(isPro ? teamSettings : { ...DEFAULT_SETTINGS, colorMode: teamSettings.colorMode })
  }, [isPro])

  const { openModal, modal } = useUpgradeModal((t) => setTier(t))

  // Persist to localStorage whenever data changes
  useEffect(() => { savePlayers(players) },     [players])
  useEffect(() => { saveMatches(matches) },     [matches])
  useEffect(() => { savePractices(practices) }, [practices])
  useEffect(() => { savePlayerNotes(playerNotes) }, [playerNotes])
  useEffect(() => { saveTournamentReviews(tournamentReviews) }, [tournamentReviews])
  useEffect(() => { savePlayers2(players2) },     [players2])
  useEffect(() => { saveMatches2(matches2) },     [matches2])
  useEffect(() => { savePractices2(practices2) }, [practices2])
  useEffect(() => { savePlayerNotes2(playerNotes2) }, [playerNotes2])
  useEffect(() => { saveTournamentReviews2(tournamentReviews2) }, [tournamentReviews2])

  // Keep a ref so timer callbacks always see the latest coachTeam without stale closures
  const coachTeamRef = useRef(coachTeam)
  useEffect(() => { coachTeamRef.current = coachTeam }, [coachTeam])

  // Same deal for the personal datasets — lets the shared sync function below
  // be called from an effect or event listener (launch, app resume) without
  // ever reading stale state from whatever render closed over it.
  const matchesRef = useRef(matches);     useEffect(() => { matchesRef.current = matches },     [matches])
  const playersRef = useRef(players);     useEffect(() => { playersRef.current = players },     [players])
  const practicesRef = useRef(practices); useEffect(() => { practicesRef.current = practices }, [practices])
  const matches2Ref = useRef(matches2);     useEffect(() => { matches2Ref.current = matches2 },     [matches2])
  const players2Ref = useRef(players2);     useEffect(() => { players2Ref.current = players2 },     [players2])
  const practices2Ref = useRef(practices2); useEffect(() => { practices2Ref.current = practices2 }, [practices2])

  // Merge matches: dedup by ID first, then by date+opponent fingerprint.
  // Anything tombstoned (deliberately deleted, here or on any other synced
  // device) is dropped from the incoming side first — otherwise a union
  // merge has no way to represent a deletion, and whatever's remote just
  // keeps winning it back.
  function mergeMatches(local: Match[], incoming: Match[], deleted: string[]): Match[] {
    const byId = new Map(local.map(m => [m.id, m]))
    const fingerprints = new Set(local.map(m => `${m.date}|${m.opponent.toLowerCase().trim()}`))
    for (const m of incoming) {
      if (deleted.includes(m.id)) continue
      if (byId.has(m.id)) continue
      const fp = `${m.date}|${m.opponent.toLowerCase().trim()}`
      if (fingerprints.has(fp)) continue
      byId.set(m.id, m)
      fingerprints.add(fp)
    }
    return Array.from(byId.values())
  }

  // Merge players: dedup by ID, then by name+number. Same tombstone
  // filtering as mergeMatches, for the same reason.
  function mergePlayers(local: Player[], incoming: Player[], deleted: string[]): Player[] {
    const byId = new Map(local.map(p => [p.id, p]))
    const byKey = new Set(local.map(p => `${p.name.toLowerCase().trim()}|${p.number}`))
    for (const p of incoming) {
      if (deleted.includes(p.id)) continue
      if (byId.has(p.id)) continue
      const key = `${p.name.toLowerCase().trim()}|${p.number}`
      if (byKey.has(key)) continue
      byId.set(p.id, p)
      byKey.add(key)
    }
    return Array.from(byId.values())
  }

  // Merge an array deduped by plain id (practices, player notes) — same
  // tombstone filtering as mergeMatches/mergePlayers.
  function mergeById<T extends { id: string }>(local: T[], incoming: T[], deleted: string[]): T[] {
    const byId = new Map(local.map(x => [x.id, x]))
    for (const x of incoming) if (!deleted.includes(x.id) && !byId.has(x.id)) byId.set(x.id, x)
    return Array.from(byId.values())
  }

  // Tournament reviews are keyed by tournament name, not id — two coaches
  // can independently save a review for the same tournament under different
  // ids, and those should reconcile into one entry, not duplicate.
  function mergeReviews(local: TournamentReview[], incoming: TournamentReview[]): TournamentReview[] {
    const byTournament = new Map(local.map(r => [r.tournament, r]))
    for (const r of incoming) if (!byTournament.has(r.tournament)) byTournament.set(r.tournament, r)
    return Array.from(byTournament.values())
  }

  // Merge an incoming array into a localStorage key, deduping by id
  function mergeToLocalStorage(key: string, incoming: { id: string }[]) {
    try {
      const local: { id: string }[] = JSON.parse(localStorage.getItem(key) ?? '[]')
      const byId = new Map(local.map(x => [x.id, x]))
      for (const item of incoming) byId.set(item.id, item)
      localStorage.setItem(key, JSON.stringify([...byId.values()]))
    } catch { /* ignore */ }
  }

  // Silent pull from team blob and merge into local state (always team 1 data)
  async function pullTeamData(ct = coachTeamRef.current) {
    if (!ct) return
    try {
      const res = await fetch(`/api/team?action=pull&code=${encodeURIComponent(ct.code)}`)
      if (!res.ok) return
      const data = await res.json() as {
        matches: Match[]; players: Player[]
        practices?: PracticeSession[]; playerNotes?: PlayerNote[]; tournamentReviews?: TournamentReview[]
        tombstones?: Tombstones
        scoutSessions?: { id: string }[]; calEvents?: { id: string }[]; practicePlans?: { id: string }[]
      }
      // Union in anything the other coach has deleted before using the
      // updated list to filter this merge — same reasoning as the personal
      // sync above: a plain union merge can't represent a deletion on its
      // own, so without this, one coach's delete keeps getting handed back
      // by the other coach's still-unaware device.
      const mergedTombstones: Tombstones = {
        matches:     Array.from(new Set([...tombstonesRef.current.matches,     ...(data.tombstones?.matches     ?? [])])),
        players:     Array.from(new Set([...tombstonesRef.current.players,     ...(data.tombstones?.players     ?? [])])),
        practices:   Array.from(new Set([...tombstonesRef.current.practices,   ...(data.tombstones?.practices   ?? [])])),
        playerNotes: Array.from(new Set([...tombstonesRef.current.playerNotes, ...(data.tombstones?.playerNotes ?? [])])),
      }
      tombstonesRef.current = mergedTombstones
      setTombstones(mergedTombstones)

      setMatches(prev => mergeMatches(prev, data.matches ?? [], mergedTombstones.matches))
      setPlayers(prev => mergePlayers(prev, data.players ?? [], mergedTombstones.players))
      if (data.practices?.length)         setPractices(prev => mergeById(prev, data.practices!, mergedTombstones.practices))
      if (data.playerNotes?.length)       setPlayerNotes(prev => mergeById(prev, data.playerNotes!, mergedTombstones.playerNotes))
      if (data.tournamentReviews?.length) setTournamentReviews(prev => mergeReviews(prev, data.tournamentReviews!))
      if (data.scoutSessions?.length) mergeToLocalStorage('vb_scouting', data.scoutSessions)
      if (data.calEvents?.length)     mergeToLocalStorage('vb_calendar', data.calEvents)
      if (data.practicePlans?.length) mergeToLocalStorage('vb_plans',    data.practicePlans)
    } catch { /* silent — network down or team expired */ }
  }

  // Called by tools (Scout/Calendar/Planner) after any local save — pushes their data to team blob
  function onToolSync() {
    const ct = coachTeamRef.current
    if (!ct) return
    try {
      const scoutSessions = JSON.parse(localStorage.getItem('vb_scouting') ?? '[]')
      const calEvents     = JSON.parse(localStorage.getItem('vb_calendar') ?? '[]')
      const practicePlans = JSON.parse(localStorage.getItem('vb_plans')    ?? '[]')
      fetch('/api/team?action=push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: ct.code, scoutSessions, calEvents, practicePlans }),
      }).catch(() => {})
    } catch { /* ignore */ }
  }

  // Debounced push to server on any data change. The actual network call is
  // pulled out into flushPendingPush() and the data to send is stashed in a
  // ref, rather than sent straight from inside the setTimeout — so if the
  // tab gets backgrounded or closed before the debounce fires, a page-hide
  // listener (below) can flush that same pending push immediately instead
  // of losing whatever was just tracked. A stat entered right before
  // switching apps was exactly the kind of change this used to drop
  // silently: nothing pushed it, so a sync on any other device had nothing
  // to pull.
  const pushTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingPushRef = useRef<{
    m: Match[]; p: Player[]; pr: PracticeSession[]
    m2: Match[]; p2: Player[]; pr2: PracticeSession[]
    s: TeamSettings; pn: PlayerNote[]; tr: TournamentReview[]
  } | null>(null)

  function flushPendingPush() {
    if (pushTimer.current) { clearTimeout(pushTimer.current); pushTimer.current = null }
    const pending = pendingPushRef.current
    if (!pending || !session) return
    pendingPushRef.current = null
    const { m, p, pr, m2, p2, pr2, s, pn, tr } = pending
    pushUserData(session.token, {
      matches: m,  players: p,  practices: pr,
      matches2: m2, players2: p2, practices2: pr2,
      settings: s,
      tombstones: tombstonesRef.current,
    })
    // Also push team 1 data to shared team blob so other coaches get it
    const ct = coachTeamRef.current
    if (ct) {
      const scoutSessions = JSON.parse(localStorage.getItem('vb_scouting') ?? '[]')
      const calEvents     = JSON.parse(localStorage.getItem('vb_calendar') ?? '[]')
      const practicePlans = JSON.parse(localStorage.getItem('vb_plans')    ?? '[]')
      fetch('/api/team?action=push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: ct.code, matches: m, players: p, practices: pr,
          playerNotes: pn, tournamentReviews: tr,
          tombstones: tombstonesRef.current,
          scoutSessions, calEvents, practicePlans,
        }),
      }).catch(() => {})
    }
  }

  function schedulePush(
    m: Match[], p: Player[], pr: PracticeSession[],
    m2: Match[], p2: Player[], pr2: PracticeSession[],
    s: TeamSettings, pn: PlayerNote[], tr: TournamentReview[],
  ) {
    if (!session) return
    pendingPushRef.current = { m, p, pr, m2, p2, pr2, s, pn, tr }
    if (pushTimer.current) clearTimeout(pushTimer.current)
    pushTimer.current = setTimeout(flushPendingPush, 1500)
  }

  useEffect(() => {
    if (session) schedulePush(matches, players, practices, matches2, players2, practices2, teamSettings, playerNotes, tournamentReviews)
  }, [matches, players, practices, matches2, players2, practices2, teamSettings, playerNotes, tournamentReviews])

  // Flush any pending push the instant the app is backgrounded or closed —
  // 'visibilitychange'/'hidden' and 'pagehide' are the signals mobile
  // browsers/WebViews actually fire reliably before suspending or killing
  // the page, unlike 'beforeunload'.
  useEffect(() => {
    function onHide() {
      if (document.visibilityState === 'hidden') flushPendingPush()
    }
    function onPageHide() { flushPendingPush() }
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('pagehide', onPageHide)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('pagehide', onPageHide)
    }
  }, [session])

  // Auto-pull team data silently on app load (if already signed in and in a team)
  useEffect(() => {
    if (session && coachTeam) pullTeamData(coachTeam)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Pull server data, merge with whatever's local (by id, remote wins ties),
  // push the merged result back, then pull shared team data. Reads local
  // state from the refs above rather than closing over matches/players/etc
  // directly, so it's safe to call from an effect or event listener — not
  // just a click handler — without ever acting on stale state.
  async function pullAndMergePersonalData(s: Session) {
    const remote = await pullUserData(s.token) as {
      matches: Match[]; players: Player[]; practices: PracticeSession[]
      matches2?: Match[]; players2?: Player[]; practices2?: PracticeSession[]
      settings?: TeamSettings
      tombstones?: Tombstones
    }

    // Union in whatever this account's other devices have ever deleted,
    // before using the (now up to date) tombstone list to filter what the
    // remote merge is about to bring back in. Without this, deleting
    // something on device A only ever sticks on device A: device B's own
    // next sync would otherwise just hand the deleted item straight back.
    const mergedTombstones: Tombstones = {
      matches:     Array.from(new Set([...tombstonesRef.current.matches,     ...(remote.tombstones?.matches     ?? [])])),
      players:     Array.from(new Set([...tombstonesRef.current.players,     ...(remote.tombstones?.players     ?? [])])),
      practices:   Array.from(new Set([...tombstonesRef.current.practices,   ...(remote.tombstones?.practices   ?? [])])),
      playerNotes: Array.from(new Set([...tombstonesRef.current.playerNotes, ...(remote.tombstones?.playerNotes ?? [])])),
    }
    tombstonesRef.current = mergedTombstones
    setTombstones(mergedTombstones)

    function mergeById<T extends { id: string }>(rem: T[], local: T[], deleted: string[]): T[] {
      const remoteIds = new Set(rem.map(x => x.id))
      return [...rem.filter(x => !deleted.includes(x.id)), ...local.filter(x => !remoteIds.has(x.id) && !deleted.includes(x.id))]
    }

    const mM   = mergeById(remote.matches   ?? [], matchesRef.current,   mergedTombstones.matches)
    const mP   = mergeById(remote.players   ?? [], playersRef.current,   mergedTombstones.players)
    const mPr  = mergeById(remote.practices ?? [], practicesRef.current, mergedTombstones.practices)
    const mM2  = mergeById(remote.matches2  ?? [], matches2Ref.current,   mergedTombstones.matches)
    const mP2  = mergeById(remote.players2  ?? [], players2Ref.current,   mergedTombstones.players)
    const mPr2 = mergeById(remote.practices2 ?? [], practices2Ref.current, mergedTombstones.practices)

    setMatches(mM);   setPlayers(mP);   setPractices(mPr)
    setMatches2(mM2); setPlayers2(mP2); setPractices2(mPr2)
    if (remote.settings) handleSettingsChange(remote.settings)

    await pushUserData(s.token, {
      matches: mM, players: mP, practices: mPr,
      matches2: mM2, players2: mP2, practices2: mPr2,
      settings: remote.settings ?? teamSettings,
      tombstones: mergedTombstones,
    })

    // After personal data is synced, also pull shared team data
    if (coachTeamRef.current) await pullTeamData(coachTeamRef.current)
  }

  // On sign-in: pull server data, merge with local, then pull team data
  async function handleSignIn(s: Session) {
    setSession(s)
    setSyncing(true)
    setSyncError('')
    try {
      await pullAndMergePersonalData(s)
    } catch (e) {
      if (e instanceof Error && e.message === 'session_expired') {
        saveSession(null); setSession(null)
      } else {
        setSyncError("Couldn't sync — working offline.")
      }
    } finally {
      setSyncing(false)
    }
  }

  async function handleSyncNow() {
    if (!session) return
    await pullAndMergePersonalData(session)
  }

  // Auto-pull personal data once at launch if already signed in from a
  // previous visit — without this, a change made on another device only
  // ever reaches this one the next time someone explicitly signs in again or
  // taps "Sync Now" in Settings, which is exactly why two devices signed
  // into the same account can look out of sync with each other.
  useEffect(() => {
    if (session) pullAndMergePersonalData(session).catch(() => { /* offline — keep local data, retry next launch */ })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Also re-pull whenever the app comes back to the foreground, so switching
  // back from another app picks up anything tracked elsewhere in the
  // meantime instead of showing stale numbers until the next explicit sync.
  useEffect(() => {
    function onVisible() {
      if (document.visibilityState === 'visible' && session) {
        pullAndMergePersonalData(session).catch(() => { /* offline — try again next time */ })
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [session])

  function handleSignOut() {
    if (session) fetch('/api/auth?action=signout', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: session.token }),
    }).catch(() => {})
    saveSession(null)
    setSession(null)
  }

  function handleSettingsChange(s: TeamSettings) {
    saveSettings(s)
    applyColorVars(isPro ? s : { ...DEFAULT_SETTINGS, colorMode: s.colorMode })
    setTeamSettings(s)
  }

  function handleCoachTeamChange(t: CoachTeam | null) {
    saveCoachTeam(t); setCoachTeam(t)
  }

  function handleSaveMatch(match: Match) {
    setActiveMatches(prev => [...prev, match])
    setTab('history')
  }

  // Records that an id was deliberately deleted so a future sync merge
  // (which is otherwise just a union of remote + local) never brings it
  // back from another device, the shared team blob, or a lagging push.
  function tombstone(kind: keyof Tombstones, id: string) {
    setTombstones(prev => prev[kind].includes(id) ? prev : { ...prev, [kind]: [...prev[kind], id] })
  }

  function handleDeleteMatch(id: string) {
    tombstone('matches', id)
    setActiveMatches(prev => prev.filter(m => m.id !== id))
  }

  // Roster hands back a whole new array rather than a single id to remove,
  // so a removal is detected by diffing against what was there before.
  function handleRosterChange(next: Player[]) {
    const nextIds = new Set(next.map(p => p.id))
    for (const p of activePlayers) if (!nextIds.has(p.id)) tombstone('players', p.id)
    setActivePlayers(next)
  }

  function handleEditMatch(updated: Match) {
    setActiveMatches(prev => prev.map(m => m.id === updated.id ? updated : m))
  }

  function handleOpenTutorial() {
    setShowOnboarding(true)
  }

  function handleFinishOnboarding() {
    localStorage.setItem('vb_onboarded', '1')
    setShowOnboarding(false)
  }

  function handleSyncTeamData(newMatches: Match[], newPlayers: Player[]) {
    setMatches(prev => mergeMatches(prev, newMatches, tombstonesRef.current.matches))
    setPlayers(prev => mergePlayers(prev, newPlayers, tombstonesRef.current.players))
  }

  function handleLoadDemo() {
    setActivePlayers(prev => {
      const ids = new Set(prev.map(p => p.id))
      return [...prev, ...SEED_PLAYERS.filter(p => !ids.has(p.id))]
    })
    setActiveMatches(prev => {
      const ids = new Set(prev.map(m => m.id))
      return [...prev, ...SEED_MATCHES.filter(m => !ids.has(m.id))]
    })
    setActivePractices(prev => {
      const ids = new Set(prev.map(p => p.id))
      return [...prev, ...SEED_PRACTICES.filter(p => !ids.has(p.id))]
    })
  }

  function handleClearDemo() {
    const pIds  = new Set(SEED_PLAYERS.map(p => p.id))
    const mIds  = new Set(SEED_MATCHES.map(m => m.id))
    const prIds = new Set(SEED_PRACTICES.map(p => p.id))
    setActivePlayers(prev => prev.filter(p => !pIds.has(p.id)))
    setActiveMatches(prev => prev.filter(m => !mIds.has(m.id)))
    setActivePractices(prev => prev.filter(p => !prIds.has(p.id)))
  }

  const [liveGameStarted, setLiveGameStarted] = useState(false)
  const [toolActive, setToolActive] = useState(false)
  const showAd = !isPro && !(tab === 'live' && liveGameStarted)
  // Live game (in progress) and an open Tool manage their own internal
  // scrolling to fit the viewport exactly — letting the outer content
  // wrapper scroll too causes a few pixels of stray "slop" scroll.
  const contentScrollLocked = (tab === 'live' && liveGameStarted) || (tab === 'tools' && toolActive)

  // --- Auth gate ---
  if (showOnboarding) return <Onboarding onDone={handleFinishOnboarding} />

  if (!session) return <AuthScreen onSignIn={handleSignIn} />

  if (syncing) {
    return (
      <div className="min-h-screen bg-navy-900 flex flex-col items-center justify-center gap-4">
        <div className="w-10 h-10 border-2 border-vr-500 border-t-transparent rounded-full animate-spin" />
        <p className="text-gray-400 text-sm">Syncing your stats…</p>
      </div>
    )
  }

  const TABS: { id: Tab; label: string; icon: string }[] = [
    { id: 'roster',  label: 'Roster',  icon: '👥' },
    { id: 'live',    label: 'Live',    icon: '🏐' },
    { id: 'history', label: 'History', icon: '📋' },
    { id: 'season',  label: 'Season',  icon: '📊' },
    { id: 'tools',   label: 'Tools',   icon: '🛠️' },
  ]

  const hasTeam2 = isPro && (players2.length > 0 || teamSettings.team2Name !== 'Team 2')

  return (
    <div className="relative flex flex-col h-dvh bg-navy-900 overflow-hidden overscroll-none">
      {/* Header */}
      <div className="bg-navy-800 border-b border-white/10 px-4 pb-3 pt-[calc(0.75rem+env(safe-area-inset-top))] shrink-0 flex items-center gap-3">
        {isPro && logo ? (
          <img src={logo} alt="Team logo" className="w-8 h-8 rounded-full object-cover border border-white/20 shrink-0" />
        ) : (
          <svg width="32" height="32" viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg">
            <circle cx="16" cy="16" r="16" fill={isPro ? teamSettings.primaryColor : DEFAULT_SETTINGS.primaryColor} />
            <text x="16" y="22" textAnchor="middle" fontSize="18" fill={isPro ? teamSettings.secondaryColor : DEFAULT_SETTINGS.secondaryColor}>
              {isPro ? '⚔' : '🏐'}
            </text>
          </svg>
        )}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="text-white font-bold text-lg leading-tight tracking-tight truncate">
              {activeTeamName}
            </h1>
            {recMode && (
              <span className="text-[9px] font-black px-1.5 py-0.5 rounded bg-green-800/60 border border-green-600/40 text-green-300 shrink-0">
                REC
              </span>
            )}
          </div>
          <p className="text-pb-400 text-xs font-medium leading-none truncate">
            {syncError
              ? <span className="text-yellow-500">{syncError}</span>
              : hasTeam2
                ? <button onClick={() => handleSettingsChange({ ...teamSettings, activeTeam: activeTeam === 1 ? 2 : 1 })}
                    className="tap-btn text-pb-400 underline underline-offset-2">
                    {activeTeam === 1 ? `Switch to ${teamSettings.team2Name}` : `Switch to ${teamSettings.teamName}`}
                  </button>
                : coachTeam && isPro ? 'Volleyball Stats · 👥 Team' : 'Volleyball Stats'
            }
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {isPro ? (
            <span className="text-xs font-bold px-2 py-1 rounded-full bg-vr-800 border border-vr-500/40 text-vr-300">
              ⚡ Pro
            </span>
          ) : (
            <button onClick={openModal}
              className="tap-btn text-xs font-bold px-3 py-1.5 rounded-full bg-vr-700 text-white border border-vr-500">
              Upgrade ⚡
            </button>
          )}
          <button onClick={() => setShowSettings(true)}
            className="tap-btn w-8 h-8 rounded-full bg-navy-700 border border-white/10 flex items-center justify-center text-gray-400 text-base">
            ⚙
          </button>
        </div>
      </div>

      {/* Content */}
      <div className={`flex-1 relative min-h-0 overscroll-contain ${contentScrollLocked ? 'overflow-hidden' : 'overflow-y-auto'}`}>
        <div className={tab === 'roster' ? '' : 'hidden'}>
          <Roster players={activePlayers} onChange={handleRosterChange} />
        </div>
        <div className={tab === 'live' ? 'h-full flex flex-col' : 'hidden'}>
          <LiveGame
            players={activePlayers}
            onSaveMatch={handleSaveMatch}
            onGameStartedChange={setLiveGameStarted}
            isPro={isPro}
            teamName={activeTeamName}
            recMode={recMode}
            bestOf5={teamSettings.bestOf5}
            celebrationAnimations={teamSettings.celebrationAnimations}
            autoAssist={teamSettings.autoAssist}
            sponsors={isPro ? (activeTeam === 2 ? teamSettings.team2Sponsors : teamSettings.sponsors) : []}
            showSponsors={isPro && teamSettings.showSponsors}
            matches={activeMatches}
          />
        </div>
        <div className={tab === 'history' ? '' : 'hidden'}>
          <MatchHistory
            matches={activeMatches}
            players={activePlayers}
            onDelete={handleDeleteMatch}
            onEdit={handleEditMatch}
            onLoadDemo={handleLoadDemo}
            onClearDemo={handleClearDemo}
          />
        </div>
        <div className={tab === 'season' ? '' : 'hidden'}>
          <SeasonStats
            matches={activeMatches}
            players={activePlayers}
            practices={activePractices}
            notes={activePlayerNotes}
            onAddNote={handleAddPlayerNote}
            onDeleteNote={handleDeletePlayerNote}
            tournamentReviews={activeTournamentReviews}
            onSaveTournamentReview={handleSaveTournamentReview}
            isPro={isPro}
            onUpgrade={openModal}
          />
        </div>
        <div className={tab === 'tools' ? 'h-full flex flex-col' : 'hidden'}>
          <Tools
            isPro={isPro}
            onUpgrade={openModal}
            players={activePlayers}
            matches={activeMatches}
            practices={activePractices}
            onSavePractice={s => setActivePractices(prev => [...prev, s])}
            onDeletePractice={id => { tombstone('practices', id); setActivePractices(prev => prev.filter(p => p.id !== id)) }}
            onToolSync={onToolSync}
            onActiveChange={setToolActive}
          />
        </div>
      </div>

      {/* Settings overlay */}
      {showSettings && (
        <div className="absolute inset-0 z-50 bg-navy-900 flex flex-col">
          <div className="bg-navy-800 border-b border-white/10 px-4 pb-3 pt-[calc(0.75rem+env(safe-area-inset-top))] flex items-center shrink-0">
            <button onClick={() => setShowSettings(false)} className="tap-btn text-gray-400 text-sm">← Back</button>
            <p className="flex-1 text-center text-white font-bold text-sm">Settings</p>
            <div className="w-14" />
          </div>
          <div className="flex-1 overflow-y-auto">
            <SettingsPage
              settings={teamSettings}
              onSettingsChange={handleSettingsChange}
              isPro={isPro}
              onUpgrade={openModal}
              coachTeam={coachTeam}
              onCoachTeamChange={handleCoachTeamChange}
              matches={activeMatches}
              players={activePlayers}
              onSyncTeamData={handleSyncTeamData}
              session={session}
              onSignOut={handleSignOut}
              onSyncNow={handleSyncNow}
              logo={logo}
              onLogoChange={handleLogoChange}
              onTutorial={handleOpenTutorial}
            />
          </div>
        </div>
      )}

      {showAd && <AdBanner />}

      <nav className="bg-navy-800 border-t border-white/10 flex shrink-0 pb-[env(safe-area-inset-bottom)]">
        {TABS.map(t => (
          <button key={t.id}
            onClick={() => setTab(t.id)}
            className={`tap-btn flex-1 flex flex-col items-center gap-1 py-3 transition-colors ${tab === t.id ? '' : 'text-gray-500'}`}
            style={tab === t.id ? { color: isPro ? teamSettings.primaryColor : DEFAULT_SETTINGS.primaryColor } : {}}
          >
            <span className="text-xl">{t.icon}</span>
            <span className="text-[10px] font-medium">{t.label}</span>
            {tab === t.id && (
              <span className="w-4 h-0.5 rounded-full mt-0.5" style={{ backgroundColor: isPro ? teamSettings.primaryColor : DEFAULT_SETTINGS.primaryColor }} />
            )}
          </button>
        ))}
      </nav>

      {modal}
    </div>
  )
}
