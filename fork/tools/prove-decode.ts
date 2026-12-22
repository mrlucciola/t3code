// Law 4 wire proof: fork and trunk contracts load side by side and decode each other's payloads.
// Usage: node fork/tools/prove-decode.ts --trunk-dir <extract> [--fork-contracts <packages/contracts/src>]
// The fork shell fixture is read from <fork-contracts>/../../client-runtime/src/state/, else the work tree's.
// Exit 1 on any FAIL. `unverified` lines do not fail the run.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { REPO } from "./lib.mjs";

const argv = process.argv.slice(2);
const arg = (name: string) => {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
};
const trunkArg = arg("--trunk-dir");
if (!trunkArg)
  throw new Error("usage: prove-decode.ts --trunk-dir <extract> [--fork-contracts <dir>]");
const trunkDir = NodeFS.realpathSync(trunkArg);
const forkContracts = NodeFS.realpathSync(
  arg("--fork-contracts") ?? `${REPO}/packages/contracts/src`,
);
const forkRoot = NodePath.resolve(forkContracts, "../..");
const isCopy = forkRoot !== NodePath.join(REPO, "packages");

const dirUrl = (p: string) => NodeURL.pathToFileURL(p + "/").href;
const trunkUrl = dirUrl(trunkDir);
const forkRootUrl = dirUrl(forkRoot);
const selfUrl = import.meta.url;
// Bare imports from this script and from a fork copy outside the work tree resolve as the work tree's contracts would.
const anchor = NodeURL.pathToFileURL(`${REPO}/packages/contracts/src/index.ts`).href;
const isBare = (s: string) => !/^(\.|\/|[a-z]+:)/.test(s);

const trunkLoads = new Set<string>();
NodeModule.registerHooks({
  resolve(spec, ctx, next) {
    const parent = ctx.parentURL ?? "";
    if (isBare(spec) && (parent === selfUrl || (isCopy && parent.startsWith(forkRootUrl)))) {
      if (spec === "@t3tools/contracts")
        return { url: NodeURL.pathToFileURL(`${forkContracts}/index.ts`).href, shortCircuit: true };
      return next(spec, { ...ctx, parentURL: anchor });
    }
    const r = next(spec, ctx);
    if (parent.startsWith(trunkUrl) || r.url.startsWith(trunkUrl)) trunkLoads.add(r.url);
    return r;
  },
});

let failed = 0;
const pass = (id: string, detail: string) => console.log(`PASS ${id}: ${detail}`);
const fail = (law: number, id: string, detail: string) => {
  failed++;
  console.log(`FAIL law ${law} ${id}: ${detail}`);
};
const unverified = (id: string, detail: string) => console.log(`unverified ${id}: ${detail}`);
const short = (e: unknown) => String(e).replace(/\s+/g, " ").slice(0, 240);
const rejects = (f: () => unknown) => {
  try {
    f();
    return false;
  } catch {
    return true;
  }
};

const Schema = await import("effect/Schema");
const Fork = await import(NodeURL.pathToFileURL(`${forkContracts}/index.ts`).href);
const Trunk = await import(`${trunkUrl}packages/contracts/src/index.ts`);
const json = (s: unknown) => Schema.toCodecJson(s as any);
const encode = (s: unknown, v: unknown) => Schema.encodeSync(json(s))(v as never) as any;
const decode = (s: unknown, v: unknown) => Schema.decodeUnknownSync(json(s))(v) as any;
const decodeTrunkCommand = Schema.decodeUnknownSync(Trunk.KeybindingCommand);

