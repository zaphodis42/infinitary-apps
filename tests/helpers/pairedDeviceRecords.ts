import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const MIXED_PAIRED_DEVICES = [
  { id: "android-phone", system: "android" as const },
  { id: "ios-phone", system: "ios" as const },
] as const;

export function seedMixedPairedDevices(devicesDir: string): void {
  mkdirSync(devicesDir, { recursive: true });
  writeFileSync(
    join(devicesDir, "devices.json"),
    `${JSON.stringify({
      version: 1,
      devices: MIXED_PAIRED_DEVICES.map(({ id }, index) => ({
        id,
        kind: "view",
        name: id === "android-phone" ? "Android phone" : "iPhone",
        pairedAt: 1_700_000_000_000 + index,
        onThisMac: false,
        keyPin: (index === 0 ? "A" : "B").repeat(43),
      })),
    })}\n`,
  );
  writeFileSync(
    join(devicesDir, "systems.json"),
    `${JSON.stringify({ version: 1, devices: { "ios-phone": { system: "ios" } } })}\n`,
  );
  writeFileSync(
    join(devicesDir, "android-systems.json"),
    `${JSON.stringify({ version: 1, devices: { "android-phone": { system: "android" } } })}\n`,
  );
}
