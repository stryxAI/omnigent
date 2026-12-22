/**
 * User search/autocomplete hook for the permissions "add user" field.
 *
 * Uses the host-injected `OmnigentHostConfig.searchUsers` when present (e.g.
 * Databricks), and falls back to the standalone server's `GET /v1/users/search`
 * endpoint in multi-user deployments so workspace members autocomplete cleanly
 * across projects, conversations, and spaces.
 */

import { useEffect, useRef, useState } from "react";
import { replaceEqualDeep, useQuery } from "@tanstack/react-query";
import { useServerInfo } from "@/lib/CapabilitiesContext";
import { getOmnigentUserSearch, type UserSuggestion } from "@/lib/host";
import { authenticatedFetch } from "@/lib/identity";

const DEBOUNCE_MS = 200;

async function searchWorkspaceUsers(
  query: string,
  options?: { signal?: AbortSignal },
): Promise<UserSuggestion[]> {
  const res = await authenticatedFetch(
    `/v1/users/search?q=${encodeURIComponent(query)}&limit=20`,
    { signal: options?.signal },
  );
  if (!res.ok) return [];
  const data = (await res.json()) as {
    users?: Array<{ user_id?: string; display_name?: string | null }>;
  };
  return (data.users ?? [])
    .filter((u): u is { user_id: string; display_name?: string | null } => typeof u.user_id === "string")
    .map((u) => ({
      userId: u.user_id,
      ...(u.display_name ? { displayName: u.display_name } : {}),
    }));
}

export function useEffectiveUserSearch() {
  const hostSearch = getOmnigentUserSearch();
  const info = useServerInfo();
  if (hostSearch) return hostSearch;
  if (info !== "loading" && !info.single_user) return searchWorkspaceUsers;
  return undefined;
}

interface UseUserSearchResult {
  suggestions: UserSuggestion[];
  isLoading: boolean;
  /** The current text has no search to run, or its lookup completed successfully. */
  isSettled: boolean;
  hasError: boolean;
  retrySearch: () => void;
  /** True when a user searcher is active (the combobox should be shown). */
  enabled: boolean;
}

export function useUserSearch(query: string): UseUserSearchResult {
  const searchUsers = useEffectiveUserSearch();

  // Debounce the typed query so we don't fire a request per keystroke.
  const [debouncedQuery, setDebouncedQuery] = useState(query);
  useEffect(() => {
    const id = setTimeout(() => setDebouncedQuery(query), DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [query]);

  const trimmed = debouncedQuery.trim();
  const enabled = !!searchUsers && trimmed.length > 0;

  const { data, isFetching, isSuccess, isError, refetch } = useQuery({
    queryKey: ["omnigentUserSearch", trimmed],
    queryFn: ({ signal }) => searchUsers!(trimmed, { signal }),
    enabled,
  });

  // Unchanged people must not reset keyboard selection when the debounce settles.
  const suggestions = useRef<UserSuggestion[]>([]);
  suggestions.current = replaceEqualDeep(suggestions.current, data ?? []);

  return {
    suggestions: suggestions.current,
    isLoading: enabled && isFetching,
    isSettled:
      !searchUsers ||
      query.trim().length === 0 ||
      (query === debouncedQuery && isSuccess && !isFetching),
    hasError: enabled && query === debouncedQuery && isError && !isFetching,
    retrySearch: () => {
      if (enabled && query === debouncedQuery) void refetch();
    },
    enabled: !!searchUsers,
  };
}
