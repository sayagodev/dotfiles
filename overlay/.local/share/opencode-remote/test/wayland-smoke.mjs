import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const env = {};
for (const [key, value] of Object.entries(process.env)) {
  if (value !== undefined) {
    env[key] = value;
  }
}

const tools =
  "doctor,screenshot,get_app_state,move,click,mouse_button,key,type_text,release_all,batch,a11y_enable,a11y_tree,a11y_find,a11y_act";

const transport = new StdioClientTransport({
  command: "wayland-mcp",
  args: ["--tools", tools],
  env,
  stderr: "inherit",
});

const client = new Client(
  { name: "wayland-smoke", version: "0.1.0" },
  { capabilities: {} },
);

try {
  await client.connect(transport);
  const listed = await client.listTools();
  const names = listed.tools.map((tool) => tool.name).sort();
  console.log(`tools (${names.length}): ${names.join(", ")}`);
  if (names.length !== 14) {
    throw new Error(`esperaba 14 herramientas, hay ${names.length}`);
  }

  const doctor = await client.callTool({ name: "doctor", arguments: {} });
  if (doctor.isError) {
    throw new Error(JSON.stringify(doctor.content));
  }
  console.log("doctor OK");

  console.log(
    "Wayland MCP smoke OK (tools + doctor; captures are covered by grim/e2e)",
  );
} finally {
  await client.close();
}
