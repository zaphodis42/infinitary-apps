import {
  appendFileSync,
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { PROTOCOL_VERSION } from "@shared/ipc";
import {
  type RepetitionNotice,
  TOOL_OBSERVATION_HISTORY_MAX,
  type ToolObservation,
} from "@shared/toolCompletion";
import { type PlacedEvent, placedEventRecordSchema, workRequests } from "@shared/work";
import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { fakeSession } from "../../../tests/helpers/fakeSession";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { PlacedTasks } from "../helper/placedTasks";
import { SessionHost } from "../helper/sessionHost";
import { appPathsFor, crewmatePlacedDir } from "../paths";
import { PI_CONTROL_PROFILE as profile } from "../pi/controlProfile";
import { followCompletions } from "../session/followCompletions";
import { openInMemoryDatabase } from "../storage/db";
import { InboxStore } from "../storage/inboxStore";
import { SessionCompletionStore } from "../storage/sessionCompletionStore";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { PlacedLedger } from "./placedLedger";
import { PlacedSession } from "./placedSession";
import { PlacedSessions } from "./placedSessions";
import { WorkDevices } from "./workDevices";

const EXPECTED_HISTORY_PREFIX_LIMIT = 64;
const FIRST_FORBIDDEN_HISTORY_EVENT = EXPECTED_HISTORY_PREFIX_LIMIT + 2;
const task = "synthetic-task";
const device = "synthetic-worker";
const stream = "current.jsonl";
const prior = "previous.jsonl";
type HistoryMode =
  | "none"
  | "old-worker"
  | "unadvertised-home"
  | "valid"
  | "unproven"
  | "truncated"
  | "tampered-source"
  | "tampered-activation"
  | "legacy-index"
  | "missing-proof"
  | "wrong-record"
  | "bad-stream"
  | "bad-order"
  | "duplicate-conflict"
  | "incomplete"
  | "unproven-response"
  | "pending-mismatch"
  | "maximum";
const observe = (sequence: number, file = stream): ToolObservation => ({
  type: "tool_observation",
  stream: file,
  sequence,
  source: `${file}:${sequence}`,
  at: sequence,
  fact: {
    kind: "completed",
    callId: `read-${sequence}`,
    toolName: "read",
    operation: `read-path-${sequence}`,
    result: `read-content-${sequence}`,
    failed: false,
  },
});
const noExternal = async () => {
  throw new Error("Unexpected external order or account binding");
};

function proofTrace(observation: unknown): void {
  if (process.env.INFINITARY_COMPLETION_PROOF_TRACE === "1")
    console.info("Synthetic completion recovery proof:", JSON.stringify(observation));
}

function sourceEntries(count: number): unknown[] {
  const entries: unknown[] = [{ type: "session", id: "synthetic-session", version: 1 }];
  for (let sequence = 1; sequence <= count; sequence += 1) {
    if ([3, 12].includes(sequence)) {
      entries.push({
        type: "message",
        id: `guidance-${sequence}`,
        timestamp: sequence,
        message: { role: "user", content: "Continue with the verified files." },
      });
      continue;
    }
    const repeated = [1, 2, 4, 5, 6, 25].includes(sequence);
    const callId = `call-${sequence}`;
    entries.push(
      {
        type: "message",
        id: `${callId}-start`,
        timestamp: sequence * 2,
        message: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: callId,
              name: "read",
              arguments: repeated ? { path: "shared.txt" } : { path: `file-${sequence}.txt` },
            },
          ],
        },
      },
      {
        type: "message",
        id: `${callId}-end`,
        timestamp: sequence * 2 + 1,
        message: {
          role: "toolResult",
          toolCallId: callId,
          toolName: "read",
          content: repeated ? "permission denied" : `content-${sequence}`,
          isError: repeated,
        },
      },
    );
  }
  return entries;
}

