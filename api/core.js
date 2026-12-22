import "dotenv/config";
import { MongoClient } from "mongodb";
import { z } from "zod";
import crypto from "node:crypto";
import { promisify } from "node:util";
import {
  presets,
  currencies,
  day,
  plus,
  localDay,
  calculate,
} from "../shared.js";
export const env = process.env,
  url = new URL(env.APP_URL || "http://localhost:5010").origin;
if (!/^[a-fA-F0-9]{64}$/.test(env.APP_KEY || ""))
  throw Error(
    "Run node setup.js or supply a permanent APP_KEY (64 hexadecimal characters)",
  );
if (!/^https:|^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(url))
  throw Error("Use HTTPS for remote access");
export const mongo = new MongoClient(env.MONGO_URI, {
    serverSelectionTimeoutMS: 8000,
  }),
  db = mongo.db(),
  col = (name) => db.collection(name);
export async function init() {
  await mongo.connect();
  const info = await db.admin().command({ hello: 1 });
  if (!info.setName && info.msg !== "isdbgrid")
    throw Error("Use MongoDB Atlas or a replica set. See README.");
  for (const [name, index, opts] of [
    ["codes", { expires: 1 }, { expireAfterSeconds: 0 }],
    ["users", { first: 1 }, { unique: true, sparse: true }],
    ["users", { email: 1 }, { unique: true }],
    ["sessions", { expires: 1 }, { expireAfterSeconds: 0 }],
    ["orgs", { "members.user": 1 }],
    ["orgs", { apiHash: 1 }, { unique: true, sparse: true }],
    ["docs", { org: 1, contract: 1 }],
    ["events", { org: 1, batch: 1 }],
    [
      "docs",
      { org: 1, submission: 1 },
      {
        unique: true,
        partialFilterExpression: { submission: { $type: "string" } },
      },
    ],
    ["docs", { org: 1, number: 1 }, { unique: true }],
    [
      "docs",
      { org: 1, external: 1 },
      {
        unique: true,
        partialFilterExpression: { external: { $type: "string" } },
      },
    ],
    ["docs", { org: 1, client: 1 }],
    ["docs", { next: 1 }],
    ["docs", { state: 1, due: 1 }],
    ["events", { org: 1, key: 1 }, { unique: true }],
    ["events", { org: 1, invoice: 1 }],
    ["audit", { org: 1, created: -1 }],
    ["jobs", { key: 1 }, { unique: true }],
    ["jobs", { state: 1, run: 1 }],
    ["checkout", { org: 1, invoice: 1 }],
    [
      "clients",
      { org: 1, source: 1 },
      {
        unique: true,
        partialFilterExpression: { source: { $type: "string" } },
      },
    ],
    ["entries", { org: 1, client: 1, invoice: 1 }],
    ...["services", "templates", "assets", "clients", "jobs"].map((n) => [
      n,
      { org: 1 },
    ]),
  ])
    await col(name).createIndex(index, opts);
}
export const tx = (fn) =>
  mongo.withSession((session) =>
    session.withTransaction(() => fn(session), {
      writeConcern: { w: "majority" },
      readConcern: { level: "snapshot" },
    }),
  );
export const id = () => crypto.randomBytes(16).toString("hex"),
  now = () => new Date().toISOString(),
  hash = (s) => crypto.createHash("sha256").update(s).digest("hex");
export const check = (ok, message = "Invalid request", status = 400) => {
  if (!ok) throw Object.assign(Error(message), { status });
};
export const same = (a, b) =>
  typeof a === "string" &&
  typeof b === "string" &&
  crypto.timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));
export async function password(pass, salt = id()) {
  return (
    salt +
    "." +
    (
      await promisify(crypto.scrypt)(pass, salt, 64, {
        N: 32768,
        maxmem: 67108864,
      })
    ).toString("hex")
  );
}
const master = Buffer.from(env.APP_KEY, "hex");
export function seal(value) {
  const nonce = crypto.randomBytes(12),
    c = crypto.createCipheriv("aes-256-gcm", master, nonce);
  return Buffer.concat([
    nonce,
    c.update(value),
    c.final(),
    c.getAuthTag(),
  ]).toString("base64");
}
export function unseal(value) {
  const b = Buffer.from(value, "base64"),
    c = crypto.createDecipheriv("aes-256-gcm", master, b.subarray(0, 12));
  c.setAuthTag(b.subarray(-16));
  return Buffer.concat([c.update(b.subarray(12, -16)), c.final()]).toString();
}
export const token = (d) =>
  d._id +
  "." +
  crypto
    .createHmac("sha256", master)
    .update("access/" + d._id + "/" + d.secret)
    .digest("base64url");
