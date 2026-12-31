import {
  findSkillByNameOrPath,
  formatProviderSkillDisplayName,
  type TurnUsedSkill,
} from "@t3tools/shared/inlineSkills";
import { T, useGT } from "gt-react";
import { use } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Popover, PopoverClose, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SkillChipIcon, skillInstructionsOpener, skillPopoverDescription } from "./SkillInlineText";
import { TimelineRowCtx } from "./timelineRowContext";

const MAX_INLINE_TURN_SKILLS = 3;

function TurnSkillPill(props: { readonly skill: TurnUsedSkill; readonly live: boolean }) {
  const gt = useGT();
  const { skills, threadRef } = use(TimelineRowCtx);
  const matched = findSkillByNameOrPath(skills, props.skill);
  const label = matched ? formatProviderSkillDisplayName(matched) : props.skill.displayName;
  const description = matched ? skillPopoverDescription(matched) : null;
  const effectivePath = matched?.path ?? props.skill.path;
  const onViewInstructions = skillInstructionsOpener(
    threadRef,
    effectivePath ? { path: effectivePath } : undefined,
  );

  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            data-turn-skill-pill={props.skill.name}
            data-turn-skill-live={props.live ? "true" : "false"}
            aria-label={props.live ? gt`Using skill ${{ label }}` : gt`Skill used: ${{ label }}`}
            className={cn(
              "inline-flex max-w-44 cursor-pointer items-center rounded-full border text-xs font-medium leading-tight text-(--context-chip-skill) transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 [&_svg]:size-3 [&_svg]:shrink-0",
              props.live
                ? "gap-1.5 border-border/70 bg-muted/60 px-2 py-0.5 hover:bg-muted"
                : "gap-1 border-border/60 bg-muted/40 px-1.5 py-0.5 hover:bg-muted/80",
            )}
          />
        }
      >
        {props.live ? (
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full bg-current animate-pulse motion-reduce:animate-none"
          />
        ) : null}
        <SkillChipIcon />
        <span className="min-w-0 truncate">{label}</span>
      </PopoverTrigger>
      <PopoverPopup side="bottom" align="start" width="sm" padding="compact">
        <PopoverTitle className="sr-only">{label}</PopoverTitle>
        <div className="space-y-2.5 p-2 text-sm">
          <div className="flex items-center justify-between gap-2">
            <p className="min-w-0 truncate font-medium text-foreground">{label}</p>
            {props.live ? (
              <span className="shrink-0 text-xs text-muted-foreground">
                <T>Active</T>
              </span>
            ) : null}
          </div>
          <p className="text-muted-foreground">
            {description || gt`No description is available for this skill.`}
          </p>
          {onViewInstructions ? (
            <PopoverClose
              render={<Button variant="outline" size="sm" />}
              onClick={onViewInstructions}
            >
              <T>View instructions</T>
            </PopoverClose>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function TurnSkillsStrip(props: {
  readonly skills: ReadonlyArray<TurnUsedSkill> | undefined;
  readonly live?: boolean;
}) {
  const gt = useGT();
  const { skills: knownSkills, threadRef } = use(TimelineRowCtx);
  const usedSkills = props.skills;
  if (!usedSkills || usedSkills.length === 0) return null;

  const live = props.live === true;
  const visibleSkills = usedSkills.slice(0, MAX_INLINE_TURN_SKILLS);
  const overflowSkills = usedSkills.slice(MAX_INLINE_TURN_SKILLS);

  return (
    <div
      data-turn-skills-strip={live ? "live" : "settled"}
      role="group"
      aria-label={live ? gt`Active skills` : gt`Skills used`}
      className="flex min-w-0 flex-wrap items-center gap-1"
    >
      {visibleSkills.map((skill) => (
        <TurnSkillPill key={skill.name} skill={skill} live={live} />
      ))}
      {overflowSkills.length > 0 ? (
        <Popover>
          <PopoverTrigger
            render={
              <button
                type="button"
                aria-label={gt`${{ count: overflowSkills.length }} more skills`}
                className="inline-flex cursor-pointer items-center rounded-full border border-border/60 bg-muted/40 px-1.5 py-0.5 text-xs font-medium leading-tight text-muted-foreground tabular-nums transition-colors hover:bg-muted/80 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
              />
            }
          >
            +{overflowSkills.length}
          </PopoverTrigger>
          <PopoverPopup side="bottom" align="start" width="sm" padding="compact">
            <PopoverTitle className="sr-only">{gt`Skills used`}</PopoverTitle>
            <div className="space-y-2 p-2 text-sm">
              <p className="text-xs font-medium text-muted-foreground">
                {live ? <T>Active skills</T> : <T>Skills used</T>}
              </p>
              <div className="flex flex-col gap-1.5">
                {overflowSkills.map((skill) => {
                  const matched = findSkillByNameOrPath(knownSkills, skill);
                  const label = matched
                    ? formatProviderSkillDisplayName(matched)
                    : skill.displayName;
                  const description = matched ? skillPopoverDescription(matched) : null;
                  const effectivePath = matched?.path ?? skill.path;
                  const opener = skillInstructionsOpener(
                    threadRef,
                    effectivePath ? { path: effectivePath } : undefined,
                  );
                  return (
                    <div key={skill.name} className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1 font-medium text-(--context-chip-skill) [&_svg]:size-3 [&_svg]:shrink-0">
                          <SkillChipIcon />
                          <span className="truncate">{label}</span>
                        </div>
                        {description ? (
                          <p className="line-clamp-2 text-xs text-muted-foreground">
                            {description}
                          </p>
                        ) : null}
                      </div>
                      {opener ? (
                        <PopoverClose
                          render={<Button variant="ghost" size="xs" />}
                          onClick={opener}
                        >
                          <T>Open</T>
                        </PopoverClose>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          </PopoverPopup>
        </Popover>
      ) : null}
    </div>
  );
}
