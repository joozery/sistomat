export interface JobHierarchy {
  level1: string
  level2: string | null
  level3: string | null
}

export function parseJobHierarchy(code: string): JobHierarchy {
  const normalized = code.trim().toUpperCase()
  const match = normalized.match(/^([A-Z]+-\d{3,4})(?:-(\d{3}))?(?:-(\d{2,3}))?$/)
  if (!match) return { level1: normalized, level2: null, level3: null }
  return {
    level1: match[1],
    level2: match[2] ? `${match[1]}-${match[2]}` : null,
    level3: match[3] ? normalized : null,
  }
}

/** Only level3 is a work order; keep legacy flat codes as work orders. */
export function isWorkOrderCode(code: string): boolean {
  const normalized = code.trim()
  if (!normalized) return false
  if (!/^([A-Z]+-\d{3,4})(?:-\d{3})?(?:-\d{2,3})?$/i.test(normalized)) return true
  return Boolean(parseJobHierarchy(normalized).level3)
}
