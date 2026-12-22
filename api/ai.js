import { z } from "zod";
import { rateLimit } from "express-rate-limit";
import { env, col, check, record, one, write, link, key } from "./core.js";
import {
  balance,
  status,
  money,
  localDay,
  plus,
  sum,
  currencies,
  parseInvoiceText,
  matchName,
  matchStatement,
  parseStatement,
  clientMetrics,
  insights,
  aging,
  predictPayment,
} from "../shared.js";

/* ------------------------------------------------------------------ */
/* Provider adapter. Works with Anthropic, OpenAI, or any OpenAI-compatible
   endpoint such as Ollama, LM Studio, Groq, Mistral or Azure gateways.      */
/* ------------------------------------------------------------------ */
export const provider = (env.AI_PROVIDER || "").toLowerCase();
export const aiReady = () =>
  !!(provider && (env.AI_API_KEY || provider === "ollama"));
const models = {
  anthropic: "claude-sonnet-5-6",
  openai: "gpt-4o-mini",
  ollama: "llama3.1",
};
export const model = env.AI_MODEL || models[provider] || "gpt-4o-mini";
let spend = { day: "", calls: 0 };
const dailyCap = Number(env.AI_DAILY_LIMIT) || 400;
export async function complete({
  system,
  prompt,
  json = false,
  maxTokens = 900,
  temperature = 0.3,
}) {
  check(
    aiReady(),
    "AI assistant is not configured. Set AI_PROVIDER and AI_API_KEY.",
    503,
  );
  const today = new Date().toISOString().slice(0, 10);
  if (spend.day !== today) spend = { day: today, calls: 0 };
  check(spend.calls < dailyCap, "Daily AI request limit reached", 429);
  spend.calls++;
  const signal = AbortSignal.timeout(Number(env.AI_TIMEOUT) || 40000);
  let out = "";
  if (provider === "anthropic") {
    const r = await fetch(
      (env.AI_BASE_URL || "https://api.anthropic.com") + "/v1/messages",
      {
        method: "POST",
        signal,
        headers: {
          "x-api-key": env.AI_API_KEY,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          temperature,
          system,
          messages: [{ role: "user", content: prompt }],
        }),
      },
    );
    const data = await r.json().catch(() => ({}));
    check(
      r.ok,
      "AI provider rejected the request: " + (data.error?.message || r.status),
      502,
    );
    out = (data.content || []).map((c) => c.text || "").join("");
  } else {
    const base =
      env.AI_BASE_URL ||
      (provider === "ollama"
        ? "http://127.0.0.1:11434/v1"
        : "https://api.openai.com/v1");
    const r = await fetch(base.replace(/\/$/, "") + "/chat/completions", {
      method: "POST",
      signal,
      headers: {
        Authorization: "Bearer " + (env.AI_API_KEY || "ollama"),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model,
        temperature,
        max_tokens: maxTokens,
        ...(json ? { response_format: { type: "json_object" } } : {}),
        messages: [
          { role: "system", content: system },
          { role: "user", content: prompt },
        ],
      }),
    });
    const data = await r.json().catch(() => ({}));
    check(
      r.ok,
      "AI provider rejected the request: " + (data.error?.message || r.status),
      502,
    );
    out = data.choices?.[0]?.message?.content || "";
  }
  if (!json) return out.trim();
  const m = out.match(/\{[\s\S]*\}/);
  check(m, "AI returned no structured result", 502);
  try {
    return JSON.parse(m[0]);
  } catch {
    check(false, "AI returned malformed JSON", 502);
  }
}

/* ------------------------------------------------------------------ */
/* Message composition: reminders, follow-ups, receipts, thank-you notes.
   Always returns usable text; the model is used only to personalise.   */
