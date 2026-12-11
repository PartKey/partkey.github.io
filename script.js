/**
 * PartKey Project Page Configuration
 */
const SITE_CONFIG = {
  youtubeVideoId: "PS0X2hu5u-w",
  arxivUrl: "https://arxiv.org/abs/2612.13905",
  paperPdfUrl: "https://arxiv.org/pdf/2612.13905",

  // Author homepage URLs
  authors: {
    hubert: "https://kompanowski.com",
    binhson: "https://sonhua.github.io/",
    raghudeep: "https://scholar.google.com/citations?user=zeOmOScAAAAJ&hl=en",
    varun: "https://varunjampani.github.io/",
  },
};

const METHOD_MODULES = {
  attention: {
    badge: "Part Probes · 112K Params",
    badgeClass: "badge-orange",
    title: "Attention Probe (Left)",
    desc: "Aggregates four cues per occupied 64³ cell—multi-layer part attention (18 layers), 2D attention offset to mask centroid, DINOv3 & 3D decoder feature similarity, and look-alike contrast—processed by dilated 3D convolutions with permutation-equivariant cross-part pooling.",
    img: "assets/images/part_probes.jpg",
    alt: "Detailed diagram of the Attention Probe and Upsampling Probe",
    caption: "Part probes. Left (Attention probe): extracts four cues from the frozen generator and 2D part masks for every occupied 64³ cell. Right (Upsampling probe): refines part probabilities across four decoder hierarchy levels up to 1024³.",
  },
  upsampling: {
    badge: "Part Probes · 51K Params",
    badgeClass: "badge-orange",
    title: "Upsampling Probe (Right)",
    desc: "Progressively refines part probabilities across all four octree decoder levels up to 1024³ resolution using local 3³ parent-neighborhood window attention guided by frozen decoder features, decoded surface statistics, and feature similarity.",
    img: "assets/images/part_probes.jpg",
    alt: "Detailed diagram of the Attention Probe and Upsampling Probe",
    caption: "Part probes. Left (Attention probe): extracts four cues from the frozen generator and 2D part masks for every occupied 64³ cell. Right (Upsampling probe): refines part probabilities across four decoder hierarchy levels up to 1024³.",
  },
  completion: {
    badge: "Training-Free · Frozen Backbone",
    badgeClass: "badge-blue",
    title: "In-Place Part Completion",
    desc: "Reuses the unmodified frozen generator to reconstruct each part's missing interior geometry. Each part is initialized from its segmented surface anchors via SDEdit (tₘ = 0.85) with occluding image tokens dropped, while a co-denoised object reference shares keys and values via context-aware reference self-attention so every part emerges whole and aligned.",
    img: "assets/images/completion.jpg",
    alt: "Detailed diagram of In-Place Part Completion",
    caption: "In-place part completion. Top: each part is initialized from segmented surface anchors, forward-noised to t_m = 0.85, and denoised with occluding tokens dropped. Bottom: a co-denoised object reference shares keys and values at synchronized timesteps so all parts stay aligned in global space.",
  },
};

function applySiteConfig() {
  const arxivBtn = document.getElementById("btn-arxiv");
  if (arxivBtn && SITE_CONFIG.arxivUrl) arxivBtn.href = SITE_CONFIG.arxivUrl;

  const pdfBtn = document.getElementById("btn-pdf");
  if (pdfBtn && SITE_CONFIG.paperPdfUrl) pdfBtn.href = SITE_CONFIG.paperPdfUrl;

  document.querySelectorAll(".author-link[data-author]").forEach((el) => {
    const url = SITE_CONFIG.authors[el.getAttribute("data-author")];
    if (url && url.trim()) {
      el.href = url.trim();
      el.target = "_blank";
      el.rel = "noopener";
    } else {
      el.removeAttribute("href");
      el.style.cursor = "default";
    }
  });
}

