import { MeetingsList } from "@/components/meeting-workflow/meetings-list"
import { isLocalPageRequest } from "@/lib/meeting-workflow/page-guard"

export const dynamic = "force-dynamic"
export const metadata = { title: "표준 회의 문서 준비 (로컬)" }

export default async function MeetingsPage() {
  if (!(await isLocalPageRequest())) {
    return <main className="p-8">로컬 전용 화면입니다. 인증이 구현되기 전에는 외부에서 접근할 수 없습니다.</main>
  }
  return <MeetingsList />
}
