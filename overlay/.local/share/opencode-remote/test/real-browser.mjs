import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const app = (process.argv[2] ?? "firefox").toLowerCase();
const url = `https://example.org/?ling=${Date.now()}`;
const env = {};
for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(root, "dist", "ui-mcp.js")],
  env,
  stderr: "inherit",
});
const client = new Client({ name: "ling-real-browser", version: "0.1.0" }, { capabilities: {} });
const calls = [];
const started = Date.now();
const call = async (name, args = {}) => {
  const at = Date.now();
  const res = await client.callTool({ name, arguments: args });
  const text = res.content.filter((item) => item.type === "text").map((item) => item.text).join("\n");
  calls.push({ name, ms: Date.now() - at, bytes: Buffer.byteLength(text) });
  console.log(`### ${name} ${Date.now() - at}ms ${Buffer.byteLength(text)}b\n${text.slice(0, 1800)}`);
  if (res.isError) throw new Error(text);
  return JSON.parse(text);
};

try {
  await client.connect(transport);
  const opened = await call("open_app", { app, url: "https://example.org" });
  if (!opened.window) throw new Error(`No apareció la ventana de ${app}`);

  const batch = await call("execute_ui_actions", {
    actions: [
      { op: "navigate", url, new_tab: true },
      { op: "assert_text", text: "Example Domain", timeout_ms: 5000 },
      { op: "get_url" },
      { op: "press", key: "ctrl+w" },
    ],
  });
  if (!batch.ok) throw new Error(JSON.stringify(batch.steps));
  const verify = batch.steps[1];
  const got = batch.steps[2];
  if (verify.text !== "Example Domain") throw new Error("no se verificó Example Domain");
  if (!String(got.url).startsWith(url)) {
    throw new Error(`URL inesperada: ${got.url}`);
  }

  const report = {
    ok: true,
    app,
    url,
    elapsed_ms: Date.now() - started,
    calls,
    steps: batch.steps.length,
    route: batch.steps[0].route,
    method: got.method ?? null,
    title: batch.steps[0].title,
  };
  mkdirSync(path.join(root, "docs"), { recursive: true });
  writeFileSync(
    path.join(root, "docs", `real-browser-${app}.json`),
    `${JSON.stringify(report, null, 2)}\n`,
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await client.close().catch(() => {});
}
