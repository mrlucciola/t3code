// Starts a fork feature: `<pkg>/src/fork/<feature>/flag.ts`, a server-side `fork_<feature>` flag reader.
// Usage: node fork/tools/new-feature.mjs <feature> <package-dir>... [--root <dir>]
// Writes only the new directories. `--root` writes them under another directory (tests).
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import {
  REPO,
  git,
  loadPolicy,
  matchAny,
  mergeBase,
  parseSubject,
  stack,
  trunkRef,
} from "./lib.mjs";

// Clients cannot read the flag: they see only trunk's closed `ServerConfig.featureFlags`.
const CLIENTS = new Set([
  "apps/web",
  "apps/mobile",
  "apps/mobile-nitro",
  "apps/marketing",
  "apps/docs",
]);
const NEEDS = ["effect", "@t3tools/shared"];

export function flagSource(flag) {
  return `import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

// Trunk's FeatureFlags reads the same list and ignores names it does not know.
// Keep the value on the server: clients see only trunk's closed \`ServerConfig.featureFlags\`.
export const FLAG = "${flag}";

const VARIABLE = "T3CODE_FEATURE_FLAGS";
const TRUE_VALUES = new Set(["true", "yes", "on", "1"]);

export function isEnabled(list: string | undefined): boolean {
  return (list ?? "").split(",").some((entry) => {
    const separator = entry.indexOf("=");
    const name = (separator === -1 ? entry : entry.slice(0, separator)).trim();
    const value = separator === -1 ? "true" : entry.slice(separator + 1);
    return name === FLAG && TRUE_VALUES.has(value.trim().toLowerCase());
  });
}

export const enabled = Effect.map(HostProcess.Environment, (env) => isEnabled(env[VARIABLE]));
`;
}

// Feature names in use: fork subjects in the stack, and fork home dirs in HEAD and on disk.
export function existingFeatures(roots, policy = loadPolicy()) {
  const names = new Set([policy.generated.feature, policy.toolingFeature]);
  const base = mergeBase("HEAD", trunkRef(policy));
  for (const c of stack(base, "HEAD", policy)) if (c.class === "fork") names.add(c.feature);
  for (const p of git(["ls-tree", "-r", "--name-only", "HEAD"]).split("\n")) {
    const m = /^fork\/([^/]+)\//.exec(p) ?? /^[^/]+\/[^/]+\/src\/fork\/([^/]+)\//.exec(p);
    if (m) names.add(m[1]);
  }
  for (const root of roots) {
    for (const d of listDirs(NodePath.join(root, "fork"))) names.add(d);
    for (const top of listDirs(root)) {
      for (const pkg of listDirs(NodePath.join(root, top))) {
        for (const d of listDirs(NodePath.join(root, top, pkg, "src", "fork"))) names.add(d);
      }
    }
  }
  return names;
}

function listDirs(dir) {
  try {
    return NodeFS.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules")
      .map((e) => e.name);
  } catch {
    return [];
  }
}

export function refusal(feature, pkgs, existing, policy = loadPolicy()) {
  const parsed = parseSubject(`fork(${feature}): x`, policy);
  if (parsed.class !== "fork" || parsed.feature !== feature)
    return `bad name ${feature}: must match ${policy.subjects.fork}`;
  if (existing.has(feature)) return `feature ${feature} exists`;
  if (pkgs.length === 0) return "give at least one package dir";
  for (const pkg of pkgs) {
    if (!matchAny(`${pkg}/src/fork/${feature}/flag.ts`, policy.homes, { feature }))
      return `${pkg} is not <app-or-package>`;
    if (CLIENTS.has(pkg)) return `${pkg} is a client; a fork flag stays on the server`;
    let manifest;
    try {
      manifest = JSON.parse(NodeFS.readFileSync(NodePath.join(REPO, pkg, "package.json"), "utf8"));
    } catch {
      return `${pkg}/package.json missing`;
    }
    const deps = { ...manifest.dependencies, ...manifest.devDependencies };
    const missing = NEEDS.filter((d) => !deps[d]);
    if (missing.length) return `${pkg} does not depend on ${missing.join(", ")}`;
  }
  return null;
}

function main(argv) {
  const positional = [];
  let root = REPO;
  let bad = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--root" && argv[i + 1]) root = NodePath.resolve(argv[++i]);
    else if (argv[i].startsWith("--")) bad = true;
    else positional.push(argv[i].replace(/\/+$/, ""));
  }
  const [feature, ...pkgs] = positional;
  if (bad || !feature) {
    console.error("usage: new-feature.mjs <feature> <package-dir>... [--root <dir>]");
    return 2;
  }
  const policy = loadPolicy();
  const why = refusal(feature, pkgs, existingFeatures([...new Set([REPO, root])], policy), policy);
  if (why) {
    console.log(`law ${policy.laws.home} home: refused: ${why}`);
    return 1;
  }
  const text = flagSource(`${policy.flagPrefix}${feature}`);
  for (const pkg of pkgs) {
    const parent = NodePath.join(root, pkg, "src", "fork");
    NodeFS.mkdirSync(parent, { recursive: true });
    const tmp = NodePath.join(parent, `.${feature}.tmp-${process.pid}`);
    NodeFS.mkdirSync(tmp);
    NodeFS.writeFileSync(NodePath.join(tmp, "flag.ts"), text);
    NodeFS.renameSync(tmp, NodePath.join(parent, feature));
    console.log(
      `new-feature: wrote ${NodePath.relative(REPO, NodePath.join(parent, feature, "flag.ts"))}`,
    );
  }
  console.log(`new-feature: commit with subject "fork(${feature}): <what it adds>"`);
  return 0;
}

if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
