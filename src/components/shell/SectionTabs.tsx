import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { navGroupOf } from "@/lib/navGroups";
import { useUiStore } from "@/stores";

/** Tabs of the current sidebar entry when it groups several screens (Actividad, Ajustes). */
export function SectionTabs() {
  const { t } = useTranslation();
  const { activeNav, setActiveNav } = useUiStore(
    useShallow((s) => ({ activeNav: s.activeNav, setActiveNav: s.setActiveNav })),
  );
  const group = navGroupOf(activeNav);
  if (!group || group.sections.length < 2) return null;

  return (
    <div
      role="tablist"
      aria-label={t(`navGroup.${group.key}`)}
      className="flex shrink-0 items-end gap-1 border-b border-rule bg-surface/95 px-4 pt-1.5"
    >
      {group.sections.map((section) => {
        const active = section === activeNav;
        return (
          <button
            key={section}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => setActiveNav(section)}
            className={`-mb-px border-b-2 px-3 py-1.5 text-[12px] font-medium transition-colors duration-200 ease-out ${
              active
                ? "border-cobalt text-bone"
                : "border-transparent text-bone-muted hover:text-bone"
            }`}
          >
            {t(`sectionTabs.${section}`)}
          </button>
        );
      })}
    </div>
  );
}
