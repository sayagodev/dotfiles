import { chmod, cp, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "src", "ui", "atspi_bridge.py");
const targetDir = path.join(root, "dist", "ui");
const target = path.join(targetDir, "atspi_bridge.py");

await mkdir(targetDir, { recursive: true });
await cp(source, target);
await chmod(target, 0o755);
console.log(`copiado ${path.relative(root, target)}`);
