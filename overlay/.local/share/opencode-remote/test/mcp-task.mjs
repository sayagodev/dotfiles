import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = {};
for (const [key, value] of Object.entries(process.env)) {
  if (value !== undefined) {
    env[key] = value;
  }
}

const WAYLAND_TOOLS =
  "doctor,screenshot,get_app_state,move,click,mouse_button,key,type_text,release_all,batch,a11y_enable,a11y_tree,a11y_find,a11y_act";

function textOf(result) {
  if (result.isError) {
    throw new Error(JSON.stringify(result.content));
  }
  return result.content
    .filter((item) => item.type === "text")
    .map((item) => item.text)
    .join("\n");
}

function jsonOf(result) {
  return JSON.parse(textOf(result));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findNode(node, predicate) {
  if (!node) {
    return null;
  }
  if (predicate(node)) {
    return node;
  }
  for (const child of node.children ?? []) {
    const found = findNode(child, predicate);
    if (found) {
      return found;
    }
  }
  return null;
}

async function connect(name, command, args) {
  const transport = new StdioClientTransport({
    command,
    args,
    env,
    stderr: "inherit",
  });
  const client = new Client(
    { name: `mcp-task-${name}`, version: "0.1.0" },
    { capabilities: {} },
  );
  await client.connect(transport);
  return client;
}

async function findNautilus(hypr) {
  const result = await hypr.callTool({
    name: "get_windows",
    arguments: {},
  });
  const windows = jsonOf(result);
  return windows.find((window) =>
    (window.class ?? "").toLowerCase().includes("nautilus"),
  );
}

async function main() {
  let hypr;
  let wayland;
  let playwright;
  let nautilusAddress = null;

  try {
    console.log("== conectando MCPs ==");
    hypr = await connect("hypr", "hypr-agent-mcp", []);
    wayland = await connect("wayland", "wayland-mcp", [
      "--tools",
      WAYLAND_TOOLS,
    ]);
    playwright = await connect("playwright", "playwright-mcp-profile", []);
    console.log("MCPs conectados: hypr, wayland, playwright");

    console.log("== Hyprland MCP: leer estado ==");
    const windows = jsonOf(
      await hypr.callTool({ name: "get_windows", arguments: {} }),
    );
    const active = jsonOf(
      await hypr.callTool({ name: "get_active_window", arguments: {} }),
    );
    console.log(
      `ventanas=${windows.length} activa=${active?.class ?? "ninguna"}`,
    );

    console.log("== Hyprland MCP: abrir Nautilus ==");
    const opened = jsonOf(
      await hypr.callTool({
        name: "open_app",
        arguments: { app: "nautilus" },
      }),
    );
    console.log(`Nautilus pid=${opened.pid}`);

    for (let attempt = 0; attempt < 30; attempt += 1) {
      const window = await findNautilus(hypr);
      if (window) {
        nautilusAddress = window.address;
        break;
      }
      await sleep(250);
    }
    if (!nautilusAddress) {
      throw new Error("no apareció la ventana de Nautilus");
    }
    console.log(`ventana Nautilus=${nautilusAddress}`);

    await hypr.callTool({
      name: "focus_window",
      arguments: { address: nautilusAddress },
    });

    console.log("== Wayland MCP: leer y cerrar Nautilus por AT-SPI ==");
    const enabled = jsonOf(
      await wayland.callTool({
        name: "a11y_enable",
        arguments: { confirm_desktop_change: true },
      }),
    );
    console.log(`AT-SPI enabled=${enabled.enabled}`);

    let homeWindow = null;
    for (const maxNodes of [1000, 2000]) {
      const tree = jsonOf(
        await wayland.callTool({
          name: "a11y_tree",
          arguments: {
            max_nodes: maxNodes,
            max_depth: 4,
            include_text: false,
          },
        }),
      );
      homeWindow = findNode(
        tree.tree,
        (node) => node.role === "window" && node.name === "Home",
      );
      console.log(
        `a11y_tree max_nodes=${maxNodes} Home=${homeWindow ? "encontrada" : "no"}`,
      );
      if (homeWindow) {
        break;
      }
    }
    if (!homeWindow?.ref_id) {
      throw new Error("AT-SPI no encontró la ventana Home de Nautilus");
    }

    const acted = jsonOf(
      await wayland.callTool({
        name: "a11y_act",
        arguments: { ref_id: homeWindow.ref_id, action: "window.close" },
      }),
    );
    console.log(`a11y_act window.close result=${acted.result}`);
    nautilusAddress = null;

    await sleep(500);
    if (await findNautilus(hypr)) {
      throw new Error("Nautilus sigue abierto después de a11y_act");
    }
    console.log("Nautilus cerrado por accesibilidad");

    console.log("== Playwright MCP: buscar OpenCode en YouTube ==");
    await playwright.callTool({
      name: "browser_navigate",
      arguments: { url: "https://www.youtube.com" },
    });
    const snapshot = textOf(
      await playwright.callTool({
        name: "browser_snapshot",
        arguments: {},
      }),
    );
    const searchRef = snapshot.match(/combobox "Search" \[ref=(e\d+)\]/)?.[1];
    const target = searchRef ?? 'input[name="search_query"]';
    console.log(`buscador target=${target}`);

    await playwright.callTool({
      name: "browser_type",
      arguments: { target, text: "OpenCode", submit: true },
    });
    await sleep(3500);
    const results = textOf(
      await playwright.callTool({
        name: "browser_find",
        arguments: { text: "OpenCode" },
      }),
    );
    if (!results.includes("OpenCode")) {
      throw new Error("YouTube no devolvió resultados de OpenCode");
    }
    console.log("YouTube devolvió resultados de OpenCode sin capturas");
    await playwright.callTool({ name: "browser_close", arguments: {} });

    console.log("== Hyprland MCP: captura final ==");
    const shot = jsonOf(
      await hypr.callTool({
        name: "screenshot",
        arguments: { path: "./.screenshots/mcp-task.png" },
      }),
    );
    const shotPath = path.resolve(root, ".screenshots/mcp-task.png");
    if (!fs.existsSync(shotPath)) {
      throw new Error(`no se creó la captura ${shotPath}`);
    }
    console.log(
      `captura=${shot.path} ${shot.width}x${shot.height} ${shot.bytes} bytes`,
    );

    console.log("TAREA MCP OK");
  } finally {
    try {
      if (nautilusAddress) {
        await hypr.callTool({
          name: "close_window",
          arguments: { address: nautilusAddress },
        });
      }
    } catch {
      // La limpieza no debe ocultar el error original.
    }
    await playwright?.close().catch(() => {});
    await wayland?.close().catch(() => {});
    await hypr?.close().catch(() => {});
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
