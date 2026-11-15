import type { Contribution } from "./contributions.ts"
import type { EditorsSource, LiaisonSource } from "./liaison-reps.ts"
import { meetingGroupType, type Meeting, type MeetingDecisionKey } from "./schemas.ts"
import type { MeetingWorkItemView } from "./work-items.ts"

/**
 * 결의 체크리스트: SC 6 결의 종류마다 이번 회의에서 준비된 것과 빠진 것을 계산한다.
 * Meeting Minutes 탭을 구성하는 기준이자, Hermes에 넘겨 모든 항목을 결의/권고로 다루게 하는 입력 구조다.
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
  step: number
  label: string
  pattern: string
  status: ChecklistStatus
  summary: string
  lines: string[]
  /** 입력 위치(화면 이동용 anchor id) */
  anchor: string
}

export type ResolutionChecklistInput = {
  meeting: Pick<Meeting, "group" | "groupType" | "meetingDecisions" | "agendaItems">
  items?: MeetingWorkItemView[]
  inputs?: Contribution[]
  outputs?: Contribution[]
  outputNumbersByWorkItem?: Record<string, string[]>
  editors?: EditorsSource
  liaison?: LiaisonSource
}

export const CHECKLIST_STATUS_LABELS: Record<ChecklistStatus, string> = {
  missing: "결정 필요",
  filled: "입력됨",
  auto: "자동 준비됨",
  none: "해당 없음",
}

export function isLiaisonRelated(text: string): boolean {
  return /\b(liaison|ls\b|sdo|itu-t|ietf|ieee|3gpp|etsc|jtc\s*\d|sc\s*\d+|wg\s*\d+)\b|리에종/i.test(text)
}

