import { copyFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { BunPlugin } from 'bun';

// Compiles ingest.ts and api.ts into the image's pepys-ingest and pepys-api, each one linux-x64
// binary that needs no Bun or node_modules beside it.
//
//   bun compile-entries.ts <dir>
//
// Turso's loader requires its native addon through createRequire, which `bun build --compile`
// does not follow, so the compiled API stops at start without the addon. This plugin drops that
// createRequire, so the bundler sees the loader's require calls and embeds the addon. It fails the
// build when the loader no longer holds that line, so a Turso release that changes it never yields
// an API that cannot start.
const tursoLoader = /[\\/]@tursodatabase[\\/]database[\\/]index\.js$/u;
const createRequireLine = 'const require = createRequire(import.meta.url)';

const tursoStaticRequire: BunPlugin = {
  name: 'turso-static-require',
  setup(build) {
    build.onLoad({ filter: tursoLoader }, async (args) => {
      const text = await Bun.file(args.path).text();

      if (!text.includes(createRequireLine)) {
        throw new Error(`${args.path} no longer holds "${createRequireLine}"`);
      }

      return { contents: text.replace(createRequireLine, ''), loader: 'js' };
    });
  },
};

// The model of pepys's search by meaning runs on the ONNX runtime, whose loader requires a native
// binding that needs a second shared library beside it. A compiled binary can't hold that library,
// so both files ship beside pepys-api, and this plugin loads the binding from there. It fails the
// build when the loader no longer holds that line.
const onnxLoader = /[\\/]onnxruntime-node[\\/]dist[\\/]binding\.js$/u;
const onnxFiles = ['onnxruntime_binding.node', 'libonnxruntime.so.1'];

const requireBinding =
  'require(`../bin/napi-v6/${process.platform}/${process.arch}/onnxruntime_binding.node`)';

const loadBesideBinary = `((loaded) => {
  process.dlopen(loaded, require('node:path').join(require('node:path').dirname(process.execPath), 'onnxruntime_binding.node'));

  return loaded.exports;
})({ exports: {} })`;

const onnxRuntimeOnDisk: BunPlugin = {
  name: 'onnx-runtime-on-disk',
  setup(build) {
    build.onLoad({ filter: onnxLoader }, async (args) => {
      const text = await Bun.file(args.path).text();

      if (!text.includes(requireBinding)) {
        throw new Error(`${args.path} no longer holds "${requireBinding}"`);
      }

      return { contents: text.replace(requireBinding, () => loadBesideBinary), loader: 'js' };
    });
  },
};

const outDir = process.argv[2];

if (process.argv.length !== 3 || outDir === undefined) {
  console.error('usage: bun compile-entries.ts <dir>');
  process.exit(2);
}

for (const [entry, binary] of [
  ['ingest.ts', 'pepys-ingest'],
  ['api.ts', 'pepys-api'],
] as const) {
  const result = await Bun.build({
    entrypoints: [join(import.meta.dir, entry)],
    compile: { target: 'bun-linux-x64', outfile: join(outDir, binary) },
    minify: true,
    plugins: [tursoStaticRequire, onnxRuntimeOnDisk],
  });

  if (!result.success) {
    console.error(result.logs.map(String).join('\n'));
    process.exit(1);
  }
}

const api = dirname(Bun.resolveSync('@pepys/api', import.meta.dir));
const runtime = dirname(Bun.resolveSync('onnxruntime-node/package.json', api));

for (const file of onnxFiles) {
  await copyFile(join(runtime, 'bin/napi-v6/linux/x64', file), join(outDir, file));
}
