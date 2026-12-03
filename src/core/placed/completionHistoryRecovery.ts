import { isDeepStrictEqual } from "node:util";
import {
  TOOL_OBSERVATION_HISTORY_MAX,
  TOOL_OBSERVATION_HISTORY_REPLY_MAX,
  type ToolObservation,
} from "@shared/toolCompletion";
import { workOrders } from "@shared/work";
import type { CompletionOrderingGapError } from "../storage/taskRepetitionStore";

type CompletionHistoryRequest = { task: string; stream: string; through: number };

type CompletionHistoryGap = Pick<CompletionOrderingGapError, "expected" | "received" | "stream">;

export async function replayCompletionHistory({
  task,
  event,
  gap,
  supported,
  ask,
  take,
}: {
  task: string;
  event: ToolObservation;
  gap: CompletionHistoryGap;
  supported: boolean;
  ask: (request: CompletionHistoryRequest) => Promise<unknown>;
  take: (observation: ToolObservation) => Promise<void>;
}): Promise<boolean> {
  const through = event.sequence - 1;
  if (
    gap.stream !== event.stream ||
    gap.received !== event.sequence ||
    gap.expected > through ||
    through < 1 ||
    through > TOOL_OBSERVATION_HISTORY_MAX ||
    event.sequence > TOOL_OBSERVATION_HISTORY_REPLY_MAX ||
    !supported
  )
    return false;
  const response = workOrders["inf:session:completion-history"].response.parse(
    await ask({ task, stream: event.stream, through: event.sequence }),
  );
  const history = response.history;
  if (
    !history ||
    history.stream !== event.stream ||
    history.activatedAt.offset !== 0 ||
    history.activatedAt.sequence !== 0 ||
    history.through !== event.sequence ||
    history.observations.length !== event.sequence
  )
    return false;
  for (let index = 0; index < history.observations.length; index += 1) {
    const observation = history.observations[index];
    if (
      observation?.sequence !== index + 1 ||
      observation.stream !== event.stream ||
      !observation.source.startsWith(`${event.stream}:`)
    )
      return false;
  }
  // The source must prove the pending outbox event, but only its missing predecessors are replayed.
  const next = history.observations[through];
  if (!next || !isDeepStrictEqual(next, event)) return false;
  for (const observation of history.observations.slice(0, through)) await take(observation);
  return true;
}
