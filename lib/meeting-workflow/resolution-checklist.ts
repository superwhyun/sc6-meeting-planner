import { getOutputNumbersByWorkItem, listContributions } from "./contributions.ts"
import { getEditorsSource, getLiaisonSource } from "./liaison-reps.ts"
import { meetingGroupType, type MeetingDecisionKey } from "./schemas.ts"
import { getMeeting } from "./service.ts"
import { getMeetingWorkItemsOverview, normalizeGroupKey } from "./work-items.ts"

/**
 * 결의 체크리스트: SC 6 결의 종류마다 이번 회의에서 준비된 것과 빠진 것을 계산한다.
 * Meeting Minutes 탭 맨 위에 보여 주고, Hermes에도 같은 내용을 넘겨 모든 항목을 결의로 다루게 한다.
 *
 * status
 * - auto: 앱 데이터로 이미 준비됨(확인만)
 * - filled: 회의에서 입력함
 * - missing: 정해야 하는데 비어 있음
 * - none: 해당 없음(입력하지 않아도 됨)
 */
export type ChecklistStatus = "auto" | "filled" | "missing" | "none"
export type ChecklistItem = {
  key: string
  label: string
  pattern: string
  status: ChecklistStatus
  summary: string
  lines: string[]
  /** 입력 위치(화면 이동용 anchor id) */
  anchor: string
}

const decisionAnchor = (key: MeetingDecisionKey) => `decision-${key}`

