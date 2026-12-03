import { OWN_SPELLING } from "@shared/codeNames";
import type { DeviceView } from "@shared/devices";
import { describe, expect, it } from "vitest";
import { ANDROID_SYSTEM, type CardReads, cardPushFor, lookFor } from "./cardCompatibility";
import { unreadLook } from "./viewHello";

// INA-7 A4: a pre-A4 view strictly rejects the Android enum value in device data.
describe("Android system compatibility for older device readers", () => {
  const android: DeviceView = {
    id: "android-1",
    kind: "view",
    name: "Android phone",
    pairedAt: 1,
    inReach: true,
    system: "android",
  };
  const legacyChanges = unreadLook({ protocolVersion: "16.0.0", changes: [] });
  const currentChanges = unreadLook({
    protocolVersion: "16.0.0",
    changes: [ANDROID_SYSTEM],
  });
  const { system: _system, ...withoutSystem } = android;

  it("omits Android in a list and a nested device mutation reply for older views", () => {
    expect(lookFor("inf:devices:list", [android], legacyChanges)).toEqual([withoutSystem]);
    expect(lookFor("inf:devices:update", { device: android }, legacyChanges)).toEqual({
      device: withoutSystem,
    });
    expect(lookFor("inf:devices:update", { device: android }, currentChanges)).toEqual({
      device: android,
    });
  });

  it("omits Android from live and replayed device pushes for older views", () => {
    const entry = {
      seq: 1,
      channel: "inf:devices",
      frame: JSON.stringify({ t: "push", seq: 1, channel: "inf:devices", payload: [android] }),
    };
    const reads: CardReads = {
      updates: false,
      ended: false,
      annotations: false,
      files: false,
      fileOrigins: false,
      through: false,
      skipped: false,
      places: false,
      liveReads: false,
      answeredByCrewmate: false,
      sent: false,
    };
    const frame = (unread: readonly string[]) =>
      JSON.parse(
        cardPushFor(entry, OWN_SPELLING, reads, true, { taskAllow: true, keepGoing: true }, unread),
      );

    expect(frame(legacyChanges)).toMatchObject({ payload: [withoutSystem] });
    expect(frame(currentChanges)).toMatchObject({ payload: [android] });
  });
});
