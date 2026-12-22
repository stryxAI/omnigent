import { useQuery } from "@tanstack/react-query";
import { fetchUsageReport, type UsageReport, type UsageScope } from "@/lib/usageApi";

export function useUsageReport(scope: UsageScope = "workspace") {
  return useQuery<UsageReport>({
    queryKey: ["usage", scope],
    queryFn: () => fetchUsageReport(scope),
    staleTime: 60_000,
  });
}
