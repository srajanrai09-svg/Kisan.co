const fs = require("node:fs");
const path = require("node:path");

const apiBase = (process.env.HARIT_API_BASE || (process.env.VERCEL ? "https://harit-api.onrender.com" : "")).replace(/\/$/, "");
const configPath = path.join(__dirname, "..", "static", "config.js");
fs.writeFileSync(configPath, `window.HARIT_API_BASE = ${JSON.stringify(apiBase)};\n`, "utf8");
process.stdout.write(`Wrote frontend API origin: ${apiBase ? new URL(apiBase).origin : "same-origin"}\n`);
