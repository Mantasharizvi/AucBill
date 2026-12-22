import multer from "multer";
import { PDFDocument } from "pdf-lib";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import {
  text,
  one,
  id,
  col,
  check,
  tx,
  link,
  admin,
  env,
  write,
  snapshot,
  saveDoc,
  now,
  publicDoc,
  key,
  same,
  token,
  record,
} from "./core.js";
import { checkout, providers, free, enqueue } from "./finance.js";
import { pdf } from "./pdf.js";
import { ledger, balance, localDay, plus } from "../shared.js";
async function render(res, d, opts = {}) {
  res
    .type("application/pdf")
    .set(
      "Content-Disposition",
      'inline; filename="' + (opts.receipt?.number || d.number) + '.pdf"',
    )
    .send(await pdf(d, opts));
}
async function file(res, org, _id) {
  const a = await one("assets", org, _id);
  res
    .type(a.mime)
    .set("Content-Disposition", 'attachment; filename="' + a.name + '"')
    .send(Buffer.from(a.data.buffer));
}
async function convert(o, d, actor, session) {
  const date = localDay(o.profile.zone);
  return saveDoc(
    o,
    actor,
    {
      ...d,
      date,
      due: plus(date, o.profile.days),
      issue: false,
      kind: "Invoice",
      repeat: "",
    },
    session,
    null,
    { external: "estimate:" + d._id },
  );
}
export function portal(app) {
  app.use(
    "/public/:access",
    rateLimit({ windowMs: 60000, limit: 100 }),
    async (r, res, next) => {
      const access = r.params.access;
      const d = await col("docs").findOne({
        _id: access.split(".")[0],
        state: { $nin: ["Draft", "Void"] },
      });
      check(
        d && same(access, token(d)),
        "This link is invalid or no longer available",
        404,
      );
      r.d = d;
      r.o = await col("orgs").findOne({ _id: d.org });
      next();
    },
  );
  app.get("/public/:access", async (r, res) => {
    const d = r.d;
    const events = await col("events")
      .find(
        { org: d.org, invoice: d._id },
        { projection: { _id: 1, number: 1, type: 1, date: 1, amount: 1 } },
      )
      .toArray();
    if (!d.viewed)
      await col("docs").updateOne({ _id: d._id }, { $set: { viewed: now() } });
    res.json({
      d: publicDoc(d),
      events,
      providers: providers(r.o).filter(
        (x) => x !== "Razorpay" || d.currency === "INR",
      ),
    });
  });
  app.get("/public/:access/pdf", async (r, res) => render(res, r.d));
  app.get("/public/:access/file/:id", async (r, res) => {
    check(r.d.files.includes(r.params.id));
    await file(res, r.d.org, r.params.id);
  });
  app.get("/public/:access/receipt/:id", async (r, res) => {
    const e = await one("events", r.d.org, r.params.id);
    check(e.invoice === r.d._id);
    await render(res, r.d, { receipt: e });
  });
  app.post("/public/:access/pay", async (r, res) =>
    res.json(await checkout(r.o, r.d._id, r.body)),
  );
  app.post("/public/:access/respond", async (r, res) => {
    const choice = z
      .enum(["Accepted", "Declined", "Correction"])
      .parse(r.body.choice);
    await tx(async (session) => {
      const d = await one("docs", r.d.org, r.d._id, session);
      check(d.state === "Issued", "Document has changed");
      if (choice !== "Correction") {
        check(
          d.kind === "Estimate" && d.due >= localDay(r.o.profile.zone),
          "Estimate expired",
        );
        if (choice === "Accepted") await convert(r.o, d, "Client", session);
      }
      const message = text(500).parse(r.body.message);
      await col("docs").updateOne(
        { _id: d._id },
        {
          $set:
            choice === "Correction"
              ? { correction: message }
              : { state: choice },
        },
        { session },
      );
      await record(d.org, "Client", choice, d.number, session, message);
    });
    res.json({});
  });
}
export function documents(app) {
  app.post(
    "/api/upload",
    multer({ limits: { fileSize: 4 * 1024 * 1024, files: 1 } }).single("file"),
    async (r, res) => {
      write(r);
      check(r.file, "Select a file");
      const { buffer, mimetype: mime, originalname } = r.file;
      check(
        ["image/jpeg", "image/png", "application/pdf"].includes(mime),
        "Use PDF, PNG or JPEG",
      );
      try {
        if (mime === "application/pdf") {
          const doc = await PDFDocument.load(buffer);
          check(doc.getPageCount() > 0);
        } else {
          if (mime === "image/png")
            check(
              buffer.readUInt32BE(16) * buffer.readUInt32BE(20) <= 20000000,
            );
          const doc = await PDFDocument.create(),
            image = await (mime === "image/png"
              ? doc.embedPng(buffer)
              : doc.embedJpg(buffer));
          check(image.width * image.height <= 20000000);
        }
      } catch {
        check(false, "Use a valid unencrypted PDF or smaller image");
      }
      const a = {
        _id: id(),
        name: originalname.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(-90),
        org: r.org,
        mime,
        data: buffer,
      };
      await col("assets").insertOne(a);
      res.json({ _id: a._id, name: a.name });
    },
  );
  app.get("/api/file/:id", async (r, res) => file(res, r.org, r.params.id));
  app.post("/api/preview", async (r, res) => {
    let d;
    if (r.body.sample) {
      const style = r.body.style,
        buyer = {
          name: "Example client",
          email: "client@example.com",
          address: "42 Orchard Street",
        },
        seller = r.o.profile;
      const { design, validateAssets } = await import("./core.js");
      const safe = design.parse(style);
      await validateAssets(r.org, safe, []);
      const { calculate } = await import("../shared.js");
      d = {
        style: safe,
        buyer,
        seller,
        org: r.org,
        kind: "Invoice",
        fields: [],
        currency: seller.currency,
        date: localDay(seller.zone),
        due: plus(localDay(seller.zone), 14),
        discount: 0,
        paid: 0,
        credited: 0,
        terms: seller.terms,
        ...calculate([
          {
            name: "Professional services",
            rate: 125000,
            qty: 1,
            taxes: [{ name: "Tax", rate: 5 }],
          },
          { name: "Documentation", qty: 2, rate: 9500, taxes: [] },
        ]),
      };
    } else d = await snapshot(r.o, r.body);
    await render(res, { ...d, number: "PREVIEW-001" }, { preview: true });
  });
  app.post("/api/docs", async (r, res) => {
    write(r);
    const result = await tx(async (session) => {
      let extra = {};
      if (!r.body._id && r.body.submission) {
        const submission = key.parse(r.body.submission);
        const prior = await col("docs").findOne(
          { org: r.org, submission },
          { session },
        );
        if (prior) return prior;
        extra = { submission };
      }
      const old = r.body._id
        ? await one("docs", r.org, r.body._id, session)
        : null;
      return saveDoc(r.o, r.actor, r.body, session, old, extra);
    });
    res.json({ _id: result._id });
  });
  app.get("/api/docs/:id/pdf", async (r, res) =>
    render(res, await one("docs", r.org, r.params.id)),
  );
  app.get("/api/receipt/:id", async (r, res) => {
    const receipt = await one("events", r.org, r.params.id);
    await render(res, await one("docs", r.org, receipt.invoice), { receipt });
  });
  app.get("/api/statement/:id/:currency", async (r, res) => {
    const buyer = await one("clients", r.org, r.params.id);
    const { currency } = await import("./core.js"),
      unit = currency.parse(r.params.currency),
      q = { org: r.org, client: buyer._id, currency: unit };
    const rows = ledger(
      await col("docs").find(q).toArray(),
      await col("events").find(q).toArray(),
      buyer._id,
      unit,
    );
    await render(
      res,
      {
        org: r.org,
        buyer,
        seller: r.o.profile,
        number: "Statement-" + unit,
        date: localDay(r.o.profile.zone),
        currency: unit,
      },
      { statement: rows },
    );
  });
  app.post("/api/docs/:id/:action", async (r, res) => {
    write(r);
    const action = r.params.action;
    const out = await tx(async (session) => {
      const d = await one("docs", r.org, r.params.id, session);
      let patch = {},
        result = {};
      switch (action) {
        case "void":
          admin(r);
          check(
            ["Issued", "Draft"].includes(d.state) &&
              free(d) &&
              !(await col("events").findOne(
                { org: r.org, invoice: d._id },
                { session },
              )),
            "Cannot void a document with transactions or active checkout",
          );
          patch = { state: "Void", next: null };
          await col("entries").updateMany(
            { org: r.org, invoice: d._id },
            { $set: { invoice: "" } },
            { session },
          );
          break;
        case "stop":
          patch = { next: null };
          break;
        case "rotate":
          patch = { secret: id() };
          break;
        case "convert":
          check(d.state === "Issued" && d.kind === "Estimate");
          result = await convert(r.o, d, r.actor, session);
          patch = { state: "Accepted" };
          break;
        case "send": {
          check(d.state === "Issued", "Issue before sending");
          const channel = z
            .enum(["Email", "WhatsApp"])
            .parse(r.body.channel || "Email");
          if (channel === "Email")
            check(
              env.SMTP_HOST && env.MAIL_FROM && d.buyer.email,
              "Configure SMTP and client email",
            );
          else
            check(
              env.WA_TOKEN &&
                env.WA_PHONE_ID &&
                env.WA_TEMPLATE &&
                d.buyer.phone &&
                d.buyer.optIn,
              "Set up WhatsApp and record client consent first",
            );
          const run = r.body.run ? z.iso.datetime().parse(r.body.run) : now();
          const custom =
            text(150).parse(r.body.subject) && text(4000).parse(r.body.body)
              ? { subject: r.body.subject.trim(), body: r.body.body.trim() }
              : {};
          await enqueue(r.org, d._id, d.kind, session, {
            run,
            channel,
            ...custom,
          });
          break;
        }
        case "remind": {
          check(
            d.state === "Issued" && balance(d) > 0 && d.kind === "Invoice",
            "Reminders apply to unpaid issued invoices",
          );
          check(
            env.SMTP_HOST && env.MAIL_FROM && d.buyer.email,
            "Configure SMTP and client email",
          );
          const tone = z
            .enum(["friendly", "professional", "firm", "final"])
            .default("professional")
            .parse(r.body.tone);
          const custom =
            text(150).parse(r.body.subject) && text(4000).parse(r.body.body)
              ? { subject: r.body.subject.trim(), body: r.body.body.trim() }
              : {};
          await enqueue(r.org, d._id, "Reminder", session, {
            tone,
            stage: "Manual",
            ...custom,
          });
          break;
        }
        case "followup": {
          check(
            d.state === "Issued" && d.kind === "Estimate",
            "Follow-ups apply to open estimates",
          );
          check(
            env.SMTP_HOST && env.MAIL_FROM && d.buyer.email,
            "Configure SMTP and client email",
          );
          const custom =
            text(150).parse(r.body.subject) && text(4000).parse(r.body.body)
              ? { subject: r.body.subject.trim(), body: r.body.body.trim() }
              : {};
          await enqueue(r.org, d._id, "Follow-up", session, {
            tone: "friendly",
            stage: "Manual",
            ...custom,
          });
          break;
        }
        case "hold":
          check(d.kind === "Invoice", "Only invoices can be paused");
          patch = { hold: !d.hold };
          break;
        default:
          check(false, "Unknown action");
      }
      if (Object.keys(patch).length)
        await col("docs").updateOne(
          { _id: d._id },
          { $set: patch, $inc: { rev: 1 } },
          { session },
        );
      await record(r.org, r.actor, action, d.number, session);
      return { _id: result._id || d._id };
    });
    res.json(out);
  });
  app.post("/api/bulk/remind", async (r, res) => {
    write(r);
    check(env.SMTP_HOST && env.MAIL_FROM, "Configure SMTP first");
    const ids = z.array(key).min(1).max(100).parse(r.body.ids),
      tone = z
        .enum(["friendly", "professional", "firm", "final"])
        .default("professional")
        .parse(r.body.tone);
    let queued = 0,
      skipped = [];
    await tx(async (session) => {
      for (const _id of ids) {
        const d = await one("docs", r.org, _id, session);
        if (
          d.state !== "Issued" ||
          d.kind !== "Invoice" ||
          balance(d) <= 0 ||
          !d.buyer.email ||
          d.hold
        ) {
          skipped.push(d.number);
          continue;
        }
        await enqueue(r.org, d._id, "Reminder", session, {
          tone,
          stage: "Manual",
          key: d._id + "-manual-" + localDay(r.o.profile.zone),
        });
        queued++;
      }
      await record(
        r.org,
        r.actor,
        "Bulk reminders",
        queued + " queued",
        session,
        skipped.length ? "Skipped " + skipped.join(", ") : "",
      );
    });
    res.json({ queued, skipped });
  });
  app.post("/api/clients/import", async (r, res) => {
    write(r);
    const { person } = await import("./core.js");
    const rows = z.array(person).min(1).max(500).parse(r.body.rows);
    const existing = await col("clients")
      .find({ org: r.org }, { projection: { name: 1, email: 1 } })
      .toArray();
    const seen = new Set(
      existing.flatMap((c) =>
        [c.email?.toLowerCase(), c.name.toLowerCase()].filter(Boolean),
      ),
    );
    const fresh = [];
    for (const c of rows) {
      const k1 = c.email?.toLowerCase(),
        k2 = c.name.toLowerCase();
      if ((k1 && seen.has(k1)) || seen.has(k2)) continue;
      seen.add(k2);
      if (k1) seen.add(k1);
      fresh.push({ ...c, _id: id(), org: r.org, created: now() });
    }
    if (fresh.length) await col("clients").insertMany(fresh);
    await record(
      r.org,
      r.actor,
      "Imported clients",
      fresh.length +
        " added, " +
        (rows.length - fresh.length) +
        " duplicates skipped",
    );
    res.json({ added: fresh.length, skipped: rows.length - fresh.length });
  });
}
