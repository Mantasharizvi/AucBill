import { z } from "zod";
import { rateLimit } from "express-rate-limit";
import {
  check,
  col,
  id,
  hash,
  now,
  tx,
  same,
  password,
  admin,
  record,
  env,
  url,
  currency,
  name,
  settings,
  key,
  person,
  service,
  design,
  validateAssets,
  write,
  one,
  safeDoc,
} from "./core.js";
import { plan } from "./plans.js";
import { providers } from "./finance.js";
import { aiReady } from "./ai.js";
const business = z.object({
  company: name,
  currency,
  zone: z.string().max(80),
});
const user = z.object({
  email: z.email().toLowerCase().max(240),
  password: z.string().min(10).max(128),
});
async function createOrg(u, input, session) {
  const { company, currency, zone } = business.parse(input);
  const profile = settings.parse({
    name: company,
    currency,
    zone,
    email: u.email,
    prefix: "INV",
    terms: "",
    bank: "",
    template: "Classic",
    days: 14,
    remind: false,
  });
  const o = {
    _id: id(),
    profile,
    created: now(),
    members: [{ user: u._id, email: u.email, role: "Owner" }],
  };
  await col("orgs").insertOne(o, { session });
  return o;
}
async function login(res, u, o) {
  const sid = id() + id(),
    expires = new Date(Date.now() + 86400000 * 7);
  await col("sessions").insertOne({
    _id: hash(sid),
    user: u._id,
    org: o._id,
    expires,
  });
  res
    .cookie("aucbill", sid, {
      httpOnly: true,
      secure: url.startsWith("https:"),
      sameSite: "lax",
      expires,
      path: "/",
    })
    .json({ ok: true });
}
const limit = rateLimit({
  windowMs: 600000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
});
export function auth(app) {
  app.get("/auth/config", async (r, res) =>
    res.json({
      canSignup:
        env.ALLOW_SIGNUP === "true" || !(await col("users").findOne({})),
    }),
  );
  app.post("/auth/register", limit, async (r, res) => {
    const input = user.parse(r.body),
      u = {
        _id: id(),
        email: input.email,
        password: await password(input.password),
      };
    const org = await tx(async (session) => {
      if (env.ALLOW_SIGNUP !== "true") {
        check(
          !(await col("users").findOne({}, { session })),
          "Registration disabled",
          403,
        );
        await col("users").insertOne({ ...u, first: true }, { session });
      } else await col("users").insertOne(u, { session });
      return createOrg(u, r.body, session);
    });
    await login(res, u, org);
  });
  app.post("/auth/login", limit, async (r, res) => {
    const input = user.parse(r.body),
      u = await col("users").findOne({ email: input.email });
    const test = await password(input.password, u?.password.split(".")[0]);
    check(u && same(test, u.password), "Email or password is incorrect", 401);
    const org = await col("orgs").findOne({ "members.user": u._id });
    check(org, "No available workspace", 403);
    await login(res, u, org);
  });
  app.post("/auth/logout", async (r, res) => {
    await col("sessions").deleteOne({ _id: hash(r.cookies.aucbill || "") });
    res.clearCookie("aucbill").json({});
  });
  app.use("/api", async (r, res, next) => {
    const s = await col("sessions").findOne({
      _id: hash(r.cookies.aucbill || ""),
      expires: { $gt: new Date() },
    });
    check(s, "Please sign in", 401);
    const o = await col("orgs").findOne({ _id: s.org, "members.user": s.user });
    check(o, "Please sign in again", 401);
    const membership = o.members.find((m) => m.user === s.user);
    if (r.method === "POST" && r.get("x-workspace"))
      check(
        r.get("x-workspace") === o._id,
        "Workspace changed. Reload the page.",
        409,
      );
    Object.assign(r, {
      org: o._id,
      o,
      actor: membership.email,
      role: membership.role,
      s,
    });
    next();
  });
  app.get("/api/state", async (r, res) => {
    const { org, o, actor, role } = r,
      owner = role === "Owner";
    const [
      orgs,
      clients,
      services,
      templates,
      docs,
      events,
      entries,
      audit,
      jobs,
      checkout,
    ] = await Promise.all([
      col("orgs")
        .find(
          { "members.user": r.s.user },
          { projection: { "profile.name": 1 } },
        )
        .toArray(),
      ...["clients", "services", "templates", "docs", "events", "entries"].map(
        (n) => col(n).find({ org }).sort({ created: -1, _id: 1 }).toArray(),
      ),
      ...["audit", "jobs", "checkout"].map((n) =>
        col(n)
          .find({ org }, { projection: { href: 0 } })
          .sort({ created: -1 })
          .limit(150)
          .toArray(),
      ),
    ]);
    res.json({
      org,
      actor,
      role,
      accountId: r.s.user,
      plan: plan(o),
      profile: o.profile,
      orgs,
      clients,
      services,
      templates,
      docs: docs.map(safeDoc),
      events,
      entries,
      audit,
      jobs,
      checkout,
      members: owner ? o.members : [],
      providers: providers(o),
      stripeEnabled: !!(env.STRIPE_SECRET && env.STRIPE_CONNECT_WEBHOOK),
      smtp: !!(env.SMTP_HOST && env.MAIL_FROM),
      wa: !!(env.WA_TOKEN && env.WA_TEMPLATE && env.WA_PHONE_ID),
      api: !!o.apiHash,
      automation: {
        escalate: false,
        firmAfter: 10,
        finalAfter: 21,
        estimateFollowUp: 0,
        statementDay: 0,
        thankYou: true,
        aiCompose: true,
        tone: "professional",
        ...(o.automation || {}),
      },
      ai: aiReady(),
      url,
    });
  });
  app.post("/api/automation", async (r, res) => {
    admin(r);
    const automation = z
      .object({
        escalate: z.boolean().default(false),
        firmAfter: z.number().int().min(1).max(120).default(10),
        finalAfter: z.number().int().min(2).max(180).default(21),
        estimateFollowUp: z.number().int().min(0).max(60).default(0),
        statementDay: z.number().int().min(0).max(28).default(0),
        thankYou: z.boolean().default(true),
        aiCompose: z.boolean().default(true),
        tone: z
          .enum(["friendly", "professional", "firm"])
          .default("professional"),
      })
      .parse(r.body);
    check(
      automation.finalAfter > automation.firmAfter,
      "The final notice must come after the firm reminder",
    );
    await col("orgs").updateOne({ _id: r.org }, { $set: { automation } });
    await record(r.org, r.actor, "Updated", "Automation rules");
    res.json({});
  });
  app.post("/api/switch", async (r, res) => {
    const org = key.parse(r.body.org);
    check(
      await col("orgs").findOne({ _id: org, "members.user": r.s.user }),
      "No access",
      403,
    );
    await col("sessions").updateOne({ _id: r.s._id }, { $set: { org } });
    res.json({});
  });
  app.post("/api/workspace", async (r, res) => {
    const org = await createOrg({ _id: r.s.user, email: r.actor }, r.body);
    await col("sessions").updateOne(
      { _id: r.s._id },
      { $set: { org: org._id } },
    );
    res.json({});
  });
  app.post("/api/password", limit, async (r, res) => {
    const u = await col("users").findOne({ _id: r.s.user });
    const data = z
      .object({
        current: z.string().max(128),
        password: z.string().min(10).max(128),
      })
      .parse(r.body);
    check(
      same(await password(data.current, u.password.split(".")[0]), u.password),
      "Current password is incorrect",
    );
    await col("users").updateOne(
      { _id: u._id },
      { $set: { password: await password(data.password) } },
    );
    await col("sessions").deleteMany({ user: u._id, _id: { $ne: r.s._id } });
    res.json({});
  });
  app.post("/api/member", async (r, res) => {
    admin(r);
    const m = z
      .object({
        email: z.email().toLowerCase(),
        role: z.enum(["Editor", "Viewer", "Remove"]),
      })
      .parse(r.body);
    const u = await col("users").findOne({ email: m.email });
    check(u && u._id !== r.s.user, "Use another existing AucBill account");
    await tx(async (session) => {
      const o = await col("orgs").findOne({ _id: r.org }, { session });
      if (m.role !== "Remove")
        check(
          u._id === r.body.accountId,
          "Ask the user for their account ID in Settings before granting access.",
        );
      let members = o.members.filter((v) => v.user !== u._id);
      if (m.role !== "Remove") members.push({ ...m, user: u._id });
      if (m.role !== "Remove" && plan(o))
        check(members.length <= plan(o).users, "Team size exceeds plan");
      await col("orgs").updateOne(
        { _id: r.org },
        { $set: { members } },
        { session },
      );
      await record(r.org, r.actor, "Team " + m.role, m.email, session);
    });
    res.json({});
  });
  app.post("/api/settings", async (r, res) => {
    admin(r);
    const profile = settings.parse(r.body);
    check(profile.prefix !== "EST", "Use a distinct invoice prefix");
    await col("orgs").updateOne({ _id: r.org }, { $set: { profile } });
    await record(r.org, r.actor, "Updated", "Company settings");
    res.json({});
  });
  app.post("/api/key", async (r, res) => {
    admin(r);
    const secret = id() + id();
    await col("orgs").updateOne(
      { _id: r.org },
      r.body.revoke
        ? { $unset: { apiHash: "" } }
        : { $set: { apiHash: hash(secret) } },
    );
    await record(
      r.org,
      r.actor,
      r.body.revoke ? "Revoked key" : "Generated integration key",
      "Settings",
    );
    res.json({ secret: r.body.revoke ? "" : secret });
  });
  for (const [n, schema] of Object.entries({
    clients: person,
    services: service,
    templates: design,
  })) {
    app.post("/api/" + n, async (r, res) => {
      write(r);
      const data = schema.parse(r.body);
      if (n === "templates") await validateAssets(r.org, data, []);
      const _id = r.body._id ? key.parse(r.body._id) : id();
      if (r.body._id) {
        await one(n, r.org, _id);
        await col(n).updateOne({ org: r.org, _id }, { $set: data });
      } else
        await col(n).insertOne({ ...data, _id, org: r.org, created: now() });
      await record(r.org, r.actor, "Saved " + n, data.name);
      res.json({ _id });
    });
  }
}
