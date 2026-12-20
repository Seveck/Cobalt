(() => {
  "use strict";

  const STORAGE_KEY = "cobalt-lang";
  const TABS = ["windows", "mac", "linux"];

  const state = {
    copy: null,
    changelog: null,
    benchmark: null,
    lang: "en",
    os: "other",
    isIntelMac: false,
    activeTab: "windows",
    openFaq: new Set(),
    navDrawerOpen: false,
    activeSectionId: null,
    scrollRaf: 0,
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

  function formatNumber(value, options) {
    if (!Number.isFinite(value)) return "";
    try {
      return new Intl.NumberFormat(state.lang, options).format(value);
    } catch {
      return String(value);
    }
  }

  function formatPercent(value, options) {
    if (!Number.isFinite(value)) return "";
    try {
      return new Intl.NumberFormat(
        state.lang,
        Object.assign({ style: "percent", maximumFractionDigits: 1 }, options)
      ).format(value / 100);
    } catch {
      return `${value}%`;
    }
  }

  // A measured CPU average that rounds to 0 is shown as "< 0.1 %", never as an exact 0.
  function formatCpuPercent(value) {
    if (!Number.isFinite(value)) return "";
    return value < 0.1 ? `< ${formatPercent(0.1)}` : formatPercent(value);
  }

  function formatBenchUnit(unitKey, value, t) {
    if (!Number.isFinite(value)) return "";
    if (unitKey === "pct" && value < 0.1) return formatCpuPercent(value);
    return formatTemplate(t.bench.units[unitKey], { value: formatNumber(value) });
  }

  function parseRatioString(value) {
    if (typeof value !== "string") return null;
    const match = /^(\d+)\s*\/\s*(\d+)$/.exec(value.trim());
    if (!match) return null;
    return { found: Number(match[1]), total: Number(match[2]) };
  }

  function formatVersionCell(metric, value, t) {
    if (value == null) return t.bench.withWithout.notApplicable;
    if (typeof value === "string") {
      const ratio = parseRatioString(value);
      if (ratio) {
        return formatTemplate(t.bench.units.ratio, {
          found: formatNumber(ratio.found),
          total: formatNumber(ratio.total),
        });
      }
      return value;
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      if (metric === "tokens_with_reads_vs_without_pct") {
        return formatPercent(-value);
      }
      if (metric.endsWith("_pct")) return formatPercent(value);
      if (metric.endsWith("_mb")) return formatBenchUnit("mb", value, t);
      if (metric.endsWith("_minutes")) return formatBenchUnit("min", value, t);
      if (metric.includes("_ms_") || metric.endsWith("_ms")) {
        return formatBenchUnit("ms", value, t);
      }
      return formatNumber(value);
    }
    return String(value);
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
    svg.setAttribute("stroke-width", "1.75");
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

  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  function setSectionLinksHidden(hash, hidden) {
    document.querySelectorAll(`a[href="${hash}"]`).forEach((link) => {
      if (link.closest(".footer-col-list")) {
        const li = link.closest("li");
        if (li) li.hidden = hidden;
      } else if (link.closest(".site-nav, .nav-drawer-links")) {
        link.hidden = hidden;
      }
    });
  }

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

    const headerGithubLink = document.getElementById("header-github");
    if (headerGithubLink) {
      if (links.repo) headerGithubLink.href = links.repo;
      if (t.nav && t.nav.github) {
        headerGithubLink.setAttribute("aria-label", t.nav.github);
        headerGithubLink.setAttribute("title", t.nav.github);
      }
    }

    const sourceLink = document.getElementById("footer-source");
    if (sourceLink && links.repo) sourceLink.href = links.repo;

    const benchScriptLink = document.getElementById("bench-script-link");
    if (benchScriptLink && links.repo) {
      benchScriptLink.href = `${links.repo.replace(/\/+$/, "")}/blob/main/scripts/benchmark.py`;
    }
  }

  function renderHow() {
    const t = state.copy[state.lang];
    const container = document.getElementById("how-steps");
    if (!container) return;
    container.textContent = "";

    t.how.steps.forEach((step, idx) => {
      const li = el("li", "step-item");
      li.appendChild(el("span", "step-num", String(idx + 1)));
      li.appendChild(el("h3", "item-title", step.title));
      li.appendChild(el("p", "item-body", step.body));
      container.appendChild(li);
    });
  }

  function renderWhy() {
    const t = state.copy[state.lang];
    const modes = state.benchmark && state.benchmark.search_modes;
    const hybridDec = modes && modes.hybrid ? parseRatioString(modes.hybrid.decisions_found) : null;
    const textDec =
      modes && modes.text_only ? parseRatioString(modes.text_only.decisions_found) : null;

    const pointsEl = document.getElementById("why-points");
    if (pointsEl) {
      pointsEl.textContent = "";
      t.why.points.forEach((point) => {
        const li = el("li", "point-entry");
        li.appendChild(el("h3", "item-title", point.title));
        const hasDecisionsBench =
          point.id === "meaning" && point.bodyWithBench && hybridDec && textDec;
        const bodyText = hasDecisionsBench
          ? formatTemplate(point.bodyWithBench, {
              hybrid: formatNumber(hybridDec.found),
              textOnly: formatNumber(textDec.found),
              total: formatNumber(hybridDec.total),
            })
          : point.body;
        li.appendChild(el("p", "item-body", bodyText));
        if (hasDecisionsBench && point.linkLabel && point.linkHref) {
          const link = el("a", "point-link", point.linkLabel);
          link.href = point.linkHref;
          li.appendChild(link);
        }
        pointsEl.appendChild(li);
      });
    }

    const compareEl = document.getElementById("why-compare");
    if (compareEl) {
      compareEl.textContent = "";
      t.why.compare.forEach((item) => {
        const row = el("div", "compare-row");
        row.appendChild(el("dt", "compare-term", item.title));
        row.appendChild(el("dd", "compare-desc", item.body));
        compareEl.appendChild(row);
      });
    }
  }

  function createBenchTableRow(label, colA, colB, options) {
    const opts = options || {};
    const tr = document.createElement("tr");
    const th = document.createElement("th");
    th.scope = "row";
    th.appendChild(document.createTextNode(label));
    if (opts.note) {
      th.appendChild(el("span", "bench-row-note", opts.note));
    }
    tr.appendChild(th);
    tr.appendChild(el("td", "is-num", colA));
    const colBClass = opts.colBIsText ? "is-num is-emphasis is-text" : "is-num is-emphasis";
    tr.appendChild(el("td", colBClass, colB));
    return tr;
  }

  function createBenchKvRow(label, value, options) {
    const opts = options || {};
    const row = el("div", "bench-kv-row");
    const dt = el("dt", "bench-kv-term");
    dt.appendChild(document.createTextNode(label));
    if (opts.note) {
      dt.appendChild(el("span", "bench-kv-note", opts.note));
    }
    if (opts.subCode) {
      dt.appendChild(el("span", "bench-kv-sub", opts.subCode));
    }
    row.appendChild(dt);
    row.appendChild(el("dd", "bench-kv-val", value));
    return row;
  }

  const VISIBLE_VERSION_METRICS = [
    "answered",
    "answered_spanish_development",
    "decisions_found",
    "tokens_with_reads_vs_without_pct",
    "background_memory_mb",
    "indexing_minutes",
    "search_ms_median",
  ];

  const DEV_GROUP_METRICS = [
    "answered_development",
    "answered_spanish_development",
    "answered_english_development",
    "answered_control",
    "answered_fresh_random",
  ];

  function createSearchModeBarRow(modeLabel, ratio, variantClass, ts, tb) {
    const pct = ratio.total > 0 ? Math.max(0, Math.min(100, (ratio.found / ratio.total) * 100)) : 0;
    const found = formatNumber(ratio.found);
    const total = formatNumber(ratio.total);
    const row = el("div", `bench-bar-row ${variantClass}`);
    const meta = el("div", "bench-bar-meta");
    meta.appendChild(el("span", "bench-bar-label", modeLabel));
    meta.appendChild(el("span", "bench-bar-value", formatTemplate(tb.units.ratio, { found, total })));
    row.appendChild(meta);

    const track = el("div", "bench-bar-track");
    track.setAttribute("role", "img");
    track.setAttribute(
      "aria-label",
      formatTemplate(ts.barAlt, {
        mode: modeLabel,
        found,
        total,
        pct: formatPercent(pct, { maximumFractionDigits: 0 }),
      })
    );
    const fill = el("span", "bench-bar-fill");
    fill.style.width = `${pct.toFixed(2)}%`;
    track.appendChild(fill);
    row.appendChild(track);
    return row;
  }

  function renderBenchSearchModes(bench, tb) {
    const block = document.getElementById("bench-meaning");
    const sm = bench && bench.search_modes;
    const ts = tb && tb.searchModes;
    if (!block) return;
    if (!sm || !sm.hybrid || !sm.text_only || !ts) {
      block.hidden = true;
      return;
    }

    const h = sm.hybrid;
    const tx = sm.text_only;
    const toTotalRatio = (obj) =>
      Number.isFinite(obj.answered) && Number.isFinite(obj.total)
        ? { found: obj.answered, total: obj.total }
        : null;
    const groups = [
      { key: "development", hybrid: parseRatioString(h.development), textOnly: parseRatioString(tx.development) },
      { key: "control", hybrid: parseRatioString(h.control), textOnly: parseRatioString(tx.control) },
      { key: "decisions_found", hybrid: parseRatioString(h.decisions_found), textOnly: parseRatioString(tx.decisions_found) },
      { key: "total", isTotal: true, hybrid: toTotalRatio(h), textOnly: toTotalRatio(tx) },
    ].filter((g) => g.hybrid && g.textOnly);

    if (groups.length === 0) {
      block.hidden = true;
      return;
    }
    block.hidden = false;

    const captionEl = document.getElementById("bench-meaning-caption");
    if (captionEl) {
      const totalQ = Number.isFinite(h.total) ? h.total : bench.questions && bench.questions.total;
      captionEl.textContent = Number.isFinite(totalQ)
        ? formatTemplate(ts.caption, { total: formatNumber(totalQ) })
        : "";
    }

    const listEl = document.getElementById("bench-meaning-list");
    if (listEl) {
      listEl.textContent = "";
      groups.forEach((group) => {
        const li = el("li", group.isTotal ? "bench-mode-group is-total" : "bench-mode-group");
        li.appendChild(el("h4", "bench-mode-title", ts.groups[group.key] || group.key));
        const bars = el("div", "bench-mode-bars");
        bars.appendChild(createSearchModeBarRow(ts.hybridLabel, group.hybrid, "is-hybrid", ts, tb));
        bars.appendChild(createSearchModeBarRow(ts.textOnlyLabel, group.textOnly, "is-text-only", ts, tb));
        li.appendChild(bars);
        listEl.appendChild(li);
      });
    }

    const takeawayEl = document.getElementById("bench-meaning-takeaway");
    if (takeawayEl) {
      const hDec = parseRatioString(h.decisions_found);
      const tDec = parseRatioString(tx.decisions_found);
      const hDev = parseRatioString(h.development);
      const tDev = parseRatioString(tx.development);
      const ready = Boolean(hDec && tDec && hDev && tDev);
      takeawayEl.textContent = ready
        ? formatTemplate(ts.takeaway, {
            hybridDecisions: formatNumber(hDec.found),
            textDecisions: formatNumber(tDec.found),
            decisionsTotal: formatNumber(hDec.total),
            hybridDev: formatNumber(hDev.found),
            textDev: formatNumber(tDev.found),
            devTotal: formatNumber(hDev.total),
          })
        : "";
      takeawayEl.hidden = !ready;
    }

    const caveatEl = document.getElementById("bench-meaning-caveat");
    if (caveatEl) {
      const hRand = parseRatioString(h.fresh_random);
      const tRand = parseRatioString(tx.fresh_random);
      if (hRand && tRand) {
        const fmtRatio = (r) =>
          formatTemplate(tb.units.ratio, { found: formatNumber(r.found), total: formatNumber(r.total) });
        const same = hRand.found === tRand.found && hRand.total === tRand.total;
        caveatEl.textContent = same
          ? formatTemplate(ts.caveatSameRandom, { ratio: fmtRatio(hRand) })
          : formatTemplate(ts.caveatDiffRandom, { hybrid: fmtRatio(hRand), text: fmtRatio(tRand) });
        caveatEl.hidden = false;
      } else {
        caveatEl.textContent = "";
        caveatEl.hidden = true;
      }
    }
  }

  function renderBench() {
    const section = document.getElementById("bench");
    const t = state.copy && state.copy[state.lang];
    const bench = state.benchmark;

    if (!section) return;

    if (!bench || !t || !t.bench) {
      section.hidden = true;
      setSectionLinksHidden("#bench", true);
      return;
    }

    section.hidden = false;
    setSectionLinksHidden("#bench", false);

    const tb = t.bench;
    const versionsByMetric = new Map();
    if (Array.isArray(bench.versions)) {
      bench.versions.forEach((entry) => {
        if (entry && entry.metric) versionsByMetric.set(entry.metric, entry);
      });
    }

    const dateEl = document.getElementById("bench-date");
    if (dateEl) {
      if (bench.date) {
        dateEl.textContent = formatTemplate(tb.measuredOn, {
          date: formatReleaseDate(bench.date),
        });
        dateEl.hidden = false;
      } else {
        dateEl.textContent = "";
        dateEl.hidden = true;
      }
    }

    const introEl = document.getElementById("bench-intro");
    if (introEl && bench.questions && Number.isFinite(bench.questions.total)) {
      introEl.textContent = formatTemplate(tb.intro, {
        total: formatNumber(bench.questions.total),
      });
    }

    const headlinesEl = document.getElementById("bench-headlines");
    if (headlinesEl && bench.headline) {
      headlinesEl.textContent = "";
      headlinesEl.setAttribute("aria-label", tb.headlinesLabel);
      const h = bench.headline;
      const cards = [
        {
          value: formatPercent(h.tokens_saved_pct),
          label: tb.headlines.tokensSaved,
          note: tb.headlines.tokensSavedNote,
        },
        {
          value: formatPercent(h.answered_pct),
          label: tb.headlines.answered,
          note: tb.headlines.answeredNote,
        },
        {
          value: formatTemplate(tb.units.ratio, {
            found: formatNumber(h.decisions_found),
            total: formatNumber(h.decisions_total),
          }),
          label: tb.headlines.decisions,
          note: formatTemplate(tb.headlines.decisionsNote, {
            found: formatNumber(h.decisions_found),
            total: formatNumber(h.decisions_total),
          }),
        },
        {
          value: formatCpuPercent(h.idle_cpu_pct),
          label: tb.headlines.idleCpu,
          note: tb.headlines.idleCpuNote,
        },
      ];

      cards.forEach((card) => {
        const li = el("li", "bench-stat");
        li.appendChild(el("span", "bench-stat-value", card.value));
        li.appendChild(el("span", "bench-stat-label", card.label));
        if (card.note) {
          li.appendChild(el("span", "bench-stat-note", card.note));
        }
        headlinesEl.appendChild(li);
      });
    }

    renderBenchSearchModes(bench, tb);

    const wwCaption = document.getElementById("bench-with-without-caption");
    if (wwCaption && bench.questions && Number.isFinite(bench.questions.total)) {
      wwCaption.textContent = formatTemplate(tb.withWithout.caption, {
        total: formatNumber(bench.questions.total),
      });
    }

    const wwBody = document.getElementById("bench-with-without-body");
    if (wwBody && bench.with_without) {
      wwBody.textContent = "";
      const ww = bench.with_without;
      const na = tb.withWithout.notApplicable;
      const rows = [];

      if (
        Number.isFinite(ww.tokens_without_total) &&
        Number.isFinite(ww.tokens_with_total_including_reads_after_misses)
      ) {
        rows.push([
          tb.withWithout.rows.totalTokens,
          formatNumber(ww.tokens_without_total),
          formatNumber(ww.tokens_with_total_including_reads_after_misses),
        ]);
      }

      if (
        Number.isFinite(ww.median_tokens_per_question_without) &&
        Number.isFinite(ww.median_tokens_per_question_with)
      ) {
        rows.push([
          tb.withWithout.rows.medianPerQuestion,
          formatNumber(ww.median_tokens_per_question_without),
          formatNumber(ww.median_tokens_per_question_with),
        ]);
      }

      if (
        Number.isFinite(ww.tokens_retyped_per_session_without) &&
        Number.isFinite(ww.tokens_retyped_per_session_with)
      ) {
        rows.push([
          tb.withWithout.rows.retypedPerSession,
          formatNumber(ww.tokens_retyped_per_session_without),
          formatNumber(ww.tokens_retyped_per_session_with),
        ]);
      }

      if (
        Array.isArray(ww.saved_pct_documented_questions) &&
        ww.saved_pct_documented_questions.length === 2
      ) {
        const rangeText = formatTemplate(tb.units.savingsRange, {
          min: formatPercent(Math.abs(ww.saved_pct_documented_questions[0])),
          max: formatPercent(Math.abs(ww.saved_pct_documented_questions[1])),
        });
        rows.push([tb.withWithout.rows.savedDocumented, na, rangeText]);
      }

      if (Number.isFinite(ww.saved_pct_fresh_random_questions)) {
        rows.push([
          tb.withWithout.rows.savedFreshRandom,
          na,
          tb.withWithout.almostNoSavings,
          { colBIsText: true },
        ]);
      }

      rows.forEach(([label, withoutVal, withVal, opts]) => {
        wwBody.appendChild(createBenchTableRow(label, withoutVal, withVal, opts));
      });
    }

    const versionsBody = document.getElementById("bench-versions-body");
    if (versionsBody && versionsByMetric.size > 0) {
      versionsBody.textContent = "";
      const filesIndexed = versionsByMetric.get("files_indexed");

      VISIBLE_VERSION_METRICS.forEach((metric) => {
        const entry = versionsByMetric.get(metric);
        if (!entry) return;
        const label = (tb.versions.metrics && tb.versions.metrics[metric]) || metric;
        const prevText = formatVersionCell(metric, entry.previous, t);
        const currText = formatVersionCell(metric, entry.current, t);
        let note = null;

        if (
          metric === "indexing_minutes" &&
          tb.versions.notes &&
          tb.versions.notes.indexing_minutes &&
          filesIndexed &&
          Number.isFinite(filesIndexed.current) &&
          Number.isFinite(filesIndexed.previous)
        ) {
          note = formatTemplate(tb.versions.notes.indexing_minutes, {
            current: formatNumber(filesIndexed.current),
            previous: formatNumber(filesIndexed.previous),
          });
        } else if (
          metric === "search_ms_median" &&
          tb.versions.notes &&
          tb.versions.notes.search_ms_median
        ) {
          note = tb.versions.notes.search_ms_median;
        }

        versionsBody.appendChild(
          createBenchTableRow(label, prevText, currText, note ? { note } : undefined)
        );
      });
    }

    const speedList = document.getElementById("bench-speed-list");
    if (speedList && bench.speed_ms) {
      speedList.textContent = "";
      const s = bench.speed_ms;
      const speedRows = [
        ["search_median", s.search_median, "ms"],
        ["search_p95", s.search_p95, "ms"],
        ["save_median", s.save_median, "ms"],
        ["session_start_median", s.session_start_median, "ms"],
        ["startup_s", s.startup_s, "s"],
      ];

      speedRows.forEach(([key, val, unit]) => {
        if (!Number.isFinite(val)) return;
        speedList.appendChild(
          createBenchKvRow(tb.speed.rows[key], formatBenchUnit(unit, val, t))
        );
      });
    }

    const resourcesList = document.getElementById("bench-resources-list");
    if (resourcesList && bench.resources) {
      resourcesList.textContent = "";
      const r = bench.resources;
      const windowOpenMb =
        Number.isFinite(r.background_memory_mb) && Number.isFinite(r.window_extra_memory_mb)
          ? r.background_memory_mb + r.window_extra_memory_mb
          : null;

      const resourceRows = [
        ["idle_cpu_pct", r.idle_cpu_pct, "pct"],
        ["indexing_cpu_avg_pct", r.indexing_cpu_avg_pct, "pct"],
        ["background_memory_mb", r.background_memory_mb, "mb"],
        ["window_open_memory_mb", windowOpenMb, "mb"],
        [
          "indexing_peak_rss_mb",
          r.indexing_peak_rss_mb,
          "mb",
          { note: tb.resources.peakMemoryNote },
        ],
        ["disk_mb", r.disk_mb, "mb"],
        ["program_mb", r.program_mb, "mb"],
        ["search_model_mb", r.search_model_mb, "mb", { subCode: r.search_model || null }],
      ];

      resourceRows.forEach(([key, val, kind, opts]) => {
        if (!Number.isFinite(val)) return;
        const formatted =
          kind === "pct" ? formatPercent(val) : formatBenchUnit(kind, val, t);
        resourcesList.appendChild(createBenchKvRow(tb.resources.rows[key], formatted, opts));
      });
    }

    const methodFacts = document.getElementById("bench-method-facts");
    if (methodFacts) {
      methodFacts.textContent = "";
      const facts = [];

      if (bench.machine) {
        const m = bench.machine;
        const template = m.gpu ? tb.method.machineWithGpu : tb.method.machineNoGpu;
        facts.push([
          tb.method.machineLabel,
          formatTemplate(template, {
            cpu: m.cpu,
            threads: formatNumber(m.threads),
            ram: formatNumber(m.ram_gb),
          }),
        ]);
      }

      if (bench.corpus && Number.isFinite(bench.corpus.files)) {
        facts.push([
          tb.method.corpusLabel,
          formatTemplate(tb.method.corpusValue, {
            files: formatNumber(bench.corpus.files),
          }),
        ]);
      }

      if (bench.date) {
        facts.push([tb.method.dateLabel, formatReleaseDate(bench.date)]);
      }

      facts.forEach(([term, desc]) => {
        const row = el("div", "compare-row");
        row.appendChild(el("dt", "compare-term", term));
        row.appendChild(el("dd", "compare-desc", desc));
        methodFacts.appendChild(row);
      });
    }

    const notesList = document.getElementById("bench-notes");
    if (notesList && Array.isArray(bench.honesty_notes)) {
      notesList.textContent = "";

      const freshVersionEntry = versionsByMetric.get("answered_fresh_random");
      const freshRatio = freshVersionEntry ? parseRatioString(freshVersionEntry.current) : null;

      bench.honesty_notes.forEach((rawNote) => {
        if (typeof rawNote !== "string" || !rawNote.trim()) return;
        const lower = rawNote.toLowerCase();

        // USS/RSS explanation lives in the Resources footnote
        if (lower.includes("uss") || lower.includes("rss")) return;

        let text = rawNote;
        if (lower.includes("tokens_without")) {
          text = tb.method.notes.tokensWithout;
        } else if (lower.includes("fresh random")) {
          const match = /(\d+)\s+of\s+(\d+)/i.exec(rawNote);
          const found = match
            ? Number(match[1])
            : freshRatio
              ? freshRatio.found
              : null;
          const total = match
            ? Number(match[2])
            : freshRatio
              ? freshRatio.total
              : bench.questions && Number.isFinite(bench.questions.fresh_random)
                ? bench.questions.fresh_random
                : null;
          if (Number.isFinite(found) && Number.isFinite(total)) {
            text = formatTemplate(tb.method.notes.freshRandom, {
              found: formatNumber(found),
              total: formatNumber(total),
            });
          }
        } else if (lower.includes("indexing time")) {
          text = tb.method.notes.indexingTime;
        }

        notesList.appendChild(el("li", null, text));
      });
    }

    const devFacts = document.getElementById("bench-dev-facts");
    if (devFacts) {
      devFacts.textContent = "";
      const items = [];

      if (bench.corpus) {
        const c = bench.corpus;
        items.push([
          tb.method.devCorpusLabel,
          formatTemplate(tb.method.devCorpusValue, {
            commit: c.commit,
            files: formatNumber(c.files),
            indexable: formatNumber(c.indexable_files),
          }),
        ]);
      }

      if (bench.questions) {
        const q = bench.questions;
        items.push([
          tb.method.devQuestionsLabel,
          formatTemplate(tb.method.devQuestionsValue, {
            total: formatNumber(q.total),
            development: formatNumber(q.development),
            control: formatNumber(q.control),
            freshRandom: formatNumber(q.fresh_random),
            decisions: formatNumber(q.decisions),
          }),
        ]);
      }

      items.forEach(([term, desc]) => {
        const row = el("div", "bench-dev-fact");
        row.appendChild(el("dt", "bench-dev-term", term));
        row.appendChild(el("dd", "bench-dev-desc", desc));
        devFacts.appendChild(row);
      });
    }

    const devGroups = document.getElementById("bench-dev-groups");
    if (devGroups && versionsByMetric.size > 0) {
      devGroups.textContent = "";
      DEV_GROUP_METRICS.forEach((metric) => {
        const entry = versionsByMetric.get(metric);
        if (!entry) return;
        const label = (tb.method.devGroups && tb.method.devGroups[metric]) || metric;
        const formatted = formatTemplate(tb.units.arrow, {
          prev: formatVersionCell(metric, entry.previous, t),
          curr: formatVersionCell(metric, entry.current, t),
        });
        devGroups.appendChild(createBenchKvRow(label, formatted));
      });
    }

    const repeatCmd = document.getElementById("bench-repeat-cmd");
    if (repeatCmd && typeof bench.repeat === "string") {
      repeatCmd.textContent = bench.repeat;
    }
  }

  function renderHeroDownload() {
    const t = state.copy[state.lang];
    const cta = document.getElementById("hero-cta");
    const ctaLabel = document.getElementById("hero-cta-label");
    const ctaSize = document.getElementById("hero-cta-size");
    const versionEl = document.getElementById("hero-version");
    const intelNote = document.getElementById("hero-intel-note");

    if (!cta || !ctaLabel || !ctaSize || !versionEl || !intelNote) return;

    if (state.release.status === "ready" && state.release.version) {
      versionEl.textContent = formatTemplate(t.hero.version, {
        version: state.release.version,
      });
      versionEl.hidden = false;
    } else {
      versionEl.hidden = true;
    }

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

    const panels = [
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

    panels.forEach((panel) => {
      const isRec = panel.id === state.os;
      const article = el("article", isRec ? "os-panel is-recommended" : "os-panel");

      const head = el("div", "os-panel-head");
      head.appendChild(el("h3", "os-panel-title", panel.title));
      if (isRec) {
        head.appendChild(el("span", "os-rec-label", t.download.recommended));
      }
      article.appendChild(head);

      const body = el("div", "os-panel-body");
      const list = el("ul", "installer-list");
      if (panel.items.length > 0) {
        panel.items.forEach(({ label, asset }) => {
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
      body.appendChild(list);

      if (panel.note) {
        body.appendChild(el("p", "os-note", panel.note));
      }
      article.appendChild(body);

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
    if (!section || !container) return;

    const releases =
      state.changelog && Array.isArray(state.changelog.releases) ? state.changelog.releases : [];

    if (releases.length === 0) {
      section.hidden = true;
      setSectionLinksHidden("#news", true);
      return;
    }

    section.hidden = false;
    setSectionLinksHidden("#news", false);
    container.textContent = "";

    const t = state.copy[state.lang];

    releases.forEach((rel) => {
      const entry = el("article", "release-entry");

      const meta = el("div", "release-meta");
      meta.appendChild(
        el("h3", "release-version", formatTemplate(t.hero.version, { version: rel.version }))
      );

      if (rel.date) {
        meta.appendChild(el("time", "release-date", formatReleaseDate(rel.date)));
      } else {
        meta.appendChild(el("span", "release-progress", t.news.inProgress));
      }
      entry.appendChild(meta);

      const body = el("div", "release-body");

      const newItems = (rel.new && rel.new[state.lang]) || [];
      if (newItems.length > 0) {
        const group = el("div", "release-group");
        group.appendChild(el("h4", "release-group-label release-group-new", t.news.new));
        const ul = el("ul", "plain-list");
        newItems.forEach((entryText) => ul.appendChild(el("li", null, entryText)));
        group.appendChild(ul);
        body.appendChild(group);
      }

      const fixedItems = (rel.fixed && rel.fixed[state.lang]) || [];
      if (fixedItems.length > 0) {
        const group = el("div", "release-group");
        group.appendChild(el("h4", "release-group-label release-group-fixed", t.news.fixed));
        const ul = el("ul", "plain-list");
        fixedItems.forEach((entryText) => ul.appendChild(el("li", null, entryText)));
        group.appendChild(ul);
        body.appendChild(group);
      }

      entry.appendChild(body);
      container.appendChild(entry);
    });
  }

  function renderAll() {
    if (!state.copy) return;
    applyStaticCopy();
    renderHeroDownload();
    renderHow();
    renderWhy();
    renderBench();
    renderDownloads();
    renderInstallGuide();
    renderPrivacyAndRequirements();
    renderFaq();
    renderNews();
    updateActiveSection();
  }

  /* ------------------------------------------------------------------ */
  /* Mobile nav drawer & active section highlight                        */
  /* ------------------------------------------------------------------ */

  const NAV_SECTION_IDS = ["what", "how", "bench", "news"];

  function setActiveSection(sectionId) {
    if (state.activeSectionId === sectionId) return;
    state.activeSectionId = sectionId;

    const targetHref = sectionId ? `#${sectionId}` : null;
    document.querySelectorAll(".site-nav a[href^='#'], .nav-drawer-links a[href^='#']").forEach((link) => {
      if (targetHref && link.getAttribute("href") === targetHref) {
        link.setAttribute("aria-current", "location");
      } else {
        link.removeAttribute("aria-current");
      }
    });
  }

  function updateActiveSection() {
    state.scrollRaf = 0;
    const header = document.querySelector(".site-header");
    const threshold = (header ? header.offsetHeight : 60) + 48;
    let activeId = null;

    for (let i = 0; i < NAV_SECTION_IDS.length; i += 1) {
      const id = NAV_SECTION_IDS[i];
      const sec = document.getElementById(id);
      if (!sec || sec.hidden) continue;
      const rect = sec.getBoundingClientRect();
      if (rect.top <= threshold && rect.bottom > threshold) {
        activeId = id;
        break;
      }
    }

    setActiveSection(activeId);
  }

  function setNavDrawerOpen(open, restoreFocus = false) {
    const drawer = document.getElementById("nav-drawer");
    const backdrop = document.getElementById("nav-backdrop");
    const toggle = document.getElementById("nav-toggle");
    if (!drawer || !backdrop || !toggle) return;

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
      document.body.style.overflow = "";
      window.setTimeout(
        () => {
          if (!state.navDrawerOpen) backdrop.hidden = true;
        },
        prefersReducedMotion() ? 0 : 260
      );
      if (restoreFocus) toggle.focus();
    }
  }

  function bindNavDrawer() {
    const toggle = document.getElementById("nav-toggle");
    const closeBtn = document.getElementById("nav-drawer-close");
    const backdrop = document.getElementById("nav-backdrop");
    const drawer = document.getElementById("nav-drawer");

    if (toggle) {
      toggle.addEventListener("click", () => setNavDrawerOpen(!state.navDrawerOpen));
    }
    if (closeBtn) {
      closeBtn.addEventListener("click", () => setNavDrawerOpen(false, true));
    }
    if (backdrop) {
      backdrop.addEventListener("click", () => setNavDrawerOpen(false));
    }
    if (drawer) {
      drawer.addEventListener("click", (event) => {
        const link = event.target.closest("a[href]");
        if (link && state.navDrawerOpen) {
          setNavDrawerOpen(false);
        }
      });
    }

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && state.navDrawerOpen) {
        setNavDrawerOpen(false, true);
      }
    });

    const desktopMedia = window.matchMedia("(min-width: 1100px)");
    const onDesktopChange = (e) => {
      if (e.matches && state.navDrawerOpen) setNavDrawerOpen(false);
    };
    if (typeof desktopMedia.addEventListener === "function") {
      desktopMedia.addEventListener("change", onDesktopChange);
    }

    window.addEventListener(
      "scroll",
      () => {
        if (!state.scrollRaf) {
          state.scrollRaf = window.requestAnimationFrame(updateActiveSection);
        }
      },
      { passive: true }
    );
    window.addEventListener("hashchange", updateActiveSection);
  }

  /* ------------------------------------------------------------------ */
  /* Interactions & async probes                                         */
  /* ------------------------------------------------------------------ */

  function bindBenchDetails() {
    const details = document.getElementById("bench-dev-details");
    if (!details) return;
    const summary = details.querySelector(".bench-details-summary");
    const panel = details.querySelector(".bench-details-panel");
    if (!summary || !panel || typeof panel.animate !== "function") return;

    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let anim = null;
    let stateMode = details.open ? "open" : "closed"; // "open" | "opening" | "closing" | "closed"

    details.classList.add("is-enhanced");
    details.classList.toggle("is-open", details.open);

    details.addEventListener("toggle", () => {
      if (stateMode === "opening" || stateMode === "closing") return;
      stateMode = details.open ? "open" : "closed";
      details.classList.toggle("is-open", details.open);
    });

    summary.addEventListener("click", (event) => {
      if (reduceMotion.matches) {
        return;
      }

      event.preventDefault();
      const shouldOpen = stateMode === "closed" || stateMode === "closing";

      if (anim) {
        anim.cancel();
        anim = null;
      }

      if (shouldOpen) {
        const startHeight = details.open ? panel.offsetHeight : 0;
        const startOpacity = details.open ? parseFloat(getComputedStyle(panel).opacity) || 0 : 0;

        details.open = true;
        details.classList.add("is-open");
        stateMode = "opening";

        const endHeight = panel.scrollHeight;
        panel.style.overflow = "hidden";

        anim = panel.animate(
          [
            { height: `${startHeight}px`, opacity: startOpacity },
            { height: `${endHeight}px`, opacity: 1 },
          ],
          { duration: 260, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
        );
        anim.onfinish = () => {
          panel.style.overflow = "";
          stateMode = "open";
          anim = null;
        };
        anim.oncancel = () => {
          panel.style.overflow = "";
        };
      } else {
        const startHeight = panel.offsetHeight;
        const startOpacity = parseFloat(getComputedStyle(panel).opacity) || 1;

        details.classList.remove("is-open");
        stateMode = "closing";
        panel.style.overflow = "hidden";

        anim = panel.animate(
          [
            { height: `${startHeight}px`, opacity: startOpacity },
            { height: "0px", opacity: 0 },
          ],
          { duration: 240, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
        );
        anim.onfinish = () => {
          details.open = false;
          panel.style.overflow = "";
          stateMode = "closed";
          anim = null;
        };
        anim.oncancel = () => {
          panel.style.overflow = "";
        };
      }
    });
  }

  function bindControls() {
    document.querySelectorAll("[data-lang-switch]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.lang = state.lang === "es" ? "en" : "es";
        saveLang(state.lang);
        renderAll();
      });
    });

    bindBenchDetails();
    bindNavDrawer();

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
    probeDemoImage();
    detectIntelMac();

    const [copyResult, changelogResult, benchmarkResult] = await Promise.allSettled([
      fetch("./copy.json").then((r) => {
        if (!r.ok) throw new Error(`copy.json ${r.status}`);
        return r.json();
      }),
      fetch("./changelog.json").then((r) => {
        if (!r.ok) throw new Error(`changelog.json ${r.status}`);
        return r.json();
      }),
      fetch("./benchmark.json").then((r) => {
        if (!r.ok) throw new Error(`benchmark.json ${r.status}`);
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

    if (benchmarkResult.status === "fulfilled" && benchmarkResult.value) {
      state.benchmark = benchmarkResult.value;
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
