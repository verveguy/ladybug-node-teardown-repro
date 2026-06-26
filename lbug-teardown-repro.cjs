// Minimal repro for the @ladybugdb/core worker-teardown segfault.
// LadybugDB/ladybug#452 (Node side).
//
//   node lbug-teardown-repro.cjs [waves] [parallel] [rounds]
//   LBUG_ONDISK=1 node lbug-teardown-repro.cjs   # on-disk + writes (checkpoint path)
//
// Models a vitest `pool: "forks"` run: each forked worker opens several
// Database instances and exits WITHOUT a graceful db.close(), so ~Database() /
// the N-API finalizer runs during worker-process teardown. The parent reports
// any worker that dies by signal (SIGSEGV/SIGABRT) or non-zero exit, and exits
// non-zero itself if ANY worker crashed — so CI goes red when the bug fires.
const { fork } = require("node:child_process");

if (process.env.LBUG_WORKER) {
  const { Database, Connection } = require("@ladybugdb/core");
  const os = require("node:os"), path = require("node:path"), fs = require("node:fs");
  const TWO_GIB = 2 * 1024 * 1024 * 1024; // power-of-two cap (avoids the 8 TiB mmap default)
  const STORES_PER_WORKER = Number(process.env.LBUG_STORES || 3);
  (async () => {
    for (let s = 0; s < STORES_PER_WORKER; s++) {
      let db;
      if (process.env.LBUG_ONDISK) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lbug-"));
        db = new Database(path.join(dir, "g")); // on-disk → real checkpoint flush at teardown
      } else {
        db = new Database(":memory:", undefined, undefined, undefined, TWO_GIB);
      }
      await db.init();
      const conn = new Connection(db);
      await conn.init();
      await conn.query("CREATE NODE TABLE N(id INT64, v STRING, PRIMARY KEY(id))");
      await conn.query("UNWIND range(0,4999) AS i CREATE (:N {id:i, v:'p-'+cast(i AS STRING)})");
      await conn.query("MATCH (n:N) RETURN count(n)");
      await conn.close().catch(() => {});
      // NO db.close(): leave the native to be torn down as the worker exits.
    }
    // Exit naturally (no process.exit) so finalizers / destructors run.
  })();
} else {
  const WAVES = Number(process.argv[2] || 6);
  const PARALLEL = Number(process.argv[3] || 24);
  const ROUNDS = Number(process.argv[4] || 5);
  const mode = process.env.LBUG_ONDISK ? "ondisk" : "memory";
  let totalCrashed = 0, totalRun = 0;

  function runRound(round) {
    return new Promise((resolve) => {
      const total = WAVES * PARALLEL;
      let done = 0, crashed = 0; const crashes = [];
      const spawnOne = (i) => {
        const c = fork(__filename, [], { env: { ...process.env, LBUG_WORKER: "1" }, stdio: "ignore" });
        c.on("exit", (code, signal) => {
          done++;
          if (signal || (code !== 0 && code !== null)) { crashed++; crashes.push(`  worker#${i}: code=${code} signal=${signal}`); }
          if (done === total) {
            totalRun += total; totalCrashed += crashed;
            console.log(`[round ${round}/${ROUNDS} · ${mode}] ${crashed}/${total} workers crashed during teardown`);
            if (crashes.length) console.log(crashes.slice(0, 10).join("\n"));
            resolve();
          }
        });
      };
      let n = 0;
      for (let w = 0; w < WAVES; w++) setTimeout(() => { for (let p = 0; p < PARALLEL; p++) spawnOne(n++); }, w * 600);
    });
  }

  (async () => {
    for (let r = 1; r <= ROUNDS; r++) await runRound(r);
    console.log(`\n=== ${mode}: ${totalCrashed}/${totalRun} workers crashed during teardown across ${ROUNDS} rounds ===`);
    if (totalCrashed > 0) {
      console.log("REPRODUCED: worker(s) died during Database teardown (likely ~Database() SIGSEGV).");
      process.exitCode = 1;
    } else {
      console.log("No teardown crash observed on this run (intermittent / platform-dependent).");
    }
  })();
}
