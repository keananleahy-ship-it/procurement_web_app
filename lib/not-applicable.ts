// Champions often type "N/A" into a free-text attribute instead of using the
// not-applicable control. Treat those spellings as that intent rather than as
// a literal value (which, for viscosity, is also an invalid grade).
const NOT_APPLICABLE_TEXT = /^(n\s*\/?\s*a|not\s+applicable|none)$/i

export function isNotApplicableText(value: string | null | undefined): boolean {
  return !!value && NOT_APPLICABLE_TEXT.test(value.trim())
}
