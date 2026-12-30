import type {
  ThreadProjectDisplay,
  ThreadProjectDisplayItem,
} from "@t3tools/client-runtime/state/session-project-display";
import { T, useGT, Var } from "gt-react";
import { ExternalLinkIcon, FolderGit2Icon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { GitHubIcon } from "./Icons";
import { MiddleTruncate } from "./ui/middle-truncate";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

const PREVIEW_POPUP_CLASS_NAME = "max-w-80 text-left whitespace-normal";

function isSafeHttpUrl(url: string | undefined): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function ProjectProviderGlyph(props: {
  readonly item: Pick<ThreadProjectDisplayItem, "isGitHub">;
  readonly className?: string | undefined;
}) {
  return props.item.isGitHub ? (
    <GitHubIcon aria-hidden className={cn("size-3 shrink-0", props.className)} />
  ) : (
    <FolderGit2Icon aria-hidden className={cn("size-3 shrink-0", props.className)} />
  );
}

function ProjectIdentityPreview(props: {
  readonly display: Extract<ThreadProjectDisplay, { readonly kind: "project" }>;
}) {
  const gt = useGT();
  const count = props.display.allProjects.length;
  const hasMultiple = count > 1;
  return (
    <div className="flex min-w-52 max-w-76 flex-col gap-2 px-1 py-1.5">
      <div className="flex items-center justify-between gap-2 text-2xs font-medium text-muted-foreground">
        <span>
          {hasMultiple ? (
            <T>
              Session projects (<Var>{count}</Var>)
            </T>
          ) : props.display.primary.isAutoDetected ? (
            <T>Detected repository</T>
          ) : (
            <T>Repository</T>
          )}
        </span>
      </div>
      <div className="flex flex-col gap-1.5">
        {props.display.allProjects.map((item) => {
          const safeUrl = isSafeHttpUrl(item.url) ? item.url : undefined;
          return (
            <div
              key={`${item.key}:${item.path ?? ""}`}
              className="flex min-w-0 items-start gap-2 rounded-md px-1 py-0.5"
            >
              <ProjectProviderGlyph item={item} className="mt-0.5 size-3.5 text-muted-foreground" />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span
                    className="min-w-0 truncate text-xs font-medium text-foreground"
                    dir={textDirection(item.name)}
                  >
                    {item.name}
                  </span>
                  {item.isPrimary && hasMultiple ? (
                    <span className="inline-flex shrink-0 items-center rounded bg-muted px-1 py-px text-3xs font-medium leading-none text-foreground/80">
                      <T>Primary</T>
                    </span>
                  ) : null}
                  {item.isAutoDetected ? (
                    <span className="inline-flex shrink-0 items-center rounded border border-border/70 px-1 py-px text-3xs font-normal leading-none text-muted-foreground">
                      <T>Auto</T>
                    </span>
                  ) : null}
                </div>
                {item.fullName ? (
                  safeUrl ? (
                    <a
                      href={safeUrl}
                      target="_blank"
                      rel="noreferrer noopener"
                      aria-label={gt`Open ${{ repository: item.fullName }} on GitHub`}
                      onClick={(event) => event.stopPropagation()}
                      className="inline-flex min-w-0 max-w-full items-center gap-1 font-mono text-2xs text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline"
                      dir="ltr"
                    >
                      <span className="min-w-0 truncate">{item.fullName}</span>
                      <ExternalLinkIcon aria-hidden className="size-2.5 shrink-0" />
                    </a>
                  ) : (
                    <span
                      className="min-w-0 truncate font-mono text-2xs text-muted-foreground"
                      dir="ltr"
                    >
                      {item.fullName}
                    </span>
                  )
                ) : null}
                {item.path ? (
                  <span
                    className="min-w-0 truncate font-mono text-3xs text-muted-foreground/75"
                    dir="ltr"
                  >
                    {item.path}
                  </span>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ProjectIdentityCountPill(props: {
  readonly display: Extract<ThreadProjectDisplay, { readonly kind: "project" }>;
  readonly side?: "top" | "bottom" | "left" | "right" | undefined;
  readonly interactivePreview?: boolean | undefined;
  readonly focusable?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const extraCount = props.display.extraProjects.length;
  if (extraCount === 0) return null;

  const pill = (
    <span
      tabIndex={props.interactivePreview === false || props.focusable === false ? undefined : 0}
      aria-label={gt`${{ count: extraCount }} more projects`}
      data-slot="project-identity-extra-count"
      className={cn(
        "inline-flex shrink-0 items-center rounded bg-muted/80 px-1 py-px text-3xs font-medium leading-none text-muted-foreground ring-1 ring-inset ring-border/70 tabular-nums transition-colors hover:text-foreground",
        props.className,
      )}
    >
      +{extraCount}
    </span>
  );

  if (props.interactivePreview === false) return pill;

  return (
    <SharedTooltipTrigger
      render={pill}
      label={<ProjectIdentityPreview display={props.display} />}
      side={props.side ?? "bottom"}
      align="start"
      sideOffset={6}
      variant="glass"
      className={PREVIEW_POPUP_CLASS_NAME}
      selectable
    />
  );
}

export function ProjectIdentityBadge(props: {
  readonly display: ThreadProjectDisplay;
  readonly variant?: "header" | "sidebar" | undefined;
  readonly leadingIcon?: ReactNode | undefined;
  readonly interactivePreview?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const variant = props.variant ?? "sidebar";
  const interactive = props.interactivePreview ?? true;
  const previewSide = variant === "header" ? "bottom" : "right";

  if (props.display.kind === "none") return null;

  if (props.display.kind === "micro-summary") {
    const pill = (
      <span
        data-slot="project-identity-micro-summary"
        dir={textDirection(props.display.summary)}
        className={cn(
          "inline-flex min-w-0 max-w-full items-center rounded-full border border-border/60 bg-muted/50 px-1.5 py-px font-normal text-muted-foreground",
          variant === "header" ? "max-w-44 text-xs leading-tight" : "text-2xs leading-tight",
          props.className,
        )}
      >
        <span className="min-w-0 truncate">{props.display.summary}</span>
      </span>
    );

    if (!interactive) return pill;

    return (
      <SharedTooltipTrigger
        render={pill}
        label={
          <>
            <T>Topic summary for a thread without a linked project</T>
          </>
        }
        side={previewSide}
        align="start"
      />
    );
  }

  const { primary, extraProjects } = props.display;
  const showRepoGlyph =
    props.leadingIcon === undefined && (primary.isGitHub || primary.isAutoDetected);
  const shouldShowPreview =
    interactive && (extraProjects.length > 0 || primary.isAutoDetected || primary.isGitHub);

  const badge = (
    <span
      data-slot="project-identity-badge"
      className={cn(
        "inline-flex min-w-0 max-w-full items-center gap-1",
        variant === "sidebar" && "font-normal text-secondary-label text-xs",
        props.className,
      )}
    >
      {props.leadingIcon ??
        (showRepoGlyph ? (
          <ProjectProviderGlyph
            item={primary}
            className={cn(
              variant === "header" ? "size-3.5 text-muted-foreground" : "size-3 text-icon-muted",
            )}
          />
        ) : null)}
      {variant === "header" ? (
        <MiddleTruncate
          data-slot="workspace-breadcrumb-text"
          value={primary.name}
          showTitle={false}
          variant="cap-aligned"
        />
      ) : (
        <span className="min-w-0 truncate" dir={textDirection(primary.name)}>
          {primary.name}
        </span>
      )}
      {extraProjects.length > 0 ? (
        <span
          aria-label={gt`${{ count: extraProjects.length }} more projects`}
          data-slot="project-identity-extra-count"
          className="inline-flex shrink-0 items-center rounded bg-muted/80 px-1 py-px text-3xs font-medium leading-none text-muted-foreground ring-1 ring-inset ring-border/70 tabular-nums"
        >
          +{extraProjects.length}
        </span>
      ) : null}
    </span>
  );

  if (!shouldShowPreview) return badge;

  return (
    <SharedTooltipTrigger
      render={badge}
      label={<ProjectIdentityPreview display={props.display} />}
      side={previewSide}
      align="start"
      sideOffset={6}
      variant="glass"
      className={PREVIEW_POPUP_CLASS_NAME}
      selectable
    />
  );
}
