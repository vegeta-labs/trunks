import { describe, expect, it } from 'vitest'
import { kycReason, kycVerdict, taxFormContent, TAX_FORM, withheldNote, type KycInput } from './kyc.ts'

const pdf = (filename: string, text: string, facts: KycInput['facts'] = {}): KycInput => ({ filename, kind: 'pdf', parseStatus: 'parsed', text, facts })

describe('C-RED-0 KYC judgement', () => {
  it('TC-RED-04 (judgement) MRZ, padded MRZ, file names, images, missing text layers, nested, too deep, timeout → maybe KYC; an invoice → not', () => {
    const mrz = 'P<GBRHART<<AMELIA<<<<<<<<<<<<<<<<<<<<<<<<<<<\n1234567890GBR8001014F3001018<<<<<<<<<<<<<<04'
    expect(kycReason(pdf('scan_0012.pdf', mrz))).toBe('mrz')
    expect(kycReason(pdf('scan_0012.pdf', `${'x'.repeat(5000)}\n${mrz}`))).toBe('mrz')
    // every Unicode line break starts a line (LK-F3): CR-only (old Mac CSV), NEL, U+2028, U+2029
    for (const br of ['\r', '\u0085', '\u2028', '\u2029', '\f']) expect(kycReason(pdf('scan.csv', `name,doc${br}${mrz}`)), JSON.stringify(br)).toBe('mrz')
    expect(kycReason(pdf('passport.pdf', 'hello'))).toBe('file_name')
    expect(kycReason(pdf('Amelia_Hart_passport_123.pdf', 'hello'))).toBe('file_name')
    // a combining mark is dropped when words are compared: `passport` + U+0301 is `passport` (I-05 v0.7.17, Codex E2 round 4 F18)
    expect(kycReason(pdf('passport\u0301.txt', 'hello'))).toBe('file_name')
    expect(kycReason(pdf('notes.txt', 'my passport\u0301 details'))).toBe('content_word')
    expect(kycReason({ filename: 'photo.png', kind: 'image', parseStatus: 'not_parsed', text: '', facts: null })).toBe('image')
    expect(kycReason(pdf('scan.pdf', 'page one', { pagesWithoutText: 1 }))).toBe('pdf_without_text_layer')
    const nestedPassport = { filename: 'fwd.eml', kind: 'eml', parseStatus: 'parsed', text: 'Fwd', facts: { nested: [{ filename: 'passport.pdf', kind: 'pdf', result: { status: 'parsed', text: 'x', facts: {} } }] } }
    expect(kycReason(nestedPassport)).toBe('nested:file_name')
    expect(kycReason({ filename: 'deep.eml', kind: 'eml', parseStatus: 'parsed', text: 'x', facts: { tooDeep: true } })).toBe('not_checked:too_deep')
    expect(kycReason({ ...pdf('a.pdf', ''), parseStatus: 'timeout' })).toBe('not_checked:timeout')
    expect(kycReason({ ...pdf('a.pdf', ''), parseStatus: 'over_limit' })).toBe('not_checked:over_limit')
    expect(kycReason(pdf('a.pdf', 'x', { encrypted: true }))).toBe('not_checked:encrypted')
    expect(kycReason(pdf('invoice_2026_10.pdf', 'Invoice 1042\nTotal due £1,200.00\nThank you for your business'))).toBeNull()
  })

  it('content words, two birth details, and the v0.7.8 non-English names', () => {
    expect(kycReason(pdf('doc.pdf', 'Date of birth: 1 Jan 1980\nNationality: British'))).toBe('birth_details')
    expect(kycReason(pdf('doc.pdf', 'Nationality: British'))).toBeNull()
    expect(kycReason(pdf('doc.pdf', 'Certified copy of the trust deed'))).toBe('content_word')
    for (const f of ['Reisepass.pdf', 'passeport_scan.pdf', 'pasaporte.pdf', 'DNI_frontal.pdf', '张三护照.pdf', '营业执照副本.pdf', 'Führerschein.pdf', "carte d'identité.pdf"]) {
      expect(kycReason(pdf(f, 'x')), f).toBe('file_name')
    }
    // whole words for the Latin-script words: "poa" inside "poach" or "dni" inside "dnipro" is not one
    expect(kycReason(pdf('poached_eggs.pdf', 'menu'))).toBeNull()
    expect(kycReason(pdf('dnipro_office.pdf', 'menu'))).toBeNull()
    // P1 (PRD v0.7.11): an English word written against CJK characters is still a whole word in C-RED-0
    for (const f of ['Passport扫描件.pdf', '银行bank statement.pdf', 'パスポートpassport.jpg.pdf']) expect(kycReason(pdf(f, 'x')), f).toBe('file_name')
    expect(kycReason(pdf('报告poach.pdf', 'menu'))).toBeNull()
    expect(kycReason(pdf('a.pdf', '姓名date of birth：1980年1月1日国籍nationality：英国'))).toBe('birth_details') // Codex X3
    // multi-word names joined by _ - . in file names; every v0.7.8 word is listed
    for (const f of ['bank_statement_oct.pdf', 'proof-of-address.pdf', 'register.of.members.pdf', 'Kontoauszug_2026.pdf', 'relevé_bancaire.pdf', 'extracto-bancario.pdf', 'permiso_de_conducir.pdf']) {
      expect(kycReason(pdf(f, 'x')), f).toBe('file_name')
    }
  })
})

