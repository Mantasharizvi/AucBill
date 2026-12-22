import Decimal from "decimal.js";
export const currencies = [
  "CAD",
  "INR",
  "USD",
  "EUR",
  "GBP",
  "AED",
  "AUD",
  "NZD",
  "SGD",
];
export const presets = [
  "Classic",
  "Minimal",
  "Corporate",
  "Executive",
  "Luxury",
  "Modern",
  "Professional",
  "Immigration",
  "Legal",
  "GST",
  "International",
  "Letterhead",
].map((name, i) => ({
  name,
  color: [
    "#184e46",
    "#242934",
    "#243b68",
    "#643879",
    "#77542e",
    "#006859",
    "#195bc8",
    "#ab3037",
    "#3f475a",
    "#985222",
    "#006b80",
    "#202535",
  ][i],
  layout: ["line", "plain", "band"][i % 3],
  font: [
    "Inter",
    "Inter",
    "Inter",
    "Serif",
    "Serif",
    "Inter",
    "Inter",
    "Inter",
    "Serif",
    "Inter",
    "Inter",
    "Inter",
  ][i],
  paper: [7, 10].includes(i) ? "Letter" : "A4",
  top: i === 11 ? 120 : 40,
  bottom: i === 11 ? 96 : 42,
  margin: 40,
  opacity: 100,
  watermark: "",
  logo: "",
  background: "",
  signature: "",
  logoX: 40,
  logoY: 26,
  logoWidth: 78,
  signatureX: 420,
  showQR: true,
  showTax: true,
  showQty: true,
  showLogo: false,
  showSeller: true,
  repeat: true,
  note: "",
  size: 10,
  gap: 14,
}));
export function calculate(lines, discount = 0) {
  let subtotal = 0,
    taxes = {},
    base = 0;
  const items = lines.map((l) => {
    const amount = new Decimal(l.rate).times(l.qty).round().toNumber();
    subtotal += amount;
    const net = new Decimal(amount)
      .mul(new Decimal(100).minus(discount))
      .div(100)
      .round()
      .toNumber();
    base += net;
    let tax = 0;
    for (const t of l.taxes) {
      const v = new Decimal(net).times(t.rate).div(100).round().toNumber();
      const key = t.name + " " + t.rate + "%";
      taxes[key] = (taxes[key] || 0) + v;
      tax += v;
    }
    return { ...l, amount, tax, net };
  });
  const tax = Object.values(taxes).reduce((a, b) => a + b, 0);
  return {
    items,
    subtotal,
    discountValue: subtotal - base,
    taxes,
    tax,
    total: base + tax,
  };
}
export const money = (c, v) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: c,
    currencyDisplay: "code",
  }).format(v / 100);
export const cents = (v) => new Decimal(v || 0).times(100).round().toNumber();
export const day = (date = new Date()) => date.toISOString().slice(0, 10);
export const plus = (d, n) => day(new Date(Date.parse(d) + n * 86400000));
export const localDay = (timeZone = "UTC") =>
  new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
export const balance = (d) => d.total - d.paid - d.credited;
export function status(d, today = day()) {
  if (d.state !== "Issued") return d.state;
  if (d.kind === "Estimate") return d.due < today ? "Expired" : "Open";
  if (balance(d) === 0) return d.credited ? "Settled" : "Paid";
  return d.due < today ? "Overdue" : d.paid || d.credited ? "Partial" : "Open";
}
export const sum = (arr, key) =>
  arr.reduce((n, x) => n + (typeof key === "function" ? key(x) : x[key]), 0);
export function ledger(docs, events, client, currency) {
  const bills = docs.filter(
    (d) =>
      d.client === client &&
      d.currency === currency &&
      d.state === "Issued" &&
      d.kind === "Invoice",
  );
  let running = 0;
  return bills
    .flatMap((d) => [
      {
        date: d.date,
        label: d.number,
        delta: d.total,
        at: d.created,
        invoice: d._id,
      },
      ...events
        .filter((e) => e.invoice === d._id)
        .map((e) => ({
          date: e.date,
          label: e.number + " · " + e.type + " · " + d.number,
          delta: e.type === "Refund" ? e.amount : -e.amount,
          at: e.created,
          invoice: d._id,
        })),
    ])
    .sort((x, y) => x.date.localeCompare(y.date) || x.at.localeCompare(y.at))
    .map((x) => ({ ...x, balance: (running += x.delta) }));
}
/* ---------- Analytics, collections intelligence and parsing helpers ---------- */
const daysBetween = (a, b) =>
  Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
