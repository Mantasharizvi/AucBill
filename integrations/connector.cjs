const env = process.env;
async function send(data) {
  const url = new URL("/bridge", env.AUCBILL_URL);
  if (
    url.protocol !== "https:" &&
    !(
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1"].includes(url.hostname)
    )
  )
    throw Error("Use an HTTPS billing endpoint");
  const response = await fetch(url, {
    method: "POST",
    headers: {
      authorization: "Bearer " + env.AUCBILL_KEY,
      "Content-Type": "application/json",
    },
    redirect: "error",
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(12000),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "AucBill rejected the request");
  return result;
}
function checkWs(ws) {
  if (!ws || String(ws) !== env.AUCBILL_WORKSPACE_ID)
    throw Error("Billing disabled for this workspace");
}
function leadData(l, lookup) {
  checkWs(l.workspace_id);
  return {
    source: "aucwin",
    record: String(l._id),
    workspace: String(l.workspace_id),
    client: {
      name: l.name,
      email: l.email || "",
      phone: l.phone || "",
      address: l.address || "",
      company: l.company || "",
    },
    service: l.corecase_service_name || "Professional services",
    project: l.name,
    currency: env.AUCBILL_CURRENCY || "CAD",
    amount: Math.round(Number(l.estimated_value || 0) * 100),
    lookup,
  };
}
async function auto(lead, stages) {
  if (
    env.AUCBILL_AUTO_DRAFT !== "true" ||
    String(lead.workspace_id) !== env.AUCBILL_WORKSPACE_ID
  )
    return;
  if (
    lead.status === "sale_done" ||
    (await stages.exists({
      workspace_id: lead.workspace_id,
      key: lead.status,
      role: "won",
    }))
  )
    await send(leadData(lead, false));
}
async function project(p, action, milestone) {
  const a = p.aucwinLead || {};
  if (a.leadId) checkWs(a.workspaceId);
  const rows = p.paymentSchedule || [];
  const row = rows.find((x) => String(x._id) === milestone);
  if (action === "draft" && rows.length && (!row || row.paid))
    throw Error("Select an unpaid installment");
  const amount = row ? row.amountCents : p.totalAmountCents;
  return send({
    source: "oment",
    record: String(p._id),
    workspace: a.workspaceId || undefined,
    lead: a.leadId || undefined,
    project: p.name,
    client: {
      name: p.clientName || a.name || p.name,
      email: p.clientEmail || a.email || "",
      address: a.address || "",
      phone: a.phone || "",
    },
    currency: "CAD",
    amount: Number(amount || 0),
    service: row?.detail || p.service || p.name,
    milestone: row ? String(row._id) : undefined,
    lookup: action !== "draft",
  });
}
module.exports = { project, auto, send, leadData };