describe('attached messages (Codex E2 re-run F2)', () => {
  it('TC-RED-04 (judgement) a KYC word only in an attached message’s header counts', async () => {
    const { kycReason } = await import('./kyc.ts')
    const r = kycReason({ filename: 'forward.eml', kind: 'eml', parseStatus: 'parsed', text: 'Confidential record: XZ1234567', facts: { signalTexts: ['passport'], nested: [] } })
    expect(r).toMatch(/^header:/)
  })
  it('TC-RED-04 (judgement, round 3 F14) two birth details at two levels of the tree count together; one alone does not', async () => {
    const { kycReason } = await import('./kyc.ts')
    const child = (signal: string) => ({ filename: 'child.eml', kind: 'eml', result: { status: 'parsed', text: 'Confidential record', facts: { signalTexts: [signal], nested: [] } } })
    const outer = (inner: string) => kycReason({ filename: 'forward.eml', kind: 'eml', parseStatus: 'parsed', text: 'See below.', facts: { signalTexts: ['Nationality: British'], nested: [child(inner)] } })
    expect(outer('Date of birth: 1 Jan 1980')).toBe('tree:birth_details')
    expect(outer('Subject: record')).toBe(null)
  })
})

describe('C-RED-0 ② machine-readable zone (v0.7.19)', () => {
  const pdf = (text: string) => ({ filename: 'scan_0012.pdf', kind: 'pdf', parseStatus: 'parsed', text, facts: { pages: 1, pagesWithoutText: 0 } })
  it('TC-RED-04 a German passport (P<D<<) and a two-letter type (PM) count; an ordinary line starting with P does not; P<GBR without << does not', () => {
    expect(kycReason(pdf('Scan\nP<D<<MUSTERMANN<<ERIKA<<<<<<<<<<<<<<<<<<<<<<'))).toBe('mrz')
    expect(kycReason(pdf('Scan\nPMGBRHART<<AMELIA<<<<<<<<<<<<<<<<<<<<<<<<<<<'))).toBe('mrz')
    expect(kycReason(pdf('  P<GBRHART<<AMELIA'))).toBe('mrz')
    expect(kycReason(pdf('PAYMENT DETAILS FOR APRIL\nPlease see below'))).toBeNull()
    expect(kycReason(pdf('P<GBR reference only'))).toBeNull()
    expect(kycReason(pdf('Total P<GBRHART<<AMELIA in the middle of a line'))).toBeNull()
  })
})

