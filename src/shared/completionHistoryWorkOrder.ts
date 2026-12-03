import { z } from "zod";
import { TOOL_OBSERVATION_HISTORY_REPLY_MAX, toolObservationHistorySchema } from "./toolCompletion";
import { placedTaskIdSchema } from "./workIdentity";

export const completionHistoryWorkOrder = {
  effect: "read" as const,
  request: z.tuple([
    z.object({
      task: placedTaskIdSchema,
      stream: z.string().min(1).max(255),
      through: z.number().int().positive().max(TOOL_OBSERVATION_HISTORY_REPLY_MAX),
    }),
  ]),
  response: z.object({ history: toolObservationHistorySchema.nullable() }),
};
