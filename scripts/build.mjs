import { buildClassData } from "./class-data.mjs";
import { stateKey } from '../features/buff-simulator/frontend/storage-keys.ts';
import { readSitePage } from './site-shell.mjs';
import { preparePageResources, shareSimulatorCss, integrateThemes } from './site-resources.mjs';
import { isPublishableDataFile, publicGameData } from './public-game-data.mjs';
import { cleanOutput, contentHash, minifyCss, preloadLinks, preloadStartup, productionAssets, staticModules, writeProduction } from './production-assets.mjs';
import { cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = resolve(root, "dist");
const require = createRequire(import.meta.url);
const packagePath = require.resolve("typescript/package.json");
const compilerPackage = JSON.parse(await readFile(packagePath, "utf8"));
const compilerPath = resolve(dirname(packagePath), compilerPackage.bin.tsc);

// Remove only the generated dist directory inside this project.
if (dirname(output) !== root || output !== join(root, "dist")) {
  throw new Error("Invalid build output directory.");
}
await cleanOutput(root, 'site-dist');
await cleanOutput(root, 'dist');

const compilation = spawnSync(process.execPath, [compilerPath, "-p", "tsconfig.build.json"], {
  cwd: root,
  stdio: "inherit",
});
if (compilation.error) throw compilation.error;
if (compilation.status !== 0) process.exit(compilation.status ?? 1);

await mkdir(join(output, "frontend"), { recursive: true });
await mkdir(join(output, "data", "examples"), { recursive: true });
for (const file of await readdir(join(root, "data", "examples"))) {
  if (file.endsWith(".json") && isPublishableDataFile(file)) {
    await cp(join(root, "data", "examples", file), join(output, "data", "examples", file));
  }
}
const { GAME_DATA_FILES } = await import(pathToFileURL(join(output, "frontend", "data.js")).href);
const bundledData = Object.fromEntries(await Promise.all(Object.entries(GAME_DATA_FILES).map(async ([key, file]) => [
  key,
  JSON.parse(await readFile(join(root, "data", file), "utf8")),
])));
Object.assign(bundledData, buildClassData(bundledData));
const mapping = bundledData.mapping;
const catalogFiles = [...new Set([...mapping.selections.map((entry) => entry.catalogFile), mapping.magicStoneSelections.catalogFile])];
bundledData.catalogs = Object.fromEntries(await Promise.all(catalogFiles.map(async (file) => [
  file,
  JSON.parse(await readFile(join(root, "data", file), "utf8")),
])));
const bundledDataJson = `${JSON.stringify(publicGameData(bundledData))}\n`;
await writeFile(join(output, "data", "game-data.json"), bundledDataJson);
const dataRevision = createHash("sha256").update(bundledDataJson).digest("hex").slice(0, 16);
const revisionResult = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" });
const buildRevision = revisionResult.status === 0 ? `${revisionResult.stdout.trim()}-${dataRevision}` : `build-${Date.now()}-${dataRevision}`;
const sourceIndexHtml = await readSitePage();
const optimized = await productionAssets({ root, compiled: output, html: sourceIndexHtml });
const stylesheetRevision = contentHash([...optimized.stylesheets].map(([file, css]) => `${file}\0${css}`).join("\n"));
const indexHtml = sourceIndexHtml
  .replaceAll("__BUILD_REVISION__", buildRevision)
  .replaceAll("__STYLESHEET_REVISION__", stylesheetRevision);
await writeFile(join(output, "index.html"), indexHtml);
for (const [file, content] of optimized.stylesheets) {
  await writeFile(join(output, "frontend", file), content);
}
const simulatorBuild = spawnSync(process.execPath, [join(root, "features", "buff-simulator", "scripts", "build.mjs")], {
  cwd: root,
  stdio: "inherit",
});
if (simulatorBuild.error) throw simulatorBuild.error;
if (simulatorBuild.status !== 0) process.exit(simulatorBuild.status ?? 1);
await cp(join(root, "features", "buff-simulator", "dist"), join(output, "buff-simulator"), { recursive: true });
await writeFile(join(output, ".nojekyll"), "");
const simulatorRoot = join(root, 'features', 'buff-simulator', 'site-dist');
async function includeSimulator(dir, prefix) {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    if (item.isDirectory()) await includeSimulator(join(dir, item.name), prefix + item.name + '/');
    else if (item.isFile()) optimized.files.set(prefix + item.name, await readFile(join(dir, item.name)));
    else throw new Error('Unsupported simulator output');
  }
}
await includeSimulator(simulatorRoot, 'buff-simulator/');
const shellCssPath = optimized.manifest.css.find(item => item.source === 'site-shell.css')?.path;
if (!shellCssPath || !optimized.files.has(shellCssPath)) throw new Error('Missing shared site shell CSS');
const optimizerTemplate = await readSitePage('features/ice-optimizer/index.html');
const shellLink = 'href="./frontend/site-shell.css"';
const optimizerStyleLink = 'href="./frontend/styles.css"';
if (optimizerTemplate.split(shellLink).length !== 2 || optimizerTemplate.split(optimizerStyleLink).length !== 2) {
  throw new Error('Invalid optimizer CSS references');
}
const optimizerCss = Buffer.from(minifyCss(await readFile(join(root, 'features', 'ice-optimizer', 'frontend', 'styles.css'), 'utf8')));
const optimizerCssPath = `assets/ice-optimizer-styles-${contentHash(optimizerCss)}.css`;
optimized.files.set(optimizerCssPath, optimizerCss);
optimized.manifest.css.push({ source: 'ice-optimizer/styles.css', path: optimizerCssPath });
optimized.manifest.files[optimizerCssPath] = { bytes: optimizerCss.length, hash: contentHash(optimizerCss) };
const { entries } = optimized;
const optimizerEntryPathHashed = entries['ice-optimizer'];
const optimizerWorkerPathHashed = entries['ice-worker'];
// Only fetch worker-only dependencies when a search starts, in parallel with the worker entry.
const pageModules = staticModules(optimized.manifest.js, optimizerEntryPathHashed);
const workerHints = [...staticModules(optimized.manifest.js, optimizerWorkerPathHashed)]
  .filter(path => path !== optimizerWorkerPathHashed && !pageModules.has(path))
  .map(path => `<meta name="optimizer-worker-dependency" content="../${path}">`).join('');
