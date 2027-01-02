import { useState } from 'react'
import type { Player, Match, PracticeSession, SetStats, PlayerStats, TeamGameTeam } from '../types'
import { EMPTY_STATS } from '../types'
import { computeImpactScores, initialTwoTeams, type PresetTeams } from '../utils/teamSplit'

interface Props {
  players: Player[]
  matches: Match[]
  practices: PracticeSession[]
  presetTeams?: PresetTeams | null
  onSave: (s: PracticeSession) => void
  onCancel: () => void
}

function blankSet(players: Player[]): SetStats {
  const s: SetStats = {}
  for (const p of players) s[p.id] = EMPTY_STATS()
  return s
}

// Every rep is a zero-sum point for one side or the other. An Ace or Error
// is a complete rep on its own (nobody touches the ball, so only the server
// gets a stat line for it). A serve that's "In" only resolves once the
// receiving team's passer rating comes in, at which point the same
// scoring applies based on that rating.
function aceDelta()    { return { serverDelta:  1, passerDelta:  0 } }
function errorDelta()  { return { serverDelta:  0, passerDelta:  1 } }
function passDelta(rating: number) {
  if (rating === 3) return { serverDelta: 0, passerDelta:  1 }
  if (rating === 1) return { serverDelta: 1, passerDelta:  0 }
  if (rating === 0) return { serverDelta: 0, passerDelta: -1 }
  return { serverDelta: 0, passerDelta: 0 } // 2-pass: wash
}

type ServeOutcome = 'ace' | 'in' | 'error'

interface RepEvent {
  kind: 'serve' | 'pass'
  playerId: string
  serveOutcome?: ServeOutcome
  passRating?: number
  serverDelta: number
  passerDelta: number
}

function ServerCard({ p, ps, onTap }: {
  p: Player; ps: PlayerStats; onTap: (outcome: ServeOutcome) => void
}) {
  const pct = ps.serveAttempts > 0 ? Math.round(((ps.serveAttempts - ps.serveErrors) / ps.serveAttempts) * 100) : null
  return (
    <div className="bg-navy-800 border border-white/10 rounded-2xl p-2 flex flex-col items-stretch gap-2 min-w-0">
      <div className="min-w-0">
        <p className="text-white font-bold truncate text-xs">#{p.number} {p.name}</p>
        <p className="text-gray-500 text-[11px]">
          {ps.serveAttempts} srv · {ps.aces} ace{ps.aces === 1 ? '' : 's'} · {ps.serveErrors} err
          {pct !== null && ` · ${pct}%`}
        </p>
      </div>
      <div className="flex gap-1.5 w-full">
        <button onClick={() => onTap('ace')}
          className="tap-btn flex-1 py-2 rounded-xl text-xs font-bold bg-yellow-900/40 border border-yellow-600/50 text-yellow-300">
          Ace
        </button>
        <button onClick={() => onTap('in')}
          className="tap-btn flex-1 py-2 rounded-xl text-xs font-bold bg-navy-700 border border-white/10 text-gray-300">
          In
        </button>
        <button onClick={() => onTap('error')}
          className="tap-btn flex-1 py-2 rounded-xl text-xs font-bold bg-red-900/40 border border-red-600/50 text-red-300">
          Err
        </button>
      </div>
    </div>
  )
}

const PASS_RATINGS = [
  { value: 0, label: '0', color: 'bg-red-900/40 border-red-600/50 text-red-300' },
  { value: 1, label: '1', color: 'bg-orange-900/40 border-orange-600/50 text-orange-300' },
  { value: 2, label: '2', color: 'bg-cyan-900/40 border-cyan-600/50 text-cyan-300' },
  { value: 3, label: '3', color: 'bg-green-900/40 border-green-600/50 text-green-300' },
]

