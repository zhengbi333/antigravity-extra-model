import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const targetDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'extra-model');

async function copyDir(src, dest) {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyDir(srcPath, destPath);
    } else {
      await fs.copyFile(srcPath, destPath);
    }
  }
}

async function main() {
  // Ensure build outputs exist
  await fs.access(path.join(rootDir, 'dist', 'server.mjs'));
  await fs.access(path.join(rootDir, 'dist', 'app.html'));

  await fs.mkdir(targetDir, { recursive: true });

  for (const file of ['plugin.json', 'mcp_config.json', 'README.md', 'README.zh-CN.md', 'LICENSE']) {
    const srcFile = path.join(rootDir, file);
    try {
      await fs.copyFile(srcFile, path.join(targetDir, file));
    } catch {
      // Optional README might not exist during early build
    }
  }

  for (const dir of ['dist', 'assets', 'skills', 'rules', 'agents']) {
    const srcDir = path.join(rootDir, dir);
    try {
      await fs.access(srcDir);
      await copyDir(srcDir, path.join(targetDir, dir));
    } catch {
      // Skip optional directories if absent
    }
  }

  console.log(`[install-plugin] Installed extra-model plugin to: ${targetDir}`);
}

main().catch((err) => {
  console.error('[install-plugin] Failed:', err);
  process.exit(1);
});
