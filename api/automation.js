import nodemailer from "nodemailer";
import {
  col,
  env,
  now,
  id,
  tx,
  one,
  record,
  saveDoc,
  nextDate,
  link,
} from "./core.js";
import { day, localDay, plus, money, balance, ledger } from "../shared.js";
import { enqueue } from "./finance.js";
import { pdf } from "./pdf.js";
import { compose } from "./ai.js";
export const smtp =
  env.SMTP_HOST &&
  nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: +env.SMTP_PORT || 587,
    secure: +env.SMTP_PORT === 465,
    auth: env.SMTP_USER
      ? { user: env.SMTP_USER, pass: env.SMTP_PASS }
      : undefined,
    connectionTimeout: 12000,
    socketTimeout: 30000,
  });
async function statement(job, o) {
  const c = await one("clients", job.org, job.client);
  if (!c.email) throw Error("No client email");
  const q = { org: job.org, client: c._id, currency: job.currency };
  const docs = await col("docs").find(q).toArray(),
    events = await col("events").find(q).toArray();
  const rows = ledger(docs, events, c._id, job.currency);
  const open = docs.filter(
    (d) => d.kind === "Invoice" && d.state === "Issued" && balance(d) > 0,
  );
  const owed = rows.length ? rows.at(-1).balance : 0;
  const today = localDay(o.profile.zone);
  const body = [
    "Hello " + c.name + ",",
    "Please find attached your account statement in " +
      job.currency +
      " as of " +
      today +
      ".",
    owed > 0
      ? "The current balance is " +
        money(job.currency, owed) +
        " across " +
        open.length +
        " open invoice" +
        (open.length === 1 ? "" : "s") +
        "." +
        (open.length
          ? " Secure links: " +
            open.map((d) => d.number + " " + link(d)).join(" · ")
          : "")
      : "Your account is fully settled. Thank you.",
    job.note || "",
    o.profile.name + (o.profile.email ? "\n" + o.profile.email : ""),
  ]
    .filter(Boolean)
    .join("\n\n");
  await smtp.sendMail({
    from: env.MAIL_FROM,
    replyTo: o.profile.email || undefined,
    to: c.email,
    subject: "Account statement from " + o.profile.name + " · " + job.currency,
    text: body,
    attachments: [
      {
        filename: "Statement-" + job.currency + "-" + today + ".pdf",
        content: await pdf(
          {
            org: job.org,
            buyer: c,
            seller: o.profile,
            number: "Statement-" + job.currency,
            date: today,
            currency: job.currency,
          },
          { statement: rows },
        ),
      },
    ],
  });
  await record(
    job.org,
    "Automation",
    "Sent statement",
    c.name,
    undefined,
    job.currency + " to " + c.email,
  );
  return "Sent";
}
export async function dispatch(job) {
  const o = await col("orgs").findOne({ _id: job.org });
  if (job.kind === "Statement") return statement(job, o);
  const d = await one("docs", job.org, job.invoice);
  const today = localDay(o?.profile.zone);
  if (
    d.state === "Void" ||
    d.state === "Draft" ||
    (job.kind === "Reminder" && (balance(d) <= 0 || d.kind !== "Invoice")) ||
    (job.kind === "Follow-up" &&
      (d.kind !== "Estimate" || d.state !== "Issued" || d.due < today))
  )
    return "Cancelled";
  const event = job.event && (await one("events", job.org, job.event));
  const title =
    job.kind + " " + (event?.number || d.number) + " from " + d.seller.name;
  const amount = money(d.currency, event?.amount ?? balance(d));
  if (job.channel === "WhatsApp") {
    if (!d.buyer.optIn) throw Error("Missing consent");
    const r = await fetch(
      "https://graph.facebook.com/" +
        env.WA_VERSION +
        "/" +
        env.WA_PHONE_ID +
        "/messages",
      {
        method: "POST",
        signal: AbortSignal.timeout(15000),
        headers: {
          Authorization: "Bearer " + env.WA_TOKEN,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: d.buyer.phone.replace(/\D/g, ""),
          type: "template",
          template: {
            name: env.WA_TEMPLATE,
            language: { code: env.WA_LANG || "en_US" },
            components: [
              {
                type: "body",
                parameters: [title, amount, link(d)].map((text) => ({
                  type: "text",
                  text,
                })),
              },
            ],
          },
        }),
      },
    );
    if (!r.ok) throw Error("WhatsApp rejected");
  } else {
    const message = await compose(o, job, d, event);
    await smtp.sendMail({
      from: env.MAIL_FROM,
      replyTo: d.seller.email || undefined,
      to: d.buyer.email,
      subject: message.subject || title,
      text: message.body,
      attachments: [
        {
          filename: (event?.number || d.number) + ".pdf",
          content: await pdf(d, { receipt: event }),
        },
      ],
    });
  }
  await record(
    job.org,
    "Automation",
    "Sent " + job.kind + (job.stage ? " (" + job.stage + ")" : ""),
    d.number,
    undefined,
    job.channel === "WhatsApp" ? "WhatsApp" : "Email to " + d.buyer.email,
  );
  return "Sent";
}
export async function runJobs() {
  for (let i = 0; i < 20; i++) {
    const j = await col("jobs").findOneAndUpdate(
      { state: { $in: ["Queued", "Sending"] }, run: { $lte: now() } },
      {
        $set: {
          state: "Sending",
          run: new Date(Date.now() + 300000).toISOString(),
        },
        $inc: { tries: 1 },
      },
      { sort: { run: 1 }, returnDocument: "after" },
    );
    if (!j) break;
    let state;
    try {
      state = await dispatch(j);
    } catch {
      state = j.tries < 3 ? "Queued" : "Failed";
    }
    await col("jobs").updateOne({ _id: j._id }, { $set: { state } });
  }
}
export async function schedule() {
  for await (const o of col("orgs").find({})) {
    const today = localDay(o.profile.zone),
      org = o._id;
    for await (const item of col("docs").find({
      org,
      state: "Issued",
      next: { $type: "string", $lte: today },
    })) {
      try {
        await tx(async (session) => {
          const d = await one("docs", org, item._id, session);
          if (!d.next || d.next !== item.next || d.state !== "Issued") return;
          const due = plus(
            d.next,
            (Date.parse(d.due) - Date.parse(d.date)) / 86400000,
          );
          const auto =
            d.autoSend && !!smtp && !!env.MAIL_FROM && !!d.buyer.email;
          const next = await saveDoc(
            o,
            "Recurring",
            { ...d, date: d.next, due, issue: auto, repeat: "" },
            session,
            null,
            { external: "repeat:" + d._id + ":" + d.next },
          );
          if (auto && next.buyer.email)
            await enqueue(org, next._id, "Invoice", session);
          await col("docs").updateOne(
            { _id: d._id },
            { $set: { next: nextDate(d.next, d.repeat, +d.date.slice(-2)) } },
            { session },
          );
        });
      } catch (e) {
        await record(
          org,
          "Automation",
          "Recurring billing needs review",
          item.number,
          undefined,
          e.status ? e.message : "Check server logs",
        );
      }
    }
    if (smtp && env.MAIL_FROM && o.profile.remind)
      for await (const d of col("docs").find({
        org,
        state: "Issued",
        kind: "Invoice",
        due: { $in: [3, 0, -3, -7].map((n) => plus(today, n)) },
      })) {
        if (balance(d) > 0 && d.buyer.email && !d.hold)
          await enqueue(org, d._id, "Reminder", undefined, {
            key: d._id + "-" + today,
            tone: d.due < today ? "professional" : "friendly",
          });
      }
    if (smtp && env.MAIL_FROM) await escalate(o, today);
  }
}
/* Escalating collections and estimate follow-ups driven by Settings → Automation.
   Each stage is sent once per document and recorded under docs.stages. */
