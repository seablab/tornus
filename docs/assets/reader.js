(() => {
  const $ = (s) => document.querySelector(s);
  const all = (s) => Array.from(document.querySelectorAll(s));
  const each = (s, f) => all(s).forEach(f);
  const mark = (b, alive) => b.setAttribute("aria-pressed", String(alive));

  /* Bibliography type filter (on /research/) */
  function filter(kind) {
    each("[data-show]", (b) => mark(b, b.dataset.show === kind));
    each(".entry", (a) => {
      a.hidden = kind !== "all" && a.dataset.kind !== kind;
    });
  }
  each("[data-show]", (b) => {
    b.addEventListener("click", () => filter(b.dataset.show));
  });

  /* Mobile collapsible TOC */
  const mobile = $(".mobile-toc");
  if (mobile) {
    each(".mobile-toc a", (a) => {
      a.addEventListener("click", () => {
        mobile.open = false;
      });
    });
  }

  /* Scroll-spy for Contents rail */
  const headings = all("#fulltext h2[id]");
  if (headings.length && all("[data-sec]").length) {
    let here = "";
    let tick = 0;
    function updateToc() {
      tick = 0;
      let h = headings[0].id;
      for (const el of headings) {
        if (el.getBoundingClientRect().top < window.innerHeight * 0.26) {
          h = el.id;
        }
      }
      if (h !== here) {
        here = h;
        each("[data-sec]", (a) => {
          if (a.dataset.sec === h) a.setAttribute("aria-current", "location");
          else a.removeAttribute("aria-current");
        });
      }
    }
    window.addEventListener(
      "scroll",
      () => {
        if (!tick) tick = requestAnimationFrame(updateToc);
      },
      { passive: true }
    );
    updateToc();
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(updateToc);
    }
  }

  /* Dialog close handlers (button + backdrop click) */
  each("[data-close]", (b) => {
    b.addEventListener("click", () => {
      const dlg = b.closest("dialog");
      if (dlg) dlg.close();
    });
  });
  each("dialog", (d) => {
    d.addEventListener("click", (e) => {
      const r = d.getBoundingClientRect();
      if (
        e.target === d &&
        (e.clientX < r.left ||
          e.clientX > r.right ||
          e.clientY < r.top ||
          e.clientY > r.bottom)
      ) {
        d.close();
      }
    });
  });

  /* Expanded view modal for tables and figures */
  const zoom = $("#zoom");
  const content = $("#expanded");
  if (zoom && content) {
    let opener = null;
    each("[data-zoom]", (btn) => {
      btn.addEventListener("click", () => {
        const fig = btn.closest("figure");
        if (!fig) return;
        const kind = btn.dataset.zoom;
        const isTable = kind === "table";
        const capEl = fig.querySelector("figcaption");
        const nodes = [];
        if (capEl) {
          const cap = capEl.cloneNode(true);
          cap.id = "expanded-caption";
          nodes.push(cap);
        }
        const target = isTable
          ? fig.querySelector(".tabscroll")
          : fig.querySelector("img.is-active") || fig.querySelector("img");
        if (!target) return;
        const cloned = target.cloneNode(true);
        if (isTable) {
          cloned.setAttribute("aria-labelledby", "expanded-caption");
        } else if (kind === "chart") {
          cloned.classList.add("chart-expanded");
          cloned.classList.remove("is-active");
        }
        nodes.push(cloned);
        const heading = $("#zoom h2");
        if (heading) heading.textContent = isTable ? "Table view" : "Figure view";
        content.replaceChildren(...nodes);
        opener = btn;
        zoom.showModal();
        content.scrollTop = 0;
      });
    });
    zoom.addEventListener("close", () => {
      content.replaceChildren();
      if (opener && typeof opener.focus === "function") opener.focus();
      opener = null;
    });
  }

  /* Citation modal */
  const cite = $("#citation");
  const citeBtn = $("[data-cite]");
  if (cite && citeBtn) {
    let fmt = "plain";
    function setFormat(f) {
      fmt = f;
      each("[data-format]", (b) => mark(b, b.dataset.format === f));
      const plain = $("#plain");
      const bib = $("#bib");
      if (plain) plain.hidden = f !== "plain";
      if (bib) bib.hidden = f === "plain";
      const copyLabel = $("[data-copy] span");
      if (copyLabel) copyLabel.textContent = f === "plain" ? "Copy citation" : "Copy BibTeX";
      const st = $(".copy-status");
      if (st) st.textContent = "";
    }
    citeBtn.addEventListener("click", () => {
      setFormat("plain");
      cite.showModal();
    });
    cite.addEventListener("close", () => {
      if (typeof citeBtn.focus === "function") citeBtn.focus();
    });
    each("[data-format]", (b) => {
      b.addEventListener("click", () => setFormat(b.dataset.format));
    });
    const copyBtn = $("[data-copy]");
    if (copyBtn) {
      copyBtn.addEventListener("click", async () => {
        const item = $("#" + fmt);
        const msg = $(".copy-status");
        if (!item || !msg) return;
        try {
          await navigator.clipboard.writeText(item.textContent);
          msg.textContent = "Copied";
        } catch {
          const range = document.createRange();
          range.selectNodeContents(item);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          try {
            msg.textContent = document.execCommand("copy") ? "Copied" : "Text selected";
          } catch {
            msg.textContent = "Text selected";
          }
        }
      });
    }
  }

  /* Interactive 4-era locked-camera temporal switcher (auto-loops until user clicks) */
  each("[data-era-switcher]", (root) => {
    const pills = Array.from(root.querySelectorAll("[data-era-target]"));
    const imgs = Array.from(root.querySelectorAll(".era-stage img[data-era]"));
    const captions = Array.from(root.querySelectorAll("[data-era-caption]"));
    const loopBtn = root.querySelector("[data-era-loop]");
    const fill = root.querySelector(".era-progress-fill");
    const order = imgs.map((img) => img.dataset.era);
    if (!order.length) return;

    const prefersReduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const INTERVAL_MS = 2800;

    let activeIdx = 0;
    let looping = !prefersReduced;
    let hovered = false;
    let timer = null;

    function restartProgress() {
      if (!fill) return;
      fill.style.animation = "none";
      void fill.offsetWidth;
      fill.style.animation = "";
    }

    function syncLoopUi() {
      const running = looping && !hovered;
      root.classList.toggle("is-looping", running);
      root.classList.toggle("is-paused", !running);
      if (loopBtn) {
        loopBtn.setAttribute("aria-pressed", String(looping));
        loopBtn.textContent = looping ? "Pause loop" : "Resume loop";
      }
    }

    function showEra(eraId) {
      const idx = order.indexOf(eraId);
      if (idx < 0) return;
      activeIdx = idx;
      imgs.forEach((img) => {
        img.classList.toggle("is-active", img.dataset.era === eraId);
      });
      pills.forEach((btn) => {
        if (btn.classList.contains("era-pill")) {
          btn.setAttribute("aria-pressed", String(btn.dataset.eraTarget === eraId));
        }
      });
      captions.forEach((el) => {
        el.hidden = el.dataset.eraCaption !== eraId;
      });
      if (looping && !hovered) restartProgress();
    }

    function stopTimer() {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    }

    function startTimer() {
      stopTimer();
      if (!looping || hovered) {
        syncLoopUi();
        return;
      }
      syncLoopUi();
      restartProgress();
      timer = window.setInterval(() => {
        const nextIdx = (activeIdx + 1) % order.length;
        showEra(order[nextIdx]);
      }, INTERVAL_MS);
    }

    pills.forEach((btn) => {
      btn.addEventListener("click", () => {
        looping = false;
        stopTimer();
        showEra(btn.dataset.eraTarget);
        syncLoopUi();
      });
    });

    if (loopBtn) {
      loopBtn.addEventListener("click", () => {
        looping = !looping;
        if (looping) {
          hovered = false;
          startTimer();
        } else {
          stopTimer();
          syncLoopUi();
        }
      });
    }

    root.addEventListener("mouseenter", () => {
      if (!looping) return;
      hovered = true;
      stopTimer();
      syncLoopUi();
    });

    root.addEventListener("mouseleave", () => {
      if (!looping) return;
      hovered = false;
      startTimer();
    });

    root.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight") {
        e.preventDefault();
        looping = false;
        stopTimer();
        showEra(order[(activeIdx + 1) % order.length]);
        syncLoopUi();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        looping = false;
        stopTimer();
        showEra(order[(activeIdx - 1 + order.length) % order.length]);
        syncLoopUi();
      } else if (e.key >= "1" && e.key <= String(order.length)) {
        looping = false;
        stopTimer();
        showEra(order[Number(e.key) - 1]);
        syncLoopUi();
      }
    });

    showEra(order[0]);
    startTimer();
  });
})();
