#!/usr/bin/env node
// Rebuilds the generated tail's `package.json` (the bun shim) from trunk's pnpm files at a ref.
// Usage: regen.mjs [--from <ref>] [--out <path>] | --check <commit> | --selftest
// Inputs come from `git show <ref>:<path>` only, so the output depends on the ref alone.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { REPO, git, loadPolicy, parseSubject, resolve } from "./lib.mjs";

// Bumping bun is a tooling change: edit here, then rerun regen.
export const BUN_VERSION = "1.4.5";

// Strict YAML subset: block maps, block sequences of scalars, comments, quoted and plain
// strings, `true`/`false`. All other YAML throws, so a trunk change this parser could
// misread fails loudly instead.
export class YamlSubsetError extends Error {}

function fail(lineNo, msg, line) {
  throw new YamlSubsetError(`pnpm-workspace.yaml:${lineNo}: ${msg}: ${JSON.stringify(line)}`);
}

function stripComment(s, lineNo, raw) {
  let q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (q === '"' && c === "\\") i++;
      else if (c === q) {
        if (q === "'" && s[i + 1] === "'") i++;
        else q = null;
      }
    } else if (c === '"' || c === "'") {
      if (i === 0 || /[\s:-]/.test(s[i - 1])) q = c;
    } else if (c === "#" && (i === 0 || /\s/.test(s[i - 1]))) {
      return s.slice(0, i).trimEnd();
    }
  }
  if (q) fail(lineNo, "unterminated quote", raw);
  return s;
}

