import { X509Certificate } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { parsePairingLink } from "@shared/devices";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { createKeyIdentity, type KeyIdentity } from "./identity";
import { DevicePairing } from "./pairing";
import { ANDROID_PAIRINGS_FILE, ANDROID_SYSTEMS_FILE, SYSTEMS_FILE } from "./pairingRecords";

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
  it("does not grant an Android pairing unless its identity and system records can be saved", () => {
    const { pairing, dir } = pairingAt();
    const identity = createKeyIdentity("Android phone");
    mkdirSync(join(dir, ANDROID_PAIRINGS_FILE), { recursive: true });

    expect(() => claimAndroid(pairing, identity)).toThrow();
    expect(pairing.list()).toEqual([]);

    rmSync(join(dir, ANDROID_PAIRINGS_FILE), { recursive: true, force: true });
    mkdirSync(join(dir, ANDROID_SYSTEMS_FILE), { recursive: true });
    expect(() => claimAndroid(pairing, identity)).toThrow();
    expect(pairing.list()).toEqual([]);

    rmSync(join(dir, ANDROID_SYSTEMS_FILE), { recursive: true, force: true });
    expect(claimAndroid(pairing, identity)).toMatchObject({ ok: true });
    const paired = pairing.list()[0];
    if (!paired) throw new Error("The successful Android pairing must be listed.");
    expect(
      JSON.parse(readFileSync(join(dir, ANDROID_SYSTEMS_FILE), "utf8")).devices[paired.id],
    ).toMatchObject({ system: "android" });
    const storedDevices = JSON.parse(readFileSync(join(dir, "devices.json"), "utf8"));
    const storedPairing = storedDevices.devices.find(
      (entry: { id: string }) => entry.id === paired.id,
    );
    if (!storedPairing) throw new Error("The Android device record must be persisted.");
    expect(
      JSON.parse(readFileSync(join(dir, ANDROID_PAIRINGS_FILE), "utf8")).devices[paired.id],
    ).toMatchObject({ keyPin: storedPairing.keyPin });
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
  it("limits unreadable Android-store refusals to Android and unidentified views", () => {
    const dir = scratchDir("infinitary-android-pairing-");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ANDROID_SYSTEMS_FILE), "{ unreadable");
    const { pairing } = pairingAt(dir);

    const ios = pairing.claim(
      {
        code: parsePairingLink(pairing.invite({ kind: "view" }).link).code,
        kind: "view",
        name: "iPhone",
        system: "ios",
      },
      shown(createKeyIdentity("iPhone")),
    );
    const worker = pairing.claim(
      {
        code: parsePairingLink(pairing.invite({ kind: "work" }).link).code,
        kind: "work",
        name: "Worker computer",
        user: { name: "builder", uid: 502 },
      },
      shown(createKeyIdentity("Worker computer")),
    );
    const unidentifiedView = pairing.claim(
      {
        code: parsePairingLink(pairing.invite({ kind: "view" }).link).code,
        kind: "view",
        name: "Unidentified view",
      },
      shown(createKeyIdentity("Unidentified view")),
    );

    expect(ios).toMatchObject({ ok: true, grant: { kind: "view" } });
    expect(worker).toMatchObject({ ok: true, grant: { kind: "work" } });
    expect(unidentifiedView).toMatchObject({ ok: false, refused: "unknown" });
    expect(() => claimAndroid(pairing, createKeyIdentity("Android phone"))).toThrow();
  });

  // Android identity comes from the paired key, never a later hello.
  it("does not let an Android hello reclassify an existing iOS or work pairing", () => {
    const { pairing } = pairingAt();
    const iosIdentity = createKeyIdentity("iPhone");
    const workerIdentity = createKeyIdentity("Worker computer");
    const unidentifiedIdentity = createKeyIdentity("Unidentified view");
    const ios = pairing.claim(
      {
        code: parsePairingLink(pairing.invite({ kind: "view" }).link).code,
        kind: "view",
        name: "iPhone",
        system: "ios",
      },
      shown(iosIdentity),
    );
    const worker = pairing.claim(
      {
        code: parsePairingLink(pairing.invite({ kind: "work" }).link).code,
        kind: "work",
        name: "Worker computer",
        user: { name: "builder", uid: 502 },
      },
      shown(workerIdentity),
    );
    const unidentified = pairing.claim(
      {
        code: parsePairingLink(pairing.invite({ kind: "view" }).link).code,
        kind: "view",
        name: "Unidentified view",
      },
      shown(unidentifiedIdentity),
    );
    if (!ios.ok || !worker.ok || !unidentified.ok)
      throw new Error("All pairings must be saved first.");

    pairing.noteSystem(ios.grant.deviceId, { system: "android" });
    pairing.noteSystem(worker.grant.deviceId, { system: "android" });
    pairing.noteSystem(unidentified.grant.deviceId, { system: "android" });

    expect(pairing.admit(shown(iosIdentity))).toMatchObject({
      id: ios.grant.deviceId,
      kind: "view",
      system: "ios",
    });
    expect(pairing.admit(shown(workerIdentity))).toMatchObject({
      id: worker.grant.deviceId,
      kind: "work",
    });
    expect(pairing.admit(shown(unidentifiedIdentity))).toMatchObject({
      id: unidentified.grant.deviceId,
      kind: "view",
    });
    expect(pairing.list().find(({ id }) => id === unidentified.grant.deviceId)).not.toHaveProperty(
      "system",
    );
    expect(() => pairing.setPush(ios.grant.deviceId, null)).not.toThrow();
  });

  // Intent: INA-36 requires known non-Android devices to remain usable when Android metadata is unreadable.
  it("admits known iOS and work devices but not unidentified views when Android records are unreadable", () => {
    const { pairing, dir } = pairingAt();
    const iosIdentity = createKeyIdentity("iPhone");
    const workerIdentity = createKeyIdentity("Worker computer");
    const unidentifiedIdentity = createKeyIdentity("Unidentified view");
    const ios = pairing.claim(
      {
        code: parsePairingLink(pairing.invite({ kind: "view" }).link).code,
        kind: "view",
        name: "iPhone",
        system: "ios",
      },
      shown(iosIdentity),
    );
    const worker = pairing.claim(
      {
        code: parsePairingLink(pairing.invite({ kind: "work" }).link).code,
        kind: "work",
        name: "Worker computer",
        user: { name: "builder", uid: 502 },
      },
      shown(workerIdentity),
    );
    const unidentified = pairing.claim(
      {
        code: parsePairingLink(pairing.invite({ kind: "view" }).link).code,
        kind: "view",
        name: "Unidentified view",
      },
      shown(unidentifiedIdentity),
    );
    if (!ios.ok || !worker.ok || !unidentified.ok)
      throw new Error("The pairings must be saved first.");
    writeFileSync(join(dir, ANDROID_SYSTEMS_FILE), "{ unreadable");

    const reopened = pairingAt(dir).pairing;
    expect(reopened.admit(shown(iosIdentity))).toMatchObject({
      id: ios.grant.deviceId,
      kind: "view",
      system: "ios",
    });
    expect(reopened.admit(shown(workerIdentity))).toMatchObject({
      id: worker.grant.deviceId,
      kind: "work",
    });
    expect(reopened.admit(shown(unidentifiedIdentity))).toBeNull();
  });

  // Intent: INA-36 requires the saved Android identity to control view-only authority and push eligibility.
  it("keeps saved Android identity authoritative over stale iOS metadata when Android metadata is missing or unreadable", () => {
    const { pairing, dir } = pairingAt();
    const iosIdentity = createKeyIdentity("iPhone");
    const ios = pairing.claim(
      {
        code: parsePairingLink(pairing.invite({ kind: "view" }).link).code,
        kind: "view",
        name: "iPhone",
        system: "ios",
      },
      shown(iosIdentity),
    );
    const androidIdentity = createKeyIdentity("Android phone");
    const android = claimAndroid(pairing, androidIdentity);
    if (!ios.ok || !android.ok) throw new Error("Both phone pairings must be saved first.");

    const systems = JSON.parse(readFileSync(join(dir, SYSTEMS_FILE), "utf8"));
    const savedIosRecord = systems.devices[ios.grant.deviceId];
    expect(savedIosRecord).toEqual({ system: "ios" });
    systems.devices[android.grant.deviceId] = savedIosRecord;
    writeFileSync(join(dir, SYSTEMS_FILE), JSON.stringify(systems));
    const storedDevices = JSON.parse(readFileSync(join(dir, "devices.json"), "utf8"));
    const savedAndroidIdentity = storedDevices.devices.find(
      (entry: { id: string }) => entry.id === android.grant.deviceId,
    );
    if (!savedAndroidIdentity) throw new Error("The Android pairing must remain listed.");
    rmSync(join(dir, ANDROID_PAIRINGS_FILE));

    const reopened = pairingAt(dir).pairing;
    expect(
      JSON.parse(readFileSync(join(dir, ANDROID_PAIRINGS_FILE), "utf8")).devices[
        android.grant.deviceId
      ],
    ).toMatchObject({ keyPin: savedAndroidIdentity.keyPin });
    expect(reopened.list()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: ios.grant.deviceId, kind: "view", system: "ios" }),
        expect.objectContaining({ id: android.grant.deviceId, kind: "view", system: "android" }),
      ]),
    );

    rmSync(join(dir, ANDROID_SYSTEMS_FILE));
    const missingAndroidMetadata = pairingAt(dir).pairing;
    expect(missingAndroidMetadata.admit(shown(androidIdentity))).toMatchObject({
      id: android.grant.deviceId,
      kind: "view",
      system: "android",
    });
    expect(missingAndroidMetadata.setPush(ios.grant.deviceId, null)).toEqual({ kept: false });
    expect(() => missingAndroidMetadata.setPush(android.grant.deviceId, null)).toThrow(
      "Only a paired iOS device has its cards pushed.",
    );
    const reconnect = missingAndroidMetadata.claim(
      {
        code: parsePairingLink(missingAndroidMetadata.invite({ kind: "mac" }).link).code,
        kind: "mac",
        name: "Android phone",
        system: "ios",
        again: true,
      },
      shown(androidIdentity),
    );
    expect(reconnect).toMatchObject({ ok: true, grant: { kind: "view" } });

    writeFileSync(join(dir, ANDROID_SYSTEMS_FILE), "{ unreadable");
    const unreadableAndroidMetadata = pairingAt(dir).pairing;
    expect(unreadableAndroidMetadata.admit(shown(androidIdentity))).toBeNull();
    expect(unreadableAndroidMetadata.admit(shown(iosIdentity))).toMatchObject({
      id: ios.grant.deviceId,
      kind: "view",
      system: "ios",
    });
    expect(unreadableAndroidMetadata.setPush(ios.grant.deviceId, null)).toEqual({ kept: false });
    expect(() => unreadableAndroidMetadata.setPush(android.grant.deviceId, null)).toThrow(
      "Only a paired iOS device has its cards pushed.",
    );
    const refusedReconnect = unreadableAndroidMetadata.claim(
      {
        code: parsePairingLink(unreadableAndroidMetadata.invite({ kind: "mac" }).link).code,
        kind: "mac",
        name: "Android phone",
        system: "ios",
        again: true,
      },
      shown(androidIdentity),
    );
    expect(refusedReconnect).toMatchObject({ ok: false, refused: "unknown" });
  });
});
