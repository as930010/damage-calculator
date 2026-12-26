import { readSitePage } from '../../../scripts/site-shell.mjs';
import { buildBuffClassData } from './class-data.mjs';
import { cleanOutput, productionAssets, writeProduction } from '../../../scripts/production-assets.mjs';
import { isPublishableDataFile, publicGameData } from '../../../scripts/public-game-data.mjs';
import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = resolve(root, "dist");
if (dirname(output) !== root || output !== join(root, "dist")) {
  throw new Error("Refusing to clean an unexpected build directory");
}

const require = createRequire(import.meta.url);
const packagePath = require.resolve("typescript/package.json");
const compiler = JSON.parse(await readFile(packagePath, "utf8"));
const tsc = resolve(dirname(packagePath), compiler.bin.tsc);
await cleanOutput(root, 'site-dist');
await cleanOutput(root, 'dist');
const result = spawnSync(process.execPath, [tsc, "-p", "tsconfig.build.json"], {
  cwd: root,
  stdio: "inherit",
});
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);

await mkdir(join(output, "frontend"), { recursive: true });
await cp(join(root, "data"), join(output, "data"), { recursive: true,
  filter: isPublishableDataFile,
});
const dataDir = join(output, 'data');
const { classes, classEffects, skillReference } = buildBuffClassData(
  JSON.parse(await readFile(join(dataDir, 'classes.json'), 'utf8')),
  JSON.parse(await readFile(join(dataDir, 'skill-reference.json'), 'utf8')),
);
const generated = new Map([
  ['classes.json', classes], ['class-effects.json', classEffects], ['skill-reference.json', skillReference],
]);
for (const [file, document] of generated) {
  await writeFile(join(dataDir, file), JSON.stringify(publicGameData(document)) + '\n');
}
async function compactRuntimeJson(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await compactRuntimeJson(path);
    else if (entry.isFile() && entry.name.endsWith(".json") && !(directory === dataDir && generated.has(entry.name))) {
      const document = JSON.parse(await readFile(path, "utf8"));
      await writeFile(path, JSON.stringify(publicGameData(document)) + "\n");
    }
  }
}
await compactRuntimeJson(join(output, "data"));
await cp(join(root, "frontend", "styles.css"), join(output, "frontend", "styles.css"));
const sharedShellCss = await readFile(join(root, '..', '..', 'frontend', 'site-shell.css'), 'utf8');
await writeFile(join(output, 'frontend', 'site-shell.css'), sharedShellCss);
const buffHtml = await readSitePage('features/buff-simulator/index.html');
const hasSeasonalLink = buffHtml.includes('href="./frontend/seasonal-effects.css"');
const cssOverrides = { 'site-shell.css': sharedShellCss };
if (hasSeasonalLink) {
  const sharedSeasonalCss = await readFile(join(root, '..', '..', 'frontend', 'seasonal-effects.css'), 'utf8');
  await writeFile(join(output, 'frontend', 'seasonal-effects.css'), sharedSeasonalCss);
  cssOverrides['seasonal-effects.css'] = sharedSeasonalCss;
}
await writeFile(join(output, "index.html"), buffHtml);
await writeFile(join(output, ".nojekyll"), "");
await writeProduction(root, (await productionAssets({ root, compiled: output, buff: true, html: buffHtml,
  cssOverrides })).files);
console.log('Buff deployment built in site-dist/; Node modules in dist/.');
