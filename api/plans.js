import { env, col, check, admin, url, record } from "./core.js";
import { stripe } from "./finance.js";
import { z } from "zod";
export const prices = {
  Starter: env.STRIPE_STARTER_PRICE,
  Professional: env.STRIPE_PRO_PRICE,
  Business: env.STRIPE_BUSINESS_PRICE,
};
const limits = {
  Free: [30, 1],
  Starter: [150, 2],
  Professional: [1000, 5],
  Business: [null, 15],
};
export function plan(o) {
  if (env.SAAS_PLANS !== "true") return null;
  const name = o.subscription?.plan || "Free";
  return {
    name,
    users: limits[name][1],
    invoices: limits[name][0],
    customer: !!o.customer,
    offers: Object.keys(prices).filter((k) => prices[k]),
  };
}
export function subscriptionHook(app, raw) {
  app.post("/hooks/plans", raw, async (r, res) => {
    check(
      stripe && env.STRIPE_PLAN_WEBHOOK && env.SAAS_PLANS === "true",
      "Plans disabled",
      400,
    );
    let e;
    try {
      e = stripe.webhooks.constructEvent(
        r.body,
        r.get("stripe-signature"),
        env.STRIPE_PLAN_WEBHOOK,
      );
    } catch {
      check(false, "Invalid event");
    }
    if (
      !e.account &&
      [
        "customer.subscription.created",
        "customer.subscription.updated",
        "customer.subscription.deleted",
      ].includes(e.type)
    ) {
      const customer = e.data.object.customer;
      const o = await col("orgs").findOne({ customer });
      if (o) {
        const list = await stripe.subscriptions.list({
          customer,
          status: "all",
          limit: 100,
        });
        const sub = list.data.find(
          (x) =>
            ["active", "trialing"].includes(x.status) &&
            x.items.data.some((i) =>
              Object.values(prices).includes(i.price.id),
            ),
        );
        const name = sub
          ? Object.keys(prices).find((k) =>
              sub.items.data.some((i) => i.price.id === prices[k]),
            )
          : "Free";
        await col("orgs").updateOne(
          { _id: o._id },
          { $set: { subscription: { plan: name, id: sub?.id || "" } } },
        );
        await record(o._id, "Stripe", "Plan updated", name);
      }
    }
    res.json({});
  });
}
export function subscriptions(app) {
  app.post("/api/plan", async (r, res) => {
    admin(r);
    check(
      plan(r.o) && stripe && env.STRIPE_PLAN_WEBHOOK,
      "Configure SaaS billing first",
    );
    const name = z
      .enum(["Starter", "Professional", "Business", "Manage"])
      .parse(r.body.plan);
    let customer = r.o.customer;
    if (!customer) {
      customer = (
        await stripe.customers.create(
          { email: r.actor, name: r.o.profile.name, metadata: { org: r.org } },
          { idempotencyKey: "customer-" + r.org },
        )
      ).id;
      await col("orgs").updateOne({ _id: r.org }, { $set: { customer } });
    }
    const back = url + "/#Settings";
    if (name === "Manage" || r.o.subscription?.id)
      return res.json({
        url: (
          await stripe.billingPortal.sessions.create({
            customer,
            return_url: back,
          })
        ).url,
      });
    check(prices[name], "Unknown plan");
    const pending = await stripe.checkout.sessions.list({
      customer,
      status: "open",
      limit: 1,
    });
    if (pending.data.length)
      await stripe.checkout.sessions.expire(pending.data[0].id);
    const checkout = await stripe.checkout.sessions.create({
      customer,
      mode: "subscription",
      line_items: [{ price: prices[name], quantity: 1 }],
      success_url: back,
      cancel_url: back,
    });
    res.json({ url: checkout.url });
  });
}
