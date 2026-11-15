import { headers } from "next/headers"

import { hostAllowed } from "./http.ts"

/** 서버 컴포넌트용 로컬 전용 검사 (API guard와 같은 기준). */
export async function isLocalPageRequest(): Promise<boolean> {
  const h = await headers()
  return hostAllowed(h.get("host"))
}
