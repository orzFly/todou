// Run by the build host's tjs, from scripts/build-cli-tjs.sh:
//
//   tjs run compile.js <bundle.mjs> <runtime> <out> [<runtime> <out>…]
//
// Compiles the bundle to QuickJS bytecode once and appends it to each runtime
// in the layout `tjs compile` writes and run-main reads back:
// [runtime][bytecode]["tx1k1.js"][u32 LE: runtime length]. `tjs compile` only
// appends to the runtime executing it; doing the same by hand is what lets
// one host produce every target. Bytecode does not depend on the host's
// architecture, so the six outputs carry identical bytes after the runtime.
//
// Outputs must be byte-for-byte reproducible: `todou upgrade` skips its
// confirmation only when a server's build matches the GitHub release (T-570).
// That is why the compiled file name is fixed rather than taken from the
// argument, which would put a build path into every stack trace and into the
// bytes.

const MAGIC = "tx1k1.js";

const args = tjs.args.slice(3);

function usage() {
  console.error(
    "usage: tjs run compile.js <bundle.mjs> <runtime> <out> [<runtime> <out>…]",
  );
  tjs.exit(2);
}

function compile(source, name) {
  return tjs.engine.serialize(
    tjs.engine.compile(new TextEncoder().encode(source), name),
  );
}

async function link(bundle, pairs) {
  const bytecode = compile(
    new TextDecoder().decode(await tjs.readFile(bundle)),
    "todou.js",
  );
  for (let i = 0; i < pairs.length; i += 2) {
    const [runtime, out] = [pairs[i], pairs[i + 1]];
    const exe = await tjs.readFile(runtime);
    const joined = new Uint8Array(exe.length + bytecode.length + 12);
    joined.set(exe, 0);
    joined.set(bytecode, exe.length);
    joined.set(new TextEncoder().encode(MAGIC), exe.length + bytecode.length);
    new DataView(joined.buffer).setUint32(
      exe.length + bytecode.length + MAGIC.length,
      exe.length,
      true,
    );
    await tjs.writeFile(out, joined, { mode: 0o755 });
    console.log(
      `  -> ${out}: ${joined.length} bytes ` +
        `(runtime ${exe.length} + bytecode ${bytecode.length})`,
    );
  }
}

if (args.length < 3 || args.length % 2 !== 1) usage();
await link(args[0], args.slice(1));
