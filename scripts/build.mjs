import { build as viteBuild } from 'vite';
import { Resvg } from '@resvg/resvg-js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');

async function generateIcons() {
  const svgPath = path.join(rootDir, 'assets', 'icon.svg');
  const svg = await fs.readFile(svgPath, 'utf8');
  const iconsDir = path.join(distDir, 'icons');
  await fs.mkdir(iconsDir, { recursive: true });

  for (const size of [16, 32, 48, 128]) {
    const resvg = new Resvg(svg, {
      fitTo: { mode: 'width', value: size },
    });
    const pngData = resvg.render();
    const pngBuffer = pngData.asPng();
    await fs.writeFile(path.join(iconsDir, `icon${size}.png`), pngBuffer);
  }
}

async function copyManifest() {
  const src = path.join(rootDir, 'public', 'manifest.json');
  const dest = path.join(distDir, 'manifest.json');
  await fs.copyFile(src, dest);
}

async function buildPages() {
  await viteBuild({
    root: path.join(rootDir, 'src'),
    base: './',
    logLevel: 'warn',
    build: {
      outDir: distDir,
      emptyOutDir: false,
      sourcemap: false,
      minify: true,
      rollupOptions: {
        input: {
          popup: path.join(rootDir, 'src', 'popup.html'),
          scanner: path.join(rootDir, 'src', 'scanner.html'),
          welcome: path.join(rootDir, 'src', 'welcome.html'),
          sync: path.join(rootDir, 'src', 'sync.html'),
        },
        output: {
          entryFileNames: 'assets/[name].js',
          chunkFileNames: 'assets/[name]-[hash].js',
          assetFileNames: 'assets/[name].[ext]',
        },
      },
    },
  });
}

async function buildBackground() {
  await viteBuild({
    root: rootDir,
    logLevel: 'warn',
    build: {
      outDir: distDir,
      emptyOutDir: false,
      sourcemap: false,
      minify: true,
      lib: {
        entry: path.join(rootDir, 'src', 'background', 'index.ts'),
        formats: ['es'],
        fileName: () => 'background.js',
      },
      rollupOptions: {
        output: {
          codeSplitting: false,
        },
      },
    },
  });
}

async function buildContentScript() {
  await viteBuild({
    root: rootDir,
    logLevel: 'warn',
    build: {
      outDir: distDir,
      emptyOutDir: false,
      sourcemap: false,
      minify: true,
      lib: {
        entry: path.join(rootDir, 'src', 'content', 'index.ts'),
        name: 'TwoFangContent',
        formats: ['iife'],
        fileName: () => 'content.js',
      },
      rollupOptions: {
        output: {
          codeSplitting: false,
        },
      },
    },
  });
}

async function runBuild() {
  const start = Date.now();
  await fs.rm(distDir, { recursive: true, force: true });
  await fs.mkdir(distDir, { recursive: true });

  await Promise.all([
    generateIcons(),
    copyManifest(),
    buildPages(),
    buildBackground(),
    buildContentScript(),
  ]);

  console.log(`Built 2fang extension to dist/ in ${Date.now() - start}ms`);
}

runBuild().catch((err) => {
  console.error(err);
  process.exit(1);
});
