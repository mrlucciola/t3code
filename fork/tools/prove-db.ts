// Law 5: a database the fork migrated must still open under trunk's migrator. Exit 1 on any FAIL.
// Usage: node fork/tools/prove-db.ts --trunk-dir <extract> [--db <file>]; no --db builds a fresh DB,
// --db copies the file into .tmp/ first. Internal: --phase <fork|trunk> <db> <migrate|check>
// runs one phase and prints one JSON line.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeSqlite from "node:sqlite";
import { REPO } from "./lib.mjs";

const argv = process.argv.slice(2);
const arg = (name: string) => {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
};
const LIVE = NodePath.join(NodeOS.homedir(), ".t3");
const isLive = (file: string) => {
  const abs = NodePath.resolve(file);
  return abs === LIVE || abs.startsWith(LIVE + NodePath.sep);
};

type Phase = {
  ok: boolean;
  error?: string;
  latest?: number;
  ledger?: Array<{ id: number; name: string }>;
};

if (argv[0] === "--phase")
  await runPhase(argv[1], argv[2], argv[3] ?? "migrate", arg("--trunk-dir"));
else await main();

async function runPhase(
  side: string,
  filename: string,
  mode: string,
  trunkDir: string | undefined,
) {
  if (isLive(filename)) throw new Error("refusing a path under ~/.t3");
  const root = side === "trunk" ? trunkDir : side === "fork" ? REPO : undefined;
  if (!root || !filename)
    throw new Error(
      "usage: prove-db.ts --phase <fork|trunk> <db> [migrate|check] --trunk-dir <dir>",
    );
  // This script sits outside any package; resolve its bare imports as the work tree's server does.
  const anchor = NodeURL.pathToFileURL(`${REPO}/apps/server/src/persistence/Migrations.ts`).href;
  const self = import.meta.url;
  NodeModule.registerHooks({
    resolve: (spec, ctx, next) =>
      ctx.parentURL === self && !/^(\.|\/|[a-z]+:)/.test(spec)
        ? next(spec, { ...ctx, parentURL: anchor })
        : next(spec, ctx),
  });
  const Effect = await import("effect/Effect");
  const Logger = await import("effect/Logger");
  const SqlClient = await import("effect/sql/SqlClient");
  const Migrations = await import(
    NodeURL.pathToFileURL(`${root}/apps/server/src/persistence/Migrations.ts`).href
  );
  const Sqlite = await import(
    NodeURL.pathToFileURL(`${root}/packages/shared/src/nodeSqliteClient.ts`).href
  );

  const inspect = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const ledger = yield* sql<{ id: number; name: string }>`
      SELECT migration_id AS id, name FROM effect_sql_migrations ORDER BY migration_id`;
    return { latest: ledger.at(-1)?.id ?? 0, ledger };
  });
  const body =
    mode === "check"
      ? Migrations.checkDatabaseFile(filename, { writerWorker: false }).pipe(
          Effect.andThen(inspect),
          Effect.provide(Sqlite.layer({ filename, readonly: true, writerWorker: false })),
        )
      : Migrations.runMigrations().pipe(
          Effect.andThen(inspect),
          Effect.provide(Sqlite.layer({ filename, writerWorker: false })),
        );
  const result = await Effect.runPromise(
    body.pipe(
      Effect.map((r: object) => ({ ok: true, ...r })),
      Effect.catchCause((cause: unknown) =>
        Effect.succeed({ ok: false, error: String(cause).slice(0, 600) }),
      ),
      Effect.provide(Logger.layer([], { mergeWithExisting: false })),
    ),
  );
  console.log(JSON.stringify(result));
}