function parseScalar(tok, lineNo, raw) {
  if (tok === "") fail(lineNo, "empty scalar", raw);
  if (tok.startsWith('"')) {
    if (!tok.endsWith('"') || tok.length < 2) fail(lineNo, "bad double-quoted scalar", raw);
    try {
      return JSON.parse(tok);
    } catch {
      fail(lineNo, "unsupported escape in double-quoted scalar", raw);
    }
  }
  if (tok.startsWith("'")) {
    if (!tok.endsWith("'") || tok.length < 2) fail(lineNo, "bad single-quoted scalar", raw);
    return tok.slice(1, -1).replaceAll("''", "'");
  }
  if (/^[[\]{}&*!|>%@`]/.test(tok)) fail(lineNo, "unsupported YAML syntax", raw);
  if (tok === "true") return true;
  if (tok === "false") return false;
  if (/^(null|Null|NULL|~|True|TRUE|False|FALSE|yes|no|on|off)$/.test(tok))
    fail(lineNo, "ambiguous plain scalar (quote it)", raw);
  if (
    /^[-+]?(\d[\d_]*(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/.test(tok) ||
    /^0[xo]/.test(tok) ||
    /^[-+]?\.(inf|nan)$/i.test(tok)
  )
    fail(lineNo, "numeric plain scalar (quote it)", raw);
  if (/: |:$/.test(tok) || / #/.test(tok)) fail(lineNo, "unsupported plain scalar", raw);
  return tok;
}

// -> [key, rest] for `key: rest` or `key:`; null if the line is not a mapping entry.
function splitKey(s, lineNo, raw, probe = false) {
  let key, rest;
  if (s.startsWith('"') || s.startsWith("'")) {
    const q = s[0];
    let i = 1;
    for (; i < s.length; i++) {
      if (q === '"' && s[i] === "\\") i++;
      else if (s[i] === q) {
        if (q === "'" && s[i + 1] === "'") i++;
        else break;
      }
    }
    if (i >= s.length) fail(lineNo, "unterminated quoted key", raw);
    key = parseScalar(s.slice(0, i + 1), lineNo, raw);
    rest = s.slice(i + 1);
    if (!rest.startsWith(":")) {
      if (probe) return null;
      fail(lineNo, "expected ':' after key", raw);
    }
    rest = rest.slice(1);
  } else {
    const m = /^([^\s:#][^:]*?):(\s|$)/.exec(s);
    if (!m) return null;
    key = parseScalar(m[1], lineNo, raw);
    if (typeof key !== "string") fail(lineNo, "non-string key", raw);
    rest = s.slice(m[1].length + 1);
  }
  if (rest !== "" && !/^\s/.test(rest)) fail(lineNo, "expected space after ':'", raw);
  return [key, rest.trim()];
}

export function parseYamlSubset(text) {
  const lines = [];
  text.split("\n").forEach((raw, idx) => {
    const lineNo = idx + 1;
    if (/\t/.test(raw)) fail(lineNo, "tab character", raw);
    if (/^(---|\.\.\.)(\s|$)/.test(raw)) fail(lineNo, "document marker", raw);
    if (/^%/.test(raw)) fail(lineNo, "directive", raw);
    const content = stripComment(raw.trimEnd(), lineNo, raw);
    if (content.trim() === "") return;
    const indent = content.length - content.trimStart().length;
    lines.push({ indent, text: content.trimStart(), lineNo, raw });
  });
  let pos = 0;
  const isItem = (t) => t === "-" || t.startsWith("- ");

  function parseBlock(indent) {
    return isItem(lines[pos].text) ? parseSeq(indent) : parseMap(indent);
  }

  function parseValueAfterKey(rest, parentIndent, ln) {
    if (rest !== "") return parseScalar(rest, ln.lineNo, ln.raw);
    const next = lines[pos];
    // pnpm writes a sequence under a key either indented or at the key's column.
    if (next && next.indent > parentIndent) return parseBlock(next.indent);
    if (next && next.indent === parentIndent && isItem(next.text)) return parseSeq(parentIndent);
    fail(ln.lineNo, "key with no value (null)", ln.raw);
  }

  function parseMap(indent) {
    const out = {};
    while (pos < lines.length) {
      const ln = lines[pos];
      if (ln.indent < indent) break;
      if (ln.indent > indent) fail(ln.lineNo, "unexpected indent", ln.raw);
      if (isItem(ln.text)) break;
      const kv = splitKey(ln.text, ln.lineNo, ln.raw);
      if (!kv) fail(ln.lineNo, "expected 'key:'", ln.raw);
      const [key, rest] = kv;
      if (Object.hasOwn(out, key)) fail(ln.lineNo, `duplicate key ${key}`, ln.raw);
      pos++;
      out[key] = parseValueAfterKey(rest, indent, ln);
    }
    return out;
  }

  function parseSeq(indent) {
    const out = [];
    while (pos < lines.length) {
      const ln = lines[pos];
      if (ln.indent < indent) break;
      if (ln.indent > indent) fail(ln.lineNo, "unexpected indent", ln.raw);
      if (!isItem(ln.text)) break;
      const item = ln.text.slice(1).trim();
      if (item === "") fail(ln.lineNo, "nested block under '-' is not supported", ln.raw);
      if (splitKey(item, ln.lineNo, ln.raw, true))
        fail(ln.lineNo, "mapping inside sequence item is not supported", ln.raw);
      out.push(parseScalar(item, ln.lineNo, ln.raw));
      pos++;
    }
    return out;
  }

  if (lines.length === 0) return {};
  if (lines[0].indent !== 0)
    fail(lines[0].lineNo, "top level must start at column 0", lines[0].raw);
  const doc = parseMap(0);
  if (pos !== lines.length) fail(lines[pos].lineNo, "trailing content", lines[pos].raw);
  return doc;
}

// `name@spec` -> `name`; keeps the scope `@` of `@scope/name`.
const stripSpec = (key) => {
  const at = key.indexOf("@", key.startsWith("@") ? 1 : 0);
  return at === -1 ? key : key.slice(0, at);
};

const MAPPED = {
  packages: (v, ws) => (ws.workspaces.packages = v),
  catalog: (v, ws) => (ws.workspaces.catalog = v),
  overrides: (v, ws) => {
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      out[k] = val;
      // Bun has no `name@range` override selector, so the shim adds the bare name pinned to
      // the catalog version. Rule taken from d0fac4e665 (`@types/ws`, `undici`, `ws`).
      if (!k.includes(">") && stripSpec(k) !== k && val === "catalog:") {
        const bare = stripSpec(k);
        const pin = ws.workspaces.catalog?.[bare];
        if (pin === undefined) throw new Error(`override ${k}: no catalog entry for ${bare}`);
        if (Object.hasOwn(v, bare))
          throw new Error(`override ${k}: bare key ${bare} already exists`);
        out[bare] = pin;
      }
    }
    ws.overrides = out;
  },
  packageExtensions: (v, ws) => (ws.packageExtensions = v),
  patchedDependencies: (v, ws) => (ws.patchedDependencies = v),
  allowBuilds: (v, ws) => {
    // Bun runs lifecycle scripts only for trustedDependencies; `false` maps to absence.
    for (const [k, val] of Object.entries(v))
      if (typeof val !== "boolean") throw new Error(`allowBuilds.${k}: expected boolean`);
    ws.trustedDependencies = Object.entries(v)
      .filter(([, val]) => val)
      .map(([k]) => stripSpec(k));
  },
};

// pnpm settings with no bun field. A key in neither list stops regen until someone decides.
const KNOWN_UNMAPPED = new Set([
  "strictPeerDependencies",
  "peerDependencyRules",
  "permissions",
  "publicHoistPattern",
  "minimumReleaseAgeExclude",
]);

const BUN_KEYS = [
  "workspaces",
  "overrides",
  "packageExtensions",
  "patchedDependencies",
  "trustedDependencies",
];

// Pre-commit `vp fmt` (oxfmt `sortPackageJson`) rewrites the shim; emit its bytes or `--check`
// fails after the commit. Probed on vite-plus 1.8.0: ranked keys, then others by code unit, then
// `_` keys. It sorts `overrides` keys; other maps and arrays here keep their order.
const FORMATTER_RANK =
  `$schema name displayName version stableVersion gitHead private description categories
keywords homepage bugs license author maintainers contributors repository funding qna publisher man style
example examplestyle assets bin source directories workspaces binary files os cpu libc type sideEffects main
module browser types typings typesVersions typeScriptVersion react-native svelte unpkg jsdelivr jsnext:main
umd:main imports exports publishConfig scripts betterScripts dependencies devDependencies dependenciesMeta
peerDependencies peerDependenciesMeta optionalDependencies bundledDependencies bundleDependencies
resolutions overrides husky simple-git-hooks lint-staged nano-staged pre-commit commitlint l10n contributes
activationEvents extensionPack extensionDependencies icon badges galleryBanner preview markdown flat config
nodemonConfig browserify babel browserslist xo prettier eslintConfig eslintIgnore npmpackagejsonlint release
remarkConfig stylelint ava jest jest-junit jest-stare mocha nyc c8 tap tsd oclif languageName preferGlobal
devEngines engines engineStrict volta packageManager pnpm`.split(/\s+/);

const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function formatterKeyOrder(keys) {
  const rank = (k) => {
    const r = FORMATTER_RANK.indexOf(k);
    return r !== -1 ? [0, r] : [k.startsWith("_") ? 2 : 1, 0];
  };
  return [...keys].sort((a, b) => {
    const [ga, ra] = rank(a);
    const [gb, rb] = rank(b);
    return ga - gb || ra - rb || byCodeUnit(a, b);
  });
}

const stringify = (v) => JSON.stringify(v, null, 2) + "\n";

// Pure: trunk's `package.json` and `pnpm-workspace.yaml` text -> shim text.
export function buildShim(pkgText, yamlText, { bunVersion = BUN_VERSION } = {}) {
  const pkg = JSON.parse(pkgText);
  // The output reuses trunk's keys as they are. They match the formatter only if trunk's file does.
  if (stringify(pkg) !== pkgText)
    throw new Error("trunk package.json is not 2-space JSON with a final newline");
  const trunkKeys = Object.keys(pkg);
  if (formatterKeyOrder(trunkKeys).join("\0") !== trunkKeys.join("\0"))
    throw new Error("trunk package.json keys are not in formatter order; update FORMATTER_RANK");
  if (pkg.pnpm)
    throw new Error(`trunk package.json has pnpm.${Object.keys(pkg.pnpm).join(", pnpm.")}`);
  if (!/^pnpm@/.test(pkg.packageManager ?? ""))
    throw new Error(`packageManager is ${pkg.packageManager}, expected pnpm@...`);

  const yaml = parseYamlSubset(yamlText);
  const unknown = Object.keys(yaml).filter((k) => !MAPPED[k] && !KNOWN_UNMAPPED.has(k));
  if (unknown.length) throw new Error(`pnpm-workspace.yaml: unmapped key ${unknown.join(", ")}`);

  // catalog before overrides: overrides read the catalog.
  const bun = { workspaces: {} };
  for (const key of [
    "packages",
    "catalog",
    ...Object.keys(MAPPED).filter((k) => k !== "packages" && k !== "catalog"),
  ])
    if (Object.hasOwn(yaml, key)) MAPPED[key](yaml[key], bun);
  if (bun.overrides)
    bun.overrides = Object.fromEntries(
      Object.entries(bun.overrides).sort(([a], [b]) => byCodeUnit(a, b)),
    );

  const merged = { ...pkg, packageManager: `bun@${bunVersion}` };
  for (const k of BUN_KEYS) {
    if (Object.hasOwn(pkg, k)) throw new Error(`trunk package.json already has ${k}`);
    if (bun[k] !== undefined) merged[k] = bun[k];
  }
  const out = {};
  for (const k of formatterKeyOrder(Object.keys(merged))) out[k] = merged[k];
  return stringify(out);
}

export function regenFromRef(ref) {
  const sha = resolve(ref);
  const show = (p) => git(["show", `${sha}:${p}`], { raw: true });
  return { sha, text: buildShim(show("package.json"), show("pnpm-workspace.yaml")) };
}

// JSON paths where a and b differ, including key order (the formatter fixes order, so it counts).
export function jsonDiffPaths(a, b, path = "$", out = []) {
  const type = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
  if (type(a) !== type(b)) out.push(`${path}: type ${type(a)} -> ${type(b)}`);
  else if (type(a) === "array") {
    if (a.length !== b.length) out.push(`${path}: length ${a.length} -> ${b.length}`);
    for (let i = 0; i < Math.min(a.length, b.length); i++)
      jsonDiffPaths(a[i], b[i], `${path}[${i}]`, out);
  } else if (type(a) === "object") {
    for (const k of Object.keys(a))
      if (!Object.hasOwn(b, k)) out.push(`${path}.${k}: only in generated`);
      else jsonDiffPaths(a[k], b[k], `${path}.${k}`, out);
    for (const k of Object.keys(b))
      if (!Object.hasOwn(a, k)) out.push(`${path}.${k}: only in commit`);
    const ka = Object.keys(a).filter((k) => Object.hasOwn(b, k));
    const kb = Object.keys(b).filter((k) => Object.hasOwn(a, k));
    if (ka.join("\0") !== kb.join("\0")) out.push(`${path}: key order`);
  } else if (a !== b) out.push(`${path}: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`);
  return out;
}

const NEGATIVES = {
  flowSeq: "packages: [apps/*]\n",
  flowMap: "catalog: {a: 1.0.0}\n",
  anchor: "catalog: &c\n  a: x\n",
  alias: "overrides: *c\n",
  blockScalar: "note: |\n  text\n",
  tag: "a: !!str 1\n",
  number: "a: 6\n",
  nullValue: "a: null\n",
  emptyValue: "a:\nb: x\n",
  tab: "a:\n\tb: x\n",
  docMarker: "---\na: x\n",
  duplicate: "a: x\na: y\n",
  seqOfMaps: "a:\n  - b: c\n",
};

const POSITIVE = {
  text: [
    "# comment",
    "packages:",
    "  - apps/*",
    "  - 'packages/*' # trailing",
    "catalog:",
    '  "@scope/a": ^1.2.3',
    "  b: 'it''s'",
    "allowBuilds:",
    "  esbuild: true",
    "  sharp@0.x: false",
    "publicHoistPattern:",
    "- '*eslint*'",
    "",
  ].join("\n"),
  want: {
    packages: ["apps/*", "packages/*"],
    catalog: { "@scope/a": "^1.2.3", b: "it's" },
    allowBuilds: { esbuild: true, "sharp@0.x": false },
    publicHoistPattern: ["*eslint*"],
  },
};

function selftest() {
  let rejected = 0;
  for (const [name, text] of Object.entries(NEGATIVES)) {
    try {
      parseYamlSubset(text);
      console.log(`law 9 selftest: negative ${name} parsed without error`);
    } catch (e) {
      if (e instanceof YamlSubsetError) rejected++;
      else console.log(`law 9 selftest: negative ${name} threw ${e.name}, not YamlSubsetError`);
    }
  }
  let positives = 0;
  try {
    const got = parseYamlSubset(POSITIVE.text);
    if (NodeUtil.isDeepStrictEqual(got, POSITIVE.want)) positives++;
    else console.log(`law 9 selftest: positive parsed to ${JSON.stringify(got)}`);
  } catch (e) {
    console.log(`law 9 selftest: positive threw ${e.message}`);
  }
  const total = Object.keys(NEGATIVES).length;
  console.log(`selftest: ${rejected}/${total} negatives rejected, ${positives}/1 positive parsed`);
  return rejected === total && positives === 1;
}

function defaultFrom(policy) {
  const { class: cls, feature } = parseSubject(git(["log", "-1", "--format=%s", "HEAD"]), policy);
  return cls === "fork" && feature === policy.generated.feature ? "HEAD^" : "HEAD";
}

// Converges: identical bytes leave the file untouched; otherwise temp file, then rename.
function writeIfChanged(path, text) {
  if (NodeFS.existsSync(path) && NodeFS.readFileSync(path, "utf8") === text) return false;
  const tmp = `${path}.regen-${process.pid}.tmp`;
  NodeFS.writeFileSync(tmp, text);
  NodeFS.renameSync(tmp, path);
  return true;
}

function main(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--selftest") opts.selftest = true;
    else if (["--from", "--out", "--check"].includes(a) && argv[i + 1] !== undefined)
      opts[a.slice(2)] = argv[++i];
    else {
      console.error(`regen: bad argument ${a}`);
      console.error(
        "usage: regen.mjs [--from <ref>] [--out <path>] | --check <commit> | --selftest",
      );
      return 2;
    }
  }
  if (opts.selftest) return selftest() ? 0 : 1;

  const policy = loadPolicy();
  if (opts.check) {
    const commit = resolve(opts.check);
    const { sha, text } = regenFromRef(`${commit}^`);
    const committed = git(["show", `${commit}:package.json`], { raw: true });
    if (text === committed) {
      console.log(
        `regen: 0 differences (${commit.slice(0, 10)} vs regen from ${sha.slice(0, 10)})`,
      );
      return 0;
    }
    const paths = jsonDiffPaths(JSON.parse(text), JSON.parse(committed));
    if (paths.length === 0) paths.push("$: bytes differ (whitespace only)");
    for (const p of paths)
      console.log(
        `law ${policy.laws.generated} generated: ${commit.slice(0, 10)}:package.json ${p}`,
      );
    console.log(`regen: ${paths.length} differences`);
    return 1;
  }

  const { sha, text } = regenFromRef(opts.from ?? defaultFrom(policy));
  const out = opts.out ? NodePath.resolve(opts.out) : NodePath.join(REPO, "package.json");
  const changed = writeIfChanged(out, text);
  console.log(`regen: ${changed ? "wrote" : "unchanged"} ${out} from ${sha.slice(0, 10)}`);
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(`regen: ${e.message}`);
    process.exitCode = 2;
  }
}
