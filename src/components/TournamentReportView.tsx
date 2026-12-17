import { useState, useEffect, useRef } from 'react'
import type { Match, Player, PlayerStats, TournamentReview } from '../types'
import { EMPTY_STATS } from '../types'
import { aggregatePlayerStats, mergeStats, servePct, passAvg } from '../utils/statsHelpers'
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
  players: Player[]
  review?: TournamentReview
  onSaveReview: (review: Omit<TournamentReview, 'id'> & { id?: string }) => void
  onBack: () => void
}

type Scope = 'team' | string // 'team' or a player id

interface StatRow {
  label: string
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

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  if (!text) return ['']
  const words = text.split(/\s+/)
  const lines: string[] = []
  let line = ''
  for (const word of words) {
    const test = line ? `${line} ${word}` : word
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line)
      line = word
    } else {
      line = test
    }
  }
  if (line) lines.push(line)
  return lines
}

const STAT_COLS: { key: keyof Omit<StatRow, 'label'>; label: string }[] = [
  { key: 'servePct', label: 'Serve %' },
  { key: 'aces', label: 'Aces' },
  { key: 'serveErrors', label: 'Serve Err' },
  { key: 'passAvg', label: 'Pass Avg' },
  { key: 'kills', label: 'Kills' },
  { key: 'attackErrors', label: 'Att Err' },
  { key: 'assists', label: 'Assists' },
  { key: 'digs', label: 'Digs' },
  { key: 'blocks', label: 'Blocks' },
]

