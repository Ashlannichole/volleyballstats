import { useState } from 'react'
import type { Match, Player, PlayerStats, PracticeSession, PlayerNote, TournamentReview } from '../types'
import { aggregatePlayerStats, buildTeamSummary, killPct, passAvg, hittingPct, mergeStats } from '../utils/statsHelpers'
import { EMPTY_STATS, POSITION_LABELS, POSITION_COLORS } from '../types'
import { LockedSection } from './UpgradePrompt'
import PlayerReport from './PlayerReport'
import TournamentReportView from './TournamentReportView'

interface Props {
  matches: Match[]
  players: Player[]
  practices?: PracticeSession[]
  notes?: PlayerNote[]
  onAddNote?: (playerId: string, text: string) => void
  onDeleteNote?: (id: string) => void
  tournamentReviews?: TournamentReview[]
  onSaveTournamentReview?: (review: Omit<TournamentReview, 'id'> & { id?: string }) => void
  isPro?: boolean
  onUpgrade?: () => void
}

type View = 'overview' | 'progress' | 'players' | 'awards'

// Maps a match date to the calendar weekend it belongs to — Friday and
// Sunday both fold onto that weekend's Saturday, so a Fri/Sat/Sun tournament
// groups together regardless of which of those days actually have matches
// (e.g. a bye on Saturday). A different weekend's Saturday is a different
// anchor, so back-to-back weekends never merge. Weekday matches (Mon-Thu)
// aren't part of a "weekend", so each keeps its own date as its anchor.
// Uses UTC day-of-week throughout since `new Date('YYYY-MM-DD')` parses as
// UTC midnight — using local getDay()/setDate() here would shift the
// calendar day in timezones behind UTC.
function weekendAnchor(dateStr: string): string {
  const d = new Date(dateStr)
  const day = d.getUTCDay() // 0 = Sunday, 5 = Friday, 6 = Saturday
  if (day === 5) d.setUTCDate(d.getUTCDate() + 1)
  else if (day === 0) d.setUTCDate(d.getUTCDate() - 1)
  else if (day !== 6) return dateStr
  return d.toISOString().slice(0, 10)
}

// Group matches by calendar weekend (see weekendAnchor) — every match played
// the same Fri/Sat/Sun counts as one tournament automatically, regardless of
// what (if anything) is typed into its Tournament field. A typo like
// "KickoffClassic" vs "Kickoff Classic", or a match where the field was left
// blank, still lands in the same report as the rest of that weekend instead
// of silently being left out of the totals and needing a manual fix.
// The tournament name is purely a display label here: whichever non-blank
// name is used by the most matches in that weekend wins (ties go to
// whichever was typed first); if nobody tagged a name at all, the group
// falls back to showing its date range.
function groupByTournament(matches: Match[]): { name: string; matches: Match[] }[] {
  const weekendGroups = new Map<string, Match[]>()
  for (const m of matches) {
    const key = weekendAnchor(m.date)
    if (!weekendGroups.has(key)) weekendGroups.set(key, [])
    weekendGroups.get(key)!.push(m)
  }

  return [...weekendGroups.values()]
    .map(ms => {
      const sorted = [...ms].sort((a, b) => a.date.localeCompare(b.date))
      const nameCounts = new Map<string, number>()
      for (const m of sorted) {
        const trimmed = m.tournament?.trim()
        if (trimmed) nameCounts.set(trimmed, (nameCounts.get(trimmed) ?? 0) + 1)
      }
      let name: string
      if (nameCounts.size > 0) {
        name = [...nameCounts.entries()].sort((a, b) => b[1] - a[1])[0][0]
      } else {
        const first = sorted[0].date, last = sorted[sorted.length - 1].date
        name = first === last ? first : `${first} – ${last}`
      }
      return { name, matches: sorted }
    })
    .sort((a, b) => a.matches[0].date.localeCompare(b.matches[0].date))
}

function teamStats(matches: Match[]) {
  return buildTeamSummary(matches)
}

