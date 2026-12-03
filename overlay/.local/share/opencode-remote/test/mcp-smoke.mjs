import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = {};
for (const [key, value] of Object.entries(process.env)) {
  if (value !== undefined) {
    env[key] = value;
  }
}

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(root, "dist", "mcp.js")],
  env,
  stderr: "inherit",
});

const client = new Client(
  { name: "opencode-remote-smoke", version: "0.1.0" },
  { capabilities: {} },
);

try {
  await client.connect(transport);
  const tools = await client.listTools();
  const names = tools.tools.map((tool) => tool.name).sort();
  console.log(`tools (${names.length}): ${names.join(", ")}`);
  if (names.length < 10) {
    throw new Error(`esperaba al menos 10 herramientas, hay ${names.length}`);
  }

  const windows = await client.callTool({
    name: "get_windows",
    arguments: {},
  });
  if (windows.isError) {
    throw new Error(JSON.stringify(windows.content));
  }
  const parsedWindows = JSON.parse(windows.content[0].text);
  console.log(`windows: ${parsedWindows.length}`);

  const active = await client.callTool({
    name: "get_active_window",
    arguments: {},
  });
  if (active.isError) {
    throw new Error(JSON.stringify(active.content));
  }
  console.log(`active: ${active.content[0].text.slice(0, 120)}`);

  const shot = await client.callTool({
    name: "screenshot",
    arguments: { path: path.join(os.tmpdir(), "opencode-remote-mcp-smoke.png") },
  });
  if (shot.isError) {
    throw new Error(JSON.stringify(shot.content));
  }
  const image = shot.content.find((item) => item.type === "image");
  if (!image) {
    throw new Error("screenshot no devolvió una imagen");
  }
  console.log(`screenshot base64: ${image.data.length} bytes`);

  const doctor = await client.callTool({
    name: "doctor",
    arguments: {},
  });
  if (doctor.isError) {
    throw new Error(JSON.stringify(doctor.content));
  }
  const report = JSON.parse(doctor.content[0].text);
  console.log(`doctor: ok=${report.ok}`);

  let testAddress = null;
  try {
    const opened = await client.callTool({
      name: "open_app",
      arguments: { app: "kitty" },
    });
    if (opened.isError) {
      throw new Error(JSON.stringify(opened.content));
    }
    const openedData = JSON.parse(opened.content[0].text);
    console.log(`open_app: kitty pid=${openedData.pid}`);

    for (let attempt = 0; attempt < 30; attempt += 1) {
      const list = await client.callTool({
        name: "get_windows",
        arguments: {},
      });
      const windows = JSON.parse(list.content[0].text);
      const match = windows.find(
        (window) => window.pid === openedData.pid && window.class === "kitty",
      );
      if (match) {
        testAddress = match.address;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }

    if (!testAddress) {
      throw new Error("no se encontró la ventana abierta por open_app");
    }

    const closed = await client.callTool({
      name: "close_window",
      arguments: { address: testAddress },
    });
    if (closed.isError) {
      throw new Error(JSON.stringify(closed.content));
    }
    testAddress = null;
    console.log("open_app/close_window OK");
  } finally {
    if (testAddress) {
      try {
        await client.callTool({
          name: "close_window",
          arguments: { address: testAddress },
        });
      } catch {
        // La limpieza no debe ocultar el error original.
      }
    }
  }

  console.log("MCP smoke test OK");
} finally {
  await client.close();
}
