import { CornerDownRightIcon, CornerUpLeftIcon, Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Action strip above the side-chat composer:
 * - "Open as nested": promotes the side chat into a permanent nested session under the main chat.
 * - "Send to main chat": asks the side chat's own agent to summarise the side chat and message
 *   the main session. The prompt goes in as an ordinary side-chat message, so the user sees it
 *   and the agent's reply, including why it could not deliver when it has no way to.
 */
export function SideChatSendToMain({
  onClick,
  onPromoteToNested,
  promotingToNested = false,
}: {
  onClick?: () => void;
  onPromoteToNested?: () => void;
  promotingToNested?: boolean;
}) {
  if (!onClick && !onPromoteToNested) return null;
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-1 px-3 pt-2">
      {onPromoteToNested && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={promotingToNested}
          data-testid="side-chat-promote-nested"
          title="Convert this side chat into a permanent nested session under the main chat"
          onClick={onPromoteToNested}
        >
          {promotingToNested ? (
            <Loader2Icon aria-hidden="true" className="size-3.5 animate-spin" />
          ) : (
            <CornerDownRightIcon aria-hidden="true" className="size-3.5" />
          )}
          {promotingToNested ? "Promoting…" : "Open as nested"}
        </Button>
      )}
      {onClick && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={promotingToNested}
          data-testid="side-chat-send-to-main"
          title="This side chat's agent will summarise it and send the summary to the main chat"
          onClick={onClick}
        >
          <CornerUpLeftIcon aria-hidden="true" className="size-3.5" />
          Send to main chat
        </Button>
      )}
    </div>
  );
}
