// Finds triage tables in a reply: a markdown table whose Next or Verdict column
// holds at least one of the triage markers.

export type TriageTable = { header: string[]; rows: string[][]; outcome: number }
export type ReplyPart = { text: string } | { table: TriageTable }
export type ColumnSize = { width: number; minWidth?: number; flexGrow?: number; flexShrink: number }

// The longest cell, in characters, a column may hold and still keep to one line.
const SHORT_CELL = 12
const SHORT_OUTCOME = 24

// The marker decides, not the word after it, so a reworded outcome keeps its colour.
const MARKER_COLORS: Record<string, string> = {
  '☑': '#22c55e',
  '□': '#f97316',
  '↓': '#3b82f6',
  '☒': '#9ca3af',
}
const OUTCOME_HEADER = /^(next|verdict)\b/i
const DELIMITER_ROW = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/
const FENCE = /^\s*(```|~~~)/

export function plainCell(cell: string): string {
  return cell.replace(/\*\*|`/g, '').trim()
}

export function outcomeColor(cell: string): string | undefined {
  return MARKER_COLORS[plainCell(cell).charAt(0)]
}

// An outcome cut into its marker and the markdown after it; bold that opened
// before the marker opens again on the words.
export function outcomeParts(cell: string): { marker: string; words: string } {
  const [, bold = '', marker, rest = ''] = /^(\*\*)?\s*([☑□↓☒]\uFE0E?)\s*(.*)$/u.exec(cell) ?? []
  if (!marker) return { marker: plainCell(cell).charAt(0), words: plainCell(cell).slice(1).trim() }
  const isMarkerAlone = bold !== '' && rest.startsWith('**')

  return { marker, words: isMarkerAlone ? rest.slice(2).trim() : bold + rest }
}

function cellsOf(line: string): string[] {
  const inner = line.trim().replace(/^\|/, '').replace(/(^|[^\\])\|$/, '$1')

  return inner.split(/(?<!\\)\|/).map(cell => cell.replace(/\\\|/g, '|').trim())
}

function tableAt(lines: string[], start: number): { table: TriageTable; end: number } | undefined {
  const delimiter = lines[start + 1]
  if (!lines[start]?.includes('|') || !delimiter?.includes('|') || !DELIMITER_ROW.test(delimiter)) return
  const header = cellsOf(lines[start])
  const outcome = header.findIndex(cell => OUTCOME_HEADER.test(plainCell(cell)))
  let end = start + 2
  while (lines[end]?.includes('|')) end += 1
  const rows = lines.slice(start + 2, end).map(line => {
    const cells = cellsOf(line)
    return header.map((_, index) => cells[index] ?? '')
  })
  if (outcome < 0 || !rows.some(row => outcomeColor(row[outcome] ?? ''))) return

  return { table: { header, rows, outcome }, end }
}

// The reply cut around its triage tables, or undefined where it has none.
export function splitTriage(text: string): ReplyPart[] | undefined {
  const lines = text.split('\n')
  const parts: ReplyPart[] = []
  let kept: string[] = []
  let isFenced = false
  const flush = () => {
    if (kept.join('').trim() !== '') parts.push({ text: kept.join('\n') })
    kept = []
  }
  for (let at = 0; at < lines.length; ) {
    const line = lines[at] ?? ''
    if (FENCE.test(line)) isFenced = !isFenced
    const found = isFenced ? undefined : tableAt(lines, at)
    if (found) {
      flush()
      parts.push({ table: found.table })
      at = found.end
    } else {
      kept.push(line)
      at += 1
    }
  }
  flush()

  return parts.some(part => 'table' in part) ? parts : undefined
}

// The characters a cell shows: a link counts as its text, and the backticks
// stay counted, which leaves room for the frame drawn around code.
function shownLength(cell: string): number {
  return cell.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*/g, '').trim().length
}

// How each column is sized, in character cells. A short column gets a fixed
// width that holds its longest cell and padding on one line; the long ones share
// the rest by length, capped so that one of them can't squeeze out the others.
export function columnSizes({ header, rows, outcome }: TriageTable): ColumnSize[] {
  return header.map((title, index) => {
    const longest = Math.max(...[title, ...rows.map(row => row[index] ?? '')].map(shownLength))
    const isOutcome = index === outcome
    if (longest > (isOutcome ? SHORT_OUTCOME : SHORT_CELL)) {
      return { width: 0, minWidth: SHORT_CELL, flexGrow: Math.min(40, longest), flexShrink: 1 }
    }

    // One cell of padding on each side, and the same again inside a coloured
    // block; the spare is for letters wider than a cell, as in an id like T2.
    const spare = 1 + Math.ceil(longest / 10)
    return { width: longest + spare + (isOutcome ? 4 : 2), flexShrink: 0 }
  })
}
