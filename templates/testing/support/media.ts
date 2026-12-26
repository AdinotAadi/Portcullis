/**
 * QALC test-support: fake camera / microphone for Chromium (catalogue
 * `fake-microphone`, and the launch half of `fake-camera-media`; G33).
 *
 * Written into the app's QALC spec dir when the setup is approved. Chromium
 * is fed a committed fixture instead of a real device, so a record / voice /
 * capture step runs headless and in CI. Chromium-only by nature — these are
 * Chromium switches, which is one reason the suite stays single-browser.
 *
 *   import { test } from "../fixtures/trace.fixture";
 *   import { fakeMediaUse } from "../support/media";
 *   test.use(fakeMediaUse({ audio: process.env.E2E_FAKE_AUDIO }));   // file-level
 *
 * Fixtures: audio is a PCM `.wav`; video is a `.y4m` (4:2:0 only). Both are
 * committed under the spec dir's `fixtures/media/`. Paths are resolved from the
 * working directory the run starts in (the app root under `ui:run`).
 */

import * as path from "node:path";

export interface FakeMedia {
  /** `.y4m` clip for the fake camera. */
  video?: string;
  /** `.wav` clip for the fake microphone. */
  audio?: string;
}

/** The Chromium switches for the given fixtures. */
export function fakeMediaArgs(media: FakeMedia): string[] {
  const args = ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"];
  if (media.video) args.push(`--use-file-for-fake-video-capture=${path.resolve(media.video)}`);
  if (media.audio) args.push(`--use-file-for-fake-audio-capture=${path.resolve(media.audio)}`);
  return args;
}

/**
 * A `test.use(...)` block: launch switches plus the permission grants, so a
 * `getUserMedia` call is answered without a prompt. `launchOptions` is
 * worker-scoped — put this at file level, not inside a test.
 */
export function fakeMediaUse(media: FakeMedia): {
  launchOptions: { args: string[] };
  permissions: string[];
} {
  const permissions: string[] = [];
  if (media.video) permissions.push("camera");
  if (media.audio) permissions.push("microphone");
  return { launchOptions: { args: fakeMediaArgs(media) }, permissions };
}