export const agingBuckets = [
  ["Current", 0, 0],
  ["1-30 days", 1, 30],
  ["31-60 days", 31, 60],
  ["61-90 days", 61, 90],
  ["Over 90 days", 91, Infinity],
];
export function aging(bills, today = day()) {
  const rows = agingBuckets.map(([label]) => ({ label, amount: 0, count: 0 }));
  for (const d of bills) {
    if (d.kind !== "Invoice" || d.state !== "Issued") continue;
    const due = balance(d);
    if (due <= 0) continue;
    const late = Math.max(0, daysBetween(d.due, today));
    const i = agingBuckets.findIndex(([, lo, hi]) => late >= lo && late <= hi);
    rows[i].amount += due;
    rows[i].count++;
  }
  return rows;
}
export function clientMetrics(docs, events, client, currency, today = day()) {
  const bills = docs.filter(
    (d) =>
      d.client === client &&
      d.currency === currency &&
      d.kind === "Invoice" &&
      d.state === "Issued",
  );
  const paidDays = [];
  let late = 0,
    settledCount = 0;
  for (const d of bills) {
    if (balance(d) !== 0) continue;
    const last = events
      .filter((e) => e.invoice === d._id && e.type === "Payment")
      .map((e) => e.date)
      .sort()
      .at(-1);
    if (!last) continue;
    settledCount++;
    paidDays.push(daysBetween(d.date, last));
    if (last > d.due) late++;
  }
  const open = bills.filter((d) => balance(d) > 0),
    overdue = open.filter((d) => d.due < today),
    outstanding = sum(open, balance),
    overdueAmount = sum(overdue, balance),
    worst = overdue.length
      ? Math.max(...overdue.map((d) => daysBetween(d.due, today)))
      : 0,
    avgDays = paidDays.length
      ? Math.round(paidDays.reduce((a, b) => a + b, 0) / paidDays.length)
      : null,
    onTime = settledCount
      ? Math.round(((settledCount - late) / settledCount) * 100)
      : null;
  let score = 0;
  if (onTime !== null) score += (100 - onTime) * 0.4;
  if (worst) score += Math.min(40, worst);
  if (outstanding) score += Math.min(20, (overdueAmount / outstanding) * 20);
  score = Math.round(Math.min(100, score));
  return {
    invoices: bills.length,
    settled: settledCount,
    avgDays,
    onTime,
    outstanding,
    overdueAmount,
    overdueCount: overdue.length,
    worst,
    score,
    risk: score >= 60 ? "High" : score >= 30 ? "Medium" : "Low",
  };
}
export function predictPayment(d, metrics) {
  const typical = metrics?.avgDays ?? daysBetween(d.date, d.due);
  return plus(d.date, Math.max(typical, 0));
}
export function insights(docs, events, clients, currency, today = day()) {
  const bills = docs.filter(
    (d) =>
      d.currency === currency && d.kind === "Invoice" && d.state === "Issued",
  );
  const out = [];
  const overdue = bills.filter((d) => balance(d) > 0 && d.due < today);
  const overdueAmount = sum(overdue, balance);
  if (overdue.length)
    out.push({
      level: "warn",
      title:
        overdue.length + " overdue invoice" + (overdue.length > 1 ? "s" : ""),
      detail:
        money(currency, overdueAmount) +
        " is past due. The oldest is " +
        Math.max(...overdue.map((d) => daysBetween(d.due, today))) +
        " days late.",
      action: "Invoices",
    });
  const dueSoon = bills.filter(
    (d) => balance(d) > 0 && d.due >= today && d.due <= plus(today, 7),
  );
  if (dueSoon.length)
    out.push({
      level: "info",
      title: money(currency, sum(dueSoon, balance)) + " due within 7 days",
      detail: dueSoon
        .map((d) => d.number)
        .slice(0, 5)
        .join(", "),
      action: "Invoices",
    });
  const risky = clients
    .map((c) => ({ c, m: clientMetrics(docs, events, c._id, currency, today) }))
    .filter((x) => x.m.risk === "High" && x.m.outstanding > 0)
    .sort((a, b) => b.m.overdueAmount - a.m.overdueAmount);
  for (const { c, m } of risky.slice(0, 3))
    out.push({
      level: "warn",
      title: c.name + " is a high collection risk",
      detail:
        money(currency, m.outstanding) +
        " outstanding, " +
        m.overdueCount +
        " overdue, worst " +
        m.worst +
        " days late" +
        (m.onTime !== null
          ? ", " + m.onTime + "% paid on time historically"
          : "") +
        ".",
      action: "client/" + c._id,
    });
  const unviewed = bills.filter(
    (d) => balance(d) > 0 && !d.viewed && daysBetween(d.date, today) >= 5,
  );
  if (unviewed.length)
    out.push({
      level: "info",
      title:
        unviewed.length +
        " unpaid invoice" +
        (unviewed.length > 1 ? "s" : "") +
        " never opened by the client",
      detail:
        "Consider resending or calling: " +
        unviewed
          .map((d) => d.number)
          .slice(0, 4)
          .join(", "),
      action: "Invoices",
    });
  const estimates = docs.filter(
    (d) =>
      d.currency === currency &&
      d.kind === "Estimate" &&
      d.state === "Issued" &&
      d.due >= today &&
      daysBetween(d.date, today) >= 5,
  );
  if (estimates.length)
    out.push({
      level: "info",
      title:
        estimates.length +
        " estimate" +
        (estimates.length > 1 ? "s" : "") +
        " awaiting a response",
      detail:
        money(currency, sum(estimates, "total")) +
        " in open proposals older than 5 days.",
      action: "Estimates",
    });
  const month = today.slice(0, 7),
    prev = plus(today.slice(0, 7) + "-01", -1).slice(0, 7),
    collected = (m) =>
      sum(
        events.filter(
          (e) =>
            e.currency === currency &&
            e.type === "Payment" &&
            e.date.startsWith(m),
        ),
        "amount",
      );
  const cur = collected(month),
    before = collected(prev);
  if (before && !cur)
    out.push({
      level: "info",
      title: "Nothing collected yet this month",
      detail:
        money(currency, before) +
        " was received last month. Follow up on open invoices to keep cash flow steady.",
      action: "Invoices",
    });
  else if (before)
    out.push({
      level: cur >= before ? "good" : "info",
      title:
        "Collections this month " +
        (cur >= before ? "up" : "down") +
        " " +
        Math.abs(Math.round(((cur - before) / before) * 100)) +
        "% versus last month",
      detail:
        money(currency, cur) +
        " received so far, against " +
        money(currency, before) +
        " last month.",
      action: "Reports",
    });
  const drafts = docs.filter(
    (d) =>
      d.currency === currency &&
      d.state === "Draft" &&
      daysBetween(d.created.slice(0, 10), today) >= 3,
  );
  if (drafts.length)
    out.push({
      level: "info",
      title:
        drafts.length +
        " draft" +
        (drafts.length > 1 ? "s" : "") +
        " waiting to be issued",
      detail:
        money(currency, sum(drafts, "total")) + " has not been billed yet.",
      action: "Invoices",
    });
  if (!out.length)
    out.push({
      level: "good",
      title: "Everything is on track",
      detail:
        "No overdue invoices, no stale drafts and no unanswered estimates in " +
        currency +
        ".",
      action: "",
    });
  return out;
}
const norm = (s) =>
  String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
