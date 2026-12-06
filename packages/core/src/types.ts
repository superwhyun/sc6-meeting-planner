export type DocumentBytes = Uint8Array

export type Placeholder = {
  key: string
  description?: string
  isLoop?: boolean
  fields?: string[]
  /** 루프 안 필드의 {{field:description}} 설명(설명이 있는 필드만) */
  fieldDescriptions?: Record<string, string>
}

export type TemplateInspection =
  | { ok: true; placeholders: Placeholder[]; warnings?: string[] }
  | { ok: false; error: string; validations: string[]; warnings?: string[] }

export type RenderDataValidation = {
  missing: Placeholder[]
  warnings: string[]
}