export function computeResolutionChecklist(meetingId: string): ChecklistItem[] {
  const meeting = getMeeting(meetingId)
  const isWG = meetingGroupType(meeting) === "WG"
  const d = meeting.meetingDecisions ?? {}
  const field = (key: MeetingDecisionKey) => (d[key] ?? "").trim()
  const fieldItem = (key: MeetingDecisionKey, label: string, pattern: string, required = false): ChecklistItem => {
    const v = field(key)
    return { key, label, pattern, status: v ? "filled" : required ? "missing" : "none", summary: v ? v.split("\n")[0].slice(0, 120) : required ? "입력 필요" : "해당 없으면 비워 두기", lines: v ? v.split("\n").filter(Boolean) : [], anchor: decisionAnchor(key) }
  }
  const inputs = listContributions(meetingId, "input")
  const outputs = listContributions(meetingId, "output")
  const otherInputs = inputs.filter((c) => !c.workItemId)
  const items: ChecklistItem[] = []

  if (isWG) {
    const overview = getMeetingWorkItemsOverview(meetingId)
    const active = overview.items.filter((i) => i.category !== "excluded")
    const label = (i: (typeof active)[number]) => `${i.shortId}${i.acronym ? ` (${i.acronym})` : ""}`
    const pwis = active.filter((i) => i.category === "pwi")
    const projects = active.filter((i) => i.category !== "pwi")

    const interim = field("nextInterim")
    items.push({
      key: "nextInterim", label: "WG Interim Meeting", pattern: "Working Group interim meeting (Venue | Date | Topics)",
      status: interim ? "filled" : "missing",
      summary: interim ? interim.split("\n")[0].slice(0, 120) : "장소·날짜를 정해 입력하세요(주제는 아래 목록을 쓰면 됨)",
      lines: [...(interim ? interim.split("\n").filter(Boolean) : []), `주제 후보: ${active.map(label).join(", ")}`],
      anchor: decisionAnchor("nextInterim"),
    })

    const undecided = pwis.filter((i) => !i.decisionNote.trim())
    const urgent = undecided.filter((i) => i.pwi2YearStatus === "over_2y" || i.pwi2YearStatus === "near_2y")
    items.push({
      key: "pwiLifetime", label: "PWI 수명 연장·종료", pattern: "Extension of the lifetime of the ongoing PWIs / Termination of the PWIs (Designation | Title | Project editors)",
      status: !pwis.length ? "none" : undecided.length ? "missing" : "filled",
      summary: !pwis.length ? "PWI 없음" : undecided.length ? `결정 없음 ${undecided.length}건${urgent.length ? ` (2년 기한 관련 ${urgent.length}건)` : ""}` : `PWI ${pwis.length}건 모두 결정 있음`,
      lines: pwis.map((i) => `${label(i)} — ${i.decisionNote.trim() || "결정 없음"}${i.pwi2YearStatus === "over_2y" ? ` [2년 초과 ${i.twoYearDeadline}]` : i.pwi2YearStatus === "near_2y" ? ` [2년 도래 ${i.twoYearDeadline}]` : ""}`),
      anchor: undecided[0] ? `wi-${undecided[0].id}` : pwis[0] ? `wi-${pwis[0].id}` : "work-item-decisions",
    })

    const decidedProjects = projects.filter((i) => i.decisionNote.trim())
    items.push({
      key: "stage", label: "단계 이행·투표 승인", pattern: "Advance authorization for CD/DIS/FDIS, amendment, title change",
      status: decidedProjects.length ? "filled" : "none",
      summary: decidedProjects.length ? `결정 ${decidedProjects.length}건` : "프로젝트 결정 없음(해당 없으면 그대로)",
      lines: projects.map((i) => `${label(i)} (Stage ${i.stage}) — ${i.decisionNote.trim() || "결정 없음"}`),
      anchor: projects[0] ? `wi-${projects[0].id}` : "work-item-decisions",
    })

    const byItem = getOutputNumbersByWorkItem(meetingId)
    const allocated = Object.entries(byItem).flatMap(([id, nums]) => nums.map((n) => `${n} — ${label(active.find((i) => i.id === id) ?? ({ shortId: id, acronym: "" } as (typeof active)[number]))}`))
    items.push({
      key: "outputs", label: "산출 문서 회람", pattern: "Circulation of documents to request comments (Document | Designation | Title)",
      status: allocated.length || outputs.length ? "auto" : "none",
      summary: allocated.length || outputs.length ? `결과문서 번호 ${allocated.length}건 · 업로드 ${outputs.length}건` : "결과문서 없음",
      lines: [...allocated, ...outputs.filter((c) => !c.workItemId).map((c) => `${c.number ?? "Nxxx"} — ${c.title || c.fileName}`)],
      anchor: "work-item-decisions",
    })

    const noInput = pwis.filter((i) => !inputs.some((c) => c.workItemId === i.id))
    items.push({
      key: "callForContributions", label: "코멘트·기고 요청", pattern: "Request for comments and contributions (Document | Designation | Title)",
      status: noInput.length ? "auto" : "none",
      summary: noInput.length ? `이번 기고가 없던 PWI ${noInput.length}건` : "모든 PWI에 기고 있음",
      lines: noInput.map((i) => `${label(i)} — latest ${i.latestDoc}`),
      anchor: "work-item-decisions",
    })

    const editors = getEditorsSource(normalizeGroupKey(meeting.group))
    const edChanges = field("projectEditors")
    items.push({
      key: "projectEditors", label: "프로젝트 에디터 임명·확인", pattern: "Appointment / Confirmation of project editors (Designation | Name | Title)",
      status: editors.editors.length ? (edChanges ? "filled" : "auto") : "missing",
      summary: editors.editors.length ? `명단 ${editors.editors.length}건${edChanges ? " + 변경 있음" : ""}` : `명단 없음 — 시트의 ${editors.sheetName} 탭을 불러오세요`,
      lines: edChanges ? edChanges.split("\n").filter(Boolean) : [],
      anchor: decisionAnchor("projectEditors"),
    })
  }

  // 그 밖의 문서(신규 제안·리에종 등): 결정 메모가 있어야 결의로 갈 수 있다.
  const otherUndecided = otherInputs.filter((c) => !c.decisionNote.trim())
  items.push({
    key: "otherDocuments", label: "그 밖의 문서 결정(신규 PWI·TR, 리에종 등)", pattern: "Establishment of a new PWI / Development of a new TR / Liaison",
    status: !otherInputs.length ? "none" : otherUndecided.length ? "missing" : "filled",
    summary: !otherInputs.length ? "그 밖의 문서 없음" : otherUndecided.length ? `결정 없음 ${otherUndecided.length}건` : `${otherInputs.length}건 모두 결정 있음`,
    lines: otherInputs.map((c) => `${c.number ?? ""} ${c.title || c.fileName} — ${c.decisionNote.trim() || "결정 없음"}`.trim()),
    anchor: "other-documents",
  })

  const liaison = getLiaisonSource(normalizeGroupKey(meeting.group))
  const lrChanges = field("liaisonReps")
  items.push({
    key: "liaisonReps", label: "리에종 대표 임명·확인", pattern: "Appointment / Confirmation of Liaison Representatives (Name | Liaison to | Topic & Notes)",
    status: liaison.reps.length ? (lrChanges ? "filled" : "auto") : lrChanges ? "filled" : isWG ? "missing" : "none",
    summary: liaison.reps.length ? `명단 ${liaison.reps.length}명${lrChanges ? " + 변경 있음" : ""}` : lrChanges ? "입력됨" : isWG ? `명단 없음 — 시트의 ${liaison.sheetName} 탭을 불러오세요` : "해당 없으면 비워 두기",
    lines: lrChanges ? lrChanges.split("\n").filter(Boolean) : [],
    anchor: decisionAnchor("liaisonReps"),
  })
  items.push(fieldItem("liaisonDocs", "리에종 문서 발송", "Submission of the liaison documents to related SDOs (Document | Title | To)"))
  items.push(fieldItem("infoDocs", "정보용 문서 회람", "Documents for circulation (Document | Title)"))
  items.push(fieldItem("groups", "컨비너·AG·AHG", "Appointment of convenors / Extension or disbandment of AGs and AhGs", !isWG))
  items.push(fieldItem("nextSchedule", "차기 회의 일정·기고 마감", "Schedule of the next meetings / Deadlines for contributions"))
  items.push(fieldItem("appreciation", "감사", "Appreciation (body text only)"))
  items.push(fieldItem("other", "기타 결정", "Other SC actions"))
  return items
}
