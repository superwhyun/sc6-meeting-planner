# 회의·문서 관리

앱은 회의, 첨부 파일, 프롬프트, 실행 상태와 결과 파일을 관리한다.
파일 해석, 정보 확인, 안건 배치, 문안 작성, 지정 템플릿의 값 작성, filldoc 호출과 내용 검토는 Hermes가 담당한다.

## 사용

1. `/meetings`에서 회의명을 입력한다. 회의 메모는 선택이다.
2. Calling Notice / Draft Agenda / Final Agenda / Recommendations / Resolutions 중 단계를 선택한다.
3. 자료 파일과 필요하면 이전에 생성한 문서를 첨부한다.
4. 기본 프롬프트를 수정하고 문서 생성을 누른다.
5. Hermes 답변과 생성 문서를 확인한다. 문서는 자동 보관되고 바로 다운로드할 수 있다.
6. 문서에 필요한 내용이 불분명해 Hermes가 질문하면, 같은 화면에 답을 적고 **답변하고 이어서 생성**을 누른다.

단계 순서는 강제하지 않는다. 이전 문서는 선택해서 전달하며, 후속 요청에는 부모 작업 결과가 함께 전달된다.
같은 요청의 중복 클릭은 실행 중에만 합친다. 완료 후 다시 생성하면 새 문서를 보관한다.

## 실행 구조

브라우저 → Next API → SQLite 실행 대기열 → worker → Hermes Runs API → Hermes(filldoc 스킬) → 결과 폴더의 DOCX

- Hermes는 문서 생성 결과를 자연어로 답한다. 모든 문서 단계에서 회의 정보, 자료, 템플릿을 대조하고, 문서에 TBD로 남을 항목을 생성 전에 한꺼번에 물어본다. 답변 뒤에도 확인이 필요한 항목을 검토한다. 미정이라고 답한 값은 템플릿 기본값을 쓰거나 TBD로 표시한다. 후속 작업에는 원래 첨부 파일과 이전 답변이 함께 전달된다.
- DOCX에 TBD가 남으면 앱이 해당 부분을 표시하고 답변을 기다린다. 남은 TBD를 유지하려면 답변에 `남은 TBD는 그대로 두세요.`를 한 줄로 적는다.
- 작업 진행 상태와 추가 질문은 Next.js API에서 AG-UI 이벤트로 브라우저에 전송한다. 연결이 끊겨도 저장된 작업 상태를 다시 표시한다.
- 생성 파일은 결과 폴더에서 자동 수집한다. 내용에 관한 판단·승인 절차는 앱에 없다.
- 파일 크기·형식·경로, DOCX 열림 등 기계적 검사만 수행한다.
- 앱은 회의·문서 관리만 한다. Hermes에는 요청, 회의 정보, 첨부 파일 경로, 템플릿 경로, 결과 폴더 경로만 전달한다. 파일 읽기·해석·렌더링은 Hermes가 filldoc 스킬로 직접 한다.
- 결과 폴더의 DOCX를 등록할 때 링크 처리와 시간표 Date 칸 병합만 앱이 후처리한다.
- 실행 ID 저장, 중복 제출 방지, 취소 및 재시작 후 상태 확인은 유지한다.
- 템플릿 자산은 `template/meeting-workflow/registry.json`에 있다. 각 단계의 템플릿은 고정되어 있으며 다른 템플릿으로 렌더링할 수 없다. Hermes는 지정된 양식의 내용만 채운다.
- 기존 filldoc UI(`/`)와 CLI는 독립적으로 유지한다.

## 실행

Node 22 이상과 빌드된 filldoc CLI(`apps/cli/dist`)가 필요하다.
데이터는 `MEETING_WORKFLOW_DATA_DIR`(기본 `data/meeting-workflow`)에 저장한다.

