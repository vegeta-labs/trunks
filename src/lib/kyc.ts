// PRD C-RED-0 (v0.7.8): which attachments may be KYC documents. Decided by code before any model call; the content
// of such an attachment never goes to any model, only its (redacted) file name and type.
import { findPhrases, normaliseText } from './text.ts'
import type { ImageFacts } from './image-header.ts'
import { taxIdInText, withoutMarks } from './tax-id.ts'

export const INLINE_DEFAULTS = { max_long_side: 400, max_short_side: 150, max_bytes: 51200 }
export interface InlineLimits { max_long_side: number; max_short_side: number; max_bytes: number }

const WORDS = [
  'passport', 'driving', 'licence', 'license', 'utility', 'bank statement', 'proof of address', 'poa', 'id card', 'identity',
  'certificate of incorporation', 'trust deed', 'register of members', 'ubo', 'structure chart',
  // v0.7.8: German, French, Spanish
  'reisepass', 'personalausweis', 'führerschein', 'kontoauszug', 'passeport', "carte d'identité", 'permis de conduire',
  'justificatif de domicile', 'relevé bancaire', 'pasaporte', 'dni', 'documento de identidad', 'permiso de conducir', 'extracto bancario',
]
// Chinese is not written with spaces: these match as substrings, not as whole words (v0.7.8)
const ZH = ['护照', '身份证', '驾驶证', '银行对账单', '住址证明', '营业执照']
const BIRTH = ['date of birth', 'place of birth', 'nationality']
// a passport machine-readable zone line (C-RED-0 ② v0.7.19): `P`, then four characters that are capital letters or `<`
// (document type and issuing state, e.g. `P<GBR`, `P<D<<`, `PMGBR`), and `<<` on the same line; any Unicode line
// break starts a line (CR-only text, NEL, U+2028, U+2029, form feed, vertical tab); leading blanks allowed
const LINE_BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/
const MRZ_START = /^\s*P[A-Z<]{4}/
const hasMrz = (t: string) => t.split(LINE_BREAK).some((line) => MRZ_START.test(line) && line.includes('<<'))
// CJK characters are letters to I-05, so `Passport扫描件` would not be a whole word: in C-RED-0 they separate words (P1)
const CJK = /([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])/gu

const hasWord = (t: string) => {
  const n = normaliseText(t).toLowerCase()
  // file names join words with _ - .: I-05 already treats them as separators
  return findPhrases(n.replace(CJK, ' $1 '), WORDS).length > 0 || ZH.some((w) => n.includes(w))
}

// C-RED-0 ① tax forms (v0.7.34, plan 14 R2): file names only, never the content (subscription agreements mention FATCA, CRS, W-9)
const TAX_FILE_WORDS = [
  'self-certification', 'self certification', 'self-cert', 'self cert', 'selfcert', 'w-8ben', 'w8ben', 'w-8ben-e', 'w8bene', 'w-8imy', 'w8imy',
  'w-8eci', 'w8eci', 'w-8exp', 'w8exp', 'w-9', 'w9', 'fw9', 'fw8ben', 'fw8bene', 'fw8imy', 'fw8eci', 'fw8exp', 'fatca', 'crs', 'tax residency',
  'tax residence', 'selbstauskunft', 'auto-certification', 'autocertification', 'autocertificación', 'autodeclaración',
]
const hasTaxFileWord = (name: string) => findPhrases(normaliseText(name).toLowerCase().replace(CJK, ' $1 '), TAX_FILE_WORDS).length > 0

