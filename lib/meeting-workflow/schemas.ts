import { z } from "zod"

const text = (max = 2000) => z.string().trim().max(max).default("")
const validDate = (s: string) => !s || (/^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s)
const date = z.string().refine(validDate, "실제 날짜를 입력하세요").default("")
const time = z.string().regex(/^$|^(?:[01]\d|2[0-3]):[0-5]\d$/, "시간은 HH:mm 형식이어야 합니다").default("")
const url = text(2000).refine((s) => !s || /^https?:\/\//i.test(s) && URL.canParse(s), "http(s) 링크를 입력하세요")

export const SESSION_LABELS = { am1: "오전 1", am2: "오전 2", pm1: "오후 1", pm2: "오후 2" } as const
export const SESSION_DEFAULTS = [
  { session: "am1", start: "09:00", end: "10:30" },
  { session: "am2", start: "10:45", end: "12:00" },
  { session: "pm1", start: "13:30", end: "15:00" },
  { session: "pm2", start: "15:15", end: "16:30" },
] as const
export const agendaItemSchema = z.object({
  id: z.string().uuid(),
  number: text(80),
  title: z.string().trim().min(1, "안건 제목을 입력하세요").max(500),
  // Meeting Minutes 탭에서 기고서별로 기록: 논의 내용, 이번 회의 Output N-Doc 번호
  discussion: z.string().max(4000, "논의 내용은 4000자 이하여야 합니다").optional(),
  outputDocs: z.string().max(300, "Output N-Doc은 300자 이하여야 합니다").optional(),
})
export const timetableSlotSchema = z.object({
  date: date.refine((s) => !!s, "세션 날짜를 입력하세요"),
  session: z.enum(["am1", "am2", "pm1", "pm2"]),
  enabled: z.boolean(), start: time, end: time,
  agendaItemIds: z.array(z.string().uuid()).max(200),
  group: text(200),
  notes: text(2000),
}).superRefine((s, ctx) => {
  if (s.enabled && (!s.start || !s.end || s.start >= s.end)) ctx.addIssue({ code: "custom", message: "사용할 세션의 종료 시간을 시작 시간 이후로 입력하세요", path: ["end"] })
})
export type AgendaItem = z.infer<typeof agendaItemSchema>
export type TimetableSlot = z.infer<typeof timetableSlotSchema>

export const REASONING_EFFORTS = ["", "none", "low", "medium", "high", "xhigh"] as const
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number]
export const REASONING_EFFORT_LABELS: Record<ReasoningEffort, string> = {
  "": "Hermes 기본값",
  none: "끄기 (none)",
  low: "낮음 (low)",
  medium: "보통 (medium)",
  high: "높음 (high)",
  xhigh: "매우 높음 (xhigh)",
}

/** 그룹 종류: 종류마다 템플릿이 따로 있다(WG / AG / AHG). */
export const GROUP_TYPES = ["WG", "AG", "AHG"] as const
export type GroupType = (typeof GROUP_TYPES)[number]
const GROUP_TYPES_WITH_EMPTY = ["", ...GROUP_TYPES] as const
/** 회의의 그룹 종류. 지정하지 않은 예전 회의는 그룹 이름(AG 6, AHG 4, WG 7)으로 판단하고, 그래도 모르면 WG. */
export function meetingGroupType(m: { groupType?: string; group?: string }): GroupType {
  if ((GROUP_TYPES as readonly string[]).includes(m.groupType ?? "")) return m.groupType as GroupType
  const g = (m.group ?? "").trim().toUpperCase()
  if (g.startsWith("AHG")) return "AHG"
  if (g.startsWith("AG")) return "AG"
  return "WG"
}

/**
 * Meeting Minutes 탭의 "기고서 외 결정": 기고서와 상관없이 회의에서 정해져 결의로 가는데 빠지기 쉬운 항목.
 * (SC 6 결의 패턴: Interim Meeting, 일정·마감, 에디터·리에종 대표·컨비너 임명, 리에종 문서, 정보용 회람, AG/AHG, 감사)
 */
export const MEETING_DECISION_FIELDS = [
  { key: "nextInterim", label: "차기 WG Interim Meeting", hint: "장소, 날짜, 형태(대면/온라인/하이브리드), 다룰 주제(프로젝트·PWI, 신규 제안, 협력 등)", wgOnly: true },
  { key: "nextSchedule", label: "차기 SC 회의 일정·기고 마감", hint: "차기 SC 회의 시기·장소, WG 회의 일정, 기고 마감일" },
  { key: "projectEditors", label: "프로젝트 에디터 임명·변경", hint: "시트 명단과 달라지는 것만: 프로젝트, 추가·교체·제외할 사람", wgOnly: true },
  { key: "liaisonReps", label: "리에종 대표 임명·변경", hint: "시트(Liaison Reps 탭) 명단과 달라지는 것만: 이름, 상대 기관, 주제" },
  { key: "liaisonDocs", label: "보낼 리에종 문서", hint: "문서번호, 제목, 받는 곳(SDO·위원회)" },
  { key: "infoDocs", label: "정보용 회람 문서", hint: "승인된 안건, 회의록, DoC 등: 문서번호와 제목" },
  { key: "groups", label: "컨비너·AG·AHG", hint: "컨비너 임기, AG·AHG 설립·연장·해산, ToR 변경" },
  { key: "appreciation", label: "감사", hint: "호스트, 주최 기관, 도움 준 사람" },
  { key: "other", label: "기타 결정", hint: "위에 없는 결정(SC 조치가 필요한 것)" },
] as const
export type MeetingDecisionKey = (typeof MEETING_DECISION_FIELDS)[number]["key"]
const MEETING_DECISION_KEYS = MEETING_DECISION_FIELDS.map((f) => f.key) as unknown as [MeetingDecisionKey, ...MeetingDecisionKey[]]

