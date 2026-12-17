import { useState, useEffect, useRef } from 'react'
import type { Match, Player, PlayerStats, TournamentReview } from '../types'
import { EMPTY_STATS } from '../types'
import { aggregatePlayerStats, mergeStats, servePct, servingPct, passAvg } from '../utils/statsHelpers'
import { loadSettings } from '../utils/settings'

function hexToRgbTuple(hex: string): [number, number, number] {
  const m = hex.replace('#', '').match(/.{1,2}/g)
  if (!m || m.length < 3) return [74, 29, 138]
  return [parseInt(m[0], 16), parseInt(m[1], 16), parseInt(m[2], 16)]
}

// A pale tint of a brand color for table header/label cell backgrounds —
// so the report reflects the team's own colors instead of a fixed lavender,
// regardless of what primaryColor a coach has picked.
function lightTint(hex: string, amount = 0.88): string {
  const [r, g, b] = hexToRgbTuple(hex)
  const mix = (c: number) => Math.round(c + (255 - c) * amount)
  return `rgb(${mix(r)}, ${mix(g)}, ${mix(b)})`
}

interface Props {
  tournamentName: string
  matches: Match[]
  seasonMatches: Match[]
  players: Player[]
  review?: TournamentReview
  onSaveReview: (review: Omit<TournamentReview, 'id'> & { id?: string }) => void
  onBack: () => void
}

type Scope = 'team' | string // 'team' or a player id

interface StatRow {
  label: string
  servingPct: string
  servePct: string
  aces: number
  serveErrors: number
  passAvg: string
  kills: number
  attackErrors: number
  assists: number
  digs: number
  blocks: number
}

function toRow(label: string, s: PlayerStats): StatRow {
  return {
    label,
    servingPct: servingPct(s),
    servePct: servePct(s),
    aces: s.aces,
    serveErrors: s.serveErrors,
    passAvg: passAvg(s),
    kills: s.kills,
    attackErrors: s.attackErrors,
    assists: s.settingAssists,
    digs: s.digs,
    blocks: s.soloBlocks + s.blockAssists,
  }
}

