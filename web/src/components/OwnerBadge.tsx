import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { userColor, userInitials } from "@/lib/userBadge";
import { cn } from "@/lib/utils";

const IGNORED_OWNERS = new Set(["local", "__public__"]);

/** Whether *owner* represents a real human user (not a sentinel like `"local"`). */
export function isRealOwner(owner: string | null | undefined): owner is string {
  return typeof owner === "string" && owner.trim().length > 0 && !IGNORED_OWNERS.has(owner.trim());
}

/**
 * Short display label derived from an email/user id:
 * `"henri@stryx.ai"` → `"Henri"`, `"pierre-louis@stryx.ai"` → `"Pierre-Louis"`,
 * `"plb-fbk@blossier.eu"` → `"Plb Fbk"`.
 */
export function ownerShortName(owner: string): string {
  const local = (owner.split("@", 1)[0] ?? owner).trim();
  if (!local) return owner;
  // Preserve hyphenated first names like "pierre-louis" → "Pierre-Louis",
  // split dot/underscore separators with spaces.
  return local
    .split(/[._]+/)
    .filter(Boolean)
    .map((part) =>
      part
        .split("-")
        .filter(Boolean)
        .map((sub) => sub.charAt(0).toUpperCase() + sub.slice(1))
        .join("-"),
    )
    .join(" ");
}

/**
 * Compact circular initials avatar matching `FactoryAvatar` (`size-4` by default)
 * for sidebar session rows and compact metadata lines.
 */
export function OwnerAvatarBadge({
  owner,
  showName = false,
  className,
}: {
  owner: string | null | undefined;
  showName?: boolean;
  className?: string;
}) {
  if (!isRealOwner(owner)) return null;
  const initials = userInitials(owner);
  const label = ownerShortName(owner);
  const circle = (
    <Avatar
      size="default"
      data-testid="session-owner-avatar"
      aria-label={`Created by ${owner}`}
      title={showName ? undefined : `Created by ${owner}`}
      className={cn("size-4 shrink-0 after:hidden", className)}
    >
      <AvatarFallback
        className="text-[0.5625rem] font-semibold leading-none text-white"
        style={{ backgroundColor: userColor(owner) }}
      >
        {initials}
      </AvatarFallback>
    </Avatar>
  );
  if (!showName) return circle;
  return (
    <span
      className="inline-flex min-w-0 items-center gap-1"
      title={`Created by ${owner}`}
      data-testid="session-owner-inline"
    >
      {circle}
      <span className="truncate">{label}</span>
    </span>
  );
}

/**
 * Discreet pill shown in the conversation header indicating who originally
 * created the conversation, with full email/identity on hover.
 */
export function OwnerHeaderBadge({
  owner,
  className,
}: {
  owner: string | null | undefined;
  className?: string;
}) {
  if (!isRealOwner(owner)) return null;
  const initials = userInitials(owner);
  const label = ownerShortName(owner);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-testid="chat-header-owner"
          aria-label={`Created by ${owner}`}
          className={cn(
            "inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border/60 bg-muted/40 p-0.5 lg:pr-2 text-xs text-muted-foreground select-none",
            className,
          )}
        >
          <Avatar size="default" className="size-4 shrink-0 after:hidden">
            <AvatarFallback
              className="text-[0.5625rem] font-semibold leading-none text-white"
              style={{ backgroundColor: userColor(owner) }}
            >
              {initials}
            </AvatarFallback>
          </Avatar>
          <span className="hidden max-w-28 truncate lg:inline">{label}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom">Created by {owner}</TooltipContent>
    </Tooltip>
  );
}
