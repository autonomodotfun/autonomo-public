// Loaded before each test file (`npm test`, `npm run test:tools`): lets the file end when its tests do. Timers left
// behind, such as the time limit of a request that was already answered, kept many files open for 10 seconds or more
// after their last test. Once a file's tests are done, its timers no longer hold it open.
//
// Node's own --test-force-exit isn't used: it can end a file before its last results are written, and those tests are
// then missing from the count without a word.

import { after } from "node:test";

// Set in the process of each test file, not in the one that starts them.
if (process.env.NODE_TEST_CONTEXT) {
  const timers = new Set();
  let done = false;
  for (const name of ["setTimeout", "setInterval"]) {
    const real = globalThis[name];
    const kept = (...args) => {
      const timer = real(...args);
      if (done) timer.unref();
      else timers.add(new WeakRef(timer));
      return timer;
    };
    // What else hangs on it, like the version util.promisify gives.
    Object.defineProperties(kept, Object.getOwnPropertyDescriptors(real));
    globalThis[name] = kept;
  }
  after(() => {
    done = true;
    for (const ref of timers) ref.deref()?.unref();
    timers.clear();
  });
}
