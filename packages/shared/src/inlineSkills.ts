import type { ServerProviderSkill } from "@t3tools/contracts/server";
import { SKILL_MENTION_PATTERN, SKILL_TRAILING_BOUNDARY } from "./composerInlineTokens.ts";
import { SCRIPT_PUNCTUATION } from "./markdownLinks.ts";
import {
  classifyToolActivity,
  claudeSkillInvocation,
  collectToolFilePaths,
} from "./toolActivity.ts";

export type InlineSkill = Pick<ServerProviderSkill, "name" | "displayName">;

export interface TurnUsedSkill {
  readonly name: string;
  readonly displayName: string;
  readonly path?: string | undefined;
  /** True while the skill is being loaded or the turn using it is still active. */
  readonly active: boolean;
  readonly source: "tool" | "mention";
}

const BUILTIN_SLASH_SKILL_EXCLUSIONS = new Set([
  "clear",
  "fork",
  "model",
  "plan",
  "default",
  "side",
  "btw",
  "compact",
  "wrapped",
  "secret",
]);

const SLASH_SKILL_SOURCE = String.raw`((?:^|\s|${SCRIPT_PUNCTUATION.source})[(*~"'“‘«¿¡]*)\/(?=[a-zA-Z0-9:_-]*[a-zA-Z])([a-zA-Z0-9][a-zA-Z0-9_-]*(?::[a-zA-Z0-9_-]+)*)`;
const SLASH_SKILL_MENTION_PATTERN = new RegExp(
  `${SLASH_SKILL_SOURCE}${SKILL_TRAILING_BOUNDARY}`,
  "gu",
);
// Like `$skill`, keep bare `/name` unchipped at end-of-input while typing in the composer.
const SLASH_SKILL_TOKEN_PATTERN = new RegExp(
  `${SLASH_SKILL_SOURCE}(?!(?::)?$)${SKILL_TRAILING_BOUNDARY}`,
  "gu",
);

