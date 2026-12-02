import { homeHearsWhileReading } from "@shared/contractFeatures";
import { HOME } from "@shared/deviceNames";
import { deviceViewSchema } from "@shared/devices";
import {
  CORE_INVOKE_CHANNELS,
  HOME_CAPABILITIES,
  invokeContract,
  PROTOCOL_VERSION,
  VIEW_FLOOR,
} from "@shared/ipc";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { changed, home } from "../../../tests/helpers/connectionHome";
import { claimLink } from "../devices/dial";
import type { CoreDispatch } from "../dispatcher";
import { ANDROID_SYSTEM } from "./cardCompatibility";

const PRE_A4_SYSTEMS = z.enum(["macos", "linux", "windows", "ios"]);

/** The connection's reach checks: which requests a view may ask, by what its hello says and by version, against a stand-in core. */
describe("the home's connection", () => {
  it("forwards what a view may ask as the captain, and refuses the rest without asking the core", async () => {
    const at = await home();
    const grant = await at.join("view");
    const a = await connectClient(grant);

    const health = await a.invoke("inf:app:healthcheck", []);
    expect(health.capabilities).toEqual(["connection"]);
    // INF-2631: the captain, naming the view that asked, so a phone's own
    // usage events go under that phone's install ID.
    expect(at.asked).toEqual([
      {
        channel: "inf:app:healthcheck",
        args: [],
        actor: { kind: "captain", view: grant.deviceId, viewVersion: PROTOCOL_VERSION },
      },
    ]);
    // The core's own refusal comes back as the answer.
    await expect(a.invoke("inf:cards:act", ["card-1"])).rejects.toThrow("malformed request");

    for (const channel of ["inf:voice:status", "inf:observe:enabled", "inf:presence:get"])
      await expect(a.invoke(channel as never, [{}])).rejects.toThrow(
        `answered only on ${HOME.the}`,
      );
    for (const channel of ["inf:app:open-external", "inf:not-a-channel", "__proto__", "toString"])
      await expect(a.invoke(channel as never, [])).rejects.toThrow(
        "not a request this home answers",
      );
    expect(at.asked.map((ask) => ask.channel)).toEqual(["inf:app:healthcheck", "inf:cards:act"]);
  });

  // INF-1352's plan, the captain's answer one_rule=every-view: a paired computer is the captain
  // at another computer, whatever started this first mate, but for what stays with this computer.
  it("answers a view every views request as the captain, and refuses what stays on this computer", async () => {
    const windowed = await home();
    const grant = await windowed.join("view");
    const a = await connectClient(grant, { changes: ["every-view-asks"] });
    expect(a.welcome.startedByCommand).toBeUndefined();

    await expect(a.invoke("inf:settings:routing:set", [{}])).rejects.toThrow("malformed request");
    const stays = CORE_INVOKE_CHANNELS.filter(
      (channel) => invokeContract[channel].reach === "home",
    );
    expect(stays.length).toBeGreaterThan(0);
    for (const channel of stays)
      await expect(a.invoke(channel, [{}])).rejects.toThrow(`answered only on ${HOME.the}`);
    await expect(a.invoke("inf:work:progress", [{}])).rejects.toThrow(
      "asked only by a computer that runs work",
    );
    expect(windowed.asked.map((ask) => ask.channel)).toEqual(["inf:settings:routing:set"]);
    expect(windowed.asked[0]?.actor).toEqual({
      kind: "captain",
      view: grant.deviceId,
      viewVersion: PROTOCOL_VERSION,
      viewChanges: ["every-view-asks"],
    });
  });

  // A view on major 15 that does not name `every-view-asks` waits for this field before it asks.
  it("still tells a view from before one rule that it asks the wider set, and no one else", async () => {
    const at = await home();
    const older = await connectClient(await at.join("view"), { protocolVersion: "15.0.0" });
    expect(older.welcome.startedByCommand).toBe(true);
    const named = await connectClient(await at.join("view"), {
      protocolVersion: "15.0.0",
      changes: ["every-view-asks"],
    });
    expect(named.welcome.startedByCommand).toBeUndefined();
    const current = await connectClient(await at.join("view"));
    expect(current.welcome.startedByCommand).toBeUndefined();
    const builder = await connectClient(await at.join("work", "Builder"));
    expect(builder.welcome.startedByCommand).toBeUndefined();
  });

  it("answers a device on the home's major in full, and only the reads of any other", async () => {
    // A home two majors past this app's, so a device further behind than the
    // window exists; the rule only reads the two versions.
    const at = await home({ protocolVersion: "3.2.0" });
    const grant = await at.join("view");
    const speaking = (protocolVersion: string) => connectClient(grant, { protocolVersion });
    const current = await speaking("3.0.1");
    const behind = await speaking("2.9.0");
    const older = await speaking("1.56.0");
    const newer = await speaking("4.0.0");
    expect(current.welcome).toMatchObject({ protocolVersion: "3.2.0", access: "full" });
    expect([behind, older, newer].map((device) => device.welcome.access)).toEqual([
      "read",
      "read",
      "read",
    ]);

    // In the window a change reaches the core, whose stand-in refuses it.
    for (const device of [current])
      await expect(device.invoke("inf:cards:close", ["card-1"])).rejects.toThrow(
        "malformed request",
      );
    // Outside it a device still reads and is sent every push, and changes nothing.
    for (const device of [behind, older, newer]) {
      expect(await device.invoke("inf:app:healthcheck", [])).toMatchObject({ ok: true });
      await expect(device.invoke("inf:cards:close", ["card-1"])).rejects.toThrow(
        "only reads from a home on 3.2.0 until it is updated",
      );
    }
    changed(at.events);
    await Promise.all(
      [behind, older, newer].map((device) =>
        device.push((push) => push.channel === "inf:models:changed"),
      ),
    );
    expect(at.asked.map((ask) => ask.channel)).toEqual([
      "inf:cards:close",
      "inf:app:healthcheck",
      "inf:app:healthcheck",
      "inf:app:healthcheck",
    ]);
  });

  // INF-1649, the captain's direction A: a floor for every view, while work computers stay strict.
  it("lets a view change things from the home's floor and an older home its own floor reaches, and work only on its own major", async () => {
    const at = await home({ protocolVersion: "3.2.0", viewFloor: 2 });
    const viewGrant = await at.join("view");
    const behind = await connectClient(viewGrant, { protocolVersion: "2.9.0", viewFloor: 2 });
    const below = await connectClient(viewGrant, { protocolVersion: "1.56.0", viewFloor: 1 });
    const newer = await connectClient(viewGrant, { protocolVersion: "4.0.0", viewFloor: 3 });
    const beyond = await connectClient(viewGrant, { protocolVersion: "4.0.0", viewFloor: 4 });
    const work = await connectClient(await at.join("work", "Mini"), { protocolVersion: "2.9.0" });
    expect(behind.welcome.access).toBe("full");
    expect(newer.welcome.access).toBe("full");
    expect([below, beyond, work].map((device) => device.welcome.access)).toEqual([
      "read",
      "read",
      "read",
    ]);
    // In the window a view's change reaches the core, whose stand-in refuses it.
    for (const device of [behind, newer])
      await expect(device.invoke("inf:cards:close", ["card-1"])).rejects.toThrow(
        "malformed request",
      );
    await expect(below.invoke("inf:cards:close", ["card-1"])).rejects.toThrow(
      "only reads from a home on 3.2.0 until it is updated",
    );
    expect(at.asked.map((ask) => ask.channel)).toEqual(["inf:cards:close", "inf:cards:close"]);
  });

  // INF-4012 piece 2, the captain's "1 and 2 together, the small piece 2 first": a phone or a Mac
  // reading only across a version split still says plain words to the first mate, and nothing else.
  it("lets a view reading only send the first mate plain words, and refuses every other change", async () => {
    // A home on this major whose floor is this major, between a phone one major ahead and a Mac one behind.
    const major = Number(PROTOCOL_VERSION.split(".")[0]);
    const at = await home({ protocolVersion: PROTOCOL_VERSION, viewFloor: major });
    const viewGrant = await at.join("view");
    const views = [
      { speaks: `${major + 1}.0.0`, viewFloor: major + 1, system: { system: "ios" } },
      { speaks: `${major - 1}.9.0`, viewFloor: major - 1 },
    ];
    const [phone, mac] = await Promise.all(
      views.map(({ speaks, ...hello }) =>
        connectClient(viewGrant, { protocolVersion: speaks, ...hello }),
      ),
    );
    if (!phone || !mac) throw new Error("Both views connect");
    expect([phone, mac].map((device) => device.welcome.access)).toEqual(["read", "read"]);
    // The welcome says the home hears plain words while a view only reads: by its version from major 16 on.
    for (const [index, device] of [phone, mac].entries())
      expect(
        homeHearsWhileReading(
          device.welcome.protocolVersion,
          device.welcome.changes,
          views[index]?.speaks,
        ),
      ).toBe(true);
    for (const device of [phone, mac]) {
      // The core's stand-in refuses everything it is asked, so reaching it is the proof.
      await expect(device.invoke("inf:converse", ["Merge the harbour fix"])).rejects.toThrow(
        "malformed request",
      );
      for (const [channel, args] of [
        ["inf:converse", [{ text: "Merge the harbour fix" }]],
        ["inf:converse", ["   "]],
        ["inf:converse", ["Merge the harbour fix", "extra"]],
        ["inf:cards:close", ["card-1"]],
      ] as const)
        await expect(device.invoke(channel, [...args])).rejects.toThrow(
          `only reads from a home on ${PROTOCOL_VERSION} until it is updated`,
        );
    }
    expect(at.asked.map((ask) => ask.channel)).toEqual(["inf:converse", "inf:converse"]);
  });

  // INF-1649 review R4, the captain's "Keep version-11 views read-only": a computer viewing from
  // before the floor reads closed lists strictly, so it changes things only on the home's major,
  // while a phone from before the floor reads them as text and keeps changing things.
  it("keeps a computer viewing from before the floor on reads, and lets a phone from before it change things", async () => {
    const at = await home({ protocolVersion: "3.2.0", viewFloor: 2 });
    const computer = await connectClient(await at.join("view", "Old desktop"), {
      protocolVersion: "2.9.0",
      system: { system: "macos" },
    });
    const unsaid = await connectClient(await at.join("view", "Unclassified view"), {
      protocolVersion: "2.9.0",
    });
    const phone = await connectClient(await at.join("view", "Legacy iPhone"), {
      protocolVersion: "2.9.0",
      system: { system: "ios" },
    });
    expect([computer, unsaid, phone].map((device) => device.welcome.access)).toEqual([
      "read",
      "read",
      "full",
    ]);
    await expect(computer.invoke("inf:cards:close", ["card-1"])).rejects.toThrow(
      "only reads from a home on 3.2.0 until it is updated",
    );
    await expect(phone.invoke("inf:cards:close", ["card-1"])).rejects.toThrow("malformed request");
    expect(at.asked.map((ask) => ask.channel)).toEqual(["inf:cards:close"]);
  });

  // INA-7 A4: Android keeps view authority while phone-only request gates still distinguish it from a desktop view.
  it("recognizes Android as a phone without giving it a desktop view's Secrets requests", async () => {
    const forwarded: { channel: string; args: unknown; actor: unknown }[] = [];
    const at = await home({
      dispatch: (async (channel, args, actor) => {
        forwarded.push({ channel, args, actor });
        if (channel === "inf:app:healthcheck")
          return {
            ok: true,
            version: "9.9.9",
            platform: "test-os",
            protocolVersion: PROTOCOL_VERSION,
            capabilities: [...HOME_CAPABILITIES],
          };
        if (channel === "inf:settings:sharing:phone") return null;
        throw new Error("malformed request");
      }) as CoreDispatch,
    });
    const { link } = at.pairing.invite({ kind: "view", at: at.at });
    await at.connection.settled();
    const grant = await claimLink(link, {
      kind: "view",
      name: "Android phone",
      system: "android",
    });
    const android = await connectClient(grant, {
      protocolVersion: PROTOCOL_VERSION,
      viewFloor: VIEW_FLOOR,
      changes: ["secrets-from-a-view"],
      system: { system: "macos" },
    });
    expect(at.pairing.list().find((device) => device.id === grant.deviceId)).toMatchObject({
      system: "android",
    });
    const desktopGrant = await at.join("view", "Desktop view");
    const desktop = await connectClient(desktopGrant, {
      changes: ["secrets-from-a-view"],
      viewFloor: VIEW_FLOOR,
      system: { system: "macos" },
    });

    expect(android.welcome.access).toBe("full");
    expect(await android.invoke("inf:app:healthcheck", [])).toMatchObject({
      capabilities: ["connection"],
    });
    await expect(android.invoke("inf:cards:close", ["card-1"])).rejects.toThrow(
      "malformed request",
    );
    expect(
      await android.invoke("inf:settings:sharing:phone", [
        { name: "ios_launch", data: { device: "iphone" }, version: "0.1.0", at: 1 },
      ]),
    ).toBeNull();
    await expect(android.invoke("inf:work:progress", [])).rejects.toThrow(
      "asked only by a computer that runs work",
    );
    await expect(android.invoke("inf:presence:get", [])).rejects.toThrow(
      `answered only on ${HOME.the}`,
    );
    await expect(android.invoke("inf:secrets:shown", [])).rejects.toThrow(
      `answered only on ${HOME.the}`,
    );
    await expect(desktop.invoke("inf:secrets:shown", [])).rejects.toThrow("malformed request");
    expect(forwarded.map((ask) => ask.channel)).toEqual([
      "inf:app:healthcheck",
      "inf:cards:close",
      "inf:settings:sharing:phone",
      "inf:secrets:shown",
    ]);
    expect(forwarded.map((ask) => ask.actor)).toEqual([
      {
        kind: "captain",
        view: grant.deviceId,
        viewVersion: PROTOCOL_VERSION,
        viewChanges: ["secrets-from-a-view"],
      },
      {
        kind: "captain",
        view: grant.deviceId,
        viewVersion: PROTOCOL_VERSION,
        viewChanges: ["secrets-from-a-view"],
      },
      {
        kind: "captain",
        view: grant.deviceId,
        viewVersion: PROTOCOL_VERSION,
        viewChanges: ["secrets-from-a-view"],
      },
      {
        kind: "captain",
        view: desktopGrant.deviceId,
        viewVersion: PROTOCOL_VERSION,
        viewChanges: ["secrets-from-a-view"],
      },
    ]);
  });

  it("projects mixed Android and iOS device data through real connection reads, mutation, live pushes, and replay", async () => {
    let at: Awaited<ReturnType<typeof home>> | undefined;
    const dispatch = (async (channel, args) => {
      if (!at) throw new Error("The home is not ready.");
      if (channel === "inf:devices:list") return at.pairing.list();
      if (channel === "inf:devices:remove") {
        const deviceId = z.string().parse(Array.isArray(args) ? args[0] : undefined);
        const removed = at.pairing.remove(deviceId);
        at.events.emit("inf:devices", at.pairing.list());
        return removed;
      }
      throw new Error("malformed request");
    }) as CoreDispatch;
    at = await home({ dispatch });

    const joinPhone = async (system: "android" | "ios", name: string) => {
      const { link } = at.pairing.invite({ kind: "mac", at: at.at });
      await at.connection.settled();
      return claimLink(link, { kind: "mac", name, system });
    };
    const android = await joinPhone("android", "Android phone");
    const androidMutation = await joinPhone("android", "Android mutation phone");
    const ios = await joinPhone("ios", "iPhone");
    const older = await connectClient(await at.join("view", "Older desktop"), {
      viewFloor: VIEW_FLOOR,
      system: { system: "macos" },
    });
    const current = await connectClient(await at.join("view", "Current desktop"), {
      changes: [ANDROID_SYSTEM],
      viewFloor: VIEW_FLOOR,
      system: { system: "macos" },
    });
    const olderReplayCursor = older.cursor();
    const currentReplayCursor = current.cursor();
    const mixedDevices = at.pairing.list();

    const olderList = await older.invoke("inf:devices:list", []);
    const currentList = await current.invoke("inf:devices:list", []);
    const preA4DeviceView = deviceViewSchema.extend({ system: PRE_A4_SYSTEMS.optional() });
    expect(z.array(preA4DeviceView).parse(olderList)).toEqual(olderList);
    const olderAndroid = olderList.find((device) => device.id === android.deviceId);
    const olderAndroidMutation = olderList.find((device) => device.id === androidMutation.deviceId);
    const olderIos = olderList.find((device) => device.id === ios.deviceId);
    expect(olderAndroid).toBeDefined();
    expect(olderAndroid).not.toHaveProperty("system");
    expect(olderAndroidMutation).toBeDefined();
    expect(olderAndroidMutation).not.toHaveProperty("system");
    expect(olderIos).toMatchObject({ id: ios.deviceId, system: "ios" });
    expect(currentList.find((device) => device.id === android.deviceId)).toMatchObject({
      id: android.deviceId,
      system: "android",
    });
    expect(currentList.find((device) => device.id === androidMutation.deviceId)).toMatchObject({
      id: androidMutation.deviceId,
      system: "android",
    });

    at.events.emit("inf:devices", mixedDevices);
    const olderLive = await older.push((push) => push.channel === "inf:devices");
    const currentLive = await current.push((push) => push.channel === "inf:devices");
    const olderLiveAndroid = (olderLive.payload as { id: string; system?: string }[]).find(
      (device) => device.id === android.deviceId,
    );
    expect(olderLiveAndroid).toBeDefined();
    expect(olderLiveAndroid).not.toHaveProperty("system");
    expect(
      (olderLive.payload as { id: string; system?: string }[]).find(
        (device) => device.id === ios.deviceId,
      ),
    ).toMatchObject({ id: ios.deviceId, system: "ios" });
    expect(
      (olderLive.payload as { id: string; system?: string }[]).find(
        (device) => device.id === androidMutation.deviceId,
      ),
    ).not.toHaveProperty("system");
    expect(
      (currentLive.payload as { id: string; system?: string }[]).find(
        (device) => device.id === android.deviceId,
      ),
    ).toMatchObject({ id: android.deviceId, system: "android" });
    expect(
      (currentLive.payload as { id: string; system?: string }[]).find(
        (device) => device.id === androidMutation.deviceId,
      ),
    ).toMatchObject({ id: androidMutation.deviceId, system: "android" });
    expect(
      (currentLive.payload as { id: string; system?: string }[]).find(
        (device) => device.id === ios.deviceId,
      ),
    ).toMatchObject({ id: ios.deviceId, system: "ios" });

    const replayOlder = await connectClient(await at.join("view", "Older replay"), {
      cursor: olderReplayCursor,
      viewFloor: VIEW_FLOOR,
      system: { system: "macos" },
    });
    const replayCurrent = await connectClient(await at.join("view", "Current replay"), {
      changes: [ANDROID_SYSTEM],
      cursor: currentReplayCursor,
      viewFloor: VIEW_FLOOR,
      system: { system: "macos" },
    });
    const olderReplay = await replayOlder.push((push) => push.channel === "inf:devices");
    const currentReplay = await replayCurrent.push((push) => push.channel === "inf:devices");
    expect(z.array(preA4DeviceView).parse(olderLive.payload)).toEqual(olderLive.payload);
    const replayAndroid = (olderReplay.payload as { id: string; system?: string }[]).find(
      (device) => device.id === android.deviceId,
    );
    expect(replayAndroid).toBeDefined();
    expect(replayAndroid).not.toHaveProperty("system");
    expect(
      (olderReplay.payload as { id: string; system?: string }[]).find(
        (device) => device.id === ios.deviceId,
      ),
    ).toMatchObject({ id: ios.deviceId, system: "ios" });
    expect(
      (olderReplay.payload as { id: string; system?: string }[]).find(
        (device) => device.id === androidMutation.deviceId,
      ),
    ).not.toHaveProperty("system");
    expect(z.array(preA4DeviceView).parse(olderReplay.payload)).toEqual(olderReplay.payload);
    expect(
      (currentReplay.payload as { id: string; system?: string }[]).find(
        (device) => device.id === android.deviceId,
      ),
    ).toMatchObject({ id: android.deviceId, system: "android" });
    expect(
      (currentReplay.payload as { id: string; system?: string }[]).find(
        (device) => device.id === androidMutation.deviceId,
      ),
    ).toMatchObject({ id: androidMutation.deviceId, system: "android" });
    expect(
      (currentReplay.payload as { id: string; system?: string }[]).find(
        (device) => device.id === ios.deviceId,
      ),
    ).toMatchObject({ id: ios.deviceId, system: "ios" });

    const currentRemoved = await current.invoke("inf:devices:remove", [androidMutation.deviceId]);
    expect(deviceViewSchema.parse(currentRemoved)).toEqual(currentRemoved);
    expect(currentRemoved).toMatchObject({
      id: androidMutation.deviceId,
      kind: "view",
      system: "android",
    });

    const removed = await older.invoke("inf:devices:remove", [android.deviceId]);
    expect(preA4DeviceView.parse(removed)).toEqual(removed);
    expect(removed).toMatchObject({ id: android.deviceId, kind: "view" });
    expect(removed).not.toHaveProperty("system");
    expect(at.pairing.list().some((device) => device.id === android.deviceId)).toBe(false);
  });

  // INA-7 A4: a host below Android's view floor must not forward an incompatible mutation.
  it("keeps a paired Android view read-only on a host below the phone's view floor", async () => {
    const at = await home({ protocolVersion: `${VIEW_FLOOR - 1}.0.0`, viewFloor: VIEW_FLOOR - 1 });
    const { link } = at.pairing.invite({ kind: "view", at: at.at });
    await at.connection.settled();
    const grant = await claimLink(link, {
      kind: "view",
      name: "Android phone",
      system: "android",
    });
    const android = await connectClient(grant, {
      protocolVersion: PROTOCOL_VERSION,
      viewFloor: VIEW_FLOOR,
      system: { system: "android" },
    });

    expect(android.welcome.access).toBe("read");
    expect(await android.invoke("inf:app:healthcheck", [])).toMatchObject({
      capabilities: ["connection"],
    });
    await expect(android.invoke("inf:cards:close", ["card-1"])).rejects.toThrow(
      `only reads from a home on ${VIEW_FLOOR - 1}.0.0 until it is updated`,
    );
    expect(at.asked.map((ask) => ask.channel)).toEqual(["inf:app:healthcheck"]);
  });

  // INA-7 A4: only iOS keeps its floorless legacy view exception.
  it("keeps a floorless Android view read-only while preserving the iOS exception", async () => {
    const at = await home({ protocolVersion: PROTOCOL_VERSION, viewFloor: VIEW_FLOOR });
    const { link: androidLink } = at.pairing.invite({ kind: "view", at: at.at });
    await at.connection.settled();
    const androidGrant = await claimLink(androidLink, {
      kind: "view",
      name: "Android phone",
      system: "android",
    });
    const android = await connectClient(androidGrant, {
      protocolVersion: `${VIEW_FLOOR}.0.0`,
      system: { system: "android" },
    });
    const { link: iosLink } = at.pairing.invite({ kind: "view", at: at.at });
    const iosGrant = await claimLink(iosLink, {
      kind: "view",
      name: "Legacy iPhone",
      system: "ios",
    });
    const ios = await connectClient(iosGrant, {
      protocolVersion: `${VIEW_FLOOR}.0.0`,
      system: { system: "ios" },
    });

    expect([android.welcome.access, ios.welcome.access]).toEqual(["read", "full"]);
    await expect(android.invoke("inf:cards:close", ["card-1"])).rejects.toThrow(
      `only reads from a home on ${PROTOCOL_VERSION} until it is updated`,
    );
    await expect(ios.invoke("inf:cards:close", ["card-1"])).rejects.toThrow("malformed request");
    expect(at.asked.map((ask) => ask.channel)).toEqual(["inf:cards:close"]);
  });

  // INA-7 A4: adding Android must not widen or narrow an existing iOS pairing's compatibility window.
  it("keeps an existing iOS pairing's reads and writes inside its protocol window only", async () => {
    const at = await home({ protocolVersion: PROTOCOL_VERSION, viewFloor: VIEW_FLOOR });
    const grant = await at.join("view");
    const currentMajor = Number(PROTOCOL_VERSION.split(".")[0]);

    for (const major of [VIEW_FLOOR, currentMajor]) {
      const ios = await connectClient(grant, {
        protocolVersion: `${major}.0.0`,
        system: { system: "ios" },
      });
      expect(ios.welcome.access).toBe("full");
      expect(await ios.invoke("inf:app:healthcheck", [])).toMatchObject({
        capabilities: ["connection"],
      });
      await expect(ios.invoke("inf:cards:close", ["card-1"])).rejects.toThrow("malformed request");
    }

    const outside = await connectClient(grant, {
      protocolVersion: `${VIEW_FLOOR - 1}.0.0`,
      system: { system: "ios" },
    });
    expect(outside.welcome.access).toBe("read");
    expect(await outside.invoke("inf:app:healthcheck", [])).toMatchObject({
      capabilities: ["connection"],
    });
    await expect(outside.invoke("inf:cards:close", ["card-1"])).rejects.toThrow(
      `only reads from a home on ${PROTOCOL_VERSION} until it is updated`,
    );
    expect(at.asked.map((ask) => ask.channel)).toEqual([
      "inf:app:healthcheck",
      "inf:cards:close",
      "inf:app:healthcheck",
      "inf:cards:close",
      "inf:app:healthcheck",
    ]);
  });

  // INF-7970's plan, part 1 (docs/secrets.md, "From a window on another computer"): Settings ->
  // Secrets answers a computer's window that lists the change; a phone keeps only its approvals.
  it("answers Settings -> Secrets to a computer's window that lists the change, never to a phone or an older window", async () => {
    const at = await home();
    const window = await connectClient(await at.join("view", "Desktop window"), {
      changes: ["secrets-from-a-view"],
      system: { system: "macos" },
    });
    const older = await connectClient(await at.join("view", "Older desktop"), {
      system: { system: "macos" },
    });
    const phone = await connectClient(await at.join("view", "Paired iPhone"), {
      changes: ["secrets-from-a-view"],
      system: { system: "ios" },
    });
    await expect(window.invoke("inf:secrets:action", [{}])).rejects.toThrow("malformed request");
    for (const device of [older, phone])
      for (const channel of [
        "inf:secrets:shown",
        "inf:secrets:view",
        "inf:secrets:entry",
        "inf:secrets:action",
        "inf:secrets:history",
      ] as const)
        await expect(device.invoke(channel, [{}])).rejects.toThrow(`answered only on ${HOME.the}`);
    await expect(phone.invoke("inf:secrets:approvals", [{}])).rejects.toThrow("malformed request");
    expect(at.asked.map((ask) => ask.channel)).toEqual([
      "inf:secrets:action",
      "inf:secrets:approvals",
    ]);
  });
});