/* ------------------------------------------------------------------ */
const tones = {
  friendly: "warm, light and courteous, assuming the client simply forgot",
  professional: "neutral, concise and businesslike",
  firm: "polite but firm, making clear that the account is past due and needs attention this week",
  final:
    "formal final notice, stating that the account will be escalated if it stays unpaid, without threats or legal claims",
};
export function templateMessage({
  kind,
  stage,
  tone = "professional",
  d,
  event,
  daysLate = 0,
}) {
  const amount = money(d.currency, event?.amount ?? balance(d)),
    url = link(d),
    who = d.buyer.name,
    seller = d.seller.name,
    ref = d.number;
  const sign =
    "\n\n" +
    seller +
    (d.seller.email ? "\n" + d.seller.email : "") +
    (d.seller.phone ? "\n" + d.seller.phone : "");
  let subject, body;
  switch (kind) {
    case "Reminder": {
      if (stage === "Final" || tone === "final") {
        subject = "Final notice: " + ref + " is " + daysLate + " days overdue";
        body = `Dear ${who},\n\nDespite earlier reminders, invoice ${ref} for ${amount} remains unpaid and is now ${daysLate} days past its due date of ${d.due}.\n\nPlease settle the balance within 5 business days using the secure link below. If payment has already been made, send us the reference so we can update your account. If we do not hear from you, the account will be placed on hold and escalated.\n\n${url}`;
      } else if (stage === "Firm" || tone === "firm") {
        subject = "Payment overdue: " + ref + " (" + amount + ")";
        body = `Dear ${who},\n\nOur records show that invoice ${ref} for ${amount} was due on ${d.due} and is now ${daysLate} days overdue.\n\nWe would appreciate payment this week. You can view the invoice and pay securely here:\n\n${url}\n\nIf you have a question about the invoice, or if payment is already on its way, please reply so we can note it on your account.`;
      } else if (daysLate > 0) {
        subject = "Reminder: " + ref + " was due on " + d.due;
        body = `Hello ${who},\n\nA quick reminder that invoice ${ref} for ${amount} was due on ${d.due}. We understand things get busy, so here is the secure link to review and pay:\n\n${url}\n\nIf you have already sent payment, thank you, and please ignore this note.`;
      } else {
        subject =
          "Upcoming: " +
          ref +
          " is due " +
          (daysLate === 0 ? "today" : "on " + d.due);
        body = `Hello ${who},\n\nThis is a friendly reminder that invoice ${ref} for ${amount} is due ${daysLate === 0 ? "today" : "on " + d.due}. You can view and pay it here:\n\n${url}\n\nThank you for your business.`;
      }
      break;
    }
    case "Follow-up":
      subject = "Following up on estimate " + ref;
      body = `Hello ${who},\n\nI wanted to check whether you had a chance to review estimate ${ref} for ${amount}. It stays valid until ${d.due}.\n\nYou can accept it, decline it or request a change directly from this link:\n\n${url}\n\nHappy to answer any questions or adjust the scope.`;
      break;
    case "Receipt":
      subject = "Receipt " + (event?.number || "") + " for " + ref;
      body =
        stage === "Settled"
          ? `Hello ${who},\n\nThank you. Your payment of ${amount} has been received and invoice ${ref} is now fully settled. The receipt is attached and your account shows no outstanding balance for this invoice.\n\nWe appreciate your prompt payment and look forward to working with you again.\n\n${url}`
          : `Hello ${who},\n\nWe have received your payment of ${amount} towards invoice ${ref}. The receipt is attached. The remaining balance on this invoice is ${money(d.currency, balance(d))}.\n\n${url}`;
      break;
    default:
      subject = kind + " " + ref + " from " + seller;
      body = `Hello ${who},\n\n${kind} ${ref} for ${amount} is attached. You can also view it, download the PDF or pay online here:\n\n${url}\n\n${d.kind === "Estimate" ? "The estimate stays valid until " + d.due + "." : "Payment is due by " + d.due + "."}`;
  }
  return { subject, body: body + sign };
}
export async function compose(o, job, d, event) {
  const today = localDay(o.profile.zone);
  const daysLate = Math.round(
    (Date.parse(today) - Date.parse(d.due)) / 86400000,
  );
  const base = templateMessage({ ...job, d, event, daysLate });
  if (job.subject && job.body) return { subject: job.subject, body: job.body };
  const auto = o.automation || {};
  if (!aiReady() || auto.aiCompose === false) return base;
  try {
    const url = link(d),
      amount = money(d.currency, event?.amount ?? balance(d));
    const out = await complete({
      json: true,
      maxTokens: 600,
      temperature: 0.5,
      system:
        'You write short client emails for a small business that issues invoices. Return JSON {"subject":string,"body":string}. Plain text only, no markdown, no placeholders, no bullet points. Never invent facts, discounts, fees, deadlines or legal consequences that are not in the data. Keep the exact amount and the exact link. Under 140 words. Sign off with the business name only.',
      prompt: JSON.stringify({
        purpose: job.kind + (job.stage ? " / " + job.stage : ""),
        tone: tones[job.tone] || tones[auto.tone] || tones.professional,
        business: d.seller.name,
        client: d.buyer.name,
        document: d.number,
        documentKind: d.kind,
        amount,
        issued: d.date,
        due: d.due,
        daysLate: Math.max(0, daysLate),
        link: url,
        project: d.project || undefined,
        itemsSummary: d.lines
          ?.slice(0, 4)
          .map((l) => l.name)
          .join(", "),
        referenceDraft: base.body,
      }),
    });
    const subject = String(out.subject || "")
        .trim()
        .slice(0, 150),
      body = String(out.body || "").trim();
    if (
      !subject ||
      body.length < 40 ||
      !body.includes(url) ||
      !body.includes(amount)
    )
      return base;
    return { subject, body };
  } catch {
    return base;
  }
}

