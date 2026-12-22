# Collecting payments

Standalone invoicing, cash, cheque, bank transfer, UPI reference entries, Interac reference entries, client ledgers, credits and PDF receipts work without a gateway. Hosted checkout requires merchant approval, provider setup and a reachable HTTPS server. Use test credentials first. Keep the three webhook destinations distinct.

## Stripe Connect for invoice collections

1. Set up your Stripe platform for Connect and Standard account onboarding where supported. Set STRIPE_SECRET on the AucBill server. Do not put keys into React or a CRM frontend.
2. In Stripe configure a **connected-account** webhook for checkout.session.completed at `https://billing.example.com/hooks/stripe`. Use a full snapshot event and set STRIPE_CONNECT_WEBHOOK to this endpoint's signing secret. Restart the app.
3. As company owner open Settings → Payments and select Connect / check status. Complete hosted onboarding. Return to Settings and click again to refresh charges_enabled. The app creates a connected Standard account and uses direct card charges in that account. Existing-account OAuth is not included.
4. Open an issued invoice via Client view. Make a sandbox partial payment. Confirm the transaction, status, receipt, ledger and activity. Pay the remainder. Use the provider sandbox to check rejected payments and retry the same event. Confirm that the event produces one payment only. Availability varies by country and merchant.
5. Reconcile Stripe fees and payout references with the provider statement using Payments → Reconcile. AucBill records gross receipts automatically after a verified successful checkout. It does not fetch Stripe payout batches.

## Razorpay for INR invoices

1. In a merchant's Razorpay test dashboard generate the test key ID and key secret. In AucBill Settings → Payments copy the **company-specific** webhook URL ending in `/hooks/razorpay/<workspace-id>`.
2. Configure the payment_link.paid event with a unique random webhook secret of at least 12 characters. Save that same webhook secret, key ID and API secret in AucBill. The API secret and webhook secret are different values. Keys are encrypted with APP_KEY.
3. Issue an INR invoice. Test a partial amount through the client page. A separate fixed-amount standard payment link is created for each checkout. A captured payment in the signed payment_link.paid event updates the ledger. Verify webhook delivery before switching to live credentials. The UI's Configured badge confirms storage only. This implementation uses per-company credentials, not Razorpay partner OAuth.
4. A fee in the webhook is saved when available. Verify the actual fee, payout and net receipt from the merchant statement.

## Exceptions and money handling

- Do not mark an invoice paid from a return URL. Wait for the provider webhook. Client pages poll for changes. A checkout reserves the invoice for approximately 34 minutes. The same amount can reopen the active link. An abandoned checkout may need to expire before another payment can start.
- A late or mismatched capture goes to **Activity → Online checkouts → Review**. Confirm amount, currency, merchant, customer and transaction in the provider dashboard before recording an external payment or issuing a refund. Avoid duplicate entries. Checkout attempts are tracked. Individual card declines, disputes, chargebacks and reversals must be reviewed in the provider dashboard.
- Use provider tools to move refunded funds. Record completed refunds manually in AucBill. If the client no longer owes the amount, create the corresponding credit. Never enter card numbers or bank credentials in notes.
- Check payment links after a domain move and reissue shared PDFs. The QR code contains an access link, not a UPI QR. Keep HTTPS and access logs configured to avoid leaking document tokens.

## Optional SaaS subscription plans

Leave SAAS_PLANS=false for unrestricted self-hosted use. This billing stream charges companies for using AucBill. It runs on the platform account separately from connected merchant invoice payments.

1. In Stripe create three recurring monthly prices and enable the Stripe Billing customer portal for plan changes and cancellation. Set STRIPE_STARTER_PRICE, STRIPE_PRO_PRICE and STRIPE_BUSINESS_PRICE to the corresponding price IDs. Set STRIPE_SECRET to the platform key.
2. Create a **platform account** webhook at `https://billing.example.com/hooks/plans` for customer.subscription.created, customer.subscription.updated and customer.subscription.deleted. Configure STRIPE_PLAN_WEBHOOK with this endpoint's secret and enable SAAS_PLANS=true. Restart.
3. Owners can subscribe under Settings → Payments. Checkout displays the actual price and currency defined in Stripe. Active and trialing subscriptions map to the paid plan. A downgrade keeps existing data and memberships. New seat grants and invoice issues are checked against the current limit.
4. Test creation, plan changes, failed payment handling, cancellation, webhook retries and recovery in Stripe test mode before selling access. A plan applies to one workspace. The default implementation limits issued invoices and team size only. It does not enforce feature-by-feature licensing or a global limit on workspaces.

| Plan | New invoices per local calendar month | Team members including owner |
| --- | ---: | ---: |
| Free | 30 | 1 |
| Starter | 150 | 2 |
| Professional | 1,000 | 5 |
| Business | Unlimited | 15 |

## Provider references

- [Stripe Connect direct charges](https://docs.stripe.com/connect/direct-charges)
- [Stripe webhooks](https://docs.stripe.com/webhooks)
- [Razorpay standard payment links](https://razorpay.com/docs/api/payments/payment-links/create-standard/)
- [Razorpay event payloads](https://razorpay.com/docs/webhooks/payment-links/)