```bash
# 기존 Hermes Runs API 서버에 연결
export MEETING_WORKFLOW_DATA_DIR=/path/to/private/meeting-data
export MEETING_WORKFLOW_HERMES_BASE_URL=http://127.0.0.1:18642
export MEETING_WORKFLOW_HERMES_API_KEY_FILE=/path/to/app-api-key
pnpm exec next dev -H 127.0.0.1 -p 3417
# 별도 터미널, 같은 환경변수
pnpm exec tsx scripts/meeting-workflow/agent-worker.ts
```

Hermes는 filldoc 스킬과 터미널·파일 도구를 쓸 수 있어야 한다(`filldoc` CLI가 PATH에 있어야 함).
앱에 사용자 인증은 없다. 기존 로컬/명시적 호스트·Origin 제한을 유지한다.

## 기존 데이터

기존 SQLite migration 번호를 유지한다. 기존 회의 정보와 저장 파일, 과거 수동 경로 테이블은 삭제하지 않는다.
새 DB에는 수동 안건 편집·엑셀 import·승인 테이블을 생성하지 않는다.
과거 수동 생성물은 원래 `revisions/`와 기존 DB에 보존되며 새 문서 목록에는 표시하지 않는다.

## 검증

```bash
pnpm test
pnpm lint
pnpm exec tsc --noEmit --incremental false
pnpm build
# 격리된 테스트 데이터로 앱을 띄우고, 같은 DATA_DIR을 테스트에도 전달한다. 실제 worker는 띄우지 않는다.
MEETING_WORKFLOW_DATA_DIR=/tmp/isolated-mw-tests MW_BASE_URL=http://127.0.0.1:3417 pnpm exec playwright test -c playwright.meeting-workflow.config.ts
```

브라우저 테스트는 Hermes API만 대역으로 교체하고, 앱 API·저장소·filldoc CLI는 실제 실행한다.
실제 Hermes 검증: `pnpm exec tsx scripts/meeting-workflow/live-e2e.ts http://127.0.0.1:3417 /tmp/mw-live [stage ...]`.

## 어젠다 템플릿 관리

`template/meeting-workflow/template-agenda-sc6-wg7.docx`를 기준으로 관리한다.
Draft는 원래 filldoc의 어젠다 레이아웃과 아이템별 Latest N-Doc(베이스 문서번호)을 유지한다. 별도 Final 양식에만 베이스 문서번호 바로 다음 Contributions 행을 추가했다.
Draft에는 이번 기고서 행이 없고, Final에는 첨부한 기고서 목록 엑셀에서 이번 기고서의 문서번호와 제목을 Hermes가 찾아 넣는다. 여러 건은 줄바꿈으로 구분한다.
기존 베이스 문서번호는 유지한다. 별도 부록이나 본문 요약을 추가하는 흐름은 없다.
원래 저장소의 파일은 수정하지 않는다. 향후 양식은 이 앱의 작업본에 반영하고, registry.json의 체크섬과 placeholder 목록도 갱신한다.

## 템플릿 교체

문서 작업 화면의 각 단계에서 ‘템플릿 다운로드’로 현재 지정 템플릿(DOCX)을 받아 Word에서 편집한 뒤 ‘템플릿 교체’로 올린다. `{{...}}` 자리표시자는 유지해야 한다.
올린 파일은 .docx 구조와 filldoc extract-doc 결과(자리표시자 1개 이상)를 검사한 뒤 `<DATA_DIR>/templates/<templateId>/<sha256>.docx`에 보관하고 `current.json`으로 현재 교체본을 가리킨다. 저장소의 기본 템플릿과 registry.json은 바꾸지 않는다.
교체본은 모든 회의의 이후 요청부터 적용된다. 기본 템플릿 대비 빠지거나 추가된 자리표시자는 교체 직후 화면에 표시한다. ‘기본 템플릿으로 되돌리기’는 current.json만 지우고 올린 파일은 남긴다.
Hermes에는 요청 시점의 템플릿 파일 경로가 전달된다. 교체본은 내용 주소(sha256) 파일이라 나중에 다시 교체해도 이미 보낸 경로의 파일은 바뀌지 않는다.

