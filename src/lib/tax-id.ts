// PRD C-RED-1 tax IDs (v0.7.34, plan 14 R1). ⓐ shapes that are replaced by `[ID_n]` wherever they appear; ⓑ a
// keyword followed within 120 characters by any digit: the e-mail goes to no model at all. Input is I-04 normalised.

// «横线»: ASCII `-`, any Unicode Pd dash (en dash, em dash …), U+2212 minus
const DASH = String.raw`[\p{Pd}\u2212]`
// a letter or digit for the boundaries; CJK characters count as separators, as in C-RED-0 (v0.7.11): `TIN号码123456789`,
// `号码123-45-6789` (PRD v0.7.38, Codex T0 round 3 F3)
const CJK_CHARS = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}`
const WORD = String.raw`(?:(?![${CJK_CHARS}])[\p{L}\p{N}])`
const LETTER = String.raw`(?:(?![${CJK_CHARS}])\p{L})`
// ⓐ① 3-2-4 digits, one dash between groups, one optional space on each side of a dash; nothing before or after that
// is a letter, a digit or a dash (US SSN / ITIN / ATIN; number ranges are not checked)
const US_324 = new RegExp(String.raw`(?<!${WORD}|${DASH})\p{Nd}{3} ?${DASH} ?\p{Nd}{2} ?${DASH} ?\p{Nd}{4}(?!${WORD}|${DASH})`, 'gu')
// ⓐ② UTR + K: 10 digits (one optional space after the 5th), an optional space, `K` or `k`
// digits are any Unicode decimal digits, as in ⓑ (fresh review m2)
const UTR_K = new RegExp(String.raw`(?<!${WORD})\p{Nd}{5} ?\p{Nd}{5} ?[Kk](?!${WORD})`, 'gu')

/** C-RED-1 ⓐ: the tax-ID shapes, as [start, end) ranges of the normalised text. */
export function taxIdShapes(t: string): Array<{ start: number; end: number }> {
  return [US_324, UTR_K].flatMap((re) => [...t.matchAll(re)].map((m) => ({ start: m.index, end: m.index + m[0].length })))
}

// ⓑ keywords = root + optional suffix (one optional space or hyphen before it); root and suffix may take a plural `s`
// or `(s)`; at one position the longest spelling counts
const A = [
  'utr', 'unique taxpayer reference', 'taxpayer reference', 'tax reference', 'tax ref', 'tax id', 'taxid', 'tax identification',
  'taxpayer identification', 'tax identifying', 'ftin', 'tfn', 'ssn', 'itin', 'atin', 'ppsn', 'bsn', 'nric', 'hkid', 'idnr', 'steuer-id',
  'steuer-idnr', 'steuernummer', 'steueridentifikationsnummer', 'identifikationsnummer', 'steuerliche identifikationsnummer',
  'burgerservicenummer', 'numéro fiscal', 'numero fiscal', 'número fiscal', 'codice fiscale',
]
// suffix required
const B = ['tax', 'tax file', 'social security', 'soc sec', 'social insurance', 'permanent account', 'employer identification', 'pps']
// abbreviations that are ordinary words in lower case: all capitals count; otherwise only with a suffix or a colon
const C = ['TIN', 'EIN', 'SIN', 'PAN', 'NIF', 'NIE', 'AHV', 'AVS']

const PLURAL = String.raw`(?:s|\(s\))?`
// before the suffix: nothing, or any run of characters that are not letters or digits, as between the words of a root
// (`Social Security  Number`, a tab or a line break from a PDF or a table; PRD v0.7.36, fresh review M1)
// the plural of an abbreviation comes before its dot (`Nos.`, `nrs.`) or after it (`No.(s)`); Codex T0 round 5 F1
const SUFFIX_WORDS = String.raw`(?:number${PLURAL}|(?:nr|no)(?:\.${PLURAL}|${PLURAL}\.?)|#${PLURAL})`
const SUFFIX = String.raw`(?:[^\p{L}\p{N}]*${SUFFIX_WORDS})`
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// words of a root are I-05 words: any run of characters that are not letters or digits separates them (`Tax-ID`,
// `tax\nid`, `steuer id`); oracle reading R-T0-03
const rootRe = (r: string) => r.split(/[\s-]+/).map(esc).join(String.raw`[^\p{L}\p{N}]+`)
const AFTER = String.raw`(?!${LETTER})` // a keyword may run straight into a digit (`UTR1234567890`), not into a letter
// sticky: tried at one position only
const sticky = (src: string, flags: string) => new RegExp(src, `${flags}y`)
const GROUP_A = A.map((r) => sticky(`${rootRe(r)}${PLURAL}${SUFFIX}?${AFTER}`, 'iu'))
const GROUP_B = B.map((r) => sticky(`${rootRe(r)}${PLURAL}${SUFFIX}${AFTER}`, 'iu'))
// all capitals (the abbreviation; the plural s and the suffix in any case)
// the boundary applies to what is consumed: `TIN not` is `TIN`, not `TIN no` (Codex T0 round 1 F7)
const GROUP_C_UPPER = C.map((r) => sticky(`${r}(?:[sS]|\\([sS]\\))?(?:${SUFFIX})?${AFTER}`, 'u'))
// any case: only with a suffix, or a colon after optional blanks (the colon is not part of the keyword)
const GROUP_C_OTHER = C.map((r) => sticky(`${rootRe(r)}${PLURAL}(?:${SUFFIX}${AFTER}|(?=[ \\t]*:))`, 'iu'))
const ALL = [...GROUP_A, ...GROUP_B, ...GROUP_C_UPPER, ...GROUP_C_OTHER]
// where a keyword may start: a root's first word, not preceded by a letter or digit (a quick scan before the exact tries)
// zero width: a candidate that fails never consumes the start of another (`Steuer-Identifikationsnummer` begins with
// `Steuer-Id`; Codex T0 round 4 F1)
const STARTS = new RegExp(String.raw`(?<!${WORD})(?=${[...A, ...B, ...C].map(rootRe).join('|')})`, 'giu')
const DIGIT = /\p{Nd}/u
export const WINDOW = 120
// «120 个字符» counts characters (code points), not UTF-16 units: an emoji is one character (fresh review m1)
const chars = (t: string, from: number, n: number) => Array.from(t.slice(from, from + 2 * n)).slice(0, n).join('')

export interface TaxIdHit {
  keyword: string
  start: number
  end: number
}

/** Every keyword (longest spelling at each position) whose next 120 characters hold a digit. */
/** I-05: combining marks (Unicode M) removed before words are compared. */
export const withoutMarks = (t: string) => t.replace(/\p{M}/gu, '')

export function taxIdKeywordHits(segment: string): TaxIdHit[] {
  // a line break counts as one character, CRLF included; combining marks are part of the letter before them and are
  // removed before comparing (I-05), so the 120 characters are counted without them (Codex T0 round 2 F1)
  const t = withoutMarks(segment.replace(/\r\n/g, '\n'))
  const out: TaxIdHit[] = []
  const starts = new Set([...t.matchAll(STARTS)].map((m) => m.index))
  for (const at of starts) {
    let end = -1
    for (const re of ALL) {
      re.lastIndex = at
      const m = re.exec(t)
      if (m && at + m[0].length > end) end = at + m[0].length
    }
    if (end > at && DIGIT.test(chars(t, end, WINDOW))) out.push({ keyword: t.slice(at, end), start: at, end })
  }
  return out
}

/** C-RED-1 ⓑ: any of the segments (each judged on its own) has a keyword followed within 120 characters by a digit. */
export const taxIdStop = (segments: readonly string[]): boolean => segments.some((s) => taxIdKeywordHits(s).length > 0)
/** C-RED-0 ⓓ: the tax-ID rule hits in one attachment's own text (shape or keyword). */
export const taxIdInText = (t: string): boolean => taxIdShapes(t).length > 0 || taxIdKeywordHits(t).length > 0
