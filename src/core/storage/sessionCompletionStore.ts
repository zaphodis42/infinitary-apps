import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import {
  TOOL_OBSERVATION_HISTORY_REPLY_MAX,
  type ToolObservation,
  type ToolObservationHistory,
  toolObservationHistorySchema,
} from "@shared/toolCompletion";
import Database from "better-sqlite3";
import { completionDigest } from "../session/completionFingerprint";
import {
  bareToolName,
  CLIENT_INTERRUPT_NOTICE,
  CLIENT_NOTICE,
  readSessionDelta,
  type SessionDeltaTail,
  sessionCompleteOffset,
} from "./sessionReader";

/**
 * Work-side session record adjunct. The transcript remains the source; this
 * derived, disposable index owns its byte checkpoint, in-flight pair digests,
 * unacknowledged compact facts and a digest bound to the byte-zero session
 * identity and completion facts. No old transcript or image is retained.
 */
const HISTORY_SOURCE_BYTES_MAX = 16 * 1024 * 1024;
const HISTORY_OBSERVATIONS_MAX = 4_096;

type HistoryCheckpoint = {
  activation_offset: number;
  activation_digest: string | null;
  sequence: number;
  digest: string;
};
type SourceCursor = { path: string; inode: number; offset: number; sequence: number };

// i18n-exempt: SQL statements are internal storage syntax, not words shown to people.
const COMPLETION_HISTORY_SQL = {
  hasCursor: "SELECT 1 FROM cursors WHERE stream = ?",
  insert: "INSERT INTO completion_history VALUES (?, ?, NULL, 0, ?)",
  cursor: "SELECT path, inode, offset, sequence FROM cursors WHERE stream = ?",
  checkpoint:
    "SELECT activation_offset, activation_digest, sequence, digest FROM completion_history WHERE stream = ?",
  replayCursor: "SELECT offset, sequence FROM cursors WHERE stream = ?",
  scanCursor: "SELECT offset, inode, sequence FROM cursors WHERE stream = ?",
  delete: "DELETE FROM completion_history WHERE stream = ?",
  activation: "UPDATE completion_history SET activation_digest = ?, digest = ? WHERE stream = ?",
  advance: "UPDATE completion_history SET sequence = ?, digest = ? WHERE stream = ?",
} as const;

export class SessionCompletionStore {
  private readonly db: Database.Database;
  private tail: { path: string; state: SessionDeltaTail } | undefined;
  readonly work = { lines: 0, sourceBytes: 0, fingerprintBytes: 0, completions: 0 };

