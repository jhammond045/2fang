import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const releaseDir = path.join(rootDir, 'release');

async function main() {
  const manifestRaw = await fs.readFile(path.join(distDir, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestRaw);
  const version = manifest.version;

  await fs.mkdir(releaseDir, { recursive: true });
  const zipName = `2fang-v${version}.zip`;
  const zipPath = path.join(releaseDir, zipName);
  await fs.rm(zipPath, { force: true });

  execFileSync('zip', ['-r', '-q', zipPath, '.'], { cwd: distDir });

  const stat = await fs.stat(zipPath);
  const kb = (stat.size / 1024).toFixed(1);
  console.log(`Packaged Chrome Web Store release: release/${zipName} (${kb} KB)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
