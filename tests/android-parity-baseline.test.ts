import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PHONE_PARTS } from "../scripts/phone-test-plan";

const ledger = readFileSync("docs/android-parity-baseline.md", "utf8");
const iosHelp = readFileSync("docs/ios.md", "utf8");
const shippingHelp = readFileSync("docs-site/src/content/docs/iphone-and-ipad.md", "utf8");

const partMappings = [
  ...ledger.matchAll(/^\| `([^`]+)` \| `([^`]+)` \| ([^|]+) \| ([^|]+) \| ([^|]+) \|$/gm),
];
const capabilityKeys = new Set(
  [...ledger.matchAll(/^\| `([^`]+)` \| (?!`)([^|]+) \|/gm)].map((match) => match[1]),
);
const capabilitySection =
  ledger
    .split("## Capability ledger")[1]
    ?.split("## Reverse coverage and canonical phone-part map")[0] ?? "";
const reverseSources =
  ledger
    .split("## Reverse coverage and canonical phone-part map")[1]
    ?.split("Every canonical iOS part ID")[0] ?? "";
const reverseMappings = [...reverseSources.matchAll(/^\| ([^|]+) \| `([^`]+)` \|/gm)];

// A0's accepted outcome requires every current iOS phone part to have an Android acceptance route.
describe("the Android parity baseline", () => {
  it("maps the canonical phone-part set exactly once to owned acceptance rows", () => {
    const mappedNames = partMappings.map((match) => match[1]);
    expect(mappedNames).toEqual(PHONE_PARTS.map((part) => part.name));
    for (const line of capabilitySection.split("\n").filter((each) => each.startsWith("| `"))) {
      const cells = line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim());
      expect(cells).toHaveLength(6);
      expect(cells.every(Boolean)).toBe(true);
    }
    for (const [, name, keys, focus, owner, boundary] of partMappings) {
      expect(name).toBeDefined();
      expect(name).not.toBe("");
      expect(keys).toBeDefined();
      expect(keys?.split(", ").every((key) => capabilityKeys.has(key))).toBe(true);
      expect(focus).toBeDefined();
      expect(focus?.trim()).not.toBe("");
      expect(owner).toBeDefined();
      expect(owner?.trim()).not.toBe("");
      expect(boundary).toBeDefined();
      expect(boundary?.trim()).not.toBe("");
    }
  });

  it("maps all current iOS engineering and published help sections", () => {
    const maintainedHeadings = [...iosHelp.matchAll(/^## (.+)$/gm)].map((match) => match[1]);
    const shippedHeadings = [...shippingHelp.matchAll(/^## (.+)$/gm)].map((match) => match[1]);
    for (const heading of [...maintainedHeadings, ...shippedHeadings])
      expect(reverseSources).toContain(heading);
  });

  it("covers the accepted feature groups and platform/language gates", () => {
    const acceptedGroups = [
      "Join and stay connected",
      "See and direct work",
      "Review and approve",
      "Fit the device",
      "Hear about new work",
      "Use it outside the app",
    ];
    for (const group of acceptedGroups) expect(reverseSources).toContain(group);
    for (const [, , keys] of reverseMappings) {
      expect(keys).toBeDefined();
      expect(keys?.split(", ").every((key) => capabilityKeys.has(key))).toBe(true);
    }
    for (const outcome of [
      "Camera, nearby/local-network discovery, runtime permission and SSH address/fingerprint behavior",
      "System browser return, photo/file pickers, OS back, lifecycle, process death and background limits",
      "Compact, tablet, foldable/hinge, keyboard, screen reader, touch, font scaling, RTL and reduced motion",
      "Notification permission, provider delivery while backgrounded/closed, widget refresh, launcher and shortcut surfaces",
      "Minimum/current/target SDK, Play or direct distribution, signing and upgrade path",
      "All shipped language catalogs and generated theme/message parity",
    ])
      expect(reverseSources).toContain(outcome);
  });
});
