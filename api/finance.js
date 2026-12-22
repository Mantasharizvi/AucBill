import { z } from "zod";
import Stripe from "stripe";
import crypto from "node:crypto";
import {
  col,
  one,
  check,
  env,
  tx,
  same,
  record,
  now,
  id,
  key,
  serial,
  seal,
  unseal,
  admin,
  write,
  link,
  url,
  date,
  text,
  name,
} from "./core.js";
import { balance, localDay, sum } from "../shared.js";
export const stripe = env.STRIPE_SECRET
  ? new Stripe(env.STRIPE_SECRET, { timeout: 15000 })
  : null;
export const providers = (o) => [
  ...(stripe && env.STRIPE_CONNECT_WEBHOOK && o.stripeReady ? ["Stripe"] : []),
  ...(o.razor ? ["Razorpay"] : []),
];
export const free = (d) => !d.lock || Date.parse(d.lock.until) <= Date.now();
const positive = z.number().int().min(1).max(1e13);
const allocation = z.object({ invoice: key, amount: positive });
export const manual = z.object({
  type: z.enum(["Payment", "Refund", "Credit"]),
  method: z.enum([
    "Bank transfer",
    "Cash",
    "Cheque",
    "Interac",
    "UPI",
    "Other",
    "Credit note",
    "External refund",
  ]),
  reference: name,
  date,
  fee: z.number().int().min(0).default(0),
  request: key,
  entries: z.array(allocation).min(1).max(50),
  payment: z.union([key, z.literal("")]).optional(),
});
export async function enqueue(org, invoice, kind, session, options = {}) {
  const job = {
    _id: id(),
    org,
    invoice,
    kind,
    run: now(),
    created: now(),
    state: "Queued",
    key: id(),
    tries: 0,
    ...options,
  };
  await col("jobs").updateOne(
    { key: job.key },
    { $setOnInsert: job },
    { upsert: true, session },
  );
}
export async function post(o, actor, data, session, gateway) {
  const org = o._id,
    result = [],
    used = new Set(),
    batch = data.request;
  const existing = await col("events")
    .find({ org, batch }, { session })
    .toArray();
  if (existing.length) return existing;
  check(
    data.date <= localDay(o.profile.zone),
    "Payments cannot be future dated",
  );
  let client, currency;
  check(
    data.type === "Payment"
      ? data.fee <= sum(data.entries, "amount")
      : !data.fee,
    "Invalid fee",
  );
  if (data.type !== "Payment")
    check(data.entries.length === 1, "Use one invoice for this action");
  for (const [i, a] of data.entries.entries()) {
    const d = await one("docs", org, a.invoice, session);
    check(!used.has(d._id), "Duplicate allocation");
    used.add(d._id);
    check(
      d.kind === "Invoice" && d.state === "Issued",
      "Issue the invoice first",
    );
    check(
      gateway || free(d),
      "An online checkout is in progress. Wait for it to finish.",
      409,
    );
    check(
      !client || (client === d.client && currency === d.currency),
      "Choose the same client and currency",
    );
    client = d.client;
    currency = d.currency;
    if (data.type === "Refund") {
      const p = await one("events", org, data.payment, session);
      check(
        p.type === "Payment" &&
          p.invoice === d._id &&
          p.amount - (p.refunded || 0) >= a.amount,
        "Refund exceeds the original payment",
      );
      await col("events").updateOne(
        { _id: p._id },
        { $inc: { refunded: a.amount } },
        { session },
      );
    } else
      check(a.amount <= balance(d), "Amount exceeds the unpaid balance", 409);
    const e = {
      _id: id(),
      org,
      batch,
      key: batch + ":" + i,
      invoice: d._id,
      number: await serial(org, data.type, session),
      actor,
      created: now(),
      client,
      currency,
      amount: a.amount,
      type: data.type,
      method: data.method,
      reference: data.reference,
      date: data.date,
      fee: i ? 0 : data.fee,
      payment: data.payment || "",
      gateway: !!gateway,
    };
    await col("events").insertOne(e, { session });
    await col("docs").updateOne(
      { _id: d._id },
      {
        $inc: {
          [e.type === "Credit" ? "credited" : "paid"]:
            e.type === "Refund" ? -a.amount : a.amount,
          rev: 1,
        },
        $unset: { lock: "" },
      },
      { session },
    );
    await record(
      org,
      actor,
      e.type,
      d.number,
      session,
      e.number + " " + e.currency + " " + a.amount / 100,
    );
    if (env.SMTP_HOST && d.buyer.email && e.type === "Payment")
      await enqueue(org, d._id, "Receipt", session, {
        event: e._id,
        stage:
          balance(d) === a.amount && o.automation?.thankYou ? "Settled" : "",
      });
    result.push(e);
  }
  return result;
}
async function capture(org, ref, provider, x) {
  return tx(async (session) => {
    const o = await col("orgs").findOne({ _id: org }, { session });
    const c = await col("checkout").findOne(
      { _id: ref, org, provider },
      { session },
    );
    if (!c) return;
    if (c.state === "Paid" && c.transaction === x.transaction) return;
    const d = await one("docs", org, c.invoice, session);
    const ok =
      Number.isSafeInteger(x.amount) &&
      typeof x.transaction === "string" &&
      c.remote === x.remote &&
      c.amount === x.amount &&
      c.currency === x.currency &&
      x.transaction &&
      d.lock?.id === ref &&
      d.state === "Issued" &&
      balance(d) >= x.amount;
    if (!ok) {
      await record(
        org,
        provider,
        "Payment needs review",
        d.number,
        session,
        String(x.transaction),
      );
      await col("checkout").updateOne(
        { _id: ref },
        { $set: { state: "Review", issue: x } },
        { session },
      );
      return;
    }
    await post(
      o,
      provider,
      {
        type: "Payment",
        method: provider,
        reference: x.transaction,
        request: provider + "-" + x.transaction,
        date: localDay(o.profile.zone),
        entries: [{ invoice: d._id, amount: x.amount }],
        fee: x.fee || 0,
      },
      session,
      true,
    );
    await col("checkout").updateOne(
      { _id: ref },
      { $set: { state: "Paid", transaction: x.transaction } },
      { session },
    );
  });
}
export async function checkout(o, invoice, body) {
  const { amount, provider } = z
    .object({ amount: positive, provider: z.enum(["Stripe", "Razorpay"]) })
    .parse(body);
  check(providers(o).includes(provider), "Payment provider not configured");
  const org = o._id,
    ref = id(),
    expiry = Math.floor(Date.now() / 1000) + 1920;
  const d = await tx(async (session) => {
    const doc = await one("docs", org, invoice, session);
    check(
      doc.state === "Issued" &&
        doc.kind === "Invoice" &&
        balance(doc) >= amount,
      "Invalid amount",
    );
    check(
      provider !== "Razorpay" || doc.currency === "INR",
      "Razorpay requires INR here",
    );
    if (!free(doc)) {
      const prior = await one("checkout", org, doc.lock.id, session);
      check(
        prior.provider === provider &&
          prior.amount === amount &&
          prior.href &&
          prior.state === "Open" &&
          Date.now() < prior.expiry * 1000,
        "A payment is in progress. Return after " + doc.lock.until,
        409,
      );
      return { reuse: prior.href };
    }
    await col("docs").updateOne(
      { _id: invoice },
      {
        $set: {
          lock: {
            id: ref,
            until: new Date((expiry + 120) * 1000).toISOString(),
          },
        },
      },
      { session },
    );
    await col("checkout").insertOne(
      {
        _id: ref,
        org,
        invoice,
        amount,
        currency: doc.currency,
        provider,
        created: now(),
        state: "Starting",
        expiry,
      },
      { session },
    );
    return doc;
  });
  if (d.reuse) return { url: d.reuse };
  let remote, href;
  try {
    if (provider === "Stripe") {
      const s = await stripe.checkout.sessions.create(
        {
          mode: "payment",
          payment_method_types: ["card"],
          line_items: [
            {
              price_data: {
                currency: d.currency.toLowerCase(),
                unit_amount: amount,
                product_data: { name: d.number },
              },
              quantity: 1,
            },
          ],
          metadata: { aucbill: ref },
          expires_at: expiry,
          success_url: link(d) + "?returned=1",
          cancel_url: link(d),
        },
        { stripeAccount: o.stripeId, idempotencyKey: ref },
      );
      remote = s.id;
      href = s.url;
    } else {
      const res = await fetch("https://api.razorpay.com/v1/payment_links", {
        method: "POST",
        signal: AbortSignal.timeout(15000),
        headers: {
          Authorization:
            "Basic " +
            Buffer.from(o.razor.id + ":" + unseal(o.razor.secret)).toString(
              "base64",
            ),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          amount,
          currency: d.currency,
          reference_id: ref,
          description: d.number,
          expire_by: expiry,
          callback_url: link(d),
          callback_method: "get",
        }),
      });
      if (!res.ok) throw Error("Gateway rejected payment link");
      const p = await res.json();
      remote = p.id;
      href = p.short_url;
    }
    check(remote && href?.startsWith("https://"));
    await col("checkout").updateOne(
      { _id: ref },
      { $set: { remote, href, state: "Open" } },
    );
    return { url: href };
  } catch (e) {
    await col("checkout").updateOne(
      { _id: ref },
      { $set: { state: "Failed" } },
    );
    await col("docs").updateOne(
      { _id: invoice, "lock.id": ref },
      { $unset: { lock: "" } },
    );
    check(
      false,
      "Checkout could not start. Check merchant configuration or payment amount.",
      502,
    );
  }
}
export function hooks(app, raw) {
  app.post("/hooks/stripe", raw, async (req, res) => {
    let e;
    try {
      e = stripe.webhooks.constructEvent(
        req.body,
        req.get("stripe-signature"),
        env.STRIPE_CONNECT_WEBHOOK,
      );
    } catch {
      check(false, "Invalid event", 400);
    }
    const s = e.data.object;
    if (
      e.account &&
      e.type === "checkout.session.completed" &&
      s.payment_status === "paid" &&
      s.metadata?.aucbill
    ) {
      const o = await col("orgs").findOne({ stripeId: e.account });
      if (o)
        await capture(o._id, key.parse(s.metadata.aucbill), "Stripe", {
          amount: s.amount_total,
          currency: s.currency.toUpperCase(),
          remote: s.id,
          transaction: s.payment_intent,
        });
    }
    res.sendStatus(200);
  });
  app.post("/hooks/razorpay/:org", raw, async (req, res) => {
    const o = await col("orgs").findOne({ _id: key.parse(req.params.org) });
    check(
      o?.razor &&
        same(
          req.get("x-razorpay-signature"),
          crypto
            .createHmac("sha256", unseal(o.razor.hook))
            .update(req.body)
            .digest("hex"),
        ),
      "Invalid signature",
      400,
    );
    const e = JSON.parse(req.body);
    if (e.event === "payment_link.paid") {
      const l = e.payload.payment_link.entity,
        p = e.payload.payment.entity;
      if (typeof l.reference_id === "string" && p.status === "captured")
        await capture(o._id, l.reference_id, "Razorpay", {
          amount: p.amount,
          currency: p.currency,
          remote: l.id,
          transaction: p.id,
          fee: p.fee || 0,
        });
    }
    res.sendStatus(200);
  });
}
export function finance(app) {
  app.post("/api/settle/:id", async (r, res) => {
    admin(r);
    const data = z
      .object({ fee: z.number().int().min(0), payout: name, settled: date })
      .parse(r.body);
    await tx(async (session) => {
      const e = await one("events", r.org, r.params.id, session);
      check(
        e.type === "Payment" &&
          data.fee <= e.amount &&
          data.settled <= localDay(r.o.profile.zone) &&
          data.settled >= e.date,
        "Invalid settlement amount or date",
      );
      await col("events").updateOne(
        { _id: e._id },
        { $set: data },
        { session },
      );
      await record(
        r.org,
        r.actor,
        "Settlement updated",
        e.number,
        session,
        data.payout + " · fee " + data.fee + " minor units",
      );
    });
    res.json({});
  });
  app.post("/api/transactions", async (r, res) => {
    write(r);
    const data = manual.parse(r.body);
    if (data.type !== "Payment") admin(r);
    res.json(await tx((session) => post(r.o, r.actor, data, session, false)));
  });
  app.post("/api/razor", async (r, res) => {
    admin(r);
    const {
      id: merchant,
      secret,
      hook,
    } = z
      .object({
        id: name.regex(/^rzp_(live|test)_\w+$/),
        secret: name.min(10),
        hook: name.min(12),
      })
      .parse(r.body);
    await col("orgs").updateOne(
      { _id: r.org },
      {
        $set: {
          razor: { id: merchant, secret: seal(secret), hook: seal(hook) },
        },
      },
    );
    await record(r.org, r.actor, "Updated Razorpay", "Settings");
    res.json({});
  });
  app.post("/api/stripe", async (r, res) => {
    admin(r);
    check(
      stripe && env.STRIPE_CONNECT_WEBHOOK,
      "Configure Stripe Connect in .env first",
    );
    let account = r.o.stripeId;
    if (!account) {
      const a = await stripe.accounts.create(
        { type: "standard" },
        { idempotencyKey: "connect-" + r.org },
      );
      account = a.id;
      await col("orgs").updateOne(
        { _id: r.org },
        { $set: { stripeId: account } },
      );
    }
    const status = await stripe.accounts.retrieve(account);
    await col("orgs").updateOne(
      { _id: r.org },
      { $set: { stripeReady: status.charges_enabled } },
    );
    if (status.charges_enabled) return res.json({ ready: true });
    const l = await stripe.accountLinks.create({
      account,
      type: "account_onboarding",
      refresh_url: url + "/#Settings",
      return_url: url + "/#Settings",
    });
    res.json({ url: l.url });
  });
}
