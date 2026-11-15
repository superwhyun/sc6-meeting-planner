import { NextResponse } from "next/server"

import { route } from "@/lib/meeting-workflow/http"
import { listStageTemplates, parseGroupType, type StageTemplate } from "@/lib/meeting-workflow/stage-templates"

/** ?type=WG|AG|AHG (없으면 WG) */
const typeParam = (req: Request) => parseGroupType(new URL(req.url).searchParams.get("type") || "WG")

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const view = ({ absPath: _a, ...t }: StageTemplate) => t

/** 그룹 종류(?type=WG|AG|AHG)별 단계 템플릿 목록. */
export const GET = route((req) => NextResponse.json({ templates: listStageTemplates(typeParam(req)).map(view) }))