// C-RED-0 ② «标题行»: a line that, trimmed, starts with the phrase; before it only `Form W-…` (optionally `(Rev. …)`), the
// words below, `-` `–` `/` `:` `&` and white space
// words are I-05 words: any run of characters that are not letters or digits separates them (`Self - Certification`,
// Codex T0 round 1 F3)
// the apostrophe separates too (`Person ' s`, `Person’s`; Codex T0 round 4 F2)
const phraseRe = (p: string) => p.split(/[\s'-]+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(String.raw`[^\p{L}\p{N}]+`)
// a prefix word: `Form W` (its number follows, below), `(Rev. …)` or one of the words; multi-word ones separated like
// I-05 words, `Person(s)` included (Codex T0 round 3 F2)
const W = String.raw`[^\p{L}\p{N}]+`
const PREFIX_TOKEN = new RegExp(String.raw`(?:form${W}w(?=[\p{Pd}\u2212])|\(rev\.[^)\n]*\)|entity|individual|controlling${W}person(?:s|\(s\))?|crs|fatca|aeoi|tax|residence|residency|investor|form|and)(?![\p{L}\p{N}])`, 'iuy')
const FORM_START = /^form/i
const DASH_CHAR = /[\p{Pd}\u2212]/u
const CHUNK = /[\p{L}\p{N}]+/uy
const PREFIX_SEP = /[\p{Pd}\u2212/:&]|\s/u
/**
 * A title line: from the start, the phrase, or one prefix word or separator and try again. Each step moves on, so the
 * check is linear in the line however it is built (Codex T0 round 3 F1: the earlier single regex backtracked
 * exponentially on `Form W-9- Form W-9- …`). After `Form W`, dash-joined pieces are the form number (`W-8BEN-E`,
 * `W-1-1-x`), one piece at a time, so a title right after a dash is still found (`Form W-10-Self-Certification`). The
 * phrase ends a word (`Form W-90` is not `Form W-9`; round 2 F4).
 */
const titleLine = (phrases: readonly string[]) => {
  const phrase = new RegExp(`(?:${phrases.map(phraseRe).join('|')})(?![\\p{L}\\p{N}])`, 'iuy')
  return {
    test(line: string): boolean {
      let formNumber = false // inside `Form W-…`
      for (let i = 0; i <= line.length; ) {
        phrase.lastIndex = i
        if (phrase.test(line)) return true
        if (formNumber && i > 0 && DASH_CHAR.test(line[i - 1]!)) {
          CHUNK.lastIndex = i
          const c = CHUNK.exec(line)
          if (c) {
            i += c[0].length
            continue
          }
        }
        PREFIX_TOKEN.lastIndex = i
        const m = PREFIX_TOKEN.exec(line)
        if (m && m[0].length > 0) {
          formNumber = FORM_START.test(m[0]) && /w$/i.test(m[0])
          i += m[0].length
        } else if (i < line.length && PREFIX_SEP.test(line[i]!)) {
          if (!DASH_CHAR.test(line[i]!)) formNumber = false
          i++
        } else return false
      }
      return false
    },
  }
}
// ⓑ the IRS forms' titles: enough on their own
const IRS_TITLE = titleLine([
  'certificate of foreign status of beneficial owner', 'certificate of status of beneficial owner', "certificate of foreign person's claim",
  'certificate of foreign government or other foreign organization', 'certificate of foreign intermediary',
  'request for taxpayer identification number and certification',
])
// ⓒ needs a second signal
const TAX_TITLE = titleLine([
  'self-certification', 'self certification', 'declaration of tax residence', 'declaration of tax residency', 'form w-8ben', 'form w-8ben-e',
  'form w-8imy', 'form w-8eci', 'form w-8exp', 'form w-9', 'selbstauskunft', 'auto-certification', 'autocertificación',
])
// a tax field line: only blanks and numbering (`1`, `2a`, `(a)`, `1.`) before the label; then, after optional blanks, a
// colon, a tab or the end of the line
// (a number never splits into two, at most four numbering tokens: the regex stays linear on any line; fresh review B1)
// roman numerals too (`(ii)`, `iv)`, `(xiii)`, `XX.`; a run of up to eight of i v x l c, up to lxxxviii and beyond any form number in use; Codex T0 round 1 F4, round 7 F1)
const NUMBERING = String.raw`(?:\(?\d{1,3}(?!\d)[a-z]?[.)]?|\(?[ivxlc]{1,8}[.)]|\([a-z]{1,4}\)|[a-z][.)])`
const FIELD_LINE = new RegExp(String.raw`^\s*(?:${NUMBERING}\s*){0,4}(?:${[
  'country of tax residence', 'country of residence for tax purposes', 'jurisdiction of tax residence', 'tax residence', 'tax residency',
  'entity classification', 'entity type', 'fatca status', 'crs status', 'tin', 'taxpayer identification number',
].map(phraseRe).join('|')})[ ]*(?::|\t|$)`, 'iu')
// whole lines (no cut: a long run of allowed prefix characters is still a title line, Codex T0 round 2 F2); combining
// marks removed before comparing (I-05, round 2 F1). Both regexes stay linear: see the hostile-input timing tests
// CJK characters separate English words (C-RED-0 v0.7.11), like white space: `Self-Certification税务居民声明`,
// `个人税务声明 Self-Certification`, `TIN纳税人识别号` (round 3 F3; oracle reading R-T0-23)
const lines = (t: string) => withoutMarks(t).replace(CJK, ' ').split(LINE_BREAK).map((l) => l.trim())

/** C-RED-0 ② ⓑ / ⓒ in one attachment's own text: the clause that holds, or null. */
export function taxFormContent(text: string): 'irs_title' | 'tax_title' | null {
  const n = normaliseText(text)
  const ls = lines(n)
  if (ls.some((l) => IRS_TITLE.test(l))) return 'irs_title'
  if (!ls.some((l) => TAX_TITLE.test(l))) return null
  const birth = findPhrases(n.toLowerCase().replace(CJK, ' $1 '), BIRTH).length > 0
  return birth || lines(n).some((l) => FIELD_LINE.test(l)) ? 'tax_title' : null
}

export interface KycInput {
  filename: string
  kind: string // pdf | txt | csv | eml | docx | xml | image | other
  parseStatus: string // parsed | not_parsed | over_limit | failed | timeout | blocked | pending
  text: string
  scanStatus?: string
  inline?: { eligible: boolean; contentId: string | null; disposition: string | null; htmlReferenced: boolean } | null
  imageFacts?: ImageFacts | null
  inlineLimits?: InlineLimits
  facts: { pagesWithoutText?: number; encrypted?: boolean; tooDeep?: boolean; signalTexts?: string[]; nested?: Array<{ filename: string; kind: string; offset?: number; result: { status: string; text: string; facts: KycInput['facts'] } }> } | null
}

/** Only the narrow image exception skips the usual not-parsed check (B.1–6). */
export function inlineSignature(a: KycInput): boolean {
  const f = a.imageFacts, l = a.inlineLimits ?? INLINE_DEFAULTS
  return a.kind === 'image' && !hasWord(a.filename) && a.scanStatus === 'clean' &&
    a.parseStatus === 'not_parsed' && a.inline?.eligible === true && a.inline.htmlReferenced && !!a.inline.contentId &&
    (a.inline.disposition === null || a.inline.disposition === 'inline') && f?.code === 'ok' && f.format !== null &&
    f.width > 0 && f.height > 0 && Math.max(f.width, f.height) <= l.max_long_side &&
    Math.min(f.width, f.height) <= l.max_short_side && f.bytes <= l.max_bytes
}

/**
 * C-RED-0 (v0.7.34): «other evidence» (identity documents and every check that could not be completed, plus ⓓ the
 * tax-ID rule) and «tax-form evidence» (① tax file-name words, ② ⓑ ⓒ) are judged separately: an attachment may have
 * both, and then it counts as a possible identity document (plan 14 R2).
 */
export interface KycVerdict {
  reason: string | null // why it may be KYC; 'tax_form' when tax-form evidence is the only reason; null = may go to a model
  taxForm: boolean
}

/** The reason an attachment may be KYC (C-RED-0 ① to ⑤), or null when it may go to a model. */
export const kycReason = (a: KycInput): string | null => kycVerdict(a).reason

export function kycVerdict(a: KycInput): KycVerdict {
  const other = otherReason(a)
  const taxForm = taxFormReason(a) !== null
  return { reason: other ?? (taxForm ? TAX_FORM : null), taxForm }
}

export const TAX_FORM = 'tax_form'
/** The note given to the model in place of a withheld attachment's content (C-RED-0, C-CLS-4 v0.7.34). */
export const withheldNote = (reason: string) => (reason === TAX_FORM ? '[content withheld: possible tax form]' : '[content withheld: possible KYC document]')

/** A node's own text: the parser puts an attached message's attachments' text into its text, at their offsets; ② ⓑ ⓒ and
 * ⓓ judge each node on its own (Codex T0 round 1 F5; the evaluation export splits the same way). */
export function ownText(text: string, facts: KycInput['facts']): string {
  let out = text
  for (const n of [...(facts?.nested ?? [])].sort((x, y) => (y.offset ?? -1) - (x.offset ?? -1))) {
    const at = n.offset ?? -1
    if (at >= 0 && out.slice(at, at + n.result.text.length) === n.result.text) out = out.slice(0, at) + out.slice(at + n.result.text.length)
  }
  return out
}

function taxFormReason(a: KycInput): string | null {
  if (hasTaxFileWord(a.filename)) return 'tax_file_name'
  // content only when there is text to read (② is about the attachment's own text)
  const c = a.kind === 'image' || a.parseStatus !== 'parsed' ? null : taxFormContent(ownText(a.text, a.facts))
  if (c) return c
  for (const n of a.facts?.nested ?? []) {
    const r = taxFormReason({ filename: n.filename, kind: n.kind, parseStatus: n.result.status, text: n.result.text, facts: n.result.facts })
    if (r) return `nested:${r}`
  }
  return null
}

function otherReason(a: KycInput): string | null {
  if (hasWord(a.filename)) return 'file_name'
  if (a.kind === 'image') return inlineSignature(a) ? null : 'image'
  // ⑤ a check that could not be completed: anything not parsed, encrypted, nested too deep
  if (a.parseStatus !== 'parsed') return `not_checked:${a.parseStatus}`
  if (a.facts?.encrypted) return 'not_checked:encrypted'
  if (a.facts?.tooDeep) return 'not_checked:too_deep'
  if (a.kind === 'pdf' && (a.facts?.pagesWithoutText ?? 0) > 0) return 'pdf_without_text_layer'
  // an attached message's header values and comments are its text too, judged together with its body: two birth
  // details may be split between them (C-RED-0 ②, Codex E2 re-run F2, round 2 F11)
  const all = [a.text, ...(a.facts?.signalTexts ?? [])].join('\n')
  if (contentReason(all)) return contentReason(a.text) ? contentReason(a.text) : `header:${contentReason(all)}`
  // ⓓ the tax-ID rule in this attachment's own text (v0.7.34): not tax-form evidence, no rule label
  if (taxIdInText(normaliseText(ownText(a.text, a.facts)))) return 'tax_id'
  for (const n of a.facts?.nested ?? []) {
    const r = otherReason({ filename: n.filename, kind: n.kind, parseStatus: n.result.status, text: n.result.text, facts: n.result.facts })
    if (r) return `nested:${r}`
  }
  // the whole attachment tree is one attachment's text: two birth details may sit at two levels (C-RED-0 ②, Codex E2 round 3 F14)
  const tree = contentReason(treeText(a.text, a.facts))
  return tree ? `tree:${tree}` : null
}

const treeText = (text: string, facts: KycInput['facts']): string =>
  [text, ...(facts?.signalTexts ?? []), ...(facts?.nested ?? []).map((n) => treeText(n.result.text, n.result.facts))].join('\n')

function contentReason(text: string): string | null {
  if (hasMrz(normaliseText(text))) return 'mrz'
  if (hasWord(text)) return 'content_word'
  // CJK characters separate English words here too (P1, Codex X3)
  const n = normaliseText(text).toLowerCase().replace(CJK, ' $1 ')
  if (BIRTH.filter((p) => findPhrases(n, [p]).length > 0).length >= 2) return 'birth_details'
  return null
}