  constructor(
    path: string,
    private readonly now: () => number = Date.now,
  ) {
    this.db = new Database(path);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cursors (
        stream TEXT PRIMARY KEY, path TEXT NOT NULL, inode REAL NOT NULL, offset INTEGER NOT NULL, sequence INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pairs (
        stream TEXT NOT NULL, call_id TEXT NOT NULL, tool TEXT NOT NULL, operation TEXT NOT NULL,
        PRIMARY KEY (stream, call_id)
      );
      CREATE TABLE IF NOT EXISTS outbox (
        stream TEXT NOT NULL, sequence INTEGER NOT NULL, fact TEXT NOT NULL,
        PRIMARY KEY (stream, sequence)
      );
      CREATE TABLE IF NOT EXISTS completion_history (
        stream TEXT PRIMARY KEY, activation_offset INTEGER NOT NULL, activation_digest TEXT,
        sequence INTEGER NOT NULL, digest TEXT NOT NULL
      );
    `);
  }

  /** First activation observes fresh work, rather than replaying the old conversation. */
  activate(path: string, baseline?: number): void {
    const stream = basename(path);
    const firstActivation = !this.db.prepare("SELECT 1 FROM cursors LIMIT 1").get();
    const inode = existsSync(path) ? statSync(path).ino : 0;
    const existing = this.db.prepare(COMPLETION_HISTORY_SQL.hasCursor).get(stream);
    if (!existing) {
      const offset = firstActivation ? (baseline ?? sessionCompleteOffset(path)) : 0;
      this.db.transaction(() => {
        this.db
          .prepare("INSERT INTO cursors VALUES (?, ?, ?, ?, 0)")
          .run(stream, path, inode, offset);
        this.db
          .prepare(COMPLETION_HISTORY_SQL.insert)
          .run(stream, offset, historySeed(stream, offset, ""));
      })();
    }
    // A task-folder move changes its path, not its durable conversation.
    // Rebind the location without treating its recorded calls as new work.
    this.db
      .prepare("UPDATE cursors SET path = ?, inode = ? WHERE stream = ? AND path <> ?")
      .run(path, inode, stream, path);
  }

  /** A gap is recoverable only from the same source activated at byte zero. */
  static readHistory(
    journalPath: string,
    sourcePath: string,
    through: number,
  ): ToolObservationHistory | undefined {
    if (
      !Number.isSafeInteger(through) ||
      through < 1 ||
      through > TOOL_OBSERVATION_HISTORY_REPLY_MAX ||
      !existsSync(sourcePath)
    )
      return undefined;
    let sourceDb: Database.Database | undefined;
    let replay: SessionCompletionStore | undefined;
    try {
      sourceDb = new Database(journalPath, { readonly: true, fileMustExist: true });
      const stream = basename(sourcePath);
      const cursor = sourceDb.prepare(COMPLETION_HISTORY_SQL.cursor).get(stream) as
        | SourceCursor
        | undefined;
      const proof = sourceDb.prepare(COMPLETION_HISTORY_SQL.checkpoint).get(stream) as
        | HistoryCheckpoint
        | undefined;
      if (
        !cursor ||
        !proof ||
        cursor.path !== sourcePath ||
        proof.activation_offset !== 0 ||
        proof.activation_digest === null ||
        proof.sequence !== cursor.sequence ||
        proof.sequence < through ||
        proof.sequence > HISTORY_OBSERVATIONS_MAX ||
        cursor.offset <= 0 ||
        cursor.offset > HISTORY_SOURCE_BYTES_MAX
      )
        return undefined;
      const source = statSync(sourcePath);
      if (source.ino !== cursor.inode || source.size < cursor.offset) return undefined;
      replay = new SessionCompletionStore(":memory:", () => 0);
      replay.activate(sourcePath, 0);
      const observations: ToolObservation[] = [];
      replay.scan(sourcePath, (event) => observations.push(event), cursor.offset);
      const rebuilt = replay.history(stream);
      const rebuiltCursor = replay.db.prepare(COMPLETION_HISTORY_SQL.replayCursor).get(stream) as
        | { offset: number; sequence: number }
        | undefined;
      if (
        replay.retainedSourceBytes !== 0 ||
        rebuiltCursor?.offset !== cursor.offset ||
        observations.length !== cursor.sequence ||
        rebuilt?.activation_digest !== proof.activation_digest ||
        rebuilt?.sequence !== proof.sequence ||
        rebuilt?.digest !== proof.digest
      )
        return undefined;
      return toolObservationHistorySchema.parse({
        stream,
        activatedAt: { offset: proof.activation_offset, sequence: 0 },
        through,
        observations: observations.slice(0, through),
      });
    } catch {
      return undefined;
    } finally {
      replay?.close();
      sourceDb?.close();
    }
  }

  /** Recover streams in their durable activation order, one checkpoint at a time. */
  recover(deliver: (fact: ToolObservation) => void, directory?: string): void {
    let after = 0;
    for (;;) {
      const row = this.db
        .prepare(
          "SELECT rowid AS id, stream, path FROM cursors WHERE rowid > ? ORDER BY rowid LIMIT 1",
        )
        .get(after) as { id: number; stream: string; path: string } | undefined;
      if (!row) return;
      this.scan(directory ? join(directory, row.stream) : row.path, deliver);
      after = row.id;
    }
  }

  /** Delivery acknowledges only after its downstream owner has kept the fact. */
  drain(path: string, deliver: (fact: ToolObservation) => void): void {
    const stream = basename(path);
    for (;;) {
      const row = this.db
        .prepare("SELECT sequence, fact FROM outbox WHERE stream = ? ORDER BY sequence LIMIT 1")
        .get(stream) as { sequence: number; fact: string } | undefined;
      if (!row) return;
      deliver(JSON.parse(row.fact) as ToolObservation);
      this.db
        .prepare("DELETE FROM outbox WHERE stream = ? AND sequence = ?")
        .run(stream, row.sequence);
    }
  }

  scan(path: string, deliver: (fact: ToolObservation) => void, endOffset?: number): void {
    this.activate(path);
    this.drain(path, deliver);
    const stream = basename(path);
    const cursor = this.db.prepare(COMPLETION_HISTORY_SQL.scanCursor).get(stream) as {
      offset: number;
      inode: number;
      sequence: number;
    };
    let history = this.history(stream);
    if (history && history.sequence !== cursor.sequence) {
      this.db.prepare(COMPLETION_HISTORY_SQL.delete).run(stream);
      history = undefined;
    }
    if (existsSync(path)) {
      const source = statSync(path);
      if ((cursor.inode !== 0 && cursor.inode !== source.ino) || source.size < cursor.offset) {
        // The existing deletion/scrubbing owner may replace a transcript.
        // Its new byte layout is not an append, so observe only later work;
        // preserve delivered counts and pending compact facts, never replay it.
        this.db.transaction(() => {
          cursor.offset = sessionCompleteOffset(path);
          this.db
            .prepare("UPDATE cursors SET offset = ?, inode = ? WHERE stream = ?")
            .run(cursor.offset, source.ino, stream);
          this.db.prepare("DELETE FROM pairs WHERE stream = ?").run(stream);
          this.db.prepare(COMPLETION_HISTORY_SQL.delete).run(stream);
        })();
        history = undefined;
        this.tail = undefined;
      } else if (cursor.inode === 0) {
        this.db.prepare("UPDATE cursors SET inode = ? WHERE stream = ?").run(source.ino, stream);
      }
    }
    if (this.tail?.path !== path || this.tail.state.offset < cursor.offset)
      this.tail = { path, state: { offset: cursor.offset, pieces: [] } };
    const activatedAtByteZero = history?.activation_offset === 0 && cursor.offset === 0;
    const work = readSessionDelta(
      path,
      cursor.offset,
      (entry, end) => {
        this.db.transaction(() => {
          const current = this.db.prepare(COMPLETION_HISTORY_SQL.replayCursor).get(stream) as {
            offset: number;
            sequence: number;
          };
          if (end <= current.offset) return;
          if (history?.activation_digest === null) {
            if (
              !activatedAtByteZero ||
              entry.type !== "session" ||
              typeof entry.id !== "string" ||
              entry.id.length === 0
            ) {
              this.db.prepare(COMPLETION_HISTORY_SQL.delete).run(stream);
              history = undefined;
            } else {
              const activation = activationDigest(entry);
              history = {
                ...history,
                activation_digest: activation,
                digest: historySeed(stream, 0, activation),
              };
              this.db
                .prepare(COMPLETION_HISTORY_SQL.activation)
                .run(activation, history.digest, stream);
            }
          }
          let sequence = current.sequence;
          const source = `${stream}:${typeof entry.id === "string" ? entry.id : typeof entry.uuid === "string" ? entry.uuid : end}`;
          const timestamp = entry.timestamp;
          const at =
            typeof timestamp === "number"
              ? timestamp
              : typeof timestamp === "string"
                ? Date.parse(timestamp)
                : this.now();
          const emit = (fact: ToolObservation["fact"]) => {
            sequence += 1;
            const observation: ToolObservation = {
              type: "tool_observation",
              stream,
              sequence,
              source,
              at: Number.isFinite(at) ? at : this.now(),
              fact,
            };
            this.db
              .prepare("INSERT INTO outbox VALUES (?, ?, ?)")
              .run(stream, sequence, JSON.stringify(observation));
            if (history) {
              if (history.sequence + 1 !== sequence) {
                this.db.prepare(COMPLETION_HISTORY_SQL.delete).run(stream);
                history = undefined;
              } else {
                history = {
                  ...history,
                  sequence,
                  digest: historyNext(history.digest, observation),
                };
                this.db
                  .prepare(COMPLETION_HISTORY_SQL.advance)
                  .run(history.sequence, history.digest, stream);
              }
            }
          };
          this.readEntry(stream, entry, emit);
          this.db
            .prepare("UPDATE cursors SET offset = ?, sequence = ? WHERE stream = ?")
            .run(end, sequence, stream);
        })();
        this.drain(path, deliver);
      },
      this.tail.state,
      endOffset,
    );
    this.work.lines += work.lines;
    this.work.sourceBytes += work.bytes;
  }

  private history(stream: string): HistoryCheckpoint | undefined {
    return this.db.prepare(COMPLETION_HISTORY_SQL.checkpoint).get(stream) as
      | HistoryCheckpoint
      | undefined;
  }

  private readEntry(
    stream: string,
    entry: Record<string, unknown>,
    emit: (fact: ToolObservation["fact"]) => void,
  ): void {
    const message = record(entry.message);
    if (entry.isSidechain === true) return;
    const attachment = record(entry.attachment);
    if (attachment?.type === "queued_command" && attachment.commandMode !== CLIENT_NOTICE)
      emit({ kind: "guidance" });
    if (!message) return;
    if (entry.isCompactSummary === true) return;
    const role = message.role;
    const content = message.content;
    const blocks = Array.isArray(content)
      ? content.map(record).filter((block) => block !== undefined)
      : [];
    if (role === "assistant") {
      for (const block of blocks) {
        const pi = block.type === "toolCall";
        if (!pi && block.type !== "tool_use") continue;
        const callId = block.id;
        if (typeof callId !== "string" || typeof block.name !== "string") continue;
        if (
          this.db
            .prepare("SELECT 1 FROM pairs WHERE stream = ? AND call_id = ?")
            .get(stream, callId)
        )
          continue;
        const tool = bareToolName(block.name);
        const operation = completionDigest([tool, pi ? block.arguments : block.input], (count) => {
          this.work.fingerprintBytes += count;
        });
        this.db
          .prepare("INSERT INTO pairs VALUES (?, ?, ?, ?)")
          .run(stream, callId, tool, operation);
      }
    }
    const complete = (callId: unknown, content: unknown, isError: boolean) => {
      if (typeof callId !== "string" || content === undefined) return;
      const pair = this.db
        .prepare("SELECT tool, operation FROM pairs WHERE stream = ? AND call_id = ?")
        .get(stream, callId) as { tool: string; operation: string } | undefined;
      // No complete observed pair means no positive evidence (including an
      // operation already consumed, or one begun before first activation).
      if (!pair) return;
      const result = completionDigest([content, isError], (count) => {
        this.work.fingerprintBytes += count;
      });
      emit({
        kind: "completed",
        callId,
        toolName: pair.tool,
        operation: pair.operation,
        result,
        failed: isError,
      });
      this.work.completions += 1;
      this.db.prepare("DELETE FROM pairs WHERE stream = ? AND call_id = ?").run(stream, callId);
    };
    if (role === "toolResult") complete(message.toolCallId, content, message.isError === true);
    if (role === "user") {
      for (const block of blocks) {
        if (block.type === "tool_result")
          complete(block.tool_use_id, block.content, block.is_error === true);
      }
      const hasResults = blocks.some((block) => block.type === "tool_result");
      if (
        !hasResults &&
        entry.isMeta !== true &&
        !(typeof content === "string" && CLIENT_INTERRUPT_NOTICE.test(content)) &&
        (typeof content === "string" || blocks.some((block) => block.type === "text"))
      ) {
        emit({ kind: "guidance" });
      }
    }
  }

  get retainedSourceBytes(): number {
    return this.tail?.state.pieces.reduce((bytes, piece) => bytes + piece.length, 0) ?? 0;
  }

  close(): void {
    this.db.close();
  }
}

function activationDigest(entry: Record<string, unknown>): string {
  return createHash("sha256")
    .update(JSON.stringify([entry.type, entry.id, entry.version]))
    .digest("hex");
}

function historySeed(stream: string, activationOffset: number, activation: string): string {
  return createHash("sha256")
    .update(JSON.stringify([stream, activationOffset, activation]))
    .digest("hex");
}

function historyNext(previous: string, observation: ToolObservation): string {
  return createHash("sha256")
    .update(previous)
    .update("\n")
    .update(JSON.stringify(observation))
    .digest("hex");
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
