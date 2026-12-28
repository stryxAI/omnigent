import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isBootFallbackInfo } from "@/lib/bootCapabilities";
import { useServerInfo } from "@/lib/CapabilitiesContext";
import {
  authenticatedFetch,
  getCurrentIsGuest,
  resolveIdentity,
  subscribeIdentity,
} from "@/lib/identity";

export interface UserProfile {
  displayName: string | null;
  avatarUrl: string | null;
  isGuest: boolean;
}

interface UserProfileWire {
  display_name?: string | null;
  avatar_url?: string | null;
  is_guest?: boolean;
}

interface UserProfilesResponseWire {
  profiles?: Record<string, UserProfileWire>;
}

const PROFILES_QUERY_KEY = ["user-profiles"];
const GUEST_QUERY_KEY = ["identity-is-guest"];

async function fetchUserProfiles(): Promise<Record<string, UserProfile>> {
  const res = await authenticatedFetch("/v1/users/profiles");
  if (!res.ok) return {};
  const wire = (await res.json()) as UserProfilesResponseWire;
  const out: Record<string, UserProfile> = {};
  for (const [id, entry] of Object.entries(wire.profiles ?? {})) {
    out[id.toLowerCase()] = {
      displayName: entry.display_name ?? null,
      avatarUrl: entry.avatar_url ?? null,
      isGuest: entry.is_guest === true,
    };
  }
  return out;
}

/** Map of lowercase `user_id` -> IdP display name, avatar URL, and guest flag. */
export function useUserProfiles(): Record<string, UserProfile> {
  const info = useServerInfo();
  const enabled = info !== "loading" && !isBootFallbackInfo(info);
  const { data } = useQuery<Record<string, UserProfile>>({
    queryKey: PROFILES_QUERY_KEY,
    enabled,
    queryFn: fetchUserProfiles,
    staleTime: 5 * 60_000,
    retry: 0,
  });
  return data ?? {};
}

export function useUserProfile(userId: string | null | undefined): UserProfile | undefined {
  const profiles = useUserProfiles();
  if (!userId) return undefined;
  return profiles[userId.trim().toLowerCase()];
}

/** Whether the current signed-in user is an external guest (per `GET /v1/me`). */
export function useIsGuest(): boolean {
  const info = useServerInfo();
  const enabled = info !== "loading" && !isBootFallbackInfo(info);
  const queryClient = useQueryClient();
  const { data } = useQuery<boolean>({
    queryKey: GUEST_QUERY_KEY,
    enabled,
    queryFn: async () => {
      await resolveIdentity();
      return getCurrentIsGuest();
    },
    staleTime: 30_000,
    initialData: getCurrentIsGuest,
    initialDataUpdatedAt: 0,
  });
  useEffect(() => {
    if (!enabled) return;
    return subscribeIdentity(() => queryClient.setQueryData(GUEST_QUERY_KEY, getCurrentIsGuest()));
  }, [enabled, queryClient]);
  return data;
}
