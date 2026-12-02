import { cp, lstat, mkdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const PACKAGE_NAME = "dsh-clash-sentinel";

function parseArgs(argv) {
  let profile = "desktop";
  let action = "install";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--profile" && argv[i + 1]) {
      profile = argv[i + 1];
      i += 1;
    } else if (arg === "--uninstall" || arg === "--remove") {
      action = "uninstall";
    } else if (arg === "--status") {
      action = "status";
    }
  }
  return { profile, action };
}

async function exists(p) {
  try {
    await lstat(p);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const { profile, action } = parseArgs(process.argv.slice(2));
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
  const profileDir = path.join(dshHome, "profiles", profile);
  const targetDir = path.join(profileDir, "node_modules", PACKAGE_NAME);

  if (action === "status") {
    const installed = await exists(targetDir);
    console.log(
      `[deploy-local] profile=${profile} installed=${installed} target=${targetDir}`,
    );
    return;
  }

  if (action === "uninstall") {
    if (await exists(targetDir)) {
      await rm(targetDir, { recursive: true, force: true });
      console.log(`[deploy-local] Removed ${PACKAGE_NAME} from ${targetDir}`);
    } else {
      console.log(`[deploy-local] ${PACKAGE_NAME} is not present in ${targetDir}`);
    }
    return;
  }

  const libIndex = path.join(rootDir, "lib", "index.js");
  const libClient = path.join(rootDir, "lib", "client.js");
  if (!(await exists(libIndex)) || !(await exists(libClient))) {
    throw new Error("Build artifacts missing in lib/. Run `npm run build` first.");
  }

  // If already symlinked/linked to this checkout by plugin_manager, skip overwriting the link
  if (await exists(targetDir)) {
    const info = await lstat(targetDir);
    if (info.isSymbolicLink()) {
      console.log(`[deploy-local] ${targetDir} is already linked to local checkout; build artifacts are live.`);
      return;
    }
    await rm(targetDir, { recursive: true, force: true });
  }

  await mkdir(targetDir, { recursive: true });
  const filesToCopy = ["package.json", "cordis.patch.yml", "lib", "README.md"];
  for (const rel of filesToCopy) {
    const src = path.join(rootDir, rel);
    if (await exists(src)) {
      await cp(src, path.join(targetDir, rel), { recursive: true });
    }
  }

  const [idxStat, cliStat] = await Promise.all([stat(libIndex), stat(libClient)]);
  console.log(
    `[deploy-local] Synced ${PACKAGE_NAME} -> ${targetDir} ` +
      `(host ${(idxStat.size / 1024).toFixed(1)} KB, client ${(cliStat.size / 1024).toFixed(1)} KB)`,
  );
}

main().catch((err) => {
  console.error("[deploy-local] failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
