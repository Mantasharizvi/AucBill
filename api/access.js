import { randomInt, createHmac } from "node:crypto";
import { z } from "zod";
import { rateLimit } from "express-rate-limit";
import {
  col,
  env,
  check,
  one,
  hash,
  id,
  token,
  same,
  record,
  password,
  key,
} from "./core.js";
import { smtp } from "./automation.js";
import { ledger, localDay, currencies } from "../shared.js";
import { pdf } from "./pdf.js";
const sign = (v) =>
  createHmac("sha256", Buffer.from(env.APP_KEY, "hex")).update(v).digest("hex");
const limit = rateLimit({
  windowMs: 600000,
  limit: 12,
  standardHeaders: true,
  legacyHeaders: false,
});
async function sendCode(scope, email) {
  check(smtp && env.MAIL_FROM, "Email delivery needs SMTP configuration", 503);
  const code = String(randomInt(100000, 1000000));
  const expires = new Date(Date.now() + 10 * 60 * 1000);
  const prev = await col("codes").findOne({ _id: scope });
  check(
    !prev || prev.sent < Date.now() - 60000,
    "Please wait a minute before requesting another code",
    429,
  );
  await col("codes").replaceOne(
    { _id: scope },
    {
      _id: scope,
      expires,
      sent: Date.now(),
      tries: 0,
      code: sign(scope + code),
    },
    { upsert: true },
  );
  await smtp.sendMail({
    from: env.MAIL_FROM,
    to: email,
    subject: "Your AucBill verification code",
    text:
      "Use " +
      code +
      " to " +
      (scope.startsWith("reset")
        ? "reset your AucBill password"
        : "view your billing history") +
      ". This code expires in 10 minutes. Never share it. If you did not request it, ignore this email.",
  });
}
async function verify(scope, code) {
  const found = await col("codes").findOneAndUpdate(
    { _id: scope, expires: { $gt: new Date() }, tries: { $lt: 5 } },
    { $inc: { tries: 1 } },
  );
  check(
    found && same(found.code, sign(scope + code)),
    "Incorrect or expired code",
  );
  check(
    (await col("codes").deleteOne({ _id: scope, code: found.code }))
      .deletedCount,
    "Code already used",
  );
}
export function access(app) {
  app.post("/auth/recovery", limit, async (r, res) => {
    const email = z.email().toLowerCase().parse(r.body.email),
      u = await col("users").findOne({ email }),
      scope = "reset:" + hash(email);
    check(
      smtp && env.MAIL_FROM,
      "Email recovery is disabled. Contact your server administrator.",
    );
    if (r.body.code) {
      const pw = z.string().min(10).max(128).parse(r.body.password);
      await verify(scope, z.string().length(6).parse(r.body.code));
      check(u, "Invalid account");
      await col("users").updateOne(
        { _id: u._id },
        { $set: { password: await password(pw) } },
      );
      await col("sessions").deleteMany({ user: u._id });
    } else if (u) await sendCode(scope, email).catch(() => {});
    res.json({});
  });
  app.post("/public/:access/history", limit, async (r, res) => {
    const d = r.d,
      c = await one("clients", d.org, d.client);
    check(c.email, "No billing email on file");
    const scope = "client:" + d.org + ":" + d.client + ":" + hash(c.email);
    if (!r.body.code) {
      await sendCode(scope, c.email);
      return res.json({});
    }
    await verify(scope, z.string().length(6).parse(r.body.code));
    const session = id() + id();
    await col("codes").insertOne({
      _id: "session:" + hash(session),
      scope,
      expires: new Date(Date.now() + 900000),
    });
    res.json({ session });
  });
  app.post("/public/:access/account", async (r, res) => {
    const d = r.d,
      c = await one("clients", d.org, d.client),
      scope = "client:" + d.org + ":" + d.client + ":" + hash(c.email);
    const session = z.string().length(64).parse(r.body.session);
    check(
      await col("codes").findOne({
        _id: "session:" + hash(session),
        scope,
        expires: { $gt: new Date() },
      }),
      "Session expired. Request a new code.",
      401,
    );
    const currency = z.enum(currencies).parse(r.body.currency),
      q = { org: d.org, client: d.client, currency };
    const docs = await col("docs")
      .find({ ...q, state: { $nin: ["Draft", "Void"] } })
      .sort({ date: -1 })
      .toArray();
    const rows = ledger(
      docs,
      await col("events").find(q).toArray(),
      d.client,
      currency,
    );
    if (r.body.pdf) {
      const data = await pdf(
        {
          number: "Statement-" + currency,
          currency,
          buyer: c,
          seller: r.o.profile,
          date: localDay(r.o.profile.zone),
        },
        { statement: rows },
      );
      return res.type("application/pdf").send(data);
    }
    res.json({
      rows,
      docs: docs.map((x) => ({
        number: x.number,
        date: x.date,
        access: token(x),
      })),
    });
  });
}
