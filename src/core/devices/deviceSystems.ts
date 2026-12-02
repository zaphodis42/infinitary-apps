import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ANDROID_PAIRINGS_FILE,
  ANDROID_SYSTEMS_FILE,
  type AndroidPairingIdentity,
  androidPairingsFileSchema,
  androidSystemsFileSchema,
  SYSTEMS_FILE,
  type SystemRecord,
  systemsFileSchema,
} from "./pairingRecords";

type WriteFile = (file: string, value: unknown) => void;

/** Pre-A4 readers strictly decode `systems.json`, so Android records use their own file. */
export class DeviceSystems {
  private systems = new Map<string, SystemRecord>();
  private android = new Map<string, SystemRecord>();
  private androidPairings = new Map<string, AndroidPairingIdentity>();
  private systemsUnreadable = false;
  private androidUnreadable = false;
  private androidPairingsUnreadable = false;

  constructor(
    private readonly dir: string,
    private readonly onProblem: (text: string) => void,
    private readonly writeFile: WriteFile,
  ) {
    this.load();
  }

  get(deviceId: string, keyPin?: string): SystemRecord | undefined {
    const identity = this.androidPairingIdentity(deviceId, keyPin);
    if (identity === null)
      return this.legacyIosFallback(deviceId) ? this.systems.get(deviceId) : undefined;
    if (identity) return { ...this.android.get(deviceId), system: "android" };
    return this.systems.get(deviceId);
  }

  androidPairingIdentity(deviceId: string, keyPin?: string): boolean | null {
    const saved = this.androidPairings.get(deviceId);
    if (saved) return keyPin === undefined || saved.keyPin === keyPin ? true : null;
    if (this.android.get(deviceId)?.system === "android") return true;
    return this.androidPairingsUnreadable ? null : false;
  }

  saveAndroidPairing(deviceId: string, keyPin: string): boolean {
    if (this.androidPairingsUnreadable) return false;
    const previous = this.androidPairings.get(deviceId);
    if (previous) return previous.keyPin === keyPin;
    this.androidPairings.set(deviceId, { keyPin });
    try {
      this.saveAndroidPairings();
    } catch (error) {
      this.androidPairings.delete(deviceId);
      // i18n-exempt: a log line, never shown
      this.onProblem(`could not keep an Android pairing identity: ${(error as Error).message}`);
      return false;
    }
    this.note(deviceId, { system: "android" }, { kind: "view", keyPin }, false);
    return true;
  }

  canClaimView(system?: SystemRecord["system"]): boolean {
    return !this.androidPairingsUnreadable && (!this.androidUnreadable || Boolean(system));
  }

  canAdmitView(deviceId: string, keyPin: string, reportedSystem?: SystemRecord["system"]): boolean {
    const identity = this.androidPairingIdentity(deviceId, keyPin);
    if (identity === null) return this.legacyIosFallback(deviceId);
    if (identity) return true;
    if (this.androidPairingsUnreadable) return false;
    const system = this.get(deviceId, keyPin)?.system;
    return !this.androidUnreadable || Boolean(system) || reportedSystem === "ios";
  }

  rememberAndroidPairings(entries: readonly { id: string; keyPin: string }[]): void {
    if (this.androidPairingsUnreadable) return;
    let changed = false;
    for (const entry of entries) {
      if (this.android.get(entry.id)?.system === "android" && !this.androidPairings.has(entry.id)) {
        this.androidPairings.set(entry.id, { keyPin: entry.keyPin });
        changed = true;
      }
    }
    if (!changed) return;
    try {
      this.saveAndroidPairings();
    } catch (error) {
      // i18n-exempt: a log line, never shown
      this.onProblem(`could not keep Android pairing identities: ${(error as Error).message}`);
    }
  }

  remove(deviceId: string): void {
    if (this.systems.delete(deviceId) && !this.systemsUnreadable) this.saveSystems();
    if (this.android.delete(deviceId) && !this.androidUnreadable) this.saveAndroid();
    if (this.androidPairings.delete(deviceId) && !this.androidPairingsUnreadable)
      this.saveAndroidPairings();
  }