function initMethodHotspots() {
  const detail = document.getElementById("method-detail");
  const badgeEl = document.getElementById("detail-badge");
  const titleEl = document.getElementById("detail-title");
  const descEl = document.getElementById("detail-desc");
  const imgEl = document.getElementById("detail-img");
  const zoomBtn = document.getElementById("detail-zoom-btn");
  const closeBtn = document.getElementById("detail-close");
  if (!detail || !imgEl) return;

  const triggers = document.querySelectorAll("[data-module]");
  let activeKey = null;

  const closeDetail = () => {
    activeKey = null;
    detail.hidden = true;
    triggers.forEach((el) => {
      el.classList.remove("is-active");
      if (el.hasAttribute("aria-expanded")) el.setAttribute("aria-expanded", "false");
    });
  };

  const openDetail = (key) => {
    const mod = METHOD_MODULES[key];
    if (!mod) return;

    if (activeKey === key) {
      closeDetail();
      return;
    }

    activeKey = key;
    badgeEl.textContent = mod.badge;
    badgeEl.className = `detail-badge ${mod.badgeClass}`;
    titleEl.textContent = mod.title;
    descEl.textContent = mod.desc;
    imgEl.src = mod.img;
    imgEl.alt = mod.alt;
    zoomBtn.setAttribute("data-src", mod.img);
    zoomBtn.setAttribute("data-caption", mod.caption);

    detail.hidden = false;
    triggers.forEach((el) => {
      const isMatch = el.getAttribute("data-module") === key;
      el.classList.toggle("is-active", isMatch);
      if (el.hasAttribute("aria-expanded")) el.setAttribute("aria-expanded", String(isMatch));
    });

    detail.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };

  triggers.forEach((el) => {
    el.addEventListener("click", () => openDetail(el.getAttribute("data-module")));
  });

  if (closeBtn) closeBtn.addEventListener("click", closeDetail);
}

function initTabs() {
  document.querySelectorAll("[data-tabs]").forEach((group) => {
    const buttons = group.querySelectorAll(":scope > .tabs-bar .tab-btn");
    const panels = group.querySelectorAll(":scope > .tab-panel");

    buttons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.getAttribute("data-tab");
        buttons.forEach((b) => {
          const active = b === btn;
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-selected", String(active));
        });
        panels.forEach((p) => {
          p.classList.toggle("is-active", p.getAttribute("data-panel") === target);
        });
      });
    });
  });
}

function initLightbox() {
  const lightbox = document.getElementById("lightbox");
  const imgEl = document.getElementById("lightbox-img");
  const capEl = document.getElementById("lightbox-caption");
  if (!lightbox || !imgEl || !capEl) return;

  const open = (src, caption, alt) => {
    imgEl.src = src;
    imgEl.alt = alt || "";
    capEl.textContent = caption || "";
    lightbox.classList.add("is-open");
    lightbox.setAttribute("aria-hidden", "false");
    document.body.style.overflow = "hidden";
  };

  const close = () => {
    lightbox.classList.remove("is-open");
    lightbox.setAttribute("aria-hidden", "true");
    document.body.style.overflow = "";
  };

  document.querySelectorAll(".zoomable-figure").forEach((btn) => {
    btn.addEventListener("click", () => {
      const img = btn.querySelector("img");
      open(
        btn.getAttribute("data-src") || (img ? img.src : ""),
        btn.getAttribute("data-caption") || "",
        img ? img.alt : ""
      );
    });
  });

  lightbox.querySelectorAll("[data-close-lightbox]").forEach((el) => {
    el.addEventListener("click", close);
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && lightbox.classList.contains("is-open")) {
      close();
    }
  });
}

function initBibTeXCopy() {
  const copyBtn = document.getElementById("copy-bibtex");
  const label = document.getElementById("copy-bibtex-label");
  const code = document.getElementById("bibtex-code");
  if (!copyBtn || !label || !code) return;

  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(code.textContent.trim());
      label.textContent = "Copied!";
      setTimeout(() => {
        label.textContent = "Copy";
      }, 2000);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      label.textContent = "Selected";
      setTimeout(() => {
        label.textContent = "Copy";
      }, 2000);
    }
  });
}

document.addEventListener("DOMContentLoaded", () => {
  applySiteConfig();
  initMethodHotspots();
  initTabs();
  initLightbox();
  initBibTeXCopy();
});
