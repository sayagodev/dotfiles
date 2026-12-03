#!/usr/bin/env node
/** Read-only app coverage for the semantic router. Opens only our test windows. */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { execFileSync, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = {};
for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cli = (args) => execFileSync(process.execPath, [path.join(root, "dist", "cli.js"), ...args], { stdio: "ignore" });
const windows = () => JSON.parse(execFileSync("hyprctl", ["clients", "-j"]).toString());
async function waitFor(predicate, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const found = windows().find(predicate);
    if (found) return found;
    await sleep(200);
  }
  return null;
}

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(root, "dist", "ui-mcp.js")],
  env,
  stderr: "inherit",
});
const client = new Client({ name: "app-coverage", version: "0.1.0" }, { capabilities: {} });
const results = [];
const tempWindows = [];
async function inspect(label, selector, note = "") {
  try {
    cli(["focus", selector]);
    await sleep(300);
    const started = Date.now();
    const result = await client.callTool({
      name: "inspect_ui",
      arguments: { max_elements: 20, max_depth: 16 },
    });
    const text = result.content.filter((item) => item.type === "text").map((item) => item.text).join("\n");
    const parsed = JSON.parse(text);
    const entry = {
      app: label,
      selector,
      note,
      route: parsed.route,
      elements: parsed.elements?.length ?? 0,
      bytes: Buffer.byteLength(text),
      ms: Date.now() - started,
      examples: (parsed.elements ?? []).slice(0, 6).map((element) => `${element.role}:${element.name}`),
      hint: parsed.hint ?? null,
      error: result.isError ? parsed.error : undefined,
    };
    results.push(entry);
    console.log(JSON.stringify(entry));
  } catch (error) {
    const entry = { app: label, selector, note, error: error instanceof Error ? error.message : String(error) };
    results.push(entry);
    console.log(JSON.stringify(entry));
  }
}

try {
  await client.connect(transport);
  await inspect("Firefox", "class:firefox", "Navegador real; dos ventanas abiertas");
  await inspect("Stremio", "class:com.stremio.Stremio", "Electron; ventana fullscreen");

  cli(["open", "nautilus"]);
  const nautilus = await waitFor((window) => (window.class ?? "").toLowerCase().includes("nautilus"));
  if (nautilus) {
    tempWindows.push(nautilus.address);
    await inspect("Nautilus", `address:${nautilus.address}`, "GTK4; gestor de archivos");
  } else {
    results.push({ app: "Nautilus", error: "no apareció la ventana" });
  }

  const kitty = spawn("kitty", ["--title", "Ling Coverage Kitty"], { stdio: "ignore" });
  tempWindows.push("title:Ling Coverage Kitty");
  const kittyWindow = await waitFor((window) => window.title === "Ling Coverage Kitty");
  if (kittyWindow) {
    await inspect("kitty", `address:${kittyWindow.address}`, "Terminal; sin puente AT-SPI");
  } else {
    results.push({ app: "kitty", error: "no apareció la ventana" });
  }
  kitty.kill("SIGTERM");

  writeFileSync(path.join(root, "docs", "app-coverage.json"), `${JSON.stringify(results, null, 2)}\n`);
  console.log("coverage written");
} finally {
  for (const selector of tempWindows) {
    try { cli(["close", selector]); } catch { /* ignore */ }
  }
  await client.close().catch(() => {});
}
