import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { FactoryIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useProjectConfig, useProjects } from "@/hooks/useConversations";
import {
  factoryKeys,
  getFactoryOptInSettings,
  setFactoryEnabled,
  writeErrorMessage,
} from "@/lib/factoryApi";
import type { ProjectConfig } from "@/lib/projectsApi";
import { isFeatureEnabled } from "@/lib/capabilities";
import { useServerInfo } from "@/lib/CapabilitiesContext";
import {
  factoryRuntimeConfigIssue,
  type FactoryRuntimeConfigIssue,
} from "@/lib/factoryRuntimeConfig";

const ENABLE_RUNTIME_GUIDANCE: Record<FactoryRuntimeConfigIssue["code"], string> = {
  host: "Choose and save a host in project settings before turning on Factory.",
  workspace_missing:
    "Choose and save a working directory on the selected host before turning on Factory.",
  workspace_relative:
    "Choose and save an absolute working directory in project settings before turning on Factory.",
};

/** The shared owner-only control; creation saves the choice after the project exists. */
export function FactoryOptInControl({
  owner,
  checked,
  disabled,
  onCheckedChange,
  saveImmediately = true,
}: {
  owner: boolean;
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (enabled: boolean) => void;
  saveImmediately?: boolean;
}) {
  if (!owner) return null;
  return (
    <div className="flex flex-col gap-1 text-sm">
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-2 font-medium">
          <FactoryIcon className="size-4 text-primary" aria-hidden="true" />
          Factory
        </span>
        <Switch
          aria-label="Factory"
          checked={checked}
          disabled={disabled}
          onCheckedChange={onCheckedChange}
        />
      </div>
      <p className="text-muted-foreground">
        A ticket board where a team of agents collaborate on your tickets.
        {saveImmediately &&
          " Changes save immediately, independently of the project settings form."}
      </p>
    </div>
  );
}

/** Mount the Factory request only for the owner while their personal rollout is enabled. */
export function FactoryOptInField({
  projectId,
  onEnabledChange,
  onPendingChange,
  prepareEnable,
  disabled = false,
}: {
  projectId: string;
  onEnabledChange?: (enabled: boolean) => void;
  onOpenLead?: () => boolean;
  onPendingChange?: (pending: boolean) => void;
  prepareEnable?: () => Promise<ProjectConfig | undefined>;
  disabled?: boolean;
}) {
  const featureOn = isFeatureEnabled(useServerInfo(), "factory");
  const projects = useProjects({ enabled: featureOn });
  const own = projects.data?.find((project) => project.id === projectId);
  return featureOn && own ? (
    <OwnerFactorySwitch
      key={projectId}
      projectId={projectId}
      onEnabledChange={onEnabledChange}
      onPendingChange={onPendingChange}
      prepareEnable={prepareEnable}
      disabled={disabled}
    />
  ) : null;
}

function OwnerFactorySwitch({
  projectId,
  onEnabledChange,
  onPendingChange,
  prepareEnable,
  disabled,
}: {
  projectId: string;
  onEnabledChange?: (enabled: boolean) => void;
  onPendingChange?: (pending: boolean) => void;
  prepareEnable?: () => Promise<ProjectConfig | undefined>;
  disabled: boolean;
}) {
  const queryClient = useQueryClient();
  const projectConfig = useProjectConfig(projectId);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const settings = useQuery({
    queryKey: factoryKeys.optIn(projectId),
    queryFn: () => getFactoryOptInSettings(projectId),
    retry: false,
  });
  const toggle = useMutation({
    mutationFn: async (enabled: boolean) => {
      if (enabled && prepareEnable) {
        const config = await prepareEnable();
        if (!config) return null;
        const issue = factoryRuntimeConfigIssue(config);
        if (issue) throw new Error(issue.message);
      }
      const confirmed = await setFactoryEnabled(projectId, enabled);
      queryClient.setQueryData(factoryKeys.optIn(projectId), confirmed);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["factory", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["projects"], exact: true }),
      ]);
      return { confirmed };
    },
  });
  const enabled = settings.data?.enabled === true;
  useEffect(() => {
    if (settings.data !== undefined) onEnabledChange?.(enabled);
  }, [enabled, onEnabledChange, settings.data]);
  useEffect(() => onPendingChange?.(toggle.isPending), [onPendingChange, toggle.isPending]);
  useEffect(
    () => () => {
      onEnabledChange?.(false);
      onPendingChange?.(false);
    },
    [onEnabledChange, onPendingChange],
  );
  const changeEnabled = (next: boolean) => {
    setRuntimeError(null);
    if (next && !prepareEnable) {
      if (projectConfig.isPending) {
        setRuntimeError("Wait for the project's runtime settings to load, then try again.");
        return;
      }
      if (projectConfig.isError) {
        setRuntimeError("Reload the project's runtime settings before turning on Factory.");
        return;
      }
      const issue = factoryRuntimeConfigIssue(projectConfig.data ?? {});
      if (issue) {
        setRuntimeError(ENABLE_RUNTIME_GUIDANCE[issue.code]);
        return;
      }
    }
    toggle.mutate(next);
  };
  // Once enabled, Factory stays on so project sharing and team features remain available.
  if (enabled && !settings.isError && !toggle.isError && !runtimeError) return null;
  return (
    <div className="flex flex-col gap-1 text-sm">
      <FactoryOptInControl
        owner
        checked={enabled}
        disabled={disabled || settings.isPending || settings.isError || toggle.isPending}
        onCheckedChange={changeEnabled}
        saveImmediately={!prepareEnable}
      />
      {prepareEnable && (
        <p className="text-muted-foreground">
          Factory turns on or off right away; turning it on also saves the settings above.
        </p>
      )}
      {settings.isError && (
        <Button type="button" size="sm" variant="outline" onClick={() => void settings.refetch()}>
          Try again
        </Button>
      )}
      {(runtimeError || settings.isError || toggle.isError) && (
        <p role="alert" className="text-destructive">
          {runtimeError ?? writeErrorMessage(toggle.error ?? settings.error)}
        </p>
      )}
    </div>
  );
}