function PasserCard({ p, ps, onTap }: {
  p: Player; ps: PlayerStats; onTap: (rating: number) => void
}) {
  const avg = ps.passAttempts > 0 ? (ps.passRatingTotal / ps.passAttempts).toFixed(1) : '—'
  return (
    <div className="bg-navy-800 border border-white/10 rounded-2xl p-2 flex flex-col items-stretch gap-2 min-w-0">
      <div className="min-w-0">
        <p className="text-white font-bold truncate text-xs">#{p.number} {p.name}</p>
        <p className="text-gray-500 text-[11px]">{avg} avg · {ps.passAttempts} pass{ps.passAttempts === 1 ? '' : 'es'}</p>
      </div>
      <div className="flex gap-1.5 w-full">
        {PASS_RATINGS.map(r => (
          <button key={r.value} onClick={() => onTap(r.value)}
            className={`tap-btn flex-1 h-9 rounded-xl text-sm font-black border ${r.color}`}>
            {r.label}
          </button>
        ))}
      </div>
    </div>
  )
}

export default function ServersVsPassersDrill({ players, matches, practices, presetTeams, onSave, onCancel }: Props) {
  const scores = computeImpactScores(players, matches, practices)
  const [teamA, teamB] = initialTwoTeams(players, scores, presetTeams)

  const [serversIsA, setServersIsA] = useState(true)
  const serverTeam: TeamGameTeam = serversIsA ? teamA : teamB
  const passerTeam: TeamGameTeam = serversIsA ? teamB : teamA

  const [stats, setStats] = useState<SetStats>(() => blankSet(players))
  const [serverScore, setServerScore] = useState(0)
  const [passerScore, setPasserScore] = useState(0)
  const [history, setHistory] = useState<RepEvent[]>([])
  const [winner, setWinner] = useState<'servers' | 'passers' | null>(null)
  const [repsGoal, setRepsGoal] = useState<number | null>(50)

  function playerById(id: string) { return players.find(p => p.id === id) }
  const serverPlayers = serverTeam.playerIds.map(playerById).filter((p): p is Player => !!p)
  const passerPlayers = passerTeam.playerIds.map(playerById).filter((p): p is Player => !!p)

  // A rep is "done" once it has a resolved outcome — an ace/error stands on
  // its own, a pass rating resolves the "In" serve that came before it. The
  // "In" tap itself doesn't count yet; it's just waiting on the pass rating.
  const repCount = history.filter(h => h.kind === 'pass' || h.serveOutcome !== 'in').length
  const goalReached = repsGoal !== null && repCount >= repsGoal
  const aheadTeam = serverScore === passerScore ? null : serverScore > passerScore ? 'servers' : 'passers'

  function tapServe(playerId: string, outcome: ServeOutcome) {
    const { serverDelta, passerDelta } = outcome === 'ace' ? aceDelta() : outcome === 'error' ? errorDelta() : { serverDelta: 0, passerDelta: 0 }
    setStats(prev => {
      const ps = prev[playerId] ?? EMPTY_STATS()
      return {
        ...prev,
        [playerId]: {
          ...ps,
          serveAttempts: ps.serveAttempts + 1,
          aces: ps.aces + (outcome === 'ace' ? 1 : 0),
          serveErrors: ps.serveErrors + (outcome === 'error' ? 1 : 0),
        },
      }
    })
    setServerScore(s => s + serverDelta)
    setPasserScore(s => s + passerDelta)
    setHistory(h => [...h, { kind: 'serve', playerId, serveOutcome: outcome, serverDelta, passerDelta }])
  }

  function tapPass(playerId: string, rating: number) {
    const { serverDelta, passerDelta } = passDelta(rating)
    setStats(prev => {
      const ps = prev[playerId] ?? EMPTY_STATS()
      return {
        ...prev,
        [playerId]: {
          ...ps,
          passAttempts: ps.passAttempts + 1,
          passRatingTotal: ps.passRatingTotal + rating,
        },
      }
    })
    setServerScore(s => s + serverDelta)
    setPasserScore(s => s + passerDelta)
    setHistory(h => [...h, { kind: 'pass', playerId, passRating: rating, serverDelta, passerDelta }])
  }

  function undo() {
    if (history.length === 0) return
    const last = history[history.length - 1]
    setStats(prev => {
      const ps = prev[last.playerId]
      if (!ps) return prev
      if (last.kind === 'serve') {
        return {
          ...prev,
          [last.playerId]: {
            ...ps,
            serveAttempts: Math.max(0, ps.serveAttempts - 1),
            aces: Math.max(0, ps.aces - (last.serveOutcome === 'ace' ? 1 : 0)),
            serveErrors: Math.max(0, ps.serveErrors - (last.serveOutcome === 'error' ? 1 : 0)),
          },
        }
      }
      return {
        ...prev,
        [last.playerId]: {
          ...ps,
          passAttempts: Math.max(0, ps.passAttempts - 1),
          passRatingTotal: ps.passRatingTotal - (last.passRating ?? 0),
        },
      }
    })
    setServerScore(s => s - last.serverDelta)
    setPasserScore(s => s - last.passerDelta)
    setHistory(history.slice(0, -1))
  }

  function switchSides() {
    setServersIsA(v => !v)
  }

  function save() {
    onSave({
      id: crypto.randomUUID(),
      date: new Date().toISOString().split('T')[0],
      name: 'Servers vs Passers',
      teamLabel: '',
      notes: '',
      scrimmages: [stats],
      drillType: 'servers_vs_passers',
      serversVsPassers: { serverTeam, passerTeam, serverScore, passerScore, winner, repsGoal: repsGoal ?? undefined },
    })
  }

  return (
    <div className="flex flex-col h-full">
      <div className="bg-navy-800 border-b border-white/10 px-4 py-3 flex items-center shrink-0 gap-2">
        <button onClick={onCancel} className="tap-btn text-gray-400 text-sm">Cancel</button>
        <p className="flex-1 text-center text-white font-bold text-sm truncate px-2">Servers vs Passers</p>
        <button onClick={save} className="tap-btn text-vr-300 font-bold text-sm">End</button>
      </div>

      {/* Running score + switch sides */}
      <div className="px-3 pt-3 shrink-0">
        <div className="bg-navy-800 border border-white/10 rounded-2xl p-3 flex items-center justify-around text-center">
          <div>
            <p className="text-vr-300 text-2xl font-black leading-none">{serverScore}</p>
            <p className="text-gray-500 text-[11px] mt-0.5">{serverTeam.name} serving</p>
          </div>
          <button onClick={switchSides} className="tap-btn text-gray-500 text-[11px] font-bold px-2 py-1 rounded-lg border border-white/10 bg-navy-700">
            🔁 Switch Sides
          </button>
          <div>
            <p className="text-cyan-300 text-2xl font-black leading-none">{passerScore}</p>
            <p className="text-gray-500 text-[11px] mt-0.5">{passerTeam.name} passing</p>
          </div>
        </div>
        <p className="text-gray-600 text-[10px] text-center mt-1.5">
          {presetTeams && (presetTeams.team1.length > 0 || presetTeams.team2.length > 0)
            ? "Using today's Team 1 / Team 2 split."
            : 'Auto-split by season stats.'}
          {' '}Only each team's own names show up in its own role — switch anytime without losing stats.
        </p>

        {/* Reps goal: Pass Challenge-style target rep count, then compare scores */}
        <div className="bg-navy-800 border border-white/10 rounded-2xl p-3 mt-2">
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <p className="text-gray-500 text-xs font-bold uppercase tracking-widest">🎯 Reps Goal</p>
            {repsGoal !== null ? (
              <div className="flex items-center gap-1.5">
                <input type="number" min={1} value={repsGoal}
                  onChange={e => setRepsGoal(Math.max(1, Number(e.target.value) || 1))}
                  className="w-16 bg-navy-700 border border-white/20 rounded-lg px-2 py-1 text-white text-sm text-center outline-none focus:border-pb-500" />
                <button onClick={() => setRepsGoal(null)} className="tap-btn text-gray-500 text-[11px]">No Goal</button>
              </div>
            ) : (
              <button onClick={() => setRepsGoal(50)} className="tap-btn text-vr-300 text-[11px] font-bold">Set a Goal</button>
            )}
          </div>
          {repsGoal !== null && (
            <>
              <div className="h-2 rounded-full bg-navy-700 overflow-hidden">
                <div className="h-full bg-vr-500 rounded-full transition-all" style={{ width: `${Math.min(100, (repCount / repsGoal) * 100)}%` }} />
              </div>
              <p className="text-gray-500 text-[10px] text-center mt-1">
                {repCount} / {repsGoal} reps
                {goalReached && (
                  aheadTeam ? ` · 🎯 Goal reached — ${aheadTeam === 'servers' ? serverTeam.name : passerTeam.name} ahead ${Math.max(serverScore, passerScore)}–${Math.min(serverScore, passerScore)}`
                  : ' · 🎯 Goal reached — tied'
                )}
              </p>
            </>
          )}
        </div>
      </div>

      {/* Side-by-side: serving team left, passing team right */}
      <div className="flex-1 flex overflow-hidden mt-2">
        <div className="flex-1 overflow-y-auto border-r border-white/10 p-2 flex flex-col gap-2 pb-8 min-w-0">
          <p className="text-vr-300 text-xs font-bold uppercase tracking-widest text-center py-1 shrink-0">🎾 {serverTeam.name} Serving</p>
          {serverPlayers.map(p => (
            <ServerCard key={p.id} p={p} ps={stats[p.id] ?? EMPTY_STATS()} onTap={outcome => tapServe(p.id, outcome)} />
          ))}
        </div>
        <div className="flex-1 overflow-y-auto p-2 flex flex-col gap-2 pb-8 min-w-0">
          <p className="text-cyan-300 text-xs font-bold uppercase tracking-widest text-center py-1 shrink-0">🙌 {passerTeam.name} Passing</p>
          {passerPlayers.map(p => (
            <PasserCard key={p.id} p={p} ps={stats[p.id] ?? EMPTY_STATS()} onTap={rating => tapPass(p.id, rating)} />
          ))}
        </div>
      </div>

      <div className="shrink-0 p-3 border-t border-white/10 bg-navy-800/60">
        <button onClick={undo} disabled={history.length === 0}
          className="tap-btn w-full py-2.5 rounded-xl text-xs font-bold bg-navy-700 border border-white/10 text-gray-400 disabled:opacity-30 mb-3">
          ↩ Undo ({history.length} rep{history.length === 1 ? '' : 's'})
        </button>
        <div className="flex items-center gap-2">
          <p className="text-gray-500 text-xs font-bold shrink-0">Who Won?</p>
          <button onClick={() => setWinner('servers')}
            className={`tap-btn flex-1 py-2 rounded-xl text-xs font-bold border ${winner === 'servers' ? 'bg-green-700 border-green-500 text-white' : 'bg-navy-700 border-white/10 text-gray-400'}`}>
            🏆 Servers
          </button>
          <button onClick={() => setWinner('passers')}
            className={`tap-btn flex-1 py-2 rounded-xl text-xs font-bold border ${winner === 'passers' ? 'bg-green-700 border-green-500 text-white' : 'bg-navy-700 border-white/10 text-gray-400'}`}>
            🏆 Passers
          </button>
          <button onClick={() => setWinner(null)}
            className={`tap-btn flex-1 py-2 rounded-xl text-xs font-bold border ${winner === null ? 'bg-vr-700 border-vr-500 text-white' : 'bg-navy-700 border-white/10 text-gray-400'}`}>
            Tie
          </button>
        </div>
      </div>
    </div>
  )
}