describe('C-RED-0 tax forms (v0.7.34, plan 14 R2)', () => {
  const v = (a: KycInput) => { const r = kycVerdict(a); return { reason: r.reason, taxForm: r.taxForm, note: r.reason ? withheldNote(r.reason) : null } }
  const TAX = '[content withheld: possible tax form]'
  const KYC = '[content withheld: possible KYC document]'
  const entity = 'Entity Self-Certification\nEntity name: Example Holdings Ltd\nCountry of tax residence: United Kingdom\nTIN: Not issued\nReason: newly incorporated\nEntity classification: Active NFE'

  it('TC-RED-16 file names (only the file name) and content → tax-form evidence', () => {
    for (const f of ['W-8BEN_signed.pdf', 'w8bene.pdf', 'W9.pdf', 'fw9.pdf', 'fw8ben.pdf', 'W-8IMY.pdf', 'CRS self-certification.pdf', 'FATCA_form.pdf', 'Selbstauskunft.pdf', 'autocertificación.pdf']) {
      expect(v(pdf(f, 'hello')), f).toEqual({ reason: TAX_FORM, taxForm: true, note: TAX })
    }
    // the tax words are file-name words only
    expect(v(pdf('notes.pdf', 'FATCA and CRS')).reason).toBeNull()
    expect(v(pdf('scan.pdf', 'Form W-9 (Rev. March 2024) Request for Taxpayer Identification Number and Certification\nName: Example Investor')).note).toBe(TAX)
    for (const title of ['Certificate of Foreign Status of Beneficial Owner for United States Tax Withholding', 'Form W-8BEN-E Certificate of Status of Beneficial Owner', "Certificate of Foreign Person’s Claim That Income Is Effectively Connected", 'Certificate of Foreign Government or Other Foreign Organization', 'Certificate of Foreign Intermediary']) {
      expect(v(pdf('scan.pdf', `${title}\nName: x`)).taxForm, title).toBe(true)
    }
    expect(v(pdf('docs.pdf', 'Declaration of Tax Residency – Entity\nControlling person\nDate of birth: 15/01/1980'))).toEqual({ reason: TAX_FORM, taxForm: true, note: TAX })
    // REG-B1, B5: no birth details, a tax field line (also label and value on two lines, or tab-separated)
    expect(v(pdf('scan.pdf', entity)).note, 'B1').toBe(TAX)
    expect(v(pdf('scan.pdf', 'Entity Self-Certification\nCountry of tax residence\nUnited Kingdom')).taxForm, 'B5').toBe(true)
    expect(v(pdf('scan.pdf', 'Entity Self-Certification\nCountry of tax residence\tUnited Kingdom')).taxForm, 'B5 tab').toBe(true)
    expect(v(pdf('scan.pdf', 'CRS/FATCA Entity Self-Certification Form\n1. Entity type: company')).taxForm).toBe(true)
    // REG-B4: one birth detail, no other evidence
    expect(v(pdf('scan.pdf', 'Individual Tax Residence Self-Certification\nName: Example Investor\nDate of birth: 15/01/1980\nCountry of tax residence: United Kingdom\nTIN: Not issued')).note, 'B4').toBe(TAX)
    // a nested message's W-9 makes the outer attachment one
    const nested = { filename: 'fwd.eml', kind: 'eml', parseStatus: 'parsed', text: 'Fwd', facts: { nested: [{ filename: 'W-9.pdf', kind: 'pdf', result: { status: 'parsed', text: 'x', facts: {} } }] } }
    expect(v(nested).taxForm).toBe(true)
  })

  it('TC-RED-16 no: the phrase is not on a title line, or there is no second signal', () => {
    expect(v(pdf('Subscription Agreement.pdf', 'Each U.S. investor must deliver a completed Form W-9 or Form W-8BEN, and a CRS self-certification.')).reason).toBeNull()
    // REG-B2: the IRS title in brackets, not on a title line
    expect(v(pdf('Subscription Agreement.pdf', 'Each U.S. investor must deliver a completed Form W-9\n(Request for Taxpayer Identification Number and Certification).\nThis agreement is governed by English law.')).reason, 'B2').toBeNull()
    // REG-B3: a date-of-birth field, the phrase only in a sentence
    expect(v(pdf('Subscription Agreement.pdf', 'Date of birth: 15/01/1980\nPlease provide Form W-9.')).reason, 'B3').toBeNull()
    // a title line with no second signal
    expect(v(pdf('scan.pdf', 'Self-Certification\nPlease read the notes.')).reason).toBeNull()
    expect(v(pdf('a.pdf', 'TIN: not applicable.')).reason).toBeNull()
  })

  it('TC-RED-16 ⓓ the tax-ID rule in the attachment: other evidence, not tax-form evidence', () => {
    expect(v(pdf('Investor_form.pdf', 'Tax ID: 12  345  678  901'))).toEqual({ reason: 'tax_id', taxForm: false, note: KYC })
    expect(v(pdf('notes.txt', 'SSN 123-45-6789'))).toEqual({ reason: 'tax_id', taxForm: false, note: KYC })
    expect(v(pdf('notes.txt', '123-45-6789')).reason, 'C10').toBe('tax_id')
    expect(v(pdf('receipt.txt', 'TIN: not applicable. Payment: 25000 GBP.')).reason, 'C6').toBe('tax_id')
    expect(v(pdf('receipt.txt', 'UTR (2025/26): not applicable.\nPayment: GBP 25000 on 21 December 2026.')).reason, 'C6b').toBe('tax_id')
    expect(v(pdf('notes.txt', 'TIN: not applicable. Revision 1.')).reason).toBe('tax_id')
    expect(v(pdf('company.pdf', 'Corporation Tax UTR: 1234567890')).reason).toBe('tax_id')
    // C9: a filled W-9 has both
    expect(v(pdf('scan.pdf', 'Request for Taxpayer Identification Number and Certification\nName: Example Investor\nSSN: 123456789'))).toEqual({ reason: 'tax_id', taxForm: true, note: KYC })
  })

  it('TC-RED-17 other evidence wins the note, even on a tax form (C1, C3, C4, C5)', () => {
    expect(v(pdf('scan.pdf', 'CRS self-certification\nDate of birth: 15/01/1980\nPlace of birth: Exampletown\nCountry of tax residence: United Kingdom\nTIN: not issued.')), 'C1').toEqual({ reason: 'birth_details', taxForm: true, note: KYC })
    expect(v(pdf('scan.pdf', 'Residence Permit\nName: Example\nDate of birth: 15/01/1980\nNationality: Exampleland\nTax ID: 123456789')).note, 'C3').toBe(KYC)
    const permit = 'Residence Permit\nDate of birth: 15/01/1980\nNationality: Exampleland'
    expect(v(pdf('scan.pdf', `${entity}\n\f\n${permit}`)), 'C4').toEqual({ reason: 'birth_details', taxForm: true, note: KYC })
    expect(v(pdf('scan.pdf', `${entity}\n${permit}`)), 'C5').toEqual({ reason: 'birth_details', taxForm: true, note: KYC })
    expect(v(pdf('W-9.pdf', 'x', { pagesWithoutText: 1 }))).toEqual({ reason: 'pdf_without_text_layer', taxForm: true, note: KYC })
    expect(v({ filename: 'W-9.jpg', kind: 'image', parseStatus: 'not_parsed', text: '', facts: null })).toEqual({ reason: 'image', taxForm: true, note: KYC })
    expect(v(pdf('passport.pdf', 'Passport'))).toEqual({ reason: 'file_name', taxForm: false, note: KYC })
  })
})

