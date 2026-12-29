# Models and data protection

A language model does two jobs only:

- it **classifies** an email into the categories of `cases.yaml`
- it **extracts fields**, such as amount, payment date and reference.

Each request carries redacted text and a JSON Schema, and the output is JSON that the app checks. Classifying is one
request. Field extraction asks for at most eight fields per request, so a case that needs more fields makes several.
There is no agent loop, and the model is given no tools. Everything else is done by fixed code: risk, linking,
deadlines, template choice and the reply text.

## Providers

| `provider` | `location` | What it is |
|---|---|---|
| `anthropic` | always `external` | The hosted model API. Needs `dpa`, `no_training` and the API key. State `region` too: without a UK / EEA `region` and without a `transfer_basis`, the start-up gives a warning. |
| `ollama` | `local` (as you declare it) | A model on your own machine or network, reached at `ollama_host`. You run Ollama yourself; it is not part of the Compose file. |
| `replay` | `local` | Recorded model replies, read from `replay_dir`. Used for tests, the evaluation and the demo. A missing recording is an error; it never calls a real model. |

`model_id` names the exact model, for example `claude-opus-5-5`. If you change the model, change the configuration. The
configuration change is audited, and every open Case is processed again.

### Example: hosted provider with an agreement

```yaml
model:
  provider: anthropic
  model_id: claude-opus-5-5
  location: external
  region: eu
  dpa: true
  no_training: true
  api_key_env: ANTHROPIC_API_KEY
```

Put the API key in `secrets/anthropic_api_key`.

### Example: local model

```yaml
model:
  provider: ollama
  model_id: <the model name in your Ollama>
  location: local
  dpa: false
  no_training: true
  ollama_host: http://ollama.internal.example:11434
```

- `ollama_host` must not contain a user name or password.
- If the host does not look local (loopback, a private network address, a single-label service name or `.local`), the
  app starts but warns.

## Start-up checks (the model policy)

`serve` checks the model block before anything else starts.

| Situation | Result |
|---|---|
| No `model` block | **refuses to start** |
| `provider: anthropic` with `location: local` | **configuration error**: the hosted provider is always external |
| External provider with `dpa: false` and `allow_without_dpa` not set | **refuses to start** |
| External provider with `dpa: false` and `allow_without_dpa: true` | starts; **warning** in the start-up log and at the top of the review UI |
| External provider whose `region` is not UK / EEA, or not stated, and no `transfer_basis` | starts; **warning** |
| External provider with `no_training: false` | starts; **warning** |
| `provider: anthropic` and the API key is empty | **refuses to start** |
| `ollama` declared local, host does not look local | starts; **warning** |

The UK / EEA test accepts region values such as `uk`, `gb`, `eu`, `eea`, `europe`, or an EEA country code (`de`,
`ie`, `fr` and so on).

These fields are your own **declarations**. The app cannot check a contract. Record the agreement itself, and the
transfer basis, in your [DPIA](dpia-template.md).

## What is sent to a model

Only **redacted** text. There is no setting that turns redaction off, and it applies to local models too.

The text sent is:

- the subject
- the sender's display name
- the body, including quoted earlier emails
- attachment file names
- the text of attachments that are **not** possible-KYC.

Nothing at all is sent for an email that the tax-number rule holds back (see below).

Before any model call, code replaces sensitive values with placeholders:

| Value | Placeholder |
|---|---|
| IBAN-shaped strings (whatever the check digits), UK account numbers near "account", "acc", "a/c" or "sort code" | `[ACCOUNT_n]` |
| UK sort codes | `[SORTCODE_n]` |
| UK passport numbers near "passport", UK driving licence numbers, National Insurance numbers, US SSN / ITIN / ATIN-shaped numbers (`123-45-6789`), UK UTRs followed by `K` (`1234567890K`) | `[ID_n]` |
| Dates of birth near "born", "DOB" or "date of birth" | `[DOB_n]` |
| UK postcodes, with their line and up to three address lines above | `[ADDRESS_n]` |
| Phone numbers | `[PHONE_n]` |
| The local part of email addresses (the domain is kept) | `[EMAIL_n]@domain` |
| Names of people in your directory | `[NAME_n]` |

