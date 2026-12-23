/**
 * Builds the Milestone 0 capture kit as two unpacked extensions:
 *
 *   dist/capture-kit/      the owner build: storage and YouTube host access, nothing else
 *   dist/capture-kit-lab/  the lab build: adds the redirect rules from rules/ and the rule-match log
 *
 * `node scripts/build-capture-kit.ts --zip` also writes dist/content-wall-capture-kit.zip (owner build).
 * The output is plain, unminified JavaScript so that it can be read before it is loaded.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { KIT_VERSION } from '../tools/capture-kit/src/protocol.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const kit = join(root, 'tools/capture-kit');

interface Manifest {
  name: string;
  permissions: string[];
  declarative_net_request?: unknown;
  [key: string]: unknown;
}

export interface KitBuild {
  owner: string;
  lab: string;
}

export async function buildCaptureKit(): Promise<KitBuild> {
  const owner = join(root, 'dist/capture-kit');
  const lab = join(root, 'dist/capture-kit-lab');
  const manifest = JSON.parse(readFileSync(join(kit, 'static/manifest.json'), 'utf8')) as Manifest;

  for (const [dir, withRules] of [
    [owner, false],
    [lab, true],
  ] as const) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    await build({
      absWorkingDir: root,
      entryPoints: ['main-world', 'isolated', 'background', 'panel'].map((name) => ({
        in: join(kit, `src/${name}.ts`),
        out: name,
      })),
      outdir: dir,
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: 'chrome111',
      legalComments: 'none',
      logLevel: 'warning',
    });
    cpSync(join(kit, 'static/panel.html'), join(dir, 'panel.html'));
    cpSync(join(kit, 'README.md'), join(dir, 'README.md'));
    // One version for the browser's extensions page and for the report: the one the kit's code names.
    const variant: Manifest = { ...manifest, version: KIT_VERSION };
    if (withRules) {
      variant.name = `${manifest.name} (lab)`;
      mkdirSync(join(dir, 'rules'));
      cpSync(join(root, 'rules/shorts-redirect.json'), join(dir, 'rules/shorts-redirect.json'));
    } else {
      variant.permissions = manifest.permissions.filter((name) => !name.startsWith('declarativeNetRequest'));
      delete variant.declarative_net_request;
    }
    writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(variant, null, 2)}\n`);
  }
  return { owner, lab };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const built = await buildCaptureKit();
  console.log(`Built ${built.owner}`);
  console.log(`Built ${built.lab}`);
  if (process.argv.includes('--zip')) {
    const zip = join(root, 'dist/content-wall-capture-kit.zip');
    rmSync(zip, { force: true });
    execFileSync('zip', ['-q', '-r', zip, 'capture-kit'], { cwd: join(root, 'dist') });
    console.log(`Wrote ${zip}`);
  }
}