/* ------------------------------------------------------------------ */
/* Workspace summary used for questions and narrative insights.         */
/* ------------------------------------------------------------------ */
function summarize(o, docs, events, clients, currency, today) {
  const bills = docs.filter(
    (d) =>
      d.currency === currency && d.kind === "Invoice" && d.state === "Issued",
  );
  const months = Array.from({ length: 6 }, (_, i) => {
    const dt = new Date(today);
    dt.setUTCDate(1);
    dt.setUTCMonth(dt.getUTCMonth() - 5 + i);
    const m = dt.toISOString().slice(0, 7);
    return {
      month: m,
      invoiced:
        sum(
          bills.filter((d) => d.date.startsWith(m)),
          "total",
        ) / 100,
      collected:
        sum(
          events.filter(
            (e) =>
              e.currency === currency &&
              e.type === "Payment" &&
              e.date.startsWith(m),
          ),
          "amount",
        ) / 100,
    };
  });
  const byClient = clients
    .map((c) => ({
      name: c.name,
      ...clientMetrics(docs, events, c._id, currency, today),
    }))
    .filter((x) => x.invoices)
    .sort((a, b) => b.outstanding - a.outstanding)
    .slice(0, 12)
    .map((x) => ({
      ...x,
      outstanding: x.outstanding / 100,
      overdueAmount: x.overdueAmount / 100,
    }));
  const recent = bills
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 25)
    .map((d) => ({
      number: d.number,
      client: d.buyer.name,
      date: d.date,
      due: d.due,
      total: d.total / 100,
      balance: balance(d) / 100,
      status: status(d, today),
      viewed: !!d.viewed,
      project: d.project || undefined,
    }));
  const estimates = docs
    .filter(
      (d) =>
        d.currency === currency &&
        d.kind === "Estimate" &&
        d.state === "Issued",
    )
    .map((d) => ({
      number: d.number,
      client: d.buyer.name,
      total: d.total / 100,
      validUntil: d.due,
    }));
  return {
    business: o.profile.name,
    today,
    currency,
    totals: {
      issuedInvoices: bills.length,
      outstanding: sum(bills, balance) / 100,
      overdue:
        sum(
          bills.filter((d) => balance(d) > 0 && d.due < today),
          balance,
        ) / 100,
      drafts: docs.filter((d) => d.currency === currency && d.state === "Draft")
        .length,
    },
    aging: aging(bills, today).map((r) => ({ ...r, amount: r.amount / 100 })),
    months,
    clients: byClient,
    recentInvoices: recent,
    openEstimates: estimates,
    automation: o.automation || {},
  };
}
function offlineAnswer(q, s) {
  const low = q.toLowerCase(),
    c = s.currency,
    fmt = (v) => money(c, Math.round(v * 100));
  if (/overdue|late|past due/.test(low)) {
    const rows = s.recentInvoices.filter((r) => r.status === "Overdue");
    return rows.length
      ? "Overdue in " +
          c +
          ": " +
          fmt(s.totals.overdue) +
          " across " +
          rows.length +
          " recent invoice(s): " +
          rows
            .map(
              (r) =>
                r.number +
                " (" +
                r.client +
                ", " +
                fmt(r.balance) +
                ", due " +
                r.due +
                ")",
            )
            .join("; ") +
          "."
      : "Nothing is overdue in " + c + ".";
  }
  if (/outstanding|owed|owe|receivable|unpaid/.test(low))
    return (
      "Outstanding in " +
      c +
      ": " +
      fmt(s.totals.outstanding) +
      " (" +
      fmt(s.totals.overdue) +
      " of it overdue). Top balances: " +
      s.clients
        .slice(0, 5)
        .map((x) => x.name + " " + fmt(x.outstanding))
        .join(", ") +
      "."
    );
  if (/this month|collected|received|revenue|income/.test(low)) {
    const m = s.months.at(-1);
    return (
      "In " +
      m.month +
      " you invoiced " +
      fmt(m.invoiced) +
      " and collected " +
      fmt(m.collected) +
      " in " +
      c +
      ". Previous month: invoiced " +
      fmt(s.months.at(-2).invoiced) +
      ", collected " +
      fmt(s.months.at(-2).collected) +
      "."
    );
  }
  if (/risk|slow|worst|late payer/.test(low)) {
    const r = s.clients.filter((x) => x.risk !== "Low");
    return r.length
      ? "Clients needing attention: " +
          r
            .map(
              (x) =>
                x.name +
                " (" +
                x.risk +
                " risk, " +
                fmt(x.outstanding) +
                " outstanding" +
                (x.avgDays !== null
                  ? ", pays in ~" + x.avgDays + " days"
                  : "") +
                ")",
            )
            .join("; ") +
          "."
      : "No clients are currently flagged as medium or high risk.";
  }
  if (/estimate|quote|proposal/.test(low))
    return s.openEstimates.length
      ? "Open estimates: " +
          s.openEstimates
            .map(
              (e) =>
                e.number +
                " for " +
                e.client +
                " " +
                fmt(e.total) +
                " valid until " +
                e.validUntil,
            )
            .join("; ") +
          "."
      : "There are no open estimates in " + c + ".";
  if (/aging|ageing|bucket/.test(low))
    return (
      "Receivables aging in " +
      c +
      ": " +
      s.aging
        .map((a) => a.label + " " + fmt(a.amount) + " (" + a.count + ")")
        .join(", ") +
      "."
    );
  return "Set AI_PROVIDER and AI_API_KEY on the server to ask free-form questions. Without a provider I can answer about overdue, outstanding, this month's collections, client risk, aging and open estimates.";
}

