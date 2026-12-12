/**
 * In-app deep links `cobalt://open/<nav>[/<sub>]` used by the user manual (docs/USER_GUIDE.md)
 * and the chat's "Llévame ahí" buttons. Only known screens are accepted; anything else is
 * ignored (the chat cannot invent destinations).
 */
import {
  useUiStore,
  type ConnectorsSectionId,
  type NavSection,
  type SettingsSectionId,
  type ToolsTab,
} from "@/stores/ui";

const NAV: readonly NavSection[] = [
  "brain",
  "library",
  "telemetry",
  "agents",
  "stats",
  "connectors",
  "tools",
  "store",
  "settings",
  "help",
];
const TOOLS_TABS: readonly ToolsTab[] = ["projects", "web_bridge", "importer", "capsules", "backup"];
const SETTINGS_SECTIONS: readonly SettingsSectionId[] = ["ocr", "savings", "assistant"];
const CONNECTOR_SECTIONS: readonly ConnectorsSectionId[] = ["ai_tools"];

export interface OpenTarget {
  nav: NavSection;
  sub: string | null;
}

/** Parses a `cobalt://open/…` link; `null` for anything else or an unknown screen. */
export function parseOpenLink(href: string | null | undefined): OpenTarget | null {
  if (!href) return null;
  const match = /^cobalt:\/\/open\/([a-z_]+)(?:\/([a-z_]+))?\/?$/i.exec(href.trim());
  if (!match) return null;
  const nav = match[1]?.toLowerCase() as NavSection;
  const sub = match[2]?.toLowerCase() ?? null;
  if (!NAV.includes(nav)) return null;
  if (sub) {
    const ok =
      (nav === "tools" && (TOOLS_TABS as readonly string[]).includes(sub)) ||
      (nav === "settings" && (SETTINGS_SECTIONS as readonly string[]).includes(sub)) ||
      (nav === "connectors" && (CONNECTOR_SECTIONS as readonly string[]).includes(sub));
    if (!ok) return { nav, sub: null };
  }
  return { nav, sub };
}

/** Navigates to a parsed target. */
export function openTarget({ nav, sub }: OpenTarget): void {
  const ui = useUiStore.getState();
  if (nav === "tools" && sub) {
    ui.openToolsTab(sub as ToolsTab);
  } else if (nav === "settings" && sub) {
    ui.openSettingsSection(sub as SettingsSectionId);
  } else if (nav === "connectors" && sub) {
    ui.openConnectorsSection(sub as ConnectorsSectionId);
  } else {
    ui.setActiveNav(nav);
  }
}

/** `true` if handled (a valid in-app link). */
export function openLink(href: string | null | undefined): boolean {
  const target = parseOpenLink(href);
  if (!target) return false;
  openTarget(target);
  return true;
}