const SKILL_MD_PATH_PATTERN = /(?:^|\/)([^/]+)\/SKILL\.md$/i;
const SKILL_MD_IN_TEXT_PATTERN = /([^\s"'`<>()[\]]+\/SKILL\.md)(?=[:#\s"'`<>()[\]]|$)/gi;
const GENERIC_SKILL_DIR_NAMES = new Set([".", "..", "skills", ".skills", "skill"]);
const EXPLICIT_SKILL_TOOL_PATTERN = /^(?:read|load|use|invoke|get)_?skill$/i;
const READ_FILE_TOOL_PATTERN = /^(?:read|read_?file|view_?file|open_?file)$/i;
const READ_ONLY_COMMAND_PREFIX = /^\s*(?:cat|head|tail|sed|less|bat|nl|awk)\b/i;
const COMMAND_MUTATION_PATTERN = /(?:>>?|\b(?:rm|mv|cp|touch|mkdir|tee|git)\b)/i;

function normalizeSkillPath(value: string): string {
  return value
    .trim()
    .replaceAll("\\", "/")
    .replace(/(?::\d+(?:-\d+)?|#L\d+(?:-L?\d+)?)$/i, "");
}

function normalizeSkillSlug(value: string): string {
  return value.trim().toLowerCase().replaceAll("_", "-");
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function extractSkillNameFromPath(filePath: string): string | null {
  const normalized = normalizeSkillPath(filePath);
  const match = SKILL_MD_PATH_PATTERN.exec(normalized);
  const rawName = match?.[1]?.trim();
  if (!rawName || GENERIC_SKILL_DIR_NAMES.has(rawName.toLowerCase())) {
    return null;
  }
  return rawName;
}

export function formatProviderSkillDisplayName(
  skill: Pick<ServerProviderSkill, "name"> & { readonly displayName?: string | null | undefined },
): string {
  return skill.displayName?.trim() || skill.name;
}

export function findMatchingSkill<Skill extends Pick<ServerProviderSkill, "name">>(
  skills: readonly Skill[],
  name: string,
): Skill | undefined {
  const exact = skills.find((candidate) => candidate.name === name);
  if (exact) return exact;
  const lowered = name.toLowerCase();
  return skills.find((candidate) => candidate.name.toLowerCase() === lowered);
}

export function findSkillByNameOrPath<
  Skill extends Pick<ServerProviderSkill, "name"> & { readonly path?: string | undefined },
>(
  skills: readonly Skill[],
  candidate: {
    readonly name?: string | null | undefined;
    readonly path?: string | null | undefined;
  },
): Skill | undefined {
  if (candidate.path) {
    const normalizedTarget = normalizeSkillPath(candidate.path);
    const byPath = skills.find(
      (skill) => skill.path && normalizeSkillPath(skill.path) === normalizedTarget,
    );
    if (byPath) return byPath;
  }
  const name = candidate.name?.trim();
  if (!name) return undefined;
  const direct = findMatchingSkill(skills, name);
  if (direct) return direct;
  const normalizedSlug = normalizeSkillSlug(name);
  return skills.find((skill) => normalizeSkillSlug(skill.name) === normalizedSlug);
}

export interface DetectedDynamicToolSkill {
  readonly name: string;
  readonly path?: string | undefined;
  readonly kind: "invocation" | "read";
}

export function extractSkillFromDynamicTool(input: {
  readonly toolName?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly input?: unknown;
}): DetectedDynamicToolSkill | null {
  const claudeSkill = claudeSkillInvocation(input.toolName, input.input);
  if (claudeSkill) {
    return { name: claudeSkill.name, kind: "invocation" };
  }

  const record = asRecord(input.input);
  if (input.toolName && EXPLICIT_SKILL_TOOL_PATTERN.test(input.toolName.trim())) {
    const rawName = record?.skill ?? record?.name ?? record?.skillName;
    if (typeof rawName === "string" && rawName.trim()) {
      return { name: rawName.trim(), kind: "invocation" };
    }
  }

  const isReadTool =
    (input.toolName !== null &&
      input.toolName !== undefined &&
      READ_FILE_TOOL_PATTERN.test(input.toolName.trim())) ||
    classifyToolActivity({
      itemType: "dynamic_tool",
      title: input.title ?? undefined,
      data: {
        ...(input.toolName ? { toolName: input.toolName } : {}),
        ...(input.input !== undefined ? { input: input.input } : {}),
      },
    }) === "read";

  if (!isReadTool) return null;

  const candidatePaths: string[] = [...collectToolFilePaths(input.input)];
  // Antigravity's read_file tool uses PascalCase `Path`.
  for (const key of ["Path", "FilePath", "AbsolutePath", "TargetFile"] as const) {
    const value = record?.[key];
    if (typeof value === "string" && value.trim()) {
      candidatePaths.push(value);
    }
  }
  if (input.title) {
    for (const match of input.title.matchAll(SKILL_MD_IN_TEXT_PATTERN)) {
      if (match[1]) candidatePaths.push(match[1]);
    }
  }

  for (const candidatePath of candidatePaths) {
    const skillName = extractSkillNameFromPath(candidatePath);
    if (skillName) {
      return { name: skillName, path: normalizeSkillPath(candidatePath), kind: "read" };
    }
  }

  return null;
}

export function extractSkillsFromReadCommand(
  command: string,
): ReadonlyArray<{ readonly name: string; readonly path: string }> {
  if (!command.includes("SKILL.md") && !command.toLowerCase().includes("skill.md")) return [];
  if (!READ_ONLY_COMMAND_PREFIX.test(command) || COMMAND_MUTATION_PATTERN.test(command)) {
    return [];
  }
  const results: Array<{ readonly name: string; readonly path: string }> = [];
  const seen = new Set<string>();
  for (const match of command.matchAll(SKILL_MD_IN_TEXT_PATTERN)) {
    const rawPath = match[1];
    if (!rawPath) continue;
    const name = extractSkillNameFromPath(rawPath);
    if (!name) continue;
    const key = normalizeSkillSlug(name);
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({ name, path: normalizeSkillPath(rawPath) });
  }
  return results;
}

export interface SlashSkillTokenMatch {
  readonly start: number;
  readonly end: number;
  readonly name: string;
  readonly source: string;
}

/**
 * Matches completed `/skill-name` tokens in composer text (waiting for trailing whitespace or
 * punctuation, excluding file paths like `/home/user` and built-in slash commands).
 */
export function matchSlashSkillTokens(
  text: string,
  hasSkill: (name: string) => boolean,
): SlashSkillTokenMatch[] {
  if (!text.includes("/")) return [];
  const matches: SlashSkillTokenMatch[] = [];
  for (const match of text.matchAll(SLASH_SKILL_TOKEN_PATTERN)) {
    const name = match[2] ?? "";
    if (!name || BUILTIN_SLASH_SKILL_EXCLUSIONS.has(name.toLowerCase())) continue;
    if (!hasSkill(name)) continue;
    const prefixLength = match[1]?.length ?? 0;
    const start = (match.index ?? 0) + prefixLength;
    const end = (match.index ?? 0) + match[0].length;
    matches.push({ start, end, name, source: text.slice(start, end) });
  }
  return matches;
}

export function* matchInlineSkills<Skill extends InlineSkill>(
  text: string,
  skills: readonly Skill[],
) {
  if (skills.length === 0) return;
  const byName = new Map<string, Skill | undefined>();
  const resolveSkill = (name: string): Skill | undefined => {
    if (!byName.has(name)) {
      byName.set(name, findMatchingSkill(skills, name));
    }
    return byName.get(name);
  };

  const results: Array<{ start: number; end: number; skill: Skill; rawText: string }> = [];

  if (/\p{Sc}/u.test(text)) {
    for (const match of text.matchAll(SKILL_MENTION_PATTERN)) {
      const name = match[2] ?? "";
      const skill = resolveSkill(name);
      if (!skill) continue;
      const start = match.index + (match[1]?.length ?? 0);
      const end = match.index + match[0].length;
      results.push({ start, end, skill, rawText: text.slice(start, end) });
    }
  }

  if (text.includes("/")) {
    for (const match of text.matchAll(SLASH_SKILL_MENTION_PATTERN)) {
      const name = match[2] ?? "";
      if (!name || BUILTIN_SLASH_SKILL_EXCLUSIONS.has(name.toLowerCase())) continue;
      const skill = resolveSkill(name);
      if (!skill) continue;
      const start = match.index + (match[1]?.length ?? 0);
      const end = match.index + match[0].length;
      results.push({ start, end, skill, rawText: text.slice(start, end) });
    }
  }

  results.sort((left, right) => left.start - right.start || right.end - left.end);
  let cursor = 0;
  for (const item of results) {
    if (item.start < cursor) continue;
    cursor = item.end;
    yield item;
  }
}