// A1: both sides must run on the effect version trunk pins, or a pass proves nothing about trunk.
{
  const yaml = NodeFS.readFileSync(`${trunkDir}/pnpm-workspace.yaml`, "utf8");
  const block = /^catalog:\n((?:[ \t]+.*\n|\n)*)/m.exec(yaml)?.[1] ?? "";
  const pinned = /^\s+["']?effect["']?:\s*["']?([^"'\s]+)/m.exec(block)?.[1];
  const linkedPkg = `${trunkDir}/node_modules/effect/package.json`;
  const linked = NodeFS.existsSync(linkedPkg)
    ? JSON.parse(NodeFS.readFileSync(linkedPkg, "utf8")).version
    : undefined;
  const forkEffect = NodePath.dirname(
    NodePath.dirname(new URL(import.meta.resolve("effect/Schema")).pathname),
  );
  const sameCopy =
    NodeFS.existsSync(linkedPkg) &&
    NodeFS.realpathSync(NodePath.dirname(linkedPkg)) === NodeFS.realpathSync(forkEffect);
  if (pinned && pinned === linked && sameCopy)
    pass("A1 effect version", `trunk catalog ${pinned} == linked ${linked}, one copy`);
  else
    fail(
      10,
      "A1 effect version",
      `trunk catalog ${pinned ?? "missing"}, linked ${linked ?? "missing"}, one copy ${sameCopy}`,
    );
}

// A3: distinct module instances, so a pass cannot come from one side decoding its own schema.
{
  const names = [
    "OrchestrationV2ShellSnapshot",
    "ServerConfig",
    "KeybindingCommand",
    "ServerUpsertKeybindingInput",
    "ORCHESTRATION_PROTOCOL_VERSION",
  ];
  const bad = names.filter(
    (n) =>
      n !== "ORCHESTRATION_PROTOCOL_VERSION" && (!Fork[n] || !Trunk[n] || Fork[n] === Trunk[n]),
  );
  if (bad.length === 0)
    pass("A3 distinct schemas", `${names.length - 1} trunk schemas !== fork counterparts`);
  else fail(10, "A3 distinct schemas", `missing or shared: ${bad.join(", ")}`);
}

// A7
if (Fork.ORCHESTRATION_PROTOCOL_VERSION === Trunk.ORCHESTRATION_PROTOCOL_VERSION) {
  pass(
    "A7 protocol version",
    `fork ${Fork.ORCHESTRATION_PROTOCOL_VERSION} == trunk ${Trunk.ORCHESTRATION_PROTOCOL_VERSION}`,
  );
} else {
  fail(
    4,
    "A7 protocol version",
    `fork ${Fork.ORCHESTRATION_PROTOCOL_VERSION} != trunk ${Trunk.ORCHESTRATION_PROTOCOL_VERSION}`,
  );
}

// A4/A5 server to client: shell snapshot.
const FIXTURE = "client-runtime/src/state/orchestrationV2TestFixtures.ts";
const fixturePath =
  [`${forkRoot}/${FIXTURE}`, `${REPO}/packages/${FIXTURE}`].find((p) => NodeFS.existsSync(p)) ??
  `${forkRoot}/${FIXTURE}`;
let shellJson: any;
if (!NodeFS.existsSync(fixturePath)) {
  unverified("A4 shell fork->trunk", `no fork fixture at ${fixturePath}`);
} else {
  const Fix = await import(NodeURL.pathToFileURL(fixturePath).href);
  try {
    shellJson = encode(Fork.OrchestrationV2ShellSnapshot, Fix.v2ShellSnapshot);
  } catch (e) {
    fail(4, "A4 shell fork->trunk", `fork encode failed: ${short(e)}`);
  }
  if (shellJson) {
    // The shell has no fork-only element at this head; require a thread so the decode is not vacuous.
    const threads = Array.isArray(shellJson.threads) ? shellJson.threads.length : 0;
    if (threads > 0) pass("A5 shell payload", `${threads} thread(s) in the fork-encoded shell`);
    else fail(10, "A5 shell payload", "fork-encoded shell has no thread");
    try {
      decode(Trunk.OrchestrationV2ShellSnapshot, shellJson);
      pass("A4 shell fork->trunk", "trunk decodes the fork-encoded shell snapshot");
    } catch (e) {
      fail(4, "A4 shell fork->trunk", short(e));
    }
  }
}

// A4/A5 server to client: ServerConfig.keybindings with every fork-only command.
const forkCommands: string[] = [...(Fork.STATIC_KEYBINDING_COMMANDS ?? [])];
const trunkCommands = new Set<string>(Trunk.STATIC_KEYBINDING_COMMANDS ?? []);
const forkOnly = forkCommands.filter((c) => !trunkCommands.has(c));
const shared = forkCommands.find((c) => trunkCommands.has(c));
const shortcut = {
  key: "f2",
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  modKey: false,
};
if (forkOnly.length === 0 || !shared) {
  unverified(
    "A4 keybindings fork->trunk",
    `fork-only commands: ${forkOnly.length}, shared command: ${shared ?? "none"}`,
  );
} else {
  const field = (S: any) => S.ServerConfig.fields.keybindings;
  const rules = [shared, ...forkOnly].map((command) => ({ command, shortcut }));
  let payload: any;
  try {
    payload = encode(field(Fork), rules);
  } catch (e) {
    fail(4, "A4 keybindings fork->trunk", `fork encode failed: ${short(e)}`);
  }
  if (payload) {
    const text = JSON.stringify(payload);
    const missing = forkOnly.filter((c) => !text.includes(JSON.stringify(c)));
    if (missing.length === 0)
      pass(
        "A5 keybindings payload",
        `fork-only ${forkOnly.join(", ")} present in the encoded payload`,
      );
    else
      fail(10, "A5 keybindings payload", `fork-only missing from payload: ${missing.join(", ")}`);
    try {
      const out = decode(field(Trunk), payload);
      const kept = out.map((r: any) => r.command).join(",");
      if (kept === shared)
        pass("A4 keybindings fork->trunk", `trunk keeps ${shared}, drops ${forkOnly.join(", ")}`);
      else fail(4, "A4 keybindings fork->trunk", `trunk decoded [${kept}], want [${shared}]`);
    } catch (e) {
      fail(4, "A4 keybindings fork->trunk", short(e));
    }
  }
}

// A4/A5 client to server: a trunk client upserts each trunk default keybinding on a fork server.
let trunkUpsert: unknown;
{
  const sharedKb = `${trunkDir}/packages/shared/src/keybindings.ts`;
  let defaults: any[] | undefined;
  let loadError: unknown;
  try {
    if (NodeFS.existsSync(sharedKb))
      defaults = (await import(NodeURL.pathToFileURL(sharedKb).href)).DEFAULT_KEYBINDINGS;
  } catch (e) {
    loadError = e;
  }
  if (loadError) {
    fail(10, "A4 upsert trunk->fork", `trunk fixture failed to load: ${short(loadError)}`);
  } else if (!Array.isArray(defaults) || defaults.length === 0) {
    unverified("A4 upsert trunk->fork", "no trunk DEFAULT_KEYBINDINGS fixture");
  } else {
    const payloads = defaults.map((r) =>
      encode(Trunk.ServerUpsertKeybindingInput, {
        key: r.key,
        command: r.command,
        ...(r.when ? { when: r.when } : {}),
      }),
    );
    trunkUpsert = payloads[0];
    pass("A5 upsert payload", `${payloads.length} trunk-encoded upsert payloads`);
    const refused = payloads.filter((p) =>
      rejects(() => decode(Fork.ServerUpsertKeybindingInput, p)),
    );
    if (refused.length === 0)
      pass("A4 upsert trunk->fork", `fork decodes all ${payloads.length} trunk default rules`);
    else
      fail(
        4,
        "A4 upsert trunk->fork",
        `fork refuses ${refused.length}/${payloads.length}: ${[...new Set(refused.map((p: any) => p.command))].slice(0, 8).join(", ")}`,
      );
  }
}

// A6 negative controls: each must reject, or the checks above could not have failed.
if (shellJson) {
  const broken = {
    ...shellJson,
    threads: [{ ...shellJson.threads[0], id: 42 }, ...shellJson.threads.slice(1)],
  };
  if (rejects(() => decode(Trunk.OrchestrationV2ShellSnapshot, broken)))
    pass("A6 negative shell", "trunk rejects a shell with thread id 42");
  else fail(10, "A6 negative shell", "trunk accepted a shell with thread id 42");
} else {
  unverified("A6 negative shell", "no fork-encoded shell");
}
{
  const cmd = forkOnly[0] ?? "thread.rename";
  if (rejects(() => decodeTrunkCommand(cmd)))
    pass("A6 negative command", `trunk KeybindingCommand rejects ${cmd}`);
  else fail(10, "A6 negative command", `trunk KeybindingCommand accepted ${cmd}`);
}
{
  const payload =
    trunkUpsert ??
    (shared
      ? encode(Trunk.ServerUpsertKeybindingInput, { key: "f2", command: shared })
      : undefined);
  const Strict = Fork.ServerUpsertKeybindingInput.mapFields((f: any) => ({
    ...f,
    forkRequired: Schema.String,
  }));
  if (payload === undefined) unverified("A6 negative required key", "no trunk payload");
  else if (rejects(() => decode(Strict, payload)))
    pass(
      "A6 negative required key",
      "fork struct with an added required key rejects a trunk payload",
    );
  else
    fail(
      10,
      "A6 negative required key",
      "fork struct with an added required key accepted a trunk payload",
    );
}

// A2: every URL the trunk side loaded is in the extract or the linked third-party set.
{
  const nm = `${trunkDir}/node_modules`;
  const linked = new Set<string>();
  for (const name of NodeFS.readdirSync(nm)) {
    const entries = name.startsWith("@")
      ? NodeFS.readdirSync(`${nm}/${name}`).map((s) => `${name}/${s}`)
      : [name];
    for (const e of entries) linked.add(dirUrl(NodeFS.realpathSync(`${nm}/${e}`)));
  }
  const forkOwn = [dirUrl(`${REPO}/packages`), dirUrl(`${REPO}/apps`), forkRootUrl];
  const bad: string[] = [];
  for (const url of trunkLoads) {
    if (url.startsWith("node:") || url.startsWith(trunkUrl)) continue;
    if (forkOwn.some((p) => url.startsWith(p)) || ![...linked].some((p) => url.startsWith(p)))
      bad.push(url);
  }
  if (trunkLoads.size === 0) fail(10, "A2 trunk isolation", "the hook recorded no trunk loads");
  else if (bad.length === 0)
    pass(
      "A2 trunk isolation",
      `${trunkLoads.size} trunk-side URLs, all in the extract or linked set`,
    );
  else fail(10, "A2 trunk isolation", `${bad.length} outside: ${bad.slice(0, 3).join(" ")}`);
}

console.log(failed === 0 ? "RESULT decode PASS" : `RESULT decode FAIL (${failed})`);
process.exit(failed === 0 ? 0 : 1);
