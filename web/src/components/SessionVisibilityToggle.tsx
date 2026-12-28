import { EyeIcon, LockIcon, PencilIcon, UsersIcon } from "lucide-react";
import { isPublicShareScope, type ShareScope } from "@/components/ShareScopeBadge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type SessionVisibilityChoice = "inherit" | "public" | "private";

interface SegmentOption {
  id: SessionVisibilityChoice;
  scope: ShareScope;
  label: string;
  tooltip: string;
}

const ACTIVE_TONE: Record<ShareScope, string> = {
  public_edit: "border-success/35 bg-success/15 text-success",
  public: "border-success/35 bg-success/15 text-success",
  public_read: "border-sky-500/35 bg-sky-500/15 text-sky-400",
  shared: "border-warning/40 bg-warning/15 text-warning",
  private: "border-border bg-muted text-foreground",
};

const SCOPE_ICON: Record<ShareScope, typeof PencilIcon> = {
  public_edit: PencilIcon,
  public: PencilIcon,
  public_read: EyeIcon,
  shared: UsersIcon,
  private: LockIcon,
};

/**
 * 1-click segmented visibility toggle rendered in the new-session composer bar.
 * Defaults to inheriting the selected project's visibility (`"inherit"`), and
 * lets the user override to `"public"` (All) or `"private"` in a single click.
 */
export function SessionVisibilityToggle({
  value,
  onChange,
  inheritedScope,
  hasProject,
  allowPublic = true,
  disabled = false,
  className,
}: {
  value: SessionVisibilityChoice;
  onChange: (next: SessionVisibilityChoice) => void;
  inheritedScope: ShareScope;
  hasProject: boolean;
  allowPublic?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const inheritedIsPublic = isPublicShareScope(inheritedScope);
  const options: SegmentOption[] = !allowPublic
    ? [
        {
          id: "inherit",
          scope: "shared",
          label: "Shared",
          tooltip: "Project default: shared with this project's members",
        },
        {
          id: "private",
          scope: "private",
          label: "Private",
          tooltip: "Override: private (only you)",
        },
      ]
    : hasProject && inheritedScope === "shared"
      ? [
          {
            id: "public",
            scope: "public_edit",
            label: "All",
            tooltip: "Override: visible & editable by everyone in workspace",
          },
          {
            id: "inherit",
            scope: "shared",
            label: "Shared",
            tooltip: "Project default: shared with this project's members",
          },
          {
            id: "private",
            scope: "private",
            label: "Private",
            tooltip: "Override: private (only you)",
          },
        ]
      : [
          {
            id: hasProject && inheritedIsPublic ? "inherit" : "public",
            scope: hasProject && inheritedIsPublic ? inheritedScope : "public_edit",
            label: "All",
            tooltip:
              hasProject && inheritedScope === "public_read"
                ? "Project default: visible (read-only) to everyone in workspace"
                : hasProject && inheritedIsPublic
                  ? "Project default: visible & editable by everyone in workspace"
                  : "Override: visible & editable by everyone in workspace",
          },
          {
            id: !hasProject || inheritedScope === "private" ? "inherit" : "private",
            scope: "private",
            label: "Private",
            tooltip:
              hasProject && inheritedScope === "private"
                ? "Project default: private (only you)"
                : hasProject
                  ? "Override: private (only you, hidden from project members)"
                  : "Default: private (only you)",
          },
        ];

  return (
    <div
      role="group"
      aria-label="Conversation visibility"
      data-testid="new-chat-visibility-toggle"
      className={cn(
        "inline-flex shrink-0 items-center gap-0.5 rounded-md border border-border/70 bg-background/60 p-0.5",
        className,
      )}
    >
      {options.map((opt) => {
        const selected = value === opt.id;
        const Icon = SCOPE_ICON[opt.scope];
        return (
          <Tooltip key={opt.label}>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-pressed={selected}
                disabled={disabled}
                data-testid={`new-chat-visibility-${opt.scope}`}
                onClick={() => onChange(opt.id)}
                className={cn(
                  "inline-flex h-5 cursor-pointer items-center gap-1 rounded-[5px] border px-1.5 text-[11px] font-medium leading-none transition-colors disabled:cursor-default disabled:opacity-50",
                  selected
                    ? ACTIVE_TONE[opt.scope]
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon aria-hidden="true" className="size-3 shrink-0" />
                <span>{opt.label}</span>
              </button>
            </TooltipTrigger>
            <TooltipContent side="top">{opt.tooltip}</TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}
