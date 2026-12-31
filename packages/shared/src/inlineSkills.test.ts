import { describe, expect, it } from "vite-plus/test";
import {
  extractSkillFromDynamicTool,
  extractSkillNameFromPath,
  extractSkillsFromReadCommand,
  findSkillByNameOrPath,
  matchInlineSkills,
  matchSlashSkillTokens,
} from "./inlineSkills.ts";

describe("matchInlineSkills", () => {
  it("preserves offsets, skill identity, first-name precedence, and unknown tokens", () => {
    const first = { name: "design", displayName: "Design" };
    const duplicate = { name: "design", displayName: "Other design" };
    const namespaced = { name: "pdf:pdf" };
    const matches = [
      ...matchInlineSkills("Use $design then $missing and $pdf:pdf, $pdf:pdf $design", [
        first,
        duplicate,
        namespaced,
      ]),
    ];
    expect(matches).toEqual([
      { start: 4, end: 11, skill: first, rawText: "$design" },
      { start: 30, end: 38, skill: namespaced, rawText: "$pdf:pdf" },
      { start: 40, end: 48, skill: namespaced, rawText: "$pdf:pdf" },
      { start: 49, end: 56, skill: first, rawText: "$design" },
    ]);
    expect(matches[0]?.skill).toBe(first);
    expect(matches[1]?.skill).toBe(namespaced);
    expect(matches[2]?.skill).toBe(namespaced);
    expect(matches[3]?.skill).toBe(first);
  });

  it("matches slash skills, case-insensitive names, and wrapped punctuation while ignoring paths and built-ins", () => {
    const research = { name: "research", displayName: "Research" };
    const unslop = { name: "ui-unslop" };
    const clear = { name: "clear" };
    const text = "/research en /home/polaper/research/file.ts ¿$Research? ($ui-unslop) y /clear";
    const matches = [...matchInlineSkills(text, [research, unslop, clear])];
    expect(matches).toEqual([
      { start: 0, end: 9, skill: research, rawText: "/research" },
      { start: 45, end: 54, skill: research, rawText: "$Research" },
      { start: 57, end: 67, skill: unslop, rawText: "$ui-unslop" },
    ]);
  });
});

describe("matchSlashSkillTokens", () => {
  it("matches completed slash skills and leaves incomplete trailing tokens or file paths untouched", () => {
    const known = new Set(["research", "ui-unslop"]);
    const hasSkill = (name: string) => known.has(name.toLowerCase());
    expect(matchSlashSkillTokens("/research ", hasSkill)).toEqual([
      { start: 0, end: 9, name: "research", source: "/research" },
    ]);
    expect(matchSlashSkillTokens("/research", hasSkill)).toEqual([]);
    expect(matchSlashSkillTokens("open /home/research/SKILL.md now", hasSkill)).toEqual([]);
    expect(matchSlashSkillTokens("(/ui-unslop) listo", hasSkill)).toEqual([
      { start: 1, end: 11, name: "ui-unslop", source: "/ui-unslop" },
    ]);
  });
});

describe("turn skill usage detection", () => {
  it("extracts skill names from SKILL.md paths", () => {
    expect(extractSkillNameFromPath("/home/polaper/.gemini/config/skills/ui-unslop/SKILL.md")).toBe(
      "ui-unslop",
    );
    expect(extractSkillNameFromPath("C:\\Users\\me\\.agents\\skills\\research\\SKILL.md:12")).toBe(
      "research",
    );
    expect(extractSkillNameFromPath("/repo/skills/SKILL.md")).toBeNull();
    expect(extractSkillNameFromPath("/repo/README.md")).toBeNull();
  });

  it("matches skills by path, exact name, or underscore/hyphen slug", () => {
    const skills = [
      { name: "antigravity-guide", path: "/builtin/skills/antigravity_guide/SKILL.md" },
      { name: "ui-unslop", path: "/home/me/.gemini/config/skills/ui-unslop/SKILL.md" },
    ];
    expect(
      findSkillByNameOrPath(skills, {
        name: "antigravity_guide",
        path: "/builtin/skills/antigravity_guide/SKILL.md",
      }),
    ).toBe(skills[0]);
    expect(findSkillByNameOrPath(skills, { name: "antigravity_guide" })).toBe(skills[0]);
    expect(findSkillByNameOrPath(skills, { name: "UI-UNSLOP" })).toBe(skills[1]);
  });

  it("detects Claude Skill invocations and Antigravity Read SKILL.md calls", () => {
    expect(
      extractSkillFromDynamicTool({
        toolName: "Skill",
        input: { skill: "research", args: "latest benchmarks" },
      }),
    ).toEqual({ name: "research", kind: "invocation" });

    expect(
      extractSkillFromDynamicTool({
        toolName: "Read",
        title: "Read /home/polaper/.gemini/config/skills/ui-unslop/SKILL.md",
        input: { Path: "/home/polaper/.gemini/config/skills/ui-unslop/SKILL.md" },
      }),
    ).toEqual({
      name: "ui-unslop",
      path: "/home/polaper/.gemini/config/skills/ui-unslop/SKILL.md",
      kind: "read",
    });

    expect(
      extractSkillFromDynamicTool({
        toolName: "Write",
        input: { Path: "/home/polaper/.gemini/config/skills/ui-unslop/SKILL.md" },
      }),
    ).toBeNull();
  });

  it("detects read-only shell commands reading SKILL.md and ignores mutations", () => {
    expect(
      extractSkillsFromReadCommand("cat /home/polaper/.gemini/config/skills/research/SKILL.md"),
    ).toEqual([
      { name: "research", path: "/home/polaper/.gemini/config/skills/research/SKILL.md" },
    ]);
    expect(
      extractSkillsFromReadCommand("rm /home/polaper/.gemini/config/skills/research/SKILL.md"),
    ).toEqual([]);
  });
});