export async function escalate(o, today) {
  const a = o.automation || {},
    org = o._id;
  if (a.escalate)
    for await (const d of col("docs").find({
      org,
      state: "Issued",
      kind: "Invoice",
      due: { $lt: today },
    })) {
      if (balance(d) <= 0 || !d.buyer.email || d.hold) continue;
      const late = Math.round(
        (Date.parse(today) - Date.parse(d.due)) / 86400000,
      );
      const stage =
        a.finalAfter && late >= a.finalAfter
          ? "Final"
          : a.firmAfter && late >= a.firmAfter
            ? "Firm"
            : "";
      if (!stage || d.stages?.[stage]) continue;
      const r = await col("docs").updateOne(
        { _id: d._id, ["stages." + stage]: { $exists: false } },
        {
          $set: {
            ["stages." + stage]: today,
            ...(stage === "Final" && !d.stages?.Firm
              ? { "stages.Firm": today }
              : {}),
          },
        },
      );
      if (r.modifiedCount)
        await enqueue(org, d._id, "Reminder", undefined, {
          key: d._id + "-" + stage,
          stage,
          tone: stage.toLowerCase(),
        });
    }
  if (a.statementDay > 0 && +today.slice(-2) === a.statementDay) {
    const month = today.slice(0, 7);
    const open = await col("docs")
      .aggregate([
        { $match: { org, kind: "Invoice", state: "Issued" } },
        {
          $project: {
            client: 1,
            currency: 1,
            due: { $subtract: ["$total", { $add: ["$paid", "$credited"] }] },
          },
        },
        { $match: { due: { $gt: 0 } } },
        { $group: { _id: { client: "$client", currency: "$currency" } } },
      ])
      .toArray();
    for (const { _id: g } of open) {
      const c = await col("clients").findOne({ org, _id: g.client });
      if (!c?.email) continue;
      await enqueue(org, "", "Statement", undefined, {
        key: "statement-" + g.client + "-" + g.currency + "-" + month,
        client: g.client,
        currency: g.currency,
      });
    }
  }
  if (a.estimateFollowUp > 0)
    for await (const d of col("docs").find({
      org,
      state: "Issued",
      kind: "Estimate",
      due: { $gte: today },
      date: { $lte: plus(today, -a.estimateFollowUp) },
      "stages.FollowUp": { $exists: false },
    })) {
      if (!d.buyer.email || d.correction) continue;
      const r = await col("docs").updateOne(
        { _id: d._id, "stages.FollowUp": { $exists: false } },
        { $set: { "stages.FollowUp": today } },
      );
      if (r.modifiedCount)
        await enqueue(org, d._id, "Follow-up", undefined, {
          key: d._id + "-followup",
          tone: "friendly",
        });
    }
}
export function worker() {
  let active = false,
    n = 0;
  const tick = async () => {
    if (active) return;
    active = true;
    try {
      await runJobs();
      if (n++ % 20 === 0) await schedule();
    } catch (e) {
      console.error("Automation error", e.name, e.code || e.status);
    } finally {
      active = false;
    }
  };
  tick();
  return setInterval(tick, 15000);
}
