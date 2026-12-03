import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { execFileSync, spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = {};
for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const TEST_BROWSER_PROFILE = path.join("/tmp/opencode", `ling-browser-stress-${process.pid}`);
const focus = (selector) => execFileSync(process.execPath, [path.join(root, "dist", "cli.js"), "focus", selector], { stdio: "ignore" });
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
  throw new Error(`No apareció la ventana ${title}`);
}

function cmdline(pid) {
  try {
    return readFileSync(`/proc/${pid}/cmdline`).toString().split("\0").join(" ").trim();
  } catch {
    return "";
  }
}
function pidsMatching(needle) {
  const result = [];
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    if (pid === process.pid) continue;
    if (cmdline(pid).includes(needle)) result.push(pid);
  }
  return result;
}
function descendantsOf(ppid) {
  const result = [];
  for (const child of childrenOf(ppid)) {
    result.push(child, ...descendantsOf(child));
  }
  return result;
}

function childrenOf(ppid) {
  const result = [];
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = readFileSync(`/proc/${name}/stat`).toString();
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (Number(fields[1]) === ppid) result.push(Number(name));
    } catch {
      // process disappeared
    }
  }
  return result;
}

let client;
let transport;
const connect = async () => {
  transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(root, "dist", "ui-mcp.js")],
    env: { ...env, LING_BROWSER_PROFILE: TEST_BROWSER_PROFILE },
    stderr: "inherit",
  });
  client = new Client({ name: "ui-stress", version: "0.1.0" }, { capabilities: {} });
  await client.connect(transport);
  return transport.pid;
};
const call = async (name, args = {}, allowError = false) => {
  const started = Date.now();
  const result = await client.callTool({ name, arguments: args });
  const text = result.content.filter((item) => item.type === "text").map((item) => item.text).join("\n");
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { raw: text };
  }
  console.log(`### ${name} ${Date.now() - started}ms ${text.length}b ${result.isError ? "ERROR" : ""}`);
  if (result.isError && !allowError) throw new Error(text);
  return { parsed, isError: result.isError, text };
};

let mcpPid;
let gtk;
let web;
let noA11yApp;
let webUrl = "";
const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) throw new Error(`check failed: ${name} ${detail}`);
};

