// Law 4 proof on real data: the fork server's Keybindings service loads a real keybindings.json,
// and fork and trunk contracts decode each payload. Prints counts only, never file content.
// Usage: node fork/tools/prove-keybindings.mjs --trunk-dir <extract> --file <keybindings.json>
// Exit 1 on any FAIL. A trunk reject of a fork-only command is DROP, not FAIL: trunk drops it by design.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { REPO } from "./lib.mjs";

const argv = process.argv.slice(2);
const arg = (name) => {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
};
if (!arg("--trunk-dir") || !arg("--file"))
  throw new Error("usage: prove-keybindings.mjs --trunk-dir <extract> --file <keybindings.json>");
const trunkDir = NodeFS.realpathSync(arg("--trunk-dir"));
// The server layer can rewrite the file it loads, so it gets a copy, never the live one.
const file = NodePath.join(REPO, ".tmp", "fork-prove", "keybindings.json");
NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
NodeFS.copyFileSync(arg("--file"), file);

const dirUrl = (p) => NodeURL.pathToFileURL(p + "/").href;
const selfUrl = import.meta.url;
const serverAnchor = NodeURL.pathToFileURL(`${REPO}/apps/server/src/keybindings.ts`).href;
const isBare = (s) => !/^(\.|\/|[a-z]+:)/.test(s);
NodeModule.registerHooks({
  resolve(spec, ctx, next) {
    if (isBare(spec) && ctx.parentURL === selfUrl)
      return next(spec, { ...ctx, parentURL: serverAnchor });
    return next(spec, ctx);
  },
});

const Schema = await import("effect/Schema");
const Effect = await import("effect/Effect");
const Layer = await import("effect/Layer");
const Logger = await import("effect/Logger");
const NodeServices = await import("@effect/platform-node/NodeServices");
const Fork = await import(`${dirUrl(REPO)}packages/contracts/src/index.ts`);
const Trunk = await import(`${dirUrl(trunkDir)}packages/contracts/src/index.ts`);
const ForkShared = await import(`${dirUrl(REPO)}packages/shared/src/keybindings.ts`);
const TrunkShared = await import(`${dirUrl(trunkDir)}packages/shared/src/keybindings.ts`);
const ServerKeybindings = await import(serverAnchor);
const ServerConfig = await import(`${dirUrl(REPO)}apps/server/src/config.ts`);

let failed = 0;
const fail = (id, detail) => {
  failed++;
  console.log(`FAIL law 4 ${id}: ${detail}`);
};
const json = (s) => Schema.toCodecJson(s);
const ok = (s, v) => {
  try {
    Schema.decodeUnknownSync(json(s))(v);
    return true;
  } catch {
    return false;
  }
};
const trunkCommands = new Set(TrunkShared.DEFAULT_KEYBINDINGS.map((r) => r.command));
for (const c of Trunk.STATIC_KEYBINDING_COMMANDS) trunkCommands.add(c);
const forkOnly = (c) => typeof c === "string" && !trunkCommands.has(c) && !c.startsWith("script.");

const tally = (name, schema, items, side) => {
  const n = { PASS: 0, DROP: 0, FAIL: 0 };
  for (const v of items) {
    if (ok(schema, v)) n.PASS++;
    else if (side === "trunk" && forkOnly(v?.command)) n.DROP++;
    else n.FAIL++;
  }
  console.log(`${side.padEnd(5)} ${name.padEnd(44)} PASS ${n.PASS} DROP ${n.DROP} FAIL ${n.FAIL}`);
  if (n.FAIL > 0) fail(`${side} ${name}`, `${n.FAIL}/${items.length} rejected`);
};

if (Fork.KeybindingRule === Trunk.KeybindingRule)
  fail("distinct", "fork and trunk share one module");

// S1: entries as the server reads them from keybindings.json.
const entries = JSON.parse(NodeFS.readFileSync(file, "utf8"));
if (!Array.isArray(entries) || entries.length === 0) fail("S1 file", "no entries");
console.log(`S1 file entries: ${entries.length}`);
tally("KeybindingRule (file entry)", Fork.KeybindingRule, entries, "fork");
tally("KeybindingRule (file entry)", Trunk.KeybindingRule, entries, "trunk");

// S2: client to server. A trunk client upserts each entry its own schema accepts.
const upserts = entries
  .filter((e) => ok(Trunk.KeybindingRule, e))
  .map((e) =>
    Schema.encodeSync(json(Trunk.ServerUpsertKeybindingInput))({
      key: e.key,
      command: e.command,
      ...(e.when ? { when: e.when } : {}),
    }),
  );
tally(
  "ServerUpsertKeybindingInput (trunk-encoded)",
  Fork.ServerUpsertKeybindingInput,
  upserts,
  "fork",
);

// S3: server to client. The fork server's own Keybindings service loads the file.
const state = await Effect.runPromise(
  Effect.gen(function* () {
    const kb = yield* ServerKeybindings.Keybindings;
    return yield* kb.loadConfigState;
  }).pipe(
    Effect.provide(
      ServerKeybindings.layer.pipe(
        Layer.provide(Layer.succeed(ServerConfig.ServerConfig, { keybindingsConfigPath: file })),
        Layer.provide(NodeServices.layer),
      ),
    ),
    Effect.provide(Logger.layer([], { mergeWithExisting: false })),
    Effect.scoped,
  ),
);
console.log(`S3 server state: ${state.keybindings.length} rules, ${state.issues.length} issues`);
// ws.ts sends the full list or, on a digest match, extractKeybindingOverrides of it. Both forms
// are proved, so this tool needs no copy of the ws.ts digest rule.
const forms = {
  full: state.keybindings,
  overrides: ForkShared.extractKeybindingOverrides(state.keybindings),
};
for (const [form, rules] of Object.entries(forms)) {
  const wire = JSON.parse(
    JSON.stringify(Schema.encodeSync(json(Fork.ResolvedKeybindingsConfig))(rules)),
  );
  const wireForkOnly = wire.filter((r) => forkOnly(r.command)).length;
  console.log(`S3 wire ${form}: ${wire.length} rules, ${wireForkOnly} fork-only`);
  if (form === "full" && wire.length === 0) fail("S3 wire", "empty payload proves nothing");
  tally(`ResolvedKeybindingRule (${form} element)`, Fork.ResolvedKeybindingRule, wire, "fork");
  tally(`ResolvedKeybindingRule (${form} element)`, Trunk.ResolvedKeybindingRule, wire, "trunk");
  // S4: the whole payload, as ServerConfig.keybindings and keybindingsUpdated carry it.
  for (const [side, S] of [
    ["fork", Fork],
    ["trunk", Trunk],
  ]) {
    const id = `${side} ResolvedKeybindingsConfig (${form} payload)`;
    try {
      const out = Schema.decodeUnknownSync(json(S.ServerConfig.fields.keybindings))(wire);
      const want = side === "trunk" ? wire.length - wireForkOnly : wire.length;
      if (out.length === want)
        console.log(`${id.padEnd(50)} PASS kept ${out.length}/${wire.length}`);
      else fail(id, `kept ${out.length}, want ${want}`);
    } catch (e) {
      fail(id, String(e).replace(/\s+/g, " ").slice(0, 200));
    }
  }
}

console.log(failed === 0 ? "RESULT keybindings PASS" : `RESULT keybindings FAIL (${failed})`);
process.exit(failed === 0 ? 0 : 1);