/* ------------------------------------------------------------------ */
/* Routes                                                               */
/* ------------------------------------------------------------------ */
const draftSchema = z.object({
  kind: z.enum(["Invoice", "Estimate"]).default("Invoice"),
  clientName: z.string().default(""),
  currency: z.string().default(""),
  due: z.string().default(""),
  project: z.string().default(""),
  notes: z.string().default(""),
  lines: z
    .array(
      z.object({
        name: z.string().min(1).max(160),
        qty: z.number().positive().max(100000).default(1),
        rate: z.number().min(0).max(1e8),
      }),
    )
    .max(50)
    .default([]),
});
export function ai(app) {
  const limit = rateLimit({
    windowMs: 60000,
    limit: 40,
    standardHeaders: true,
    legacyHeaders: false,
  });
  const context = async (r) => {
    const [docs, events, clients, services] = await Promise.all(
      ["docs", "events", "clients", "services"].map((n) =>
        col(n).find({ org: r.org }).toArray(),
      ),
    );
    return {
      docs,
      events,
      clients,
      services,
      today: localDay(r.o.profile.zone),
    };
  };
  app.get("/api/ai/status", (r, res) =>
    res.json({
      ready: aiReady(),
      provider: provider || "",
      model: aiReady() ? model : "",
    }),
  );
  app.get("/api/ai/insights", async (r, res) => {
    const unit = currencies.includes(r.query.currency)
      ? r.query.currency
      : r.o.profile.currency;
    const { docs, events, clients, today } = await context(r);
    const list = insights(docs, events, clients, unit, today);
    const bills = docs.filter((d) => d.currency === unit);
    res.json({
      currency: unit,
      insights: list,
      aging: aging(bills, today),
      forecast: bills
        .filter(
          (d) => d.kind === "Invoice" && d.state === "Issued" && balance(d) > 0,
        )
        .map((d) => ({
          _id: d._id,
          number: d.number,
          client: d.buyer.name,
          balance: balance(d),
          due: d.due,
          expected: predictPayment(
            d,
            clientMetrics(docs, events, d.client, unit, today),
          ),
        }))
        .sort((a, b) => a.expected.localeCompare(b.expected))
        .slice(0, 12),
      clients: clients
        .map((c) => ({
          _id: c._id,
          name: c.name,
          ...clientMetrics(docs, events, c._id, unit, today),
        }))
        .filter((x) => x.invoices),
    });
  });
  app.post("/api/ai/narrate", limit, async (r, res) => {
    const unit = currencies.includes(r.body.currency)
      ? r.body.currency
      : r.o.profile.currency;
    const { docs, events, clients, today } = await context(r);
    const s = summarize(r.o, docs, events, clients, unit, today);
    const answer = await complete({
      maxTokens: 450,
      system:
        "You are a receivables analyst for a small business. Write a short briefing (3 to 6 sentences, plain text, no headings, no bullet points, no markdown) from the JSON data only. Lead with the most important number, mention the top risk and one concrete next action. Never invent figures. Do not give legal or investment advice.",
      prompt: JSON.stringify(s),
    });
    await record(r.org, r.actor, "AI briefing", unit);
    res.json({ answer });
  });
  app.post("/api/ai/ask", limit, async (r, res) => {
    const question = z.string().trim().min(2).max(600).parse(r.body.question);
    const unit = currencies.includes(r.body.currency)
      ? r.body.currency
      : r.o.profile.currency;
    const { docs, events, clients, today } = await context(r);
    const s = summarize(r.o, docs, events, clients, unit, today);
    let answer;
    if (aiReady())
      answer = await complete({
        maxTokens: 600,
        system:
          "You answer questions about a business's invoicing data. Use only the JSON provided; if the answer is not in it, say what is missing. Amounts in the data are major currency units in " +
          unit +
          ". Reply in plain text, concise, no markdown. Never give legal, tax or investment advice; suggest the user check with their accountant for those.",
        prompt: "Data:\n" + JSON.stringify(s) + "\n\nQuestion: " + question,
      });
    else answer = offlineAnswer(question, s);
    await record(r.org, r.actor, "AI question", question.slice(0, 80));
    res.json({ answer, offline: !aiReady() });
  });
  app.post("/api/ai/draft", limit, async (r, res) => {
    write(r);
    const input = z.string().trim().min(3).max(3000).parse(r.body.text);
    const { clients, services, today } = await context(r);
    const base = parseInvoiceText(input, {
      clients,
      services,
      currency: r.o.profile.currency,
      today,
      days: r.o.profile.days,
    });
    let result = base,
      source = "rules";
    if (aiReady())
      try {
        const out = draftSchema.parse(
          await complete({
            json: true,
            maxTokens: 900,
            temperature: 0.1,
            system:
              "Extract an invoice request into JSON: {kind:'Invoice'|'Estimate', clientName, currency (ISO code if stated, else ''), due (YYYY-MM-DD if a date or 'in N days' is stated, else ''), project, notes, lines:[{name, qty, rate}]}. rate is the unit price in major currency units, qty defaults to 1. Keep item names short and professional. Do not invent items, taxes or prices. Today is " +
              today +
              ". Known clients: " +
              clients
                .slice(0, 200)
                .map((c) => c.name)
                .join("; ") +
              ". Known services: " +
              services
                .slice(0, 200)
                .map((s) => s.name + " (" + money(s.currency, s.rate) + ")")
                .join("; "),
            prompt: input,
          }),
        );
        const client =
          matchName(out.clientName, clients) ||
          (base.client ? clients.find((c) => c._id === base.client) : null);
        const currency = currencies.includes(out.currency.toUpperCase())
          ? out.currency.toUpperCase()
          : base.currency;
        const lines = out.lines.length
          ? out.lines.map((l) => {
              const svc = matchName(
                l.name,
                services.filter((x) => x.currency === currency),
              );
              return {
                name:
                  svc && l.name.length <= svc.name.length + 6
                    ? svc.name
                    : l.name,
                qty: l.qty,
                rate: Math.round(l.rate * 100),
                taxes: svc ? svc.taxes : [],
              };
            })
          : base.lines;
        result = {
          ...base,
          kind: out.kind || base.kind,
          client: client?._id || "",
          clientName: client?.name || out.clientName || base.clientName,
          currency,
          due:
            /^\d{4}-\d{2}-\d{2}$/.test(out.due) && out.due >= today
              ? out.due
              : base.due,
          project: out.project || base.project,
          notes: out.notes || "",
          lines,
          warnings: [
            ...(client
              ? []
              : [
                  "No saved client matched" +
                    (out.clientName ? ' "' + out.clientName + '"' : "") +
                    ". Choose or create the client.",
                ]),
            ...(lines.length ? [] : ["No line items were recognised."]),
          ],
        };
        source = "ai";
      } catch (e) {
        if (e.status === 429 || e.status === 503) throw e;
        result = {
          ...base,
          warnings: [
            ...base.warnings,
            "AI parsing failed, used rule-based parsing instead.",
          ],
        };
      }
    await record(
      r.org,
      r.actor,
      "AI draft parsed",
      result.clientName || "unknown client",
      undefined,
      source,
    );
    res.json({ ...result, source });
  });
  app.post("/api/ai/message", limit, async (r, res) => {
    write(r);
    const d = await one("docs", r.org, key.parse(r.body.invoice));
    check(d.state === "Issued", "Issue the document first");
    const kind = z
      .enum(["Reminder", "Follow-up", "Invoice", "Estimate"])
      .parse(r.body.kind || (d.kind === "Estimate" ? "Follow-up" : "Reminder"));
    const tone = z
      .enum(["friendly", "professional", "firm", "final"])
      .default("professional")
      .parse(r.body.tone);
    const out = await compose(
      {
        ...r.o,
        automation: {
          ...(r.o.automation || {}),
          aiCompose: r.body.ai !== false,
        },
      },
      { kind, tone, stage: "" },
      d,
    );
    res.json({ ...out, ai: aiReady() && r.body.ai !== false });
  });
  app.post("/api/ai/match", limit, async (r, res) => {
    write(r);
    const rows = Array.isArray(r.body.rows)
      ? z
          .array(
            z.object({
              date: z.string().max(12).default(""),
              description: z.string().max(300).default(""),
              amount: z.number().positive(),
            }),
          )
          .max(200)
          .parse(r.body.rows)
      : parseStatement(
          z
            .string()
            .max(60000)
            .parse(r.body.text || ""),
        );
    check(
      rows.length,
      "No rows with an amount were found. Paste CSV or tab separated lines with a date, description and amount.",
    );
    const { docs, clients } = await context(r);
    const matched = matchStatement(rows, docs, clients);
    await record(
      r.org,
      r.actor,
      "AI bank matching",
      matched.filter((x) => x.match).length +
        " of " +
        rows.length +
        " rows matched",
    );
    res.json({ rows: matched });
  });
  app.post("/api/ai/suggest", async (r, res) => {
    const client = key.parse(r.body.client);
    const previous = await col("docs")
      .find({ org: r.org, client, state: { $in: ["Issued", "Draft"] } })
      .sort({ created: -1 })
      .limit(5)
      .toArray();
    const seen = new Map();
    for (const d of previous)
      for (const l of d.lines)
        if (!seen.has(l.name))
          seen.set(l.name, {
            name: l.name,
            qty: l.qty,
            rate: l.rate,
            taxes: l.taxes || [],
            currency: d.currency,
            last: d.date,
          });
    res.json({ lines: [...seen.values()].slice(0, 12) });
  });
}