function csvCell(v: string | number): string {
  const s = String(v)
  return /[,"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

// Safari/iOS (including the Court Scope WebView) routinely ignore `<a
// download>` for blob: URLs — the tap is silently swallowed with no error.
// The Web Share API's file-sharing is what actually works there (it hands
// off to the native Share Sheet: Save to Files, AirDrop, Messages, etc.),
// so we try that first and only fall back to the classic download link on
// browsers that don't support sharing files (most desktop browsers).
async function shareOrDownload(blob: Blob, filename: string, mimeType: string) {
  try {
    const file = new File([blob], filename, { type: mimeType })
    const nav = navigator as Navigator & { canShare?: (data: { files: File[] }) => boolean; share?: (data: { files: File[]; title?: string }) => Promise<void> }
    if (nav.canShare?.({ files: [file] }) && nav.share) {
      await nav.share({ files: [file], title: filename })
      return
    }
  } catch (err) {
    // AbortError = the person cancelled the share sheet — not a failure.
    if (err instanceof Error && err.name === 'AbortError') return
  }
  downloadBlob(blob, filename)
}

// Decodes a data: URL into a Blob synchronously (no fetch/await), so a
// canvas export can still fire from inside the original tap's call stack —
// Safari revokes "this came from a user gesture" status once you cross an
// async boundary like canvas.toBlob()'s callback, which silently breaks
// both downloads and navigator.share().
function dataUrlToBlob(dataUrl: string): Blob {
  const [header, base64] = dataUrl.split(',')
  const mime = header.match(/:(.*?);/)?.[1] ?? 'application/octet-stream'
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

const STAT_COLS: { key: keyof Omit<StatRow, 'label'>; label: string }[] = [
  { key: 'servingPct', label: 'Serving %' },
  { key: 'servePct', label: 'Ace %' },
  { key: 'aces', label: 'Aces' },
  { key: 'serveErrors', label: 'Serve Err' },
  { key: 'passAvg', label: 'Pass Avg' },
  { key: 'kills', label: 'Kills' },
  { key: 'attackErrors', label: 'Att Err' },
  { key: 'assists', label: 'Assists' },
  { key: 'digs', label: 'Digs' },
  { key: 'blocks', label: 'Blocks' },
]

export default function TournamentReportView({ tournamentName, matches, seasonMatches, players, review, onSaveReview, onBack }: Props) {
  const [finish, setFinish] = useState(review?.finish ?? '')
  const [overallFinish, setOverallFinish] = useState(review?.overallFinish ?? '')
  const [wentWell, setWentWell] = useState(review?.wentWell ?? '')
  const [needsWork, setNeedsWork] = useState(review?.needsWork ?? '')
  const [dirty, setDirty] = useState(false)
  const [scope, setScope] = useState<Scope>('team')
  const [preview, setPreview] = useState<{ dataUrl: string; filename: string } | null>(null)

  // Preloaded once on mount (not inside the export tap) so the PNG export
  // can draw it synchronously — an <img> load is async, and firing it from
  // inside the click handler would break the same Safari "user gesture"
  // requirement that canvas.toBlob() used to break (see shareOrDownload).
  const logoImgRef = useRef<HTMLImageElement | null>(null)
  useEffect(() => {
    const dataUrl = localStorage.getItem('vb_team_logo')
    if (!dataUrl) return
    const img = new Image()
    img.onload = () => { logoImgRef.current = img }
    img.src = dataUrl
  }, [])

  function saveNotes() {
    onSaveReview({ id: review?.id, tournament: tournamentName, finish, overallFinish, wentWell, needsWork })
    setDirty(false)
  }

  const setsWon = matches.reduce((n, m) => n + (Number(m.ourScore) || 0), 0)
  const setsLost = matches.reduce((n, m) => n + (Number(m.theirScore) || 0), 0)

  // Matches from the same weekend that aren't tagged with this tournament's
  // name — their stats count toward Season totals but are silently missing
  // from the totals above, which otherwise looks like a bug rather than a
  // data-entry gap. Caught by date proximity (within a day of this
  // tournament's own match dates) rather than requiring an exact tag.
  const DAY_MS = 24 * 60 * 60 * 1000
  const tourneyDates = matches.map(m => new Date(m.date).getTime())
  const minDate = Math.min(...tourneyDates)
  const maxDate = Math.max(...tourneyDates)
  const includedIds = new Set(matches.map(m => m.id))
  const strayMatches = seasonMatches
    .filter(m => !includedIds.has(m.id))
    .filter(m => {
      const t = new Date(m.date).getTime()
      return t >= minDate - DAY_MS && t <= maxDate + DAY_MS
    })

  const teamTotals = players.reduce((acc, p) => mergeStats(acc, aggregatePlayerStats(p.id, matches)), EMPTY_STATS())
  const teamRow = toRow('Whole Team', teamTotals)

  const playerRows = players
    .map(p => ({ player: p, stats: aggregatePlayerStats(p.id, matches) }))
    .filter(r => r.stats.kills + r.stats.digs + r.stats.aces + r.stats.attackAttempts +
      r.stats.serveAttempts + r.stats.passAttempts + r.stats.settingAssists +
      r.stats.soloBlocks + r.stats.blockAssists > 0)
    .filter(r => scope === 'team' || r.player.id === scope)
    .sort((a, b) => b.stats.kills - a.stats.kills)
    .map(r => toRow(r.player.name, r.stats))

  const scopeLabel = scope === 'team' ? 'Whole Team' : players.find(p => p.id === scope)?.name ?? 'Whole Team'

  function exportCSV() {
    const lines: string[] = []
    lines.push(csvCell('Tournament Review'))
    lines.push(['Tournament / Finish', csvCell(`${tournamentName}${finish ? ' — ' + finish : ''}`)].join(','))
    lines.push(['Overall Tournament Finish', csvCell(overallFinish)].join(','))
    lines.push(['Went Well', csvCell(wentWell)].join(','))
    lines.push(['Needs Work', csvCell(needsWork)].join(','))
    lines.push('')
    lines.push(csvCell('Team Stats'))
    lines.push(['Serving %', 'Ace %', 'Aces', 'Serve Err', 'Pass Avg', 'Kills', 'Att Err', 'Assists', 'Digs', 'Blocks', 'Sets W-L'].join(','))
    lines.push([teamRow.servingPct, teamRow.servePct, teamRow.aces, teamRow.serveErrors, teamRow.passAvg, teamRow.kills,
      teamRow.attackErrors, teamRow.assists, teamRow.digs, teamRow.blocks, `${setsWon}-${setsLost}`].join(','))
    lines.push('')
    lines.push(csvCell(`Player Stats (${scopeLabel})`))
    lines.push(['Player', 'Serving %', 'Ace %', 'Aces', 'Serve Err', 'Pass Avg', 'Kills', 'Att Err', 'Assists', 'Digs', 'Blocks'].join(','))
    for (const row of playerRows) {
      lines.push([csvCell(row.label), row.servingPct, row.servePct, row.aces, row.serveErrors, row.passAvg, row.kills,
        row.attackErrors, row.assists, row.digs, row.blocks].join(','))
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' })
    shareOrDownload(blob, `${tournamentName.replace(/[^\w-]+/g, '_')}_data.csv`, 'text/csv')
  }

  function exportImage() {
    const settings = loadSettings()
    const accent = settings.primaryColor || '#4a1d8a'
    const accent2 = settings.secondaryColor || accent
    const logoImg = logoImgRef.current
    const teamName = settings.teamName || 'My Team'
    const scopedPlayer = scope === 'team' ? null : players.find(p => p.id === scope) ?? null
    const whoLabel = scopedPlayer ? scopedPlayer.name.split(' ')[0].toUpperCase() + "'S" : 'TEAM'

    // Whichever stat block this poster is headlining — the whole team's
    // totals, or one girl's own stats — computed once for this tournament
    // and once for the whole season, so the two are never mixed together.
    const tourneyHeadline = scopedPlayer ? toRow(scopedPlayer.name, aggregatePlayerStats(scopedPlayer.id, matches)) : teamRow
    const seasonTotals = players.reduce((acc, p) => mergeStats(acc, aggregatePlayerStats(p.id, seasonMatches)), EMPTY_STATS())
    const seasonHeadline = scopedPlayer
      ? toRow(scopedPlayer.name, aggregatePlayerStats(scopedPlayer.id, seasonMatches))
      : toRow('Whole Team', seasonTotals)

    // Category leaders for the "Tournament Stars" strip — always computed
    // across the whole roster regardless of the scope picker, since a
    // leaderboard only makes sense at team scope.
    const contenders = players
      .map(p => ({ player: p, stats: aggregatePlayerStats(p.id, matches) }))
      .filter(r => r.stats.kills + r.stats.digs + r.stats.aces + r.stats.attackAttempts +
        r.stats.serveAttempts + r.stats.passAttempts + r.stats.settingAssists +
        r.stats.soloBlocks + r.stats.blockAssists > 0)
    function leaderBy(key: 'kills' | 'digs' | 'aces') {
      const sorted = [...contenders].sort((a, b) => (b.stats[key]) - (a.stats[key]))
      return sorted[0] && sorted[0].stats[key] > 0 ? sorted[0] : null
    }
    const passers = contenders.filter(r => r.stats.passAttempts >= 3)
    const passLeader = passers.length
      ? [...passers].sort((a, b) => (b.stats.passRatingTotal / b.stats.passAttempts) - (a.stats.passRatingTotal / a.stats.passAttempts))[0]
      : null
    const stars = [
      { emoji: '🔪', label: 'Kills', entry: leaderBy('kills'), value: (r: typeof contenders[0]) => String(r.stats.kills) },
      { emoji: '🛡️', label: 'Digs', entry: leaderBy('digs'), value: (r: typeof contenders[0]) => String(r.stats.digs) },
      { emoji: '🎯', label: 'Aces', entry: leaderBy('aces'), value: (r: typeof contenders[0]) => String(r.stats.aces) },
      { emoji: '🙌', label: 'Passing', entry: passLeader, value: (r: typeof contenders[0]) => passAvg(r.stats) },
    ].filter(s => s.entry)

    const width = 1080
    const margin = 48
    const contentWidth = width - margin * 2

    const canvas = document.createElement('canvas')
    const ctx2d = canvas.getContext('2d')
    if (!ctx2d) return
    const ctx: CanvasRenderingContext2D = ctx2d

    function roundedRect(x: number, y: number, w: number, h: number, r: number) {
      ctx.beginPath()
      ctx.moveTo(x + r, y)
      ctx.arcTo(x + w, y, x + w, y + h, r)
      ctx.arcTo(x + w, y + h, x, y + h, r)
      ctx.arcTo(x, y + h, x, y, r)
      ctx.arcTo(x, y, x + w, y, r)
      ctx.closePath()
    }

    // ── Layout pass: figure out the total height up front ──
    const headerH = 270
    const sectionHeadH = 56 /* eyebrow pill + big heading */
    const tileRowH = 150
    const tileGap = 16
    const tileCols = 3
    // The passing tile only shows up when there's real serve-receive data
    // for that scope/timeframe — a girl who never passes shouldn't show a
    // blank "—" tile on her own report card, so the tile (and the row it
    // needs) is just left off instead.
    const tourneyTileRows = tileRowsFor(tourneyHeadline)
    const seasonTileRows = tileRowsFor(seasonHeadline)
    const tourneyTileBlockH = tourneyTileRows * tileRowH + (tourneyTileRows - 1) * tileGap
    const seasonTileBlockH = seasonTileRows * tileRowH + (seasonTileRows - 1) * tileGap
    const starsH = stars.length > 0 && !scopedPlayer ? 140 : 0
    const footerH = 90
    const sectionGap = 30

    const height = headerH
      + sectionGap + sectionHeadH + tourneyTileBlockH /* tournament section */
      + (starsH ? sectionGap + 34 + starsH : 0)
      + sectionGap + sectionHeadH + seasonTileBlockH /* season section */
      + sectionGap
      + footerH

    canvas.width = width * 2
    canvas.height = height * 2
    ctx.scale(2, 2)
    ctx.textBaseline = 'top'

    // Background
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)

    // ── Header band — gradient panel with logo, team name, headline ──
    const headerGrad = ctx.createLinearGradient(0, 0, width, headerH)
    headerGrad.addColorStop(0, accent)
    headerGrad.addColorStop(1, accent2)
    ctx.fillStyle = headerGrad
    ctx.fillRect(0, 0, width, headerH)

    let hx = margin
    if (logoImg && logoImg.naturalWidth > 0) {
      const box = 72
      const scale = Math.min(box / logoImg.naturalWidth, box / logoImg.naturalHeight)
      const lw = logoImg.naturalWidth * scale
      const lh = logoImg.naturalHeight * scale
      ctx.save()
      ctx.drawImage(logoImg, hx + (box - lw) / 2, 36 + (box - lh) / 2, lw, lh)
      ctx.restore()
      hx += box + 16
    }
    ctx.fillStyle = 'rgba(255,255,255,0.85)'
    ctx.font = 'bold 15px -apple-system, Helvetica, Arial, sans-serif'
    ctx.fillText(teamName.toUpperCase(), hx, 44)

    ctx.fillStyle = '#ffffff'
    ctx.font = '900 46px -apple-system, Helvetica, Arial, sans-serif'
    const headline1 = scopedPlayer ? scopedPlayer.name : tournamentName
    ctx.fillText(headline1, hx, 66)

    ctx.font = 'bold 18px -apple-system, Helvetica, Arial, sans-serif'
    ctx.fillStyle = 'rgba(255,255,255,0.9)'
    // Overall tournament standing (e.g. "5th of 32 teams") and division/pool
    // placement (e.g. "3rd place in Silver A") are two different things —
    // show both together when a coach has filled in either one.
    const finishParts = [overallFinish, finish].filter(Boolean)
    const subtitle = scopedPlayer
      ? `🏐 ${tournamentName}${finishParts.length ? ' — ' + finishParts.join(' · ') : ''}`
      : (finishParts.length ? `🏆 ${finishParts.join(' · ')}` : 'Tournament Recap')
    ctx.fillText(subtitle, hx, 122)

    // Sets W-L pill, bottom-right of the header
    const pillLabel = `${setsWon}-${setsLost} SETS`
    ctx.font = 'bold 20px -apple-system, Helvetica, Arial, sans-serif'
    const pillW = ctx.measureText(pillLabel).width + 40
    const pillH = 44
    const pillX = width - margin - pillW
    const pillY = headerH - pillH - 24
    ctx.fillStyle = 'rgba(255,255,255,0.18)'
    roundedRect(pillX, pillY, pillW, pillH, pillH / 2)
    ctx.fill()
    ctx.fillStyle = '#ffffff'
    ctx.fillText(pillLabel, pillX + 20, pillY + 11)

    let y = headerH + sectionGap

    const tileW = (contentWidth - tileGap * (tileCols - 1)) / tileCols

    // A labeled section heading: a small colored eyebrow pill ("TOURNAMENT"
    // or "SEASON") above a bold title — so it's unmistakable which block of
    // numbers is which, and which time range they cover.
    function sectionHeading(eyebrow: string, title: string, color: string) {
      ctx.font = 'bold 12px -apple-system, Helvetica, Arial, sans-serif'
      const ew = ctx.measureText(eyebrow).width + 24
      roundedRect(margin, y, ew, 24, 12)
      ctx.fillStyle = color
      ctx.fill()
      ctx.fillStyle = '#ffffff'
      ctx.fillText(eyebrow, margin + 12, y + 6)
      y += 30
      ctx.fillStyle = '#111111'
      ctx.font = '900 22px -apple-system, Helvetica, Arial, sans-serif'
      ctx.fillText(title, margin, y)
      y += 34
    }

    function tileDefsFor(statsRow: StatRow) {
      const tiles = [
        { emoji: '🔪', value: String(statsRow.kills), label: 'KILLS' },
        { emoji: '🎯', value: String(statsRow.aces), label: 'ACES' },
        { emoji: '🛡️', value: String(statsRow.digs), label: 'DIGS' },
        { emoji: '🧱', value: String(statsRow.blocks), label: 'BLOCKS' },
        { emoji: '🤝', value: String(statsRow.assists), label: 'ASSISTS' },
        { emoji: '🏐', value: statsRow.servePct, label: 'ACE %' },
      ]
      if (statsRow.passAvg !== '—') tiles.push({ emoji: '🙌', value: Number(statsRow.passAvg).toFixed(1), label: 'PASSING' })
      return tiles
    }

    function tileRowsFor(statsRow: StatRow) {
      return Math.ceil(tileDefsFor(statsRow).length / tileCols)
    }

    function tileGrid(statsRow: StatRow, tintColor: string, numberColor: string) {
      const tiles = tileDefsFor(statsRow)
      const rows = Math.ceil(tiles.length / tileCols)
      tiles.forEach((t, i) => {
        const col = i % tileCols
        const row = Math.floor(i / tileCols)
        const tx = margin + col * (tileW + tileGap)
        const ty = y + row * (tileRowH + tileGap)
        roundedRect(tx, ty, tileW, tileRowH, 18)
        ctx.fillStyle = tintColor
        ctx.fill()
        ctx.font = '32px -apple-system, Helvetica, Arial, sans-serif'
        ctx.fillStyle = '#111111'
        ctx.textAlign = 'center'
        ctx.fillText(t.emoji, tx + tileW / 2, ty + 18)
        ctx.font = '900 34px -apple-system, Helvetica, Arial, sans-serif'
        ctx.fillStyle = numberColor
        ctx.fillText(t.value, tx + tileW / 2, ty + 58)
        ctx.font = 'bold 13px -apple-system, Helvetica, Arial, sans-serif'
        ctx.fillStyle = '#555555'
        ctx.fillText(t.label, tx + tileW / 2, ty + 106)
        ctx.textAlign = 'left'
      })
      y += rows * tileRowH + (rows - 1) * tileGap
    }

    const tourneyTint = lightTint(accent, 0.9)
    const seasonTint = lightTint(accent2, 0.9)

    // ── Tournament section ──
    sectionHeading('THIS TOURNAMENT', `⭐ ${whoLabel} TOURNAMENT STATS`, accent)
    tileGrid(tourneyHeadline, tourneyTint, accent)

    // ── Tournament Stars leaderboard (team scope only) ──
    if (starsH) {
      y += sectionGap
      ctx.fillStyle = '#111111'
      ctx.font = '900 20px -apple-system, Helvetica, Arial, sans-serif'
      ctx.fillText('🏆 TOURNAMENT STARS', margin, y)
      y += 34
      const starW = (contentWidth - tileGap * (stars.length - 1)) / stars.length
      stars.forEach((s, i) => {
        const sx = margin + i * (starW + tileGap)
        roundedRect(sx, y, starW, starsH - 34, 18)
        ctx.fillStyle = tourneyTint
        ctx.fill()
        ctx.textAlign = 'center'
        ctx.font = '28px -apple-system, Helvetica, Arial, sans-serif'
        ctx.fillStyle = '#111111'
        ctx.fillText(s.emoji, sx + starW / 2, y + 14)
        ctx.font = 'bold 15px -apple-system, Helvetica, Arial, sans-serif'
        ctx.fillStyle = accent
        ctx.fillText(s.entry!.player.name.split(' ')[0], sx + starW / 2, y + 52)
        ctx.font = '900 20px -apple-system, Helvetica, Arial, sans-serif'
        ctx.fillStyle = '#111111'
        ctx.fillText(s.value(s.entry!), sx + starW / 2, y + 74)
        ctx.textAlign = 'left'
      })
      y += starsH - 34
    }

    // ── Season section ──
    y += sectionGap
    sectionHeading('SEASON TO DATE', `📈 ${whoLabel} SEASON STATS`, accent2)
    tileGrid(seasonHeadline, seasonTint, accent2)

    // ── Footer band ──
    y += sectionGap
    const footerGrad = ctx.createLinearGradient(0, y, width, y + footerH)
    footerGrad.addColorStop(0, accent2)
    footerGrad.addColorStop(1, accent)
    ctx.fillStyle = footerGrad
    ctx.fillRect(0, y, width, footerH)
    ctx.fillStyle = '#ffffff'
    ctx.font = 'bold 18px -apple-system, Helvetica, Arial, sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText(`GREAT WEEKEND, ${teamName.toUpperCase()}! 🏐`, width / 2, y + footerH / 2 - 11)
    ctx.textAlign = 'left'

    const who = scopedPlayer ? scopedPlayer.name.replace(/\s+/g, '_') : 'Team'
    setPreview({
      dataUrl: canvas.toDataURL('image/png'),
      filename: `${tournamentName.replace(/[^\w-]+/g, '_')}_${who}.png`,
    })
  }

  // Share is still offered from the preview, but as a separate button tap
  // (its own fresh user gesture) rather than forced the moment the image is
  // generated — so saving straight to Photos via the native long-press menu
  // doesn't require picking a recipient first.
  function shareFromPreview() {
    if (!preview) return
    shareOrDownload(dataUrlToBlob(preview.dataUrl), preview.filename, 'image/png')
  }

  return (
    <div className="p-4 max-w-3xl mx-auto pb-10">
      <button onClick={onBack} className="tap-btn text-pb-400 text-sm mb-4 flex items-center gap-1">
        ← Back to Season Stats
      </button>

      <h2 className="text-2xl font-bold text-white mb-1">{tournamentName}</h2>
      <p className="text-gray-500 text-sm mb-5">Tournament Report · {matches.length} match{matches.length === 1 ? '' : 'es'}</p>

      {strayMatches.length > 0 && (
        <div className="bg-amber-900/20 border border-amber-700/40 rounded-2xl p-4 mb-4">
          <p className="text-amber-300 text-sm font-bold mb-1">
            ⚠️ {strayMatches.length} match{strayMatches.length === 1 ? '' : 'es'} from this weekend {strayMatches.length === 1 ? "isn't" : "aren't"} counted above
          </p>
          <p className="text-amber-200/70 text-xs mb-2">
            {strayMatches.length === 1 ? 'It' : 'They'} {strayMatches.length === 1 ? "isn't" : "aren't"} tagged "{tournamentName}" as the Tournament name, so {strayMatches.length === 1 ? 'its' : 'their'} stats are missing from the totals here (though they still count toward Season totals). Open History and set the Tournament field below to fix it:
          </p>
          <ul className="text-amber-100/90 text-xs space-y-0.5">
            {strayMatches.map(m => (
              <li key={m.id}>• {m.date} vs {m.opponent} — currently tagged "{m.tournament?.trim() || '(blank)'}"</li>
            ))}
          </ul>
        </div>
      )}

      {/* Coach notes */}
      <div className="bg-navy-700 border border-white/10 rounded-2xl p-4 mb-4 space-y-3">
        <div>
          <label className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-1 block">Overall Tournament Finish</label>
          <input value={overallFinish} onChange={e => { setOverallFinish(e.target.value); setDirty(true) }}
            placeholder="e.g. 5th of 32 teams"
            className="w-full bg-navy-600 border border-white/20 rounded-xl px-3 py-2 text-white text-sm outline-none focus:border-pb-500" />
        </div>
        <div>
          <label className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-1 block">Division / Pool Finish</label>
          <input value={finish} onChange={e => { setFinish(e.target.value); setDirty(true) }}
            placeholder="e.g. 3rd place in Silver A"
            className="w-full bg-navy-600 border border-white/20 rounded-xl px-3 py-2 text-white text-sm outline-none focus:border-pb-500" />
        </div>
        <div>
          <label className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-1 block">Went Well</label>
          <textarea value={wentWell} onChange={e => { setWentWell(e.target.value); setDirty(true) }} rows={2}
            placeholder="What went well this tournament?"
            className="w-full bg-navy-600 border border-white/20 rounded-xl px-3 py-2 text-white text-sm outline-none focus:border-pb-500 resize-none" />
        </div>
        <div>
          <label className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-1 block">Needs Work</label>
          <textarea value={needsWork} onChange={e => { setNeedsWork(e.target.value); setDirty(true) }} rows={2}
            placeholder="What needs work?"
            className="w-full bg-navy-600 border border-white/20 rounded-xl px-3 py-2 text-white text-sm outline-none focus:border-pb-500 resize-none" />
        </div>
        <button onClick={saveNotes} disabled={!dirty}
          className="tap-btn w-full bg-vr-600 disabled:opacity-30 text-white font-bold py-2.5 rounded-xl text-sm">
          {dirty ? 'Save Notes' : 'Saved ✓'}
        </button>
      </div>

      {/* Scope selector */}
      <div className="bg-navy-700 border border-white/10 rounded-2xl p-4 mb-4">
        <p className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-2">Report For</p>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => setScope('team')}
            className={`tap-btn px-3 py-1.5 rounded-xl text-sm font-bold border ${scope === 'team' ? 'bg-vr-700 border-vr-500 text-white' : 'bg-navy-600 border-white/10 text-gray-400'}`}>
            Whole Team
          </button>
          {players.map(p => (
            <button key={p.id} onClick={() => setScope(p.id)}
              className={`tap-btn px-3 py-1.5 rounded-xl text-sm font-bold border ${scope === p.id ? 'bg-vr-700 border-vr-500 text-white' : 'bg-navy-600 border-white/10 text-gray-400'}`}>
              {p.name}
            </button>
          ))}
        </div>
      </div>

      {/* Team stats table */}
      <div className="bg-navy-700 border border-white/10 rounded-2xl p-4 mb-4">
        <p className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-3">Team Stats</p>
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[620px]">
            <thead>
              <tr className="text-gray-500 text-xs">
                {STAT_COLS.map(c => <th key={c.key} className="text-center px-2 py-1">{c.label}</th>)}
                <th className="text-center px-2 py-1">Sets W-L</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-t border-white/5">
                {STAT_COLS.map(c => (
                  <td key={c.key} className="text-center px-2 py-2 text-white font-semibold">{teamRow[c.key]}</td>
                ))}
                <td className="text-center px-2 py-2 text-white font-semibold">{setsWon}-{setsLost}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Player stats table */}
      <div className="bg-navy-700 border border-white/10 rounded-2xl p-4 mb-5">
        <p className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-3">Player Stats — {scopeLabel}</p>
        {playerRows.length === 0 ? (
          <p className="text-gray-600 text-sm">No recorded stats for this tournament yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[660px]">
              <thead>
                <tr className="text-gray-500 text-xs">
                  <th className="text-left py-1 pr-3">Player</th>
                  {STAT_COLS.map(c => <th key={c.key} className="text-center px-2">{c.label}</th>)}
                </tr>
              </thead>
              <tbody>
                {playerRows.map(row => (
                  <tr key={row.label} className="border-t border-white/5">
                    <td className="py-2 pr-3 text-white font-medium truncate max-w-[100px]">{row.label}</td>
                    {STAT_COLS.map(c => <td key={c.key} className="text-center px-2 text-gray-200">{row[c.key]}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Export buttons */}
      <div className="grid grid-cols-2 gap-3">
        <button onClick={exportCSV}
          className="tap-btn bg-navy-600 border border-white/10 text-white font-bold py-3.5 rounded-xl text-sm">
          📄 Export Data (CSV)
        </button>
        <button onClick={exportImage}
          className="tap-btn bg-vr-600 text-white font-bold py-3.5 rounded-xl text-sm">
          🖼️ Export Image (PNG)
        </button>
      </div>
      <p className="text-gray-600 text-[11px] mt-2 text-center">
        CSV is the raw numbers for you and your coach. The image is a shareable report card for {scopeLabel === 'Whole Team' ? 'the team' : scopeLabel} — save it straight to Photos or share it from the preview.
      </p>

      {/* Image preview — lets you save straight to Photos (press and hold)
          without the Share Sheet forcing you to pick a recipient first. */}
      {preview && (
        <div className="fixed inset-0 z-50 bg-black/90 flex flex-col items-center justify-center p-4"
          onClick={() => setPreview(null)}>
          <img src={preview.dataUrl} alt="Tournament report preview"
            className="max-w-full max-h-[70vh] rounded-xl shadow-2xl"
            onClick={e => e.stopPropagation()} />
          <p className="text-white/70 text-xs mt-4 text-center max-w-xs">
            Press and hold the image above to save it to your Photos
          </p>
          <div className="flex gap-3 mt-4" onClick={e => e.stopPropagation()}>
            <button onClick={() => setPreview(null)}
              className="tap-btn bg-navy-600 border border-white/10 text-white font-bold px-5 py-2.5 rounded-xl text-sm">
              Close
            </button>
            <button onClick={shareFromPreview}
              className="tap-btn bg-vr-600 text-white font-bold px-5 py-2.5 rounded-xl text-sm">
              Share…
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
