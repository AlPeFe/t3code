import type { ProjectIconOverride } from "@t3tools/contracts/project";
import { T } from "gt-react";
import { useState } from "react";

import { ProjectIconGlyph } from "./ProjectFavicon";
import {
  initialProjectIconDraft,
  ProjectIconPicker,
  projectIconFromDraft,
} from "./settings/ProjectIconPickerDialog";
import { Button } from "./ui/button";
import { Label } from "./ui/label";

/** Compact inline wrapper around `ProjectIconPicker` for group icons and thread tag icons. */
export default function ThreadGroupInlineIconPicker(props: {
  readonly fallbackName: string;
  readonly icon: ProjectIconOverride | null | undefined;
  readonly onIconChange: (icon: ProjectIconOverride | null | undefined) => void;
  readonly label: string;
}) {
  const [draft, setDraft] = useState(() =>
    initialProjectIconDraft(props.icon, props.fallbackName || "tag"),
  );
  return (
    <div className="rounded-lg border border-border/70 bg-muted/20 p-3">
      <ProjectIconPicker
        draft={draft}
        savedIcon={props.icon?.kind === "lucide" ? props.icon.name : null}
        onDraftChange={(next) => {
          setDraft(next);
          props.onIconChange(projectIconFromDraft(next));
        }}
        preview={
          <div className="flex h-6 items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              {props.icon ? (
                <ProjectIconGlyph icon={props.icon} className="size-4 shrink-0" />
              ) : null}
              <Label render={<div />} className="truncate">
                {props.label}
              </Label>
            </div>
            {props.icon !== undefined ? (
              <Button
                type="button"
                size="xs"
                variant="ghost-destructive"
                onClick={() => props.onIconChange(undefined)}
              >
                <T>Remove icon</T>
              </Button>
            ) : null}
          </div>
        }
      />
    </div>
  );
}
