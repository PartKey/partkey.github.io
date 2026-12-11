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
    title: "Attention Probe",
    img: "assets/images/attention_probe.jpg",
    alt: "Detailed diagram of the Attention Probe",
  },
  upsampling: {
    title: "Upsampling Probe",
    img: "assets/images/upsampling_probe.jpg",
    alt: "Detailed diagram of the Upsampling Probe",
  },
  completion: {
    title: "In-Place Part Completion",
    img: "assets/images/completion.jpg",
    alt: "Detailed diagram of In-Place Part Completion",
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

function initLightboxAndHotspots() {
  const lightbox = document.getElementById("lightbox");
  const titleEl = document.getElementById("lightbox-title");
  const imgEl = document.getElementById("lightbox-img");
  const capEl = document.getElementById("lightbox-caption");
  if (!lightbox || !imgEl) return;

  const open = ({ src, alt = "", title = "", caption = "" }) => {
    imgEl.src = src;
    imgEl.alt = alt;
    if (titleEl) {
      titleEl.textContent = title;
      titleEl.hidden = !title;
    }
    if (capEl) {
      capEl.textContent = caption;
      capEl.hidden = !caption;
    }
    lightbox.classList.add("is-open");
    lightbox.setAttribute("aria-hidden", "false");
    document.body.style.overflow = "hidden";
  };

  const close = () => {
    lightbox.classList.remove("is-open");
    lightbox.setAttribute("aria-hidden", "true");
    document.body.style.overflow = "";
  };

  document.querySelectorAll("[data-module]").forEach((el) => {
    el.addEventListener("click", () => {
      const mod = METHOD_MODULES[el.getAttribute("data-module")];
      if (mod) {
        open({ src: mod.img, alt: mod.alt, title: mod.title });
      }
    });
  });

  document.querySelectorAll(".zoomable-figure").forEach((btn) => {
    btn.addEventListener("click", () => {
      const img = btn.querySelector("img");
      open({
        src: btn.getAttribute("data-src") || (img ? img.src : ""),
        caption: btn.getAttribute("data-caption") || "",
        alt: img ? img.alt : "",
      });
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
  initTabs();
  initLightboxAndHotspots();
  initBibTeXCopy();
});