async function scenario(
  hasPrefix: boolean,
  historyMode: HistoryMode,
  run: (s: {
    attempt: () => Promise<void>;
    state: () => {
      through: number;
      kept: number;
      ended: number;
      cursor: number | undefined;
      previous: number | undefined;
      streaming: boolean;
      workerKept: number;
      pending: number[];
      repetitionCount: number | undefined;
      noticeCount: number;
      inboxCount: number;
    };
    notices: RepetitionNotice[];
    generated: ToolObservation[];
    duplicate: () => void;
    requests: number[][];
    historyRequests: number[];
    historyReplies: HistoryMode[];
    terminalHandoffs: () => number;
    toolObservationHandoffs: () => number;
    toolObservationSequences: () => number[];
    recordPathRefreshes: () => number;
    refusals: string[];
    beforeOutbox: Buffer;
    outbox: () => Buffer;
    ready: () => boolean;
  }) => Promise<void>,
  firstCurrentSequence = 25,
) {
  const root = scratchDir("completion-cursor-");
  const db = openInMemoryDatabase();
  const tasks = new TaskService({ db });
  const inbox = new InboxStore(db);
  const notices: RepetitionNotice[] = [];
  const enqueue = (notice: RepetitionNotice) => {
    notices.push(notice);
    inbox.enqueueWake(
      "firstmate",
      {
        once: notice.identity,
        facts: {
          kind: "possible-repetition",
          task: { id: task, title: "Check desktop fixture files" },
          notice,
          usage: null,
        },
      },
      "agent",
      task,
    );
  };
  seedTask(tasks, {
    id: task,
    title: "Check desktop fixture files",
    status: "running",
    deviceId: device,
  });
  for (let seq = 1; seq <= 15; seq++) tasks.observeTool(task, observe(seq, prior), enqueue);
  if (hasPrefix) for (let seq = 1; seq <= 24; seq++) tasks.observeTool(task, observe(seq), enqueue);

  const paths = appPathsFor(join(root, "home"));
  const ledger = new PlacedLedger(crewmatePlacedDir(paths, task));
  ledger.keepPlace(155, 147);
  const devices = new WorkDevices();
  const idle = { task, open: true, closed: false, seq: 303 };
  const workerFiles = new PlacedTasks(join(root, "worker"));
  const sourcePath = join(workerFiles.folders(task).sessions, stream);
  const journalPath = join(workerFiles.folders(task).root, "completions.sqlite");
  const generated: ToolObservation[] = [];
  let completionIndex: SessionCompletionStore | undefined;
  let worker!: SessionHost;
  const historyRequests: number[] = [];
  const historyReplies: HistoryMode[] = [];
  devices.attach({
    ask: async (_id, name, args) => {
      if (name === "inf:session:roster")
        return { tasksDir: join(root, "worker", "tasks"), tasks: [idle] };
      if (name === "inf:session:completion-history") {
        historyRequests.push((args as [{ through: number }])[0].through);
        const answer = (await worker.answer(name, args)) as {
          history: {
            stream: string;
            activatedAt: { offset: number; sequence: number };
            through: number;
            observations: ToolObservation[];
          } | null;
        };
        const history = answer.history;
        if (!history) return answer;
        if (historyMode === "bad-stream") {
          historyReplies.push(historyMode);
          return {
            history: {
              ...history,
              observations: history.observations.map((event, index) =>
                index === 0 ? { ...event, stream: prior } : event,
              ),
            },
          };
        }
        if (historyMode === "bad-order") {
          const observations = [...history.observations];
          const first = observations[0];
          const second = observations[1];
          if (!first || !second) return answer;
          observations[0] = second;
          observations[1] = first;
          historyReplies.push(historyMode);
          return { history: { ...history, observations } };
        }
        if (historyMode === "duplicate-conflict") {
          const first = history.observations[0];
          if (first?.fact.kind !== "completed") return answer;
          historyReplies.push(historyMode);
          return {
            history: {
              ...history,
              observations: [
                first,
                { ...first, fact: { ...first.fact, result: "conflicting-result" } },
                ...history.observations.slice(2),
              ],
            },
          };
        }
        if (historyMode === "incomplete") {
          historyReplies.push(historyMode);
          return { history: { ...history, observations: history.observations.slice(0, -1) } };
        }
        if (historyMode === "unproven-response") {
          historyReplies.push(historyMode);
          return { history: { ...history, activatedAt: { offset: 1, sequence: 0 } } };
        }
        if (historyMode === "pending-mismatch") {
          const nextIndex = history.observations.length - 1;
          const next = history.observations[nextIndex];
          if (next?.fact.kind !== "completed") return answer;
          historyReplies.push(historyMode);
          return {
            history: {
              ...history,
              observations: history.observations.map((observation, index) =>
                index === nextIndex
                  ? { ...observation, fact: { ...next.fact, result: "conflicting-result" } }
                  : observation,
              ),
            },
          };
        }
        return answer;
      }
      return noExternal();
    },
    onWorkDevice: () => () => {},
    onViewDevice: () => () => {},
    welcomedNow: () => ({
      versions: [
        [
          device,
          {
            contract: PROTOCOL_VERSION,
            takesWork: true,
            changes: historyMode === "old-worker" ? [] : ["completion-history"],
          },
        ],
      ],
      work: [device],
      views: [],
    }),
  });
  const receiver = new PlacedSessions({
    tasks,
    paths,
    devices,
    profiles: { pi: profile },
    deviceName: () => "Synthetic worker",
    projectName: () => undefined,
    now: Date.now,
    broadcastEvent: () => {},
  });
  const placed = receiver["load"](task, device);
  const session = new PlacedSession(
    {
      task,
      backend: "pi",
      recordDir: join(root, "record"),
      callbacks: undefined,
      order: noExternal,
      inReach: () => false,
      takesIdleLetGo: () => false,
      copy: async () => {},
      interrupted: () => "interrupted",
      unheard: () => "unheard",
      released: () => {},
    },
    profile,
    { sessionId: "synthetic-session", backend: "pi", controlProfile: profile, streaming: false },
  );
  let terminalHandoffs = 0;
  let toolObservationHandoffs = 0;
  const toolObservationSequences: number[] = [];
  const take = session.take.bind(session);
  session.take = async (event) => {
    if (event.type === "turn_ended") terminalHandoffs += 1;
    if (event.type === "tool_observation") {
      toolObservationHandoffs += 1;
      toolObservationSequences.push(event.sequence);
    }
    await take(event);
  };
  placed.session = session;
  const unfollow = await followCompletions(
    session,
    (event) => {
      if (event.type === "tool_observation") tasks.observeTool(task, event, enqueue);
    },
    Date.now,
    false,
  );

  if (historyMode !== "none") {
    mkdirSync(dirname(sourcePath), { recursive: true });
    writeFileSync(
      sourcePath,
      `${JSON.stringify({ type: "session", id: "synthetic-session", version: 1 })}\n`,
    );
    const baseline = historyMode === "unproven" ? readFileSync(sourcePath).byteLength : 0;
    const store = new SessionCompletionStore(journalPath, () => 1_000);
    completionIndex = store;
    store.activate(sourcePath, baseline);
    const generatedCount = historyMode === "maximum" ? firstCurrentSequence + 18 : 43;
    appendFileSync(
      sourcePath,
      `${sourceEntries(generatedCount)
        .slice(1)
        .map((entry) => JSON.stringify(entry))
        .join("\n")}\n`,
    );
    store.scan(sourcePath, (event) => generated.push(event));
    if (historyMode === "truncated") {
      const content = readFileSync(sourcePath);
      writeFileSync(sourcePath, content.subarray(0, Math.floor(content.length / 2)));
    }
    if (historyMode === "tampered-source") {
      const content = readFileSync(sourcePath);
      const position = content.indexOf("content-43");
      if (position < 0) throw new Error("Synthetic source record was not found");
      const fd = openSync(sourcePath, "r+");
      const replacement = Buffer.from("content-44");
      writeSync(fd, replacement, 0, replacement.length, position);
      closeSync(fd);
    }
    if (historyMode === "tampered-activation") {
      const content = readFileSync(sourcePath);
      const position = content.indexOf("synthetic-session");
      if (position < 0) throw new Error("Synthetic activation record was not found");
      const fd = openSync(sourcePath, "r+");
      const replacement = Buffer.from("synthetic-sessioN");
      writeSync(fd, replacement, 0, replacement.length, position);
      closeSync(fd);
    }
    if (historyMode === "legacy-index" || historyMode === "missing-proof") {
      store.close();
      completionIndex = undefined;
      const legacy = new Database(journalPath);
      if (historyMode === "legacy-index") legacy.prepare("DROP TABLE completion_history").run();
      else legacy.prepare("DELETE FROM completion_history WHERE stream = ?").run(stream);
      legacy.close();
    }
  }
  const recordPath = historyMode === "wrong-record" ? join(dirname(sourcePath), prior) : sourcePath;
  const held = workerFiles;
  const records = Array.from({ length: 156 }, (_, i) => {
    const seq = 148 + i;
    let event: PlacedEvent = { type: "turn_closed" };
    if (seq === 156) event = { type: "turn_started", turn: 1, orderId: "synthetic-prompt" };
    if (seq >= 157 && seq <= 175) {
      event =
        generated.length >= firstCurrentSequence + 18
          ? (generated[firstCurrentSequence - 1 + seq - 157] as ToolObservation)
          : observe(firstCurrentSequence + seq - 157);
    }
    if (seq === 303) event = { type: "turn_ended", turn: 1, outcome: "done", undelivered: [] };
    return placedEventRecordSchema.parse({ seq, at: seq, event });
  });
  held.append(task, records);
  held.writeState(task, { seq: 303, kept: 147, turn: 1, closed: false });
  const outbox = () => readFileSync(join(held.folders(task).root, "outbox.jsonl"));
  const beforeOutbox = outbox();
  const requests: number[][] = [];
  const refusals: string[] = [];
  let loseFirstAck = historyMode === "valid";
  worker = new SessionHost({
    tasks: held,
    factories: {},
    bind: noExternal,
    homeChanges: () => (historyMode === "unadvertised-home" ? [] : ["completion-history"]),
    log: (line) => refusals.push(line),
    ask: async (channel, args) => {
      if (channel !== "inf:work:events") return noExternal();
      const [request] = workRequests[channel].request.parse(args);
      requests.push(request.events.map(({ seq }) => seq));
      const answer = await receiver.answer(device, channel, request);
      if (loseFirstAck) {
        loseFirstAck = false;
        throw new Error("Synthetic acknowledgement loss after home commit");
      }
      return answer;
    },
  });
  let recordPathRefreshes = 0;
  const workerSession = fakeSession({ recordPath });
  workerSession.recordPath = (options?: { refresh?: boolean }) => {
    if (options?.refresh) recordPathRefreshes += 1;
    return recordPath;
  };
  worker["hold"](task).session = workerSession;
  const query = db.prepare(
    "SELECT sequence FROM task_repetition_cursors WHERE task_id = ? AND stream = ?",
  );
  const cursor = (file: string) =>
    (query.get(task, file) as { sequence: number } | undefined)?.sequence;
  const operation = generated.find((event) => event.fact.kind === "completed")?.fact;
  const repetition = () =>
    operation?.kind === "completed"
      ? (db
          .prepare("SELECT count FROM task_repetitions WHERE task_id = ? AND operation = ?")
          .get(task, operation.operation) as { count: number } | undefined)
      : undefined;
  const state = () => ({
    through: placed.through,
    ...ledger.place(),
    cursor: cursor(stream),
    previous: cursor(prior),
    streaming: session.isStreaming(),
    workerKept: held.state(task).kept,
    pending: held.outbox(task, 0).map(({ seq }) => seq),
    repetitionCount: repetition()?.count,
    noticeCount: notices.length,
    inboxCount: inbox.pending("firstmate").length,
  });
  try {
    receiver["device"](device).roster = {
      tasksDir: join(root, "worker", "tasks"),
      browsers: false,
      tasks: new Map([[task, idle]]),
    };
    devices["reached"].add(device);
    await run({
      state,
      notices,
      generated,
      duplicate: () => {
        for (const event of generated.slice(0, 25)) tasks.observeTool(task, event, enqueue);
      },
      requests,
      historyRequests,
      historyReplies,
      terminalHandoffs: () => terminalHandoffs,
      toolObservationHandoffs: () => toolObservationHandoffs,
      toolObservationSequences: () => [...toolObservationSequences],
      recordPathRefreshes: () => recordPathRefreshes,
      refusals,
      beforeOutbox,
      outbox,
      ready: () => receiver.ready(device, task),
      attempt: async () => {
        worker.reached();
        const heldSession = worker["held"].get(task);
        if (!heldSession) throw new Error("The synthetic worker session was not held");
        await worker["flushed"](heldSession);
        await placed.chain;
      },
    });
  } finally {
    await worker.close();
    await unfollow();
    completionIndex?.close();
    await receiver.stopCopies();
    db.close();
  }
}

