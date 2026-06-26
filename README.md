# `@ladybugdb/core` Node worker-teardown segfault — minimal repro

Isolated reproduction harness + CI for **LadybugDB/ladybug#452** (Node side).

## The bug

Under `vitest`'s `pool: "forks"`, each test runs in a **forked worker process** that
opens/closes `@ladybugdb/core` `Database` instances. Intermittently, a worker dies
during **process teardown** — `~Database()` / the N-API finalizer runs as the worker
exits, after all tests have already passed — and the pool reports:

```
Error: Worker exited unexpectedly
 ❯ ChildProcess.onUnexpectedExit .../tinypool/dist/index.js
Test Files  348 passed | 2 skipped   ← all tests pass; only teardown crashes
```

Maintainer diagnosis (#452): a binding **object-lifetime** bug — `close()` destroys the
native object, then the GC/finalizer destroys it again → use-after-free in `~Database()`.
The linked fix (#394) is Python-specific; the **Node binding needs the same treatment**.
Notably it reproduces for us even with `:memory:` stores (no on-disk checkpoint), which
argues it's the finalizer/lifetime handling, not the checkpoint flush.

## Run locally

```bash
npm install
node lbug-teardown-repro.cjs            # :memory: stores (our real test config)
LBUG_ONDISK=1 node lbug-teardown-repro.cjs   # on-disk + writes (the checkpoint path)
```

Args: `node lbug-teardown-repro.cjs [waves] [parallel] [rounds]`. The process exits
non-zero if any forked worker dies during teardown.

## CI

`.github/workflows/repro.yml` runs the harness across **x86_64 + arm64** and
**:memory: + on-disk**, and runs a single worker under **valgrind on arm64** to capture
the native backtrace (uploaded as an artifact). A red `detect` job == reproduced.

Env: `@ladybugdb/core` 0.17.1, Node 24.
