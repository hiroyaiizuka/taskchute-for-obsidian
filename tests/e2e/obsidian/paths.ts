import os from "node:os"
import path from "node:path"

/**
 * The Obsidian desktop build the suite runs against. Pinned so a run is
 * reproducible; bump it deliberately. Only releases that ship an AppImage
 * qualify — some tags (v1.13.8) are Android-only. The checksum is the digest
 * GitHub lists for Obsidian-<version>.AppImage on the release.
 */
export const PINNED_OBSIDIAN = {
  version: "1.13.7",
  appImageSha256: "e0d8e0a611624de8c9c7dcd8a9e648279fb0a0d552faa1312b7e4f3a5fa72663",
}

/** TASKCHUTE_E2E_OBSIDIAN_VERSION runs a one-off check against another release. */
export const OBSIDIAN_VERSION = process.env.TASKCHUTE_E2E_OBSIDIAN_VERSION ?? PINNED_OBSIDIAN.version

export const PLUGIN_ID = "taskchute-plus"

export const REPO_ROOT = path.resolve(__dirname, "../../..")

/** Downloads and extracted libraries live here, shared across runs. */
export function cacheRoot(): string {
  const base = process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache")
  return process.env.TASKCHUTE_E2E_CACHE ?? path.join(base, "taskchute-e2e")
}

/** Where main.js, manifest.json and styles.css are copied from. */
export function pluginArtifactsDir(): string {
  return process.env.TASKCHUTE_E2E_PLUGIN_DIR ?? REPO_ROOT
}