it("replays only source-backed byte-zero history through TaskService before the terminal event", async () => {
  await scenario(
    false,
    "valid",
    async ({
      attempt,
      state,
      notices,
      generated,
      duplicate,
      historyRequests,
      historyReplies,
      requests,
      terminalHandoffs,
      toolObservationHandoffs,
      recordPathRefreshes,
      ready,
    }) => {
      expect(generated).toHaveLength(43);
      expect(generated.slice(0, 24).filter(({ fact }) => fact.kind === "guidance")).toHaveLength(2);
      expect(generated.slice(0, 24).filter(({ fact }) => fact.kind === "completed")).toHaveLength(
        22,
      );
      await attempt();
      const afterLostAck = state();
      expect(afterLostAck).toEqual({
        through: 303,
        kept: 303,
        ended: 303,
        cursor: 43,
        previous: 15,
        streaming: false,
        workerKept: 147,
        pending: Array.from({ length: 156 }, (_, i) => 148 + i),
        repetitionCount: 1,
        noticeCount: 1,
        inboxCount: 1,
      });
      await attempt();
      const afterRetry = state();
      expect(afterRetry).toEqual({
        through: 303,
        kept: 303,
        ended: 303,
        cursor: 43,
        previous: 15,
        streaming: false,
        workerKept: 303,
        pending: [],
        repetitionCount: 1,
        noticeCount: 1,
        inboxCount: 1,
      });
      expect(historyRequests).toEqual([25]);
      const expectedOuterSequences = Array.from({ length: 156 }, (_, index) => 148 + index);
      expect(requests).toEqual([expectedOuterSequences, expectedOuterSequences]);
      expect(requests.flat().filter((sequence) => sequence === 303)).toHaveLength(2);
      expect(terminalHandoffs()).toBe(1);
      expect(toolObservationHandoffs()).toBe(44);
      expect(recordPathRefreshes()).toBe(0);
      expect(historyReplies).toEqual([]);
      expect(notices.map(({ count }) => count)).toEqual([3]);
      expect(ready()).toBe(true);
      duplicate();
      expect(state().repetitionCount).toBe(1);
      expect(state().noticeCount).toBe(1);
      expect(state().inboxCount).toBe(1);
      proofTrace({
        stream,
        activation: { offset: 0, sequence: 0 },
        prefix: {
          first: generated[0]?.sequence,
          replayedThrough: historyRequests[0] - 1,
          joinObservation: generated[24]?.sequence,
          lastReplayed: generated[23]?.sequence,
          guidance: generated.slice(0, 24).filter(({ fact }) => fact.kind === "guidance").length,
          completions: generated.slice(0, 24).filter(({ fact }) => fact.kind === "completed")
            .length,
        },
        afterLostAck: {
          homeThrough: afterLostAck.through,
          taskEnded: afterLostAck.ended,
          cursor: afterLostAck.cursor,
          previousCursor: afterLostAck.previous,
          workerKept: afterLostAck.workerKept,
          pendingOutboxCount: afterLostAck.pending.length,
          repetitionCount: afterLostAck.repetitionCount,
          noticeCount: afterLostAck.noticeCount,
          inboxCount: afterLostAck.inboxCount,
        },
        afterRetry: {
          homeThrough: afterRetry.through,
          taskEnded: afterRetry.ended,
          cursor: afterRetry.cursor,
          previousCursor: afterRetry.previous,
          workerKept: afterRetry.workerKept,
          pendingOutboxCount: afterRetry.pending.length,
          repetitionCount: afterRetry.repetitionCount,
          noticeCount: afterRetry.noticeCount,
          inboxCount: afterRetry.inboxCount,
        },
        historyRequests,
        outerRequests: requests,
        terminalHandoffs: terminalHandoffs(),
        toolObservationHandoffs: toolObservationHandoffs(),
        recordPathRefreshes: recordPathRefreshes(),
        homeReady: ready(),
        notices: notices.map(({ count, identity }) => ({ count, identity })),
        duplicateReplay: {
          repetitionCount: state().repetitionCount,
          noticeCount: state().noticeCount,
          inboxCount: state().inboxCount,
        },
      });
    },
  );
});

