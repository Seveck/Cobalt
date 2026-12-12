import type { NavSection } from "@/stores";

/** The five entries of the sidebar. Help lives in the header ("?"). */
export type NavGroupKey = "brain" | "library" | "activity" | "connectors" | "settings";

/**
 * Each sidebar entry and the sections (tabs) it groups, first = default. Sections keep their
 * ids, so every deep link (`cobalt://open/tools/importer`, "Take me there", notices) still
 * lands on the right screen.
 */
export const NAV_GROUPS: readonly { key: NavGroupKey; sections: readonly NavSection[] }[] = [
  { key: "brain", sections: ["brain"] },
  { key: "library", sections: ["library"] },
  { key: "activity", sections: ["stats", "telemetry", "agents"] },
  { key: "connectors", sections: ["connectors"] },
  { key: "settings", sections: ["settings", "tools", "store"] },
];

/** The sidebar entry a section belongs to (`null` for Help). */
export function navGroupOf(section: NavSection) {
  return NAV_GROUPS.find((g) => g.sections.includes(section)) ?? null;
}
