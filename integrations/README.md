# Connect AucWin and Oment / Corecase

The standalone app works without installing either connector. The installer adds the billing controls to your existing source tree. Use a Git branch or a copy of your project and check the diff before deploying. The ZIP does not include or overwrite either whole application.

## 1. Prepare the backend environment

In AucBill create or select the correct company. Open Settings → Integrations → AucWin & Oment → Create key. Save the key once in your password manager. Put these settings on the **existing backend servers**, never in their frontend bundles.

```dotenv
AUCBILL_URL=http://localhost:5010
AUCBILL_KEY=replace-with-generated-workspace-key
AUCBILL_WORKSPACE_ID=your-aucwin-workspace-object-id
AUCBILL_CURRENCY=CAD
AUCBILL_AUTO_DRAFT=false
```

In production use your HTTPS AucBill origin. Use the same AucBill company key and AucWin workspace ID in both backends for linked records. Keep existing Corecase webhook variables and routing unchanged. Each connector configuration maps one business. Do not reuse a billing key across unrelated companies. The Oment connector assumes a single-company Oment installation. In a multi-company system enforce project ownership and a separate company-to-key mapping on the host backend before enabling it.

## 2. Preview then apply

Run from the extracted AucBill directory. Replace paths with the **folders** containing each application. Run only the pair you want to connect. The first command checks matching source anchors without writing. The second edits the selected source and saves .before-aucbill backups alongside changed files. Keep those backups private and remove them from public deployment folders after review.

```powershell
node integrations/install.mjs aucwin "C:\Projects\Aucwin-backend" "C:\Projects\Aucwin-admin"
node integrations/install.mjs aucwin "C:\Projects\Aucwin-backend" "C:\Projects\Aucwin-admin" --apply

node integrations/install.mjs oment "C:\Projects\Corecase-backend" "C:\Projects\Corecase-admin"
node integrations/install.mjs oment "C:\Projects\Corecase-backend" "C:\Projects\Corecase-admin" --apply
```

AucWin expects the CommonJS routes/leads.js and React src/pages/LeadDetail.jsx. Oment expects ESM routes/project.routes.js plus shared/data.js and admin/assets/js/cases.js in its admin root. If a source anchor differs the installer stops before writing. Review the templates in install.mjs and merge the corresponding route and component manually on that version. Restore the backups and remove the newly copied routes/aucbill.cjs to undo the installation.

Restart each backend with Node 22 or later. Rebuild the AucWin admin with its normal build command and deploy it. Publish Corecase’s updated static files and clear cached JS. The installer does not run your deployments.

## 3. Use the integration

- AucWin lead detail → Billing retrieves current amounts for that lead through the existing authenticated API. Create a draft and follow its link. The backend checks lead access and the configured workspace. AucWin estimated_value is assumed to be in major currency units. Verify your source units. An imported zero value requires editing before issue.
- Optional AUCBILL_AUTO_DRAFT=true triggers a draft on lead create, status update or conversion to sale_done or a stage with role won. It never auto-sends. Errors are logged so CRM operations can continue. Retry from Billing. For projects billed by installments keep auto-drafting off to avoid competing full invoices.
- Oment / Corecase project → Finance calls the protected project route for ADMIN or MANAGER. It reads totalAmountCents, paymentSchedule[].amountCents, detail, _id and paid. Paid schedule rows are skipped. Missing schedule IDs require saving the project with stable IDs first. Use unique installment descriptions. Corecase uses CAD cents. Finance displays fresh AucBill amounts on open or refresh. It does not overwrite legacy paid checkboxes or migrate historical receipts.
- A linked project uses aucwinLead.workspaceId and aucwinLead.leadId to find the same contract as AucWin. Unlinked projects use project ID. An existing full invoice blocks installment drafts until it is voided. A full draft and an installment draft cannot both represent the same active contract. If a full draft was voided, switch to Finance for installment billing. Previously voided external identifiers remain reserved for traceability. Historic duplicates require manual review.
- Both admin panels read the central ledger on demand. Opening a document requires AucBill authentication and membership in the matching company. Switch company in Settings if necessary. No password sharing or SSO is configured.

## Bridge API

POST /bridge on the AucBill server. Supply Authorization with Bearer followed by the 64-character company key. Use application/json. Only server-side callers should possess a key. Example payload:

```json
{
  "source":"aucwin",
  "workspace":"workspace01",
  "record":"lead01",
  "client":{"name":"Sample client","email":"client@example.com"},
  "project":"Consultation",
  "service":"Document review",
  "currency":"CAD",
  "amount":12500,
  "lookup":true
}
```

Amounts here are integer cents or paise. A lookup returns a documents array with number, status, currency, total, received, due, milestone and authenticated staff URL. Set lookup to false to create a draft if the external reference is new. For an Oment project use source oment, record equal to the project ID, optional milestone ID, and for linked projects include workspace and lead. The source system remains responsible for validating caller access.

