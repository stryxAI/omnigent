import { useCallback, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  fetchProviderCredits,
  fetchUsageReport,
  type ProviderCredits,
  type UsageReport,
  type UsageScope,
} from "@/lib/usageApi";

export function useUsageReport(scope: UsageScope = "workspace") {
  return useQuery<UsageReport>({
    queryKey: ["usage", scope],
    queryFn: () => fetchUsageReport(scope),
    staleTime: 60_000,
  });
}

export function useProviderCredits() {
  const queryClient = useQueryClient();
  const [isRefreshing, setIsRefreshing] = useState(false);

  const query = useQuery<ProviderCredits>({
    queryKey: ["usage", "provider-credits"],
    queryFn: () => fetchProviderCredits(false),
    staleTime: 30_000,
    retry: 1,
  });

  const refresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      const fresh = await fetchProviderCredits(true);
      queryClient.setQueryData(["usage", "provider-credits"], fresh);
    } catch {
      await queryClient.invalidateQueries({ queryKey: ["usage", "provider-credits"] });
    } finally {
      setIsRefreshing(false);
    }
  }, [queryClient]);

  return {
    ...query,
    isRefreshing: isRefreshing || query.isFetching,
    refresh,
  };
}