it("accepts the full 64-observation prefix only after matching its next source observation", async () => {
  await scenario(
    false,
    "maximum",
    async ({
      attempt,
      state,
      generated,
      historyRequests,
      historyReplies,
      requests,
      terminalHandoffs,
      toolObservationHandoffs,
      recordPathRefreshes,
    }) => {
      expect(TOOL_OBSERVATION_HISTORY_MAX).toBe(EXPECTED_HISTORY_PREFIX_LIMIT);
      expect(generated).toHaveLength(EXPECTED_HISTORY_PREFIX_LIMIT + 19);
      await attempt();
      expect(state()).toMatchObject({
        through: 303,
        kept: 303,
        ended: 303,
        cursor: TOOL_OBSERVATION_HISTORY_MAX + 19,
        previous: 15,
        workerKept: 303,
        pending: [],
      });
      expect(historyRequests).toEqual([TOOL_OBSERVATION_HISTORY_MAX + 1]);
      expect(historyReplies).toEqual([]);
      expect(requests).toEqual([Array.from({ length: 156 }, (_, index) => 148 + index)]);
      expect(terminalHandoffs()).toBe(1);
      expect(toolObservationHandoffs()).toBe(TOOL_OBSERVATION_HISTORY_MAX + 20);
      expect(recordPathRefreshes()).toBe(0);
    },
    TOOL_OBSERVATION_HISTORY_MAX + 1,
  );
});

