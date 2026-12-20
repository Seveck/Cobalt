(() => {
  "use strict";

  const STORAGE_KEY = "cobalt-lang";
  const DEFAULT_DOC_ID = "how-it-works";
  const FALLBACK_REF = "main";

  const DOCS = [
    {
      id: "how-it-works",
      group: "howItWorks",
      files: { es: "HOW_IT_WORKS.md", en: "HOW_IT_WORKS.en.md" },
      isDev: false,
      subIndexMode: "h2",
    },
    {
      id: "user-guide",
      group: "userGuide",
      files: { es: "USER_GUIDE.md", en: "USER_GUIDE.en.md" },
      isDev: false,
      subIndexMode: "h2-h3",
    },
    {
      id: "dev/ai-guide",
      group: "developers",
      files: { es: "AI_GUIDE.md", en: "AI_GUIDE.md" },
      label: "AI_GUIDE.md",
      isDev: true,
      subIndexMode: "h2",
    },
    {
      id: "dev/mcp-spec",
      group: "developers",
      files: { es: "MCP_SPEC.md", en: "MCP_SPEC.md" },
      label: "MCP_SPEC.md",
      isDev: true,
      subIndexMode: "h2",
    },
    {
      id: "dev/cli-capture",
      group: "developers",
      files: { es: "CLI_CAPTURE.md", en: "CLI_CAPTURE.md" },
      label: "CLI_CAPTURE.md",
      isDev: true,
      subIndexMode: "h2",
    },
    {
      id: "dev/contracts",
      group: "developers",
      files: { es: "CONTRACTS.md", en: "CONTRACTS.md" },
      label: "CONTRACTS.md",
      isDev: true,
      subIndexMode: "h2",
    },
    {
      id: "dev/graph-spec",
      group: "developers",
      files: { es: "GRAPH_SPEC.md", en: "GRAPH_SPEC.md" },
      label: "GRAPH_SPEC.md",
      isDev: true,
      subIndexMode: "h2",
    },
    {
      id: "dev/theme-spec",
      group: "developers",
      files: { es: "THEME_SPEC.md", en: "THEME_SPEC.md" },
      label: "THEME_SPEC.md",
      isDev: true,
      subIndexMode: "h2",
    },
    {
      id: "dev/assistant-spec",
      group: "developers",
      files: { es: "ASSISTANT_SPEC.md", en: "ASSISTANT_SPEC.md" },
      label: "ASSISTANT_SPEC.md",
      isDev: true,
      subIndexMode: "h2",
    },
  ];

  const DOC_BY_ID = new Map(DOCS.map((doc) => [doc.id, doc]));

  const FILE_TO_DOC_ID = new Map();
  DOCS.forEach((doc) => {
    Object.values(doc.files).forEach((fileName) => {
      FILE_TO_DOC_ID.set(fileName.toLowerCase(), doc.id);
    });
  });

  const state = {
    copy: null,
    lang: "en",
    repo: "Seveck/Cobalt",
    releaseTagPromise: null,
    latestTag: null,
    cache: new Map(), // fileName -> { status: "ready", fileName, ref, rawMarkdown, headings, title }
    activeDocId: DEFAULT_DOC_ID,
    activeAnchor: null,
    activeHeadingId: null,
    activeRef: null,
    loadStatus: "loading", // "loading" | "ready" | "error"
    lastError: null,
    loadSeq: 0,
    searchQuery: "",
    expandedSections: new Set(),
    drawerOpen: false,
    navDrawerOpen: false,
    scrollRaf: 0,
  };

  /* ------------------------------------------------------------------ */
  /* Helpers                                                             */
  /* ------------------------------------------------------------------ */

  function getByPath(obj, path) {
    return path.split(".").reduce((acc, part) => (acc != null ? acc[part] : undefined), obj);
  }

  function formatTemplate(template, vars) {
    if (typeof template !== "string") return "";
    return template.replace(/\{\{(\w+)\}\}/g, (_, key) =>
      vars[key] != null ? String(vars[key]) : ""
    );
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function safeDecode(value) {
    if (typeof value !== "string") return "";
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }

  function normalizeSearch(text) {
    return String(text || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .trim();
  }

  function slugify(text) {
    const slug = String(text || "")
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, "")
      .replace(/\s+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "");
    return slug || "section";
  }

  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  function readStoredLang() {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === "es" || saved === "en") return saved;
    } catch {
      // Storage unavailable
    }
    return null;
  }

  function saveLang(lang) {
    try {
      window.localStorage.setItem(STORAGE_KEY, lang);
    } catch {
      // Ignore storage errors
    }
  }

  function detectInitialLang() {
    const stored = readStoredLang();
    if (stored) return stored;
    const browserLang =
      navigator.language || (Array.isArray(navigator.languages) ? navigator.languages[0] : "") || "";
    return browserLang.toLowerCase().startsWith("es") ? "es" : "en";
  }

  function getDocFileName(doc, lang) {
    return doc.files[lang] || doc.files.en || doc.files.es;
  }

  function getDocLabel(doc) {
    if (doc.label) return doc.label;
    const t = state.copy && state.copy[state.lang];
    if (t && t.docs && t.docs.groups && t.docs.groups[doc.group]) {
      return t.docs.groups[doc.group];
    }
    return doc.id;
  }

  function buildHash(docId, anchor) {
    if (anchor) return `#${docId}/${anchor}`;
    return `#${docId}`;
  }

  function parseHash(rawHash) {
    const cleaned = String(rawHash || "")
      .replace(/^#/, "")
      .replace(/^\/+/, "")
      .replace(/\/+$/, "");

    if (!cleaned) {
      return { docId: DEFAULT_DOC_ID, anchor: null, bareAnchor: false };
    }

    const parts = cleaned.split("/");
    if (parts[0] === "how-it-works" || parts[0] === "user-guide") {
      const anchorRaw = parts.slice(1).join("/");
      return {
        docId: parts[0],
        anchor: anchorRaw ? safeDecode(anchorRaw) : null,
        bareAnchor: false,
      };
    }

    if (parts[0] === "dev" && parts[1]) {
      const candidateId = `dev/${parts[1].toLowerCase()}`;
      if (DOC_BY_ID.has(candidateId)) {
        const anchorRaw = parts.slice(2).join("/");
        return {
          docId: candidateId,
          anchor: anchorRaw ? safeDecode(anchorRaw) : null,
          bareAnchor: false,
        };
      }
    }

    // Bare heading anchor (e.g. #para-desarrolladores) -> target current doc
    return {
      docId: state.activeDocId || DEFAULT_DOC_ID,
      anchor: safeDecode(cleaned),
      bareAnchor: true,
    };
  }

  function githubBlobUrl(ref, repoRelativePath, hash) {
    const cleanPath = String(repoRelativePath || "").replace(/^\/+/, "");
    const base = `https://github.com/${state.repo}/blob/${encodeURIComponent(ref || FALLBACK_REF)}/${cleanPath}`;
    return hash ? `${base}${hash}` : base;
  }

  function rawDocUrl(ref, fileName) {
    return `https://raw.githubusercontent.com/${state.repo}/${encodeURIComponent(ref)}/docs/${encodeURIComponent(fileName)}`;
  }

  /* ------------------------------------------------------------------ */
  /* Release ref lookup + cached Markdown fetcher                        */
  /* ------------------------------------------------------------------ */

  function ensureReleaseTag() {
    if (state.releaseTagPromise) return state.releaseTagPromise;

    state.releaseTagPromise = (async () => {
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      const timer = controller ? window.setTimeout(() => controller.abort(), 4500) : null;
      try {
        const response = await fetch(
          `https://api.github.com/repos/${state.repo}/releases/latest`,
          {
            headers: { Accept: "application/vnd.github+json" },
            signal: controller ? controller.signal : undefined,
          }
        );
        if (!response.ok) return null;
        const data = await response.json();
        const tag = typeof data.tag_name === "string" ? data.tag_name.trim() : "";
        state.latestTag = tag || null;
        return state.latestTag;
      } catch {
        return null;
      } finally {
        if (timer != null) window.clearTimeout(timer);
      }
    })();

    return state.releaseTagPromise;
  }

  function preprocessMarkdown(markdown) {
    // Strip in-app cobalt:// jump links that only apply inside the desktop Help window
    return String(markdown || "")
      .replace(/^\s*\[[^\]]+\]\(cobalt:\/\/[^)]+\)\s*$/gm, "")
      .replace(/\[([^\]]+)\]\(cobalt:\/\/[^)]+\)/g, "$1");
  }

  function compileMarkdown(markdown, docId, resolvedRef) {
    const pre = preprocessMarkdown(markdown);
    const rawHtml = window.marked
      ? window.marked.parse(pre, { gfm: true, breaks: false })
      : `<pre>${pre.replace(/[&<>]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[ch]))}</pre>`;

    const sanitizedHtml = window.DOMPurify
      ? window.DOMPurify.sanitize(rawHtml, { USE_PROFILES: { html: true } })
      : "";

    const tpl = document.createElement("template");
    tpl.innerHTML = sanitizedHtml;

    const usedSlugs = new Map();
    const headings = [];
    let title = "";

    tpl.content.querySelectorAll("h1, h2, h3, h4, h5, h6").forEach((heading) => {
      const text = (heading.textContent || "").trim();
      const level = Number(heading.tagName.slice(1));
      if (level === 1 && !title) title = text;

      const baseSlug = slugify(text);
      const count = usedSlugs.get(baseSlug) || 0;
      usedSlugs.set(baseSlug, count + 1);
      const uniqueSlug = count === 0 ? baseSlug : `${baseSlug}-${count}`;
      heading.id = uniqueSlug;

      if (level === 2 || level === 3) {
        headings.push({
          id: uniqueSlug,
          level,
          text,
          normalized: normalizeSearch(text),
        });
      }
    });

    // Rewrite links
    tpl.content.querySelectorAll("a[href]").forEach((link) => {
      const rawHref = (link.getAttribute("href") || "").trim();
      if (!rawHref) return;

      if (/^(?:https?:|mailto:)/i.test(rawHref)) {
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        return;
      }

      if (rawHref.startsWith("#")) {
        const frag = slugify(safeDecode(rawHref.slice(1)));
        link.setAttribute("href", buildHash(docId, frag));
        return;
      }

      // Check doc-to-doc links (e.g. USER_GUIDE.md, MCP_SPEC.md#12-fixed-context-cost-v1200)
      const mdMatch = /^(?:\.?\/?(?:docs\/)?)?([A-Za-z0-9_.-]+\.md)(?:#(.*))?$/i.exec(rawHref);
      if (mdMatch) {
        const targetFile = mdMatch[1].toLowerCase();
        const targetFrag = mdMatch[2] ? slugify(safeDecode(mdMatch[2])) : null;
        const targetDocId = FILE_TO_DOC_ID.get(targetFile);
        if (targetDocId) {
          link.setAttribute("href", buildHash(targetDocId, targetFrag));
          return;
        }
      }

      // Any other relative link (e.g. ../crates/cobalt-store/src/assistant.sql) -> GitHub blob
      try {
        const resolved = new URL(rawHref, "https://cobalt.local/docs/");
        const repoPath = resolved.pathname.replace(/^\/+/, "");
        link.setAttribute("href", githubBlobUrl(resolvedRef, repoPath, resolved.hash));
        link.target = "_blank";
        link.rel = "noopener noreferrer";
      } catch {
        link.target = "_blank";
        link.rel = "noopener noreferrer";
      }
    });

    // Wrap tables for clean horizontal scrolling on narrow viewports
    tpl.content.querySelectorAll("table").forEach((table) => {
      const wrap = el("div", "docs-table-wrap");
      table.parentNode.insertBefore(wrap, table);
      wrap.appendChild(table);
    });

    // Wrap code blocks with a copy button
    tpl.content.querySelectorAll("pre").forEach((preEl) => {
      const wrap = el("div", "docs-code-block");
      preEl.parentNode.insertBefore(wrap, preEl);
      wrap.appendChild(preEl);
      const copyBtn = el("button", "docs-code-copy");
      copyBtn.type = "button";
      copyBtn.setAttribute("data-copy-code", "true");
      wrap.appendChild(copyBtn);
    });

    // Add quiet anchor links to h2 and h3
    tpl.content.querySelectorAll("h2, h3").forEach((heading) => {
      if (!heading.id) return;
      const headingText = (heading.textContent || "").trim();
      const anchor = el("a", "docs-heading-anchor", "#");
      anchor.setAttribute("href", buildHash(docId, heading.id));
      anchor.setAttribute("data-heading-title", headingText);
      heading.appendChild(anchor);
    });

    return {
      html: tpl.innerHTML,
      headings,
      title,
    };
  }

  async function fetchDoc(doc, lang, options) {
    const opts = options || {};
    const fileName = getDocFileName(doc, lang);

    if (!opts.forceReload && state.cache.has(fileName)) {
      return state.cache.get(fileName);
    }

    const latestTag = await ensureReleaseTag();
    const candidateRefs =
      latestTag && latestTag !== FALLBACK_REF ? [latestTag, FALLBACK_REF] : [FALLBACK_REF];

    let lastStatus = 0;
    for (let i = 0; i < candidateRefs.length; i += 1) {
      const ref = candidateRefs[i];
      try {
        const response = await fetch(rawDocUrl(ref, fileName));
        if (response.ok) {
          const markdown = await response.text();
          const compiled = compileMarkdown(markdown, doc.id, ref);
          const entry = {
            status: "ready",
            docId: doc.id,
            fileName,
            ref,
            html: compiled.html,
            headings: compiled.headings,
            title: compiled.title || getDocLabel(doc),
          };
          state.cache.set(fileName, entry);
          return entry;
        }
        lastStatus = response.status;
        if (response.status === 404 && i < candidateRefs.length - 1) {
          continue;
        }
      } catch {
        if (i < candidateRefs.length - 1) {
          continue;
        }
      }
    }

    return {
      status: "error",
      docId: doc.id,
      fileName,
      ref: FALLBACK_REF,
      httpStatus: lastStatus,
    };
  }

  /* ------------------------------------------------------------------ */
  /* Rendering                                                           */
  /* ------------------------------------------------------------------ */

  function createChevronIcon() {
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("class", "docs-sub-chevron");
    svg.setAttribute("width", "12");
    svg.setAttribute("height", "12");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2.2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(svgNS, "path");
    path.setAttribute("d", "m9 6 6 6-6 6");
    svg.appendChild(path);
    return svg;
  }

  function applyStaticCopy() {
    if (!state.copy) return;
    const t = state.copy[state.lang];
    const links = state.copy.links || {};

    document.documentElement.lang = state.lang;

    const activeDoc = DOC_BY_ID.get(state.activeDocId);
    const activeEntry = activeDoc ? state.cache.get(getDocFileName(activeDoc, state.lang)) : null;
    const docTitle = activeEntry && activeEntry.title ? activeEntry.title : getDocLabel(activeDoc);
    document.title = docTitle ? `${docTitle} — ${t.docs.meta.title}` : t.docs.meta.title;

    const metaDesc = document.querySelector('meta[name="description"]');
    if (metaDesc && t.docs && t.docs.meta) {
      metaDesc.setAttribute("content", t.docs.meta.description);
    }

    document.querySelectorAll("[data-i18n]").forEach((node) => {
      const key = node.getAttribute("data-i18n");
      const value = getByPath(t, key);
      if (typeof value === "string") {
        node.textContent = value;
      }
    });

    const sidebar = document.getElementById("docs-sidebar");
    if (sidebar) sidebar.setAttribute("aria-label", t.docs.sidebarLabel);

    const closeBtn = document.getElementById("docs-sidebar-close");
    if (closeBtn) closeBtn.setAttribute("aria-label", t.docs.mobileClose);

    const searchInput = document.getElementById("docs-search-input");
    if (searchInput) {
      searchInput.placeholder = t.docs.searchPlaceholder;
      searchInput.setAttribute("aria-label", t.docs.searchLabel);
    }

    const searchClear = document.getElementById("docs-search-clear");
    if (searchClear) searchClear.setAttribute("aria-label", t.docs.searchClear);

    const headerGithubLink = document.getElementById("header-github");
    if (headerGithubLink) {
      if (links.repo) headerGithubLink.href = links.repo;
      if (t.nav && t.nav.github) {
        headerGithubLink.setAttribute("aria-label", t.nav.github);
        headerGithubLink.setAttribute("title", t.nav.github);
      }
    }

    if (t.nav) {
      document.querySelectorAll(".site-nav, #nav-drawer, .nav-drawer-links").forEach((node) => {
        if (t.nav.label) node.setAttribute("aria-label", t.nav.label);
      });
      const navToggle = document.getElementById("nav-toggle");
      if (navToggle) {
        const label = state.navDrawerOpen ? t.nav.menuClose : t.nav.menuOpen;
        if (label) navToggle.setAttribute("aria-label", label);
      }
      const navClose = document.getElementById("nav-drawer-close");
      if (navClose && t.nav.menuClose) {
        navClose.setAttribute("aria-label", t.nav.menuClose);
      }
    }

    const footerNav = document.querySelector(".footer-columns");
    if (footerNav && t.footer && t.footer.navLabel) {
      footerNav.setAttribute("aria-label", t.footer.navLabel);
    }

    const licenseLink = document.getElementById("footer-license");
    if (licenseLink && links.license) licenseLink.href = links.license;

    const sourceLink = document.getElementById("footer-source");
    if (sourceLink && links.repo) sourceLink.href = links.repo;

    updateArticleChromeLabels();
  }

  function updateArticleChromeLabels() {
    if (!state.copy) return;
    const t = state.copy[state.lang].docs;
    const article = document.getElementById("docs-article");
    if (!article) return;

    article.querySelectorAll(".docs-code-copy").forEach((btn) => {
      if (!btn.classList.contains("is-copied")) {
        btn.textContent = t.copyCode;
      }
    });

    article.querySelectorAll(".docs-heading-anchor").forEach((anchor) => {
      const title = anchor.getAttribute("data-heading-title") || "";
      anchor.setAttribute("aria-label", formatTemplate(t.headingLink, { title }));
      anchor.setAttribute("title", formatTemplate(t.headingLink, { title }));
    });
  }

  function groupHeadingsH2H3(headings) {
    const sections = [];
    let current = null;
    headings.forEach((h) => {
      if (h.level === 2) {
        current = { h2: h, children: [] };
        sections.push(current);
      } else if (h.level === 3) {
        if (!current) {
          current = { h2: null, children: [] };
          sections.push(current);
        }
        current.children.push(h);
      }
    });
    return sections;
  }

  function findParentH2Id(headings, headingId) {
    if (!headingId) return null;
    let lastH2 = null;
    for (let i = 0; i < headings.length; i += 1) {
      const h = headings[i];
      if (h.level === 2) lastH2 = h.id;
      if (h.id === headingId) return lastH2;
    }
    return null;
  }

  function renderSidebar() {
    if (!state.copy) return;
    const navEl = document.getElementById("docs-nav");
    if (!navEl) return;

    const td = state.copy[state.lang].docs;
    navEl.textContent = "";

    const groups = [
      { key: "howItWorks", title: td.groups.howItWorks, showEnglishTag: false },
      { key: "userGuide", title: td.groups.userGuide, showEnglishTag: false },
      {
        key: "developers",
        title: td.groups.developers,
        showEnglishTag: state.lang === "es" && Boolean(td.englishOnlyTag),
      },
    ];

    groups.forEach((group) => {
      const groupDocs = DOCS.filter((d) => d.group === group.key);
      const section = el("div", "docs-group");

      if (group.key === "developers") {
        const head = el("div", "docs-group-head");
        head.appendChild(el("span", "docs-group-label", group.title));
        if (group.showEnglishTag) {
          head.appendChild(el("span", "docs-lang-tag", td.englishOnlyTag));
        }
        section.appendChild(head);
      }

      const ul = el("ul", "docs-doc-list");

      groupDocs.forEach((doc) => {
        const li = document.createElement("li");
        const isActive = doc.id === state.activeDocId;
        const link = el(
          "a",
          `docs-doc-link${isActive ? " is-active" : ""}${doc.isDev ? " is-dev" : ""}`,
          getDocLabel(doc)
        );
        link.href = buildHash(doc.id, null);
        if (isActive) link.setAttribute("aria-current", "page");
        li.appendChild(link);

        // Show headings sub-index under the active doc
        const cached = state.cache.get(getDocFileName(doc, state.lang));
        const shouldShowSub =
          isActive &&
          cached &&
          cached.status === "ready" &&
          cached.headings.length > 0;

        if (shouldShowSub) {
          const subList = el("ul", "docs-subindex");
          if (doc.subIndexMode === "h2-h3") {
            const grouped = groupHeadingsH2H3(cached.headings);
            const activeH2Id = isActive ? findParentH2Id(cached.headings, state.activeHeadingId) : null;

            grouped.forEach((sec) => {
              if (!sec.h2) return;
              const subLi = document.createElement("li");
              const row = el("div", "docs-sub-row");
              const sectionKey = `${doc.id}:${sec.h2.id}`;
              const hasChildren = sec.children.length > 0;
              const isExpanded =
                hasChildren &&
                (state.expandedSections.has(sectionKey) || (isActive && activeH2Id === sec.h2.id));

              if (hasChildren) {
                const toggle = el("button", "docs-sub-toggle");
                toggle.type = "button";
                toggle.setAttribute("aria-expanded", isExpanded ? "true" : "false");
                toggle.setAttribute(
                  "aria-label",
                  formatTemplate(isExpanded ? td.collapseSection : td.expandSection, {
                    title: sec.h2.text,
                  })
                );
                toggle.appendChild(createChevronIcon());
                toggle.addEventListener("click", () => {
                  const currentlyOpen = toggle.getAttribute("aria-expanded") === "true";
                  const nextOpen = !currentlyOpen;
                  if (nextOpen) {
                    state.expandedSections.add(sectionKey);
                  } else {
                    state.expandedSections.delete(sectionKey);
                  }
                  toggle.setAttribute("aria-expanded", nextOpen ? "true" : "false");
                  toggle.setAttribute(
                    "aria-label",
                    formatTemplate(nextOpen ? td.collapseSection : td.expandSection, {
                      title: sec.h2.text,
                    })
                  );
                  const wrap = subLi.querySelector(".docs-sub-children-wrap");
                  if (wrap) wrap.classList.toggle("is-open", nextOpen);
                });
                row.appendChild(toggle);
              }

              const h2Active = isActive && state.activeHeadingId === sec.h2.id;
              const h2Link = el(
                "a",
                `docs-sub-link${h2Active ? " is-active" : ""}`,
                sec.h2.text
              );
              h2Link.href = buildHash(doc.id, sec.h2.id);
              h2Link.setAttribute("data-sub-heading", `${doc.id}/${sec.h2.id}`);
              row.appendChild(h2Link);
              subLi.appendChild(row);

              if (hasChildren) {
                const wrap = el("div", `docs-sub-children-wrap${isExpanded ? " is-open" : ""}`);
                wrap.setAttribute("data-section-key", sectionKey);
                const inner = el("div", "docs-sub-children-inner");
                const childUl = el("ul", "docs-sub-children");
                sec.children.forEach((h3) => {
                  const childLi = document.createElement("li");
                  const h3Active = isActive && state.activeHeadingId === h3.id;
                  const h3Link = el(
                    "a",
                    `docs-sub-link${h3Active ? " is-active" : ""}`,
                    h3.text
                  );
                  h3Link.href = buildHash(doc.id, h3.id);
                  h3Link.setAttribute("data-sub-heading", `${doc.id}/${h3.id}`);
                  childLi.appendChild(h3Link);
                  childUl.appendChild(childLi);
                });
                inner.appendChild(childUl);
                wrap.appendChild(inner);
                subLi.appendChild(wrap);
              }

              subList.appendChild(subLi);
            });
          } else {
            cached.headings
              .filter((h) => h.level === 2)
              .forEach((h2) => {
                const subLi = document.createElement("li");
                const h2Active = isActive && state.activeHeadingId === h2.id;
                const h2Link = el(
                  "a",
                  `docs-sub-link${h2Active ? " is-active" : ""}`,
                  h2.text
                );
                h2Link.href = buildHash(doc.id, h2.id);
                h2Link.setAttribute("data-sub-heading", `${doc.id}/${h2.id}`);
                subLi.appendChild(h2Link);
                subList.appendChild(subLi);
              });
          }

          if (subList.childElementCount > 0) {
            li.appendChild(subList);
          }
        }

        ul.appendChild(li);
      });

      section.appendChild(ul);
      navEl.appendChild(section);
    });
  }

  function renderToc(entry) {
    const aside = document.getElementById("docs-toc-aside");
    const list = document.getElementById("docs-toc-list");
    if (!aside || !list) return;

    list.textContent = "";
    if (!entry || entry.status !== "ready" || !entry.headings.length) {
      aside.hidden = true;
      return;
    }

    entry.headings.forEach((h) => {
      const li = document.createElement("li");
      const a = el(
        "a",
        `docs-toc-link${h.level === 3 ? " is-h3" : ""}${state.activeHeadingId === h.id ? " is-active" : ""}`,
        h.text
      );
      a.href = buildHash(entry.docId, h.id);
      a.setAttribute("data-toc-heading", h.id);
      li.appendChild(a);
      list.appendChild(li);
    });

    aside.hidden = false;
  }

  function renderMetaBar(doc, entry) {
    const bar = document.getElementById("docs-meta-bar");
    const refBadge = document.getElementById("docs-ref-badge");
    const enNotice = document.getElementById("docs-en-notice");
    const sourceLink = document.getElementById("docs-source-link");
    if (!bar || !refBadge || !enNotice || !sourceLink) return;

    if (!entry || entry.status !== "ready") {
      bar.hidden = true;
      return;
    }

    const td = state.copy[state.lang].docs;
    refBadge.textContent =
      entry.ref === FALLBACK_REF
        ? td.refMain
        : formatTemplate(td.refTag, { ref: entry.ref });

    if (doc.isDev && state.lang === "es" && td.englishOnlyNote) {
      enNotice.textContent = td.englishOnlyNote;
      enNotice.hidden = false;
    } else {
      enNotice.textContent = "";
      enNotice.hidden = true;
    }

    sourceLink.href = githubBlobUrl(entry.ref, `docs/${entry.fileName}`);
    bar.hidden = false;
  }

  function renderPager(doc) {
    const pager = document.getElementById("docs-pager");
    if (!pager || !state.copy) return;

    const td = state.copy[state.lang].docs;
    const idx = DOCS.findIndex((d) => d.id === doc.id);
    const prevDoc = idx > 0 ? DOCS[idx - 1] : null;
    const nextDoc = idx >= 0 && idx < DOCS.length - 1 ? DOCS[idx + 1] : null;

    pager.textContent = "";
    if (!prevDoc && !nextDoc) {
      pager.hidden = true;
      return;
    }

    if (prevDoc) {
      const a = el("a", "docs-pager-link is-prev");
      a.href = buildHash(prevDoc.id, null);
      a.appendChild(el("span", "docs-pager-dir", td.prevDoc));
      a.appendChild(el("span", "docs-pager-title", getDocLabel(prevDoc)));
      pager.appendChild(a);
    }

    if (nextDoc) {
      const a = el("a", `docs-pager-link is-next${!prevDoc ? " is-only-next" : ""}`);
      a.href = buildHash(nextDoc.id, null);
      a.appendChild(el("span", "docs-pager-dir", td.nextDoc));
      a.appendChild(el("span", "docs-pager-title", getDocLabel(nextDoc)));
      pager.appendChild(a);
    }

    pager.hidden = false;
  }

  function renderError(doc, errResult) {
    const loadingEl = document.getElementById("docs-loading");
    const errorEl = document.getElementById("docs-error");
    const articleEl = document.getElementById("docs-article");
    const pagerEl = document.getElementById("docs-pager");
    const metaBar = document.getElementById("docs-meta-bar");
    const tocAside = document.getElementById("docs-toc-aside");

    if (loadingEl) loadingEl.hidden = true;
    if (articleEl) articleEl.hidden = true;
    if (pagerEl) pagerEl.hidden = true;
    if (metaBar) metaBar.hidden = true;
    if (tocAside) tocAside.hidden = true;

    if (!errorEl || !state.copy) return;
    const td = state.copy[state.lang].docs;
    const fileName = (errResult && errResult.fileName) || getDocFileName(doc, state.lang);
    const ref = (errResult && errResult.ref) || FALLBACK_REF;

    const titleEl = document.getElementById("docs-error-title");
    const bodyEl = document.getElementById("docs-error-body");
    const githubLink = document.getElementById("docs-error-github");

    if (titleEl) titleEl.textContent = td.errorTitle;
    if (bodyEl) bodyEl.textContent = formatTemplate(td.errorBody, { file: fileName });
    if (githubLink) {
      githubLink.textContent = formatTemplate(td.errorGithubLink, { file: fileName });
      githubLink.href = githubBlobUrl(ref, `docs/${fileName}`);
    }

    errorEl.hidden = false;
  }

  function updateMobileCurrentTitle(doc, entry) {
    const mobileCurrent = document.getElementById("docs-mobile-current");
    if (!mobileCurrent) return;
    mobileCurrent.textContent =
      entry && entry.status === "ready" && entry.title ? entry.title : getDocLabel(doc);
  }

  /* ------------------------------------------------------------------ */
  /* Search                                                              */
  /* ------------------------------------------------------------------ */

  function appendHighlightedText(container, text, queryNorm) {
    if (!queryNorm) {
      container.textContent = text;
      return;
    }

    // Find match position in accent-folded text while preserving original characters
    const normChars = [];
    const indexMap = [];
    for (let i = 0; i < text.length; i += 1) {
      const folded = text[i].normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
      for (let j = 0; j < folded.length; j += 1) {
        normChars.push(folded[j]);
        indexMap.push(i);
      }
    }
    const foldedStr = normChars.join("");
    const matchStart = foldedStr.indexOf(queryNorm);
    if (matchStart < 0) {
      container.textContent = text;
      return;
    }

    const origStart = indexMap[matchStart];
    const origEnd = indexMap[Math.min(matchStart + queryNorm.length - 1, indexMap.length - 1)] + 1;

    if (origStart > 0) {
      container.appendChild(document.createTextNode(text.slice(0, origStart)));
    }
    const mark = document.createElement("mark");
    mark.textContent = text.slice(origStart, origEnd);
    container.appendChild(mark);
    if (origEnd < text.length) {
      container.appendChild(document.createTextNode(text.slice(origEnd)));
    }
  }

  function getLoadedEntriesForLang() {
    const loaded = [];
    DOCS.forEach((doc) => {
      const fileName = getDocFileName(doc, state.lang);
      const entry = state.cache.get(fileName);
      if (entry && entry.status === "ready") {
        loaded.push({ doc, entry });
      }
    });
    return loaded;
  }

  function renderSearch() {
    if (!state.copy) return;
    const td = state.copy[state.lang].docs;
    const clearBtn = document.getElementById("docs-search-clear");
    const scopeEl = document.getElementById("docs-search-scope");
    const resultsEl = document.getElementById("docs-search-results");
    const navEl = document.getElementById("docs-nav");

    const rawQuery = state.searchQuery;
    const queryNorm = normalizeSearch(rawQuery);

    if (clearBtn) clearBtn.hidden = rawQuery.length === 0;

    if (!queryNorm) {
      if (scopeEl) scopeEl.hidden = true;
      if (resultsEl) {
        resultsEl.hidden = true;
        resultsEl.textContent = "";
      }
      if (navEl) navEl.hidden = false;
      return;
    }

    const loaded = getLoadedEntriesForLang();
    if (scopeEl) {
      const tmpl = loaded.length === 1 ? td.searchScopeOne : td.searchScopeMany;
      scopeEl.textContent = formatTemplate(tmpl, { count: loaded.length });
      scopeEl.hidden = false;
    }

    if (navEl) navEl.hidden = true;
    if (!resultsEl) return;

    resultsEl.textContent = "";
    resultsEl.hidden = false;

    const groupedResults = [];

    // Search headings of loaded docs
    loaded.forEach(({ doc, entry }) => {
      const matches = entry.headings.filter((h) => h.normalized.includes(queryNorm));
      const titleMatches = normalizeSearch(getDocLabel(doc)).includes(queryNorm);
      if (matches.length > 0 || titleMatches) {
        groupedResults.push({
          doc,
          titleMatches,
          matches,
        });
      }
    });

    // Also include unloaded docs whose own title matches the query
    const loadedIds = new Set(loaded.map((item) => item.doc.id));
    DOCS.forEach((doc) => {
      if (loadedIds.has(doc.id)) return;
      if (normalizeSearch(getDocLabel(doc)).includes(queryNorm)) {
        groupedResults.push({
          doc,
          titleMatches: true,
          matches: [],
        });
      }
    });

    if (groupedResults.length === 0) {
      resultsEl.appendChild(el("p", "docs-search-empty", td.searchEmpty));
      return;
    }

    groupedResults.forEach(({ doc, titleMatches, matches }) => {
      const groupWrap = el("div", "docs-search-group");
      groupWrap.appendChild(el("div", "docs-search-group-title", getDocLabel(doc)));
      const ul = el("ul", "docs-search-list");

      if (titleMatches && matches.length === 0) {
        const li = document.createElement("li");
        const a = el("a", "docs-search-link");
        a.href = buildHash(doc.id, null);
        appendHighlightedText(a, getDocLabel(doc), queryNorm);
        li.appendChild(a);
        ul.appendChild(li);
      }

      matches.forEach((h) => {
        const li = document.createElement("li");
        const a = el("a", `docs-search-link${h.level === 3 ? " is-sub" : ""}`);
        a.href = buildHash(doc.id, h.id);
        appendHighlightedText(a, h.text, queryNorm);
        li.appendChild(a);
        ul.appendChild(li);
      });

      groupWrap.appendChild(ul);
      resultsEl.appendChild(groupWrap);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Scrollspy & heading navigation                                      */
  /* ------------------------------------------------------------------ */

  function findHeadingElement(anchor) {
    if (!anchor) return null;
    const article = document.getElementById("docs-article");
    if (!article) return null;

    const exact = document.getElementById(anchor);
    if (exact && article.contains(exact)) return exact;

    const slugged = slugify(anchor);
    const bySlug = document.getElementById(slugged);
    if (bySlug && article.contains(bySlug)) return bySlug;

    const normTarget = normalizeSearch(anchor).replace(/[^a-z0-9]+/g, "");
    if (!normTarget) return null;

    const headings = article.querySelectorAll("h1[id], h2[id], h3[id], h4[id]");
    for (let i = 0; i < headings.length; i += 1) {
      const h = headings[i];
      const normId = normalizeSearch(h.id).replace(/[^a-z0-9]+/g, "");
      if (normId === normTarget) return h;
    }
    return null;
  }

  function highlightActiveHeading(headingId) {
    if (state.activeHeadingId === headingId) return;
    state.activeHeadingId = headingId;

    document.querySelectorAll("#docs-toc-list .docs-toc-link").forEach((link) => {
      link.classList.toggle("is-active", link.getAttribute("data-toc-heading") === headingId);
    });

    const targetKey = headingId ? `${state.activeDocId}/${headingId}` : null;
    document.querySelectorAll("#docs-nav .docs-sub-link").forEach((link) => {
      link.classList.toggle("is-active", link.getAttribute("data-sub-heading") === targetKey);
    });

    // Auto-expand the containing H2 group in User Guide when scrolling into it
    const activeDoc = DOC_BY_ID.get(state.activeDocId);
    if (activeDoc && activeDoc.subIndexMode === "h2-h3" && headingId) {
      const cached = state.cache.get(getDocFileName(activeDoc, state.lang));
      if (cached && cached.status === "ready") {
        const parentH2 = findParentH2Id(cached.headings, headingId);
        if (parentH2) {
          const sectionKey = `${activeDoc.id}:${parentH2}`;
          const wrap = document.querySelector(
            `#docs-nav .docs-sub-children-wrap[data-section-key="${CSS.escape(sectionKey)}"]`
          );
          if (wrap && !wrap.classList.contains("is-open")) {
            wrap.classList.add("is-open");
            const toggle = wrap.parentElement && wrap.parentElement.querySelector(".docs-sub-toggle");
            if (toggle) toggle.setAttribute("aria-expanded", "true");
          }
        }
      }
    }
  }

  function updateScrollSpy() {
    state.scrollRaf = 0;
    if (state.loadStatus !== "ready") return;
    const article = document.getElementById("docs-article");
    if (!article || article.hidden) return;

    const headings = Array.from(article.querySelectorAll("h2[id], h3[id]"));
    if (headings.length === 0) return;

    const threshold = 150;
    let activeId = headings[0].id;
    for (let i = 0; i < headings.length; i += 1) {
      const rect = headings[i].getBoundingClientRect();
      if (rect.top <= threshold) {
        activeId = headings[i].id;
      } else {
        break;
      }
    }
    highlightActiveHeading(activeId);
  }

  // "instant", not "auto": the site sets `scroll-behavior: smooth`, which "auto" would follow.
  function scrollToAnchor(anchor, instant) {
    if (!anchor) {
      window.scrollTo({
        top: 0,
        behavior: instant || prefersReducedMotion() ? "instant" : "smooth",
      });
      return;
    }

    const target = findHeadingElement(anchor);
    if (!target) return;

    highlightActiveHeading(target.id);
    target.scrollIntoView({
      behavior: instant || prefersReducedMotion() ? "instant" : "smooth",
      block: "start",
    });
  }

  /* ------------------------------------------------------------------ */
  /* Route controller                                                    */
  /* ------------------------------------------------------------------ */

  async function navigateToRoute(route, options) {
    const opts = options || {};
    const doc = DOC_BY_ID.get(route.docId) || DOC_BY_ID.get(DEFAULT_DOC_ID);
    const sameDocAlreadyRendered =
      !opts.forceReload &&
      state.loadStatus === "ready" &&
      state.activeDocId === doc.id &&
      state.activeFileName === getDocFileName(doc, state.lang);

    state.activeDocId = doc.id;
    state.activeAnchor = route.anchor;

    if (route.bareAnchor && route.anchor) {
      const canonical = buildHash(doc.id, route.anchor);
      if (window.location.hash !== canonical) {
        window.history.replaceState(null, "", canonical);
      }
    }

    if (sameDocAlreadyRendered) {
      const cached = state.cache.get(state.activeFileName);
      if (cached) {
        applyStaticCopy();
        renderMetaBar(doc, cached);
        renderPager(doc);
        updateMobileCurrentTitle(doc, cached);
        renderSidebar();
        renderToc(cached);
        renderSearch();
      }
      if (!opts.preserveScroll) {
        scrollToAnchor(route.anchor, false);
      }
      return;
    }

    const seq = ++state.loadSeq;
    state.loadStatus = "loading";
    state.activeHeadingId = null;

    const loadingEl = document.getElementById("docs-loading");
    const errorEl = document.getElementById("docs-error");
    const articleEl = document.getElementById("docs-article");
    const pagerEl = document.getElementById("docs-pager");
    const metaBar = document.getElementById("docs-meta-bar");
    const tocAside = document.getElementById("docs-toc-aside");

    const fileName = getDocFileName(doc, state.lang);
    const isCached = !opts.forceReload && state.cache.has(fileName);

    if (!isCached) {
      if (loadingEl) loadingEl.hidden = false;
      if (errorEl) errorEl.hidden = true;
      if (articleEl) articleEl.hidden = true;
      if (pagerEl) pagerEl.hidden = true;
      if (metaBar) metaBar.hidden = true;
      if (tocAside) tocAside.hidden = true;
    }

    updateMobileCurrentTitle(doc, null);
    renderSidebar();

    const result = await fetchDoc(doc, state.lang, { forceReload: opts.forceReload });
    if (seq !== state.loadSeq) return;

    if (result.status !== "ready") {
      state.loadStatus = "error";
      state.lastError = result;
      state.activeFileName = null;
      applyStaticCopy();
      renderError(doc, result);
      renderSidebar();
      return;
    }

    state.loadStatus = "ready";
    state.lastError = null;
    state.activeFileName = result.fileName;
    state.activeRef = result.ref;

    if (loadingEl) loadingEl.hidden = true;
    if (errorEl) errorEl.hidden = true;

    if (articleEl) {
      articleEl.innerHTML = result.html;
      articleEl.hidden = false;
    }

    applyStaticCopy();
    renderMetaBar(doc, result);
    renderPager(doc);
    updateMobileCurrentTitle(doc, result);

    if (route.anchor) {
      const target = findHeadingElement(route.anchor);
      if (target) {
        state.activeHeadingId = target.id;
      } else if (result.headings.length > 0) {
        state.activeHeadingId = result.headings[0].id;
      }
    } else if (result.headings.length > 0) {
      state.activeHeadingId = result.headings[0].id;
    }

    renderSidebar();
    renderToc(result);
    renderSearch();

    // Scroll after layout
    window.requestAnimationFrame(() => {
      if (seq !== state.loadSeq) return;
      scrollToAnchor(route.anchor, !opts.smooth);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Mobile drawer & header height sync                                  */
  /* ------------------------------------------------------------------ */

  function setDrawerOpen(open) {
    const sidebar = document.getElementById("docs-sidebar");
    const backdrop = document.getElementById("docs-backdrop");
    const toggle = document.getElementById("docs-menu-toggle");
    if (!sidebar || !backdrop || !toggle) return;

    if (open && state.navDrawerOpen) {
      setNavDrawerOpen(false);
    }

    state.drawerOpen = open;
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    sidebar.classList.toggle("is-open", open);

    if (open) {
      backdrop.hidden = false;
      window.requestAnimationFrame(() => {
        backdrop.classList.add("is-visible");
      });
      document.body.style.overflow = "hidden";
      const closeBtn = document.getElementById("docs-sidebar-close");
      if (closeBtn) closeBtn.focus();
    } else {
      backdrop.classList.remove("is-visible");
      if (!state.navDrawerOpen) document.body.style.overflow = "";
      window.setTimeout(() => {
        if (!state.drawerOpen) backdrop.hidden = true;
      }, prefersReducedMotion() ? 0 : 260);
    }
  }

  function setNavDrawerOpen(open, restoreFocus = false) {
    const drawer = document.getElementById("nav-drawer");
    const backdrop = document.getElementById("nav-backdrop");
    const toggle = document.getElementById("nav-toggle");
    if (!drawer || !backdrop || !toggle) return;

    if (open && state.drawerOpen) {
      setDrawerOpen(false);
    }

    state.navDrawerOpen = open;
    toggle.setAttribute("aria-expanded", open ? "true" : "false");

    const tNav = state.copy && state.copy[state.lang] && state.copy[state.lang].nav;
    if (tNav) {
      const label = open ? tNav.menuClose : tNav.menuOpen;
      if (label) toggle.setAttribute("aria-label", label);
    }

    drawer.classList.toggle("is-open", open);
    drawer.setAttribute("aria-hidden", open ? "false" : "true");
    drawer.inert = !open;

    if (open) {
      backdrop.hidden = false;
      window.requestAnimationFrame(() => {
        backdrop.classList.add("is-visible");
      });
      document.body.style.overflow = "hidden";
      const closeBtn = document.getElementById("nav-drawer-close");
      if (closeBtn) closeBtn.focus();
    } else {
      backdrop.classList.remove("is-visible");
      if (!state.drawerOpen) document.body.style.overflow = "";
      window.setTimeout(
        () => {
          if (!state.navDrawerOpen) backdrop.hidden = true;
        },
        prefersReducedMotion() ? 0 : 260
      );
      if (restoreFocus) toggle.focus();
    }
  }

  function observeHeaderHeight() {
    const header = document.querySelector(".site-header");
    if (!header) return;
    const update = () => {
      document.documentElement.style.setProperty("--docs-header-h", `${header.offsetHeight}px`);
    };
    update();
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(update);
      ro.observe(header);
    } else {
      window.addEventListener("resize", update);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Event bindings & init                                               */
  /* ------------------------------------------------------------------ */

  function bindEvents() {
    document.querySelectorAll("[data-lang-switch]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextLang = state.lang === "es" ? "en" : "es";
        state.lang = nextLang;
        saveLang(nextLang);
        state.expandedSections.clear();

        const doc = DOC_BY_ID.get(state.activeDocId) || DOC_BY_ID.get(DEFAULT_DOC_ID);
        // If switching language on a translated doc, heading slugs change -> reset anchor cleanly
        const keepAnchor = doc.isDev ? state.activeAnchor : null;
        if (!doc.isDev && state.activeAnchor) {
          window.history.replaceState(null, "", buildHash(doc.id, null));
        }

        applyStaticCopy();
        renderSearch();
        navigateToRoute(
          { docId: doc.id, anchor: keepAnchor, bareAnchor: false },
          { preserveScroll: doc.isDev }
        );
      });
    });

    window.addEventListener("hashchange", () => {
      const route = parseHash(window.location.hash);
      if (state.drawerOpen) setDrawerOpen(false);
      navigateToRoute(route, { smooth: true });
    });

    const searchInput = document.getElementById("docs-search-input");
    if (searchInput) {
      searchInput.addEventListener("input", () => {
        state.searchQuery = searchInput.value;
        renderSearch();
      });
      searchInput.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && state.searchQuery) {
          event.stopPropagation();
          state.searchQuery = "";
          searchInput.value = "";
          renderSearch();
        }
      });
    }

    const searchClear = document.getElementById("docs-search-clear");
    if (searchClear && searchInput) {
      searchClear.addEventListener("click", () => {
        state.searchQuery = "";
        searchInput.value = "";
        renderSearch();
        searchInput.focus();
      });
    }

    const menuToggle = document.getElementById("docs-menu-toggle");
    if (menuToggle) {
      menuToggle.addEventListener("click", () => setDrawerOpen(!state.drawerOpen));
    }

    const sidebarClose = document.getElementById("docs-sidebar-close");
    if (sidebarClose) {
      sidebarClose.addEventListener("click", () => {
        setDrawerOpen(false);
        if (menuToggle) menuToggle.focus();
      });
    }

    const backdrop = document.getElementById("docs-backdrop");
    if (backdrop) {
      backdrop.addEventListener("click", () => setDrawerOpen(false));
    }

    const sidebar = document.getElementById("docs-sidebar");
    if (sidebar) {
      sidebar.addEventListener("click", (event) => {
        const link = event.target.closest("a[href]");
        if (link && state.drawerOpen) {
          setDrawerOpen(false);
        }
      });
    }

    const navToggle = document.getElementById("nav-toggle");
    if (navToggle) {
      navToggle.addEventListener("click", () => setNavDrawerOpen(!state.navDrawerOpen));
    }

    const navDrawerClose = document.getElementById("nav-drawer-close");
    if (navDrawerClose) {
      navDrawerClose.addEventListener("click", () => setNavDrawerOpen(false, true));
    }

    const navBackdrop = document.getElementById("nav-backdrop");
    if (navBackdrop) {
      navBackdrop.addEventListener("click", () => setNavDrawerOpen(false));
    }

    const navDrawer = document.getElementById("nav-drawer");
    if (navDrawer) {
      navDrawer.addEventListener("click", (event) => {
        const link = event.target.closest("a[href]");
        if (link && state.navDrawerOpen) {
          setNavDrawerOpen(false);
        }
      });
    }

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && state.navDrawerOpen) {
        setNavDrawerOpen(false, true);
      } else if (event.key === "Escape" && state.drawerOpen) {
        setDrawerOpen(false);
        if (menuToggle) menuToggle.focus();
      }
    });

    const desktopMedia = window.matchMedia("(min-width: 1100px)");
    const onDesktopChange = (e) => {
      if (e.matches && state.drawerOpen) setDrawerOpen(false);
      if (e.matches && state.navDrawerOpen) setNavDrawerOpen(false);
    };
    if (typeof desktopMedia.addEventListener === "function") {
      desktopMedia.addEventListener("change", onDesktopChange);
    }

    const retryBtn = document.getElementById("docs-error-retry");
    if (retryBtn) {
      retryBtn.addEventListener("click", () => {
        navigateToRoute(
          { docId: state.activeDocId, anchor: state.activeAnchor, bareAnchor: false },
          { forceReload: true }
        );
      });
    }

    // Copy button delegation on code blocks
    const article = document.getElementById("docs-article");
    if (article) {
      article.addEventListener("click", async (event) => {
        const btn = event.target.closest(".docs-code-copy");
        if (!btn) return;
        const block = btn.closest(".docs-code-block");
        const code = block && block.querySelector("pre code");
        if (!code) return;
        const text = code.textContent || "";
        try {
          await navigator.clipboard.writeText(text);
          const td = state.copy[state.lang].docs;
          btn.textContent = td.copiedCode;
          btn.classList.add("is-copied");
          window.setTimeout(() => {
            btn.classList.remove("is-copied");
            btn.textContent = state.copy[state.lang].docs.copyCode;
          }, 1800);
        } catch {
          // Clipboard permission unavailable
        }
      });
    }

    window.addEventListener(
      "scroll",
      () => {
        if (!state.scrollRaf) {
          state.scrollRaf = window.requestAnimationFrame(updateScrollSpy);
        }
      },
      { passive: true }
    );
  }

  async function init() {
    state.lang = detectInitialLang();
    observeHeaderHeight();
    bindEvents();

    try {
      const response = await fetch("./copy.json");
      if (!response.ok) throw new Error(`copy.json ${response.status}`);
      state.copy = await response.json();
      if (state.copy && state.copy.repo) {
        state.repo = state.copy.repo;
      }
    } catch {
      return;
    }

    applyStaticCopy();
    ensureReleaseTag();

    const initialRoute = parseHash(window.location.hash);
    if (!window.location.hash) {
      window.history.replaceState(null, "", buildHash(initialRoute.docId, initialRoute.anchor));
    }
    navigateToRoute(initialRoute);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
