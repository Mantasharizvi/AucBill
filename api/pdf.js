import { PDFDocument, rgb, degrees, StandardFonts } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import QRCode from "qrcode";
import fs from "node:fs";
import { one, link, check } from "./core.js";
import { money, balance, ledger, presets } from "../shared.js";
const read = (w) =>
  fs.readFileSync(
    new URL(
      "../node_modules/@fontsource/inter/files/inter-latin-" +
        w +
        "-normal.woff",
      import.meta.url,
    ),
  );
const faces = [read(400), read(700)];
const ink = rgb(0.09, 0.14, 0.2),
  muted = rgb(0.33, 0.38, 0.45),
  hair = rgb(0.84, 0.87, 0.9),
  white = rgb(1, 1, 1);
export async function pdf(d, { receipt, statement, preview = false } = {}) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const t = statement ? presets[0] : d.style;
  const [font, bold] = await Promise.all(
    (t.font === "Inter"
      ? faces
      : t.font === "Serif"
        ? [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold]
        : [StandardFonts.Courier, StandardFonts.CourierBold]
    ).map((f) => doc.embedFont(f, { subset: true })),
  );
  const accent = rgb(
    ...t.color
      .slice(1)
      .match(/../g)
      .map((x) => parseInt(x, 16) / 255),
  );
  const [w, h] = t.paper === "Letter" ? [612, 792] : [595, 842],
    m = t.margin,
    r = w - m,
    width = r - m,
    end = h - t.bottom - 12,
    s = t.size;
  let p,
    y = 0,
    page = 0;
  const clean = (v) =>
    String(v ?? "").replace(/[^\x20-\x7e\u00a0-\u00ff€•–—’“”·]/gu, "?");
  const fit = (v, max, b = false, size = s) => {
    let f = b ? bold : font,
      a = clean(v);
    if (f.widthOfTextAtSize(a, size) <= max) return a;
    while (a && f.widthOfTextAtSize(a + "...", size) > max) a = a.slice(0, -1);
    return a + "...";
  };
  const put = (
    value,
    x,
    top,
    size = s,
    b = false,
    color = ink,
    right = false,
    max = width,
  ) => {
    const f = b ? bold : font;
    let a = clean(value);
    if (f.widthOfTextAtSize(a, size) > max)
      size = Math.max(6, (size * max) / f.widthOfTextAtSize(a, size));
    a = fit(a, max, b, size);
    p.drawText(a, {
      font: f,
      size,
      x: right ? x - f.widthOfTextAtSize(a, size) : x,
      y: h - top - size,
      color,
    });
  };
  const rule = (top, color = hair, thickness = 0.65) =>
    p.drawLine({
      start: { x: m, y: h - top },
      end: { x: r, y: h - top },
      thickness,
      color,
    });
  async function embed(k) {
    if (!k) return;
    const a = await one("assets", d.org, k),
      data = Buffer.from(a.data.buffer);
    if (a.mime === "application/pdf") {
      const source = await PDFDocument.load(data);
      return { pages: await doc.embedPages(source.getPages().slice(0, 2)) };
    }
    return a.mime === "image/png" ? doc.embedPng(data) : doc.embedJpg(data);
  }
  const bg = await embed(t.background),
    logo = t.showLogo && (await embed(t.logo)),
    sig = await embed(t.signature);
  function picture(img, x, top, bw, bh) {
    const ratio = Math.min(bw / img.width, bh / img.height);
    p.drawImage(img, {
      x: Math.min(w - bw, x),
      y: h - top - img.height * ratio,
      width: img.width * ratio,
      height: img.height * ratio,
    });
  }
  function add() {
    p = doc.addPage([w, h]);
    page++;
    y = t.top;
    if (bg && (page === 1 || t.repeat)) {
      let opt = { x: 0, y: 0, width: w, height: h, opacity: t.opacity / 100 };
      if (bg.pages) p.drawPage(bg.pages[page > 1 ? 1 : 0] || bg.pages[0], opt);
      else p.drawImage(bg, opt);
    }
    if (t.watermark)
      p.drawText(fit(t.watermark, 370, true, 42), {
        x: 120,
        y: h * 0.4,
        rotate: degrees(32),
        size: 42,
        font: bold,
        opacity: 0.09,
        color: accent,
      });
    put(
      (receipt?.number || d.number) + "    /    " + page,
      r,
      end + 3,
      8,
      false,
      muted,
      true,
    );
    if (page > 1) {
      put(d.seller.name, m, y, 10, true, accent);
      put(receipt?.number || d.number, r, y, 10, true, accent, true);
      y += 23;
    }
  }
  const room = (n) => {
    if (y + n > end) add();
  };
  const wrap = (val, space = width, size = s, b = false) => {
    const f = b ? bold : font,
      out = [];
    for (const row of String(val || "").split("\n")) {
      let line = "";
      for (let word of clean(row).split(" ")) {
        if (
          f.widthOfTextAtSize((line + " " + word).trim(), size) > space &&
          line
        ) {
          out.push(line);
          line = "";
        }
        while (f.widthOfTextAtSize(word, size) > space) {
          let n = 1;
          while (
            n < word.length &&
            f.widthOfTextAtSize(word.slice(0, n + 1), size) <= space
          )
            n++;
          out.push(word.slice(0, n));
          word = word.slice(n);
        }
        line = (line + " " + word).trim();
      }
      out.push(line);
    }
    return out;
  };
  const block = (title, content) => {
    if (!content) return;
    room(40);
    put(title, m, y, 9, true, accent);
    y += 16;
    for (const a of wrap(content, width, 9)) {
      room(14);
      put(a, m, y, 9);
      y += 13;
    }
    y += 10;
  };
  const value = (n) => money(d.currency, n);
  add();
  if (logo) {
    picture(logo, t.logoX, t.logoY, t.logoWidth, 62);
    if (t.logoY < y + 46) y = Math.max(y, t.logoY + 66);
  }
  const title = statement
    ? "STATEMENT"
    : receipt
      ? { Payment: "RECEIPT", Refund: "REFUND", Credit: "CREDIT NOTE" }[
          receipt.type
        ]
      : d.kind.toUpperCase();
  if (t.layout === "band") {
    p.drawRectangle({ x: m, y: h - y - 43, width, height: 43, color: accent });
    put(title, m + 10, y + 7, 21, true, white);
    put(receipt?.number || d.number, r - 10, y + 13, 12, true, white, true);
    y += 53;
  } else {
    put(title, m, y, 23, true, accent);
    put(receipt?.number || d.number, r, y + 6, 13, true, accent, true);
    y += 37;
    if (t.layout === "line") rule(y, accent, 2);
    y += 10;
  }
  const contact = (x) =>
    [
      x.name,
      x.company,
      x.address,
      x.email,
      x.phone,
      x.taxId && "Tax ID  " + x.taxId,
    ]
      .filter(Boolean)
      .flatMap((a) => wrap(a, width / 2 - 15, 10, true));
  const left = contact(d.buyer),
    right = t.showSeller ? contact(d.seller) : [];
  put("BILL TO", m, y, 8, true, muted);
  if (right.length) put("FROM", r, y, 8, true, muted, true);
  y += 15;
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    room(15);
    put(left[i], m, y, 10, i === 0);
    put(right[i], r, y, 10, i === 0, ink, true);
    y += 14;
  }
  y += t.gap;
  room(32);
  put("Date   " + (receipt?.date || d.date), m, y, 10, true);
  put(
    statement
      ? d.currency
      : receipt
        ? "Invoice   " + d.number
        : (d.kind === "Estimate" ? "Valid through   " : "Due   ") + d.due,
    r,
    y,
    10,
    true,
    ink,
    true,
  );
  y += 24;
  if (receipt) {
    block(
      "METHOD / REFERENCE",
      [receipt.method, receipt.reference].filter(Boolean).join("   /   "),
    );
    block("AMOUNT", value(receipt.amount));
  } else if (statement) {
    room(36);
    put("Date", m, y, 9, true);
    put("Reference", m + 73, y, 9, true);
    put("Change", r - 106, y, 9, true, ink, true);
    put("Balance", r, y, 9, true, ink, true);
    y += 18;
    for (const row of statement) {
      room(25);
      rule(y);
      put(row.date, m, y + 6, 9);
      put(row.label, m + 73, y + 6, 9, false, ink, false, width - 275);
      put(value(row.delta), r - 106, y + 6, 9, false, ink, true, 98);
      put(value(row.balance), r, y + 6, 9, true, ink, true, 100);
      y += 24;
    }
    block("CLOSING BALANCE", value(statement.at(-1)?.balance || 0));
  } else {
    if (d.project) block("PROJECT", d.project);
    for (const f of d.fields) block(f.label, f.value);
    const cols = [
      ["Description", 0],
      ...(t.showQty
        ? [
            ["Qty", 0.48],
            ["Rate", 0.66],
          ]
        : []),
      ...(t.showTax ? [["Tax", 0.8]] : []),
      ["Amount", 1],
    ];
    const head = () => {
      rule(y, accent, 1.3);
      cols.forEach(([v, k]) =>
        put(v, m + k * width, y + 7, 9, true, accent, k !== 0),
      );
      y += 25;
      rule(y);
    };
    room(55);
    head();
    for (const item of d.items) {
      const a = wrap(item.name, width * (t.showQty ? 0.38 : 0.56), s);
      if (t.showTax && item.taxes.length)
        a.push(
          ...wrap(
            item.taxes.map((k) => k.name + " " + k.rate + "%").join(", "),
            width * 0.38,
            8,
          ),
        );
      if (y + Math.min(a.length * (s + 4) + 16, 160) > end) {
        add();
        head();
      }
      y += 7;
      if (t.showQty) {
        put(item.qty, m + width * 0.48, y, s, false, ink, true, width * 0.1);
        put(
          (item.rate / 100).toFixed(2),
          m + width * 0.66,
          y,
          s,
          false,
          ink,
          true,
          width * 0.17,
        );
      }
      if (t.showTax)
        put(
          (item.tax / 100).toFixed(2),
          m + width * 0.8,
          y,
          s,
          false,
          ink,
          true,
          width * 0.13,
        );
      put(
        ((item.net + item.tax) / 100).toFixed(2),
        r,
        y,
        s,
        true,
        ink,
        true,
        width * 0.19,
      );
      for (const part of a) {
        if (y + s + 4 > end) {
          add();
          head();
          y += 6;
        }
        put(
          part,
          m,
          y,
          t.showTax && item.taxes.length && part.includes("%") ? 8 : s,
        );
        y += s + 4;
      }
      y += 6;
      rule(y);
    }
    y += 13;
    for (const [label, amount] of [
      ["Subtotal", d.subtotal],
      ...(d.discount
        ? [["Discount (" + d.discount + "%)", -d.discountValue]]
        : []),
      ...Object.entries(d.taxes),
      ["Total", d.total],
      ...(d.paid ? [["Paid", -d.paid]] : []),
      ...(d.credited ? [["Credits", -d.credited]] : []),
      ...(d.kind === "Invoice" ? [["Balance due", balance(d)]] : []),
    ]) {
      room(22);
      const strong = ["Total", "Balance due"].includes(label);
      put(label, m + width * 0.27, y, 10, strong, muted, false, width * 0.37);
      put(
        value(amount),
        r,
        y,
        strong ? 12 : 10,
        strong,
        strong ? accent : ink,
        true,
        width * 0.35,
      );
      y += 20;
    }
    y += 8;
    block("PAYMENT DETAILS", d.seller.bank);
    block("NOTES", d.notes);
    block("TERMS", d.terms);
  }
  block("ADDITIONAL INFORMATION", t.note);
  if (sig) {
    room(67);
    picture(sig, t.signatureX, y, 92, 45);
    put("Authorized signature", t.signatureX, y + 48, 8, false, muted);
    y += 65;
  }
  if (
    t.showQR &&
    !receipt &&
    !statement &&
    d.secret &&
    d.state === "Issued" &&
    !preview
  ) {
    room(80);
    picture(await doc.embedPng(await QRCode.toBuffer(link(d))), m, y, 72, 72);
    put("Scan to view online", m + 78, y + 28, 9, true, accent);
  }
  if (d.state === "Void" || d.state === "Draft" || preview)
    for (const page of doc.getPages())
      page.drawText(preview ? "PREVIEW" : d.state.toUpperCase(), {
        x: 135,
        y: 300,
        size: 60,
        opacity: 0.13,
        rotate: degrees(32),
        font: bold,
        color: accent,
      });
  return Buffer.from(await doc.save());
}
