import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { calculate, day, plus, ledger, localDay, presets } from "../shared.js";
import { PDFDocument } from "pdf-lib";
test("Discount before separate tax rounding and decimal quantity", () => {
  const t = calculate(
    [
      {
        qty: 1.5,
        rate: 1001,
        taxes: [
          { name: "CGST", rate: 9 },
          { name: "SGST", rate: 9 },
        ],
      },
    ],
    10,
  );
  assert.equal(t.subtotal, 1502);
  assert.equal(t.tax, 244);
  assert.equal(t.total, 1596);
});
test("MongoDB end-to-end", { skip: !process.env.TEST_MONGO_URI }, async (t) => {
  const uri = process.env.TEST_MONGO_URI;
  assert.match(uri, /\/aucbill_test(\?|$)/);
  Object.assign(process.env, {
    APP_URL: "http://localhost:5010",
    MONGO_URI: uri,
    APP_KEY: crypto.randomBytes(32).toString("hex"),
    ALLOW_SIGNUP: "true",
    SMTP_HOST: "smtp.invalid",
    MAIL_FROM: "test@example.com",
    STRIPE_SECRET: "sk_test_fake",
    STRIPE_CONNECT_WEBHOOK: crypto.randomBytes(32).toString("hex"),
    SAAS_PLANS: "false",
  });
  const { app } = await import("../server.js"),
    { init, mongo, id, col, db, token, nextDate } =
      await import("../api/core.js"),
    { schedule, smtp } = await import("../api/automation.js");
  let mail;
  smtp.sendMail = async (msg) => {
    mail = msg;
  };
  await init();
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const root = "http://127.0.0.1:" + server.address().port;
  t.after(async () => {
    server.close();
    await mongo.close();
  });
  let cookie = "",
    headers = {};
  async function api(path, data, expected = 200) {
    const raw = typeof data === "string" || data instanceof FormData;
    const res = await fetch(root + path, {
      method: data ? "POST" : "GET",
      headers: {
        cookie,
        "x-aucbill": "1",
        ...(data instanceof FormData
          ? {}
          : { "Content-Type": "application/json" }),
        ...headers,
      },
      body: !data ? undefined : raw ? data : JSON.stringify(data),
    });
    if (res.status !== expected)
      throw Error(
        path + " " + res.status + " " + (await res.text()).slice(0, 300),
      );
    if (res.headers.has("set-cookie"))
      cookie = res.headers.get("set-cookie").split(";")[0];
    if (res.headers.get("content-type").includes("application/pdf"))
      return PDFDocument.load(await res.arrayBuffer());
    return res.headers.get("content-type").includes("json")
      ? res.json()
      : res.text();
  }
  const user = () => ({
    email: id() + "@example.com",
    company: "Test Studio",
    currency: "CAD",
    zone: "UTC",
    password: id(),
  });
  await api("/auth/register", user());
  const first = cookie;
  const client = (
    await api("/api/clients", {
      name: "Sample Client",
      email: "customer@example.com",
    })
  )._id;
  const state = () => api("/api/state"),
    date = day(),
    input = {
      kind: "Invoice",
      template: "Classic",
      date,
      due: plus(date, 7),
      lines: [
        {
          name: "Consulting",
          qty: 2,
          rate: 1000,
          taxes: [{ name: "GST", rate: 5 }],
        },
      ],
      client,
      currency: "CAD",
      issue: true,
    };
  const save = async (overrides) =>
    (await api("/api/docs", { ...input, ...overrides }))._id;
  const bill = await save({}),
    b2 = await save({});
  const get = async (_id) => (await state()).docs.find((d) => d._id === _id);
  assert.equal((await get(bill)).total, 2100);
  assert.equal((await api("/api/docs/" + bill + "/pdf")).getPageCount(), 1);
  const pay = {
    date,
    request: id(),
    type: "Payment",
    method: "Cash",
    reference: "TX1",
    entries: [
      { invoice: bill, amount: 1000 },
      { invoice: b2, amount: 500 },
    ],
  };
  const [p] = await api("/api/transactions", pay);
  await api("/api/transactions", pay);
  assert.equal((await get(bill)).paid, 1000);
  assert.equal((await api("/api/receipt/" + p._id)).getPageCount(), 1);
  await api(
    "/api/transactions",
    {
      ...pay,
      request: id(),
      entries: [
        { invoice: b2, amount: 100 },
        { invoice: bill, amount: 2000 },
      ],
    },
    409,
  );
  assert.equal((await get(b2)).paid, 500);
  await api("/api/transactions", {
    ...pay,
    request: id(),
    type: "Refund",
    method: "External refund",
    payment: p._id,
    entries: [{ invoice: bill, amount: 200 }],
  });
  await api("/api/transactions", {
    ...pay,
    request: id(),
    type: "Credit",
    method: "Credit note",
    entries: [{ invoice: bill, amount: 300 }],
  });
  const s = await state();
  assert.equal(ledger(s.docs, s.events, client, "CAD").at(-1).balance, 2600);
  await api("/api/statement/" + client + "/CAD");
  const parallel = () =>
    api("/api/transactions", {
      ...pay,
      request: id(),
      entries: [{ invoice: bill, amount: 1000 }],
    });
  const results = await Promise.allSettled([parallel(), parallel()]);
  assert.equal(results.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal((await get(bill)).paid, 1800);
  await api("/api/docs/" + bill + "/void", {}, 400);
  const account = "/public/" + (await get(bill)).access;
  await api(account + "/history", {});
  const code = mail.text.match(/\d{6}/)[0];
  const verified = await api(account + "/history", { code });
  await api(account + "/history", { code }, 400);
  assert.equal(
    (
      await api(account + "/account", {
        session: verified.session,
        currency: "CAD",
      })
    ).rows.at(-1).balance,
    1600,
  );
  await api(account + "/account", {
    session: verified.session,
    currency: "CAD",
    pdf: true,
  });
  const estimate = await save({ kind: "Estimate", internal: "sensitive" });
  const path = "/public/" + (await get(estimate)).access;
  assert.ok(!(await api(path)).d.internal);
  await api(path + "/respond", { choice: "Accepted" });
  await api(path + "/respond", { choice: "Accepted" }, 400);
  assert.equal((await get(estimate)).state, "Accepted");
  await api("/api/docs/" + estimate + "/rotate", {});
  await api(path, null, 404);
  const draft = await save({ issue: false });
  await api("/public/" + (await get(draft)).access, null, 404);
  await api("/api/docs", { ...input, _id: draft, rev: 1 });
  await api("/api/docs", { ...input, _id: draft, rev: 1 }, 409);
  const long = await save({ lines: Array(90).fill(input.lines[0]) });
  assert.ok((await api("/api/docs/" + long + "/pdf")).getPageCount() > 2);
  const doc = await PDFDocument.create();
  doc.addPage().drawText("Your logo");
  const form = new FormData();
  form.append(
    "file",
    new Blob([await doc.save()], { type: "application/pdf" }),
    "letter.pdf",
  );
  const asset = await api("/api/upload", form);
  for (const style of presets)
    await api("/api/preview", {
      sample: true,
      style: { ...style, background: asset._id },
    });
  assert.equal(nextDate("2026-01-31", "Monthly", 31), "2026-02-28");
  await save({ date: plus(date, -7), repeat: "Weekly" });
  await schedule();
  await schedule();
  assert.equal(
    (await state()).docs.filter((d) => d.external?.startsWith("repeat:"))
      .length,
    1,
  );
  const secret = (await api("/api/key", {})).secret;
  headers = { authorization: "Bearer " + secret };
  const payload = {
    source: "aucwin",
    workspace: "xyz",
    record: "abc",
    client: { name: "Customer" },
    currency: "CAD",
    amount: 3000,
    service: "Immigration",
    project: "Project",
  };
  const lead = await api("/bridge", payload);
  assert.deepEqual(
    await api("/bridge", {
      ...payload,
      source: "oment",
      record: "proj",
      lead: "abc",
    }),
    lead,
  );
  await api(
    "/bridge",
    {
      ...payload,
      source: "oment",
      record: "proj",
      lead: "abc",
      milestone: "a",
    },
    409,
  );
  headers = {};
  await t.test(
    "AucWin sale and Oment project share one invoice and balance",
    async () => {
      const { default: connector } =
        await import("../integrations/connector.cjs");
      Object.assign(process.env, {
        AUCBILL_URL: root,
        AUCBILL_KEY: secret,
        AUCBILL_WORKSPACE_ID: "ws",
        AUCBILL_AUTO_DRAFT: "true",
        AUCBILL_CURRENCY: "CAD",
      });
      const sale = {
        _id: id(),
        workspace_id: "ws",
        name: "Test client",
        status: "sale_done",
        estimated_value: 500.8,
      };
      const project = {
        _id: id(),
        name: "Test service",
        aucwinLead: { leadId: sale._id, workspaceId: "ws", name: sale.name },
      };
      assert.throws(
        () => connector.leadData({ ...sale, workspace_id: "wrong" }, false),
        /workspace/,
      );
      await connector.auto(sale);
      await connector.auto(sale);
      const lookup = () => connector.send(connector.leadData(sale, true));
      const linked = await connector.project(project, "lookup");
      assert.deepEqual(linked, await lookup());
      assert.equal(linked.documents.length, 1);
      const row = linked.documents[0];
      assert.equal(row.total, 50080);
      assert.equal(row.status, "Draft");
      const draft = (await state()).docs.find((d) => d.number === row.number);
      await api("/api/docs", { ...draft, issue: true });
      await api("/api/transactions", {
        ...pay,
        request: id(),
        entries: [{ invoice: draft._id, amount: 12000 }],
      });
      const result = await lookup();
      assert.deepEqual(result, await connector.project(project, "lookup"));
      assert.equal(result.documents[0].due, 38080);
      assert.equal(result.documents[0].status, "Partial");
      const installments = {
        _id: id(),
        name: "Stages",
        clientName: "Test client",
        paymentSchedule: [
          { _id: "deposit", detail: "Deposit", paid: true, amountCents: 12000 },
          {
            _id: "final",
            detail: "Remaining",
            paid: false,
            amountCents: 38080,
          },
        ],
      };
      await assert.rejects(
        connector.project(installments, "draft", "deposit"),
        /unpaid/,
      );
      const created = await connector.project(installments, "draft", "final");
      assert.equal(created.documents[0].total, 38080);
      assert.deepEqual(
        created,
        await connector.project(installments, "draft", "final"),
      );
    },
  );
  const razor = await save({ currency: "INR" }),
    org = s.org,
    hook = id();
  await api("/api/razor", { id: "rzp_test_key", secret: id(), hook });
  const ref = id(),
    remote = "plink_abc";
  await col("checkout").insertOne({
    _id: ref,
    remote,
    org,
    provider: "Razorpay",
    invoice: razor,
    currency: "INR",
    amount: 2100,
    state: "Open",
    created: new Date().toISOString(),
  });
  await col("docs").updateOne(
    { _id: razor },
    {
      $set: {
        lock: { id: ref, until: new Date(Date.now() + 1800000).toISOString() },
      },
    },
  );
  const body = JSON.stringify({
    event: "payment_link.paid",
    payload: {
      payment_link: { entity: { id: remote, reference_id: ref } },
      payment: {
        entity: {
          amount: 2100,
          currency: "INR",
          status: "captured",
          id: "pay_" + ref,
          fee: 10,
        },
      },
    },
  });
  await api("/hooks/razorpay/" + org, body, 400);
  headers = {
    "x-razorpay-signature": crypto
      .createHmac("sha256", hook)
      .update(body)
      .digest("hex"),
  };
  await api("/hooks/razorpay/" + org, body);
  await api("/hooks/razorpay/" + org, body);
  assert.equal((await get(razor)).paid, 2100);
  headers = {};
  const stripeInvoice = await save({}),
    stripeId = "acct_" + id(),
    sid = id(),
    cs = "cs_" + id();
  const { stripe } = await import("../api/finance.js");
  await col("orgs").updateOne(
    { _id: org },
    { $set: { stripeId, stripeReady: true } },
  );
  await col("checkout").insertOne({
    _id: sid,
    remote: cs,
    org,
    provider: "Stripe",
    invoice: stripeInvoice,
    currency: "CAD",
    amount: 2100,
    state: "Open",
    created: new Date().toISOString(),
  });
  await col("docs").updateOne(
    { _id: stripeInvoice },
    {
      $set: {
        lock: { id: sid, until: new Date(Date.now() + 1800000).toISOString() },
      },
    },
  );
  const event = JSON.stringify({
    account: stripeId,
    type: "checkout.session.completed",
    data: {
      object: {
        id: cs,
        payment_status: "paid",
        amount_total: 2100,
        currency: "cad",
        payment_intent: "pi_" + id(),
        metadata: { aucbill: sid },
      },
    },
  });
  await api("/hooks/stripe", event, 400);
  headers = {
    "stripe-signature": stripe.webhooks.generateTestHeaderString({
      payload: event,
      secret: process.env.STRIPE_CONNECT_WEBHOOK,
    }),
  };
  await api("/hooks/stripe", event);
  await api("/hooks/stripe", event);
  assert.equal((await get(stripeInvoice)).paid, 2100);
  headers = {};
  await api("/auth/register", user());
  await api("/api/docs/" + bill + "/pdf", null, 404);
  await api("/api/docs", input, 404);
  assert.equal((await state()).docs.length, 0);
  cookie = first;
  assert.equal((await state()).org, s.org);
});