const meetingFieldsSchema = z.object({
  name: z.string().trim().min(1, "회의명을 입력하세요").max(200),
  model: text(200), modelProvider: text(120),
  reasoningEffort: z.enum(REASONING_EFFORTS).default(""),
  committee: text(120), group: text(120), groupType: z.enum(GROUP_TYPES_WITH_EMPTY).default(""), meetingType: text(120),
  startDate: date, endDate: date, startTime: time, endTime: time,
  timezone: text(80).refine((s) => { if (!s) return true; try { new Intl.DateTimeFormat("en", { timeZone: s }); return true } catch { return false } }, "시간대를 확인하세요 (예: Asia/Seoul)"),
  mode: z.enum(["", "in_person", "virtual", "hybrid"]).default(""),
  country: text(120), city: text(120), venue: text(300), venueAddress: text(500),
  zoomUrl: url, zoomInfo: text(2000),
  convenor: text(200), convenorContact: text(500), hostName: text(200), hostContact: text(500),
  secretariatContact: text(500),
  docNumber: text(80), authority: text(500), registrationUrl: url, logisticsRef: text(500),
  purpose: text(4000), registrationDeadline: date, contributionsDeadline: date,
  // 차기 SC 총회 날짜: PWI 2년 기한 "차기 총회 전 도래" 판단과 Agenda의 next_plenary에 쓴다.
  nextPlenaryDate: date,
  // Input Contribution 탭: 첫 기고서 번호(예: N590). 올린 순서대로 1씩 증가해 붙는다.
  contributionNumbersLocked: z.boolean().default(false),
  meetingDecisions: z.record(z.string(), z.string().max(4000, "결정 내용은 4000자 이하여야 합니다")).refine((r) => Object.keys(r).every((k) => (MEETING_DECISION_KEYS as readonly string[]).includes(k)), "알 수 없는 결정 항목입니다").default({}),
  contributionStartNo: z.string().trim().max(20).regex(/^(?:N\s*)?\d{0,7}$/i, "시작 번호는 N590처럼 숫자로 입력하세요").default(""),
  // Meeting Minutes 탭: 첫 결과문서(Output Document) 번호(예: N604). Work Item 순서대로 1씩 증가해 붙는다.
  outputNumbersLocked: z.boolean().default(false),
  outputStartNo: z.string().trim().max(20).regex(/^(?:N\s*)?\d{0,7}$/i, "시작 번호는 N604처럼 숫자로 입력하세요").default(""),
  notes: text(12000),
  agendaItems: z.array(agendaItemSchema).max(200).default([]),
  timetable: z.array(timetableSlotSchema).max(500).default([]),
})
export const meetingInputSchema = meetingFieldsSchema.superRefine((m, ctx) => {
  if (!!m.model !== !!m.modelProvider) ctx.addIssue({ code: "custom", message: "모델과 제공자를 함께 선택하세요", path: ["model"] })
  if (m.startDate && m.endDate && m.startDate > m.endDate) ctx.addIssue({ code: "custom", message: "종료일은 시작일 이후여야 합니다", path: ["endDate"] })
  const ids = new Set(m.agendaItems.map((item) => item.id))
  if (ids.size !== m.agendaItems.length) ctx.addIssue({ code: "custom", message: "안건 ID가 중복되었습니다", path: ["agendaItems"] })
  const slots = new Set<string>()
  m.timetable.forEach((slot, i) => {
    const key = `${slot.date}/${slot.session}`
    if (slots.has(key)) ctx.addIssue({ code: "custom", message: "같은 날짜의 세션이 중복되었습니다", path: ["timetable", i] })
    slots.add(key)
    if (slot.agendaItemIds.some((id) => !ids.has(id))) ctx.addIssue({ code: "custom", message: "삭제되거나 존재하지 않는 안건이 배정되어 있습니다", path: ["timetable", i, "agendaItemIds"] })
  })
})
export const DEFAULT_MEETING_START_TIME = "09:00"
export const DEFAULT_MEETING_END_TIME = "18:00"
export type MeetingInput = z.infer<typeof meetingInputSchema>
export const emptyMeetingInput = (): MeetingInput => ({
  ...meetingFieldsSchema.omit({ name: true }).parse({}),
  name: "",
  startTime: DEFAULT_MEETING_START_TIME,
  endTime: DEFAULT_MEETING_END_TIME,
})
export type Meeting = MeetingInput & { id: string; version: number; createdAt: string; updatedAt: string }
export const uuidSchema = z.string().uuid()
export type Issue = { level: "error" | "warning" | "decision"; code: string; message: string; path?: string }
export function zodIssues(error: z.ZodError): Issue[] {
  return error.issues.map((i) => ({ level: "error", code: "invalid_field", message: i.message, path: i.path.join(".") }))
}
