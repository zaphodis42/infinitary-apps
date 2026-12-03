import { vi } from "vitest";
import type { ZodObject, ZodRawShape, ZodTypeAny } from "zod";

vi.mock("@shared/connection", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shared/connection")>();
  const { z } = await import("zod");
  const oldSystem = z.enum(["macos", "linux", "windows", "ios"]);
  const pairRequestSchema = actual.pairRequestSchema.extend({ system: oldSystem.optional() });
  const [messageUnion, ...resultFrames] = actual.clientFrameSchema.options;
  const variants = (messageUnion as unknown as { options: ZodObject<ZodRawShape>[] }).options;
  const [hello, ...otherMessages] = variants;
  if (!hello) throw new Error("The client protocol has no hello frame.");
  const oldMessages = z.discriminatedUnion("t", [
    hello.extend({ system: oldSystem.optional() }),
    ...otherMessages,
  ] as [ZodObject<ZodRawShape>, ...ZodObject<ZodRawShape>[]]);
  const clientFrameSchema = z.union([oldMessages, ...resultFrames] as [
    ZodTypeAny,
    ZodTypeAny,
    ...ZodTypeAny[],
  ]);
  return { ...actual, pairRequestSchema, clientFrameSchema };
});

import { SPELLINGS } from "@shared/codeNames";
import { CONNECTION_CLOSE } from "@shared/connection";
import { PROTOCOL_VERSION } from "@shared/ipc";
import { describe, expect, it } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import { claimLink } from "../devices/dial";

describe("the pre-A4 host", () => {
  it("returns malformed for an Android pairing request without saving a row", async () => {
    const at = await home();
    const { link } = at.pairing.invite({ kind: "view", at: at.at });
    await at.connection.settled();

    await expect(
      claimLink(link, { kind: "view", name: "Android phone", system: "android" }),
    ).rejects.toMatchObject({
      name: "PairRefusedError",
      refused: "malformed",
      message: "The request to join is not one this home reads.",
    });
    expect(at.pairing.list()).toEqual([]);
  });

  it("closes an Android hello with the protocol refusal and never sends welcome", async () => {
    const at = await home();
    const grant = await at.join("view", "Android phone");
    const client = await connectClient(grant, { hello: false });

    client.sendRaw(
      JSON.stringify({
        t: "hello",
        protocolVersion: PROTOCOL_VERSION,
        system: "android",
        spellings: SPELLINGS,
      }),
    );

    await expect(client.closed).resolves.toBe(CONNECTION_CLOSE.protocol);
    expect(() => client.welcome).toThrow("the home has not welcomed this client");
  });
});
