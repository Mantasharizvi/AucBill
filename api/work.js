import { z } from "zod";
import {
  col,
  check,
  id,
  now,
  one,
  key,
  name,
  text,
  date,
  currency,
  asset,
  record,
  write,
  admin,
  env,
} from "./core.js";
import { enqueue } from "./finance.js";
import { localDay } from "../shared.js";

/* Time and expense entries. Hours are stored with three decimals; rate and
   amount are integer minor units. A billed entry carries the invoice id. */
export const entry = z
  .object({
    kind: z.enum(["Time", "Expense"]),
    client: z.union([key, z.literal("")]).default(""),
    project: text(),
    description: name,
    category: text(40),
    date,
    currency,
    hours: z.number().min(0).max(10000).default(0),
    rate: z.number().int().min(0).max(1e10).default(0),
    cost: z.number().int().min(0).max(1e13).default(0),
    markup: z.number().min(0).max(500).default(0),
    billable: z.boolean().default(true),
    receipt: asset,
    notes: text(600),
  })
  .refine(
    (e) => (e.kind === "Time" ? e.hours > 0 : e.cost >= 0),
    "Enter the hours worked",
  );
export const entryAmount = (e) =>
  e.kind === "Time"
    ? Math.round(e.hours * e.rate)
    : Math.round(e.cost * (1 + e.markup / 100));
export const entryLine = (e) =>
  e.kind === "Time"
    ? {
        name:
          e.description +
          (e.project ? " (" + e.project + ")" : "") +
          " · " +
          e.date,
        qty: +e.hours.toFixed(3),
        rate: e.rate,
        taxes: [],
      }
    : {
        name: e.description + " · " + e.date,
        qty: 1,
        rate: entryAmount(e),
        taxes: [],
      };
export async function linkEntries(org, ids, docId, session) {
  if (!ids?.length) return;
  for (const _id of ids) {
    const e = await one("entries", org, _id, session);
    check(
      !e.invoice || e.invoice === docId,
      "An entry is already billed on another document",
      409,
    );
  }
  await col("entries").updateMany(
    { org, _id: { $in: ids } },
    { $set: { invoice: docId } },
    { session },
  );
}
export function work(app) {
  app.post("/api/entries", async (r, res) => {
    write(r);
    const data = entry.parse(r.body);
    if (data.client) await one("clients", r.org, data.client);
    if (data.receipt) await one("assets", r.org, data.receipt);
    const _id = r.body._id ? key.parse(r.body._id) : id();
    const amount = entryAmount(data);
    if (r.body._id) {
      const old = await one("entries", r.org, _id);
      check(
        !old.invoice,
        "Billed entries cannot be edited. Void the invoice first.",
      );
      await col("entries").updateOne(
        { org: r.org, _id },
        { $set: { ...data, amount } },
      );
    } else
      await col("entries").insertOne({
        ...data,
        amount,
        _id,
        org: r.org,
        invoice: "",
        actor: r.actor,
        created: now(),
      });
    await record(
      r.org,
      r.actor,
      (r.body._id ? "Updated " : "Logged ") + data.kind.toLowerCase(),
      data.description,
    );
    res.json({ _id });
  });
  app.post("/api/entries/:id/delete", async (r, res) => {
    write(r);
    const e = await one("entries", r.org, r.params.id);
    check(!e.invoice, "Billed entries cannot be deleted");
    await col("entries").deleteOne({ org: r.org, _id: e._id });
    await record(
      r.org,
      r.actor,
      "Deleted " + e.kind.toLowerCase(),
      e.description,
    );
    res.json({});
  });
  /* Email an account statement to a client for one currency */
  app.post("/api/clients/:id/statement", async (r, res) => {
    write(r);
    const c = await one("clients", r.org, r.params.id);
    const unit = currency.parse(r.body.currency);
    check(
      env.SMTP_HOST && env.MAIL_FROM && c.email,
      "Configure SMTP and the client email first",
    );
    await enqueue(r.org, "", "Statement", undefined, {
      client: c._id,
      currency: unit,
      note: text(600).parse(r.body.note),
    });
    await record(r.org, r.actor, "Queued statement", c.name, undefined, unit);
    res.json({});
  });
  /* Owner backup: every record of the workspace as JSON, without binary assets. */
  app.get("/api/backup", async (r, res) => {
    admin(r);
    const org = r.org;
    const [clients, services, templates, docs, events, entries, audit, jobs] =
      await Promise.all(
        [
          "clients",
          "services",
          "templates",
          "docs",
          "events",
          "entries",
          "audit",
          "jobs",
        ].map((n) => col(n).find({ org }).sort({ created: 1 }).toArray()),
      );
    const assets = await col("assets")
      .find({ org }, { projection: { data: 0 } })
      .toArray();
    await record(org, r.actor, "Exported backup", "Workspace");
    res
      .set(
        "Content-Disposition",
        'attachment; filename="aucbill-backup-' +
          localDay(r.o.profile.zone) +
          '.json"',
      )
      .json({
        exported: now(),
        application: "AucBill",
        workspace: org,
        profile: r.o.profile,
        automation: r.o.automation || {},
        members: r.o.members.map((m) => ({ email: m.email, role: m.role })),
        clients,
        services,
        templates,
        docs: docs.map(({ secret, ...d }) => d),
        events,
        entries,
        audit,
        jobs,
        assets,
        note: "Uploaded files are not included. Download attachments and template artwork separately if needed.",
      });
  });
}
