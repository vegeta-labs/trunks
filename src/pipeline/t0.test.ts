// T0 (PRD v0.7.34, plan 14): tax IDs stop the model (C-RED-1 ⓑ), tax forms are possible KYC (C-RED-0), the rule label
// and the reply (C-CLS-4, C-DRF-5), end to end through the pipeline with a recording fake model.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createKit, FakeLlm, type Kit } from './testkit.ts'
import { eml } from '../ingest/testmail.ts'
import { makePdf } from '../../parser/testfiles.ts'
import { modelTextParts, stageResult, type ClassifyResult, type MessageView } from './stages.ts'
import { taxIdStop } from '../lib/tax-id.ts'
import { restartFrom } from './restart.ts'
import { tx } from '../store/db.ts'
import { getJson, putJson } from '../store/blobs.ts'
import type { Redaction } from './stages.ts'

let k: Kit
const llm = new FakeLlm()
beforeAll(async () => {
  k = await createKit({ llm })
  await k.importCsv('deals', 'name,currency\nNorthwind Robotics,GBP\n')
}, 60_000)
afterAll(async () => k?.close())

const one = async <T>(sql: string, args: unknown[]) => (await k.db.query(sql, args)).rows[0] as T
const caseOf = (r: unknown) => (r as { caseId: string }).caseId
/** Ingests, drains, and returns the case id with the model requests made for it. */
async function run(raw: Buffer) {
  const before = llm.requests.length
  const id = caseOf(await k.ingest(raw))
  await k.drain()
  return { id, requests: llm.requests.slice(before) }
}
const state = async (id: string) => ({
  risk: (await one<{ risk: string }>('SELECT risk FROM "case" WHERE id = $1', [id])).risk,
  template: (await one<{ template_id: string } | undefined>(`SELECT template_id FROM reply WHERE case_id = $1 AND status = 'draft' ORDER BY created_at DESC LIMIT 1`, [id]))?.template_id ?? null,
  adopted: (await k.db.query<{ class_id: string }>('SELECT DISTINCT class_id FROM case_label WHERE case_id = $1 AND adopted ORDER BY class_id', [id])).rows.map((r) => r.class_id),
  skipped: (await one<{ s: boolean }>('SELECT m.tax_id_model_skipped AS s FROM "case" c JOIN message m ON m.id = c.message_id WHERE c.id = $1', [id])).s,
})
const W9_BLANK = makePdf(['Form W-9 (Rev. March 2024) Request for Taxpayer Identification Number and Certification', 'Name: Example Investor', 'Social security number:'])

describe('C-RED-1 ⓑ segments (PRD v0.7.37, Codex T0 round 2 F3)', () => {
  it('an attached message is one segment as sent: a keyword in the parent and a number in its attachment count together', () => {
    const nested = { filename: 'note.txt', kind: 'txt', offset: 5, result: { status: 'parsed', text: 'Reference: 2026', facts: {} } }
    const att = { filename: 'fwd.eml', text: 'TIN\n\nReference: 2026', facts: { nested: [nested] } } as unknown as MessageView['attachments'][number]
    const parts = modelTextParts({ subject: 'Fwd', fromName: '', text: 'see attached', htmlText: '', attachments: [att] })
    expect(parts).toContain('TIN\n\nReference: 2026')
    expect(parts).toContain('note.txt')
    expect(taxIdStop(parts)).toBe(true)
  })
})

