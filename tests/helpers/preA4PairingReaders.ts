import { automaticStartupSchema, deviceChipSchema } from "@shared/devices";
import { z } from "zod";

/** Frozen pre-A4 reader schemas; allowing new fields would hide incompatible records. */
export const preA4PairingListSchema = z.strictObject({
  version: z.literal(1),
  devices: z.array(
    z.strictObject({
      id: z.string().min(1).max(64),
      kind: z.enum(["mac", "work", "view"]),
      name: z.string().min(1).max(160),
      pairedAt: z.number().int().nonnegative(),
      user: z.string().optional(),
      onThisMac: z.boolean().optional(),
      keyPin: z.string(),
    }),
  ),
});

export const preA4SystemsFileSchema = z.strictObject({
  version: z.literal(1),
  devices: z.record(
    z.string(),
    z.strictObject({
      automaticStartup: automaticStartupSchema.optional(),
      system: z.enum(["macos", "linux", "windows", "ios"]).optional(),
      chip: deviceChipSchema.optional(),
    }),
  ),
});
