export const INPUT_EXTS = ["xlsx", "docx", "pdf", "txt", "md", "csv"] as const
export type InputExt = (typeof INPUT_EXTS)[number]
export const MAX_INPUT_BYTES = 10 * 1024 * 1024
/** Input Contribution 탭의 기고서 파일(그림이 많은 문서) 한도 */
export const MAX_CONTRIBUTION_BYTES = 50 * 1024 * 1024
export const MAX_UPLOAD_FILES = 20
export const MAX_UPLOAD_TOTAL_BYTES = 50 * 1024 * 1024
