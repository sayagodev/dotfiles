#!/usr/bin/env node
/**
 * E2E semántico de Ling sobre escritorio real y páginas locales controladas.
 *
 * No usa cuentas externas ni datos personales. El único uso de capturas es el
 * bloque explícito de fallback visual.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = {};
for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const TEST_BROWSER_PROFILE = path.join("/tmp/opencode", `ling-browser-e2e-${process.pid}`);
const focus = (selector) =>
  execFileSync(process.execPath, [path.join(root, "dist", "cli.js"), "focus", selector], { stdio: "ignore" });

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
function descendantsOf(ppid) {
  const result = [];
  for (const child of childrenOf(ppid)) {
    result.push(child, ...descendantsOf(child));
  }
  return result;
}
function killMatching(needle) {
  for (const pid of pidsMatching(needle)) {
    try { process.kill(pid, "SIGTERM"); } catch { /* gone */ }
  }
}

const checks = [];
const phaseStats = {};
let phase = "setup";
let client;
let transport;
let gtk;
let web;
let noA11yApp;
let ocrApp;
let webUrl = "";
let mcpPid;

function stats() {
  if (!phaseStats[phase]) phaseStats[phase] = { calls: 0, errors: 0, images: 0, bytes: 0, ms: 0 };
  return phaseStats[phase];
}
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) throw new Error(`check failed: ${name} ${detail}`);
};

async function connect() {
  transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(root, "dist", "ui-mcp.js")],
    env: { ...env, LING_BROWSER_PROFILE: TEST_BROWSER_PROFILE },
    stderr: "inherit",
  });
  client = new Client({ name: "ling-ui-e2e", version: "0.2.0" }, { capabilities: {} });
  await client.connect(transport);
  return transport.pid;
}
async function call(name, args = {}, allowError = false) {
  const started = Date.now();
  const result = await client.callTool({ name, arguments: args });
  const ms = Date.now() - started;
  const texts = result.content.filter((item) => item.type === "text");
  const images = result.content.filter((item) => item.type === "image");
  const text = texts.map((item) => item.text).join("\n");
  let parsed;
  try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
  const s = stats();
  s.calls += 1;
  s.ms += ms;
  s.bytes += Buffer.byteLength(text);
  s.images += images.length;
  if (result.isError) s.errors += 1;
  console.log(`  · ${name} ${ms}ms ${Buffer.byteLength(text)}b${images.length ? ` image=${images[0].data.length}b` : ""}${result.isError ? " ERROR" : ""}`);
  if (result.isError && !allowError) throw new Error(text);
  return { parsed, isError: result.isError, text, images, ms };
}

