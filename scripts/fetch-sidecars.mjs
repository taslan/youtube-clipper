#!/usr/bin/env node
/**
 * Download yt-dlp and ffmpeg sidecars for the current host into src-tauri/binaries/
 * with the target-triple suffix required by Tauri externalBin.
 */
import { createWriteStream, chmodSync, existsSync, mkdirSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";
import { createGunzip } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const binariesDir = join(__dirname, "..", "src-tauri", "binaries");

function hostTriple() {
  const rustc = execSync("rustc -vV", { encoding: "utf8" });
  const match = rustc.match(/host:\s+(\S+)/);
  if (!match) throw new Error("Could not detect rustc host triple");
  return match[1];
}

async function download(url, dest, { gunzip = false } = {}) {
  console.log(`Downloading ${url}`);
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`Failed to download ${url}: ${res.status}`);
  const body = Readable.fromWeb(res.body);
  const out = createWriteStream(dest);
  if (gunzip) {
    await pipeline(body, createGunzip(), out);
  } else {
    await pipeline(body, out);
  }
  try {
    chmodSync(dest, 0o755);
  } catch {
    /* windows */
  }
  console.log(`Wrote ${dest}`);
}

function ytDlpUrl(triple) {
  // https://github.com/yt-dlp/yt-dlp/releases
  if (triple.includes("apple-darwin") && triple.startsWith("aarch64")) {
    return "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos";
  }
  if (triple.includes("apple-darwin")) {
    return "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos";
  }
  if (triple.includes("linux") && triple.startsWith("aarch64")) {
    return "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux_aarch64";
  }
  if (triple.includes("linux")) {
    return "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux";
  }
  if (triple.includes("windows")) {
    return "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";
  }
  throw new Error(`Unsupported triple for yt-dlp: ${triple}`);
}

function ffmpegUrl(triple) {
  // Static builds from evermeet (mac) / johnvansickle (linux) / gyan (windows) are large;
  // use BtbN GitHub builds which are reliable for sidecars.
  if (triple === "aarch64-apple-darwin") {
    // evermeet only ships x86_64; use osxexperts or homebrew copy fallback via GitHub release mirrors
    return {
      url: "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.0/ffmpeg-darwin-arm64.gz",
      gunzip: true,
    };
  }
  if (triple === "x86_64-apple-darwin") {
    return {
      url: "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.0/ffmpeg-darwin-x64.gz",
      gunzip: true,
    };
  }
  if (triple === "x86_64-unknown-linux-gnu") {
    return {
      url: "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.0/ffmpeg-linux-x64.gz",
      gunzip: true,
    };
  }
  if (triple === "aarch64-unknown-linux-gnu") {
    return {
      url: "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.0/ffmpeg-linux-arm64.gz",
      gunzip: true,
    };
  }
  if (triple.includes("windows")) {
    return {
      url: "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.0/ffmpeg-win32-x64.gz",
      gunzip: true,
    };
  }
  throw new Error(`Unsupported triple for ffmpeg: ${triple}`);
}

async function main() {
  mkdirSync(binariesDir, { recursive: true });
  const triple = hostTriple();
  console.log(`Host triple: ${triple}`);

  const ytDest = join(
    binariesDir,
    triple.includes("windows") ? `yt-dlp-${triple}.exe` : `yt-dlp-${triple}`,
  );
  const ffDest = join(
    binariesDir,
    triple.includes("windows") ? `ffmpeg-${triple}.exe` : `ffmpeg-${triple}`,
  );

  if (!existsSync(ytDest)) {
    await download(ytDlpUrl(triple), ytDest);
  } else {
    console.log(`Skip existing ${ytDest}`);
  }

  if (!existsSync(ffDest)) {
    const ff = ffmpegUrl(triple);
    await download(ff.url, ffDest, { gunzip: ff.gunzip });
  } else {
    console.log(`Skip existing ${ffDest}`);
  }

  console.log("Sidecars ready.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
