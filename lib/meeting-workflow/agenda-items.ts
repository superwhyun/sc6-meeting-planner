import type { AgendaItem } from "./schemas"

export type CsvAgendaEntry = {
  number: string
  title: string
}

/** 문서번호(N…)로 된 안건 = 기고서. Meeting Minutes 논의 기록에 쓴다. */
export const isContribution = (number: string) => /^N\s*\d/i.test(number.trim())

/** 프로젝트 안건 번호(예: "PWI 25516", "25505-2", "TR 24988")에서 기본 번호(25516, 25505, 24988)를 뽑는다. */
const projectBaseNumbers = (items: AgendaItem[]) =>
  items.filter((a) => !isContribution(a.number)).flatMap((a) => a.number.match(/\d{4,5}/g) ?? [])

/**
 * 시간표에 배정할 안건: 프로젝트·일반 안건과, 어느 프로젝트에도 속하지 않는 기고서(리에종·신규 제안·회람 등).
 * 제목에 프로젝트 번호가 들어 있는 기고서는 그 프로젝트 시간에 다루므로 뺀다.
 */
export function scheduleAgendaItems(items: AgendaItem[]): AgendaItem[] {
  const bases = projectBaseNumbers(items)
  if (bases.length === 0) return items
  const re = new RegExp(`(?<!\\d)(?:${bases.join("|")})(?!\\d)`)
  const docNum = (raw: string) => raw.trim().toUpperCase().replace(/^N\s*/, "")
  const projectDocs = new Set(items.filter((a) => isContribution(a.number) && re.test(a.title)).map((a) => docNum(a.number)))
  // "Comments on WG 7 N 590"처럼 프로젝트 기고서를 가리키는 문서도 그 프로젝트 쪽으로 본다.
  const refersToProjectDoc = (title: string) => Array.from(title.matchAll(/\bN\s*(\d+)/gi), (m) => m[1]).some((n) => projectDocs.has(n))
  return items.filter((a) => !isContribution(a.number) || !(re.test(a.title) || refersToProjectDoc(a.title)))
}

const normalizeAgendaNum = (raw: string) => raw.trim().toUpperCase().replace(/^N\s*/, "")

/** 기존 안건의 UUID를 유지하면서 CSV에서 추출한 기고서 안건을 병합한다. */
export function mergeAgendaItems(
  existing: AgendaItem[],
  entries: CsvAgendaEntry[],
  makeId: () => string,
): { items: AgendaItem[]; addedCount: number; updatedCount: number } {
  const next = existing.map((a) => ({ ...a }))
  const indexByNum = new Map<string, number>()
  next.forEach((item, idx) => {
    const key = normalizeAgendaNum(item.number)
    if (key) indexByNum.set(key, idx)
  })
  let addedCount = 0
  let updatedCount = 0
  for (const entry of entries) {
    const key = normalizeAgendaNum(entry.number)
    if (!key) continue
    const num = entry.number.slice(0, 80)
    const title = entry.title.slice(0, 500)
    const foundIdx = indexByNum.get(key)
    if (foundIdx !== undefined) {
      const cur = next[foundIdx]
      if (cur.number !== num || cur.title !== title) {
        next[foundIdx] = { ...cur, number: num, title }
        updatedCount += 1
      }
      continue
    }
    if (next.length >= 200) break
    indexByNum.set(key, next.length)
    next.push({ id: makeId(), number: num, title })
    addedCount += 1
  }
  return { items: next, addedCount, updatedCount }
}