const report = { startedAt: new Date().toISOString(), checks, phaseStats, screenshots: 0, notes: [] };
try {
  killMatching("test/fixtures/gtk_form.py");
  killMatching(TEST_BROWSER_PROFILE);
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
  if (!webUrl) throw new Error("el servidor web local no arrancó");
  console.log(`fixtures: GTK pid=${gtkWindow.pid} web=${webUrl}`);

  mcpPid = await connect();
  console.log("MCP pid", mcpPid);
  focus("title:Ling A11y Test");
  await sleep(300);

  phase = "doctor";
  const doctor = await call("ui_doctor");
  check("doctor ok", doctor.parsed.ok === true);
  check("eventos Hyprland", doctor.parsed.checks.find((item) => item.name === "hyprland_events")?.ok === true);
  check("AT-SPI disponible", doctor.parsed.checks.find((item) => item.name === "atspi")?.ok === true);
  check("Playwright disponible", doctor.parsed.checks.find((item) => item.name === "playwright")?.ok === true);

  phase = "native";
  const active = await call("get_active_window");
  check("ventana activa nativa", active.parsed.window?.class === "dev.sayago.lingtest");
  check("ruta nativa", active.parsed.route === "atspi");
  const inspect = await call("inspect_ui", { max_elements: 20, mode: "all", refresh: true });
  check("inspección nativa compacta", inspect.parsed.route === "atspi" && inspect.parsed.elements.length >= 6, `${inspect.text.length} bytes`);
  check("sin captura en inspección", inspect.images.length === 0);
  const windowRef = inspect.parsed.elements.find((element) => element.role === "window")?.ref;
  const textRef = inspect.parsed.elements.find((element) => element.role === "textbox")?.ref;
  check("refs nativas", Boolean(windowRef && textRef));

  const sensitive = await call("click_ui_element", { ref: windowRef, action: "window.close" }, true);
  check("guardia de acción sensible", sensitive.parsed.error?.code === "confirmation_required");

  const nativeBatch = await call("execute_ui_actions", {
    actions: [
      { op: "find", name: "Nombre", role: "textbox" },
      { op: "type", text: "Ling E2E" },
      { op: "find", name: "Acepto los terminos", role: "checkbox" },
      { op: "check" },
      { op: "assert_value", value: true },
      { op: "find", name: "Pais", role: "combobox" },
      { op: "select", option: "Mexico" },
      { op: "find", name: "Continuar", role: "button" },
      { op: "click" },
      { op: "wait_for_text", text: "OK Ling E2E Mexico", timeout_ms: 3000 },
      { op: "assert_text", text: "OK Ling E2E Mexico" },
    ],
  });
  if (!nativeBatch.parsed.ok) {
    console.log("native steps", JSON.stringify(nativeBatch.parsed.steps, null, 2));
    const afterBatch = await call("inspect_ui", { max_elements: 20, include_text: true, refresh: true });
    console.log("native after batch", JSON.stringify(afterBatch.parsed.elements, null, 2));
  }
  check("batch nativo", nativeBatch.parsed.ok === true && nativeBatch.parsed.steps.length === 11, `${nativeBatch.parsed.steps.length} pasos, ${nativeBatch.text.length} bytes`);

  const textState = await call("get_element_state", { ref: textRef });
  check("estado de campo", textState.parsed.value === "Ling E2E");

  const button = await call("find_ui_element", { name: "Continuar", role: "button" });
  const buttonRef = button.parsed.elements[0].ref;
  focus("class:firefox");
  await sleep(250);
  await call("click_ui_element", { ref: buttonRef });
  const afterWrong = await call("get_active_window");
  check("acción sobre ventana correcta", afterWrong.parsed.window?.class === "dev.sayago.lingtest", afterWrong.parsed.window?.class);

  let cacheHits = 0;
  for (let i = 0; i < 20; i += 1) {
    const cached = await call("inspect_ui", { max_elements: 20 });
    if (cached.parsed.cached) cacheHits += 1;
  }
  check("caché de inspección", cacheHits >= 18, `${cacheHits}/20`);
  phaseStats.native.cacheHits = cacheHits;

  const beforeEvents = await call("get_ui_changes", {});
  focus("class:firefox");
  await sleep(200);
  const events = await call("get_ui_changes", { since: beforeEvents.parsed.cursor, wait_ms: 1000, limit: 20 });
  check("eventos sin polling", events.parsed.events.some((event) => event.type === "activewindow"), `${events.parsed.events.length} eventos, waited=${events.parsed.waited_ms}ms`);
  focus("title:Ling A11y Test");
  await sleep(200);

  noA11yApp = spawn("kitty", ["--title", "Ling No A11y"], { stdio: "ignore" });
  const noA11yWindow = await waitForWindow("Ling No A11y");
  focus(`address:${noA11yWindow.address}`);
  await sleep(300);
  const noA11y = await call("inspect_ui", { max_elements: 10 });
  check("terminal sin AT-SPI → visual", noA11y.parsed.route === "visual" && noA11y.parsed.elements.length === 0, noA11y.parsed.hint?.slice(0, 70));
  noA11yApp.kill("SIGTERM");
  noA11yApp = null;
  focus("title:Ling A11y Test");
  await sleep(200);

  phase = "web";
  const nav = await call("navigate_web", { url: `${webUrl}/index.html` });
  check("navegación web", nav.parsed.title === "Ling Form");
  const webUrlNow = await call("get_url", { target: "browser" });
  check("get_url web", String(webUrlNow.parsed.url).endsWith("/index.html"), webUrlNow.parsed.url);
  const webInspect = await call("inspect_ui", { target: "browser", max_elements: 25 });
  check("inspección DOM compacta", webInspect.parsed.route === "web" && webInspect.parsed.elements.length >= 8, `${webInspect.text.length} bytes`);
  check("sin captura en DOM", webInspect.images.length === 0);
  const aria = await call("inspect_ui", { target: "browser", mode: "aria" });
  check("ariaSnapshot", typeof aria.parsed.aria === "string" && aria.parsed.aria.includes("Formulario Ling"), `${aria.parsed.aria?.length ?? 0} chars`);

  const webBatch = await call("execute_ui_actions", {
    actions: [
      { op: "find", name: "Nombre", role: "textbox" },
      { op: "type", text: "Ling Web E2E" },
      { op: "find", name: "Pais", role: "combobox" },
      { op: "select", option: "Mexico" },
      { op: "find", name: "Acepto los terminos", role: "checkbox" },
      { op: "check" },
      { op: "find", name: "Continuar", role: "button" },
      { op: "click" },
      { op: "wait_for_text", text: "OK Ling Web E2E Mexico true", timeout_ms: 2000 },
      { op: "assert_text", text: "OK Ling Web E2E Mexico true" },
    ],
  });
  if (!webBatch.parsed.ok) {
    console.log("web steps", JSON.stringify(webBatch.parsed.steps, null, 2));
    const ariaAfter = await call("inspect_ui", { target: "browser", mode: "aria" });
    console.log("aria after web batch", ariaAfter.parsed.aria);
  }
  check("batch web completo", webBatch.parsed.ok === true && webBatch.parsed.steps.length === 10, `${webBatch.parsed.steps.length} pasos, ${webBatch.text.length} bytes`);

  const webName = await call("find_ui_element", { target: "browser", name: "Nombre", role: "textbox" });
  const staleRef = webName.parsed.elements[0].ref;
  const webButton = await call("find_ui_element", { target: "browser", name: "Continuar", role: "button" });
  const webButtonState = await call("get_element_state", { ref: webButton.parsed.elements[0].ref });
  check("estado DOM con nombre", webButtonState.parsed.name === "Continuar", webButtonState.parsed.name);

  const popup = await call("find_ui_element", { target: "browser", name: "Abrir en pestaña nueva", role: "link" });
  const eventsBeforeTab = await call("get_ui_changes", {});
  await call("click_ui_element", { ref: popup.parsed.elements[0].ref });
  await sleep(500);
  const newTab = await call("inspect_ui", { target: "browser", max_elements: 10 });
  check("pestaña nueva", newTab.parsed.browser?.tabs === 2 && newTab.parsed.browser?.title === "Ling Second Page", `${newTab.parsed.browser?.tabs} pestañas`);
  const tabEvents = await call("get_ui_changes", { since: eventsBeforeTab.parsed.cursor, limit: 20 });
  check("evento de pestaña", tabEvents.parsed.events.some((event) => event.type === "browser:newtab"));
  const tabBatch = await call("execute_ui_actions", {
    actions: [
      { op: "select_tab", index: 0 },
      { op: "assert_text", text: "Formulario Ling", target: "browser" },
      { op: "close_tab", index: 1 },
    ],
  });
  check("gestión de pestañas", tabBatch.parsed.ok === true && tabBatch.parsed.steps.length === 3);

  await call("navigate_web", { url: `${webUrl}/second.html` });
  const stale = await call("click_ui_element", { ref: staleRef }, true);
  check("ref obsoleta tras navegar", stale.parsed.error?.code === "stale_ref", stale.parsed.error?.code);

  await call("navigate_web", { url: `${webUrl}/index.html` });
  const disappear = await call("find_ui_element", { target: "browser", name: "Desaparecer", role: "button" });
  const disappearRef = disappear.parsed.elements[0].ref;
  await call("click_ui_element", { ref: disappearRef });
  const gone = await call("get_element_state", { ref: disappearRef }, true);
  check("elemento que desaparece", gone.parsed.error?.code === "stale_ref", gone.parsed.error?.code);

  const delayed = await call("find_ui_element", { target: "browser", name: "Mostrar mensaje", role: "button" });
  await call("click_ui_element", { ref: delayed.parsed.elements[0].ref });
  const delayedWait = await call("execute_ui_actions", {
    actions: [{ op: "wait_for_text", text: "Mensaje tardío", timeout_ms: 2000, target: "browser" }],
  });
  check("espera por texto", delayedWait.parsed.ok === true, `${delayedWait.parsed.steps[0].ms}ms`);

  const scrollNav = await call("navigate_web", { url: `${webUrl}/scroll.html` });
  check("navegación página larga", scrollNav.parsed.title === "Ling Long Page");
  const scroll = await call("scroll_ui_element", { target: "browser", direction: "down", amount: 3 });
  check("scroll web", scroll.parsed.detail?.scrollY > 0, `scrollY=${scroll.parsed.detail?.scrollY}`);
  const finalButton = await call("find_ui_element", { target: "browser", name: "Final", role: "button" });
  await call("click_ui_element", { ref: finalButton.parsed.elements[0].ref });
  const finalAssert = await call("execute_ui_actions", {
    actions: [{ op: "assert_text", text: "Final pulsado", target: "browser" }],
  });
  check("verificación tras scroll", finalAssert.parsed.ok === true);

  phase = "visual";
  focus("title:Ling A11y Test");
  await sleep(200);
  const activeForShot = await call("get_active_window");
  const shotPath = path.join(root, ".screenshots", "ui-e2e.png");
  rmSync(shotPath, { force: true });
  const shot = await call("capture_screenshot", {
    path: shotPath,
    window: `address:${activeForShot.parsed.window.address}`,
    max_dimension: 1200,
    reason: "verificación visual explícita del E2E",
  });
  check("captura explícita", shot.images.length === 1 && existsSync(shotPath), `${shot.images[0]?.data.length ?? 0} base64 bytes`);

  ocrApp = spawn("python3", [path.join(root, "test", "fixtures", "gtk_ocr.py")], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const ocrWindow = await waitForWindow("Ling OCR Test");
  focus(`address:${ocrWindow.address}`);
  await sleep(300);
  const ocrActive = await call("get_active_window");
  const region = await call("inspect_visual_region", {
    region: {
      x: ocrActive.parsed.window.x,
      y: ocrActive.parsed.window.y,
      width: ocrActive.parsed.window.width,
      height: ocrActive.parsed.window.height,
    },
    max_dimension: 1200,
    ocr: true,
    reason: "texto sin representación semántica suficiente",
  });
  const ocrText = region.parsed.ocr?.text ?? "";
  check("OCR local", ocrText.length > 0 && /LING|OCR|123/i.test(ocrText), ocrText.slice(0, 100));
  ocrApp.kill("SIGTERM");
  ocrApp = null;

  phase = "final";
  const finalDoctor = await call("ui_doctor");
  check("métricas sin capturas de tarea", finalDoctor.parsed.metrics.screenshots === 2, `screenshots=${finalDoctor.parsed.metrics.screenshots}`);
  report.screenshots = finalDoctor.parsed.metrics.screenshots;
  report.metrics = finalDoctor.parsed.metrics;
  report.memory = finalDoctor.parsed.memory;
  report.webUrl = webUrl;
  report.finishedAt = new Date().toISOString();
  writeFileSync(path.join(root, "docs", "e2e-results.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log("\nE2E OK:", checks.length, "checks");
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
  report.finishedAt = new Date().toISOString();
  writeFileSync(path.join(root, "docs", "e2e-results.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.error("E2E FAILED", report.error);
  process.exitCode = 1;
} finally {
  const owned = mcpPid ? descendantsOf(mcpPid) : [];
  await client?.close().catch(() => {});
  gtk?.kill("SIGTERM");
  web?.kill("SIGTERM");
  noA11yApp?.kill("SIGTERM");
  ocrApp?.kill("SIGTERM");
  await sleep(900);
  const leftovers = owned.filter((pid) => {
    try { process.kill(pid, 0); return true; } catch { return false; }
  });
  report.leftovers = leftovers;
  console.log("test-owned leftovers", leftovers);
  for (const pid of leftovers) {
    try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
  }
  rmSync(TEST_BROWSER_PROFILE, { recursive: true, force: true });
  writeFileSync(path.join(root, "docs", "e2e-results.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log("\nResumen por fase:");
  for (const [name, value] of Object.entries(phaseStats)) {
    console.log(`${name}: calls=${value.calls} ms=${value.ms} bytes=${value.bytes} images=${value.images} errors=${value.errors}`);
  }
}