try {
  for (const pid of pidsMatching("test/fixtures/gtk_form.py")) {
    try { process.kill(pid, "SIGTERM"); } catch { /* gone */ }
  }
  await sleep(500);
  gtk = spawn("python3", [path.join(root, "test", "fixtures", "gtk_form.py")], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  web = spawn(process.execPath, [path.join(root, "test", "fixtures", "web-server.mjs")], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  web.stdout.on("data", (chunk) => {
    const match = String(chunk).match(/URL=(\S+)/);
    if (match) webUrl = match[1];
  });
  const gtkWindow = await waitForWindow("Ling A11y Test");
  for (let i = 0; i < 50 && !webUrl; i += 1) await sleep(100);
  if (!webUrl) throw new Error("el servidor web no arrancó");
  const gtkPid = gtkWindow.pid;
  console.log("gtk pid", gtkPid, "web", webUrl);
  mcpPid = await connect();
  console.log("mcp pid", mcpPid);
  const doctor = await call("ui_doctor");
  check("doctor", doctor.parsed.ok === true, JSON.stringify(doctor.parsed.metrics));

  focus("title:Ling A11y Test");
  await sleep(250);
  const inspect = await call("inspect_ui", { max_elements: 20, mode: "all" });
  check("native route", inspect.parsed.route === "atspi", inspect.parsed.route);
  const textRef = inspect.parsed.elements.find((element) => element.role === "textbox")?.ref;
  const windowRef = inspect.parsed.elements.find((element) => element.role === "window")?.ref;
  check("native elements", Boolean(textRef) && Boolean(windowRef));

  const sensitive = await call(
    "click_ui_element",
    { ref: windowRef, action: "window.close" },
    true,
  );
  check("sensitive guard", sensitive.parsed.error?.code === "confirmation_required", sensitive.parsed.error?.code);

  const button = await call("find_ui_element", { name: "Continuar", role: "button" });
  const buttonRef = button.parsed.elements[0].ref;
  focus("class:firefox");
  await sleep(250);
  await call("click_ui_element", { ref: buttonRef });
  const active = await call("get_active_window");
  check("no wrong-window action", active.parsed.window.class === "dev.sayago.lingtest", active.parsed.window.class);

  let cacheHits = 0;
  const stressStarted = Date.now();
  for (let i = 0; i < 40; i += 1) {
    const result = await call("inspect_ui", { max_elements: 20 });
    if (result.parsed.cached) cacheHits += 1;
  }
  check("inspection stress", cacheHits >= 35, `cacheHits=${cacheHits} total=${Date.now() - stressStarted}ms`);

  const checkbox = await call("find_ui_element", { name: "Acepto los terminos", role: "checkbox" });
  const checkboxRef = checkbox.parsed.elements[0].ref;
  let checked = (await call("get_element_state", { ref: checkboxRef })).parsed.value;
  for (let i = 0; i < 4; i += 1) {
    await call("click_ui_element", { ref: checkboxRef });
    const state = await call("get_element_state", { ref: checkboxRef });
    checked = state.parsed.value;
  }
  check("repeated actions", typeof checked === "boolean", `checked=${checked}`);

  const sidecar = childrenOf(mcpPid).find((pid) => cmdline(pid).includes("atspi_bridge.py"));
  check("sidecar child found", Boolean(sidecar), String(sidecar));
  process.kill(sidecar, "SIGKILL");
  await sleep(400);
  const recovered = await call("inspect_ui", { max_elements: 20, refresh: true });
  check("sidecar recovery", recovered.parsed.route === "atspi" && Boolean(recovered.parsed.sid), recovered.parsed.sid);
  const oldRef = await call("get_element_state", { ref: textRef }, true);
  check("old native ref after restart", oldRef.isError, oldRef.parsed.error?.code);

  await call("navigate_web", { url: `${webUrl}/index.html` });
  const browserPids = pidsMatching(TEST_BROWSER_PROFILE);
  check("browser processes found", browserPids.length > 0, String(browserPids.length));
  for (const pid of browserPids) {
    try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
  }
  await sleep(1200);
  const relaunched = await call("navigate_web", { url: `${webUrl}/second.html` });
  check("browser recovery", relaunched.parsed.title === "Ling Second Page", relaunched.parsed.title);

  await call("navigate_web", { url: `${webUrl}/index.html` });
  const disappear = await call("find_ui_element", { target: "browser", name: "Desaparecer", role: "button" });
  const disappearRef = disappear.parsed.elements[0].ref;
  await call("click_ui_element", { ref: disappearRef });
  const gone = await call("get_element_state", { ref: disappearRef }, true);
  check("disappearing element", gone.isError, gone.parsed.error?.code);

  try { process.kill(gtkPid, "SIGTERM"); } catch { /* gone */ }
  await sleep(500);
  const stale = await call("get_element_state", { ref: buttonRef }, true);
  check("closed app stale ref", stale.isError, stale.parsed.error?.code);

  noA11yApp = spawn("kitty", ["--title", "Ling No A11y"], { stdio: "ignore" });
  const noA11yWindow = await waitForWindow("Ling No A11y");
  focus(`address:${noA11yWindow.address}`);
  await sleep(300);
  const visual = await call("inspect_ui", { max_elements: 10 });
  check("no-a11y visual route", visual.parsed.route === "visual" && visual.parsed.elements.length === 0, visual.parsed.hint?.slice(0, 80));

  const metrics = await call("ui_doctor");
  const rssMb = Math.round(metrics.parsed.memory.rss / 1024 / 1024);
  check("memory bounded", rssMb < 600, `${rssMb} MB`);
  console.log("metrics", JSON.stringify(metrics.parsed.metrics));
  console.log(`\nSTRESS OK: ${checks.length} checks`);
} catch (error) {
  console.error("STRESS FAILED", error.message);
  process.exitCode = 1;
} finally {
  const owned = mcpPid ? descendantsOf(mcpPid) : [];
  await client?.close().catch(() => {});
  gtk?.kill("SIGTERM");
  web?.kill("SIGTERM");
  noA11yApp?.kill("SIGTERM");
  await sleep(800);
  const leftovers = owned.filter((pid) => {
    try { process.kill(pid, 0); return true; } catch { return false; }
  });
  console.log("test-owned leftovers", leftovers);
  for (const pid of leftovers) {
    try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
  }
}
