import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { useProjects } from "@/hooks/useConversations";
import { useSidebarSharedProjects } from "@/hooks/useSidebarSharedProjects";

interface ProjectComponentInputProps {
  id: string;
  testId?: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  /** Whether the hosting dialog is open; gates suggestions queries and resets menu state on close. */
  enabled?: boolean;
  placeholder?: string;
}

/**
 * Free-text combobox for a project's sidebar component/category.
 * Suggests existing categories across both the caller's own projects and
 * shared projects from other users in the workspace.
 */
export function ProjectComponentInput({
  id,
  testId,
  value,
  onChange,
  disabled = false,
  enabled = true,
  placeholder = "e.g. fpv_interceptor, operations…",
}: ProjectComponentInputProps) {
  const ownProjects = useProjects({ enabled });
  const sharedProjects = useSidebarSharedProjects(enabled ? "all" : null);

  const existingComponents = useMemo(() => {
    const set = new Set<string>();
    for (const p of ownProjects.data ?? []) {
      const comp = p.component?.trim();
      if (comp) set.add(comp);
    }
    for (const p of sharedProjects.projects) {
      const comp = p.component?.trim();
      if (comp) set.add(comp);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [ownProjects.data, sharedProjects.projects]);

  const [menuOpen, setMenuOpen] = useState(false);
  const [typed, setTyped] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!enabled) {
      setMenuOpen(false);
      setTyped(false);
    }
  }, [enabled]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (ev: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(ev.target as Node)) {
        setMenuOpen(false);
        setTyped(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menuOpen]);

  const q = typed ? value.trim().toLowerCase() : "";
  const filtered = q
    ? existingComponents.filter((n) => n.toLowerCase().includes(q))
    : existingComponents;
  const trimmed = value.trim();
  const exactExists = existingComponents.some((n) => n.toLowerCase() === trimmed.toLowerCase());

  return (
    <div ref={wrapRef} className="relative w-full">
      <Input
        id={id}
        data-testid={testId}
        autoComplete="off"
        placeholder={placeholder}
        value={value}
        className="h-10 pr-8"
        onFocus={() => {
          setMenuOpen(true);
          setTyped(false);
        }}
        onClick={() => setMenuOpen(true)}
        onChange={(e) => {
          onChange(e.target.value);
          setMenuOpen(true);
          setTyped(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape" && menuOpen) {
            e.stopPropagation();
            setMenuOpen(false);
            setTyped(false);
          }
        }}
        disabled={disabled}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label="Toggle component suggestions"
        disabled={disabled}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          setMenuOpen((prev) => !prev);
          setTyped(false);
        }}
        className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
      >
        <ChevronDownIcon className="size-4 opacity-70" />
      </button>
      {menuOpen && (
        <div
          role="listbox"
          className="absolute left-0 right-0 top-full z-50 mt-1 max-h-52 overflow-y-auto rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md"
        >
          {filtered.map((name) => {
            const selected = name === trimmed;
            return (
              <button
                key={name}
                type="button"
                role="option"
                aria-selected={selected}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onChange(name);
                  setMenuOpen(false);
                  setTyped(false);
                }}
                className="flex w-full items-center justify-between rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground"
              >
                <span className="truncate">{name}</span>
                {selected && <CheckIcon className="size-3.5 shrink-0 opacity-80" />}
              </button>
            );
          })}
          {trimmed && !exactExists && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onChange(trimmed);
                setMenuOpen(false);
                setTyped(false);
              }}
              className="flex w-full items-center rounded-sm px-2 py-1.5 text-left text-sm text-primary hover:bg-accent"
            >
              Create &ldquo;{trimmed}&rdquo;
            </button>
          )}
          {trimmed && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onChange("");
                setMenuOpen(false);
                setTyped(false);
              }}
              className="mt-0.5 flex w-full items-center rounded-sm border-t border-border/60 px-2 py-1.5 text-left text-xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
            >
              Clear group (ungrouped)
            </button>
          )}
          {!filtered.length && !trimmed && (
            <div className="px-2 py-1.5 text-xs text-muted-foreground">
              Type a group name to create one
            </div>
          )}
        </div>
      )}
    </div>
  );
}
