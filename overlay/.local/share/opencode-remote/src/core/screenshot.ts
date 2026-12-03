import { mkdir, open, stat } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import type { ScreenshotResult } from "./types.js";
import {
  getMonitors,
  HyprlandError,
  runCommand,
} from "./hyprland.js";

function logicalWidth(width: number, scale: number): number {
  return Math.round(width / (scale || 1));
}

async function pngDimensions(filePath: string): Promise<{ width: number; height: number }> {
  const handle = await open(filePath, "r");
  try {
    const buffer = Buffer.alloc(24);
    const { bytesRead } = await handle.read(buffer, 0, 24, 0);
    if (bytesRead < 24) {
      throw new Error("PNG incompleto");
    }
    const signature = buffer.subarray(0, 8).toString("hex");
    if (signature !== "89504e470d0a1a0a") {
      throw new Error("El archivo no es un PNG");
    }
    return {
      width: buffer.readUInt32BE(16),
      height: buffer.readUInt32BE(20),
    };
  } finally {
    await handle.close();
  }
}

export async function screenshot(
  options: { path?: string; monitor?: string } = {},
): Promise<ScreenshotResult> {
  const monitors = await getMonitors();
  if (monitors.length === 0) {
    throw new HyprlandError("No hay monitores conectados");
  }

  const outPath = options.path
    ? path.resolve(process.cwd(), options.path)
    : path.join(
        os.homedir(),
        ".cache",
        "opencode-remote",
        `screenshot-${Date.now()}.png`,
      );

  await mkdir(path.dirname(outPath), { recursive: true });

  if (options.monitor) {
    const monitor = monitors.find(
      (candidate) =>
        candidate.name === options.monitor ||
        candidate.description === options.monitor,
    );
    if (!monitor) {
      const available = monitors.map((candidate) => candidate.name).join(", ");
      throw new HyprlandError(
        `Monitor no encontrado: "${options.monitor}". Disponibles: ${available}`,
      );
    }
    await runCommand("grim", ["-o", monitor.name, outPath], 30_000);
  } else {
    const minX = Math.min(...monitors.map((monitor) => monitor.x));
    const minY = Math.min(...monitors.map((monitor) => monitor.y));
    const maxX = Math.max(
      ...monitors.map(
        (monitor) => monitor.x + logicalWidth(monitor.width, monitor.scale),
      ),
    );
    const maxY = Math.max(
      ...monitors.map(
        (monitor) => monitor.y + logicalWidth(monitor.height, monitor.scale),
      ),
    );
    const width = maxX - minX;
    const height = maxY - minY;
    await runCommand(
      "grim",
      ["-g", `${minX},${minY} ${width}x${height}`, outPath],
      30_000,
    );
  }

  const fileStat = await stat(outPath);
  if (!fileStat.isFile() || fileStat.size === 0) {
    throw new HyprlandError(`La captura no se escribió correctamente: ${outPath}`);
  }

  let dimensions: { width: number; height: number };
  try {
    dimensions = await pngDimensions(outPath);
  } catch {
    const monitor = options.monitor
      ? monitors.find((candidate) => candidate.name === options.monitor)
      : undefined;
    if (monitor) {
      dimensions = {
        width: monitor.width,
        height: monitor.height,
      };
    } else {
      const minX = Math.min(...monitors.map((item) => item.x));
      const minY = Math.min(...monitors.map((item) => item.y));
      const maxX = Math.max(
        ...monitors.map(
          (item) => item.x + logicalWidth(item.width, item.scale),
        ),
      );
      const maxY = Math.max(
        ...monitors.map(
          (item) => item.y + logicalWidth(item.height, item.scale),
        ),
      );
      dimensions = { width: maxX - minX, height: maxY - minY };
    }
  }

  return {
    path: outPath,
    width: dimensions.width,
    height: dimensions.height,
    bytes: fileStat.size,
    ...(options.monitor ? { monitor: options.monitor } : {}),
  };
}