How the placeholders behave:

- Once a value is recognised anywhere in an email, every occurrence of it in that email gets the same placeholder.
- The table of placeholders and real values stays in your database, encrypted.
- Account, sort code, ID and date-of-birth placeholders are **never** turned back into values. They are shown masked,
  for example "account ending 5432". A model output field that contains one of them is discarded.
- Name, email, phone and address placeholders are restored only for display in the review UI.
- Amounts, payment references and UETRs are not redacted, because classification needs them. A reference is matched
  on the original text before redaction.

### Emails with a tax-ID keyword and a number go to no model

A tax number is hard to tell apart from a date, an amount or a reference once tables and line breaks mix them, so
Trunks does not try. Instead, code checks each of these texts on its own for a **tax-ID keyword followed, within 120
characters, by any digit**: the subject, the sender display name, the plain-text body, the HTML body text, each
attachment's file name, and each attachment's full text (attached emails included), whether or not the attachment is
possible-KYC. The file names inside an attached email are checked too, although they are never sent. Keywords include UTR, tax reference, tax ID, taxpayer identification, SSN, ITIN,
TFN, Steuer-ID, Steuernummer, numéro fiscal, número fiscal and codice fiscale, the same with "number", "no", "nr" or "#"
after them (tax no, Social Security No., Tax File No., Steuer-ID Nr.), and the upper-case abbreviations TIN, EIN, SIN,
PAN, NIF, NIE, AHV and AVS (in lower or mixed case only when followed by "no", "number", "nr", "#" or a colon).

If any text matches, **the whole email goes to no model**:

