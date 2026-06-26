// tinypool worker: mirrors a vitest test file's lifecycle —
// open a Database, write a graph, run a query, then db.close() (graceful,
// like an afterAll). The worker is REUSED for many tasks (isolateWorkers:false),
// then terminated by pool.destroy() — the path where the N-API finalizer can
// re-destroy an already-closed native handle.
const { Database, Connection } = require("@ladybugdb/core");
const TWO_GIB = 2 * 1024 * 1024 * 1024;
const os = require("node:os"), path = require("node:path"), fs = require("node:fs");
module.exports = async function run(task) {
  let db;
  if (process.env.LBUG_ONDISK) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lbug-"));
    db = new Database(path.join(dir, "g"));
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
  await db.close().catch(() => {}); // graceful close (destroys native) — like afterAll
  return task;
};
