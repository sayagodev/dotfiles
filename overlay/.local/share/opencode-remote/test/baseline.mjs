#!/usr/bin/env node
/**
 * Baseline vs semantic router measurements on controlled fixtures.
 *
 * Baseline uses the previously configured MCPs (wayland, Playwright, hypr).
 * New uses ling-ui-mcp. Both perform equivalent form flows on the same pages.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = {};
for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function focus(selector) {
  execFileSync(process.execPath, [path.join(root, "dist", "cli.js"), "focus", selector], { stdio: "ignore" });
}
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

async function connect(name, command, args, extraEnv = {}) {
  const transport = new StdioClientTransport({
    command,
    args,
    env: { ...env, ...extraEnv },
    stderr: "ignore",
  });
  const client = new Client({ name, version: "0.1.0" }, { capabilities: {} });
  await client.connect(transport);
  return client;
}

const measurements = [];
function record(bucket, label, call, extra = {}) {
  measurements.push({
    bucket,
    label,
    ms: Math.round(call.ms * 10) / 10,
    bytes: call.bytes,
    imageBytes: call.imageBytes,
    calls: 1,
    ...extra,
  });
}
async function timed(client, name, args = {}) {
  const started = Date.now();
  const result = await client.callTool({ name, arguments: args });
  const ms = Date.now() - started;
  const texts = result.content.filter((item) => item.type === "text");
  const images = result.content.filter((item) => item.type === "image");
  const text = texts.map((item) => item.text).join("\n");
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = null; }
  return {
    name,
    ms,
    text,
    bytes: Buffer.byteLength(text),
    imageBytes: images.reduce((sum, image) => sum + (image.data?.length ?? 0), 0),
    imageData: images[0]?.data,
    isError: Boolean(result.isError),
    parsed,
  };
}

const gtk = spawn("python3", [path.join(root, "test", "fixtures", "gtk_form.py")], {
  stdio: ["ignore", "pipe", "pipe"],
});
const web = spawn(process.execPath, [path.join(root, "test", "fixtures", "web-server.mjs")], {
  stdio: ["ignore", "pipe", "pipe"],
});
let webUrl = "";
web.stdout.on("data", (chunk) => {
  const match = String(chunk).match(/URL=(\S+)/);
  if (match) webUrl = match[1];
});

const clients = {};
const results = { native: {}, web: {}, screenshot: {}, totals: {} };
try {
  const gtkWindow = await waitForWindow("Ling A11y Test");
  console.log("GTK pid", gtkWindow.pid, "address", gtkWindow.address);
  for (let i = 0; i < 50 && !webUrl; i += 1) await sleep(100);
  if (!webUrl) throw new Error("el servidor web no arrancó");
  console.log("web", webUrl);

  clients.ui = await connect("baseline-ui", process.execPath, [path.join(root, "dist", "ui-mcp.js")]);
  clients.wayland = await connect("baseline-wayland", "wayland-mcp", [
    "--tools",
    "screenshot,get_app_state,a11y_enable,a11y_tree,a11y_find,a11y_act,a11y_set_value,type_text",
  ]);
  clients.playwright = await connect("baseline-playwright", "playwright-mcp-profile", [], {
    OPENCODE_PLAYWRIGHT_PROFILE: `baseline-${process.pid}`,
    PLAYWRIGHT_HEADED: "0",
  });
  clients.hypr = await connect("baseline-hypr", process.execPath, [path.join(root, "dist", "mcp.js")]);

  focus("title:Ling A11y Test");
  await sleep(300);
  await timed(clients.wayland, "a11y_enable", { confirm_desktop_change: true });

  // ---- Native baseline: the default global find hits the 500-node cap. ----
  const oldFindDefault = await timed(clients.wayland, "a11y_find", { name: "Nombre", timeout_ms: 1000 });
  results.native.findDefault = {
    calls: 1,
    ms: oldFindDefault.ms,
    bytes: oldFindDefault.bytes,
    matches: oldFindDefault.parsed?.count ?? 0,
    scannedNodes: oldFindDefault.parsed?.scanned_nodes ?? null,
    ok: (oldFindDefault.parsed?.count ?? 0) > 0,
  };
  console.log("native default find", results.native.findDefault);

  function flattenTree(node, out = []) {
    if (!node) return out;
    out.push(node);
    for (const child of node.children ?? []) flattenTree(child, out);
    return out;
  }

  // ---- Native baseline workaround: dump 2000 nodes, then act by ref ----
  let started = Date.now();
  let calls = 0;
  let bytes = 0;
  const oldTree = await timed(clients.wayland, "a11y_tree", {
    max_nodes: 2000,
    max_depth: 6,
    include_text: false,
  });
  calls += 1; bytes += oldTree.bytes;
  const oldNodes = flattenTree(oldTree.parsed?.tree);
  const oldEntry = oldNodes.find(
    (node) => node.name === "Nombre" && (node.role ?? "").includes("text"),
  );
  if (!oldEntry?.ref_id) throw new Error("baseline no encontró el campo Nombre en el árbol");
  const oldButton = oldNodes.find(
    (node) => node.name === "Continuar" && (node.role ?? "").includes("button"),
  );
  if (!oldButton?.ref_id) throw new Error("baseline no encontró el botón Continuar en el árbol");
  const oldSet = await timed(clients.wayland, "a11y_set_value", {
    ref_id: oldEntry.ref_id,
    value: "Ling Baseline Old",
  });
  calls += 1; bytes += oldSet.bytes;
  const oldAct = await timed(clients.wayland, "a11y_act", {
    ref_id: oldButton.ref_id,
    action: oldButton.actions?.[0] ?? "Click",
  });
  calls += 1; bytes += oldAct.bytes;
  const oldVerifyTree = await timed(clients.wayland, "a11y_tree", {
    max_nodes: 2000,
    max_depth: 6,
    include_text: false,
  });
  calls += 1; bytes += oldVerifyTree.bytes;
  const verifyNodes = flattenTree(oldVerifyTree.parsed?.tree);
  const oldVerified = verifyNodes.some((node) => (node.name ?? "").startsWith("OK Ling Baseline Old"));
  results.native.old = {
    calls,
    ms: Date.now() - started,
    bytes,
    ok: !oldSet.isError && !oldAct.isError && oldVerified,
    matches: oldVerified ? 1 : 0,
    treeBytes: oldTree.bytes,
    verifyTreeBytes: oldVerifyTree.bytes,
  };
  console.log("native old", results.native.old);

  // ---- Native new: targeted inspect + refs ----
  focus("title:Ling A11y Test");
  await sleep(200);
  started = Date.now();
  calls = 0;
  bytes = 0;
  const newInspect = await timed(clients.ui, "inspect_ui", { max_elements: 20, refresh: true });
  calls += 1; bytes += newInspect.bytes;
  const newText = await timed(clients.ui, "find_ui_element", { name: "Nombre", role: "textbox" });
  calls += 1; bytes += newText.bytes;
  const newRef = newText.parsed?.elements?.[0]?.ref;
  if (!newRef) throw new Error("router no encontró el campo Nombre");
  const newType = await timed(clients.ui, "type_into_element", { ref: newRef, text: "Ling Baseline New" });
  calls += 1; bytes += newType.bytes;
  const newButton = await timed(clients.ui, "find_ui_element", { name: "Continuar", role: "button" });
  calls += 1; bytes += newButton.bytes;
  const newClick = await timed(clients.ui, "click_ui_element", { ref: newButton.parsed.elements[0].ref });
  calls += 1; bytes += newClick.bytes;
  await sleep(300);
  const newVerify = await timed(clients.ui, "find_ui_element", { text: "OK Ling Baseline New", max_results: 3 });
  calls += 1; bytes += newVerify.bytes;
  results.native.new = {
    calls,
    ms: Date.now() - started,
    bytes,
    ok: !newInspect.isError && !newType.isError && !newClick.isError && (newVerify.parsed?.elements?.length ?? 0) > 0,
    matches: newVerify.parsed?.elements?.length ?? 0,
  };
  console.log("native new", results.native.new);

  // ---- Native new: one batch ----
  focus("title:Ling A11y Test");
  await sleep(200);
  started = Date.now();
  const newBatch = await timed(clients.ui, "execute_ui_actions", {
    actions: [
      { op: "find", name: "Nombre", role: "textbox", max_results: 3 },
      { op: "type", text: "Ling Baseline Batch" },
      { op: "find", name: "Continuar", role: "button", max_results: 3 },
      { op: "click" },
      { op: "find", text: "OK Ling Baseline Batch", max_results: 3 },
    ],
  });
  results.native.newBatch = {
    calls: 1,
    ms: Date.now() - started,
    bytes: newBatch.bytes,
    ok: newBatch.parsed?.ok === true,
    steps: newBatch.parsed?.steps?.length ?? 0,
  };
  console.log("native batch", results.native.newBatch);

  // ---- Web baseline: Playwright MCP snapshot + refs ----
  started = Date.now();
  calls = 0;
  bytes = 0;
  const oldNav = await timed(clients.playwright, "browser_navigate", { url: `${webUrl}/index.html` });
  calls += 1; bytes += oldNav.bytes;
  const oldSnapshot = await timed(clients.playwright, "browser_snapshot", {});
  calls += 1; bytes += oldSnapshot.bytes;
  const snapshotText = oldSnapshot.text;
  const nameRef = snapshotText.match(/textbox "Nombre" \[ref=(e\d+)\]/)?.[1];
  const countryRef = snapshotText.match(/combobox "Pais" \[ref=(e\d+)\]/)?.[1];
  const buttonRef = snapshotText.match(/button "Continuar" \[ref=(e\d+)\]/)?.[1];
  if (!nameRef || !countryRef || !buttonRef) {
    console.log("SNAPSHOT DEBUG", snapshotText.slice(0, 1500));
    throw new Error("snapshot de baseline sin refs esperadas");
  }
  const oldType = await timed(clients.playwright, "browser_type", { element: "Nombre", target: nameRef, text: "Ling Web Old" });
  calls += 1; bytes += oldType.bytes;
  const oldSelect = await timed(clients.playwright, "browser_select_option", { element: "Pais", target: countryRef, values: ["Mexico"] });
  calls += 1; bytes += oldSelect.bytes;
  const oldClick = await timed(clients.playwright, "browser_click", { element: "Continuar", target: buttonRef });
  calls += 1; bytes += oldClick.bytes;
  const oldWebVerify = await timed(clients.playwright, "browser_find", { text: "OK Ling Web Old" });
  calls += 1; bytes += oldWebVerify.bytes;
  results.web.old = {
    calls,
    ms: Date.now() - started,
    bytes,
    ok: !oldNav.isError && !oldType.isError && !oldSelect.isError && !oldClick.isError && !oldWebVerify.isError,
    snapshotBytes: oldSnapshot.bytes,
    verified: oldWebVerify.text.includes("OK Ling Web Old"),
  };
  console.log("web old", results.web.old);

  // ---- Web new: navigate + one batch ----
  started = Date.now();
  calls = 0;
  bytes = 0;
  const newNav = await timed(clients.ui, "navigate_web", { url: `${webUrl}/index.html` });
  calls += 1; bytes += newNav.bytes;
  const webBatch = await timed(clients.ui, "execute_ui_actions", {
    actions: [
      { op: "inspect", target: "browser", max_elements: 15 },
      { op: "find", target: "browser", name: "Nombre", role: "textbox" },
      { op: "type", text: "Ling Web New" },
      { op: "find", target: "browser", name: "Pais", role: "combobox" },
      { op: "select", option: "Mexico" },
      { op: "find", target: "browser", name: "Acepto los terminos", role: "checkbox" },
      { op: "check" },
      { op: "find", target: "browser", name: "Continuar", role: "button" },
      { op: "click" },
      { op: "wait_for_text", text: "OK Ling Web New Mexico true", timeout_ms: 2000 },
      { op: "assert_text", text: "OK Ling Web New Mexico true" },
    ],
  });
  results.web.new = {
    calls: calls + 1,
    ms: Date.now() - started,
    bytes: bytes + webBatch.bytes,
    ok: webBatch.parsed?.ok === true,
    steps: webBatch.parsed?.steps?.length ?? 0,
    snapshotBytes: 0,
    verified: webBatch.parsed?.ok === true,
  };
  console.log("web new", results.web.new);

  const pct = (oldValue, newValue) => (oldValue > 0 ? Math.round((1 - newValue / oldValue) * 1000) / 10 : null);

  // ---- Larger page: the gap grows with page size ----
  started = Date.now();
  calls = 0;
  bytes = 0;
  const largeOldNav = await timed(clients.playwright, "browser_navigate", { url: `${webUrl}/scroll.html` });
  calls += 1; bytes += largeOldNav.bytes;
  const largeOldSnap = await timed(clients.playwright, "browser_snapshot", {});
  calls += 1; bytes += largeOldSnap.bytes;
  results.webLarge = {
    old: { calls, ms: Date.now() - started, bytes, snapshotBytes: largeOldSnap.bytes, ok: !largeOldSnap.isError },
  };
  started = Date.now();
  calls = 0;
  bytes = 0;
  const largeNewNav = await timed(clients.ui, "navigate_web", { url: `${webUrl}/scroll.html` });
  calls += 1; bytes += largeNewNav.bytes;
  const largeNewInspect = await timed(clients.ui, "inspect_ui", { target: "browser", max_elements: 30 });
  calls += 1; bytes += largeNewInspect.bytes;
  const largeNewFind = await timed(clients.ui, "find_ui_element", { target: "browser", name: "Final", role: "button" });
  calls += 1; bytes += largeNewFind.bytes;
  results.webLarge.new = {
    calls,
    ms: Date.now() - started,
    bytes,
    ok: !largeNewInspect.isError && (largeNewFind.parsed?.elements?.length ?? 0) > 0,
  };
  results.webLarge.reductionPct = pct(results.webLarge.old.bytes, results.webLarge.new.bytes);
  console.log("web large", results.webLarge);

  // ---- Screenshot cost ----
  focus("title:Ling A11y Test");
  await sleep(200);
  const oldShot = await timed(clients.hypr, "screenshot", { path: path.join(root, ".screenshots", "baseline-old.png") });
  const oldShotMeta = oldShot.parsed ?? {};
  results.screenshot.hypr = {
    calls: 1,
    ms: oldShot.ms,
    bytes: oldShot.bytes,
    imageBytes: oldShot.imageBytes,
    imageWidth: oldShotMeta.width,
    imageHeight: oldShotMeta.height,
    estimatedImageTokens: oldShotMeta.width && oldShotMeta.height ? Math.round((oldShotMeta.width * oldShotMeta.height) / 750) : null,
  };
  try {
    const oldWaylandShot = await timed(clients.wayland, "screenshot", { max_dimension: 900 });
    results.screenshot.wayland = {
      calls: 1,
      ms: oldWaylandShot.ms,
      bytes: oldWaylandShot.bytes,
      imageBytes: oldWaylandShot.imageBytes,
      imageWidth: oldWaylandShot.parsed?.image_width,
      imageHeight: oldWaylandShot.parsed?.image_height,
      estimatedImageTokens:
        oldWaylandShot.parsed?.image_width && oldWaylandShot.parsed?.image_height
          ? Math.round((oldWaylandShot.parsed.image_width * oldWaylandShot.parsed.image_height) / 750)
          : null,
      ok: !oldWaylandShot.isError,
    };
  } catch (error) {
    results.screenshot.wayland = {
      calls: 1,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  const newShot = await timed(clients.ui, "capture_screenshot", {
    path: path.join(root, ".screenshots", "baseline-new.png"),
    max_dimension: 900,
    reason: "comparación de coste de fallback",
  });
  const newShotMeta = newShot.parsed ?? {};
  results.screenshot.new = {
    calls: 1,
    ms: newShot.ms,
    bytes: newShot.bytes,
    imageBytes: newShot.imageBytes,
    imageWidth: newShotMeta.width,
    imageHeight: newShotMeta.height,
    estimatedImageTokens: newShotMeta.width && newShotMeta.height ? Math.round((newShotMeta.width * newShotMeta.height) / 750) : null,
  };
  console.log("screenshot", results.screenshot);

  const estimateTextTokens = (bytes) => Math.ceil(bytes / 4);
  for (const [key, oldValue, newValue] of [
    ["nativeBytes", results.native.old.bytes, results.native.new.bytes],
    ["nativeCalls", results.native.old.calls, results.native.new.calls],
    ["nativeMs", results.native.old.ms, results.native.new.ms],
    ["webBytes", results.web.old.bytes, results.web.new.bytes],
    ["webCalls", results.web.old.calls, results.web.new.calls],
    ["webMs", results.web.old.ms, results.web.new.ms],
  ]) {
    results.totals[key] = {
      old: oldValue,
      new: newValue,
      reductionPct: pct(oldValue, newValue),
    };
  }
  results.totals.estimatedTextTokens = {
    oldNative: estimateTextTokens(results.native.old.bytes),
    newNative: estimateTextTokens(results.native.new.bytes),
    oldWeb: estimateTextTokens(results.web.old.bytes),
    newWeb: estimateTextTokens(results.web.new.bytes),
    note: "Estimación bytes/4; no es un conteo del tokenizador del modelo.",
  };
  results.environment = {
    hyprland: execFileSync("hyprctl", ["version"]).toString().split("\n")[0],
    node: process.version,
    python: execFileSync("python3", ["-V"]).toString().trim(),
    playwright: "playwright-core 1.65.2",
    atspi: "AT-SPI vía gi.repository.Atspi (sin pyatspi)",
  };

  writeFileSync(path.join(root, "docs", "measurements.json"), `${JSON.stringify(results, null, 2)}\n`);
  console.log(JSON.stringify(results, null, 2));
} catch (error) {
  console.error("BASELINE FAILED", error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await clients.playwright?.callTool({ name: "browser_close", arguments: {} }).catch(() => {});
  for (const client of Object.values(clients)) {
    await client?.close().catch(() => {});
  }
  gtk.kill("SIGTERM");
  web.kill("SIGTERM");
  await sleep(600);
}