// A match's W/L/T comes straight from its set counts (ourScore/theirScore
// are literally sets won) — no separate input needed. Pool play is often
// a fixed 2 sets regardless of who's ahead, so a 1-1 split is a genuine
// tie, not a loss; a 3rd set being played at all means the format wanted
// a real decision, so 2-1 (either way) counts as a normal win/loss.
function winLoss(matches: Match[]) {
  let w = 0, l = 0, t = 0
  for (const m of matches) {
    const our = Number(m.ourScore), their = Number(m.theirScore)
    if (our > their) w++
    else if (their > our) l++
    else t++
  }
  return { w, l, t }
}

// Simple inline sparkline SVG
function Sparkline({ values, color = '#5ab3d0' }: { values: number[]; color?: string }) {
  if (values.length < 2) return null
  const min = Math.min(...values)
  const max = Math.max(...values)
  const range = max - min || 1
  const w = 80, h = 28, pad = 3
  const points = values.map((v, i) => {
    const x = pad + (i / (values.length - 1)) * (w - pad * 2)
    const y = h - pad - ((v - min) / range) * (h - pad * 2)
    return `${x},${y}`
  }).join(' ')
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`}>
      <polyline points={points} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      {values.map((v, i) => {
        const x = pad + (i / (values.length - 1)) * (w - pad * 2)
        const y = h - pad - ((v - min) / range) * (h - pad * 2)
        return <circle key={i} cx={x} cy={y} r="2.5" fill={color} />
      })}
    </svg>
  )
}

export default function SeasonStats({ matches, players, practices = [], notes = [], onAddNote, onDeleteNote, tournamentReviews = [], onSaveTournamentReview, isPro = false, onUpgrade }: Props) {
  const [view, setView] = useState<View>(matches.length === 0 && practices.length > 0 ? 'players' : 'overview')
  const [selectedPlayer, setSelectedPlayer] = useState<Player | null>(null)
  const [selectedTournament, setSelectedTournament] = useState<{ name: string; matches: Match[] } | null>(null)

  if (matches.length === 0 && practices.length === 0) {
    return (
      <div className="p-6 text-center mt-12">
        <p className="text-gray-400 text-lg">No match or practice data yet.</p>
        <p className="text-gray-600 text-sm mt-2">Save a match or a practice drill to see season stats.</p>
      </div>
    )
  }

  if (selectedPlayer) {
    return (
      <PlayerReport
        player={selectedPlayer}
        players={players}
        matches={matches}
        practices={practices}
        notes={notes}
        onAddNote={text => onAddNote?.(selectedPlayer.id, text)}
        onDeleteNote={id => onDeleteNote?.(id)}
        onBack={() => setSelectedPlayer(null)}
      />
    )
  }

  if (selectedTournament) {
    return (
      <TournamentReportView
        tournamentName={selectedTournament.name}
        matches={selectedTournament.matches}
        seasonMatches={matches}
        players={players}
        review={tournamentReviews.find(r => r.tournament === selectedTournament.name)}
        onSaveReview={r => onSaveTournamentReview?.(r)}
        onBack={() => setSelectedTournament(null)}
      />
    )
  }

  const tournaments = groupByTournament(matches)
  const { w: totalW, l: totalL, t: totalT } = winLoss(matches)
  const totalSets = matches.reduce((n, m) => n + m.sets.length, 0)
  const team = teamStats(matches)

  return (
    <div className="p-4 max-w-3xl mx-auto pb-8">
      {/* Season headline */}
      <div className="flex items-baseline gap-3 mb-4">
        <h2 className="text-2xl font-bold text-white">Season Stats</h2>
        <span className="text-gray-500 text-sm">{matches.length} matches · {totalSets} sets</span>
      </div>

      {/* View tabs */}
      <div className="flex gap-1 bg-navy-800 rounded-xl p-1 mb-5">
        {([
          { id: 'overview', label: '📊 Overview', locked: false },
          { id: 'progress', label: '📈 Progress', locked: false },
          { id: 'players',  label: '👤 Players',  locked: !isPro },
          { id: 'awards',   label: '🏆 Awards',   locked: !isPro },
        ] as { id: View; label: string; locked: boolean }[]).map(t => (
          <button key={t.id}
            onClick={() => t.locked ? onUpgrade?.() : setView(t.id)}
            className={`tap-btn flex-1 py-2 rounded-lg text-sm font-semibold transition-colors relative ${
              view === t.id ? 'bg-vr-700 text-white' : t.locked ? 'text-gray-600' : 'text-gray-500'
            }`}>
            {t.label}
            {t.locked && <span className="ml-1 text-[9px] text-vr-500 font-bold align-top">PRO</span>}
          </button>
        ))}
      </div>

      {/* ── OVERVIEW ─────────────────────────────────────────────────────────── */}
      {view === 'overview' && (
        <div className="space-y-4">
          {/* Season record */}
          <div className="bg-navy-700 border border-white/10 rounded-2xl p-4">
            <p className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-3">Season Record</p>
            <div className="flex items-center gap-4">
              <div className="text-center">
                <p className="text-4xl font-black text-green-400">{totalW}</p>
                <p className="text-gray-500 text-xs">Wins</p>
              </div>
              <div className="text-gray-600 text-2xl font-light">–</div>
              <div className="text-center">
                <p className="text-4xl font-black text-red-400">{totalL}</p>
                <p className="text-gray-500 text-xs">Losses</p>
              </div>
              {totalT > 0 && (
                <>
                  <div className="text-gray-600 text-2xl font-light">–</div>
                  <div className="text-center">
                    <p className="text-4xl font-black text-gray-400">{totalT}</p>
                    <p className="text-gray-500 text-xs">Ties</p>
                  </div>
                </>
              )}
              <div className="ml-auto text-right">
                <p className="text-white font-bold text-lg">
                  {totalW + totalL + totalT > 0 ? ((totalW / (totalW + totalL + totalT)) * 100).toFixed(0) : 0}%
                </p>
                <p className="text-gray-500 text-xs">Win rate</p>
              </div>
            </div>
            {totalT > 0 && (
              <p className="text-gray-600 text-[10px] mt-2">
                A tie is a 2-set pool match split 1-1 — no 3rd set means no decision. A 3rd set played always counts as a real win/loss.
              </p>
            )}
          </div>

          {/* Team averages */}
          <div className="bg-navy-700 border border-white/10 rounded-2xl p-4">
            <p className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-3">Team Averages</p>
            <div className="grid grid-cols-3 gap-3">
              {[
                { label: 'Pass Avg',  val: team.passAvgTeam.toFixed(2),                      color: 'text-cyan-400' },
                { label: 'Kill %',    val: (team.killPctTeam * 100).toFixed(1) + '%',         color: 'text-green-400' },
                { label: 'Ace %',     val: (team.servePctTeam * 100).toFixed(1) + '%',        color: 'text-yellow-400' },
                { label: 'Total K',   val: String(team.totalKills),                           color: 'text-green-300' },
                { label: 'Total D',   val: String(team.totalDigs),                            color: 'text-cyan-300' },
                { label: 'Errors',    val: String(team.totalErrors),                          color: 'text-red-400' },
              ].map(({ label, val, color }) => (
                <div key={label} className="bg-navy-600 rounded-xl p-3 text-center">
                  <p className={`font-bold text-xl ${color}`}>{val}</p>
                  <p className="text-gray-500 text-xs mt-0.5">{label}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Per-player season totals */}
          <div className="flex items-center justify-between px-1">
            <p className="text-gray-500 text-xs font-bold uppercase tracking-widest">Player Totals</p>
            {!isPro && <span className="text-[10px] text-vr-400 font-bold">🔒 Pro</span>}
          </div>
          {!isPro ? (
            <LockedSection
              title="Player-by-player breakdowns"
              description="See kills, digs, pass avg, hit %, and error breakdown for every player across the full season."
              onUpgrade={onUpgrade ?? (() => {})}
            />
          ) : null}
          {isPro && players.map(p => {
            const s = aggregatePlayerStats(p.id, matches)
            const setsPlayed = matches.reduce((n, m) =>
              n + m.sets.filter(set => set[p.id] && (
                set[p.id].kills + set[p.id].digs + set[p.id].attackAttempts + set[p.id].serveAttempts +
              set[p.id].aces + set[p.id].soloBlocks + set[p.id].blockAssists + set[p.id].settingAssists > 0
              )).length, 0)
            if (setsPlayed === 0) return null
            return (
              <div key={p.id} className="bg-navy-700 border border-white/10 rounded-2xl p-4">
                <div className="flex items-center gap-3 mb-3">
                  <span className="text-white font-bold text-lg">#{p.number}</span>
                  <span className={`text-xs font-bold px-2 py-0.5 rounded-full text-white ${POSITION_COLORS[p.position]}`}>
                    {POSITION_LABELS[p.position]}
                  </span>
                  <span className="text-white font-semibold">{p.name}</span>
                  <span className="text-gray-500 text-xs ml-auto">{setsPlayed} sets</span>
                  <button onClick={() => setSelectedPlayer(p)}
                    className="tap-btn text-vr-400 text-xs font-bold shrink-0">
                    Full Report →
                  </button>
                </div>
                <div className="grid grid-cols-4 gap-2 mb-3">
                  {[
                    { label: 'Kills',   val: s.kills,          color: 'text-green-400' },
                    { label: 'Digs',    val: s.digs,           color: 'text-cyan-400' },
                    { label: 'Aces',    val: s.aces,           color: 'text-yellow-400' },
                    { label: 'Assists', val: s.settingAssists, color: 'text-orange-400' },
                    { label: 'BS',      val: s.soloBlocks,     color: 'text-purple-400' },
                    { label: 'BA',      val: s.blockAssists,   color: 'text-purple-300' },
                    { label: 'K/Set',   val: setsPlayed > 0 ? (s.kills / setsPlayed).toFixed(1) : '—', color: 'text-green-300' },
                    { label: 'D/Set',   val: setsPlayed > 0 ? (s.digs  / setsPlayed).toFixed(1) : '—', color: 'text-cyan-300' },
                  ].map(({ label, val, color }) => (
                    <div key={label} className="bg-navy-600 rounded-xl p-2 text-center">
                      <p className={`font-bold text-base ${color}`}>{val}</p>
                      <p className="text-gray-500 text-[10px]">{label}</p>
                    </div>
                  ))}
                </div>
                <div className="grid grid-cols-4 gap-2 border-t border-white/10 pt-3 mb-3">
                  {[
                    { label: 'Hit %',    val: hittingPct(s) },
                    { label: 'Kill %',   val: killPct(s) },
                    { label: 'Pass Avg', val: passAvg(s) },
                    { label: 'Errors',   val: String(s.attackErrors + s.serveErrors) },
                  ].map(({ label, val }) => (
                    <div key={label} className="text-center">
                      <p className="text-white font-bold text-sm">{val}</p>
                      <p className="text-gray-500 text-[10px]">{label}</p>
                    </div>
                  ))}
                </div>
                {/* Error & pass breakdown */}
                {(() => {
                  const atkErrs = [
                    { label: 'Missed', val: s.atkErrMissed },
                    { label: 'Blocked', val: s.atkErrBlocked },
                    { label: 'Out', val: s.atkErrOut },
                    { label: 'Net', val: s.atkErrNet },
                  ].filter(x => x.val > 0)
                  const srvErrs = [
                    { label: 'Missed', val: s.srvErrMissed },
                    { label: 'Net', val: s.srvErrNet },
                    { label: 'Long/Out', val: s.srvErrOut },
                    { label: 'Foot Fault', val: s.srvErrFoot },
                  ].filter(x => x.val > 0)
                  const passZeros = [
                    { label: 'Shank', val: s.passZeroShank },
                    { label: 'Aced', val: s.passZeroAce },
                    { label: 'Overpass', val: s.passZeroOverpass },
                  ].filter(x => x.val > 0)
                  if (!atkErrs.length && !srvErrs.length && !passZeros.length) return null
                  return (
                    <details className="border-t border-white/10 pt-3">
                      <summary className="text-gray-500 text-xs cursor-pointer mb-2">Error &amp; pass breakdown</summary>
                      <div className="space-y-2 mt-2">
                        {atkErrs.length > 0 && (
                          <div>
                            <p className="text-red-400 text-[10px] font-bold uppercase tracking-wide mb-1">Attack Errors</p>
                            <div className="flex flex-wrap gap-2">
                              {atkErrs.map(({ label, val }) => (
                                <span key={label} className="text-[11px] bg-red-900/30 border border-red-700/30 rounded-lg px-2 py-0.5 text-red-300">
                                  {label}: <span className="font-bold">{val}</span>
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                        {srvErrs.length > 0 && (
                          <div>
                            <p className="text-orange-400 text-[10px] font-bold uppercase tracking-wide mb-1">Serve Errors</p>
                            <div className="flex flex-wrap gap-2">
                              {srvErrs.map(({ label, val }) => (
                                <span key={label} className="text-[11px] bg-orange-900/30 border border-orange-700/30 rounded-lg px-2 py-0.5 text-orange-300">
                                  {label}: <span className="font-bold">{val}</span>
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                        {passZeros.length > 0 && (
                          <div>
                            <p className="text-yellow-400 text-[10px] font-bold uppercase tracking-wide mb-1">Pass Zeros</p>
                            <div className="flex flex-wrap gap-2">
                              {passZeros.map(({ label, val }) => (
                                <span key={label} className="text-[11px] bg-yellow-900/20 border border-yellow-700/20 rounded-lg px-2 py-0.5 text-yellow-300">
                                  {label}: <span className="font-bold">{val}</span>
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </details>
                  )
                })()}
              </div>
            )
          })}
        </div>
      )}

      {/* ── PROGRESS ─────────────────────────────────────────────────────────── */}
      {view === 'progress' && (
        <div className="space-y-5">
          {/* Team trend sparklines */}
          {tournaments.length >= 2 && (() => {
            const tStats = tournaments.map(t => buildTeamSummary(t.matches))
            const passVals = tStats.map(s => s.passAvgTeam)
            const killVals = tStats.map(s => s.killPctTeam * 100)
            const errVals  = tStats.map(s => s.totalErrors)
            return (
              <div className="bg-navy-700 border border-white/10 rounded-2xl p-4">
                <p className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-3">Season Trends</p>
                <div className="grid grid-cols-3 gap-3">
                  {[
                    { label: 'Pass Avg', vals: passVals, color: '#5ab3d0', fmt: (v: number) => v.toFixed(2) },
                    { label: 'Kill %',   vals: killVals, color: '#4ade80', fmt: (v: number) => v.toFixed(0) + '%' },
                    { label: 'Errors',   vals: errVals,  color: '#f87171', fmt: (v: number) => String(Math.round(v)) },
                  ].map(({ label, vals, color, fmt }) => {
                    const last = vals[vals.length - 1]
                    const first = vals[0]
                    const up = label === 'Errors' ? last < first : last > first
                    const same = Math.abs(last - first) < 0.01
                    return (
                      <div key={label} className="bg-navy-600 rounded-xl p-3 flex flex-col items-center gap-1">
                        <p className="text-gray-500 text-[10px] font-bold uppercase">{label}</p>
                        <Sparkline values={vals} color={color} />
                        <div className="flex items-center gap-1">
                          <p className="text-white font-bold text-sm">{fmt(last)}</p>
                          {!same && <span className={`text-xs ${up ? 'text-green-400' : 'text-red-400'}`}>{up ? '▲' : '▼'}</span>}
                        </div>
                      </div>
                    )
                  })}
                </div>
                <div className="flex justify-between mt-2 px-1">
                  {tournaments.map(t => (
                    <p key={t.name} className="text-gray-600 text-[9px] truncate max-w-[60px] text-center">{t.name}</p>
                  ))}
                </div>
              </div>
            )
          })()}

          {/* Tournament-by-tournament breakdown */}
          {tournaments.map((t, ti) => {
            const { w, l, t: ties } = winLoss(t.matches)
            const ts = buildTeamSummary(t.matches)
            const firstDate = t.matches[0].date
            return (
              <div key={t.name} className="bg-navy-700 border border-white/10 rounded-2xl overflow-hidden">
                {/* Tournament header */}
                <div className="bg-navy-800 px-4 py-3 flex items-center gap-3">
                  <div className="w-7 h-7 rounded-full bg-vr-700 border border-vr-500/50 flex items-center justify-center shrink-0">
                    <span className="text-white font-black text-xs">{ti + 1}</span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-white font-bold truncate">{t.name}</p>
                    <p className="text-gray-500 text-xs">{firstDate}</p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-green-400 font-black">{w}W</span>
                    <span className="text-gray-600">–</span>
                    <span className="text-red-400 font-black">{l}L</span>
                    {ties > 0 && <>
                      <span className="text-gray-600">–</span>
                      <span className="text-gray-400 font-black">{ties}T</span>
                    </>}
                  </div>
                  <button onClick={() => setSelectedTournament({ name: t.name, matches: t.matches })}
                    className="tap-btn shrink-0 text-[11px] font-bold px-2.5 py-1.5 rounded-lg bg-vr-900/50 border border-vr-600/40 text-vr-300">
                    📋 Report
                  </button>
                </div>

                {/* Match list */}
                <div className="divide-y divide-white/5">
                  {t.matches.map(m => {
                    const our = Number(m.ourScore), their = Number(m.theirScore)
                    const won = our > their
                    const lost = their > our
                    return (
                      <div key={m.id} className="px-4 py-2.5 flex items-center gap-3">
                        <span className={`text-xs font-black w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${won ? 'bg-green-800 text-green-300' : lost ? 'bg-red-900 text-red-300' : 'bg-gray-700 text-gray-300'}`}>
                          {won ? 'W' : lost ? 'L' : 'T'}
                        </span>
                        <span className="text-gray-300 text-sm flex-1 truncate">{m.opponent}</span>
                        <span className="text-white font-semibold text-sm shrink-0">{m.ourScore}–{m.theirScore}</span>
                      </div>
                    )
                  })}
                </div>

                {/* Tournament team stats */}
                <div className="px-4 py-3 border-t border-white/10 grid grid-cols-4 gap-2">
                  {[
                    { label: 'Pass',  val: ts.passAvgTeam.toFixed(2),            color: 'text-cyan-400' },
                    { label: 'Kill%', val: (ts.killPctTeam * 100).toFixed(0)+'%', color: 'text-green-400' },
                    { label: 'Kills', val: String(ts.totalKills),                 color: 'text-green-300' },
                    { label: 'Errs',  val: String(ts.totalErrors),                color: 'text-red-400' },
                  ].map(({ label, val, color }) => (
                    <div key={label} className="text-center">
                      <p className={`font-bold text-sm ${color}`}>{val}</p>
                      <p className="text-gray-600 text-[10px]">{label}</p>
                    </div>
                  ))}
                </div>

                {/* Tournament mini-awards */}
                {(() => {
                  const tStats = players.map(p => ({
                    player: p,
                    s: t.matches.reduce((acc, m) =>
                      m.sets.reduce((a, set) => set[p.id] ? mergeStats(a, set[p.id]) : a, acc),
                      EMPTY_STATS()
                    ),
                  })).filter(x => x.s.kills + x.s.digs + x.s.aces + x.s.settingAssists + x.s.passAttempts > 0)

                  const best = (key: keyof PlayerStats) =>
                    tStats.sort((a, b) => (b.s[key] as number) - (a.s[key] as number))[0]
                  const bestPasser = tStats.filter(x => x.s.passAttempts >= 5)
                    .sort((a, b) => (b.s.passRatingTotal / b.s.passAttempts) - (a.s.passRatingTotal / a.s.passAttempts))[0]

                  const miniAwards = [
                    { emoji: '⚡', label: 'Kills',   entry: best('kills'),          val: (x: typeof tStats[0]) => `${x.s.kills}` },
                    { emoji: '🎯', label: 'Aces',    entry: best('aces'),           val: (x: typeof tStats[0]) => `${x.s.aces}` },
                    { emoji: '🛡️', label: 'Digs',    entry: best('digs'),           val: (x: typeof tStats[0]) => `${x.s.digs}` },
                    { emoji: '🤝', label: 'Assists', entry: best('settingAssists'), val: (x: typeof tStats[0]) => `${x.s.settingAssists}` },
                    { emoji: '🧱', label: 'Blocks',  entry: best('soloBlocks'),     val: (x: typeof tStats[0]) => `${x.s.soloBlocks + x.s.blockAssists}` },
                    { emoji: '📊', label: 'Passing', entry: bestPasser,             val: (x: typeof tStats[0]) => x.s.passAttempts > 0 ? (x.s.passRatingTotal / x.s.passAttempts).toFixed(2) : '—' },
                  ].filter(a => a.entry && (Number(a.val(a.entry)) > 0 || a.label === 'Passing'))

                  if (!isPro) return (
                    <div className="border-t border-white/10 bg-navy-800/30 px-4 py-3 flex items-center justify-between gap-3">
                      <p className="text-gray-600 text-xs">🏆 Tournament Stars</p>
                      <button onClick={onUpgrade}
                        className="tap-btn text-[10px] font-bold px-2 py-1 rounded-lg bg-vr-900/60 border border-vr-600/40 text-vr-400 shrink-0">
                        🔒 Unlock with Pro
                      </button>
                    </div>
                  )
                  if (miniAwards.length === 0) return null
                  return (
                    <div className="border-t border-vr-700/30 bg-vr-900/20 px-4 py-3">
                      <p className="text-vr-400 text-[10px] font-bold uppercase tracking-widest mb-2">🏆 Tournament Stars</p>
                      <div className="grid grid-cols-3 gap-2">
                        {miniAwards.map(a => (
                          <div key={a.label} className="bg-navy-800/60 rounded-xl px-2 py-2 flex items-center gap-2">
                            <span className="text-base shrink-0">{a.emoji}</span>
                            <div className="min-w-0">
                              <p className="text-white text-xs font-semibold truncate">{a.entry!.player.name.split(' ')[0]}</p>
                              <p className="text-gray-500 text-[10px]">{a.label}: <span className="text-vr-300 font-bold">{a.val(a.entry!)}</span></p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )
                })()}
              </div>
            )
          })}
        </div>
      )}

      {/* ── PLAYERS ──────────────────────────────────────────────────────────── */}
      {view === 'players' && !isPro && (
        <LockedSection
          title="Individual Player Reports"
          description="Full development reports per player — season trends, practice stats, team comparisons, and talking points for check-ins — plus a running action-plan log."
          onUpgrade={onUpgrade ?? (() => {})}
        />
      )}
      {view === 'players' && isPro && (
        <div className="space-y-2">
          <p className="text-gray-500 text-xs text-center mb-2">Tap a player for her full development report</p>
          {players.map(p => {
            const s = aggregatePlayerStats(p.id, matches)
            const hasPractice = practices.some(session => session.scrimmages.some(sc => sc[p.id]))
            return (
              <button key={p.id} onClick={() => setSelectedPlayer(p)}
                className="tap-btn w-full bg-navy-700 border border-white/10 rounded-2xl p-4 text-left flex items-center gap-3">
                <span className="text-white font-bold text-base shrink-0">#{p.number}</span>
                <span className={`text-xs font-bold px-2 py-0.5 rounded-full text-white shrink-0 ${POSITION_COLORS[p.position]}`}>
                  {POSITION_LABELS[p.position]}
                </span>
                <div className="flex-1 min-w-0">
                  <p className="text-white font-semibold truncate">{p.name}</p>
                  <p className="text-gray-500 text-xs">
                    {s.kills} K · {s.digs} D · {passAvg(s)} PA{hasPractice ? ' · has practice data' : ''}
                  </p>
                </div>
                <span className="text-gray-600 text-lg shrink-0">›</span>
              </button>
            )
          })}
        </div>
      )}

      {/* ── AWARDS ───────────────────────────────────────────────────────────── */}
      {view === 'awards' && !isPro && (
        <LockedSection
          title="Season Awards & Leaderboards"
          description="Gold, silver, and bronze rankings for kills, aces, digs, assists, blocks, and passing — across the full season."
          onUpgrade={onUpgrade ?? (() => {})}
        />
      )}
      {view === 'awards' && isPro && (() => {
        // Compute each player's season totals
        const stats = players.map(p => ({
          player: p,
          s: aggregatePlayerStats(p.id, matches),
          setsPlayed: matches.reduce((n, m) =>
            n + m.sets.filter(set => set[p.id] && (
              set[p.id].kills + set[p.id].digs + set[p.id].attackAttempts + set[p.id].serveAttempts +
              set[p.id].aces + set[p.id].soloBlocks + set[p.id].blockAssists + set[p.id].settingAssists > 0
            )).length, 0),
        })).filter(x => x.setsPlayed > 0)

        function leader<K extends keyof PlayerStats>(key: K, min = 0) {
          return [...stats]
            .filter(x => (x.s[key] as number) >= min)
            .sort((a, b) => (b.s[key] as number) - (a.s[key] as number))
        }

        function passLeader() {
          return [...stats]
            .filter(x => x.s.passAttempts >= 15)
            .sort((a, b) => (b.s.passRatingTotal / b.s.passAttempts) - (a.s.passRatingTotal / a.s.passAttempts))
        }

        const awards = [
          { emoji: '⚡', title: 'Kill Leader',    color: 'border-green-500/40 bg-green-900/10', textColor: 'text-green-400', list: leader('kills', 1),         fmt: (x: typeof stats[0]) => `${x.s.kills} kills` },
          { emoji: '🎯', title: 'Ace Leader',     color: 'border-yellow-500/40 bg-yellow-900/10', textColor: 'text-yellow-400', list: leader('aces', 1),        fmt: (x: typeof stats[0]) => `${x.s.aces} aces` },
          { emoji: '🛡️', title: 'Dig Queen',      color: 'border-cyan-500/40 bg-cyan-900/10', textColor: 'text-cyan-400',    list: leader('digs', 1),          fmt: (x: typeof stats[0]) => `${x.s.digs} digs` },
          { emoji: '🤝', title: 'Assist Leader',  color: 'border-orange-500/40 bg-orange-900/10', textColor: 'text-orange-400', list: leader('settingAssists', 1), fmt: (x: typeof stats[0]) => `${x.s.settingAssists} assists` },
          { emoji: '🧱', title: 'Block Leader',   color: 'border-purple-500/40 bg-purple-900/10', textColor: 'text-purple-400', list: leader('soloBlocks', 1),  fmt: (x: typeof stats[0]) => `${x.s.soloBlocks} solo · ${x.s.blockAssists} assist` },
          { emoji: '📊', title: 'Top Passer',     color: 'border-pb-500/40 bg-pb-900/10', textColor: 'text-pb-400',     list: passLeader(),              fmt: (x: typeof stats[0]) => `${(x.s.passRatingTotal / x.s.passAttempts).toFixed(2)} avg (${x.s.passAttempts} att)` },
          { emoji: '🔥', title: 'Serving Streak', color: 'border-red-500/40 bg-red-900/10', textColor: 'text-red-400',  list: leader('maxServingRun', 2), fmt: (x: typeof stats[0]) => `${x.s.maxServingRun} in a row` },
        ]

        return (
          <div className="space-y-4">
            <p className="text-gray-500 text-xs text-center">Season leaders across all {matches.length} matches</p>
            {awards.map(award => {
              const top3 = award.list.slice(0, 3)
              if (top3.length === 0) return null
              const [gold, silver, bronze] = top3
              return (
                <div key={award.title} className={`border rounded-2xl overflow-hidden ${award.color}`}>
                  <div className="px-4 py-3 flex items-center gap-2 border-b border-white/5">
                    <span className="text-2xl">{award.emoji}</span>
                    <h3 className="text-white font-bold text-lg">{award.title}</h3>
                  </div>
                  <div className="divide-y divide-white/5">
                    {[[gold,'🥇'],[silver,'🥈'],[bronze,'🥉']].map(([entry, medal], idx) => {
                      if (!entry) return null
                      const x = entry as typeof stats[0]
                      return (
                        <div key={idx} className="px-4 py-3 flex items-center gap-3">
                          <span className="text-xl w-6 shrink-0">{medal as string}</span>
                          <div className={`w-8 h-8 rounded-full bg-navy-700 border flex items-center justify-center shrink-0 ${award.color}`}>
                            <span className="text-white font-bold text-xs">#{x.player.number}</span>
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-white font-semibold truncate">{x.player.name}</p>
                            <span className={`text-xs font-bold px-1.5 py-0.5 rounded-full text-white ${POSITION_COLORS[x.player.position]}`}>
                              {POSITION_LABELS[x.player.position]}
                            </span>
                          </div>
                          <span className={`font-bold text-sm shrink-0 ${award.textColor}`}>{award.fmt(x)}</span>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </div>
        )
      })()}
    </div>
  )
}
