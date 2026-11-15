import { MeetingDetail } from "@/components/meeting-workflow/meeting-detail"
import { isLocalPageRequest } from "@/lib/meeting-workflow/page-guard"

export const dynamic = "force-dynamic"
export const metadata = { title: "회의 상세 — 표준 회의 문서 준비 (로컬)" }

export default async function MeetingPage({ params }: { params: Promise<{ meetingId: string }> }) {
  if (!(await isLocalPageRequest())) {
    return <main className="p-8">로컬 전용 화면입니다. 인증이 구현되기 전에는 외부에서 접근할 수 없습니다.</main>
  }
  const { meetingId } = await params
  return <MeetingDetail meetingId={meetingId} />
}