  note(
    deviceId: string,
    said: SystemRecord,
    pairing: { kind: "mac" | "view" | "work"; keyPin: string } | undefined,
    pairingUnreadable: boolean,
  ): boolean {
    if (pairingUnreadable || this.systemsUnreadable || !pairing) return false;
    const identity = this.androidPairingIdentity(deviceId, pairing.keyPin);
    const legacyIos =
      pairing.kind === "view" &&
      identity === null &&
      said.system === "ios" &&
      this.legacyIosFallback(deviceId);
    if (pairing.kind === "view" && identity === null && !legacyIos) return false;
    const isAndroid = identity === true;
    if (said.system === "android" && !isAndroid) return false;
    const reported =
      isAndroid && said.system !== "android" ? { ...said, system: "android" as const } : said;
    const records = isAndroid ? this.android : this.systems;
    const kept = records.get(deviceId);
    const previousSystem = this.systems.get(deviceId);
    const previousAndroid = this.android.get(deviceId);
    const next: SystemRecord = { ...kept, ...reported };
    if (
      kept?.system === next.system &&
      kept?.chip === next.chip &&
      kept?.automaticStartup === next.automaticStartup
    )
      return false;
    const removedSystem = this.systems.delete(deviceId);
    const removedAndroid = this.android.delete(deviceId);
    records.set(deviceId, next);
    if (isAndroid) {
      if (!this.androidUnreadable) {
        try {
          this.saveAndroid();
        } catch (error) {
          if (previousSystem) this.systems.set(deviceId, previousSystem);
          else this.systems.delete(deviceId);
          if (previousAndroid) this.android.set(deviceId, previousAndroid);
          else this.android.delete(deviceId);
          // i18n-exempt: a log line, never shown
          this.onProblem(`could not keep what a device is: ${(error as Error).message}`);
          return false;
        }
      }
      if (removedSystem && !this.systemsUnreadable) {
        try {
          this.saveSystems();
        } catch (error) {
          // i18n-exempt: a log line, never shown
          this.onProblem(`could not remove an old system record: ${(error as Error).message}`);
        }
      }
    } else {
      try {
        this.saveSystems();
        if (removedAndroid) this.saveAndroid();
      } catch (error) {
        // i18n-exempt: a log line, never shown
        this.onProblem(`could not keep what a device is: ${(error as Error).message}`);
      }
    }
    return true;
  }

  private load(): void {
    let androidFromSystems = new Map<string, SystemRecord>();
    try {
      const path = join(this.dir, SYSTEMS_FILE);
      if (existsSync(path)) {
        const saved = new Map(
          Object.entries(systemsFileSchema.parse(JSON.parse(readFileSync(path, "utf8"))).devices),
        );
        this.systems = new Map([...saved].filter(([, record]) => record.system !== "android"));
        androidFromSystems = new Map(
          [...saved].filter(([, record]) => record.system === "android"),
        );
      }
    } catch {
      this.systemsUnreadable = true;
      // i18n-exempt: a log line, never shown
      this.onProblem(
        "The non-Android system records cannot be read; affected devices read as computers.",
      );
    }
    try {
      const path = join(this.dir, ANDROID_PAIRINGS_FILE);
      if (existsSync(path))
        this.androidPairings = new Map(
          Object.entries(
            androidPairingsFileSchema.parse(JSON.parse(readFileSync(path, "utf8"))).devices,
          ),
        );
    } catch {
      this.androidPairingsUnreadable = true;
      // i18n-exempt: a log line, never shown
      this.onProblem(
        "Android pairing identities cannot be read; new Android pairings are refused.",
      );
    }
    try {
      const path = join(this.dir, ANDROID_SYSTEMS_FILE);
      if (existsSync(path))
        this.android = new Map(
          Object.entries(
            androidSystemsFileSchema.parse(JSON.parse(readFileSync(path, "utf8"))).devices,
          ),
        );
    } catch {
      this.androidUnreadable = true;
      // i18n-exempt: a log line, never shown
      this.onProblem(
        "What each Android device is cannot be read; Devices names each one a computer.",
      );
    }
    if (androidFromSystems.size > 0) {
      this.android = new Map([...androidFromSystems, ...this.android]);
      if (!this.systemsUnreadable && !this.androidUnreadable) {
        try {
          this.saveAndroid();
          this.saveSystems();
        } catch {
          this.systemsUnreadable = true;
          this.androidUnreadable = true;
          // i18n-exempt: a log line, never shown
          this.onProblem("Android device records could not be saved; Devices keeps them as read.");
        }
      }
    }
  }

  private legacyIosFallback(deviceId: string): boolean {
    return (
      this.androidPairingsUnreadable &&
      !this.androidUnreadable &&
      this.systems.get(deviceId)?.system === "ios"
    );
  }

  private saveSystems(): void {
    this.writeFile(SYSTEMS_FILE, { version: 1, devices: Object.fromEntries(this.systems) });
  }

  private saveAndroid(): void {
    this.writeFile(ANDROID_SYSTEMS_FILE, {
      version: 1,
      devices: Object.fromEntries(this.android),
    });
  }

  private saveAndroidPairings(): void {
    this.writeFile(ANDROID_PAIRINGS_FILE, {
      version: 1,
      devices: Object.fromEntries(this.androidPairings),
    });
  }
}
