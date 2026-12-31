"use strict";
const fs = require("node:fs");

const MAX_STATE_BYTES = 8 * 1024 * 1024;
const fitsStateFile = (json) => Buffer.byteLength(json, "utf8") <= MAX_STATE_BYTES;

function readJson(file) {
  try {
    // Bound the initial read and check the actual text again before parsing.
    if (fs.statSync(file).size <= MAX_STATE_BYTES) {
      const json = fs.readFileSync(file, "utf8");
      if (fitsStateFile(json)) return { value: JSON.parse(json), json };
    }
  } catch {}
  return { value: {} };
}

function createStateWriter(writeJson, lastJson, writePositionJson) {
  let chain = Promise.resolve();

  function save(snapshot) {
    const json = JSON.stringify(snapshot);
    if (!fitsStateFile(json)) throw new RangeError("Saved library is too large");
    chain = chain.catch(() => {}).then(async () => {
      // Compare in commit order, including A -> B -> A and retries after failure.
      if (json === lastJson) return;
      await writeJson(json);
      lastJson = json;
    });
    return chain;
  }

  function savePosition(checkpoint) {
    const json = JSON.stringify(checkpoint);
    chain = chain.catch(() => {}).then(() => writePositionJson(json));
    return chain;
  }

  async function drain() {
    let pending;
    do {
      pending = chain;
      await pending;
    } while (pending !== chain);
  }

  return { save, savePosition, drain };
}

/** Request the current renderer snapshot before draining queued disk writes. */
function createStateFlusher({ requestSnapshot, drainWrites, timeout = 1500 }) {
  let sequence = 0;
  let pending = null;
  let inFlight = null;

  function acknowledge(requestId, success = true) {
    if (!pending || requestId !== pending.id) return false;
    pending.finish(success === true);
    return true;
  }

  function flush() {
    if (inFlight) return inFlight;
    const requestId = ++sequence;
    inFlight = (async () => {
      const replied = await new Promise((resolve) => {
        let timer;
        const finish = (value) => {
          if (pending?.id !== requestId) return;
          clearTimeout(timer);
          pending = null;
          resolve(value);
        };
        pending = { id: requestId, finish };
        timer = setTimeout(() => finish(false), timeout);
        try {
          if (requestSnapshot(requestId) === false) finish(false);
        } catch {
          finish(false);
        }
      });
      await drainWrites();
      return replied;
    })().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  return { flush, acknowledge };
}

module.exports = { readJson, createStateWriter, createStateFlusher };
