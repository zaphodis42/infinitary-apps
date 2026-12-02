import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PHONE_PARTS } from "../scripts/phone-test-plan";

type TableRow = string[];

const ledger = readFileSync("docs/android-parity-baseline.md", "utf8");
const iosHelp = readFileSync("docs/ios.md", "utf8");
const shippingHelp = readFileSync("docs-site/src/content/docs/iphone-and-ipad.md", "utf8");

function cells(line: string): string[] {
  const text = line.trim();
  if (!text.startsWith("|") || !text.endsWith("|")) throw new Error(`Not a table row: ${line}`);
  return text
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());
}

function tableRows(
  markdown: string,
  firstHeader: string,
  secondHeader: string,
  width: number,
): TableRow[] {
  const lines = markdown.split("\n");
  const matches = lines.flatMap((line, index) => {
    if (!line.trim().startsWith("|")) return [];
    const header = cells(line);
    return header[0] === firstHeader && header[1] === secondHeader ? [index] : [];
  });
  if (matches.length !== 1)
    throw new Error(`Expected one table headed ${firstHeader} / ${secondHeader}`);
  const headerIndex = matches[0];
  if (headerIndex === undefined || !/^\|\s*---/.test(lines[headerIndex + 1] ?? "")) {
    throw new Error(`Missing table separator after ${firstHeader}`);
  }
  const result: TableRow[] = [];
  for (
    let index = headerIndex + 2;
    index < lines.length && lines[index]?.trim().startsWith("|");
    index += 1
  ) {
    const row = cells(lines[index] ?? "");
    if (row.length !== width)
      throw new Error(`Expected ${width} columns in ${firstHeader}, found ${row.length}`);
    result.push(row);
  }
  return result;
}

