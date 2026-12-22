import { z } from "zod";
import {
  hash,
  check,
  col,
  tx,
  person,
  name,
  currency,
  saveDoc,
  id,
  now,
  url,
} from "./core.js";
import { balance, status, localDay, plus } from "../shared.js";
const ref = z.string().regex(/^[a-zA-Z0-9_-]{1,90}$/);
const payload = z.object({
  source: z.enum(["aucwin", "oment"]),
  record: ref,
  workspace: ref.optional(),
  lead: ref.optional(),
  client: person,
  project: name,
  service: name,
  currency,
  amount: z.number().int().min(0).max(1e10),
  milestone: ref.optional(),
  lookup: z.boolean().default(false),
});
export function bridge(app) {
  app.post("/bridge", async (r, res) => {
    const auth = r.get("authorization") || "";
    check(/^Bearer [a-f0-9]{64}$/.test(auth), "Invalid connector", 401);
    const o = await col("orgs").findOne({ apiHash: hash(auth.slice(7)) });
    check(o, "Invalid connector", 401);
    const a = payload.parse(r.body),
      org = o._id,
      today = localDay(o.profile.zone);
    if (a.source === "aucwin") check(a.workspace, "Missing workspace");
    const base =
      a.source === "aucwin" || a.lead
        ? "lead:" + a.workspace + ":" + (a.lead || a.record)
        : "project:" + a.record;
    const external = base + ":" + (a.milestone || "full");
    const rows = await tx(async (session) => {
      const old = await col("docs")
        .find({ org, contract: base }, { session })
        .toArray();
      if (a.lookup || old.some((x) => x.external === external)) return old;
      if (a.milestone)
        check(
          !old.some(
            (x) =>
              x.state !== "Void" &&
              x.lines[0].name === a.service &&
              x.lines[0].rate === a.amount,
          ),
          "A matching installment already exists. Give each installment a distinct description.",
          409,
        );
      check(
        !old.some(
          (x) =>
            x.state !== "Void" &&
            (!a.milestone || x.external === base + ":full"),
        ),
        "A full invoice and installment invoices cannot coexist. Review existing billing first.",
        409,
      );
      let client = await col("clients").findOne(
        { org, source: base },
        { session },
      );
      if (!client) {
        client = { ...a.client, source: base, _id: id(), org, created: now() };
        await col("clients").insertOne(client, { session });
      }
      const d = await saveDoc(
        o,
        a.source,
        {
          client: client._id,
          currency: a.currency,
          kind: "Invoice",
          date: today,
          due: plus(today, o.profile.days),
          lines: [{ name: a.service, rate: a.amount, qty: 1 }],
          project: a.project,
          terms: o.profile.terms,
          template: o.profile.template,
        },
        session,
        null,
        { external, contract: base },
      );
      return [...old, d];
    });
    res.json({
      documents: rows.map((d) => ({
        number: d.number,
        status: status(d, today),
        currency: d.currency,
        total: d.total,
        received: d.paid,
        due: d.state === "Issued" ? balance(d) : 0,
        milestone: d.external.split(":").at(-1),
        url: url + "/#doc/" + d._id,
      })),
    });
  });
}
