#!/usr/bin/env node
/**
 * Demuestra que Playwright puede operar el fixture local con APIs semánticas:
 * getByRole, getByLabel, getByText, ariaSnapshot, eventos de navegación y DOM.
 */
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const server = spawn(process.execPath, [path.join(root, "test", "fixtures", "web-server.mjs")], {
  stdio: ["ignore", "pipe", "pipe"],
});
let baseUrl = "";
server.stdout.on("data", (chunk) => {
  const match = String(chunk).match(/URL=(\S+)/);
  if (match) baseUrl = match[1];
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let browser;
try {
  for (let i = 0; i < 50 && !baseUrl; i += 1) await sleep(100);
  if (!baseUrl) throw new Error("servidor local no arrancó");
  browser = await chromium.launch({
    executablePath: process.env.LING_CHROMIUM ?? "/usr/bin/chromium",
    headless: true,
    args: ["--disable-dev-shm-usage"],
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const navigation = [];
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) navigation.push(frame.url());
  });
  await page.goto(`${baseUrl}/index.html`, { waitUntil: "domcontentloaded" });
  const aria = await page.locator("body").ariaSnapshot();
  if (!aria.includes('textbox "Nombre"')) throw new Error("ariaSnapshot sin textbox Nombre");
  await page.getByLabel("Nombre").fill("Ling Locators");
  await page.getByLabel("Pais").selectOption({ label: "Mexico" });
  await page.getByRole("checkbox", { name: /Acepto/ }).check();
  await page.getByRole("button", { name: "Continuar" }).click();
  await page.getByText("OK Ling Locators Mexico true").waitFor({ state: "visible", timeout: 3000 });
  const domCount = await page.locator("a,button,input,select,textarea").count();
  const status = await page.locator("#status").innerText();
  if (status !== "OK Ling Locators Mexico true") throw new Error(`estado inesperado: ${status}`);
  if (navigation.length === 0) throw new Error("sin eventos de navegación");
  console.log(JSON.stringify({
    ok: true,
    ariaSnapshotBytes: Buffer.byteLength(aria),
    domInteractiveElements: domCount,
    navigationEvents: navigation,
    status,
  }, null, 2));
  await context.close();
} finally {
  await browser?.close().catch(() => {});
  server.kill("SIGTERM");
}