- There is no model classification and no model-extracted detail. Email types and details that fixed rules find still
  apply (for example a tax form attachment, a payment message's amount and UETR); with none, the type is Unclassified.
  The Case shows **Model not called: may contain a tax ID**, its risk is High, and the reply is the fixed
  acknowledgement.
- A person reads the email, sets the email type and fills in the details. To lower the risk, an approver gives a
  reason, as for any lowering. After that the reply follows the email types, with the usual limits: a Case with
  **Bank details** or **Identity change** still gets only the fixed acknowledgement. An MT103 or pacs.008 attached to
  such an email never qualifies for the [payment message exception](payment-messages.md) (the model was not called),
  so an IBAN or UK account in it adds **Bank details** for good.
- The mark stays on the email: replacing an attachment, a retry or processing it again never clears it.

The accepted cost: a keyword followed by any number, even one that is not a tax number ("Tax reference for 2026",
"TIN: N/A, paid GBP 25000"), sends the email to a person. Most completed W-9 and W-8 forms carry "TIN" near a number,
and even a blank form usually matches: the W-9's title contains "Taxpayer Identification Number" followed by a
revision year or web address, and the W-8 forms have taxpayer identification number fields followed by line numbers. Emails with these forms therefore usually go this way, and the portal
reply comes only after a person has lowered the risk.

What this rule does not cover: a tax number with no keyword in front of it, other than the two shapes in the table
above, is not caught by the tax-number rules. The other redaction rules and the possible-KYC checks below still apply.
Public register numbers (company numbers, GIIN, SIREN, Swiss UID, Australian ABN) are not treated as tax numbers when
they stand alone; after a keyword ("Tax ID: ABN 12 345 678 901") they hold the email back like any other number.

### Possible-KYC attachments go to no model

Before any model call, code (not a model) decides whether an attachment **may be a KYC document**. It is treated as
possible-KYC if any of these hold:

1. Its file name contains a KYC word, for example passport, driving licence, utility, bank statement, proof of
   address, certificate of incorporation, or the listed non-English equivalents; or a tax-form word: W-8BEN,
   W-8BEN-E, W-8IMY, W-8ECI, W-8EXP, W-9 (also as IRS names them, such as fw9), self-certification, FATCA, CRS, tax
   residency, Selbstauskunft, auto-certification, autocertificación.
2. Its text contains a passport machine-readable line, a KYC word, or two of "date of birth", "place of birth" and
   "nationality"; or it looks like a tax form: a line that starts with an IRS W-8 or W-9 form title, or a heading such
   as "Entity Self-Certification" or "Form W-9" together with a birth detail or a field line such as
   "Country of tax residence:"; or its text matches the tax-number rules above (a keyword followed by a digit, or one
   of the two shapes in the table).
3. It is an image, unless it is a small inline signature image (see below).
4. It is a PDF with no text layer on some or all pages.
5. It cannot be checked: parsing failed, timed out, was over a limit, was encrypted, was nested too deep, or the type
   is unknown.

The content of a possible-KYC attachment is **never sent to any model**, local or external. The model sees only its
redacted file name and its type, with the words "content withheld: possible tax form" for a tax form with no other
KYC signs, or "content withheld: possible KYC document" otherwise. A form only mentioned in a sentence of a
subscription agreement ("please provide a Form W-9") does not make the agreement a tax form, though the tax-number
rules may still hold it back. The Case is marked "possible KYC attachment", and the attachment is transferred to
your KYC target (see [Retention](retention.md)).

**Small inline signature images** are the one exception. An image is not caught by rule 3 or rule 5 (its file name is still checked by rule 1) when all of these hold:
it sits in the email itself (not in an attached email), it has a `Content-ID` that an `<img src="cid:…">` in the HTML
body points to (and no other part shares that `Content-ID`), it is not marked as an attachment, the virus scan passed,
it is a single-frame PNG, JPEG or GIF whose file structure passes a strict check (no unlisted chunks or segments, no raw
embedded image signature, nothing after the end), and its long side, short side and size are within `kyc.inline_image` (defaults: 400 px,
150 px, 51,200 bytes). The Case shows it as "small inline image (treated as a signature image)".

What this changes: such an image is not transferred and stays in the stored email until normal retention deletes it.
Its content still reaches no model, because images are never read. The accepted cost: an ID document image
scaled down to fit the limits (a whole ID card at 238 × 150 px fits the defaults; a card or passport page at about
470 × 300 px fits the maximum limits and is readable), or data hidden in encoded form in an allowed image's text or metadata (at most 16,384 bytes in total), would also stay in the stored email instead of being transferred. You can widen the limits up to
1280 px, 300 px and 102,400 bytes, which widens this cost. Measure your own mailbox first with
`scripts/measure-inline-images.ts` (Gmail, read-only, prints numbers only).

The app does no OCR. The content of images and scans is never read.

### What is recorded about each model call

The audit row of each classify or extract step records:

- the provider and model (for example `anthropic/<model id>`)
- the prompt and its version (for example `classify@v3`)
- a hash of the step's input.

The full request, with its JSON Schema, and every response are stored encrypted in the audit detail table. The raw
responses are also kept, encrypted, in the model output table, so that a re-run can reuse them instead of calling the
model again. Both are deleted with the email at the end of its retention period.

The system prompt also lists the category ids of your `cases.yaml`, each with a fixed description (a category you
added is described by its id alone), and a fixed description of each field asked for. None of this is personal data,
but the provider receives it.

A model call is tried at most twice per request. If both attempts fail, only that request's answer is missing:

- if classifying failed, the email keeps the labels the fixed rules found, and is `unclassified` only if they found
  none;
- if a field extraction request failed, the fields it asked for come from the rules only. Fields from the email's
  other requests are kept.

A person then reviews it as usual.

## What the model never does

- **It writes no outbound text.** Every reply is a fixed template from `templates.yaml`, with values filled in by
  code from your directory, your ledger and fields a person has confirmed.
- **It does not choose the template.** Code chooses the template from the category and the rules. A person may pick
  another template or edit the body of an ordinary template.
- **It cannot lower a risk level.** Risk comes from category floors and fixed rules. Only an approver can lower risk,
  and must give a reason.
- **It has no tools and no access** to mailboxes, the database, the network or any action.
- The prompt marks the email content as untrusted data, not instructions. This is only a secondary defence. The real
  defence is that the output is checked data with no power to act.
- Its output never makes a payment count as received, and never applies bank details. See the
  [Security model](security-model.md).
