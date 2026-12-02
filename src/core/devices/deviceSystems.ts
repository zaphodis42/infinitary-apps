import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ANDROID_SYSTEMS_FILE,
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
  private systemsUnreadable = false;
  private androidUnreadable = false;

  constructor(
    private readonly dir: string,
    private readonly onProblem: (text: string) => void,
    private readonly writeFile: WriteFile,
  ) {
    this.load();
  }

  get(deviceId: string): SystemRecord | undefined {
    return this.android.get(deviceId) ?? this.systems.get(deviceId);
  }

  androidStoreReadable(): boolean {
    return !this.androidUnreadable;
  }

  remove(deviceId: string): void {
    if (this.systems.delete(deviceId) && !this.systemsUnreadable) this.saveSystems();
    if (this.android.delete(deviceId) && !this.androidUnreadable) this.saveAndroid();
  }

  note(deviceId: string, said: SystemRecord, paired: boolean, pairingUnreadable: boolean): boolean {
    if (pairingUnreadable || this.systemsUnreadable || !paired) return false;
    // A reconnecting Android hello cannot turn its paired identity into an iOS push target.
    const reported =
      this.android.has(deviceId) && said.system !== "android"
        ? { ...said, system: "android" as const }
        : said;
    if (reported.system === "android" && this.androidUnreadable) return false;
    const isAndroid =
      reported.system === "android" ||
      (reported.system === undefined && this.android.has(deviceId));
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

  private saveSystems(): void {
    this.writeFile(SYSTEMS_FILE, { version: 1, devices: Object.fromEntries(this.systems) });
  }

  private saveAndroid(): void {
    this.writeFile(ANDROID_SYSTEMS_FILE, {
      version: 1,
      devices: Object.fromEntries(this.android),
    });
  }
}