export const link = (d) => url + "/p/" + token(d);
export const text = (len = 220) => z.string().trim().max(len).default(""),
  name = z.string().trim().min(1).max(160),
  key = z.string().regex(/^[a-f0-9]{32}$/),
  asset = z.union([key, z.literal("")]).default(""),
  currency = z.enum(currencies),
  date = z.iso.date();
const rate = z.number().int().min(0).max(1e10);
export const person = z.object({
  name,
  email: z.union([z.email().max(250), z.literal("")]).default(""),
  phone: text(32),
  address: text(600),
  taxId: text(80),
  company: text(),
  optIn: z.boolean().default(false),
});
export const settings = person.extend({
  currency,
  prefix: z.string().regex(/^[A-Z0-9-]{1,10}$/),
  zone: z.string().refine((z) => {
    try {
      localDay(z);
      return true;
    } catch {
      return false;
    }
  }),
  terms: text(1200),
  bank: text(500),
  template: text(),
  remind: z.boolean(),
  days: z.number().int().min(0).max(365),
});
export const service = z.object({
  name,
  rate,
  currency,
  taxes: z
    .array(z.object({ name: name.max(30), rate: z.number().min(0).max(100) }))
    .max(3)
    .default([]),
});
export const line = service
  .omit({ currency: true })
  .extend({ qty: z.number().min(0.001).max(100000) });