it("keeps a missing cursor blocked without byte-zero proof or an intact source", async () => {
  for (const mode of [
    "none",
    "old-worker",
    "unadvertised-home",
    "unproven",
    "truncated",
    "tampered-source",
    "tampered-activation",
    "legacy-index",
    "missing-proof",
    "wrong-record",
  ] as const) {
    await scenario(
      false,
      mode,
      async ({ attempt, state, historyRequests, beforeOutbox, outbox }) => {
        await attempt();
        const refused = state();
        expect(refused).toEqual({
          through: 156,
          kept: 155,
          ended: 147,
          cursor: undefined,
          previous: 15,
          streaming: true,
          workerKept: 147,
          pending: Array.from({ length: 156 }, (_, i) => 148 + i),
          repetitionCount: undefined,
          noticeCount: 0,
          inboxCount: 0,
        });
        expect(historyRequests).toEqual(mode === "old-worker" ? [] : [25]);
        const retained = outbox().equals(beforeOutbox);
        expect(retained).toBe(true);
        proofTrace({
          refusedPrefix: mode,
          homeThrough: refused.through,
          taskEnded: refused.ended,
          currentCursor: refused.cursor ?? null,
          previousCursor: refused.previous,
          workerKept: refused.workerKept,
          pendingOutboxCount: refused.pending.length,
          outboxRetained: retained,
          historyRequests,
        });
      },
    );
  }
});