export function matchName(text, items, pick = (x) => x.name) {
  const t = norm(text);
  if (!t) return null;
  let best = null,
    bestScore = 0;
  for (const item of items) {
    const n = norm(pick(item));
    if (!n) continue;
    let score = 0;
    if (t.includes(n)) score = n.length;
    else {
      const words = n.split(" ").filter((w) => w.length > 2);
      const hit = words.filter((w) => t.includes(w)).length;
      if (words.length && hit === words.length) score = n.length - 1;
      else if (hit >= 2 || (words.length === 1 && hit)) score = hit * 3;
    }
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return best;
}
const toAmount = (s) => Number(String(s).replace(/[,\s]/g, ""));
/* Heuristic natural-language invoice parser used when no AI provider is configured,
   and as a safety net when the model output is incomplete. Amounts are major units. */
export function parseInvoiceText(
  text,
  { clients = [], services = [], currency, today = day(), days = 14 } = {},
) {
  const src = String(text || "")
    .replace(/\s+/g, " ")
    .replace(/(\d),(\d{3})(?!\d)/g, "$1$2")
    .trim();
  const lower = src.toLowerCase();
  const result = {
    kind: /\b(estimate|quote|quotation|proposal)\b/.test(lower)
      ? "Estimate"
      : "Invoice",
    client: "",
    clientName: "",
    currency: currency || "",
    date: today,
    due: "",
    lines: [],
    project: "",
    notes: "",
    warnings: [],
  };
  const cur = lower.match(/\b(cad|inr|usd|eur|gbp|aed|aud|nzd|sgd)\b/);
  if (cur) result.currency = cur[1].toUpperCase();
  else if (/\$/.test(src) && !result.currency) result.currency = "USD";
  else if (/₹|rs\.?\s?\d/.test(lower)) result.currency = "INR";
  else if (/€/.test(src)) result.currency = "EUR";
  else if (/£/.test(src)) result.currency = "GBP";
  const dueIn =
    lower.match(
      /\b(?:due|payable|net)\s*(?:in|within)?\s*(\d{1,3})\s*days?\b/,
    ) || lower.match(/\bnet\s*(\d{1,3})\b/);
  const dueOn = src.match(/\bdue\s+(?:on\s+)?(\d{4}-\d{2}-\d{2})/i);
  if (dueOn) result.due = dueOn[1];
  else if (/\bdue\s+(today|immediately|on receipt)\b/.test(lower))
    result.due = today;
  else result.due = plus(today, dueIn ? +dueIn[1] : days);
  const forMatch = src.match(
    /\b(?:for|to|bill|invoice|charge)\s+([A-Z][\w&.'-]*(?:\s+(?:[A-Z][\w&.'-]*|and|&|of|the))*)/,
  );
  const client =
    matchName(src, clients) || (forMatch && matchName(forMatch[1], clients));
  if (client) {
    result.client = client._id;
    result.clientName = client.name;
  } else if (forMatch) {
    result.clientName = forMatch[1].trim();
    result.warnings.push(
      'No saved client matched "' +
        result.clientName +
        '". Choose or create the client.',
    );
  } else result.warnings.push("No client recognised. Choose the client.");
  const proj = src.match(
    /\b(?:project|reference|ref|matter|file)\s*[:#]?\s*([A-Za-z0-9][^,.;]{1,60})/i,
  );
  if (proj) result.project = proj[1].trim();
  const body = src.replace(/\b(?:due|payable|net)\b.*$/i, "");
  const parts = body
    .split(/,|;|\band\b|\bplus\b|\n/i)
    .map((p) => p.trim())
    .filter(Boolean);
  const amountRe =
    /(?:[$€£₹]|rs\.?)?\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(?:cad|inr|usd|eur|gbp|aed|aud|nzd|sgd)?/i;
  for (const p of parts) {
    const low = p.toLowerCase();
    let qty = 1,
      rate = null,
      name = "";
    const qtyAt = low.match(
      /(\d+(?:\.\d+)?)\s*(?:x|×|hours?|hrs?|units?|days?|sessions?|items?|pcs|pieces?)?\s*(?:of\s+)?([a-z][a-z0-9 /&'-]*?)\s*(?:@|at|for|x|×)\s*[$€£₹]?\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)/,
    );
    const atQty = low.match(
      /([a-z][a-z0-9 /&'-]*?)\s*(?:@|at)\s*[$€£₹]?\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(?:x|×|for)\s*(\d+(?:\.\d+)?)/,
    );
    const flat = low.match(
      /([a-z][a-z0-9 /&'-]*?)\s*(?:for|of|:|-|@|at)?\s*[$€£₹]?\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(?:cad|inr|usd|eur|gbp|aed|aud|nzd|sgd)?\s*$/,
    );
    if (qtyAt) {
      qty = +qtyAt[1];
      name = qtyAt[2];
      rate = toAmount(qtyAt[3]);
    } else if (atQty) {
      name = atQty[1];
      rate = toAmount(atQty[2]);
      qty = +atQty[3];
    } else if (flat && amountRe.test(p)) {
      name = flat[1];
      rate = toAmount(flat[2]);
    }
    if (rate === null || !(rate > 0) || !(qty > 0)) continue;
    name = name
      .replace(/^(?:for|of|the|an?|invoice|bill|charge|to)\s+/g, "")
      .replace(/\b(?:cad|inr|usd|eur|gbp|aed|aud|nzd|sgd)\b/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!name || norm(name) === norm(result.clientName)) name = "Services";
    const svc = matchName(
      name,
      services.filter(
        (x) => !result.currency || x.currency === result.currency,
      ),
    );
    result.lines.push({
      name: svc ? svc.name : name.charAt(0).toUpperCase() + name.slice(1),
      qty,
      rate: Math.round(rate * 100),
      taxes: svc ? svc.taxes : [],
    });
  }
  if (!result.lines.length)
    result.warnings.push("No amounts were recognised. Add the line items.");
  return result;
}
/* Match bank statement rows to open invoices. rows: [{date, description, amount(major units)}] */
export function matchStatement(rows, docs, clients, today = day()) {
  const open = docs.filter(
    (d) => d.kind === "Invoice" && d.state === "Issued" && balance(d) > 0,
  );
  const used = new Set();
  return rows.map((row) => {
    const amount = Math.round(Math.abs(Number(row.amount)) * 100),
      desc = row.description || "",
      low = norm(desc);
    const candidates = open
      .filter(
        (d) =>
          !used.has(d._id) && (!row.currency || d.currency === row.currency),
      )
      .map((d) => {
        let score = 0,
          why = [];
        if (balance(d) === amount) {
          score += 55;
          why.push("exact balance");
        } else if (d.total === amount) {
          score += 45;
          why.push("matches total");
        } else if (amount < balance(d)) {
          score += 10;
          why.push("partial amount");
        }
        if (low.includes(norm(d.number))) {
          score += 40;
          why.push("invoice number in description");
        }
        const c = clients.find((x) => x._id === d.client);
        const nm = norm(d.buyer.name),
          words = nm.split(" ").filter((w) => w.length > 2);
        if (nm && low.includes(nm)) {
          score += 30;
          why.push("client name");
        } else if (
          words.length &&
          words.filter((w) => low.includes(w)).length >=
            Math.max(1, words.length - 1)
        ) {
          score += 18;
          why.push("client name (partial)");
        } else if (c?.company && low.includes(norm(c.company))) {
          score += 22;
          why.push("company name");
        }
        if (row.date && row.date >= d.date) score += 5;
        else if (row.date && row.date < d.date) score -= 30;
        return { d, score, why };
      })
      .filter((x) => x.score >= 25)
      .sort((a, b) => b.score - a.score);
    const best = candidates[0];
    if (best && best.score >= 55) used.add(best.d._id);
    return {
      ...row,
      amount,
      match: best
        ? {
            invoice: best.d._id,
            number: best.d.number,
            client: best.d.client,
            clientName: best.d.buyer.name,
            currency: best.d.currency,
            balance: balance(best.d),
            allocate: Math.min(amount, balance(best.d)),
            confidence: Math.min(99, best.score),
            why: best.why.join(", "),
          }
        : null,
      alternatives: candidates.slice(1, 4).map((x) => ({
        invoice: x.d._id,
        number: x.d.number,
        confidence: Math.min(99, x.score),
      })),
    };
  });
}
export function parseStatement(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const out = [];
  for (const l of lines) {
    const cells = l.includes("\t")
      ? l.split("\t")
      : l
          .replace(/(\d),(\d{3})(?=\.\d|\b)/g, "$1$2")
          .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/);
    const clean = cells.map((c) => c.replace(/^"|"$/g, "").trim());
    const dateIdx = clean.findIndex((c) =>
      /^\d{4}-\d{2}-\d{2}$|^\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}$/.test(c),
    );
    const amounts = clean
      .map((c, i) => [i, c])
      .filter(
        ([i, c]) =>
          i !== dateIdx &&
          /^[-+]?[$€£₹]?\s?\(?\d[\d,]*(\.\d+)?\)?$/.test(c.replace(/\s/g, "")),
      );
    if (!amounts.length) continue;
    const [ai, araw] = amounts.at(-1);
    const amount =
      Number(araw.replace(/[^\d.-]/g, "")) * (/\(.*\)/.test(araw) ? -1 : 1);
    if (!amount) continue;
    let date = dateIdx >= 0 ? clean[dateIdx] : "";
    const m = date.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})$/);
    if (m) {
      const y = m[3].length === 2 ? "20" + m[3] : m[3];
      date = y + "-" + m[2].padStart(2, "0") + "-" + m[1].padStart(2, "0");
    }
    const description = clean
      .filter(
        (c, i) =>
          i !== dateIdx &&
          i !== ai &&
          !/^[-+]?[$€£₹]?\s?\(?\d[\d,]*(\.\d+)?\)?$/.test(c.replace(/\s/g, "")),
      )
      .join(" ");
    if (/^(date|description|amount|memo|debit|credit)$/i.test(description))
      continue;
    out.push({ date, description, amount });
  }
  return out.filter((r) => r.amount > 0).slice(0, 200);
}