export const design = z.object({
  name,
  color: z.string().regex(/^#[\da-f]{6}$/i),
  layout: z.enum(["line", "band", "plain"]),
  font: z.enum(["Inter", "Serif", "Mono"]),
  paper: z.enum(["A4", "Letter"]),
  top: z.number().min(20).max(250),
  bottom: z.number().min(20).max(185),
  margin: z.number().min(20).max(75),
  opacity: z.number().min(5).max(100),
  watermark: text(36),
  logo: asset,
  background: asset,
  signature: asset,
  logoX: z.number().min(0).max(500),
  logoY: z.number().min(0).max(670),
  logoWidth: z.number().min(30).max(170),
  signatureX: z.number().min(20).max(480),
  showQR: z.boolean(),
  showTax: z.boolean(),
  showQty: z.boolean(),
  showLogo: z.boolean(),
  showSeller: z.boolean(),
  repeat: z.boolean(),
  note: text(400),
  size: z.number().min(8).max(12),
  gap: z.number().min(4).max(45),
});
export const form = z
  .object({
    kind: z.enum(["Invoice", "Estimate"]),
    client: key,
    currency,
    date,
    due: date,
    lines: z.array(line).min(1).max(150),
    discount: z.number().min(0).max(100).default(0),
    template: text(),
    terms: text(1200),
    notes: text(1200),
    internal: text(1000),
    project: text(),
    fields: z
      .array(z.object({ label: name.max(40), value: name }))
      .max(12)
      .default([]),
    files: z.array(key).max(5).default([]),
    repeat: z
      .enum(["", "Weekly", "Monthly", "Quarterly", "Yearly"])
      .default(""),
    autoSend: z.boolean().default(false),
    entries: z.array(key).max(200).default([]),
  })
  .refine(
    (d) => d.due >= d.date,
    "Due date must be on or after the document date",
  );
export async function one(collection, org, _id, session) {
  const item = await col(collection).findOne(
    { org, _id: key.parse(_id) },
    { session },
  );
  check(item, "Record not found", 404);
  return item;
}
export async function record(
  org,
  actor,
  action,
  subject,
  session,
  detail = "",
) {
  await col("audit").insertOne(
    { _id: id(), org, actor, action, subject, detail, created: now() },
    { session },
  );
}
export async function serial(org, group, session) {
  const data = await col("orgs").findOneAndUpdate(
    { _id: org },
    { $inc: { ["seq." + group]: 1 } },
    { session, returnDocument: "after" },
  );
  return (
    (group === "Invoice"
      ? data.profile.prefix
      : { Estimate: "EST", Payment: "RCPT", Refund: "RF", Credit: "CN" }[
          group
        ]) +
    "-" +
    String(data.seq[group]).padStart(5, "0")
  );
}
export async function validateAssets(org, style, files, session) {
  for (const field of ["background", "signature", "logo"])
    if (style[field]) {
      const a = await one("assets", org, style[field], session);
      check(
        field === "background" || a.mime !== "application/pdf",
        "Upload a PNG or JPEG for logo or signature",
      );
    }
  for (const f of files) await one("assets", org, f, session);
}
export async function snapshot(o, input, session, custom) {
  const data = form.parse(input),
    org = o._id;
  const buyer = await one("clients", org, data.client, session);
  const style = custom
    ? design.parse(custom)
    : presets.find((x) => x.name === data.template) ||
      (await one("templates", org, data.template, session));
  await validateAssets(org, style, data.files, session);
  const amounts = calculate(data.lines, data.discount);
  check(amounts.total <= 1e13, "Invoice total too large");
  return {
    ...data,
    ...amounts,
    buyer: person.parse(buyer),
    seller: o.profile,
    style: design.parse(style),
    org,
    paid: 0,
    credited: 0,
  };
}
export function nextDate(d, frequency, anchor) {
  if (!frequency) return null;
  if (frequency === "Weekly") return plus(d, 7);
  let dt = new Date(d);
  dt.setUTCDate(1);
  dt.setUTCMonth(
    dt.getUTCMonth() + { Monthly: 1, Quarterly: 3, Yearly: 12 }[frequency],
  );
  dt.setUTCDate(
    Math.min(
      anchor,
      new Date(
        Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0),
      ).getUTCDate(),
    ),
  );
  return day(dt);
}
export async function saveDoc(o, actor, input, session, old, extra = {}) {
  const data = await snapshot(o, input, session);
  if (old?.contract)
    check(
      data.client === old.client && data.currency === old.currency,
      "Linked drafts must retain their original client and currency.",
    );
  if (old)
    check(
      old.state === "Draft" && old.kind === data.kind && old.rev === input.rev,
      "This draft changed. Refresh before editing.",
      409,
    );
  if (input.issue)
    check(data.total > 0, "Enter a positive amount before issuing");
  if (input.issue && data.kind === "Invoice" && env.SAAS_PLANS === "true") {
    const { plan } = await import("./plans.js");
    const cap = plan(o).invoices,
      month = localDay(o.profile.zone).slice(0, 7);
    const org = await col("orgs").findOneAndUpdate(
      { _id: o._id },
      { $inc: { ["usage." + month]: 1 } },
      { session, returnDocument: "after" },
    );
    check(
      !cap || org.usage[month] <= cap,
      "Monthly invoice limit reached. Review your plan.",
      409,
    );
  }
  const d = {
    ...old,
    ...data,
    _id: old?._id || id(),
    number: old?.number || (await serial(o._id, data.kind, session)),
    created: old?.created || now(),
    author: old?.author || actor,
    rev: (old?.rev || 0) + 1,
    state: input.issue ? "Issued" : "Draft",
    secret: old?.secret || id(),
    ...extra,
  };
  if (d.repeat && d.kind === "Invoice" && input.issue)
    d.next = nextDate(d.date, d.repeat, +d.date.slice(-2));
  if (old)
    await col("docs").replaceOne({ _id: d._id, org: o._id }, d, { session });
  else await col("docs").insertOne(d, { session });
  if (old?.entries?.length)
    await col("entries").updateMany(
      { org: o._id, invoice: d._id, _id: { $nin: d.entries } },
      { $set: { invoice: "" } },
      { session },
    );
  if (d.entries.length) {
    const { linkEntries } = await import("./work.js");
    await linkEntries(o._id, d.entries, d._id, session);
  }
  await record(
    o._id,
    actor,
    d.state === "Issued" ? "Issued" : old ? "Edited draft" : "Created draft",
    d.number,
    session,
  );
  return d;
}
export const publicDoc = ({
  secret,
  internal,
  external,
  org,
  author,
  contract,
  lock,
  submission,
  stages,
  hold,
  ...d
}) => ({ ...d, access: token({ secret, _id: d._id }) });
export const safeDoc = (d) => ({
  ...publicDoc(d),
  internal: d.internal,
  author: d.author,
  external: d.external,
  stages: d.stages || {},
  hold: !!d.hold,
});
export const admin = (r) =>
  check(r.role === "Owner", "Owner access required", 403);
export const write = (r) => check(r.role !== "Viewer", "Read-only access", 403);
