import { X509Certificate } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { parsePairingLink } from "@shared/devices";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { createKeyIdentity, type KeyIdentity } from "./identity";
import { DevicePairing } from "./pairing";
import {
  ANDROID_PAIRING_AUTHORITY_FILE,
  ANDROID_PAIRINGS_FILE,
  ANDROID_SYSTEMS_FILE,
  SYSTEMS_FILE,
} from "./pairingRecords";

const fileFault = vi.hoisted(() => ({ failAuthorityRename: false }));

vi.mock("node:fs", async (load) => {
  const actual = await load<typeof import("node:fs")>();
  return {
    ...actual,
    renameSync: (
      source: Parameters<typeof actual.renameSync>[0],
      target: Parameters<typeof actual.renameSync>[1],
    ) => {
      if (
        fileFault.failAuthorityRename &&
        target.toString().endsWith(`/${ANDROID_PAIRING_AUTHORITY_FILE}`)
      )
        throw new Error("authority file rename failed");
      return actual.renameSync(source, target);
    },
  };
});

const pairings: DevicePairing[] = [];
afterEach(() => {
  fileFault.failAuthorityRename = false;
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

function writeEmptyIdentityFile(dir: string, file: string): void {
  writeFileSync(join(dir, file), JSON.stringify({ version: 1, devices: {} }));
}

function shown(identity: KeyIdentity, remoteAddress = "192.168.1.30"): IncomingMessage {
  return {
    headers: {},
    socket: {
      remoteAddress,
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
  it("retries a failed Android identity save with the same invitation and tolerates missing display metadata", () => {
    const { pairing, dir } = pairingAt();
    const identity = createKeyIdentity("Android phone");
    const invitation = pairing.invite({ kind: "view" });
    mkdirSync(join(dir, ANDROID_PAIRINGS_FILE), { recursive: true });

    expect(() => claimAndroid(pairing, identity, invitation.link)).toThrow();
    expect(pairing.list()).toEqual([]);

    rmSync(join(dir, ANDROID_PAIRINGS_FILE), { recursive: true, force: true });
    expect(claimAndroid(pairing, identity, invitation.link)).toMatchObject({ ok: true });
    const paired = pairing.list()[0];
    if (!paired) throw new Error("The successful Android pairing must be listed.");
    const savedDevices = JSON.parse(readFileSync(join(dir, "devices.json"), "utf8"));
    const savedPairing = savedDevices.devices.find(
      (entry: { id: string }) => entry.id === paired.id,
    );
    if (!savedPairing) throw new Error("The Android device record must be persisted.");
    expect(
      JSON.parse(readFileSync(join(dir, ANDROID_PAIRINGS_FILE), "utf8")).devices[paired.id],
    ).toMatchObject({ keyPin: savedPairing.keyPin });

    const metadataDir = scratchDir("infinitary-android-pairing-");
    mkdirSync(join(metadataDir, ANDROID_SYSTEMS_FILE), { recursive: true });
    const metadataUnavailable = pairingAt(metadataDir).pairing;
    const metadataIdentity = createKeyIdentity("Android phone");
    const metadataInvitation = metadataUnavailable.invite({ kind: "view" });
    expect(
      claimAndroid(metadataUnavailable, metadataIdentity, metadataInvitation.link),
    ).toMatchObject({
      ok: true,
    });
    expect(metadataUnavailable.admit(shown(metadataIdentity))).toMatchObject({
      kind: "view",
      system: "android",
    });
    const metadataPairing = metadataUnavailable.list()[0];
    if (!metadataPairing) throw new Error("The Android device record must be persisted.");
    const metadataDevices = JSON.parse(readFileSync(join(metadataDir, "devices.json"), "utf8"));
    const storedMetadataPairing = metadataDevices.devices.find(
      (entry: { id: string }) => entry.id === metadataPairing.id,
    );
    if (!storedMetadataPairing) throw new Error("The Android device record must be persisted.");
    expect(
      JSON.parse(readFileSync(join(metadataDir, ANDROID_PAIRINGS_FILE), "utf8")).devices[
        metadataPairing.id
      ],
    ).toMatchObject({ keyPin: storedMetadataPairing.keyPin });
    expect(() => readFileSync(join(metadataDir, ANDROID_SYSTEMS_FILE), "utf8")).toThrow();
  });

  // Intent: the pairing contract requires an Android invitation to remain retryable until both identity copies persist.
  it("retries the same invitation after the authority copy fails to save", () => {
    const { pairing, dir } = pairingAt();
    const identity = createKeyIdentity("Android phone");
    const invitation = pairing.invite({ kind: "view" });

    fileFault.failAuthorityRename = true;
    try {
      expect(() => claimAndroid(pairing, identity, invitation.link)).toThrow(
        "The Android system identity could not be saved.",
      );
    } finally {
      fileFault.failAuthorityRename = false;
    }

    expect(pairing.list()).toEqual([]);
    expect(() => readFileSync(join(dir, "devices.json"), "utf8")).toThrow();
    const primary = JSON.parse(readFileSync(join(dir, ANDROID_PAIRINGS_FILE), "utf8")).devices;
    expect(Object.values(primary)).toEqual([{ keyPin: identity.pin }]);
    expect(() => readFileSync(join(dir, ANDROID_PAIRING_AUTHORITY_FILE), "utf8")).toThrow();

    const retry = claimAndroid(pairing, identity, invitation.link);
    expect(retry).toMatchObject({ ok: true, grant: { kind: "view" } });
    if (!retry.ok) throw new Error("The same invitation must succeed after the file recovers.");
    const paired = pairing.list()[0];
    expect(paired).toMatchObject({ id: retry.grant.deviceId, kind: "view", system: "android" });
    const authority = JSON.parse(
      readFileSync(join(dir, ANDROID_PAIRING_AUTHORITY_FILE), "utf8"),
    ).devices;
    expect(authority[retry.grant.deviceId]).toEqual({ keyPin: identity.pin });
  });

  // Intent: older saved-format compatibility must not turn the shared system record into Android authority.
  it("does not migrate Android authority from the old shared system record", () => {
    const { pairing, dir } = pairingAt();
    const identity = createKeyIdentity("iPhone");
    const ios = pairing.claim(
      {
        code: parsePairingLink(pairing.invite({ kind: "view" }).link).code,
        kind: "view",
        name: "iPhone",
        system: "ios",
      },
      shown(identity),
    );
    if (!ios.ok) throw new Error("The iPhone pairing must be saved first.");
    writeFileSync(
      join(dir, SYSTEMS_FILE),
      JSON.stringify({ version: 1, devices: { [ios.grant.deviceId]: { system: "android" } } }),
    );

    const reopened = pairingAt(dir).pairing;
    expect(reopened.list()).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: ios.grant.deviceId, kind: "view" })]),
    );
    expect(reopened.list().find(({ id }) => id === ios.grant.deviceId)).not.toHaveProperty(
      "system",
    );
    expect(() => readFileSync(join(dir, ANDROID_SYSTEMS_FILE), "utf8")).toThrow();
    expect(() => readFileSync(join(dir, ANDROID_PAIRINGS_FILE), "utf8")).toThrow();
    expect(() => readFileSync(join(dir, ANDROID_PAIRING_AUTHORITY_FILE), "utf8")).toThrow();
  });

  // Intent: a display label is not proof of the device key's Android pairing authority.
  it("does not treat an Android display record as pairing identity", () => {
    const { pairing, dir } = pairingAt();
    const identity = createKeyIdentity("iPhone");
    const ios = pairing.claim(
      {
        code: parsePairingLink(pairing.invite({ kind: "view" }).link).code,
        kind: "view",
        name: "iPhone",
        system: "ios",
      },
      shown(identity),
    );
    if (!ios.ok) throw new Error("The iPhone pairing must be saved first.");
    writeFileSync(
      join(dir, ANDROID_SYSTEMS_FILE),
      JSON.stringify({ version: 1, devices: { [ios.grant.deviceId]: { system: "android" } } }),
    );

    const reopened = pairingAt(dir).pairing;
    expect(reopened.list()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: ios.grant.deviceId, kind: "view", system: "ios" }),
      ]),
    );
    expect(reopened.admit(shown(identity))).toMatchObject({ kind: "view", system: "ios" });
    expect(() => readFileSync(join(dir, ANDROID_PAIRINGS_FILE), "utf8")).toThrow();
    expect(() => readFileSync(join(dir, ANDROID_PAIRING_AUTHORITY_FILE), "utf8")).toThrow();
  });

  // Intent: INA-36 requires view admission to fail closed when both Android identity sources are unavailable.
  it("does not grant an Android pairing when both identity records are unreadable", () => {
    const dir = scratchDir("infinitary-android-pairing-");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ANDROID_PAIRINGS_FILE), "{ unreadable");
    writeFileSync(join(dir, ANDROID_PAIRING_AUTHORITY_FILE), "{ unreadable");
    const { pairing } = pairingAt(dir);

    expect(claimAndroid(pairing, createKeyIdentity("Android phone"))).toMatchObject({
      ok: false,
      refused: "unknown",
    });
    expect(pairing.list()).toEqual([]);
  });

  // Intent: docs/devices.md requires ambiguous stored Android identity to fail closed at home.
  it("refuses an existing Android pairing when one identity file is missing and the other is unreadable", () => {
    const { pairing, dir } = pairingAt();
    const identity = createKeyIdentity("Android phone");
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
    const paired = claimAndroid(pairing, identity);
    if (!ios.ok || !paired.ok) throw new Error("Both phone pairings must be saved first.");
    const systems = JSON.parse(readFileSync(join(dir, SYSTEMS_FILE), "utf8"));
    delete systems.devices[ios.grant.deviceId];
    writeFileSync(join(dir, SYSTEMS_FILE), JSON.stringify(systems));
    pairing.dispose();

    rmSync(join(dir, ANDROID_PAIRINGS_FILE));
    writeFileSync(join(dir, ANDROID_PAIRING_AUTHORITY_FILE), "{ unreadable");
    const reopened = pairingAt(dir).pairing;

    expect(reopened.admit(shown(identity))).toBeNull();
    expect(() => reopened.setPush(paired.grant.deviceId, null)).toThrow(
      "Only a paired iOS device has its cards pushed.",
    );
    const invitation = reopened.invite({ kind: "mac" });
    expect(
      reopened.claim(
        {
          code: parsePairingLink(invitation.link).code,
          kind: "mac",
          name: "Android phone",
          system: "ios",
          again: true,
        },
        shown(identity),
      ),
    ).toMatchObject({ ok: false, refused: "unknown" });
  });

  // Intent: docs/devices.md requires key-bound identity, not a reported system, for phone admission.
  it("does not recover a legacy iPhone when its identity sources are missing and unreadable", () => {
    const { pairing, dir } = pairingAt();
    const identity = createKeyIdentity("iPhone");
    const paired = pairing.claim(
      {
        code: parsePairingLink(pairing.invite({ kind: "view" }).link).code,
        kind: "view",
        name: "iPhone",
        system: "ios",
      },
      shown(identity),
    );
    if (!paired.ok) throw new Error("The iPhone pairing must be saved first.");
    const systems = JSON.parse(readFileSync(join(dir, SYSTEMS_FILE), "utf8"));
    delete systems.devices[paired.grant.deviceId];
    writeFileSync(join(dir, SYSTEMS_FILE), JSON.stringify(systems));
    pairing.dispose();
    writeFileSync(join(dir, ANDROID_PAIRING_AUTHORITY_FILE), "{ unreadable");

    const reopened = pairingAt(dir).pairing;
    const invitation = reopened.invite({ kind: "mac" });
    expect(
      reopened.claim(
        {
          code: parsePairingLink(invitation.link).code,
          kind: "mac",
          name: "iPhone",
          system: "ios",
          again: true,
        },
        shown(identity),
      ),
    ).toMatchObject({ ok: false, refused: "unknown" });
    expect(reopened.admit(shown(identity))).toBeNull();
  });

  // Intent: A4 keeps view claims independent of optional Android display metadata.
  it("uses key-bound identity rather than Android display data for view claims", () => {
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
    expect(unidentifiedView).toMatchObject({ ok: true, grant: { kind: "view" } });
    expect(claimAndroid(pairing, createKeyIdentity("Android phone"))).toMatchObject({
      ok: true,
      grant: { kind: "view" },
    });
  });

  // Intent: INA-36 requires an authenticated Android key to override an iOS reconnect report.
  it("keeps Android identity when a reconnect reports iOS", () => {
    const { pairing, dir } = pairingAt();
    const identity = createKeyIdentity("Android phone");
    const android = claimAndroid(pairing, identity);
    if (!android.ok) throw new Error("The Android pairing must be saved first.");

    const invitation = pairing.invite({ kind: "mac" });
    const reconnect = pairing.claim(
      {
        code: parsePairingLink(invitation.link).code,
        kind: "mac",
        name: "Android phone",
        system: "ios",
        again: true,
      },
      shown(identity),
    );

    expect(reconnect).toMatchObject({
      ok: true,
      grant: { deviceId: android.grant.deviceId, kind: "view" },
    });
    expect(pairing.list()).toEqual([
      expect.objectContaining({ id: android.grant.deviceId, kind: "view", system: "android" }),
    ]);
    expect(
      JSON.parse(readFileSync(join(dir, ANDROID_SYSTEMS_FILE), "utf8")).devices[
        android.grant.deviceId
      ],
    ).toMatchObject({ system: "android" });
    expect(() => pairing.setPush(android.grant.deviceId, null)).toThrow(
      "Only a paired iOS device has its cards pushed.",
    );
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

  // Intent: A4 keeps paired non-Android views admitted when optional Android display metadata is unreadable.
  it("admits non-Android views when Android display metadata is unreadable", () => {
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
    expect(reopened.admit(shown(unidentifiedIdentity))).toMatchObject({
      id: unidentified.grant.deviceId,
      kind: "view",
    });
  });

  // Intent: INA-36 preserves Android authority and existing iOS and worker behavior across record failures.
  it("keeps Android identity authoritative over stale iOS metadata while preserving iOS and work pairings", () => {
    const { pairing, dir } = pairingAt();
    const iosIdentity = createKeyIdentity("iPhone");
    const workerIdentity = createKeyIdentity("Worker computer");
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
    const androidIdentity = createKeyIdentity("Android phone");
    const android = claimAndroid(pairing, androidIdentity);
    if (!ios.ok || !worker.ok || !android.ok)
      throw new Error("The iOS, worker, and Android pairings must be saved first.");

    const systems = JSON.parse(readFileSync(join(dir, SYSTEMS_FILE), "utf8"));
    const savedIosRecord = systems.devices[ios.grant.deviceId];
    expect(savedIosRecord).toEqual({ system: "ios" });
    systems.devices[android.grant.deviceId] = savedIosRecord;
    writeFileSync(join(dir, SYSTEMS_FILE), JSON.stringify(systems));
    const androidSystemsText = readFileSync(join(dir, ANDROID_SYSTEMS_FILE), "utf8");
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
        user: { name: "builder", uid: 502 },
        system: "macos",
        again: true,
      },
      shown(androidIdentity, "203.0.113.44"),
    );
    expect(reconnect).toEqual({
      ok: true,
      grant: { deviceId: android.grant.deviceId, kind: "view" },
    });

    writeFileSync(join(dir, ANDROID_SYSTEMS_FILE), "{ unreadable");
    const unreadableAndroidMetadata = pairingAt(dir).pairing;
    expect(unreadableAndroidMetadata.admit(shown(androidIdentity))).toMatchObject({
      id: android.grant.deviceId,
      kind: "view",
      system: "android",
    });
    expect(unreadableAndroidMetadata.admit(shown(iosIdentity))).toMatchObject({
      id: ios.grant.deviceId,
      kind: "view",
      system: "ios",
    });
    expect(unreadableAndroidMetadata.setPush(ios.grant.deviceId, null)).toEqual({ kept: false });
    expect(() => unreadableAndroidMetadata.setPush(android.grant.deviceId, null)).toThrow(
      "Only a paired iOS device has its cards pushed.",
    );
    const androidReconnect = unreadableAndroidMetadata.claim(
      {
        code: parsePairingLink(unreadableAndroidMetadata.invite({ kind: "mac" }).link).code,
        kind: "mac",
        name: "Android phone",
        user: { name: "builder", uid: 502 },
        system: "macos",
        again: true,
      },
      shown(androidIdentity, "203.0.113.44"),
    );
    expect(androidReconnect).toMatchObject({ ok: true, grant: { kind: "view" } });

    writeFileSync(join(dir, ANDROID_SYSTEMS_FILE), androidSystemsText);
    writeFileSync(join(dir, ANDROID_PAIRINGS_FILE), "{ unreadable");
    const unreadableAndroidIdentity = pairingAt(dir).pairing;
    expect(unreadableAndroidIdentity.admit(shown(androidIdentity))).toMatchObject({
      id: android.grant.deviceId,
      kind: "view",
      system: "android",
    });
    expect(unreadableAndroidIdentity.admit(shown(iosIdentity))).toMatchObject({
      id: ios.grant.deviceId,
      kind: "view",
      system: "ios",
    });
    const androidIdentityReconnect = unreadableAndroidIdentity.claim(
      {
        code: parsePairingLink(unreadableAndroidIdentity.invite({ kind: "mac" }).link).code,
        kind: "mac",
        name: "Android phone",
        user: { name: "builder", uid: 502 },
        system: "macos",
        again: true,
      },
      shown(androidIdentity, "203.0.113.44"),
    );
    expect(androidIdentityReconnect).toMatchObject({
      ok: true,
      grant: { deviceId: android.grant.deviceId, kind: "view" },
    });
    expect(unreadableAndroidIdentity.admit(shown(workerIdentity))).toMatchObject({
      id: worker.grant.deviceId,
      kind: "work",
    });
    const legacyIosReconnect = unreadableAndroidIdentity.claim(
      {
        code: parsePairingLink(unreadableAndroidIdentity.invite({ kind: "mac" }).link).code,
        kind: "mac",
        name: "iPhone",
        system: "ios",
        again: true,
      },
      shown(iosIdentity),
    );
    expect(legacyIosReconnect).toMatchObject({
      ok: true,
      grant: { deviceId: ios.grant.deviceId, kind: "view" },
    });
    expect(unreadableAndroidIdentity.setPush(ios.grant.deviceId, null)).toEqual({ kept: false });
    expect(() => unreadableAndroidIdentity.setPush(android.grant.deviceId, null)).toThrow(
      "Only a paired iOS device has its cards pushed.",
    );
  });

  // Intent: INA-36 preserves legacy iPhone recovery when its saved display-system record is absent.
  it("recovers a legacy iPhone from its reported system when the saved record is missing", () => {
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
    if (!ios.ok) throw new Error("The iPhone pairing must be saved first.");

    const systems = JSON.parse(readFileSync(join(dir, SYSTEMS_FILE), "utf8"));
    delete systems.devices[ios.grant.deviceId];
    writeFileSync(join(dir, SYSTEMS_FILE), JSON.stringify(systems));
    writeFileSync(join(dir, ANDROID_SYSTEMS_FILE), "{ unreadable");
    const reopened = pairingAt(dir).pairing;
    const invitation = reopened.invite({ kind: "mac" });
    const code = parsePairingLink(invitation.link).code;
    const reconnect = reopened.claim(
      {
        code,
        kind: "mac",
        name: "iPhone",
        system: "ios",
        again: true,
      },
      shown(iosIdentity),
    );

    expect(reconnect).toMatchObject({
      ok: true,
      grant: { deviceId: ios.grant.deviceId, kind: "view" },
    });
    expect(
      reopened.claim(
        { code, kind: "mac", name: "iPhone", system: "ios", again: true },
        shown(iosIdentity),
      ),
    ).toMatchObject({ ok: false, refused: "used" });
    expect(reopened.admit(shown(iosIdentity))).toMatchObject({
      id: ios.grant.deviceId,
      kind: "view",
      system: "ios",
    });
  });

  // Intent: preserve iOS recovery when one Android identity file is unreadable and the saved system record is absent.
  it("recovers a legacy iPhone with no system record during one Android identity-file fault", () => {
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
    if (!ios.ok) throw new Error("The iPhone pairing must be saved first.");

    const systems = JSON.parse(readFileSync(join(dir, SYSTEMS_FILE), "utf8"));
    delete systems.devices[ios.grant.deviceId];
    writeFileSync(join(dir, SYSTEMS_FILE), JSON.stringify(systems));
    writeEmptyIdentityFile(dir, ANDROID_PAIRING_AUTHORITY_FILE);
    writeFileSync(join(dir, ANDROID_PAIRINGS_FILE), "{ unreadable");
    const reopened = pairingAt(dir).pairing;
    const invitation = reopened.invite({ kind: "mac" });
    const reconnect = reopened.claim(
      {
        code: parsePairingLink(invitation.link).code,
        kind: "mac",
        name: "iPhone",
        system: "ios",
        again: true,
      },
      shown(iosIdentity),
    );

    expect(reconnect).toMatchObject({
      ok: true,
      grant: { deviceId: ios.grant.deviceId, kind: "view" },
    });
    expect(reopened.admit(shown(iosIdentity))).toMatchObject({
      id: ios.grant.deviceId,
      kind: "view",
      system: "ios",
    });
  });

  // Intent: INA-36 requires Android restrictions to survive loss of the primary identity record.
  it("keeps a published Android pairing restricted without display metadata when its primary identity fails", () => {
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
    if (!ios.ok) throw new Error("The iPhone pairing must be saved first.");

    mkdirSync(join(dir, ANDROID_SYSTEMS_FILE), { recursive: true });
    const androidIdentity = createKeyIdentity("Android phone");
    const android = claimAndroid(pairing, androidIdentity);
    if (!android.ok) throw new Error("The Android pairing must be saved first.");
    expect(() => readFileSync(join(dir, ANDROID_SYSTEMS_FILE), "utf8")).toThrow();

    const systems = JSON.parse(readFileSync(join(dir, SYSTEMS_FILE), "utf8"));
    systems.devices[android.grant.deviceId] = systems.devices[ios.grant.deviceId];
    writeFileSync(join(dir, SYSTEMS_FILE), JSON.stringify(systems));
    rmSync(join(dir, ANDROID_SYSTEMS_FILE), { recursive: true, force: true });
    rmSync(join(dir, ANDROID_PAIRING_AUTHORITY_FILE), { force: true });
    const migrated = pairingAt(dir).pairing;
    expect(
      JSON.parse(readFileSync(join(dir, ANDROID_PAIRING_AUTHORITY_FILE), "utf8")).devices[
        android.grant.deviceId
      ],
    ).toMatchObject({ keyPin: androidIdentity.pin });
    migrated.dispose();
    writeFileSync(join(dir, ANDROID_PAIRINGS_FILE), "{ unreadable");

    const reopened = pairingAt(dir).pairing;
    expect(reopened.list()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: android.grant.deviceId, kind: "view", system: "android" }),
      ]),
    );
    expect(reopened.admit(shown(androidIdentity))).toMatchObject({
      id: android.grant.deviceId,
      kind: "view",
      system: "android",
    });
    expect(reopened.admit(shown(iosIdentity))).toMatchObject({
      id: ios.grant.deviceId,
      kind: "view",
      system: "ios",
    });
    expect(() => reopened.setPush(android.grant.deviceId, null)).toThrow(
      "Only a paired iOS device has its cards pushed.",
    );

    const reconnect = reopened.claim(
      {
        code: parsePairingLink(reopened.invite({ kind: "mac" }).link).code,
        kind: "mac",
        name: "Android phone",
        system: "ios",
        again: true,
      },
      shown(androidIdentity),
    );
    expect(reconnect).toMatchObject({ ok: true, grant: { deviceId: android.grant.deviceId } });
    expect(reopened.list()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: android.grant.deviceId, kind: "view", system: "android" }),
      ]),
    );
    expect(
      JSON.parse(readFileSync(join(dir, ANDROID_PAIRING_AUTHORITY_FILE), "utf8")).devices[
        android.grant.deviceId
      ],
    ).toMatchObject({ keyPin: androidIdentity.pin });
  });

  // Intent: A4 preserves a fresh iPhone claim when one readable identity record establishes it is not Android.
  it("allows an iPhone claim when its key is absent from the readable identity file", () => {
    const dir = scratchDir("infinitary-android-pairing-");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ANDROID_PAIRINGS_FILE), "{ unreadable");
    writeEmptyIdentityFile(dir, ANDROID_PAIRING_AUTHORITY_FILE);
    writeFileSync(join(dir, ANDROID_SYSTEMS_FILE), "{ unreadable");
    const { pairing } = pairingAt(dir);
    const identity = createKeyIdentity("iPhone");
    const invitation = pairing.invite({ kind: "view" });
    const result = pairing.claim(
      {
        code: parsePairingLink(invitation.link).code,
        kind: "view",
        name: "iPhone",
        system: "ios",
      },
      shown(identity),
    );

    expect(result).toMatchObject({ ok: true, grant: { kind: "view" } });
    expect(pairing.list()).toHaveLength(1);
    expect(pairing.admit(shown(identity))).toMatchObject({ kind: "view", system: "ios" });
  });

  // Intent: A4 preserves unrelated desktop joins when a readable identity file contains no Android key.
  it("allows a fresh desktop view claim while one Android identity file is unreadable", () => {
    const dir = scratchDir("infinitary-android-pairing-");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ANDROID_PAIRINGS_FILE), "{ unreadable");
    writeEmptyIdentityFile(dir, ANDROID_PAIRING_AUTHORITY_FILE);
    const { pairing } = pairingAt(dir);
    const identity = createKeyIdentity("Second Mac");
    const invitation = pairing.invite({ kind: "mac" });
    const result = pairing.claim(
      {
        code: parsePairingLink(invitation.link).code,
        kind: "mac",
        name: "Second Mac",
        user: { name: "builder", uid: 502 },
        system: "macos",
        window: true,
      },
      shown(identity, "127.0.0.1"),
    );

    expect(result).toMatchObject({ ok: true, grant: { kind: "view" } });
    expect(pairing.list()).toHaveLength(1);
    expect(pairing.admit(shown(identity, "127.0.0.1"))).toMatchObject({
      kind: "view",
      system: "macos",
    });
  });

  // Intent: A4 preserves an existing desktop view when the surviving identity file has no Android record.
  it("admits an existing desktop view during one Android identity-file fault", () => {
    const { pairing, dir } = pairingAt();
    const identity = createKeyIdentity("Second Mac");
    const invitation = pairing.invite({ kind: "mac" });
    const claimed = pairing.claim(
      {
        code: parsePairingLink(invitation.link).code,
        kind: "mac",
        name: "Second Mac",
        user: { name: "builder", uid: 502 },
        system: "macos",
        window: true,
      },
      shown(identity, "127.0.0.1"),
    );
    if (!claimed.ok) throw new Error("The desktop view must pair before the store fault.");
    pairing.dispose();
    writeEmptyIdentityFile(dir, ANDROID_PAIRING_AUTHORITY_FILE);
    writeFileSync(join(dir, ANDROID_PAIRINGS_FILE), "{ unreadable");

    const reopened = pairingAt(dir).pairing;
    expect(reopened.admit(shown(identity, "127.0.0.1"))).toMatchObject({
      id: claimed.grant.deviceId,
      kind: "view",
      system: "macos",
    });
  });

  // Intent: A4 keeps legacy view access when optional Android display data cannot be read.
  it("admits a legacy iPhone with no saved system when Android display metadata is unreadable", () => {
    const { pairing, dir } = pairingAt();
    const identity = createKeyIdentity("iPhone");
    const claimed = pairing.claim(
      {
        code: parsePairingLink(pairing.invite({ kind: "view" }).link).code,
        kind: "view",
        name: "iPhone",
        system: "ios",
      },
      shown(identity),
    );
    if (!claimed.ok)
      throw new Error("The iPhone view must pair before its system record is removed.");
    const systems = JSON.parse(readFileSync(join(dir, SYSTEMS_FILE), "utf8"));
    delete systems.devices[claimed.grant.deviceId];
    writeFileSync(join(dir, SYSTEMS_FILE), JSON.stringify(systems));
    writeFileSync(join(dir, ANDROID_SYSTEMS_FILE), "{ unreadable");
    writeEmptyIdentityFile(dir, ANDROID_PAIRING_AUTHORITY_FILE);
    pairing.dispose();

    const reopened = pairingAt(dir).pairing;
    expect(reopened.admit(shown(identity))).toMatchObject({
      id: claimed.grant.deviceId,
      kind: "view",
    });
  });

  // Intent: INA-36 preserves iOS pairing when the Android identity store is unreadable.
  it("allows a fresh iPhone claim during an Android identity-store fault", () => {
    const dir = scratchDir("infinitary-android-pairing-");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ANDROID_PAIRINGS_FILE), "{ unreadable");
    writeEmptyIdentityFile(dir, ANDROID_PAIRING_AUTHORITY_FILE);
    const { pairing } = pairingAt(dir);
    const identity = createKeyIdentity("iPhone");
    const invitation = pairing.invite({ kind: "view" });
    const result = pairing.claim(
      {
        code: parsePairingLink(invitation.link).code,
        kind: "view",
        name: "iPhone",
        system: "ios",
      },
      shown(identity),
    );

    expect(result).toMatchObject({ ok: true, grant: { kind: "view" } });
    expect(pairing.admit(shown(identity))).toMatchObject({ kind: "view", system: "ios" });
  });
});