it("refuses a gap beyond the retained history limit without requesting history", async () => {
  await scenario(
    false,
    "none",
    async ({ attempt, state, historyRequests, beforeOutbox, outbox }) => {
      await attempt();
      const refused = state();
      expect(refused).toMatchObject({
        through: 156,
        ended: 147,
        cursor: undefined,
        previous: 15,
        streaming: true,
        workerKept: 147,
        repetitionCount: undefined,
        noticeCount: 0,
        inboxCount: 0,
      });
      expect(historyRequests).toEqual([]);
      const retained = outbox().equals(beforeOutbox);
      expect(retained).toBe(true);
      proofTrace({
        refusedThrough: FIRST_FORBIDDEN_HISTORY_EVENT - 1,
        currentCursor: refused.cursor ?? null,
        previousCursor: refused.previous,
        workerKept: refused.workerKept,
        outboxRetained: retained,
        historyRequests,
      });
    },
    FIRST_FORBIDDEN_HISTORY_EVENT,
  );
});

it.each([
  "bad-stream",
  "bad-order",
  "duplicate-conflict",
  "incomplete",
  "unproven-response",
  "pending-mismatch",
] as const)(
  "refuses the %s malformed history without advancing either cursor or terminal completion",
  async (mode) => {
    await scenario(
      false,
      mode,
      async ({
        attempt,
        state,
        historyRequests,
        historyReplies,
        terminalHandoffs,
        toolObservationHandoffs,
        beforeOutbox,
        outbox,
      }) => {
        await attempt();
        const refused = state();
        expect(refused).toMatchObject({
          through: 156,
          kept: 155,
          ended: 147,
          cursor: undefined,
          previous: 15,
          streaming: true,
          workerKept: 147,
          repetitionCount: undefined,
          noticeCount: 0,
          inboxCount: 0,
        });
        expect(historyRequests).toEqual([25]);
        expect(historyReplies).toEqual([mode]);
        expect(terminalHandoffs()).toBe(0);
        expect(toolObservationHandoffs()).toBe(1);
        const retained = outbox().equals(beforeOutbox);
        expect(retained).toBe(true);
        proofTrace({
          refusedPrefix: mode,
          homeThrough: refused.through,
          taskEnded: refused.ended,
          currentCursor: refused.cursor ?? null,
          previousCursor: refused.previous,
          workerKept: refused.workerKept,
          outboxRetained: retained,
        });
      },
    );
  },
);

it("keeps the existing outbox and outer ledger control when the receiver already has inner 1–24", async () => {
  await scenario(
    true,
    "none",
    async ({
      attempt,
      state,
      requests,
      historyRequests,
      toolObservationSequences,
      refusals,
      ready,
    }) => {
      await attempt();
      expect(state()).toEqual({
        through: 303,
        kept: 303,
        ended: 303,
        cursor: 43,
        previous: 15,
        streaming: false,
        workerKept: 303,
        pending: [],
        repetitionCount: undefined,
        noticeCount: 0,
        inboxCount: 0,
      });
      expect(ready()).toBe(true);
      expect(requests).toHaveLength(1);
      expect(historyRequests).toEqual([]);
      expect(toolObservationSequences()).toEqual(
        Array.from({ length: 19 }, (_, index) => 25 + index),
      );
      expect(refusals).toEqual([]);
    },
  );
});
