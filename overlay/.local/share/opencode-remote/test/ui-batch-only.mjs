import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { execFileSync, spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = {};
for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cli = (args) => execFileSync(process.execPath, [path.join(root, "dist", "cli.js"), ...args], { stdio: "ignore" });
function windows() {
  return JSON.parse(execFileSync("hyprctl", ["clients", "-j"]).toString());
}
async function waitForWindow(title, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const found = windows().find((window) => window.title === title);
    if (found) return found;
    await sleep(200);
  }
  throw new Error(`No apareció ${title}`);
}

try { execFileSync("pkill", ["-f", "[t]est/fixtures/gtk_form.py"]); } catch { /* none */ }
await sleep(400);
const gtk = spawn("python3", [path.join(root, "test", "fixtures", "gtk_form.py")], { stdio: "ignore" });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(root, "dist", "ui-mcp.js")],
  env: { ...env, LING_UI_BATCH_ONLY: "1", LING_BROWSER_PROFILE: path.join("/tmp/opencode", `ling-browser-batch-only-${process.pid}`) },
  stderr: "inherit",
});
const client = new Client({ name: "ui-batch-only", version: "0.1.0" }, { capabilities: {} });
const call = async (name, args = {}) => {
  const res = await client.callTool({ name, arguments: args });
  const text = res.content.filter((item) => item.type === "text").map((item) => item.text).join("\n");
  console.log(`### ${name}\n${text.slice(0, 3000)}`);
  if (res.isError) throw new Error(text);
  return JSON.parse(text);
};
try {
  const window = await waitForWindow("Ling A11y Test");
  cli(["focus", `address:${window.address}`]);
  await sleep(300);
  await client.connect(transport);
  const tools = (await client.listTools()).tools.map((tool) => tool.name);
  for (const hidden of ["click_ui_element", "type_into_element", "select_ui_element", "scroll_ui_element"]) {
    if (tools.includes(hidden)) throw new Error(`batch-only expone ${hidden}`);
  }
  if (!tools.includes("execute_ui_actions")) throw new Error("falta execute_ui_actions");
  if (!tools.includes("open_app") || !tools.includes("get_url")) {
    throw new Error("faltan open_app/get_url");
  }
  const expectedTools = 12;
  if (tools.length !== expectedTools) {
    throw new Error(`se esperaban ${expectedTools} herramientas, hay ${tools.length}: ${tools.join(",")}`);
  }
  const doctor = await call("ui_doctor");
  if (doctor.batchOnly !== true) throw new Error("doctor no reporta batchOnly");
  const batch = await call("execute_ui_actions", {
    actions: [
      { op: "find", name: "Nombre", role: "textbox" },
      { op: "type", text: "Ling Batch Only" },
      { op: "find", name: "Continuar", role: "button" },
      { op: "click" },
      { op: "assert_text", text: "OK Ling Batch Only", timeout_ms: 2000 },
    ],
  });
  if (!batch.ok) throw new Error("batch falló");
  console.log(JSON.stringify({ ok: true, tools: tools.length, hidden: 4, steps: batch.steps.length }, null, 2));
} finally {
  await client.close().catch(() => {});
  gtk.kill("SIGTERM");
}