async function main() {
  const trunkArg = arg("--trunk-dir");
  if (!trunkArg) throw new Error("usage: prove-db.ts --trunk-dir <extract> [--db <file>]");
  const trunkDir = NodeFS.realpathSync(trunkArg);
  const dbDir = `${REPO}/.tmp/fork-prove/db`;
  NodeFS.mkdirSync(dbDir, { recursive: true });

  const phase = (side: "fork" | "trunk", file: string, mode = "migrate"): Phase => {
    const r = NodeChildProcess.spawnSync(
      process.execPath,
      [import.meta.filename, "--phase", side, file, mode, "--trunk-dir", trunkDir],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    const last = r.stdout.trim().split("\n").at(-1) ?? "";
    try {
      return JSON.parse(last);
    } catch {
      return {
        ok: false,
        error: `phase exit ${r.status}: ${(r.stderr || last).replace(/\s+/g, " ").slice(0, 300)}`,
      };
    }
  };
  // Copies the main file and its WAL sidecars, so the source is never opened.
  const copy = (from: string, to: string) => {
    for (const s of ["", "-wal", "-shm"]) {
      NodeFS.rmSync(to + s, { force: true });
      if (NodeFS.existsSync(from + s)) NodeFS.copyFileSync(from + s, to + s);
    }
    return to;
  };

  let failed = 0;
  const report = (id: string, ok: boolean, detail: string) => {
    if (!ok) failed++;
    console.log(ok ? `PASS ${id}: ${detail}` : `FAIL law 5 ${id}: ${detail}`);
  };

  // Trunk's manifest from its source, so the check follows whatever trunk ships.
  const trunkMigrations = NodeFS.readFileSync(
    `${trunkDir}/apps/server/src/persistence/Migrations.ts`,
    "utf8",
  );
  const manifest = [...trunkMigrations.matchAll(/\[\s*(\d+),\s*"(\w+)",\s*\(\) => import/g)].map(
    (m) => ({ id: Number(m[1]), name: m[2] }),
  );
  const trunkHead = Math.max(...manifest.map((m) => m.id));
  if (manifest.length === 0) {
    report("D0 trunk manifest", false, "no migrations parsed from trunk Migrations.ts");
    process.exit(1);
  }

  let forkDb: string;
  const source = arg("--db");
  if (source) {
    if (isLive(source)) {
      console.log(
        "FAIL law 5 D1 source: refusing a path under ~/.t3; copy the file elsewhere first",
      );
      process.exit(1);
    }
    forkDb = copy(NodePath.resolve(source), `${dbDir}/source.sqlite`);
    console.log(`source: ${source} copied to .tmp/fork-prove/db/source.sqlite`);
  } else {
    forkDb = `${dbDir}/fork.sqlite`;
    for (const s of ["", "-wal", "-shm"]) NodeFS.rmSync(forkDb + s, { force: true });
    const fork = phase("fork", forkDb);
    report("D1 fork builds DB", fork.ok, fork.ok ? `fork ledger head ${fork.latest}` : fork.error!);
    if (!fork.ok) process.exit(1);
  }

  const upgrade = copy(forkDb, `${dbDir}/case-upgrade.sqlite`);
  const up = phase("trunk", upgrade);
  report("D2 trunk migrates fork DB", up.ok, up.error ?? `ledger head ${up.latest}`);
  if (up.ok) {
    const byId = new Map(up.ledger!.map((r) => [r.id, r.name]));
    const mismatched = manifest.filter((m) => byId.get(m.id) !== m.name);
    report("D3 ledger head == trunk head", up.latest === trunkHead, `${up.latest} vs ${trunkHead}`);
    report(
      "D4 ledger matches trunk manifest",
      mismatched.length === 0,
      `${manifest.length} migrations, ${mismatched.length} mismatches`,
    );
    const reopen = phase("trunk", upgrade, "check");
    report("D5 trunk reopens read-only (checkDatabaseFile)", reopen.ok, reopen.error ?? "ok");
  }

  // Negative controls: trunk must refuse a ledger row it does not know.
  const negatives: Array<[string, number]> = [
    ["unknown id above trunk head", trunkHead + 1],
    ["renamed id below trunk head", 132],
  ];
  for (const [label, id] of negatives) {
    const file = copy(forkDb, `${dbDir}/case-neg-${id}.sqlite`);
    const db = new NodeSqlite.DatabaseSync(file);
    db.prepare(
      "INSERT OR REPLACE INTO effect_sql_migrations (migration_id, name) VALUES (?, ?)",
    ).run(id, "ForkOnlyFeature");
    db.close();
    const neg = phase("trunk", file);
    const refused =
      !neg.ok && /BadState|does not support database migration|would skip/.test(neg.error ?? "");
    const detail = (neg.error ?? "trunk accepted it").replace(/\s+/g, " ").slice(0, 200);
    if (refused) console.log(`PASS D6 negative ${label} (${id}) refused: ${detail}`);
    else {
      failed++;
      console.log(`FAIL law 10 D6 negative ${label} (${id}) not refused: ${detail}`);
    }
  }

  console.log(failed === 0 ? "RESULT db PASS" : `RESULT db FAIL (${failed})`);
  process.exit(failed === 0 ? 0 : 1);
}
