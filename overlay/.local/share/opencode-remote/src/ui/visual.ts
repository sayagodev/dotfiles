import { mkdir, readFile, rename, stat } from "node:fs/promises";
import { open } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  getWindows,
  normalizeWindow,
  resolveSelector,
  runCommand,
} from "../core/hyprland.js";
import { screenshot as fullScreenshot } from "../core/screenshot.js";
import type { NormalizedWindow } from "../core/types.js";
import type { VisualCapture } from "./types.js";

async function pngSize(filePath: string): Promise<{ width: number; height: number }> {
  const handle = await open(filePath, "r");
  try {
    const buffer = Buffer.alloc(24);
    const { bytesRead } = await handle.read(buffer, 0, 24, 0);
    if (bytesRead < 24) throw new Error("PNG incompleto");
    if (buffer.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") {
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

async function downscale(filePath: string, maxDimension: number): Promise<void> {
  if (!maxDimension || maxDimension <= 0) return;
  const temp = `${filePath}.resize.png`;
  try {
    await runCommand(
      "magick",
      [filePath, "-resize", `${maxDimension}x${maxDimension}>`, temp],
      20_000,
    );
    await rename(temp, filePath);
  } catch {
    // ImageMagick is optional; the capture remains valid without downscaling.
  }
}

interface OcrResult {
  text: string;
  words: Array<{
    text: string;
    x: number;
    y: number;
    width: number;
    height: number;
    confidence: number;
  }>;
}

async function ocr(filePath: string): Promise<OcrResult> {
  const raw = await runCommand(
    "tesseract",
    [filePath, "stdout", "-l", "eng", "--psm", "6", "tsv"],
    30_000,
  );
  const words: OcrResult["words"] = [];
  for (const line of raw.split("\n")) {
    const columns = line.split("\t");
    if (columns.length < 12 || columns[0] === "level") continue;
    const text = columns[11]?.trim();
    const confidenceNumber = Number(columns[10]);
    if (!text || !Number.isFinite(confidenceNumber) || confidenceNumber < 40) continue;
    words.push({
      text,
      x: Number(columns[6]) || 0,
      y: Number(columns[7]) || 0,
      width: Number(columns[8]) || 0,
      height: Number(columns[9]) || 0,
      confidence: Math.round(confidenceNumber),
    });
    if (words.length >= 120) break;
  }
  return { text: words.map((word) => word.text).join(" "), words };
}

async function findWindow(selector: string): Promise<NormalizedWindow> {
  const resolved = await resolveSelector(selector);
  const address = resolved.startsWith("address:") ? resolved.slice(8) : "";
  const windows = (await getWindows()).map(normalizeWindow);
  const match =
    windows.find((window) => window.address === address) ??
    windows.find((window) => {
      if (resolved.startsWith("class:")) {
        const needle = resolved.slice(6).replace(/^\^|\$$/g, "").toLowerCase();
        return window.class.toLowerCase() === needle;
      }
      if (resolved.startsWith("title:")) {
        return window.title.toLowerCase().includes(resolved.slice(6).toLowerCase());
      }
      return false;
    });
  if (!match) {
    throw new Error(`No se encontró la ventana ${selector}`);
  }
  return match;
}

export async function captureVisual(options: {
  path?: string;
  window?: string;
  region?: { x: number; y: number; width: number; height: number };
  maxDimension?: number;
  ocr?: boolean;
}): Promise<VisualCapture> {
  let outPath = options.path
    ? path.resolve(process.cwd(), options.path)
    : path.join(os.homedir(), ".cache", "opencode-remote", `visual-${Date.now()}.png`);
  await mkdir(path.dirname(outPath), { recursive: true });

  let window: NormalizedWindow | undefined;
  if (options.window) {
    window = await findWindow(options.window);
  }

  if (options.region) {
    if (
      options.region.width <= 0 ||
      options.region.height <= 0 ||
      options.region.width > 10000 ||
      options.region.height > 10000
    ) {
      throw new Error("Región inválida");
    }
    await runCommand(
      "grim",
      [
        "-g",
        `${options.region.x},${options.region.y} ${options.region.width}x${options.region.height}`,
        outPath,
      ],
      30_000,
    );
  } else if (window) {
    await runCommand(
      "grim",
      ["-g", `${window.x},${window.y} ${window.width}x${window.height}`, outPath],
      30_000,
    );
  } else {
    const result = await fullScreenshot({ path: outPath });
    outPath = result.path;
  }

  await downscale(outPath, options.maxDimension ?? 1600);
  const dimensions = await pngSize(outPath);
  const fileStat = await stat(outPath);
  const result: VisualCapture = {
    path: outPath,
    width: dimensions.width,
    height: dimensions.height,
    bytes: fileStat.size,
    ...(window ? { window: `${window.class}: ${window.title}`, region: options.region } : {}),
    ...(options.region ? { region: options.region } : {}),
  };
  if (options.ocr) {
    try {
      result.ocr = await ocr(outPath);
    } catch (error: unknown) {
      result.ocrError = error instanceof Error ? error.message : String(error);
    }
  }
  return result;
}

export async function readImage(filePath: string): Promise<Buffer> {
  return readFile(filePath);
}
