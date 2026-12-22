import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  parseInvoiceText,
  matchStatement,
  parseStatement,
  clientMetrics,
  aging,
  insights,
  matchName,
  predictPayment,
} from "../shared.js";

const clients = [
  { _id: "c1", name: "Acme Inc", email: "ap@acme.com", company: "Acme Inc" },
  { _id: "c2", name: "Ravi Kumar", email: "", company: "" },
  { _id: "c3", name: "Northern Lights Consulting", email: "", company: "" },
];
const services = [
  {
    _id: "s1",
    name: "Consulting",
    rate: 15000,
    currency: "CAD",
    taxes: [{ name: "GST", rate: 5 }],
  },
  { _id: "s2", name: "Filing fee", rate: 8500, currency: "CAD", taxes: [] },
];
const doc = (o) => ({
  _id: o._id,
  kind: "Invoice",
  state: "Issued",
  client: "c1",
  currency: "CAD",
  number: "INV-00001",
  buyer: { name: "Acme Inc" },
  date: "2026-11-01",
  due: "2026-11-15",
  created: "2026-11-01T10:00:00.000Z",
  total: 100000,
  paid: 0,
  credited: 0,
  lines: [],
  ...o,
});

test("Natural-language invoice parsing without an AI provider", () => {
  const r = parseInvoiceText(
    "Invoice Acme Inc for 12 hours of consulting at 150 and a filing fee of 85 CAD, due in 30 days, project Visa renewal",
    { clients, services, currency: "CAD", today: "2026-12-01", days: 14 },
  );
  assert.equal(r.kind, "Invoice");
  assert.equal(r.client, "c1");
  assert.equal(r.currency, "CAD");
  assert.equal(r.due, "2026-12-31");
  assert.equal(r.project, "Visa renewal");
  assert.equal(r.lines.length, 2);
  assert.equal(r.lines[0].name, "Consulting");
  assert.equal(r.lines[0].qty, 12);
  assert.equal(r.lines[0].rate, 15000);
  assert.deepEqual(r.lines[0].taxes, [{ name: "GST", rate: 5 }]);
  assert.equal(r.lines[1].name, "Filing fee");
  assert.equal(r.lines[1].rate, 8500);
  assert.equal(r.warnings.length, 0);
});
test("Parser recognises estimates, unknown clients and the default due date", () => {
  const r = parseInvoiceText(
    "Quote for Globex Corporation: website design 2,500 USD",
    {
      clients,
      services,
      currency: "CAD",
      today: "2026-12-01",
      days: 14,
    },
  );
  assert.equal(r.kind, "Estimate");
  assert.equal(r.client, "");
  assert.equal(r.clientName, "Globex Corporation");
  assert.equal(r.currency, "USD");
  assert.equal(r.due, "2026-12-15");
  assert.equal(r.lines.length, 1);
  assert.equal(r.lines[0].rate, 250000);
  assert.match(r.warnings[0], /Globex/);
});
test("Fuzzy client matching", () => {
  assert.equal(
    matchName("payment from NORTHERN LIGHTS CONSULTING LTD", clients)._id,
    "c3",
  );
  assert.equal(matchName("ravi kumar upi", clients)._id, "c2");
  assert.equal(matchName("nothing here", clients), null);
});
test("Bank statement parsing and matching", () => {
  const rows = parseStatement(
    [
      "Date,Description,Amount",
      '2026-11-20,"INTERAC E-TRANSFER ACME INC",1,000.00',
      "21/11/2026\tUPI/RAVI KUMAR/INV-00002\t250.00",
      "2026-11-22, Unknown payer, 77.00",
      "2026-11-23, Refund to vendor, -40.00",
    ].join("\n"),
  );
  assert.equal(rows.length, 3);
  assert.equal(rows[0].amount, 1000);
  assert.equal(rows[1].date, "2026-11-21");
  const docs = [
    doc({ _id: "d1" }),
    doc({
      _id: "d2",
      number: "INV-00002",
      client: "c2",
      buyer: { name: "Ravi Kumar" },
      total: 25000,
    }),
  ];
  const m = matchStatement(rows, docs, clients, "2026-12-01");
  assert.equal(m[0].match.invoice, "d1");
  assert.ok(m[0].match.confidence >= 70);
  assert.equal(m[0].match.allocate, 100000);
  assert.equal(m[1].match.invoice, "d2");
  assert.match(m[1].match.why, /invoice number/);
  assert.equal(m[2].match, null);
});
test("Client metrics, risk score and aging buckets", () => {
  const docs = [
    doc({ _id: "d1", paid: 100000 }),
    doc({
      _id: "d2",
      number: "INV-00002",
      date: "2026-10-01",
      due: "2026-10-15",
    }),
    doc({
      _id: "d3",
      number: "INV-00003",
      date: "2026-11-20",
      due: "2026-12-20",
      total: 50000,
    }),
  ];
  const events = [
    {
      _id: "e1",
      invoice: "d1",
      type: "Payment",
      amount: 100000,
      date: "2026-11-30",
      currency: "CAD",
      client: "c1",
    },
  ];
  const m = clientMetrics(docs, events, "c1", "CAD", "2026-12-01");
  assert.equal(m.invoices, 3);
  assert.equal(m.settled, 1);
  assert.equal(m.avgDays, 29);
  assert.equal(m.onTime, 0);
  assert.equal(m.outstanding, 150000);
  assert.equal(m.overdueAmount, 100000);
  assert.equal(m.worst, 47);
  assert.equal(m.risk, "High");
  const a = aging(docs, "2026-12-01");
  assert.equal(a[0].amount, 50000);
  assert.equal(a[2].amount, 100000);
  assert.equal(predictPayment(docs[2], m), "2026-12-19");
  const list = insights(docs, events, clients, "CAD", "2026-12-01");
  assert.ok(list.some((x) => /overdue/.test(x.title)));
  assert.ok(list.some((x) => /high collection risk/.test(x.title)));
});
test("Message templates keep amount and link, and the API wires up without a database", async () => {
  Object.assign(process.env, {
    APP_URL: "http://localhost:5010",
    MONGO_URI: "mongodb://127.0.0.1:1/aucbill_test?replicaSet=rs0",
    APP_KEY: crypto.randomBytes(32).toString("hex"),
  });
  const { templateMessage, aiReady } = await import("../api/ai.js");
  const { link } = await import("../api/core.js");
  const d = {
    ...doc({ _id: "a".repeat(32), secret: "b".repeat(32) }),
    seller: { name: "Stanstead", email: "hi@example.com" },
    lines: [{ name: "Consulting" }],
  };
  for (const [kind, stage, tone] of [
    ["Reminder", "", "friendly"],
    ["Reminder", "Firm", "firm"],
    ["Reminder", "Final", "final"],
    ["Follow-up", "", "friendly"],
    ["Receipt", "Settled", ""],
    ["Invoice", "", ""],
  ]) {
    const m = templateMessage({
      kind,
      stage,
      tone,
      d,
      daysLate: 12,
      event:
        kind === "Receipt" ? { amount: 100000, number: "RCPT-00001" } : null,
    });
    assert.ok(m.subject.length > 5, kind);
    assert.ok(m.body.includes(link(d)), kind + " link");
    assert.ok(m.body.includes("CAD"), kind + " amount");
  }
  assert.equal(aiReady(), false);
  const { app } = await import("../server.js");
  assert.ok(app._router || app.router);
});
test("Time and expense entries compute amounts and invoice lines", async () => {
  const { entry, entryAmount, entryLine } = await import("../api/work.js");
  const t = entry.parse({
    kind: "Time",
    description: "Consultation",
    date: "2026-12-01",
    currency: "CAD",
    hours: 1.5,
    rate: 15000,
  });
  assert.equal(entryAmount(t), 22500);
  assert.deepEqual(entryLine(t), {
    name: "Consultation · 2026-12-01",
    qty: 1.5,
    rate: 15000,
    taxes: [],
  });
  const x = entry.parse({
    kind: "Expense",
    description: "Courier",
    date: "2026-12-01",
    currency: "CAD",
    cost: 2000,
    markup: 10,
  });
  assert.equal(entryAmount(x), 2200);
  assert.equal(entryLine(x).rate, 2200);
  assert.throws(() =>
    entry.parse({
      kind: "Time",
      description: "x",
      date: "2026-12-01",
      currency: "CAD",
      hours: 0,
    }),
  );
});
