// Finds triage tables in a reply: a markdown table whose Next or Verdict column
// holds at least one of the triage markers.

export type TriageTable = { header: string[]; rows: string[][]; outcome: number }
export type ReplyPart = { text: string } | { table: TriageTable }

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

// Each column's share of the width in percent, by its longest cell; the caps
// keep an id column readable and one long column from squeezing out the rest.
export function columnShares({ header, rows }: TriageTable): number[] {
  const weights = header.map((title, index) =>
    Math.min(40, Math.max(6, ...[title, ...rows.map(row => row[index] ?? '')].map(cell => plainCell(cell).length))),
  )
  const total = weights.reduce((sum, weight) => sum + weight, 0)

  return weights.map(weight => Math.floor((weight / total) * 100))
}
