import { GlobeIcon, LockIcon, UserPlusIcon, UsersIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type ShareScope = "public" | "shared" | "private";

const SCOPE_META: Record<
  ShareScope,
  {
    label: string;
    title: string;
    buttonTitle: string;
    className: string;
    buttonClassName: string;
    Icon: typeof GlobeIcon;
  }
> = {
  public: {
    label: "All",
    title: "Shared with everyone in workspace",
    buttonTitle: "Shared with everyone in workspace — click to manage sharing",
    className: "bg-success/12 text-success",
    buttonClassName:
      "border border-success/35 bg-success/15 text-success hover:bg-success/25 shadow-none",
    Icon: GlobeIcon,
  },
  shared: {
    label: "Shared",
    title: "Shared with specific people",
    buttonTitle: "Shared with specific people — click to manage sharing",
    className: "bg-warning/15 text-warning",
    buttonClassName:
      "border border-warning/40 bg-warning/15 text-warning hover:bg-warning/25 shadow-none",
    Icon: UsersIcon,
  },
  private: {
    label: "Private",
    title: "Private (only you)",
    buttonTitle: "Private (only you) — click to share",
    className: "bg-muted text-muted-foreground",
    buttonClassName:
      "border border-border bg-muted/70 text-foreground/85 hover:bg-muted hover:text-foreground shadow-none",
    Icon: LockIcon,
  },
};

export function shareScopeLabel(scope: ShareScope | null | undefined): string {
  return scope ? SCOPE_META[scope].label : "Share";
}

export function ShareScopeBadge({
  scope,
  size = "xs",
  className,
}: {
  scope: ShareScope | null | undefined;
  size?: "xs" | "sm";
  className?: string;
}) {
  if (!scope) return null;
  const { label, title, className: tone, Icon } = SCOPE_META[scope];
  return (
    <span
      title={title}
      aria-label={title}
      data-testid={`share-scope-${scope}`}
      className={cn(
        "inline-flex shrink-0 items-center rounded-full font-medium leading-none select-none",
        size === "xs" ? "gap-0.5 px-1.5 py-0.5 text-[10px]" : "gap-1 px-2 py-0.5 text-xs",
        tone,
        className,
      )}
    >
      <Icon aria-hidden="true" className={size === "xs" ? "size-2.5 shrink-0" : "size-3 shrink-0"} />
      <span>{label}</span>
    </span>
  );
}

export function ShareScopeButton({
  scope,
  onClick,
  disabled = false,
  title,
  "aria-label": ariaLabel,
  componentId,
  className,
}: {
  scope: ShareScope | null | undefined;
  onClick?: () => void;
  disabled?: boolean;
  title?: string;
  "aria-label": string;
  componentId?: string;
  className?: string;
}) {
  const meta = scope ? SCOPE_META[scope] : null;
  const Icon = meta ? meta.Icon : UserPlusIcon;
  const label = meta ? meta.label : "Share";
  const resolvedTitle = title ?? (meta ? meta.buttonTitle : ariaLabel);

  return (
    <Button
      type="button"
      variant="ghost"
      aria-label={ariaLabel}
      title={resolvedTitle}
      disabled={disabled}
      onClick={onClick}
      componentId={componentId}
      data-share-scope={scope ?? "unknown"}
      className={cn(
        "h-6 shrink-0 gap-1.5 rounded-[6px] px-2 text-ui font-medium",
        meta ? meta.buttonClassName : "share-button-glassy font-normal text-white",
        className,
      )}
    >
      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      <span>{label}</span>
    </Button>
  );
}
