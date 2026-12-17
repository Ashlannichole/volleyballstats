import type { Player, Match, SavedLineup, PracticeSession, PlayerNote, TournamentReview } from '../types'

const PLAYERS_KEY   = 'vb_players'
const MATCHES_KEY   = 'vb_matches'
const LINEUPS_KEY   = 'vb_lineups'
const PRACTICE_KEY  = 'vb_practice'
const NOTES_KEY     = 'vb_player_notes'
const TEAM_SPLIT_KEY = 'vb_practice_team_split'
const TOURNAMENT_REVIEWS_KEY = 'vb_tournament_reviews'
const TOMBSTONES_KEY = 'vb_tombstones'

// Team 2 keys
const PLAYERS2_KEY  = 'vb_players_2'
const MATCHES2_KEY  = 'vb_matches_2'
const PRACTICE2_KEY = 'vb_practice_2'
const NOTES2_KEY    = 'vb_player_notes_2'
const TOURNAMENT_REVIEWS2_KEY = 'vb_tournament_reviews_2'

function parseOr<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback }
  catch { return fallback }
}

// ── Team 1 ──────────────────────────────────────────────
export function loadPlayers():   Player[]         { return parseOr(PLAYERS_KEY,  []) }
export function savePlayers(v:   Player[])         { localStorage.setItem(PLAYERS_KEY,  JSON.stringify(v)) }

export function loadMatches():   Match[]           { return parseOr(MATCHES_KEY,  []) }
export function saveMatches(v:   Match[])          { localStorage.setItem(MATCHES_KEY,  JSON.stringify(v)) }

export function loadPractices(): PracticeSession[] { return parseOr(PRACTICE_KEY, []) }
export function savePractices(v: PracticeSession[]) { localStorage.setItem(PRACTICE_KEY, JSON.stringify(v)) }

export function loadLineups():   SavedLineup[]     { return parseOr(LINEUPS_KEY,  []) }
export function saveLineups(v:   SavedLineup[])    { localStorage.setItem(LINEUPS_KEY,  JSON.stringify(v)) }

export function loadPlayerNotes(): PlayerNote[]     { return parseOr(NOTES_KEY, []) }
export function savePlayerNotes(v: PlayerNote[])     { localStorage.setItem(NOTES_KEY, JSON.stringify(v)) }

export function loadTournamentReviews(): TournamentReview[] { return parseOr(TOURNAMENT_REVIEWS_KEY, []) }
export function saveTournamentReviews(v: TournamentReview[]) { localStorage.setItem(TOURNAMENT_REVIEWS_KEY, JSON.stringify(v)) }

// Today's Team 1 / Team 2 split for practice drills (0 vs 18, Team Drill,
// etc.) — kept locked in across tab switches for the rest of the day it was
// set, then starts fresh the next time the stored date isn't today's.
export interface TeamSplitRecord {
  date: string   // ISO date the split was set on
  assign: Record<string, 'team1' | 'team2'>
}
export function loadTeamSplit(): TeamSplitRecord { return parseOr(TEAM_SPLIT_KEY, { date: '', assign: {} }) }
export function saveTeamSplit(v: TeamSplitRecord) { localStorage.setItem(TEAM_SPLIT_KEY, JSON.stringify(v)) }

// ── Team 2 ──────────────────────────────────────────────
export function loadPlayers2():   Player[]         { return parseOr(PLAYERS2_KEY,  []) }
export function savePlayers2(v:   Player[])        { localStorage.setItem(PLAYERS2_KEY,  JSON.stringify(v)) }

export function loadMatches2():   Match[]          { return parseOr(MATCHES2_KEY,  []) }
export function saveMatches2(v:   Match[])         { localStorage.setItem(MATCHES2_KEY,  JSON.stringify(v)) }

export function loadPractices2(): PracticeSession[] { return parseOr(PRACTICE2_KEY, []) }
export function savePractices2(v: PracticeSession[]) { localStorage.setItem(PRACTICE2_KEY, JSON.stringify(v)) }

export function loadPlayerNotes2(): PlayerNote[]     { return parseOr(NOTES2_KEY, []) }
export function savePlayerNotes2(v: PlayerNote[])     { localStorage.setItem(NOTES2_KEY, JSON.stringify(v)) }

export function loadTournamentReviews2(): TournamentReview[] { return parseOr(TOURNAMENT_REVIEWS2_KEY, []) }
export function saveTournamentReviews2(v: TournamentReview[]) { localStorage.setItem(TOURNAMENT_REVIEWS2_KEY, JSON.stringify(v)) }

// Record of ids that were deliberately deleted on this (or any synced)
// device. A sync merge is a union of "whatever's remote" with "whatever's
// local" — on its own that has no way to represent a deletion, so an item
// deleted here keeps coming back the moment anything else (another device,
// the shared team blob, a lagging push) still has a copy of it. Every merge
// must drop any incoming id found here, and every push must carry this list
// along so every other device/the team blob converges on the same deletion
// instead of resurrecting it for each other forever.
export interface Tombstones {
  matches: string[]
  players: string[]
  practices: string[]
  playerNotes: string[]
}
const TOMBSTONES_DEFAULT = (): Tombstones => ({ matches: [], players: [], practices: [], playerNotes: [] })
export function loadTombstones(): Tombstones { return parseOr(TOMBSTONES_KEY, TOMBSTONES_DEFAULT()) }
export function saveTombstones(v: Tombstones) { localStorage.setItem(TOMBSTONES_KEY, JSON.stringify(v)) }
