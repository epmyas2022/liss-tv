import test from "node:test";
import assert from "node:assert";

import {
  ENTER_PICTURE_IN_PICTURE_ACTION,
  registerAutoPictureInPicture,
  type ActionHandlerTarget,
} from "@/utils/auto-picture-in-picture";

type RegisteredHandler = MediaSessionActionHandler | null;

function createFakeMediaSession(options: { supportsAction: boolean }) {
  const handlers = new Map<string, RegisteredHandler>();

  const mediaSession: ActionHandlerTarget = {
    setActionHandler(action, handler) {
      if (!options.supportsAction) {
        throw new TypeError(`The provided value '${action}' is not a valid enum value`);
      }
      handlers.set(action, handler);
    },
  };

  return { mediaSession, handlers };
}

test("registerAutoPictureInPicture registers the enterpictureinpicture action handler", () => {
  const { mediaSession, handlers } = createFakeMediaSession({ supportsAction: true });
  let enterCalls = 0;

  registerAutoPictureInPicture(mediaSession, () => {
    enterCalls += 1;
  });

  const handler = handlers.get(ENTER_PICTURE_IN_PICTURE_ACTION);
  assert.ok(handler, "expected an action handler to be registered");
  handler({ action: ENTER_PICTURE_IN_PICTURE_ACTION });
  assert.strictEqual(enterCalls, 1);
});

test("registerAutoPictureInPicture cleanup removes the action handler", () => {
  const { mediaSession, handlers } = createFakeMediaSession({ supportsAction: true });

  const cleanup = registerAutoPictureInPicture(mediaSession, () => {});
  cleanup();

  assert.strictEqual(handlers.get(ENTER_PICTURE_IN_PICTURE_ACTION), null);
});

test("registerAutoPictureInPicture is a no-op when the browser rejects the action", () => {
  const { mediaSession, handlers } = createFakeMediaSession({ supportsAction: false });

  const cleanup = registerAutoPictureInPicture(mediaSession, () => {});

  assert.strictEqual(handlers.size, 0);
  assert.doesNotThrow(cleanup);
});

test("registerAutoPictureInPicture rethrows unexpected errors", () => {
  const mediaSession: ActionHandlerTarget = {
    setActionHandler() {
      throw new Error("unexpected failure");
    },
  };

  assert.throws(
    () => registerAutoPictureInPicture(mediaSession, () => {}),
    /unexpected failure/,
  );
});
