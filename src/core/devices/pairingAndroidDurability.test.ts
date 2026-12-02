import { X509Certificate } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { parsePairingLink } from "@shared/devices";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { createKeyIdentity, type KeyIdentity } from "./identity";
import { DevicePairing } from "./pairing";
import { ANDROID_SYSTEMS_FILE, SYSTEMS_FILE } from "./pairingRecords";

const pairings: DevicePairing[] = [];
afterEach(() => {
  for (const pairing of pairings.splice(0)) pairing.dispose();
});

function pairingAt(dir = scratchDir("infinitary-android-pairing-")) {
  const pairing = new DevicePairing({
    dir,
    interfaces: () => ({}),
    onProblem: () => {},
  });
  pairings.push(pairing);
  return { pairing, dir };
}

function shown(identity: KeyIdentity): IncomingMessage {
  return {
    headers: {},
    socket: {
      remoteAddress: "192.168.1.30",
      getPeerX509Certificate: () => new X509Certificate(identity.cert),
    },
  } as unknown as IncomingMessage;
}

function claimAndroid(pairing: DevicePairing, identity: KeyIdentity, link?: string) {
  const code = parsePairingLink(link ?? pairing.invite({ kind: "view" }).link).code;
  return pairing.claim(
    { code, kind: "view", name: "Android phone", system: "android" },
    shown(identity),
  );
}

describe("Android pairing identity durability", () => {
  // Intent: INA-36 requires a saved Android identity before a pairing grant can be returned.
  it("does not grant an Android pairing when the identity file cannot be written", () => {
    const { pairing, dir } = pairingAt();
    const identity = createKeyIdentity("Android phone");
    const link = pairing.invite({ kind: "view" }).link;
    mkdirSync(join(dir, ANDROID_SYSTEMS_FILE), { recursive: true });

    expect(() => claimAndroid(pairing, identity, link)).toThrow();
    expect(pairing.list()).toEqual([]);

    rmSync(join(dir, ANDROID_SYSTEMS_FILE), { recursive: true, force: true });
    expect(claimAndroid(pairing, identity, link)).toMatchObject({ ok: true });
    const paired = pairing.list()[0];
    if (!paired) throw new Error("The successful Android pairing must be listed.");
    expect(
      JSON.parse(readFileSync(join(dir, ANDROID_SYSTEMS_FILE), "utf8")).devices[paired.id],
    ).toMatchObject({ system: "android" });
  });

  // Intent: INA-36 requires a saved Android identity before a pairing grant can be returned.
  it("does not grant an Android pairing when system records make its identity unavailable", () => {
    const dir = scratchDir("infinitary-android-pairing-");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, SYSTEMS_FILE), "{ unreadable");
    const { pairing } = pairingAt(dir);

    expect(() => claimAndroid(pairing, createKeyIdentity("Android phone"))).toThrow();
    expect(pairing.list()).toEqual([]);
    expect(() => readFileSync(join(dir, ANDROID_SYSTEMS_FILE), "utf8")).toThrow();
  });

  // Intent: INA-36 requires admission to fail closed when Android identity cannot be read.
  it("does not admit a paired device when Android identity records are unreadable", () => {
    const { pairing, dir } = pairingAt();
    const identity = createKeyIdentity("Android phone");
    const grant = claimAndroid(pairing, identity);
    if (!grant.ok) throw new Error("The Android pairing must be saved first.");
    expect(
      JSON.parse(readFileSync(join(dir, ANDROID_SYSTEMS_FILE), "utf8")).devices[
        grant.grant.deviceId
      ],
    ).toMatchObject({ system: "android" });
    writeFileSync(join(dir, ANDROID_SYSTEMS_FILE), "{ unreadable");

    const reopened = pairingAt(dir).pairing;
    expect(reopened.list()).toHaveLength(1);
    expect(reopened.admit(shown(identity))).toBeNull();
  });
});
