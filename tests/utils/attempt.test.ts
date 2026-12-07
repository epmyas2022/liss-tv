import { test } from "node:test";
import assert from "node:assert/strict";
import { attempt } from "../../utils/utils.ts";

test("attempt rethrows the last underlying Error after all retries are exhausted", async () => {
  let calls = 0;
  const rootError = new Error("Upstream stream unavailable");

  await assert.rejects(
    () =>
      attempt({
        attempts: 2,
        delay: 0,
        execute: async () => {
          calls++;
          throw calls === 1 ? new Error("Transient first failure") : rootError;
        },
      }),
    (err: unknown) => err === rootError && err instanceof Error && err.message === "Upstream stream unavailable",
  );

  assert.equal(calls, 2);
});

test("attempt delegates to attemptAction fallback before throwing", async () => {
  const result = await attempt({
    attempts: 1,
    delay: 0,
    execute: async () => {
      throw new Error("Primary failed");
    },
    attemptAction: {
      attempts: 1,
      delay: 0,
      execute: async () => "recovered",
    },
  });

  assert.equal(result, "recovered");
});

test("attempt throws default message when no Error instance was captured", async () => {
  await assert.rejects(
    () =>
      attempt({
        attempts: 1,
        delay: 0,
        execute: async () => {
          throw "non-error-value";
        },
      }),
    (err: unknown) =>
      err instanceof Error &&
      err.message === "Todas las acciones fallaron después de todos los intentos",
  );
});