function codeName(cell: string): string | null {
  return /^`([^`]+)`$/.exec(cell)?.[1] ?? null;
}

function coverageErrors(expected: string[], actual: (string | null)[]): string[] {
  const errors: string[] = [];
  if (new Set(expected).size !== expected.length) errors.push("<duplicate source name>");
  if (new Set(actual).size !== actual.length) errors.push("<duplicate mapped name>");
  for (const name of expected) {
    if (actual.filter((candidate) => candidate === name).length !== 1) errors.push(name);
  }
  for (const name of actual) {
    if (name === null || !expected.includes(name)) errors.push(name ?? "<missing source name>");
  }
  return errors;
}

function targetCell(cell: string): { keys: string[]; valid: boolean } {
  const matches = [...cell.matchAll(/`([^`]+)`/g)];
  const residual = cell.replace(/`[^`]+`/g, "").replace(/[\s,]/g, "");
  const keys = matches.flatMap((match) =>
    (match[1] ?? "")
      .split(",")
      .map((key) => key.trim())
      .filter(Boolean),
  );
  return {
    keys,
    valid:
      residual === "" &&
      matches.length > 0 &&
      keys.length > 0 &&
      new Set(keys).size === keys.length,
  };
}

function mappingErrors(rows: TableRow[], capabilityKeys: Set<string>): string[] {
  return rows.flatMap((row) => {
    const label = row[0] || "<missing source label>";
    const target = targetCell(row[1] ?? "");
    return !target.valid || target.keys.some((key) => !capabilityKeys.has(key)) ? [label] : [];
  });
}

function headingNames(text: string): string[] {
  return [...text.matchAll(/^## (.+)$/gm)].map((match) => match[1] ?? "");
}

const capabilityRows = tableRows(ledger, "A0 key", "iOS capability and user outcome", 6);
const capabilityNames = capabilityRows.map((row) => codeName(row[0] ?? ""));
const capabilityKeys = new Set(capabilityNames.filter((key): key is string => key !== null));
const reverseSection =
  ledger
    .split("## Reverse coverage and canonical phone-part map")[1]
    ?.split("## Known differences and change control")[0] ?? "";
const phonePartRows = tableRows(
  reverseSection,
  "Canonical `PHONE_PARTS` ID",
  "A0 capability keys",
  3,
);
const maintainedRows = tableRows(
  reverseSection,
  "Maintained iOS source section",
  "A0 capability keys",
  2,
);
const publishedRows = tableRows(
  reverseSection,
  "Published iPhone and iPad help section",
  "A0 capability keys",
  2,
);
const groupRows = tableRows(
  reverseSection,
  "Accepted INA-7 full-parity outcome group",
  "A0 capabilities covered",
  2,
);
const platformRows = tableRows(
  reverseSection,
  "Approved-plan platform outcome",
  "A0 capability keys",
  3,
);
const allMappingRows = [
  ...phonePartRows,
  ...maintainedRows,
  ...publishedRows,
  ...groupRows,
  ...platformRows,
];
const expectedGroups = [
  "Join and stay connected",
  "See and direct work",
  "Review and approve",
  "Fit the device",
  "Hear about new work",
  "Use it outside the app",
];
const expectedPlatforms = [
  "Camera, nearby/local-network discovery, runtime permission and SSH address/fingerprint behavior",
  "System browser return, photo/file pickers, OS back, lifecycle, process death and background limits",
  "Compact, tablet, foldable/hinge, keyboard, screen reader, touch, font scaling, RTL and reduced motion",
  "Notification permission, provider delivery while backgrounded/closed, widget refresh, launcher and shortcut surfaces",
  "Minimum/current/target SDK, Play or direct distribution, signing and upgrade path",
  "All shipped language catalogs and generated theme/message parity",
];

// A0's accepted outcome requires every current iOS phone part to have an Android acceptance route.
describe("the Android parity baseline", () => {
  it("maps the canonical phone-part set exactly once to capability rows", () => {
    const phonePartNames = phonePartRows.map((row) => codeName(row[0] ?? ""));
    expect(
      coverageErrors(
        PHONE_PARTS.map((part) => part.name),
        phonePartNames,
      ),
    ).toEqual([]);
    expect(
      coverageErrors(
        capabilityNames.filter((key): key is string => key !== null),
        capabilityNames,
      ),
    ).toEqual([]);
    expect(capabilityRows.every((row) => row.every((cell) => cell.trim() !== ""))).toBe(true);
    expect(mappingErrors(phonePartRows, capabilityKeys)).toEqual([]);
    expect(phonePartRows.every((row) => (row[2] ?? "").trim() !== "")).toBe(true);
  });

  it("maps every current iOS and published-help heading to valid capability rows", () => {
    expect(
      coverageErrors(
        headingNames(iosHelp),
        maintainedRows.map((row) => row[0] ?? null),
      ),
    ).toEqual([]);
    expect(
      coverageErrors(
        headingNames(shippingHelp),
        publishedRows.map((row) => row[0] ?? null),
      ),
    ).toEqual([]);
    expect(mappingErrors(maintainedRows, capabilityKeys)).toEqual([]);
    expect(mappingErrors(publishedRows, capabilityKeys)).toEqual([]);
  });

  it("maps each accepted outcome group and Android prerequisite to valid capability rows", () => {
    expect(groupRows.map((row) => row[0])).toEqual(expectedGroups);
    expect(platformRows.map((row) => row[0])).toEqual(expectedPlatforms);
    expect(mappingErrors(groupRows, capabilityKeys)).toEqual([]);
    expect(mappingErrors(platformRows, capabilityKeys)).toEqual([]);
    expect(platformRows.every((row) => (row[2] ?? "").trim() !== "")).toBe(true);

    const referenced = new Set(allMappingRows.flatMap((row) => targetCell(row[1] ?? "").keys));
    expect([...referenced].sort()).toEqual([...capabilityKeys].sort());
  });

  it("detects a single missing phone-part row or a row without a capability target", () => {
    const expected = PHONE_PARTS.map((part) => part.name);
    const missingName = expected[0];
    const firstRow = phonePartRows[0];
    if (missingName === undefined || firstRow === undefined)
      throw new Error("The canonical part map is empty");

    const withoutPart = phonePartRows.filter((row) => codeName(row[0] ?? "") !== missingName);
    expect(
      coverageErrors(
        expected,
        withoutPart.map((row) => codeName(row[0] ?? "")),
      ),
    ).toEqual([missingName]);

    const withoutTarget = phonePartRows.map((row, index) =>
      index === 0 ? [row[0] ?? "", "", row[2] ?? ""] : row,
    );
    expect(mappingErrors(withoutTarget, capabilityKeys)).toEqual([firstRow[0] ?? ""]);
  });
});
