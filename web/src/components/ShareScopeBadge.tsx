import { GlobeIcon, LockIcon, UsersIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export type ShareScope = "public" | "shared" | "private";

const SCOPE_META: Record<
  ShareScope,
  { label: string; title: string; className: string; Icon: typeof GlobeIcon }
> = {
  public: {
    label: "All",
    title: "Shared with everyone in workspace",
    className: "bg-success/12 text-success",
    Icon: GlobeIcon,
  },
  shared: {
    label: "Shared",
    title: "Shared with specific people",
    className: "bg-warning/15 text-warning",
    Icon: UsersIcon,
  },
  private: {
    label: "Private",
    title: "Private (only you)",
    className: "bg-muted text-muted-foreground",
    Icon: LockIcon,
  },
};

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
