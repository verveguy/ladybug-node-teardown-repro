// Faithful repro of the vitest path: a tinypool (runtime: child_process, like
// `pool: "forks"`) whose REUSED workers each open/close many Database instances,
// then pool.destroy() terminates them — where ~Database()/the finalizer can
// re-destroy an already-closed handle. Exits non-zero if a worker dies
// ("Worker exited unexpectedly") or a task rejects with a worker-exit.
const path = require("node:path");
(async () => {
  const { Tinypool } = require("tinypool");
  const TASKS = Number(process.argv[2] || 400);
  const WORKERS = Number(process.argv[3] || 8);
  const ROUNDS = Number(process.argv[4] || 4);
  const mode = process.env.LBUG_ONDISK ? "ondisk" : "memory";
  let crashed = 0;
  for (let r = 1; r <= ROUNDS; r++) {
    const pool = new Tinypool({
      filename: path.resolve(__dirname, "tinypool-worker.cjs"),
      runtime: "child_process",   // == vitest pool: "forks"
      minThreads: WORKERS,
      maxThreads: WORKERS,
      isolateWorkers: false,      // reuse workers across tasks (accumulate dbs), like vitest
    });
    const results = await Promise.allSettled(
      Array.from({ length: TASKS }, (_, i) => pool.run(i))
    );
    const taskFails = results.filter(
      (x) => x.status === "rejected" && /Worker exited unexpectedly|terminated|SIGSEGV|SIGABRT/i.test(String(x.reason && x.reason.message))
    ).length;
    let destroyFail = 0;
    try { await pool.destroy(); } catch (e) {
      if (/Worker exited unexpectedly|SIGSEGV|SIGABRT/i.test(String(e && e.message))) destroyFail = 1;
      console.log(`[round ${r}] pool.destroy threw: ${e && e.message}`);
    }
    crashed += taskFails + destroyFail;
    console.log(`[round ${r}/${ROUNDS} · ${mode}] taskFails=${taskFails} destroyFail=${destroyFail}`);
  }
  console.log(`\n=== tinypool ${mode}: ${crashed} worker-teardown crash signal(s) across ${ROUNDS} rounds ===`);
  if (crashed > 0) { console.log("REPRODUCED via tinypool teardown."); process.exitCode = 1; }
  else console.log("No teardown crash observed (intermittent / platform-dependent).");
})();
