import fs from "node:fs";
import { randomBytes } from "node:crypto";
if (
  fs.existsSync(".env.example") &&
  !fs.existsSync(".env") &&
  !process.env.APP_KEY
) {
  fs.writeFileSync(
    ".env",
    fs
      .readFileSync(".env.example", "utf8")
      .replace("APP_KEY=", "APP_KEY=" + randomBytes(32).toString("hex")),
    { mode: 0o600, flag: "wx" },
  );
  console.log("Created .env with a new private APP_KEY. Keep it safe.");
}
