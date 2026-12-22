import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import { monitorScreenSharePlayback } from "./screenSharePlayback.ts";

function playback(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const recoveries = [];
  let progress = 0;
  let active = true;
  let pending;
  let timestamp = 0;
  let frames = { received: 0, decoded: 0, presented: 0 };
  const dispose = monitorScreenSharePlayback(
    {
      getVideoPlaybackQuality: () => ({
        totalVideoFrames: frames.presented,
        droppedVideoFrames: 0,
      }),
    },
    () =>
      pending ??
      Promise.resolve(
        new Map([
          [
            "video",
            {
              id: "video",
              kind: "video",
              type: "inbound-rtp",
              timestamp,
              framesReceived: frames.received,
              framesDecoded: frames.decoded,
            },
          ],
        ]),
      ),
    () => active,
    (failure) => recoveries.push(failure),
    () => progress++,
  );
  t.after(dispose);
  return {
    recoveries,
    progress: () => progress,
    setActive: (value) => {
      active = value;
    },
    setPending: (value) => {
      pending = value;
    },
    dispose,
    async sample(values = {}) {
      frames = { ...frames, ...values };
      timestamp += 4000;
      t.mock.timers.tick(4000);
      await setImmediate();
    },
  };
}

test("a subscribed share without a first frame triggers one startup recovery", async (t) => {
  const h = playback(t);
  await h.sample();
  await h.sample();
  assert.deepEqual(h.recoveries, []);
  await h.sample();
  await h.sample();
  assert.deepEqual(h.recoveries, ["no-first-frame"]);
});

test("a static share stays live but continuing input to a stalled decoder triggers recovery", async (t) => {
  const h = playback(t);
  await h.sample({ received: 10, decoded: 10, presented: 10 });
  for (let i = 0; i < 6; i++) await h.sample();
  assert.deepEqual(h.recoveries, []);
  await h.sample({ received: 30 });
  await h.sample({ received: 50 });
  assert.deepEqual(h.recoveries, ["decode"]);
});

test("advancing decoded frames with no presentation triggers video reattachment", async (t) => {
  const h = playback(t);
  await h.sample({ received: 10, decoded: 10, presented: 10 });
  await h.sample({ received: 20, decoded: 20 });
  await h.sample({ received: 30, decoded: 30 });
  assert.deepEqual(h.recoveries, ["presentation"]);
  await h.sample({ received: 40, decoded: 40, presented: 11 });
  assert.equal(h.progress(), 1);
});

test("hidden or retired playback ignores stale observations", async (t) => {
  const h = playback(t);
  await h.sample();
  await h.sample();
  h.setActive(false);
  await h.sample();
  h.setActive(true);
  await h.sample();
  await h.sample();
  assert.deepEqual(h.recoveries, []);
  let resolve;
  h.setPending(
    new Promise((done) => {
      resolve = done;
    }),
  );
  await h.sample();
  h.dispose();
  resolve(new Map());
  await setImmediate();
  assert.deepEqual(h.recoveries, []);
});
