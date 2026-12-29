import { describe, expect, it } from 'vitest'
import { Redactor } from './redact.ts'
import { taxIdKeywordHits, taxIdShapes, taxIdStop } from './tax-id.ts'
import { normaliseText } from './text.ts'

const stops = (s: string) => taxIdStop([normaliseText(s)])
const red = (s: string) => new Redactor({ contactNames: [] }).redact(normaliseText(s)).text

describe('C-RED-1 tax IDs (v0.7.34, plan 14 R1)', () => {
  it('TC-RED-14 ⓐ shapes → [ID_n]; look-alikes are not replaced by this rule', () => {
    for (const s of ['123-45-6789', '123–45–6789', '123 - 45 - 6789', '123−45−6789', '900-70-1234', '000-00-0000', '1234567890K', '12345 67890 K', '1234567890k']) {
      expect(red(`ref ${s} end`), s).toBe('ref [ID_1] end')
    }
    for (const s of ['2026-12-21', '0123-45-6789', '123-45-67890', '-123-45-6789', '123-45-6789-', '12345678901K', '1234567890KB', 'A1234567890K']) expect(taxIdShapes(normaliseText(s)), s).toEqual([])
    // a sort code is still a sort code
    expect(red('12-34-56')).toBe('[SORTCODE_1]')
    // the same value gets the same placeholder everywhere in the message
    const r = new Redactor({ contactNames: [] }).redactAll(['Details for 123-45-6789', 'see 123-45-6789'])
    expect(r.map((x) => x.text)).toEqual(['Details for [ID_1]', 'see [ID_1]'])
  })

  it('TC-RED-15 ⓑ a keyword with any digit in the next 120 characters stops the whole e-mail', () => {
    for (const s of [
      'UTR: 12345 67890', 'my utr is 1234567890', 'UTR1234567890', 'Tax ID (Germany) 12 345 678 901', 'My SSN is 123 – 45 – 6789',
      'Tax Identification No: 12345678901', 'Tax ref: 1234567890', 'TaxID:12345678', 'Tax File No. 123 456 782', 'TFNs: 123 456 782 / 987 654 321',
      'Social Security No.: 123456789', 'Steueridentifikationsnummer: 12 345 678 901', 'burgerservicenummer 123456782', 'TINs: 12345678',
      'Tin: 98-7654321', 'tin: 987654321', 'ein: 12-3456789', 'tin no 12345678', 'PPSN 1234567T', 'PAN: ABCPE1234F / ABCPF5678G',
      'codice fiscale RSSMRA85T10A562S', 'AHV 756.1234.5678.97', 'UTR (2025/26): 1234567890', 'TIN:\n98-7654321',
      'TIN / Subscription amount\n123456789 GBP  25000', 'TIN / Subscription amount\n123456789 GBP\n25000',
      'Tax identification number (country of residence: Germany): 123456789', '> UTR: 1234567890', 'UTR 1234567890.pdf',
      'Example Investor - UTR 1234567890', 'SSN: 123456789', 'codice fiscale RSSMRA85T1LARSNR', 'TIN: ABCDEFGHI1', 'UTR 123',
      'Tax reference for 2026', 'TIN: not applicable. Payment: 25000 GBP.', 'Steuer-ID 12', 'Steuer–IdNr. 12', 'numéro fiscal 1', 'TIN(s) 1', 'tax no. 5',
      `UTR ${'x'.repeat(118)}1`, // the 120th character after the keyword
    ]) expect(stops(s), JSON.stringify(s)).toBe(true)
    for (const s of [
      'TIN: not applicable', 'TIN: ABCDEFGHIJ', `UTR ${'x'.repeat(119)}1`, 'ein Betrag von 10000', 'a tin of 12345 biscuits', 'pan 12345', 'Tin 12345',
      'Company number 01234567', 'GIIN 98Q96B.00000.LE.250', 'tax 2026', 'social security 123', 'XUTR 1', 'UTRS-x', 'TINtin 1',
    ]) expect(stops(s), JSON.stringify(s)).toBe(false)
    // each part on its own: a keyword at the end of one part and a number in the next is not a hit
    expect(taxIdStop(['Please find my UTR', '1234567890.pdf'])).toBe(false)
  })

  it('takes the longest keyword at a position (its 120 characters start after it)', () => {
    const h = taxIdKeywordHits(normaliseText('Social Security Number: 123456789'))
    expect(h.map((x) => x.keyword)).toEqual(['Social Security Number'])
    expect(taxIdKeywordHits('Tax identification no. 12').map((x) => x.keyword)).toEqual(['Tax identification no.'])
  })

  it('a line break counts as one character, CRLF included', () => {
    expect(stops(`UTR\r\n${'x'.repeat(118)}1`)).toBe(true)
    expect(stops(`UTR\n${'x'.repeat(119)}1`)).toBe(false)
  })

  it('regression inputs of the plan review (T0 plan-review regression inputs of 2026-12-22, section A)', () => {
    const hit: Record<string, string> = {
      A1: 'Our TINs: 123456789, 987654321.', A2: 'UTR (2026): 1234567890', A3: 'tin: 987654321; ein: 12-3456789',
      A4: 'Our TINs:\n123456789,\n987654321', A4crlf: 'Our TINs:\r\n123456789,\r\n987654321', A5: 'TIN / Subscription amount\n123456789 / GBP25000',
      A6: 'TIN / Subscription amount\n123456789 GBP 25000', A7: 'UTR (2025/26): 1234567890', A7b: 'UTR (2025/2026): 1234567890',
      A8: 'Tax identification number (country of residence: Germany): 123456789', A9: 'Our TINs: 123456789 / 987654321.\nFor the first investor, use 123456789.',
      A10: 'PAN: ABCPE1234F / ABCPF5678G.', A11: `TINs: ${Array.from({ length: 9 }, (_, i) => `12345678${i + 1}`).join(', ')}\nPayment: GBP25000`,
      A12: 'TIN 12345678. I paid GBP 25000 on 2026-12-21. Have you received it?', A13: 'TFNs: 123 456 782 / 987 654 321.',
      A14: 'TIN / Subscription amount\n123456789 GBP  25000', A15: 'UTR (2025): 1234567890.\nI paid GBP 25000 on 21 December 2025. Have you received it?',
      A16: 'Example Investor - UTR 1234567890', A17: 'UTR: 1234567890', A18: 'My codice fiscale is RSSMRA85T1LARSNR.',
    }
    for (const [k, s] of Object.entries(hit)) expect(stops(s), k).toBe(true)
    expect(stops('TIN: not applicable.'), 'A19').toBe(false)
  })

  it('PRD v0.7.36 (fresh review M1): any run of non-letters, non-digits before the suffix, as between root words', () => {
    for (const s of ['Social Security  Number: 123456789', 'Social Security\nNumber: 123456789', 'Social Security\tNumber: 1', 'Tax\nNo. 87654321', 'Tax: No. 5', 'tax#1'])
      expect(taxIdStop([s]), s).toBe(true)
    for (const s of ['Tax: Nothing 5', 'Tax: none 5', 'Tax,  normal 5']) expect(taxIdStop([s]), s).toBe(false)
  })

  it('Codex T0 round 1 F7: the boundary applies to the consumed keyword (`TIN not` is `TIN`)', () => {
    const s = 'TIN not issued. We have requested confirmation from the tax authority and will forward their response when available. Ref: 2026'
    expect(taxIdKeywordHits('TIN not issued, ref 5').map((h) => h.keyword)).toEqual(['TIN'])
    expect(taxIdStop([s])).toBe(false)
    expect(taxIdKeywordHits('TIN no. 1').map((h) => h.keyword)).toEqual(['TIN no.'])
  })

  it('Codex T0 round 2 F1: combining marks are removed before keywords are compared (I-05)', () => {
    expect(taxIdStop(['S\u0332SN: 123456789'])).toBe(true)
    expect(taxIdStop(['U\u0301TR\u0301 1'])).toBe(true)
    // the window is counted without the marks
    expect(taxIdStop(['SSN: ' + 'a\u0301'.repeat(110) + ' 1'])).toBe(true)
  })

  it('Codex T0 round 3 F3 / PRD v0.7.38: CJK characters separate words around keywords and shapes', () => {
    for (const s of ['TIN号码123456789', '我的SSN是123456789', '税号UTR：1234567890']) expect(taxIdStop([s]), s).toBe(true)
    expect(taxIdShapes('号码123-45-6789')).toHaveLength(1)
    expect(taxIdShapes('1234567890K号')).toHaveLength(1)
    // other letters still bind
    expect(taxIdShapes('a123-45-6789')).toHaveLength(0)
    expect(taxIdStop(['TINx 1'])).toBe(false)
  })

  it('Codex T0 round 4 F1: a shorter keyword that fails does not hide a longer one starting at the same place', () => {
    for (const s of ['Steuer-Identifikationsnummer: 12345678901', 'Steuer Identifikationsnummer: 1']) expect(taxIdStop([s]), s).toBe(true)
  })

  it('T0-4 (owner 2026-12-24): Spanish número fiscal is a group A keyword', () => {
    for (const s of ['número fiscal: 12345678', 'Número Fiscal 12345678', 'NÚMERO FISCAL nº 1']) expect(taxIdStop([s]), s).toBe(true)
    expect(taxIdKeywordHits('número fiscal: 1').map((h) => h.keyword)).toEqual(['número fiscal'])
    expect(taxIdStop(['número fiscal pendiente'])).toBe(false)
  })

  it('Codex T0 round 5 F1: plural abbreviations keep their dot (`Nos.`, `nrs.`, `No.(s)`), and the window starts after it', () => {
    for (const k of ['Tax Nos.', 'tax nrs.', 'Tax No.(s)', 'Tax No.', 'Tax Nos']) expect(taxIdKeywordHits(`${k} 1`).map((h) => h.keyword), k).toEqual([k])
    const at = (n: number) => 'Tax Nos.' + ' '.repeat(n - 1) + '1'
    expect(taxIdStop([at(120)])).toBe(true)
    expect(taxIdStop([at(121)])).toBe(false)
    const after = (n: number) => 'Tax No.(s)' + ' '.repeat(n - 1) + '1'
    expect(taxIdStop([after(120)])).toBe(true)
    expect(taxIdStop([after(121)])).toBe(false)
  })

  it('fresh review m1, m2: the window counts characters (an emoji is one); shapes take any decimal digits', () => {
    expect(taxIdStop(['SSN: ' + '😀'.repeat(110) + ' 1'])).toBe(true)
    expect(taxIdStop(['SSN: ' + '😀'.repeat(120) + ' 1'])).toBe(false)
    for (const s of ['١٢٣-٤٥-٦٧٨٩', '١٢٣٤٥٦٧٨٩٠K']) expect(taxIdShapes(s)).toEqual([{ start: 0, end: s.length }])
  })

  it('stays fast on a 1 MB text', () => {
    const t = 'Lorem ipsum tax dolor sit amet, a tin of beans, ein Betrag. '.repeat(18000)
    const at = performance.now()
    expect(taxIdStop([t])).toBe(false)
    expect(performance.now() - at).toBeLessThan(5000)
  })
})