## 회의정보·시간표

회의명 외의 조직·작업반·일시·시간대·장소·온라인 링크·담당자·기한·목적은 선택 입력한다. 회의별 문서 생성 모델은 Hermes의 설정된 모델 목록에서 선택하거나 기본값을 쓴다. 선택값은 생성 요청에 model/provider로 전달하며 개인 Hermes 설정은 바꾸지 않는다. 후속 요청에서 모델이 바뀌면 새 Hermes 세션으로 실행하고 이전 요청·답변·산출물을 전달한다.
회의 개요에 시작일이 저장되면 ‘회의 정보 → 시간표·Zoom’에서 시간표 표를 편집할 수 있다. 기본 문서 작업 화면 상단에는 시간표를 표시하지 않는다. 종료일이 있으면 해당 기간의 날짜별 오전 2개·오후 2개 칸을 자동 구성한다. 표에서 시간·안건·Zoom을 직접 편집하고 사용할 세션을 선택한다. 시작일이 없으면 표는 숨긴다.
세션 시간은 수정 가능하며 안건을 여러 개 배정하거나 추가 메모를 남길 수 있다. 시간표 저장 후 다시 열어 변경할 수 있다.
저장 정보는 기존 회의 JSON에 보관한다. 문서 생성 요청은 당시 저장본을 보관하고, 이후 수정한 시간표는 새 요청부터 반영된다.
Hermes가 선택된 세션을 time_plan으로, Zoom 접속 정보를 remote_participation으로 옮긴다. Draft Agenda와 Final Agenda는 회의 날짜처럼 문서 작성에 필요한 값이 빠져 있으면 질문한다. 일반적인 미정 항목은 템플릿 기본값이나 TBD로 채운다. 기존 생성 파일은 자동으로 덮어쓰지 않으며 새로 생성해야 변경분이 문서에 반영된다.

실행 중인 서버의 빌드 폴더에는 다시 빌드하지 않는다. 서버가 .next를 쓰면 `MEETING_WORKFLOW_BUILD_DIR=.next-preview pnpm build`로 검증하고, .next-preview를 쓰면 기본 .next로 빌드하는 식으로 두 폴더를 교대로 사용한다. 검증 서버도 해당 빌드 폴더로 실행한다.

시간표는 가로 날짜·요일 / 세로 오전 1·2, 오후 1·2 구조다. 칸을 선택하면 수정 버튼이 표시되고, 수정 창에서 사용 여부·시간·그룹·안건·메모를 편집한다. 적용 후 시간표 저장으로 보관한다. 취소하면 해당 창의 변경을 버린다.
Draft·Final 모두 Zoom 링크와 접속 정보는 Annex A, 시간표는 Annex B에 들어간다(제목: Draft Time Plan / Time Plan). Annex B 표는 Date | Session | Group | Items이며 시간은 적지 않는다. Session은 AM 1·AM 2·PM 1·PM 2, Group은 세션 수정 창의 그룹(비우면 회의 작업반)이다. 같은 날짜가 연속된 Date 칸은 렌더 후 세로로 병합한다(registry의 mergeColumnHeader).

## 첨부 파일

모든 문서 단계의 드롭 영역에 여러 파일을 한 번에 놓거나 ‘파일 선택’을 사용한다. 업로드한 파일은 현재 단계에서 자동 선택되며, 다른 단계의 선택 목록과 구분된다.
한 번에 최대 20개, 파일당 10MB, 합계 50MB까지 허용한다. 지원 형식은 XLSX, DOCX, PDF, TXT, MD, CSV다. 잘못된 형식이 포함되면 배치를 먼저 거부한다.
Draft Agenda는 `template-agenda-sc6-wg7.docx`, Final Agenda는 `template-final-agenda-sc6-wg7.docx`로 분리한다. Final에만 베이스 문서 다음 Contributions 행이 있다. 두 문서 모두 Annex A(온라인 접속)와 Annex B(시간표)를 같은 형식으로 갖는다.
