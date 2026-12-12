(() => {
  "use strict";

  const STORAGE_KEY = "cobalt-lang";
  const TABS = ["windows", "mac", "linux"];

  const state = {
    copy: null,
    changelog: null,
    lang: "en",
    os: "other",
    isIntelMac: false,
    activeTab: "windows",
    openFaq: new Set(),
    release: {
      status: "loading", // "loading" | "ready" | "error"
      version: null,
      assets: null,
    },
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

  function formatSizeMb(bytes, t) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "";
    const mb = bytes / (1024 * 1024);
    let formatted;
    try {
      formatted = new Intl.NumberFormat(state.lang, {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }).format(mb);
    } catch {
      formatted = mb.toFixed(1);
    }
    return formatTemplate(t.download.size, { size: formatted });
  }

  function formatReleaseDate(isoDate) {
    if (!isoDate) return "";
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(isoDate));
    if (!match) return String(isoDate);
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    try {
      return new Intl.DateTimeFormat(state.lang, {
        year: "numeric",
        month: "long",
        day: "numeric",
        timeZone: "UTC",
      }).format(date);
    } catch {
      return isoDate;
    }
  }

  function readStoredLang() {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === "es" || saved === "en") return saved;
    } catch {
      // Storage unavailable (private mode or policy)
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

  function detectOS() {
    const uad = navigator.userAgentData;
    if (uad) {
      if (uad.mobile) return "other";
      const platform = String(uad.platform || "").toLowerCase();
      if (platform.includes("win")) return "windows";
      if (platform.includes("mac")) return "mac";
      if (platform.includes("linux") && !platform.includes("android")) return "linux";
    }

    const ua = String(navigator.userAgent || "");
    if (/android|iphone|ipad|ipod/i.test(ua)) return "other";
    if (/windows|win32|win64/i.test(ua)) return "windows";
    if (/macintosh|mac os x/i.test(ua)) return "mac";
    if (/linux|x11/i.test(ua)) return "linux";
    return "other";
  }

  async function detectIntelMac() {
    if (state.os !== "mac") return;
    const uad = navigator.userAgentData;
    if (!uad || typeof uad.getHighEntropyValues !== "function") return;
    try {
      const info = await uad.getHighEntropyValues(["architecture"]);
      if (String(info.architecture || "").toLowerCase() === "x86") {
        state.isIntelMac = true;
        if (state.copy) renderHeroDownload();
      }
    } catch {
      // High-entropy hint denied or unsupported
    }
  }

  function parseReleaseAssets(assets) {
    const mapped = {
      windows: null,
      mac: null,
      linux: {
        deb: null,
        rpm: null,
        appImage: null,
      },
    };

    if (!Array.isArray(assets)) return mapped;

    for (const asset of assets) {
      if (!asset || typeof asset.name !== "string" || typeof asset.browser_download_url !== "string") {
        continue;
      }
      const name = asset.name;
      const lower = name.toLowerCase();
      const url = asset.browser_download_url;
      const size = Number(asset.size) || 0;

      // Ignore updater archives, detached signatures, and update manifest
      if (lower === "latest.json" || lower.endsWith(".sig") || lower.endsWith(".tar.gz")) {
        continue;
      }

      if (lower.endsWith("-setup.exe") && !mapped.windows) {
        mapped.windows = { name, url, size };
      } else if (lower.endsWith(".dmg") && !mapped.mac) {
        mapped.mac = { name, url, size };
      } else if (lower.endsWith(".deb") && !mapped.linux.deb) {
        mapped.linux.deb = { name, url, size };
      } else if (lower.endsWith(".rpm") && !mapped.linux.rpm) {
        mapped.linux.rpm = { name, url, size };
      } else if (lower.endsWith(".appimage") && !mapped.linux.appImage) {
        mapped.linux.appImage = { name, url, size };
      }
    }

    return mapped;
  }

  function hasAnyAsset(mapped) {
    if (!mapped) return false;
    return Boolean(
      mapped.windows ||
        mapped.mac ||
        mapped.linux.deb ||
        mapped.linux.rpm ||
        mapped.linux.appImage
    );
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function createChevronSvg() {
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("class", "faq-chevron");
    svg.setAttribute("width", "18");
    svg.setAttribute("height", "18");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(svgNS, "path");
    path.setAttribute("d", "m6 9 6 6 6-6");
    svg.appendChild(path);
    return svg;
  }

  /* ------------------------------------------------------------------ */
  /* Renderers                                                           */
  /* ------------------------------------------------------------------ */

  function applyStaticCopy() {
    const t = state.copy[state.lang];
    const links = state.copy.links || {};

    document.documentElement.lang = state.lang;
    document.title = t.meta.title;

    const metaDesc = document.querySelector('meta[name="description"]');
    if (metaDesc) metaDesc.setAttribute("content", t.meta.description);

    document.querySelectorAll("[data-i18n]").forEach((node) => {
      const key = node.getAttribute("data-i18n");
      const value = getByPath(t, key);
      if (typeof value === "string") {
        node.textContent = value;
      }
    });

    const demoImg = document.getElementById("demo-image");
    if (demoImg) demoImg.alt = t.demo.alt;

    const fallbackLink = document.getElementById("download-fallback-link");
    if (fallbackLink && links.releases) fallbackLink.href = links.releases;

    const bugLink = document.getElementById("report-bug");
    if (bugLink && links.bug) bugLink.href = links.bug;

    const ideaLink = document.getElementById("report-idea");
    if (ideaLink && links.idea) ideaLink.href = links.idea;

    const licenseLink = document.getElementById("footer-license");
    if (licenseLink && links.license) licenseLink.href = links.license;

    const sourceLink = document.getElementById("footer-source");
    if (sourceLink && links.repo) sourceLink.href = links.repo;
  }

  function renderHow() {
    const t = state.copy[state.lang];
    const container = document.getElementById("how-steps");
    if (!container) return;
    container.textContent = "";

    t.how.steps.forEach((step, idx) => {
      const li = el("li", "step-card");
      li.appendChild(el("span", "step-index", String(idx + 1).padStart(2, "0")));
      li.appendChild(el("h3", "card-title", step.title));
      li.appendChild(el("p", "card-body", step.body));
      container.appendChild(li);
    });
  }

  function renderWhy() {
    const t = state.copy[state.lang];

    const pointsEl = document.getElementById("why-points");
    if (pointsEl) {
      pointsEl.textContent = "";
      t.why.points.forEach((point) => {
        const li = el("li", "point-card");
        li.appendChild(el("h3", "card-title", point.title));
        li.appendChild(el("p", "card-body", point.body));
        pointsEl.appendChild(li);
      });
    }

    const compareEl = document.getElementById("why-compare");
    if (compareEl) {
      compareEl.textContent = "";
      t.why.compare.forEach((item) => {
        const li = el("li", "compare-card");
        li.appendChild(el("h4", "card-title", item.title));
        li.appendChild(el("p", "card-body", item.body));
        compareEl.appendChild(li);
      });
    }
  }

  function renderHeroDownload() {
    const t = state.copy[state.lang];
    const cta = document.getElementById("hero-cta");
    const ctaLabel = document.getElementById("hero-cta-label");
    const ctaSize = document.getElementById("hero-cta-size");
    const versionBadge = document.getElementById("hero-version");
    const intelNote = document.getElementById("hero-intel-note");

    if (!cta || !ctaLabel || !ctaSize || !versionBadge || !intelNote) return;

    // Version pill
    if (state.release.status === "ready" && state.release.version) {
      versionBadge.textContent = formatTemplate(t.hero.version, {
        version: state.release.version,
      });
      versionBadge.hidden = false;
    } else {
      versionBadge.hidden = true;
    }

    // Intel Mac note right under hero CTA for macOS visitors
    intelNote.hidden = state.os !== "mac";

    const osNames = {
      windows: t.download.windows,
      mac: t.download.mac,
      linux: t.download.linux,
    };

    const osName = osNames[state.os] || null;
    ctaLabel.textContent = osName ? formatTemplate(t.hero.cta, { os: osName }) : t.hero.ctaGeneric;

    let directAsset = null;
    if (state.release.status === "ready" && state.release.assets) {
      if (state.os === "windows" && state.release.assets.windows) {
        directAsset = state.release.assets.windows;
      } else if (state.os === "mac" && !state.isIntelMac && state.release.assets.mac) {
        directAsset = state.release.assets.mac;
      }
    }

    if (directAsset) {
      cta.href = directAsset.url;
      const sizeText = formatSizeMb(directAsset.size, t);
      ctaSize.textContent = sizeText;
      ctaSize.hidden = !sizeText;
    } else {
      cta.href = "#download";
      ctaSize.textContent = "";
      ctaSize.hidden = true;
    }
  }

  function createInstallerRow(label, asset, t) {
    const li = document.createElement("li");
    const a = el("a", "installer-link");
    a.href = asset.url;
    a.appendChild(el("span", "installer-label", label));
    const sizeText = formatSizeMb(asset.size, t);
    if (sizeText) {
      a.appendChild(el("span", "installer-size", sizeText));
    }
    li.appendChild(a);
    return li;
  }

  function renderDownloads() {
    const t = state.copy[state.lang];
    const statusEl = document.getElementById("download-status");
    const fallbackEl = document.getElementById("download-fallback");
    const gridEl = document.getElementById("download-grid");

    if (!statusEl || !fallbackEl || !gridEl) return;

    if (state.release.status === "loading") {
      statusEl.textContent = t.download.loading;
      statusEl.hidden = false;
      fallbackEl.hidden = true;
      gridEl.hidden = true;
      return;
    }

    if (state.release.status === "error" || !state.release.assets) {
      statusEl.textContent = "";
      statusEl.hidden = true;
      fallbackEl.hidden = false;
      gridEl.hidden = true;
      return;
    }

    if (state.release.version) {
      statusEl.textContent = formatTemplate(t.hero.version, { version: state.release.version });
      statusEl.hidden = false;
    } else {
      statusEl.textContent = "";
      statusEl.hidden = true;
    }

    fallbackEl.hidden = true;
    gridEl.hidden = false;
    gridEl.textContent = "";

    const assets = state.release.assets;
    const releasesUrl = state.copy.links.releases;

    const cards = [
      {
        id: "windows",
        title: t.download.windows,
        items: assets.windows ? [{ label: t.download.windowsFile, asset: assets.windows }] : [],
        note: null,
      },
      {
        id: "mac",
        title: t.download.mac,
        items: assets.mac ? [{ label: t.download.macFile, asset: assets.mac }] : [],
        note: t.download.intelMac,
      },
      {
        id: "linux",
        title: t.download.linux,
        items: [
          assets.linux.deb ? { label: t.download.linuxDeb, asset: assets.linux.deb } : null,
          assets.linux.rpm ? { label: t.download.linuxRpm, asset: assets.linux.rpm } : null,
          assets.linux.appImage
            ? { label: t.download.linuxAppImage, asset: assets.linux.appImage }
            : null,
        ].filter(Boolean),
        note: null,
      },
    ];

    cards.forEach((card) => {
      const isRec = card.id === state.os;
      const article = el("article", isRec ? "os-card is-recommended" : "os-card");

      const head = el("div", "os-card-head");
      head.appendChild(el("h3", "os-card-title", card.title));
      if (isRec) {
        head.appendChild(el("span", "badge badge-recommended", t.download.recommended));
      }
      article.appendChild(head);

      const list = el("ul", "installer-list");
      if (card.items.length > 0) {
        card.items.forEach(({ label, asset }) => {
          list.appendChild(createInstallerRow(label, asset, t));
        });
      } else {
        const li = document.createElement("li");
        const fallbackA = el("a", "installer-link", t.download.fallbackLink);
        fallbackA.href = releasesUrl;
        fallbackA.target = "_blank";
        fallbackA.rel = "noopener noreferrer";
        li.appendChild(fallbackA);
        list.appendChild(li);
      }
      article.appendChild(list);

      if (card.note) {
        article.appendChild(el("p", "os-note", card.note));
      }

      gridEl.appendChild(article);
    });
  }

  function renderInstallStepContent(li, text) {
    const cmdIndex = text.indexOf("sudo ");
    if (cmdIndex > 0) {
      const wrap = document.createElement("span");
      wrap.appendChild(document.createTextNode(text.slice(0, cmdIndex)));
      wrap.appendChild(el("code", "inline-code", text.slice(cmdIndex)));
      li.appendChild(wrap);
    } else {
      li.appendChild(el("span", null, text));
    }
  }

  function renderInstallGuide() {
    const t = state.copy[state.lang];
    TABS.forEach((osKey) => {
      const listEl = document.getElementById(`install-list-${osKey}`);
      if (!listEl) return;
      listEl.textContent = "";
      (t.install[osKey] || []).forEach((stepText) => {
        const li = document.createElement("li");
        renderInstallStepContent(li, stepText);
        listEl.appendChild(li);
      });
    });
  }

  function selectInstallTab(tabKey, moveFocus = false) {
    if (!TABS.includes(tabKey)) return;
    state.activeTab = tabKey;

    TABS.forEach((key) => {
      const btn = document.getElementById(`tab-${key}`);
      const panel = document.getElementById(`panel-${key}`);
      const active = key === tabKey;
      if (btn) {
        btn.setAttribute("aria-selected", active ? "true" : "false");
        btn.tabIndex = active ? 0 : -1;
        if (active && moveFocus) btn.focus();
      }
      if (panel) {
        panel.hidden = !active;
      }
    });
  }

  function renderPrivacyAndRequirements() {
    const t = state.copy[state.lang];

    const privacyList = document.getElementById("privacy-items");
    if (privacyList) {
      privacyList.textContent = "";
      t.privacy.items.forEach((item) => {
        privacyList.appendChild(el("li", null, item));
      });
    }

    const reqList = document.getElementById("requirements-items");
    if (reqList) {
      reqList.textContent = "";
      t.requirements.items.forEach((item) => {
        reqList.appendChild(el("li", null, item));
      });
    }
  }

  function renderFaq() {
    const t = state.copy[state.lang];
    const container = document.getElementById("faq-list");
    if (!container) return;
    container.textContent = "";

    const items = t.faq.items || [];
    items.forEach((item, index) => {
      const isOpen = state.openFaq.has(index);
      const wrap = el("div", "faq-item");

      const heading = el("h3", "faq-heading");
      const btn = el("button", "faq-trigger");
      btn.type = "button";
      btn.id = `faq-trigger-${index}`;
      btn.setAttribute("aria-expanded", isOpen ? "true" : "false");
      btn.setAttribute("aria-controls", `faq-panel-${index}`);
      btn.appendChild(el("span", null, item.q));
      btn.appendChild(createChevronSvg());

      const panel = el("div", "faq-panel");
      panel.id = `faq-panel-${index}`;
      panel.setAttribute("role", "region");
      panel.setAttribute("aria-labelledby", btn.id);
      panel.setAttribute("aria-hidden", isOpen ? "false" : "true");
      panel.setAttribute("data-open", isOpen ? "true" : "false");

      const panelInner = el("div", "faq-panel-inner");
      panelInner.appendChild(el("p", "faq-answer", item.a));
      panel.appendChild(panelInner);

      btn.addEventListener("click", () => {
        const nextOpen = !state.openFaq.has(index);
        if (nextOpen) {
          state.openFaq.add(index);
        } else {
          state.openFaq.delete(index);
        }
        btn.setAttribute("aria-expanded", nextOpen ? "true" : "false");
        panel.setAttribute("aria-hidden", nextOpen ? "false" : "true");
        panel.setAttribute("data-open", nextOpen ? "true" : "false");
      });

      btn.addEventListener("keydown", (event) => {
        const triggers = Array.from(container.querySelectorAll(".faq-trigger"));
        const pos = triggers.indexOf(btn);
        if (event.key === "ArrowDown") {
          event.preventDefault();
          triggers[(pos + 1) % triggers.length].focus();
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          triggers[(pos - 1 + triggers.length) % triggers.length].focus();
        } else if (event.key === "Home") {
          event.preventDefault();
          triggers[0].focus();
        } else if (event.key === "End") {
          event.preventDefault();
          triggers[triggers.length - 1].focus();
        }
      });

      heading.appendChild(btn);
      wrap.appendChild(heading);
      wrap.appendChild(panel);
      container.appendChild(wrap);
    });
  }

  function renderNews() {
    const section = document.getElementById("news");
    const container = document.getElementById("news-list");
    const navLink = document.querySelector('.site-nav a[href="#news"]');
    if (!section || !container) return;

    const releases =
      state.changelog && Array.isArray(state.changelog.releases) ? state.changelog.releases : [];

    if (releases.length === 0) {
      section.hidden = true;
      if (navLink) navLink.hidden = true;
      return;
    }

    section.hidden = false;
    if (navLink) navLink.hidden = false;
    container.textContent = "";

    const t = state.copy[state.lang];

    releases.forEach((rel) => {
      const card = el("article", "release-card");

      const header = el("div", "release-header");
      header.appendChild(
        el("h3", "release-version", formatTemplate(t.hero.version, { version: rel.version }))
      );

      if (rel.date) {
        header.appendChild(el("time", "release-date", formatReleaseDate(rel.date)));
      } else {
        header.appendChild(el("span", "badge badge-progress", t.news.inProgress));
      }
      card.appendChild(header);

      const newItems = (rel.new && rel.new[state.lang]) || [];
      if (newItems.length > 0) {
        const group = el("div", "release-group");
        group.appendChild(el("h4", "release-group-label release-group-new", t.news.new));
        const ul = el("ul", "bullet-list");
        newItems.forEach((entry) => ul.appendChild(el("li", null, entry)));
        group.appendChild(ul);
        card.appendChild(group);
      }

      const fixedItems = (rel.fixed && rel.fixed[state.lang]) || [];
      if (fixedItems.length > 0) {
        const group = el("div", "release-group");
        group.appendChild(el("h4", "release-group-label release-group-fixed", t.news.fixed));
        const ul = el("ul", "bullet-list");
        fixedItems.forEach((entry) => ul.appendChild(el("li", null, entry)));
        group.appendChild(ul);
        card.appendChild(group);
      }

      container.appendChild(card);
    });
  }

  function renderAll() {
    if (!state.copy) return;
    applyStaticCopy();
    renderHeroDownload();
    renderHow();
    renderWhy();
    renderDownloads();
    renderInstallGuide();
    renderPrivacyAndRequirements();
    renderFaq();
    renderNews();
  }

  /* ------------------------------------------------------------------ */
  /* Interactions & async probes                                         */
  /* ------------------------------------------------------------------ */

  function bindControls() {
    document.querySelectorAll("[data-lang-switch]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.lang = state.lang === "es" ? "en" : "es";
        saveLang(state.lang);
        renderAll();
      });
    });

    const tabButtons = TABS.map((key) => document.getElementById(`tab-${key}`)).filter(Boolean);
    tabButtons.forEach((btn, idx) => {
      btn.addEventListener("click", () => {
        selectInstallTab(btn.getAttribute("data-tab"));
      });
      btn.addEventListener("keydown", (event) => {
        if (event.key === "ArrowRight") {
          event.preventDefault();
          selectInstallTab(TABS[(idx + 1) % TABS.length], true);
        } else if (event.key === "ArrowLeft") {
          event.preventDefault();
          selectInstallTab(TABS[(idx - 1 + TABS.length) % TABS.length], true);
        } else if (event.key === "Home") {
          event.preventDefault();
          selectInstallTab(TABS[0], true);
        } else if (event.key === "End") {
          event.preventDefault();
          selectInstallTab(TABS[TABS.length - 1], true);
        }
      });
    });
  }

  let revealObserver = null;

  function setupScrollReveals() {
    const prefersReduced =
      window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced || typeof IntersectionObserver === "undefined") {
      return;
    }

    document.documentElement.classList.add("js-motion");
    revealObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            revealObserver.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.08, rootMargin: "0px 0px -36px 0px" }
    );

    document.querySelectorAll(".reveal").forEach((node) => {
      revealObserver.observe(node);
    });
  }

  function probeDemoImage() {
    const demoSection = document.getElementById("demo");
    const demoImage = document.getElementById("demo-image");
    if (!demoSection || !demoImage) return;

    const src = "./assets/demo.webp";
    const probe = new Image();
    probe.onload = () => {
      if (probe.naturalWidth > 0) {
        demoImage.src = src;
        demoSection.hidden = false;
        if (revealObserver) {
          revealObserver.observe(demoSection);
        } else {
          demoSection.classList.add("is-visible");
        }
      }
    };
    probe.onerror = () => {
      demoSection.hidden = true;
    };
    probe.src = src;
  }

  async function fetchLatestRelease(repo) {
    const url = `https://api.github.com/repos/${repo}/releases/latest`;
    try {
      const response = await fetch(url, {
        headers: { Accept: "application/vnd.github+json" },
      });
      if (!response.ok) {
        throw new Error(`GitHub API ${response.status}`);
      }
      const data = await response.json();
      const assets = parseReleaseAssets(data.assets);
      if (!hasAnyAsset(assets)) {
        throw new Error("No recognized installer assets");
      }
      const version = String(data.tag_name || "").replace(/^v/i, "") || null;
      state.release = { status: "ready", version, assets };
    } catch {
      state.release = { status: "error", version: null, assets: null };
    }

    if (state.copy) {
      renderHeroDownload();
      renderDownloads();
    }
  }

  async function init() {
    state.lang = detectInitialLang();
    state.os = detectOS();
    state.activeTab = TABS.includes(state.os) ? state.os : "windows";

    bindControls();
    selectInstallTab(state.activeTab);
    setupScrollReveals();
    probeDemoImage();
    detectIntelMac();

    const [copyResult, changelogResult] = await Promise.allSettled([
      fetch("./copy.json").then((r) => {
        if (!r.ok) throw new Error(`copy.json ${r.status}`);
        return r.json();
      }),
      fetch("./changelog.json").then((r) => {
        if (!r.ok) throw new Error(`changelog.json ${r.status}`);
        return r.json();
      }),
    ]);

    if (copyResult.status === "fulfilled" && copyResult.value) {
      state.copy = copyResult.value;
    } else {
      return;
    }

    if (changelogResult.status === "fulfilled" && changelogResult.value) {
      state.changelog = changelogResult.value;
    }

    renderAll();
    fetchLatestRelease(state.copy.repo || "Seveck/Cobalt");
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