describe('C-RED-0 ⓒ tax field line, hostile input (fresh review B1)', () => {
  it('stays fast on long runs of numbering-like characters; a long number is not numbering', () => {
    const t0 = performance.now()
    for (const s of ['Self-certification\n' + '1'.repeat(5000) + 'x', 'Form W-9\n' + '1a.'.repeat(2000) + '!', 'Self-certification\n' + '1'.repeat(60) + 'x']) expect(taxFormContent(s)).toBeNull()
    expect(performance.now() - t0).toBeLessThan(5000)
    expect(taxFormContent('Self-certification\n(1) (a) TIN:')).toBe('tax_title')
    expect(taxFormContent('Self-certification\n12345 TIN:')).toBeNull()
  })
})

describe('Codex T0 round 1 F3–F5', () => {
  it('F3 title words separated by any non-letters; F4 roman numbering before a field label', () => {
    expect(taxFormContent('Entity Self - Certification\nCountry of tax residence: United Kingdom')).toBe('tax_title')
    for (const l of ['(ii) Entity type: Company', 'iv) Entity type: Company', 'IX. Entity type:']) expect(taxFormContent(`Entity Self-Certification\n${l}`), l).toBe('tax_title')
  })
  it('F5 an attached message: each node is judged on its own text, not with its attachments\' text', () => {
    const child = { filename: 'company.txt', kind: 'txt', offset: 19, result: { status: 'parsed', text: 'Entity type: Company', facts: null } }
    const parent: KycInput = { filename: 'fwd.eml', kind: 'eml', parseStatus: 'parsed', text: 'Self certification\nEntity type: Company', facts: { nested: [child] } }
    expect(kycVerdict(parent)).toEqual({ reason: null, taxForm: false })
    // the same two lines in one node are tax-form evidence
    expect(kycVerdict({ ...parent, facts: null }).taxForm).toBe(true)
    // ⓓ too: `TIN` in the parent and a number in the child are two nodes
    const child2 = { filename: 'note.txt', kind: 'txt', offset: 4, result: { status: 'parsed', text: 'Reference: 2026', facts: null } }
    expect(kycVerdict({ ...parent, text: 'TIN\nReference: 2026', facts: { nested: [child2] } }).reason).toBeNull()
    expect(kycVerdict({ ...parent, text: 'TIN\nReference: 2026', facts: null }).reason).toBe('tax_id')
  })
})

