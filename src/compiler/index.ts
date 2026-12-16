import { createHash } from 'node:crypto';
import {
  mkdirSync,
  writeFileSync,
  renameSync,
  existsSync,
  rmSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { join, dirname, resolve, relative, extname } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import semver from 'semver';
import { build } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { SourceSnapshot } from './source-snapshot.js';
import { buildError, stderrTail, type BuildStage } from './diagnostics.js';
import { buildEnvironment, buildReuse, captureBuildEnvironment } from './build-inputs.js';
import type { Graph } from './action-transform.js';
import type { Plugin } from 'vite';
import { PACKAGE_ROOT, PACKAGE_VERSION } from '../shared/paths.js';
import { PaneonError } from '../shared/types.js';
import type { Manifest, JsonValue, WatchInputs } from '../shared/types.js';
import { isLocalSource } from './watch-inputs.js';
import { ComponentActions } from './component-actions.js';
import {
  parseModule,
  staticRequirement,
  createGraph,
  resolveThirdParty,
} from './action-transform.js';
const require = createRequire(import.meta.url);
export const sdkPath = join(PACKAGE_ROOT, 'dist/sdk');
const uiEntry = join(PACKAGE_ROOT, 'dist/ui/index.js');
export function validateRequirement(
  entry: string,
  version = PACKAGE_VERSION,
  readSource?: (file: string) => string,
) {
  const range = staticRequirement(parseModule(entry, readSource), version);
  if (!range.trim() || !semver.validRange(range))
    throw new PaneonError(
      'INVALID_PANEON_REQUIREMENT',
      'requires.paneon must be a valid npm semver range.',
      { requiredRange: range, currentVersion: version, entryPath: entry },
    );
  if (!semver.satisfies(version, range, { includePrerelease: true }))
    throw new PaneonError(
      'PANEON_VERSION_UNSUPPORTED',
      'The panel requires a different Paneon version.',
      { requiredRange: range, currentVersion: version, entryPath: entry },
    );
  return range;
}
function typecheck(entry: string, snapshot: SourceSnapshot) {
  const options: ts.CompilerOptions = {
    noEmit: true,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    strict: true,
    skipLibCheck: true,
    allowImportingTsExtensions: true,
    types: ['node'],
    typeRoots: [dirname(dirname(require.resolve('@types/node/package.json')))],
    esModuleInterop: true,
  };
  const host = ts.createCompilerHost(options);
  host.fileExists = (file) => snapshot.exists(file, 'file');
  host.directoryExists = (file) => snapshot.exists(file, 'directory');
  host.readFile = (file) => {
    try {
      return isLocalSource(file) && !file.endsWith('/package.json')
        ? snapshot.track(() => snapshot.text(file))
        : snapshot.text(file);
    } catch {
      return undefined;
    }
  };
  host.resolveModuleNames = (names, containingFile) =>
    names.map((name) => {
      const mapped =
        name === '@qoggy/paneon/sdk'
          ? join(sdkPath, 'index.d.ts')
          : name === '@qoggy/paneon/ui'
            ? join(PACKAGE_ROOT, 'dist/ui/index.d.ts')
            : undefined;
      if (mapped && existsSync(mapped))
        return {
          resolvedFileName: mapped,
          extension: ts.Extension.Dts,
          isExternalLibraryImport: true,
        };
      const resolveNormal = () =>
        ts.resolveModuleName(name, containingFile, options, host).resolvedModule;
      const normal =
        name.startsWith('.') && isLocalSource(containingFile)
          ? snapshot.track(resolveNormal)
          : resolveNormal();
      if (normal) return normal;
      return ts.resolveModuleName(name, join(PACKAGE_ROOT, 'package.json'), options, host)
        .resolvedModule;
    });
  const program = ts.createProgram(
    [entry, join(dirname(require.resolve('vite/package.json')), 'client.d.ts')],
    options,
    host,
  );
  const errors = ts
    .getPreEmitDiagnostics(program)
    .filter((d) => d.category === ts.DiagnosticCategory.Error);
  if (errors.length) {
    const diagnostics = errors.map((d) => {
      const location =
        d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start) : undefined;
      let frame: string | undefined;
      if (d.file && location) {
        const line = location.line + 1;
        const start = Math.max(0, location.character - 120);
        const prefix = start ? '…' : '';
        const excerpt = d.file.text
          .split(/\r?\n/)
          [location.line].slice(start, location.character + 120);
        frame = `${line} | ${prefix}${excerpt}\n${' '.repeat(String(line).length + 3 + prefix.length + location.character - start)}^`;
      }
      return {
        code: d.code,
        message: ts.flattenDiagnosticMessageText(d.messageText, ' '),
        ...(d.file ? { file: d.file.fileName } : {}),
        ...(location ? { line: location.line + 1, column: location.character + 1 } : {}),
        ...(frame ? { frame } : {}),
      };
    });
    const { code: _code, message: firstMessage, ...firstDetails } = diagnostics[0];
    const reason =
      diagnostics.length === 1
        ? firstMessage
        : diagnostics
            .map((d) => {
              const location = d.file ? `${d.file}${d.line ? `:${d.line}:${d.column}` : ''}\n` : '';
              return `${location}TS${d.code}: ${d.message}`;
            })
            .join('\n\n');
    throw buildError(
      new PaneonError('BUILD_FAILED', reason, {
        entryPath: firstDetails.file ?? entry,
        ...firstDetails,
        diagnostic: reason,
        diagnostics,
      }),
      'typecheck',
      entry,
    );
  }
}
export function panelPlugin(
  entry: string,
  side: 'client' | 'server',
  graph: Graph = createGraph(entry, side),
): Plugin {
  return {
    name: 'paneon-actions',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source === '@qoggy/paneon/sdk' || source === '@qoggy/paneon/sdk/client')
        return join(sdkPath, side === 'client' ? 'client.js' : 'server.js');
      // The built UI entry only re-exports components; its extracted CSS is added to the frame.
      if (source === '@qoggy/paneon/ui')
        return existsSync(uiEntry)
          ? { id: uiEntry, moduleSideEffects: false }
          : join(PACKAGE_ROOT, 'src/ui/index.ts');
      if (
        source === 'react' ||
        source.startsWith('react/') ||
        source === 'react-dom' ||
        source.startsWith('react-dom/') ||
        source === 'zod'
      )
        return require.resolve(source);
      if (
        importer &&
        !source.startsWith('.') &&
        !source.startsWith('/') &&
        !source.startsWith('\0') &&
        !source.startsWith('node:') &&
        !source.includes('?') &&
        graph.modules.has(importer.split('?')[0])
      )
        return resolveThirdParty(source, importer);
    },
    transform(_code, id) {
      const file = id.split('?')[0];
      if (graph.sources.has(file)) return { code: graph.sources.get(file)!, map: null };
      return undefined;
    },
  };
}
function files(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? files(join(root, d.name)) : [join(root, d.name)],
  );
}
export type CompiledPanel = { manifest: Manifest; directory: string };
export async function compilePanel(
  entry: string,
  panelRoot: string,
  onWatchInputs?: (inputs: WatchInputs) => void,
): Promise<CompiledPanel> {
  entry = realpathSync(entry);
  const snapshot = new SourceSnapshot();
  try {
    return await compileSnapshot(entry, panelRoot, snapshot);
  } finally {
    onWatchInputs?.(snapshot.watchInputs());
  }
}
async function compileSnapshot(
  entry: string,
  panelRoot: string,
  snapshot: SourceSnapshot,
): Promise<CompiledPanel> {
  let stage: BuildStage = 'typecheck';
  let temporary: string | undefined;
  try {
    const readSource = (file: string) => snapshot.track(() => snapshot.text(file));
    const environment = buildEnvironment();
    const environmentFiles = captureBuildEnvironment(snapshot, entry);
    const range = validateRequirement(entry, PACKAGE_VERSION, readSource);
    typecheck(entry, snapshot);
    stage = 'dependency-graph';
    const isFile = (file: string) => snapshot.track(() => snapshot.exists(file, 'file'));
    const client = createGraph(entry, 'client', readSource, isFile);
    const server = createGraph(entry, 'server', readSource, isFile);
    const componentActions = new ComponentActions(snapshot);
    const dependencySet = new Set([
      ...environmentFiles,
      ...client.modules.keys(),
      ...server.modules.keys(),
      ...[...snapshot.files].filter(
        (path) =>
          !path.includes('/node_modules/') && !path.startsWith(join(PACKAGE_ROOT, 'dist') + '/'),
      ),
    ]);
    let dependencies = [...dependencySet].sort();
    const sourceHash = () => {
      const hash = createHash('sha256').update(PACKAGE_VERSION);
      for (const path of dependencies) hash.update(path).update(snapshot.read(path));
      return 'sha256:' + hash.digest('hex');
    };
    let revision = sourceHash();
    let directory = join(panelRoot, revision.replace(':', '-'));
    temporary = directory + '-build';
    const buildDirectory = temporary;
    rmSync(buildDirectory, { recursive: true, force: true });
    mkdirSync(buildDirectory, { recursive: true, mode: 0o700 });
    const buildPrefix = realpathSync(buildDirectory) + '/';
    const capturedResources = new Set<string>();
    const captureResource = (path: string) => {
      if (capturedResources.has(path)) return;
      capturedResources.add(path);
      snapshot.track(() => snapshot.read(path));
      dependencySet.add(path);
      if (extname(path) === '.css')
        for (const match of snapshot
          .text(path)
          .matchAll(/(?:url\(|@import\s+)["']?(\.[^"'\s)]+)["']?/g)) {
          const candidate = resolve(dirname(path), match[1].split('?')[0]);
          if (snapshot.track(() => snapshot.exists(candidate, 'file')))
            captureResource(realpathSync(candidate));
        }
    };
    const resourceGraph: Plugin = {
      name: 'paneon-resource-graph',
      enforce: 'pre',
      load(id) {
        const raw = id.split('?')[0];
        if (!existsSync(raw) || !statSync(raw).isFile()) return;
        const path = realpathSync(raw);
        if (path.startsWith(buildPrefix)) return;
        snapshot.read(path);
        if (path.includes('/node_modules/') || path.startsWith(join(PACKAGE_ROOT, 'dist') + '/'))
          return;
        captureResource(path);
        if (extname(path) === '.css') return snapshot.text(path);
      },
      generateBundle(_options, bundle) {
        componentActions.collect(bundle);
        for (const file of componentActions.files) dependencySet.add(file);
        const assets = Object.values(bundle).flatMap((output) =>
          output.type === 'asset' ? output.originalFileNames : [],
        );
        for (const file of new Set([...this.getModuleIds(), ...assets])) {
          const raw = file.split('?')[0];
          if (!existsSync(raw) || !statSync(raw).isFile()) continue;
          const path = realpathSync(raw);
          if (path.startsWith(buildPrefix)) continue;
          snapshot.read(path);
          if (path.includes('/node_modules/') || path.startsWith(join(PACKAGE_ROOT, 'dist') + '/'))
            continue;
          dependencySet.add(path);
        }
      },
    };
    const common = {
      configFile: false as const,
      root: dirname(entry),
      logLevel: 'silent' as const,
      plugins: [resourceGraph, panelPlugin(entry, 'client', client), tailwindcss()],
      oxc: { jsx: { development: false } },
      resolve: { dedupe: ['react', 'react-dom'] },
    };
    const frameSource = join(buildDirectory, 'frame-source.tsx');
    const nodeSource = join(buildDirectory, 'node-source.ts');
    const authorCss = join(buildDirectory, 'author.css');
    const authorSource = join(buildDirectory, 'author-source.txt');
    // Tailwind must scan exactly the captured client graph, including shared
    // components outside the entry directory. Transformed sources exclude action
    // implementations and unused exports; scanning the filesystem would include
    // unrelated/server-only content and could race the source snapshot.
    writeFileSync(authorSource, [...client.sources.values()].join('\n'));
    // One Tailwind pass covers the UI library and the author's sources, so each
    // utility appears once in Tailwind's order (a variant such as md:flex-row
    // after its base flex-col) and author classes resolve the library theme.
    const uiStyles = join(PACKAGE_ROOT, 'dist/ui/styles/library.css');
    const uiRoot = join(PACKAGE_ROOT, existsSync(uiStyles) ? 'dist/ui' : 'src/ui');
    writeFileSync(
      authorCss,
      [
        `@import ${JSON.stringify(require.resolve('tailwindcss/index.css'))} source(none);`,
        `@import ${JSON.stringify(existsSync(uiStyles) ? uiStyles : join(uiRoot, 'library.css'))};`,
        `@source ${JSON.stringify(uiRoot)};`,
        `@source not ${JSON.stringify(join(uiRoot, 'node_modules'))};`,
        `@source ${JSON.stringify(authorSource)};`,
      ].join('\n'),
    );
    // Tailwind reads the UI styles and scanned sources outside Vite's module
    // graph; record them so a rebuilt UI invalidates artifact reuse.
    for (const file of readdirSync(uiRoot, { recursive: true, encoding: 'utf8' }))
      if (!file.startsWith('node_modules') && /\.(css|js|tsx?)$/.test(file))
        snapshot.read(join(uiRoot, file));
    writeFileSync(
      frameSource,
      `import ${JSON.stringify(authorCss)};\nimport React,{useSyncExternalStore} from 'react';import {UIProvider} from '@qoggy/paneon/ui';import {createRoot} from 'react-dom/client';import definition from ${JSON.stringify(entry)};import {initializeBridge,PanelInputContext,getUI,subscribeUI,panelBrowserAction} from '@qoggy/paneon/sdk/client';\nfunction Environment(){const ui=useSyncExternalStore(subscribeUI,getUI);return React.createElement(UIProvider,{ui,onBrowserAction:panelBrowserAction},React.createElement(definition.render));}let mounted=false;window.addEventListener('message',(event)=>{const m=event.data;if(m?.paneon!==true||m.direction!=='init'||event.source!==parent||mounted)return;mounted=true;initializeBridge(m);createRoot(document.getElementById('root')!).render(React.createElement(PanelInputContext.Provider,{value:m.params},React.createElement(Environment)));});parent.postMessage({paneon:true,direction:'ready'},'*');`,
    );
    stage = 'client-build';
    await build({
      ...common,
      define: { 'process.env.NODE_ENV': JSON.stringify('production') },
      build: {
        outDir: join(buildDirectory, 'client'),
        emptyOutDir: true,
        sourcemap: false,
        minify: false,
        lib: { entry: frameSource, formats: ['es'], fileName: 'client' },
        rollupOptions: {
          // Avoid loading dependency graphs of unused component re-exports.
          experimental: { lazyBarrel: true },
          output: { entryFileNames: 'client.js', assetFileNames: '[name][extname]' },
        },
      },
    });
    const actions = [...server.actions];
    for (const action of componentActions.actions) {
      if (actions.some((existing) => existing.id === action.id))
        throw new PaneonError(
          'COMPONENT_ACTION_CONFLICT',
          'Panel and component action identities conflict.',
          { actionId: action.id },
        );
      actions.push(action);
    }
    writeFileSync(
      nodeSource,
      `import definition from ${JSON.stringify(entry)};\n${actions.map((a, i) => `import {${a.name} as a${i}} from ${JSON.stringify(a.file)};`).join('\n')}\nexport default definition;export const __paneonActions={${actions.map((a, i) => `${JSON.stringify(a.id)}:a${i}`).join(',')}};`,
    );
    stage = 'server-build';
    await build({
      ...common,
      plugins: [resourceGraph, panelPlugin(entry, 'server', server)],
      build: {
        outDir: join(buildDirectory, 'server'),
        emptyOutDir: true,
        ssr: nodeSource,
        sourcemap: false,
        minify: false,
        rollupOptions: { output: { entryFileNames: 'server.js' } },
      },
      ssr: { noExternal: true, external: [] },
    });
    dependencies = [...dependencySet].sort();
    revision = sourceHash();
    directory = join(panelRoot, revision.replace(':', '-'));
    const serverFile = join(buildDirectory, 'server/server.js');
    // Validation runs in an isolated child, never in the persistent control process.
    stage = 'metadata';
    const metadata = await inspectServer(serverFile, actions);
    const clientFiles = files(join(buildDirectory, 'client')).map((f) =>
      relative(join(buildDirectory, 'client'), f).replaceAll('\\', '/'),
    );
    const css = clientFiles
      .filter((f) => extname(f) === '.css')
      .map((f) => `<link rel="stylesheet" href="./${f}">`)
      .join('');
    writeFileSync(
      join(buildDirectory, 'client/frame.html'),
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${css}</head><body style="background:transparent"><div id="root"></div><script type="module" src="./client.js"></script></body></html>`,
    );
    const manifest: Manifest = {
      definitionId: metadata.definitionId,
      inputSchema: metadata.inputSchema,
      requires: { paneon: range },
      paneonVersion: PACKAGE_VERSION,
      revision,
      clientEntry: 'frame.html',
      serverEntry: 'server/server.js',
      assets: [...clientFiles, 'frame.html'],
      dependencies,
      actions: metadata.actions,
      watchInputs: snapshot.track(() => {
        for (const path of dependencies) snapshot.read(path);
        return snapshot.watchInputs();
      }),
      reuse: buildReuse(
        snapshot,
        buildDirectory,
        [...clientFiles, 'frame.html']
          .map((file) => 'client/' + file)
          .concat(
            files(join(buildDirectory, 'server')).map((file) => relative(buildDirectory, file)),
          ),
        environment,
      ),
    };
    writeFileSync(join(buildDirectory, 'manifest.json'), JSON.stringify(manifest));
    rmSync(frameSource, { force: true });
    rmSync(nodeSource, { force: true });
    rmSync(authorCss, { force: true });
    rmSync(authorSource, { force: true });
    // Metadata evaluation is asynchronous too: reject a save arriving after the
    // bundles finished rather than publishing old code under a later source hash.
    snapshot.assertUnchanged(dependencies);
    if (existsSync(directory)) rmSync(directory, { recursive: true, force: true });
    renameSync(buildDirectory, directory);
    return { manifest, directory };
  } catch (error) {
    if (temporary) {
      try {
        rmSync(temporary, { recursive: true, force: true });
      } catch (cleanupError) {
        console.warn('Could not remove failed panel build output.', cleanupError);
      }
    }
    throw buildError(error, stage, entry);
  }
}
async function inspectServer(
  serverFile: string,
  actions: { id: string; name: string; file: string; kind: 'query' | 'mutation' }[],
): Promise<{
  definitionId: string;
  inputSchema: JsonValue;
  actions: Manifest['actions'];
}> {
  const { fork } = await import('node:child_process');
  return new Promise((resolvePromise, reject) => {
    const worker = fork(join(PACKAGE_ROOT, 'dist/runtime/worker.js'), [], {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      execArgv: [],
      env: { ...process.env },
    });
    const stderr = stderrTail();
    worker.stderr?.on('data', (chunk: Buffer) => stderr.write(chunk));
    let settled = false;
    const finish = (error?: unknown, data?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.kill();
      if (error) reject(buildError(error, 'metadata'));
      else resolvePromise(data as never);
    };
    const killMetadata = () => {
      worker.kill('SIGKILL');
    };
    process.once('exit', killMetadata);
    worker.once('close', (exitCode, signal) => {
      process.off('exit', killMetadata);
      if (!settled)
        finish(
          new PaneonError(
            'BUILD_FAILED',
            'The panel validation process stopped before completing metadata evaluation.',
            {
              stage: 'metadata',
              exitCode,
              ...(signal ? { signal } : {}),
              ...stderr.read(),
            },
          ),
        );
    });
    const timer = setTimeout(
      () =>
        finish(
          new PaneonError('BUILD_FAILED', 'Panel metadata evaluation timed out.', {
            ...stderr.read(),
          }),
        ),
      15000,
    );
    worker.once('error', (error) => finish(error));
    worker.on('message', (message: unknown) => {
      const m = message as {
        kind: string;
        data: unknown;
        error?: import('../shared/types.js').Diagnostic;
      };
      if (m.kind === 'ready') finish(undefined, m.data);
      else if (m.kind === 'error')
        finish(
          new PaneonError(
            m.error?.code ?? 'BUILD_FAILED',
            m.error?.message ?? 'Panel metadata validation failed.',
            m.error?.details,
          ),
        );
    });
    worker.send({ kind: 'init', serverFile, actions, inspect: true }, (error) => {
      if (error) finish(error);
    });
  });
}
export function serverUrl(path: string) {
  return pathToFileURL(path).href;
}
