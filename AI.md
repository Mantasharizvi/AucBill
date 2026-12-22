# AI assistant and collections automation

This release adds an assistant layer on top of the existing ledger. Every AI feature has a rule-based fallback, so the application is fully usable with no provider configured. The model never writes to the database directly: it proposes a draft, a message or a match, and a person confirms it through the normal API, which keeps the existing validation, transactions and audit trail in force.

## Configuration

Add the following to `.env` and restart.

```dotenv
AI_PROVIDER=anthropic        # anthropic | openai | ollama
AI_API_KEY=sk-...            # not needed for a local Ollama
AI_MODEL=claude-sonnet-5-6   # defaults: claude-sonnet-5-6, gpt-4o-mini, llama3.1
AI_BASE_URL=                 # optional; e.g. http://127.0.0.1:11434/v1 for Ollama, or an Azure/Groq/Mistral OpenAI-compatible gateway
AI_DAILY_LIMIT=400           # server-wide cap on model calls per day
AI_TIMEOUT=40000             # milliseconds
```

`openai` uses the Chat Completions API with JSON mode where the provider supports it. `ollama` is the same client with a local default URL and no key. The key stays on the server; the browser never calls the provider. Settings → Automation shows whether a provider is connected, and `GET /api/ai/status` returns the same for monitoring.

What is sent to the provider: for drafting, the sentence you typed plus the list of client and service names; for messages, the document number, client name, amount, dates, link and a template draft; for questions and briefings, an aggregated summary of the selected currency (totals, aging, six months of figures, up to 12 client metrics, up to 25 recent invoices and open estimates). Uploaded attachments, bank details, notes and internal comments are never sent. Review your provider's data terms before enabling it on client data.

## Features

### Assistant page

Ask questions in plain language about receivables in the selected currency. With a provider connected the model answers from the summary above and is instructed not to invent figures or give legal, tax or investment advice. Without a provider, rule-based answers cover overdue items, outstanding balances, this month's collections, slow payers, aging and open estimates. The page also shows a client risk ranking.

### Insights on the dashboard

Computed on every load from the workspace data: overdue totals and the oldest delay, amounts due within seven days, clients flagged as high risk, unpaid invoices the client never opened, estimates without a response, stale drafts and month-over-month collections. Each card opens the relevant page. "Expected collections" predicts a payment date for each open invoice from that client's average time to pay. The AI briefing button turns the same data into a short narrative.

### Client risk and payment behaviour

Each client gets a score from 0 to 100 based on on-time history, the longest current delay and the overdue share of their balance. Scores of 60 and above show as High, 30 to 59 as Medium. The client page shows average days to pay, on-time rate, outstanding, overdue, worst delay and settled count. The Clients list carries the risk badge.

### Receivables aging

Reports → Invoices now includes an aging panel: Current, 1-30, 31-60, 61-90 and over 90 days, by amount and count, for the selected currency.

### Draft an invoice from a sentence

On New invoice or New estimate, open "Describe it and let the assistant fill the form". Example:

> Invoice Acme Inc for 12 hours of consulting at 150 and a filing fee of 85, due in 30 days, project Visa renewal

The client is matched against saved clients, line names are matched against the service catalogue (which supplies the tax rates), and the due date, currency and project are filled in. With a provider the extraction handles free-form text; without one a rule-based parser handles the pattern above. Nothing is saved until you issue or save the draft. Warnings explain anything that could not be matched. "From history" adds the items from the client's most recent documents.

### Reminders with tone

Any unpaid issued invoice has a Remind button (open estimates have Follow up). Choose friendly, professional, firm or final notice. "Write with AI" produces a subject and message you can edit before queuing; the template version is always available. The message must keep the exact amount and secure link; if a model draft drops either, the template is used instead. Delivery goes through the existing job queue and shows in Activity.

On the Invoices page, "Remind overdue" queues one reminder per overdue invoice that has a client email, in the chosen tone, skipping paused invoices. The same reminder is not queued twice on the same day.

### Automation rules (Settings → Automation, owners only)

- Escalation: once an invoice is overdue by the firm threshold, a firm reminder is sent; at the final threshold, a final notice. Each stage is sent once per invoice and recorded on the invoice (shown on its page) and in Activity. Standard reminders at 3 days before, due date, 3 and 7 days after remain under Company settings.
- Estimate follow-up: a friendly follow-up after N days with no response, once per estimate. Set 0 to disable.
- Thank-you: when a payment settles an invoice in full, the receipt email carries a thank-you note instead of the standard text.
- Default tone and whether to personalise automated messages with the provider. When the provider is unavailable or returns an unusable draft, the template is used and delivery still happens.
- Pause reminders on an individual invoice from its page (More actions → Pause reminders). Paused invoices are skipped by scheduled, escalated and bulk reminders.

The scheduler runs every five minutes while the service is up, as before. Messages are only sent by email; WhatsApp delivery still uses the approved template.

### Bank statement matching