describe('Codex T0 round 2 F1, F2, F4', () => {
  it('F1 combining marks in a title; F2 a long run of allowed prefix characters; F4 the phrase ends a word', () => {
    expect(taxFormContent('Entity Self Certifi\u0332cation\nCountry of tax residence: United Kingdom')).toBe('tax_title')
    expect(taxFormContent('-'.repeat(401) + 'Certificate of Foreign Status of Beneficial Owner\nName')).toBe('irs_title')
    expect(taxFormContent('Form W-90\nEntity type: Company')).toBeNull()
    expect(taxFormContent('Form W-9\nEntity type: Company')).toBe('tax_title')
  })
  it('F2 stays fast on 1 MB lines of allowed prefix characters', () => {
    const t0 = performance.now()
    for (const s of ['-'.repeat(1_000_000), 'form '.repeat(200_000), 'entity - '.repeat(100_000) + 'x', ' -/:&'.repeat(200_000)]) expect(taxFormContent('Self-certification\n' + s)).toBeNull()
    expect(performance.now() - t0).toBeLessThan(5000)
  })
})

describe('Codex T0 round 3', () => {
  it('F1 linear on repeated form numbers; a form number does not swallow the title after a dash', () => {
    const t0 = performance.now()
    expect(taxFormContent('Form W-9- '.repeat(100_000) + 'X')).toBeNull()
    expect(taxFormContent('Form W-9- '.repeat(28) + 'X')).toBeNull()
    expect(performance.now() - t0).toBeLessThan(5000)
    expect(taxFormContent('Form W-10-Self-Certification\nTIN:')).toBe('tax_title')
    expect(taxFormContent('Form W-8BEN-E\nTIN:')).toBe('tax_title')
  })
  it('F3 a CJK field label after TIN', () => {
    expect(taxFormContent('Self-Certification\nTIN纳税人识别号')).toBe('tax_title')
  })
  it('F2 Controlling Person(s) and Controlling-Person before the title; F3 CJK right after it', () => {
    for (const l of ['Controlling Person(s) Self-Certification', 'Controlling-Person Self-Certification', 'Entity Self-Certification税务居民声明', '个人税务声明 Self-Certification'])
      expect(taxFormContent(`${l}\nCountry of tax residence: United Kingdom`), l).toBe('tax_title')
  })
})

describe('Codex T0 round 4 F2', () => {
  it('the apostrophe in an IRS title separates words like I-05', () => {
    for (const l of ["Certificate of Foreign Person ' s Claim That Income Is Effectively Connected", 'Certificate of Foreign Person’s Claim', "Certificate of Foreign Person's Claim"])
      expect(taxFormContent(`${l}\nName: Example Investor`), l).toBe('irs_title')
  })
})

describe('T0 title scanner: the form number', () => {
  it('reads dash-joined pieces one at a time (oracle reading R-T0-08)', () => {
    for (const l of ['Form W-1-1-1-x Self-Certification', 'Form W-8BEN-Entity Self-Certification', 'Form W-8BEN (Rev. October 2021) Self-Certification'])
      expect(taxFormContent(`${l}\nTIN:`), l).toBe('tax_title')
    for (const l of ['Form X Self-Certification', 'Formal Self-Certification']) expect(taxFormContent(`${l}\nTIN:`), l).toBeNull()
    const t0 = performance.now()
    expect(taxFormContent('Form W-' + '1-'.repeat(300_000) + 'x\nTIN:')).toBeNull()
    expect(performance.now() - t0).toBeLessThan(5000)
  })
})

describe('Codex T0 round 6 (oracle gaps; the code is checked too)', () => {
  it('field labels are I-05 phrases: punctuation between their words', () => {
    for (const l of ['Tax-residency: United Kingdom', 'Tax_residence: UK']) expect(taxFormContent(`Self-certification\n${l}`), l).toBe('tax_title')
  })
})

describe('Codex T0 round 7 F1', () => {
  it('roman numbering beyond xii', () => {
    for (const n of ['(xiii)', '(xiv)', '(xv)', '(xx)', 'XXIV.', 'xl)', 'xviii.', '(ab)']) expect(taxFormContent(`Entity Self-Certification\n${n} Country of tax residence: United Kingdom`), n).toBe('tax_title')
    for (const n of ['xviiiiiii.', 'abc.', '(abcde)']) expect(taxFormContent(`Self-certification\n${n} TIN:`), n).toBeNull()
    const t0 = performance.now()
    expect(taxFormContent('Self-certification\n' + 'x'.repeat(100_000) + ')')).toBeNull()
    expect(taxFormContent('Self-certification\n' + 'ii) '.repeat(50_000) + 'z')).toBeNull()
    expect(performance.now() - t0).toBeLessThan(5000)
  })
})
