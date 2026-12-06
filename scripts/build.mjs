import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(rootDir, 'dist');

async function build() {
  await fs.mkdir(distDir, { recursive: true });

  // 1. Bundle the Stdio MCP server into a self-contained ESM file with node built-ins externalized.
  await esbuild.build({
    entryPoints: [path.join(rootDir, 'src', 'server.ts')],
    outfile: path.join(distDir, 'server.mjs'),
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'esm',
    banner: {
      // Allow CJS dependencies bundled into ESM to call dynamic require('node:...') safely.
      js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
    },
    minify: false,
    sourcemap: false,
  });

  // 2. Bundle the MCP App UI script & inline CSS+JS into one self-contained HTML file (required by CSP).
  const uiJsResult = await esbuild.build({
    entryPoints: [path.join(rootDir, 'ui', 'app.ts')],
    bundle: true,
    write: false,
    platform: 'browser',
    target: 'es2022',
    format: 'iife',
    minify: true,
  });

  const cssText = await fs.readFile(path.join(rootDir, 'ui', 'styles.css'), 'utf8');
  const htmlTemplate = await fs.readFile(path.join(rootDir, 'ui', 'index.html'), 'utf8');
  const jsText = uiJsResult.outputFiles[0].text;

  // Escape closing tags safely when inlining inside <script>/<style>.
  const safeCss = cssText.replace(/<\/style>/gi, '<\\/style>');
  const safeJs = jsText.replace(/<\/script>/gi, '<\\/script>');

  const finalHtml = htmlTemplate
    .replace('<!-- __INLINE_STYLE__ -->', () => `<style>\n${safeCss}\n</style>`)
    .replace('<!-- __INLINE_SCRIPT__ -->', () => `<script>\n${safeJs}\n</script>`);

  await fs.writeFile(path.join(distDir, 'app.html'), finalHtml, 'utf8');
  console.log('[build] Built dist/server.mjs and dist/app.html successfully.');
}

build().catch((err) => {
  console.error('[build] Failed:', err);
  process.exit(1);
});