Payments → Match statement. Paste rows from a bank, UPI or processor export (CSV, tab separated or free text). Each row needs an amount; a date, payer name or invoice number raises the confidence. Rows are matched to open invoices by exact balance or total, invoice number in the description, client or company name, and date order. Matches at 70% or above are pre-selected; review, untick anything doubtful, choose the method and record. Each selected row becomes a normal payment with the statement description as the reference, so the usual balance checks, receipts and ledger entries apply. Nothing is written until you confirm.

### Client import

Clients → Import. Paste CSV or spreadsheet rows with a header (name, email, phone, company, address, tax ID) or in that column order. Existing clients with the same name or email are skipped.

## Work, statements, backup and interface

- **Work** (Billing → Work): log time (hours × rate) or expenses (cost plus optional markup) against a client and project, billable or internal, with a timer that survives page reloads. In the invoice editor, "Unbilled work" adds every unbilled billable entry for that client and currency as lines and links them to the document; linked entries show the invoice number and cannot be edited or deleted until the invoice is voided, which releases them. Entries export to CSV or XLSX.
- **Statements**: on a client page, Email sends the statement PDF for the selected currency with secure links to open invoices and an optional note. In Settings → Automation, "Email monthly statements" queues one statement per client and currency with an open balance on the chosen day of the month, once per month.
- **Backup**: Settings → Account → Download backup (owners) produces a JSON file with the profile, automation rules, members, clients, services, templates, documents (without link secrets), transactions, entries, audit log and queue. Binary uploads are listed but not included.
- **Dark mode**, **command palette** (Ctrl/⌘ K or `/`: search plus New invoice, Record payment, Log time, Match statement, Import clients, Automation, Backup and page navigation), **keyboard shortcuts** (`?`), and a **timeline** on every document built from the audit log, queue and client opens.

## API additions

| Route                                                      | Role                   | Purpose                                             |
| ---------------------------------------------------------- | ---------------------- | --------------------------------------------------- |
| `GET /api/ai/status`                                       | any                    | provider state                                      |
| `GET /api/ai/insights?currency=CAD`                        | any                    | insights, aging, forecast, client metrics           |
| `POST /api/ai/ask {question, currency}`                    | any                    | question answering                                  |
| `POST /api/ai/narrate {currency}`                          | any, provider required | dashboard briefing                                  |
| `POST /api/ai/draft {text}`                                | editor                 | parse a description into form values                |
| `POST /api/ai/message {invoice, kind, tone, ai}`           | editor                 | compose a reminder or follow-up for review          |
| `POST /api/ai/match {text}` or `{rows}`                    | editor                 | match statement rows to open invoices               |
| `POST /api/ai/suggest {client}`                            | any                    | recent line items for a client                      |
| `POST /api/docs/:id/remind {tone, subject?, body?}`        | editor                 | queue a reminder                                    |
| `POST /api/docs/:id/followup {subject?, body?}`            | editor                 | queue an estimate follow-up                         |
| `POST /api/docs/:id/hold`                                  | editor                 | pause or resume reminders                           |
| `POST /api/docs/:id/send {channel, run?, subject?, body?}` | editor                 | custom text is now accepted                         |
| `POST /api/bulk/remind {ids, tone}`                        | editor                 | reminders for several invoices                      |
| `POST /api/clients/import {rows}`                          | editor                 | bulk client creation                                |
| `POST /api/automation {...}`                               | owner                  | save automation rules (now includes `statementDay`) |
| `POST /api/entries {...}` / `POST /api/entries/:id/delete` | editor                 | time and expense entries                            |
| `POST /api/clients/:id/statement {currency, note?}`        | editor                 | email a statement                                   |
| `GET /api/backup`                                          | owner                  | workspace JSON export                               |

`POST /api/docs` accepts `entries: [ids]`; saving links them to the document and unlinking happens on edit or void.

AI routes are rate limited to 40 requests per minute per address on top of the global limit, and every use is written to the audit log with the acting user.

## Data model changes

- `orgs.automation`: the rules above.
- `docs.stages`: `{Firm, Final, FollowUp}` with the date each stage was queued.
- `docs.hold`: reminders paused.
- `jobs.stage`, `jobs.tone`, `jobs.subject`, `jobs.body`: message options carried by the queue; `jobs.kind = "Statement"` jobs carry `client` and `currency` instead of an invoice.
- `entries`: new collection for time and expense entries (`kind`, `client`, `project`, `description`, `category`, `date`, `currency`, `hours`, `rate`, `cost`, `markup`, `amount`, `billable`, `invoice`).
- `docs.entries`: ids of the entries billed on the document.

No migration is needed; missing fields behave as defaults. `npm test` runs the parser, matcher, metrics and template checks without a database; the integration suite still needs `TEST_MONGO_URI`.

## Limits

The model does not change amounts, dates, taxes or legal terms, and its output is validated before use. It can still phrase things awkwardly, so review generated reminders before enabling escalation on live clients, and keep tone conservative where a regulator or professional body governs client communication. Predictions and risk scores are statistical hints from your own history, not credit assessments.
