import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "node:fs";
import path from "node:path";

const env = {};
for (const [key, value] of Object.entries(process.env)) {
  if (value !== undefined) {
    env[key] = value;
  }
}

const screenshotPath = path.join(
  process.cwd(),
  "playwright-smoke.png",
);

const transport = new StdioClientTransport({
  command: "playwright-mcp-profile",
  args: [],
  env,
  stderr: "inherit",
});

const client = new Client(
  { name: "playwright-smoke", version: "0.1.0" },
  { capabilities: {} },
);

try {
  await client.connect(transport);
  const tools = await client.listTools();
  const names = tools.tools.map((tool) => tool.name).sort();
  console.log(`tools (${names.length}): ${names.join(", ")}`);

  const navigate = await client.callTool({
    name: "browser_navigate",
    arguments: { url: "https://example.com" },
  });
  if (navigate.isError) {
    throw new Error(JSON.stringify(navigate.content));
  }

  const snapshot = await client.callTool({
    name: "browser_snapshot",
    arguments: {},
  });
  if (snapshot.isError) {
    throw new Error(JSON.stringify(snapshot.content));
  }
  const snapshotText = snapshot.content
    .filter((item) => item.type === "text")
    .map((item) => item.text)
    .join("\n");
  if (!snapshotText.includes("Example Domain")) {
    throw new Error("el snapshot no contiene Example Domain");
  }

  const find = await client.callTool({
    name: "browser_find",
    arguments: { text: "Example Domain" },
  });
  if (find.isError) {
    throw new Error(JSON.stringify(find.content));
  }
  const findText = find.content
    .filter((item) => item.type === "text")
    .map((item) => item.text)
    .join("\n");
  if (!findText.includes("Example Domain")) {
    throw new Error("browser_find no encontró Example Domain");
  }

  fs.rmSync(screenshotPath, { force: true });
  const shot = await client.callTool({
    name: "browser_take_screenshot",
    arguments: { scale: "css", filename: screenshotPath },
  });
  if (shot.isError) {
    throw new Error(JSON.stringify(shot.content));
  }
  if (!fs.existsSync(screenshotPath)) {
    throw new Error(`no se creó la captura ${screenshotPath}`);
  }
  const header = fs.readFileSync(screenshotPath).subarray(0, 8).toString("hex");
  if (header !== "89504e470d0a1a0a") {
    throw new Error("la captura no es un PNG");
  }

  const close = await client.callTool({
    name: "browser_close",
    arguments: {},
  });
  if (close.isError) {
    throw new Error(JSON.stringify(close.content));
  }

  console.log(`snapshot: ${snapshotText.length} caracteres`);
  console.log(`screenshot: ${fs.statSync(screenshotPath).size} bytes`);
  console.log("Playwright MCP smoke OK");
} finally {
  fs.rmSync(screenshotPath, { force: true });
  await client.close();
}
