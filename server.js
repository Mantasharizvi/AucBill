import { access } from "./api/access.js";
import { subscriptionHook, subscriptions } from "./api/plans.js";
import express from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import { ZodError } from "zod";
import { fileURLToPath } from "node:url";
import { env, init, mongo, url, check, col } from "./api/core.js";
import { auth } from "./api/auth.js";
import { portal, documents } from "./api/documents.js";
import { hooks, finance } from "./api/finance.js";
import { bridge } from "./api/bridge.js";
import { worker } from "./api/automation.js";
import { ai } from "./api/ai.js";
import { work } from "./api/work.js";
export const app = express();
app.disable("x-powered-by");
app.set("trust proxy", Number(env.TRUST_PROXY) || false);
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        "upgrade-insecure-requests": null,
        "frame-src": ["'self'", "blob:"],
        "img-src": ["'self'", "blob:", "data:"],
        "worker-src": ["'self'", "blob:"],
        "object-src": ["'self'", "blob:"],
      },
    },
    referrerPolicy: { policy: "no-referrer" },
  }),
);
app.get("/health", async (r, res) => {
  await mongo.db().command({ ping: 1 });
  res.json({ ok: true });
});
app.use((r, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
subscriptionHook(app, express.raw({ type: "application/json", limit: "1mb" }));
hooks(app, express.raw({ type: "application/json", limit: "1mb" }));
app.use(
  rateLimit({
    windowMs: 60000,
    limit: 450,
    standardHeaders: true,
    legacyHeaders: false,
  }),
  cookieParser(),
  express.json({ limit: "512kb" }),
);
app.use((r, res, next) => {
  if (r.method === "POST" && r.path !== "/bridge") {
    check(
      !r.get("origin") || r.get("origin") === url,
      "Origin does not match APP_URL",
      403,
    );
    check(r.get("x-aucbill") === "1", "Missing request header", 403);
  }
  next();
});
bridge(app);
portal(app);
access(app);
auth(app);
subscriptions(app);
finance(app);
documents(app);
ai(app);
work(app);
app.use(express.static("dist"));
app.get(["/", "/p/:access"], (r, res) =>
  res.sendFile(fileURLToPath(new URL("./dist/index.html", import.meta.url))),
);
app.use((r, res) => res.status(404).json({ error: "Not found" }));
app.use((e, r, res, next) => {
  if (e instanceof ZodError) {
    const err = e.issues[0];
    return res
      .status(400)
      .json({ error: err.path.join(" ") + " " + err.message });
  }
  if (e.code === 11000)
    return res
      .status(409)
      .json({ error: "Duplicate record. Refresh and try again." });
  if (e.name === "MulterError")
    return res
      .status(400)
      .json({ error: "Upload one PDF or image up to 4 MB." });
  if (!e.status)
    console.error(
      "Request failed",
      e.name,
      e.code,
      e.stack?.split("\n").slice(1, 4),
    );
  res
    .status(e.status || 500)
    .json({
      error:
        e.status && e.status < 500
          ? e.message
          : "Request failed. Check server and provider settings.",
    });
});
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await init();
  const timer = worker(),
    server = app.listen(Number(env.PORT) || 5010, () =>
      console.log("AucBill ready at " + url),
    );
  process.on("SIGTERM", () => {
    clearInterval(timer);
    server.close(() => mongo.close());
  });
}