describe('T0 tax IDs and tax forms through the pipeline', () => {
  it('TC-RED-15 a keyword with a number in the body: no model request, high, safe_ack, the mark is set and audited', async () => {
    const { id, requests } = await run(eml({ subject: 'Hello', text: 'My UTR is 12345 67890. Please update your records.' }))
    expect(requests).toEqual([])
    expect(await state(id)).toEqual({ risk: 'high', template: 'safe_ack', adopted: ['unclassified'], skipped: true })
    const cls = (await stageResult<ClassifyResult>(k.db, k.k, id, 'classify'))!
    expect(cls).toMatchObject({ modelSkipped: true, modelFailed: false })
    const audit = (await one<{ payload: { model_skipped: string } }>(`SELECT payload FROM audit WHERE case_id = $1 AND type = 'stage.classify'`, [id])).payload
    expect(audit.model_skipped).toBe('tax_id')
    const risk = (await one<{ payload: { clauses: string[] } }>(`SELECT payload FROM audit WHERE case_id = $1 AND type = 'stage.risk' ORDER BY seq DESC LIMIT 1`, [id])).payload
    expect(risk.clauses).toContain('C-RSK-2:tax_id_model_skipped')
  }, 60_000)

  it('TC-RED-15 every part of the model input is checked: display name (REG-A16), subject, HTML body, file name, attachment text', async () => {
    const cases: Buffer[] = [
      eml({ from: '"Example Investor - UTR 1234567890" <investor@investor.example>', subject: 'Documents', text: 'Please review my documents.' }),
      eml({ subject: 'Tax ref: 1234567890', text: 'See subject.' }),
      eml({ subject: 'Hello', text: 'See below.', html: '<p>Our <b>TIN</b>: 98-7654321</p>' }),
      eml({ subject: 'Hello', text: 'Attached.', attachments: [{ type: 'text/plain', filename: 'UTR 1234567890.txt', content: 'hello' }] }),
      eml({ subject: 'Details for 1234567890', text: 'Attached.', attachments: [{ type: 'text/plain', filename: '1234567890.txt', content: 'UTR: 1234567890' }] }),
    ]
    for (const raw of cases) {
      const { id, requests } = await run(raw)
      expect(requests, raw.toString().slice(0, 120)).toEqual([])
      expect((await state(id)).skipped).toBe(true)
    }
  }, 120_000)

  it('TC-CLS-19 / TC-DRF-29 a blank W-9 named scan.pdf: possible tax form, rule label, tax_form_redirect, forward_tax_forms', async () => {
    const { id, requests } = await run(eml({ subject: 'Form', text: 'see attached', attachments: [{ type: 'application/pdf', filename: 'scan.pdf', content: W9_BLANK }] }))
    expect(requests).toHaveLength(2) // classify and fields
    expect(requests[0]!.user).toContain('[content withheld: possible tax form]')
    expect(requests[0]!.user).not.toContain('Taxpayer Identification')
    // the fake model answers `unclassified`; the rule label is adopted whatever the model says
    expect(await state(id)).toEqual({ risk: 'medium', template: 'tax_form_redirect', adopted: ['tax_self_certification', 'unclassified'], skipped: false })
    const att = await one<{ maybe_kyc: boolean; kyc_reason: string; tax_form_evidence: boolean }>('SELECT maybe_kyc, kyc_reason, tax_form_evidence FROM attachment a JOIN "case" c ON c.message_id = a.message_id WHERE c.id = $1', [id])
    expect(att).toEqual({ maybe_kyc: true, kyc_reason: 'tax_form', tax_form_evidence: true })
    const label = await one<{ source: string }>(`SELECT source FROM case_label WHERE case_id = $1 AND class_id = 'tax_self_certification'`, [id])
    expect(label.source).toBe('rule')
  }, 60_000)

  it('REG-C9 a filled W-9: no model, rule label kept, high, safe_ack', async () => {
    const filled = makePdf(['Request for Taxpayer Identification Number and Certification', 'Name: Example Investor', 'SSN: 123456789'])
    const { id, requests } = await run(eml({ subject: 'Form', text: 'see attached', attachments: [{ type: 'application/pdf', filename: 'scan.pdf', content: filled }] }))
    expect(requests).toEqual([])
    expect(await state(id)).toEqual({ risk: 'high', template: 'safe_ack', adopted: ['tax_self_certification'], skipped: true })
  }, 60_000)

  it('REG-C10 an attachment holding only a shape: only the attachment is withheld; the model is asked; no mark', async () => {
    const { id, requests } = await run(eml({ subject: 'Payment query', text: 'Has my payment arrived?', attachments: [{ type: 'text/plain', filename: 'notes.txt', content: '123-45-6789' }] }))
    expect(requests.length).toBeGreaterThan(0)
    expect(requests[0]!.user).toContain('[content withheld: possible KYC document]')
    expect(requests[0]!.user).not.toContain('6789')
    expect((await state(id)).skipped).toBe(false)
    // a shape in the body is replaced and the model is asked (TC-RED-14)
    const body = await run(eml({ subject: 'Hi', text: 'Reference 123-45-6789 for my file.' }))
    expect(body.requests[0]!.user).toContain('[ID_1]')
    expect(body.requests[0]!.user).not.toContain('6789')
  }, 60_000)

  it('REG-A17 the mark survives a restart of the pipeline, and the database refuses to clear it', async () => {
    const { id } = await run(eml({ subject: 'Details for 1234567890', text: 'Attached.', attachments: [{ type: 'text/plain', filename: '1234567890.txt', content: 'UTR: 1234567890' }, { type: 'text/plain', filename: 'w9.txt', content: 'blank' }] }))
    const before = llm.requests.length
    await tx(k.db, async (c) => restartFrom(c, k.boss, id, 'redact', 'system'))
    await k.drain()
    expect(llm.requests.length).toBe(before)
    await expect(k.db.query('UPDATE message SET tax_id_model_skipped = false WHERE id = (SELECT message_id FROM "case" WHERE id = $1)', [id])).rejects.toThrow(/cannot be cleared/)
    // the mark alone stops the model, whatever the text says now (a KYC replacement removes the attachment's text)
    // this case's own tax-form attachment (w9.txt), so the test does not depend on the others
    const mine = 'SELECT id FROM attachment WHERE tax_form_evidence AND message_id = (SELECT message_id FROM "case" WHERE id = $1)'
    expect((await k.db.query(mine, [id])).rowCount).toBe(1)
    await expect(k.t.owner.query(`UPDATE attachment SET tax_form_evidence = false WHERE id IN (${mine})`, [id])).rejects.toThrow(/cannot be cleared/)
  }, 60_000)

  it('the stored mark alone stops the model (after a KYC replacement the text it was decided from is gone)', async () => {
    const before = llm.requests.length
    const id = caseOf(await k.ingest(eml({ subject: 'Hello', text: 'Nothing sensitive here.' })))
    await k.t.owner.query('UPDATE message SET tax_id_model_skipped = true WHERE id = (SELECT message_id FROM "case" WHERE id = $1)', [id])
    await k.drain()
    expect(llm.requests.length).toBe(before)
    expect((await state(id)).risk).toBe('high')
  }, 60_000)

  it('Codex T0 round 1 F1: a redaction made before T0 is made again before any model request', async () => {
    const { id } = await run(eml({ subject: 'Payment', text: 'Reference 123-45-6789 for the wire.' }))
    const gen = (await one<{ g: number }>('SELECT processing_generation AS g FROM "case" WHERE id = $1', [id])).g
    // what an earlier release stored: the shape not replaced, no rules version
    const old: Redaction = { subject: 'Payment', fromName: '', body: 'Reference 123-45-6789 for the wire.', bodyHtml: '', attachments: [], counts: {} }
    const blob = await tx(k.db, (c) => putJson(c, k.k, old))
    await k.t.owner.query(`UPDATE stage_run SET result_blob = $3, input_identity = 'from-an-earlier-release' WHERE case_id = $1 AND generation = $2 AND stage = 'redact'`, [id, gen, blob])
    await tx(k.db, (c) => restartFrom(c, k.boss, id, 'classify', 'system'))
    const before = llm.requests.length
    await k.drain()
    for (const r of llm.requests.slice(before)) expect(r.user).not.toContain('123-45-6789')
    // the classification ran on a new redaction (the same input as the first run, so the stored model output is reused)
    const red = (await stageResult<Redaction>(k.db, k.k, id, 'redact'))!
    expect(red.rules).toBe('t0')
    expect(red.body).not.toContain('123-45-6789')
    expect((await stageResult<ClassifyResult>(k.db, k.k, id, 'classify'))).not.toBeNull()
    expect((await k.db.query(`SELECT 1 FROM audit WHERE case_id = $1 AND type = 'case.redaction_outdated'`, [id])).rowCount).toBe(1)
  }, 60_000)

  it('Codex T0 round 1 F2: the fields step that finds the stop first keeps the mark, and the risk is high', async () => {
    const { id } = await run(eml({ subject: 'Hello', text: 'A plain question about the round.' }))
    expect((await state(id)).skipped).toBe(false)
    // the stored header now holds a keyword and a number, as if the classification had been kept from an earlier release
    const msg = await one<{ id: string; header_blob: string }>('SELECT m.id, m.header_blob FROM "case" c JOIN message m ON m.id = c.message_id WHERE c.id = $1', [id])
    const hdr = (await getJson<Record<string, unknown>>(k.db, k.k, msg.header_blob))!
    const blob = await tx(k.db, (c) => putJson(c, k.k, { ...hdr, subject: 'UTR 1234' }))
    await k.t.owner.query('UPDATE message SET header_blob = $2 WHERE id = $1', [msg.id, blob])
    await tx(k.db, (c) => restartFrom(c, k.boss, id, 'fields', 'system'))
    const before = llm.requests.length
    await k.drain()
    expect(llm.requests.length).toBe(before)
    expect(await state(id)).toMatchObject({ skipped: true, risk: 'high' })
  }, 60_000)

  it('C-RED-0 the CRS form with two birth details: possible KYC document, the rule label still added', async () => {
    const crs = makePdf(['CRS self-certification', 'Date of birth: 15/01/1980', 'Place of birth: Exampletown', 'Country of tax residence: United Kingdom', 'TIN: not issued.'])
    const { id, requests } = await run(eml({ subject: 'Form', text: 'see attached', attachments: [{ type: 'application/pdf', filename: 'scan.pdf', content: crs }] }))
    expect(requests[0]!.user).toContain('[content withheld: possible KYC document]')
    expect((await state(id)).adopted).toContain('tax_self_certification')
  }, 60_000)
})