export function computeResolutionChecklist(data: ResolutionChecklistInput): ChecklistItem[] {
  const { meeting } = data
  const isWG = meetingGroupType(meeting) === "WG"
  const d = meeting.meetingDecisions ?? {}
  const field = (key: MeetingDecisionKey) => (d[key] ?? "").trim()
  const active = (data.items ?? []).filter((i) => i.category !== "excluded")
  const inputs = data.inputs ?? []
  const outputs = data.outputs ?? []
  const byItem = data.outputNumbersByWorkItem ?? {}
  const otherInputs = inputs.filter((c) => !c.workItemId)
  const otherOutputs = outputs.filter((c) => !c.workItemId)
  const label = (i: MeetingWorkItemView) => `${i.shortId}${i.acronym ? ` (${i.acronym})` : ""}`
  const pwis = active.filter((i) => i.category === "pwi")
  const projects = active.filter((i) => i.category !== "pwi")
  const items: ChecklistItem[] = []
  let step = 1

  if (isWG) {
    // 1. Interim Meeting
    const interim = field("nextInterim")
    items.push({
      key: "nextInterim",
      step: step++,
      label: "Interim Meeting",
      pattern: "Working Group interim meeting (Venue | Date | Topics)",
      status: interim ? "filled" : "missing",
      summary: interim
        ? interim.split("\n")[0].slice(0, 120)
        : "장소·날짜를 입력하고 다룰 주제를 확인하세요",
      lines: [
        ...(interim ? interim.split("\n").filter(Boolean) : []),
        ...(active.length ? [`다룰 주제(진행 중 프로젝트·PWI): ${active.map(label).join(", ")}`] : []),
      ],
      anchor: "checklist-nextInterim",
    })

    // 2. PWI 수명 연장 / 종료
    const undecided = pwis.filter((i) => !i.decisionNote.trim())
    const urgent = undecided.filter((i) => i.pwi2YearStatus === "over_2y" || i.pwi2YearStatus === "near_2y")
    items.push({
      key: "pwiLifetime",
      step: step++,
      label: "PWI 수명 연장 / 종료",
      pattern: "Extension of the lifetime of the ongoing PWIs / Termination of the PWIs (Designation | Title | Project editors)",
      status: !pwis.length ? "none" : undecided.length ? "missing" : "filled",
      summary: !pwis.length
        ? "진행 중인 PWI 없음"
        : undecided.length
          ? `결정 필요 ${undecided.length}건${urgent.length ? ` (2년 기한 초과·도래 ${urgent.length}건)` : ""}`
          : `PWI ${pwis.length}건 모두 결정됨`,
      lines: pwis.map(
        (i) =>
          `${label(i)} — ${i.decisionNote.trim() || "결정 없음"}${
            i.pwi2YearStatus === "over_2y"
              ? ` [2년 초과 ${i.twoYearDeadline}]`
              : i.pwi2YearStatus === "near_2y"
                ? ` [2년 도래 ${i.twoYearDeadline}]`
                : i.twoYearDeadline && i.twoYearDeadline !== "-"
                  ? ` [기한 ${i.twoYearDeadline}]`
                  : ""
          }`,
      ),
      anchor: "checklist-pwiLifetime",
    })

    // 3. 단계 이행 (CD/DIS/FDIS 등)
    const decidedProjects = projects.filter((i) => i.decisionNote.trim())
    items.push({
      key: "stage",
      step: step++,
      label: "단계 이행 (CD/DIS/FDIS 등)",
      pattern: "Stage progression / ballots — Advance authorization for CD/DIS/FDIS, amendment, title change",
      status: decidedProjects.length ? "filled" : "none",
      summary: !projects.length
        ? "Active 프로젝트 없음"
        : decidedProjects.length
          ? `결정 입력 ${decidedProjects.length}/${projects.length}건`
          : `Active 프로젝트 ${projects.length}건 (단계 이행 결정 시 입력)`,
      lines: projects.map((i) => `${label(i)} (Stage ${i.stage}) — ${i.decisionNote.trim() || "변동 없음"}`),
      anchor: "checklist-stage",
    })
  }

  // 4. 신규 PWI / TR (및 그 밖의 기고서 결정)
  const otherUndecided = otherInputs.filter((c) => !c.decisionNote.trim())
  items.push({
    key: "newWork",
    step: step++,
    label: isWG ? "신규 PWI / TR (그 밖의 기고서)" : "기고서별 검토·결정",
    pattern: "Establishment of a new PWI / Development of a new TR (Document | Designation | Title | Project editors)",
    status: !otherInputs.length ? "none" : otherUndecided.length ? "missing" : "filled",
    summary: !otherInputs.length
      ? "그 밖의 입력 기고서 없음"
      : otherUndecided.length
        ? `결정 필요 ${otherUndecided.length}/${otherInputs.length}건`
        : `${otherInputs.length}건 모두 결정 입력됨`,
    lines: otherInputs.map(
      (c) => `${c.number ?? "Nxxx"} ${c.title || c.fileName} — ${c.decisionNote.trim() || "결정 없음"}`.trim(),
    ),
    anchor: "checklist-newWork",
  })

  // 5. 산출 문서 회람 (Output N-Doc)
  const allocated = Object.entries(byItem).flatMap(([id, nums]) => {
    const wi = active.find((i) => i.id === id)
    const wiLabel = wi ? `${label(wi)} "${wi.shortTitle}"` : id
    return nums.map((n) => `${n} — ${wiLabel}`)
  })
  const otherOutLines = otherOutputs.map((c) => `${c.number ?? "Nxxx"} — ${c.title || c.fileName}`)
  const totalAllocated = allocated.length + otherOutputs.length
  items.push({
    key: "outputs",
    step: step++,
    label: "산출 문서 회람",
    pattern: "Circulation of documents to request comments (Document | Designation | Title)",
    status: outputs.length > 0 ? "filled" : totalAllocated > 0 ? "auto" : "none",
    summary:
      totalAllocated || outputs.length
        ? `배정 번호 ${totalAllocated}건 · 파일 업로드 ${outputs.length}건`
        : "배정되거나 업로드된 산출 문서 없음",
    lines: [...allocated, ...otherOutLines],
    anchor: "checklist-outputs",
  })

  if (isWG) {
    // 6. 코멘트·기고 요청 (이번에 기고가 없던 PWI)
    const noInput = pwis.filter(
      (i) => !inputs.some((c) => c.workItemId === i.id) && !/종료|terminat/i.test(i.decisionNote),
    )
    items.push({
      key: "callForContributions",
      step: step++,
      label: "코멘트·기고 요청",
      pattern: "Request for comments and contributions (Document | Designation | Title)",
      status: noInput.length ? "auto" : "none",
      summary: noInput.length ? `이번에 기고가 없던 PWI ${noInput.length}건 (자동 집계)` : "해당 PWI 없음",
      lines: noInput.map((i) => `${label(i)} "${i.shortTitle}" — Latest: ${i.latestDoc}`),
      anchor: "checklist-callForContributions",
    })
  }

  // 7. 정보용 회람
  const infoDocs = field("infoDocs")
  items.push({
    key: "infoDocs",
    step: step++,
    label: "정보용 회람",
    pattern: "Documents for circulation for information (Document | Title)",
    status: infoDocs ? "filled" : "none",
    summary: infoDocs ? infoDocs.split("\n")[0].slice(0, 120) : "승인된 안건 등 정보용 회람 문서가 있으면 입력",
    lines: infoDocs ? infoDocs.split("\n").filter(Boolean) : [],
    anchor: "checklist-infoDocs",
  })

  if (isWG) {
    // 8. 에디터 임명·확인
    const editorsList = data.editors?.editors ?? []
    const edSheet = data.editors?.sheetName ?? "Project Editors"
    const edChanges = field("projectEditors")
    items.push({
      key: "projectEditors",
      step: step++,
      label: "에디터 임명·확인",
      pattern: "Appointment / Confirmation of project editors (Project Editor | Designation | Abbreviated Title)",
      status: editorsList.length ? (edChanges ? "filled" : "auto") : edChanges ? "filled" : "missing",
      summary: editorsList.length
        ? `시트 명단 ${editorsList.length}건${edChanges ? " + 변경 사항 입력됨" : " (변경 없으면 그대로 확인)"}`
        : edChanges
          ? "변경 사항 입력됨 (시트 명단 미동기화)"
          : `명단 없음 — Work Items에서 ${edSheet} 탭을 동기화하세요`,
      lines: edChanges ? edChanges.split("\n").filter(Boolean) : [],
      anchor: "checklist-projectEditors",
    })
  }

  // 9. 리에종 대표
  const liaisonList = data.liaison?.reps ?? []
  const liaisonSheet = data.liaison?.sheetName ?? "Liaison Reps"
  const lrChanges = field("liaisonReps")
  items.push({
    key: "liaisonReps",
    step: step++,
    label: "리에종 대표",
    pattern: "Appointment / Confirmation of Liaison Representatives (Name | Liaison to | Topic & Notes)",
    status: liaisonList.length ? (lrChanges ? "filled" : "auto") : lrChanges ? "filled" : isWG ? "missing" : "none",
    summary: liaisonList.length
      ? `시트 명단 ${liaisonList.length}명${lrChanges ? " + 변경 사항 입력됨" : " (변경 없으면 그대로 확인)"}`
      : lrChanges
        ? "변경 사항 입력됨"
        : isWG
          ? `명단 없음 — Work Items에서 ${liaisonSheet} 탭을 동기화하세요`
          : "해당 없으면 비워 두기",
    lines: lrChanges ? lrChanges.split("\n").filter(Boolean) : [],
    anchor: "checklist-liaisonReps",
  })

  // 10. 리에종 문서 발송
  const liaisonDocs = field("liaisonDocs")
  const liaisonCandidates = [
    ...otherInputs.filter((c) => isLiaisonRelated(`${c.title} ${c.fileName} ${c.decisionNote}`)),
    ...otherOutputs.filter((c) => isLiaisonRelated(`${c.title} ${c.fileName}`)),
  ]
  items.push({
    key: "liaisonDocs",
    step: step++,
    label: "리에종 문서 발송",
    pattern: "Submission of the liaison documents to related SDOs (Document | Title | To)",
    status: liaisonDocs ? "filled" : "none",
    summary: liaisonDocs
      ? liaisonDocs.split("\n")[0].slice(0, 120)
      : liaisonCandidates.length
        ? `리에종 관련 문서 ${liaisonCandidates.length}건 있음 — 발송할 문서와 받는 곳(To) 입력`
        : "발송할 리에종 문서가 있으면 받는 곳(To) 입력",
    lines: liaisonDocs
      ? liaisonDocs.split("\n").filter(Boolean)
      : liaisonCandidates.map((c) => `후보: ${c.number ?? "Nxxx"} ${c.title || c.fileName}`),
    anchor: "checklist-liaisonDocs",
  })

  // 11. 컨비너·AG·AHG / 차기 일정 / 감사
  const groups = field("groups")
  const nextSchedule = field("nextSchedule")
  const appreciation = field("appreciation")
  const other = field("other")
  const filledAdmin = [
    groups ? `컨비너·AG·AHG: ${groups.split("\n")[0]}` : "",
    nextSchedule ? `차기 일정: ${nextSchedule.split("\n")[0]}` : "",
    appreciation ? `감사: ${appreciation.split("\n")[0]}` : "",
    other ? `기타: ${other.split("\n")[0]}` : "",
  ].filter(Boolean)
  items.push({
    key: "adminAndClosing",
    step: step++,
    label: "컨비너·AG·AHG / 차기 일정 / 감사",
    pattern: "Appointment of convenors / AGs & AhGs / Schedule of next meetings / Appreciation",
    status: !isWG && !groups ? "missing" : filledAdmin.length > 0 ? "filled" : "none",
    summary:
      !isWG && !groups
        ? "AG·AHG 존속·연장·해산·ToR·컨비너 결정 입력 필요"
        : filledAdmin.length > 0
          ? `${filledAdmin.length}개 항목 입력됨 (${filledAdmin.join(" · ").slice(0, 100)})`
          : "컨비너 임기, 차기 일정, 호스트 감사 등 해당 항목 입력",
    lines: filledAdmin,
    anchor: "checklist-adminAndClosing",
  })

  return items
}