export default function TournamentReportView({ tournamentName, matches, players, review, onSaveReview, onBack }: Props) {
  const [finish, setFinish] = useState(review?.finish ?? '')
  const [wentWell, setWentWell] = useState(review?.wentWell ?? '')
  const [needsWork, setNeedsWork] = useState(review?.needsWork ?? '')
  const [dirty, setDirty] = useState(false)
  const [scope, setScope] = useState<Scope>('team')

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
    onSaveReview({ id: review?.id, tournament: tournamentName, finish, wentWell, needsWork })
    setDirty(false)
  }

  const setsWon = matches.reduce((n, m) => n + (Number(m.ourScore) || 0), 0)
  const setsLost = matches.reduce((n, m) => n + (Number(m.theirScore) || 0), 0)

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
    lines.push(['Went Well', csvCell(wentWell)].join(','))
    lines.push(['Needs Work', csvCell(needsWork)].join(','))
    lines.push('')
    lines.push(csvCell('Team Stats'))
    lines.push(['Serve %', 'Aces', 'Serve Err', 'Pass Avg', 'Kills', 'Att Err', 'Assists', 'Digs', 'Blocks', 'Sets W-L'].join(','))
    lines.push([teamRow.servePct, teamRow.aces, teamRow.serveErrors, teamRow.passAvg, teamRow.kills,
      teamRow.attackErrors, teamRow.assists, teamRow.digs, teamRow.blocks, `${setsWon}-${setsLost}`].join(','))
    lines.push('')
    lines.push(csvCell(`Player Stats (${scopeLabel})`))
    lines.push(['Player', 'Serve %', 'Aces', 'Serve Err', 'Pass Avg', 'Kills', 'Att Err', 'Assists', 'Digs', 'Blocks'].join(','))
    for (const row of playerRows) {
      lines.push([csvCell(row.label), row.servePct, row.aces, row.serveErrors, row.passAvg, row.kills,
        row.attackErrors, row.assists, row.digs, row.blocks].join(','))
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' })
    shareOrDownload(blob, `${tournamentName.replace(/[^\w-]+/g, '_')}_data.csv`, 'text/csv')
  }

  function exportImage() {
    const settings = loadSettings()
    const accent = settings.primaryColor || '#4a1d8a'
    const accent2 = settings.secondaryColor || accent
    const headerTint = lightTint(accent)
    const logoImg = logoImgRef.current
    const width = 1000
    const margin = 44
    const contentWidth = width - margin * 2

    const canvas = document.createElement('canvas')
    const ctx2d = canvas.getContext('2d')
    if (!ctx2d) return
    const ctx: CanvasRenderingContext2D = ctx2d

    // ── Pass 1: measure wrapped note text to know the total height ──
    ctx.font = '15px -apple-system, Helvetica, Arial, sans-serif'
    const wentWellLines = wrapText(ctx, wentWell || '—', contentWidth / 2 - 90)
    const needsWorkLines = wrapText(ctx, needsWork || '—', contentWidth / 2 - 90)
    const noteLineCount = Math.max(wentWellLines.length, needsWorkLines.length, 1)

    const rowH = 34
    const noteRowH = Math.max(rowH, noteLineCount * 20 + 14)
    const playerTableH = (playerRows.length + 1) * rowH

    const height = margin + 56 /* title */ + 20
      + rowH /* tournament/finish row */
      + noteRowH /* went well / needs work row */
      + 44 /* "Team Stats" header */
      + rowH * 2 /* team header + 1 data row */
      + 44 /* "Player Stats" header */
      + playerTableH
      + margin

    canvas.width = width * 2
    canvas.height = height * 2
    ctx.scale(2, 2)

    // Background
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)

    let y = margin

    // Title — a left-to-right gradient between the team's two brand colors
    const titleGradient = ctx.createLinearGradient(margin, 0, margin + 340, 0)
    titleGradient.addColorStop(0, accent)
    titleGradient.addColorStop(1, accent2)
    ctx.fillStyle = titleGradient
    ctx.font = 'bold 28px -apple-system, Helvetica, Arial, sans-serif'
    ctx.textBaseline = 'top'
    ctx.fillText('Tournament Review', margin, y)

    // Team logo, if one's been uploaded in Settings — fit into a square box
    // in the top-right, preserving aspect ratio.
    if (logoImg && logoImg.naturalWidth > 0) {
      const box = 64
      const scale = Math.min(box / logoImg.naturalWidth, box / logoImg.naturalHeight)
      const lw = logoImg.naturalWidth * scale
      const lh = logoImg.naturalHeight * scale
      const lx = margin + contentWidth - box + (box - lw) / 2
      const ly = y + (box - lh) / 2
      ctx.drawImage(logoImg, lx, ly, lw, lh)
    }

    y += 56

    const labelColW = 190

    function labeledRow(label: string, value: string, h: number, lines?: string[]) {
      ctx.fillStyle = headerTint
      ctx.fillRect(margin, y, labelColW, h)
      ctx.strokeStyle = '#000000'
      ctx.lineWidth = 1
      ctx.strokeRect(margin, y, labelColW, h)
      ctx.strokeRect(margin + labelColW, y, contentWidth - labelColW, h)
      ctx.fillStyle = '#111111'
      ctx.font = 'bold 14px -apple-system, Helvetica, Arial, sans-serif'
      ctx.fillText(label, margin + 10, y + 10)
      ctx.font = '14px -apple-system, Helvetica, Arial, sans-serif'
      if (lines) {
        lines.forEach((ln, i) => ctx.fillText(ln, margin + labelColW + 12, y + 10 + i * 20))
      } else {
        ctx.fillText(value, margin + labelColW + 12, y + 10)
      }
    }

    labeledRow('Tournament / finish', `${tournamentName}${finish ? ' — ' + finish : ''}`, rowH)
    y += rowH

    // Went well / needs work as two side-by-side half-width cells
    const halfW = (contentWidth - labelColW) / 2
    ctx.fillStyle = headerTint
    ctx.fillRect(margin, y, 90, noteRowH)
    ctx.strokeRect(margin, y, 90, noteRowH)
    ctx.fillStyle = '#111111'
    ctx.font = 'bold 13px -apple-system, Helvetica, Arial, sans-serif'
    ctx.fillText('Went well', margin + 8, y + 10)
    ctx.strokeRect(margin + 90, y, halfW - 90 + labelColW - 90, noteRowH)
    ctx.font = '13px -apple-system, Helvetica, Arial, sans-serif'
    wentWellLines.forEach((ln, i) => ctx.fillText(ln, margin + 90 + 10, y + 10 + i * 20))

    const col3X = margin + 90 + (halfW - 90 + labelColW - 90)
    ctx.fillStyle = headerTint
    ctx.fillRect(col3X, y, 110, noteRowH)
    ctx.strokeRect(col3X, y, 110, noteRowH)
    ctx.fillStyle = '#111111'
    ctx.font = 'bold 13px -apple-system, Helvetica, Arial, sans-serif'
    ctx.fillText('Needs work', col3X + 8, y + 10)
    const col4X = col3X + 110
    ctx.strokeRect(col4X, y, margin + contentWidth - col4X, noteRowH)
    ctx.font = '13px -apple-system, Helvetica, Arial, sans-serif'
    needsWorkLines.forEach((ln, i) => ctx.fillText(ln, col4X + 10, y + 10 + i * 20))
    y += noteRowH + 10

    function statTable(title: string, rows: { label: string; cells: (string | number)[]; isTeam?: boolean }[], headerExtra?: string) {
      ctx.fillStyle = accent
      ctx.font = 'bold 18px -apple-system, Helvetica, Arial, sans-serif'
      ctx.fillText(title, margin, y)
      y += 30
      const nameColW = 150
      const cols = ['Serve %', 'Aces', 'Serve Err', 'Pass Avg', 'Kills', 'Att Err', 'Assists', 'Digs', 'Blocks', ...(headerExtra ? [headerExtra] : [])]
      const colW = (contentWidth - nameColW) / cols.length
      // Header row
      ctx.fillStyle = headerTint
      ctx.fillRect(margin, y, contentWidth, rowH)
      ctx.strokeStyle = '#000000'
      ctx.strokeRect(margin, y, nameColW, rowH)
      ctx.fillStyle = '#111111'
      ctx.font = 'bold 12px -apple-system, Helvetica, Arial, sans-serif'
      ctx.fillText('Player', margin + 8, y + 12)
      cols.forEach((c, i) => {
        const cx = margin + nameColW + i * colW
        ctx.strokeRect(cx, y, colW, rowH)
        ctx.fillText(c, cx + 6, y + 12)
      })
      y += rowH
      // Data rows
      ctx.font = '13px -apple-system, Helvetica, Arial, sans-serif'
      for (const row of rows) {
        ctx.fillStyle = row.isTeam ? lightTint(accent, 0.94) : '#ffffff'
        ctx.fillRect(margin, y, contentWidth, rowH)
        ctx.strokeStyle = '#000000'
        ctx.strokeRect(margin, y, nameColW, rowH)
        ctx.fillStyle = '#111111'
        ctx.font = 'bold 13px -apple-system, Helvetica, Arial, sans-serif'
        ctx.fillText(row.label, margin + 8, y + 10)
        ctx.font = '13px -apple-system, Helvetica, Arial, sans-serif'
        row.cells.forEach((v, i) => {
          const cx = margin + nameColW + i * colW
          ctx.strokeRect(cx, y, colW, rowH)
          ctx.fillText(String(v), cx + 6, y + 10)
        })
        y += rowH
      }
    }

    statTable('Team Stats', [{
      label: 'Whole Team', isTeam: true,
      cells: [teamRow.servePct, teamRow.aces, teamRow.serveErrors, teamRow.passAvg, teamRow.kills,
        teamRow.attackErrors, teamRow.assists, teamRow.digs, teamRow.blocks, `${setsWon}-${setsLost}`],
    }], 'Sets W-L')
    y += 14

    statTable(`Player Stats — ${scopeLabel}`, playerRows.map(row => ({
      label: row.label,
      cells: [row.servePct, row.aces, row.serveErrors, row.passAvg, row.kills, row.attackErrors, row.assists, row.digs, row.blocks],
    })))

    const blob = dataUrlToBlob(canvas.toDataURL('image/png'))
    shareOrDownload(blob, `${tournamentName.replace(/[^\w-]+/g, '_')}_report.png`, 'image/png')
  }

  return (
    <div className="p-4 max-w-3xl mx-auto pb-10">
      <button onClick={onBack} className="tap-btn text-pb-400 text-sm mb-4 flex items-center gap-1">
        ← Back to Season Stats
      </button>

      <h2 className="text-2xl font-bold text-white mb-1">{tournamentName}</h2>
      <p className="text-gray-500 text-sm mb-5">Tournament Report · {matches.length} match{matches.length === 1 ? '' : 'es'}</p>

      {/* Coach notes */}
      <div className="bg-navy-700 border border-white/10 rounded-2xl p-4 mb-4 space-y-3">
        <div>
          <label className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-1 block">Finish / Placement</label>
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
          <table className="w-full text-sm min-w-[560px]">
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
            <table className="w-full text-sm min-w-[600px]">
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
        CSV is the raw numbers for you and your coach. The image is a shareable report card for {scopeLabel === 'Whole Team' ? 'the team' : scopeLabel}.
      </p>
    </div>
  )
}
