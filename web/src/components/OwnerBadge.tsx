import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useUserProfile } from "@/hooks/useUserProfiles";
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
 * Compact circular avatar (Slack photo when available, initials fallback)
 * matching `FactoryAvatar` (`size-4` by default) for sidebar session rows
 * and compact metadata lines.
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
  const profile = useUserProfile(owner);
  if (!isRealOwner(owner)) return null;
  const displayName = profile?.displayName ?? null;
  const label = displayName ?? ownerShortName(owner);
  const initials = userInitials(displayName ? displayName.replace(/\s+/g, ".") : owner);
  const tooltipText = displayName ? `Created by ${displayName} (${owner})` : `Created by ${owner}`;
  const circle = (
    <Avatar
      size="default"
      data-testid="session-owner-avatar"
      aria-label={tooltipText}
      title={showName ? undefined : tooltipText}
      className={cn("size-4 shrink-0 after:hidden", className)}
    >
      {profile?.avatarUrl && <AvatarImage src={profile.avatarUrl} alt={label} />}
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
      title={tooltipText}
      data-testid="session-owner-inline"
    >
      {circle}
      <span className="truncate">{label}</span>
    </span>
  );
}

/**
 * Discreet pill shown in the conversation header indicating who originally
 * created the conversation, with full name & email on hover.
 */
export function OwnerHeaderBadge({
  owner,
  className,
}: {
  owner: string | null | undefined;
  className?: string;
}) {
  const profile = useUserProfile(owner);
  if (!isRealOwner(owner)) return null;
  const displayName = profile?.displayName ?? null;
  const label = displayName ?? ownerShortName(owner);
  const initials = userInitials(displayName ? displayName.replace(/\s+/g, ".") : owner);
  const tooltipText = displayName ? `Created by ${displayName} (${owner})` : `Created by ${owner}`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-testid="chat-header-owner"
          aria-label={tooltipText}
          className={cn(
            "inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border/60 bg-muted/40 p-0.5 lg:pr-2 text-xs text-muted-foreground select-none",
            className,
          )}
        >
          <Avatar size="default" className="size-4 shrink-0 after:hidden">
            {profile?.avatarUrl && <AvatarImage src={profile.avatarUrl} alt={label} />}
            <AvatarFallback
              className="text-[0.5625rem] font-semibold leading-none text-white"
              style={{ backgroundColor: userColor(owner) }}
            >
              {initials}
            </AvatarFallback>
          </Avatar>
          <span className="hidden max-w-36 truncate lg:inline">{label}</span>
          {profile?.isGuest && (
            <span className="hidden rounded bg-amber-500/15 px-1 text-[10px] font-medium text-amber-500 lg:inline">
              Guest
            </span>
          )}
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom">{tooltipText}</TooltipContent>
    </Tooltip>
  );
}
