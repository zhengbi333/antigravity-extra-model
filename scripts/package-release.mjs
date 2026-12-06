import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const releaseRoot = path.join(rootDir, 'release');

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
  const pkg = JSON.parse(await fs.readFile(path.join(rootDir, 'plugin.json'), 'utf8'));
  const version = pkg.version || '0.3.0';

  // Ensure build outputs exist
  await fs.access(path.join(rootDir, 'dist', 'server.mjs'));
  await fs.access(path.join(rootDir, 'dist', 'app.html'));

  const stageDir = path.join(releaseRoot, 'extra-model');
  await fs.rm(stageDir, { recursive: true, force: true });
  await fs.mkdir(stageDir, { recursive: true });

  for (const file of [
    'plugin.json',
    'mcp_config.json',
    'README.md',
    'README.zh-CN.md',
    'LICENSE',
    'install.ps1',
    'install.sh',
  ]) {
    const src = path.join(rootDir, file);
    try {
      await fs.copyFile(src, path.join(stageDir, file));
    } catch {
      // Skip optional files if missing
    }
  }

  for (const dir of ['dist', 'assets', 'skills', 'rules', 'agents']) {
    await copyDir(path.join(rootDir, dir), path.join(stageDir, dir));
  }

  const zipName = `extra-model-v${version}.zip`;
  const zipPath = path.join(releaseRoot, zipName);
  await fs.rm(zipPath, { force: true });

  // Create cross-platform zip archive containing the ready-to-use `extra-model/` folder
  if (process.platform === 'win32') {
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `Compress-Archive -Path "${stageDir}" -DestinationPath "${zipPath}" -Force`,
      ],
      { stdio: 'inherit' },
    );
  } else {
    execFileSync('zip', ['-rq', zipPath, 'extra-model'], { cwd: releaseRoot, stdio: 'inherit' });
  }

  const stat = await fs.stat(zipPath);
  console.log(`[package-release] Created ${zipPath} (${(stat.size / 1024).toFixed(1)} KB)`);
}

main().catch((err) => {
  console.error('[package-release] Failed:', err);
  process.exit(1);
});