const gameDataPath = optimized.manifest.data['data/game-data.json'];
if (!gameDataPath) throw new Error('Missing optimizer game data');
const optimizerHtml = Buffer.from(preloadStartup(optimizerTemplate
  .replace('</head>', `${workerHints}\n  </head>`)
  .replace(shellLink, `href="../${shellCssPath}"`)
  .replace(optimizerStyleLink, `href="../${optimizerCssPath}"`)
  .replace('content="__OPTIMIZER_GAME_DATA_URL__"', `content="../${gameDataPath}"`)
  .replace('content="__OPTIMIZER_WORKER_URL__"', `content="../${optimizerWorkerPathHashed}"`)
  .replace('src="./frontend/main.js"', `src="../${optimizerEntryPathHashed}"`),
  optimized.manifest.js, optimizerEntryPathHashed, [gameDataPath], '../'));
if (optimizerHtml.includes('__OPTIMIZER_') || [shellCssPath, optimizerCssPath, optimizerEntryPathHashed,
  optimizerWorkerPathHashed, gameDataPath].some(asset => !optimized.files.has(asset))) {
  throw new Error('Optimizer deployment references are incomplete');
}
optimized.files.set('ice-optimizer/index.html', optimizerHtml);
optimized.manifest.files['ice-optimizer/index.html'] = { bytes: optimizerHtml.length, hash: contentHash(optimizerHtml) };

const scoreDirectory = join(root, 'features', 'transformation-score');
const scoreScript = entries['transformation-score'];
const scoreEngine = optimized.manifest.js[scoreScript].imports.find(
  item => item.kind === 'dynamic-import' && item.path === entries['ice-loadout']);
if (!scoreEngine) throw new Error('Missing transformation loadout module');
const scoreStyles = Buffer.from(minifyCss(await readFile(join(scoreDirectory, 'styles.css'), 'utf8')));
const scoreCss = `assets/transformation-score-${contentHash(scoreStyles)}.css`;
optimized.files.set(scoreCss, scoreStyles);
optimized.manifest.files[scoreCss] = { bytes: scoreStyles.length, hash: contentHash(scoreStyles) };
optimized.manifest.css.push({ source: 'transformation-score/styles.css', path: scoreCss });
const scoreTemplate = await readSitePage('features/transformation-score/index.html');
const scoreHtml = Buffer.from(preloadStartup(scoreTemplate
  .replace(shellLink, `href="../${shellCssPath}"`)
  .replace('href="./styles.css"', `href="../${scoreCss}"`)
  .replace('__SCORE_GAME_DATA__', '../' + gameDataPath)
  .replace('src="./main.js"', `src="../${scoreScript}"`),
  optimized.manifest.js, scoreScript, [gameDataPath], '../', { stateKey, entry: scoreEngine.path }));
optimized.files.set('transformation-score/index.html', scoreHtml);

const beneficiaryScript = entries['beneficiary-defense'];
const { js, transfer } = optimized.manifest;
const beneficiaryLinks = preloadLinks(js, beneficiaryScript, [gameDataPath], '../');
const validationLinks = preloadLinks(js, transfer, [], '../').hints.filter(link => !beneficiaryLinks.hints.includes(link));
const buffPage = 'buff-simulator/index.html';
optimized.files.set(buffPage, Buffer.from(optimized.files.get(buffPage).toString().replace('</head>',
  `<meta name="beneficiary-defense-url" content="../${beneficiaryScript}"><meta name="beneficiary-data-url" content="../${gameDataPath}">`
  + `<meta name="loadout-transfer-url" content="../${transfer}">`
  + `<template id="beneficiary-preloads">${beneficiaryLinks.hints.join('')}${beneficiaryLinks.dataHints.join('')}</template>`
  + `<template id="beneficiary-validation-preloads">${validationLinks.join('')}</template></head>`)));

shareSimulatorCss(optimized);
preparePageResources(optimized);
await integrateThemes(root, optimized);
optimized.manifest.pages = ['buff-simulator/asset-manifest.json'];
// A hotfix can keep the same footer. Identify the actual Pages deployment.
if (process.env.GITHUB_ACTIONS === 'true') optimized.manifest.commit = process.env.GITHUB_SHA;
optimized.files.set('asset-manifest.json', Buffer.from(JSON.stringify(optimized.manifest, null, 2)+'\n'));
await writeProduction(root, optimized.files);
console.log('Built deployment in site-dist/; dist/ retains Node test modules. Run pnpm run preview.');
