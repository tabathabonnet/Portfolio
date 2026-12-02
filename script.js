// ============================================
// Menu mobile
// ============================================
const navToggle = document.querySelector(".nav-toggle");
const mainNav = document.querySelector(".main-nav");

if (navToggle && mainNav) {
  navToggle.addEventListener("click", () => {
    const open = mainNav.classList.toggle("open");
    navToggle.setAttribute("aria-expanded", open ? "true" : "false");
    navToggle.textContent = open ? "Fermer" : "Menu";
  });
}

// ============================================
// Page d'accueil — aperçu au survol de l'index de travaux
// ============================================
const preview = document.querySelector(".hover-preview");
const previewImg = preview ? preview.querySelector("img") : null;
const indexRows = document.querySelectorAll(".index-row");

if (preview && previewImg && indexRows.length) {
  indexRows.forEach((row) => {
    const src = row.getAttribute("data-thumb");
    row.addEventListener("mouseenter", () => {
      if (src) previewImg.setAttribute("src", src);
      preview.classList.add("active");
    });
    row.addEventListener("mouseleave", () => {
      preview.classList.remove("active");
    });
  });

  document.addEventListener("mousemove", (e) => {
    preview.style.left = e.clientX + "px";
    preview.style.top = e.clientY + "px";
  });
}

// ============================================
// Page projets — filtres par catégorie
// ============================================
const filterButtons = document.querySelectorAll(".filter-btn");
const workCards = document.querySelectorAll(".work-card");

if (filterButtons.length && workCards.length) {
  filterButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      filterButtons.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const filter = btn.getAttribute("data-filter");

      workCards.forEach((card) => {
        const cats = (card.getAttribute("data-category") || "").split(/\s+/).filter(Boolean);
        const show = filter === "all" || cats.includes(filter);
        card.hidden = !show;
      });
    });
  });
}

// ============================================
// Animations en boucle : lecture seulement quand elles sont visibles
// (économise la batterie et la bande passante)
// ============================================
const loopVideos = document.querySelectorAll("video[data-loop]");

if (loopVideos.length) {
  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          const v = entry.target;
          if (entry.isIntersecting) {
            const p = v.play();
            if (p && p.catch) p.catch(() => {});
          } else {
            v.pause();
          }
        });
      },
      { rootMargin: "200px 0px", threshold: 0.01 }
    );
    loopVideos.forEach((v) => io.observe(v));
  } else {
    loopVideos.forEach((v) => {
      const p = v.play();
      if (p && p.catch) p.catch(() => {});
    });
  }
}

// ============================================
// Vidéos Instagram / TikTok / YouTube / Vimeo : chargées au clic,
// une seule à la fois (lancer une vidéo remet les autres à l'état d'aperçu)
// ============================================
const videoFrames = document.querySelectorAll(".video-facade");

function resetVideo(frame) {
  const iframe = frame.querySelector("iframe");
  if (iframe) iframe.remove();
  const play = frame.querySelector(".video-play");
  if (play) play.hidden = false;
  frame.classList.remove("is-playing");
}

videoFrames.forEach((frame) => {
  const play = frame.querySelector(".video-play");
  if (!play || frame.classList.contains("video-external")) return;
  play.addEventListener("click", (e) => {
    e.preventDefault();
    videoFrames.forEach((other) => {
      if (other !== frame && other.classList.contains("is-playing")) resetVideo(other);
    });
    const iframe = document.createElement("iframe");
    iframe.src = frame.getAttribute("data-src");
    iframe.title = frame.getAttribute("data-title") || "Vidéo";
    iframe.setAttribute("allow", "autoplay; fullscreen; picture-in-picture; encrypted-media");
    iframe.setAttribute("allowfullscreen", "");
    iframe.setAttribute("scrolling", "no");
    frame.appendChild(iframe);
    play.hidden = true;
    frame.classList.add("is-playing");
  });
});

// ============================================
// Curseur : un point qui inverse les couleurs du site
// et grossit au survol des éléments cliquables (souris uniquement)
// ============================================
(function () {
  if (!window.matchMedia || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;

  const CLICKABLE =
    "a, button, [role='button'], summary, label, select, input, textarea, .filter-btn, .video-play, img[data-zoom]";
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const wrap = document.createElement("div");
  wrap.className = "cursor";
  wrap.setAttribute("aria-hidden", "true");
  const dot = document.createElement("div");
  dot.className = "cursor-dot";
  wrap.appendChild(dot);
  document.body.appendChild(wrap);

  let x = -100, y = -100, cx = -100, cy = -100, shown = false, raf = 0;

  const tick = () => {
    const k = reduce ? 1 : 0.28; // léger retard, très discret
    cx += (x - cx) * k;
    cy += (y - cy) * k;
    wrap.style.transform = `translate3d(${cx}px, ${cy}px, 0)`;
    if (Math.abs(x - cx) > 0.1 || Math.abs(y - cy) > 0.1) raf = requestAnimationFrame(tick);
    else raf = 0;
  };

  document.addEventListener("mousemove", (e) => {
    x = e.clientX;
    y = e.clientY;
    if (!shown) {
      shown = true;
      cx = x;
      cy = y;
      document.documentElement.classList.add("has-cursor");
      wrap.classList.add("on");
    }
    if (!raf) raf = requestAnimationFrame(tick);
  }, { passive: true });

  document.addEventListener("mouseover", (e) => {
    const t = e.target;
    if (t && t.tagName === "IFRAME") wrap.classList.remove("on"); // dans une vidéo : curseur normal
    else if (shown) wrap.classList.add("on");
    // sur l'accueil, l'aperçu d'image suit déjà la souris : on masque le point
    wrap.classList.toggle("off", !!(t && t.closest && t.closest(".index-row, .hover-preview")));
    dot.classList.toggle("grow", !!(t && t.closest && t.closest(CLICKABLE)));
  });
  document.documentElement.addEventListener("mouseleave", () => wrap.classList.remove("on"));
  document.documentElement.addEventListener("mouseenter", () => { if (shown) wrap.classList.add("on"); });
  document.addEventListener("mousedown", () => dot.classList.add("press"));
  document.addEventListener("mouseup", () => dot.classList.remove("press"));
})();

// ============================================
// Zoom sur les images : clic (ou toucher) pour ouvrir ;
// molette / pincement / double-clic pour zoomer, glisser pour se déplacer,
// flèches ou glissement latéral pour passer à l'image suivante, Échap pour fermer
// ============================================
(function () {
  const imgs = Array.from(document.querySelectorAll("main img, .project-hero-img img")).filter(
    (i) => !i.closest("a, .hover-preview, .video-facade, [data-nozoom]")
  );
  const unique = Array.from(new Set(imgs));
  if (!unique.length) return;

  const lb = document.createElement("div");
  lb.className = "lb";
  lb.hidden = true;
  lb.setAttribute("role", "dialog");
  lb.setAttribute("aria-modal", "true");
  lb.setAttribute("aria-label", "Image agrandie");
  lb.innerHTML =
    '<div class="lb-stage"><img alt="" draggable="false"></div>' +
    '<div class="lb-count" aria-live="polite"></div>' +
    '<button type="button" class="lb-btn lb-close" aria-label="Fermer">Fermer</button>' +
    '<button type="button" class="lb-btn lb-prev" aria-label="Image précédente">←</button>' +
    '<button type="button" class="lb-btn lb-next" aria-label="Image suivante">→</button>';
  document.body.appendChild(lb);

  const stage = lb.querySelector(".lb-stage");
  const im = stage.querySelector("img");
  const count = lb.querySelector(".lb-count");
  const btnClose = lb.querySelector(".lb-close");
  const btnPrev = lb.querySelector(".lb-prev");
  const btnNext = lb.querySelector(".lb-next");

  const MAX = 5, TAP_ZOOM = 2.6;
  let idx = 0, s = 1, tx = 0, ty = 0, lastFocus = null;

  const apply = () => { im.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${s})`; };
  const clamp = () => {
    if (s <= 1) { s = 1; tx = 0; ty = 0; return; }
    const mx = Math.max(0, (im.offsetWidth * s - stage.clientWidth) / 2);
    const my = Math.max(0, (im.offsetHeight * s - stage.clientHeight) / 2);
    tx = Math.min(mx, Math.max(-mx, tx));
    ty = Math.min(my, Math.max(-my, ty));
  };
  // zoome autour d'un point (cx, cy) de l'écran
  const zoomAt = (s2, cx, cy) => {
    s2 = Math.min(MAX, Math.max(1, s2));
    const r = stage.getBoundingClientRect();
    const px = cx - r.left - r.width / 2;
    const py = cy - r.top - r.height / 2;
    const f = s2 / s;
    tx = px - (px - tx) * f;
    ty = py - (py - ty) * f;
    s = s2;
    clamp();
    apply();
    lb.classList.toggle("zoomed", s > 1);
  };
  const reset = () => { s = 1; tx = 0; ty = 0; apply(); lb.classList.remove("zoomed"); };

  const show = (i) => {
    idx = (i + unique.length) % unique.length;
    const src = unique[idx];
    reset();
    im.src = src.currentSrc || src.src;
    im.alt = src.alt || "";
    count.textContent = unique.length > 1 ? `${idx + 1} / ${unique.length}` : "";
    const many = unique.length > 1;
    btnPrev.hidden = btnNext.hidden = !many;
    // précharge la voisine
    if (many) [idx + 1, idx - 1].forEach((j) => { const n = unique[(j + unique.length) % unique.length]; const p = new Image(); p.src = n.currentSrc || n.src; });
  };

  const open = (i) => {
    lastFocus = document.activeElement;
    show(i);
    lb.hidden = false;
    requestAnimationFrame(() => lb.classList.add("open"));
    document.documentElement.classList.add("lb-lock");
    btnClose.focus({ preventScroll: true });
  };
  const close = () => {
    lb.classList.remove("open");
    lb.hidden = true;
    document.documentElement.classList.remove("lb-lock");
    im.removeAttribute("src");
    if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
  };

  unique.forEach((el, i) => {
    el.setAttribute("data-zoom", "");
    el.setAttribute("tabindex", "0");
    el.setAttribute("role", "button");
    el.setAttribute("aria-label", (el.alt ? el.alt + " — " : "") + "agrandir l'image");
    el.addEventListener("click", (e) => { e.preventDefault(); open(i); });
    el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(i); } });
  });

  btnClose.addEventListener("click", close);
  btnPrev.addEventListener("click", () => show(idx - 1));
  btnNext.addEventListener("click", () => show(idx + 1));

  document.addEventListener("keydown", (e) => {
    if (lb.hidden) return;
    if (e.key === "Escape") close();
    else if (e.key === "ArrowLeft") show(idx - 1);
    else if (e.key === "ArrowRight") show(idx + 1);
    else if (e.key === "+" || e.key === "=") zoomAt(s * 1.4, innerWidth / 2, innerHeight / 2);
    else if (e.key === "-") zoomAt(s / 1.4, innerWidth / 2, innerHeight / 2);
    else if (e.key === "Tab") { // garde le focus dans la fenêtre
      const f = [btnClose, btnPrev, btnNext].filter((b) => !b.hidden);
      const i = f.indexOf(document.activeElement);
      e.preventDefault();
      f[(i + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
    }
  });

  // molette : zoom sur le pointeur
  stage.addEventListener("wheel", (e) => {
    e.preventDefault();
    zoomAt(s * Math.exp(-e.deltaY * 0.0022), e.clientX, e.clientY);
  }, { passive: false });

  // pointeurs : déplacement, pincement, tap
  const ptrs = new Map();
  let startDist = 0, startScale = 1, down = null, pinched = false, lastTap = 0;

  const dist = () => { const [a, b] = Array.from(ptrs.values()); return Math.hypot(a.x - b.x, a.y - b.y); };
  const mid = () => { const [a, b] = Array.from(ptrs.values()); return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };

  stage.addEventListener("pointerdown", (e) => {
    stage.setPointerCapture(e.pointerId);
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.size === 1) {
      down = { x: e.clientX, y: e.clientY, t: Date.now(), moved: false, onImg: e.target === im };
      pinched = false;
    } else if (ptrs.size === 2) {
      pinched = true;
      startDist = dist();
      startScale = s;
    }
  });

  stage.addEventListener("pointermove", (e) => {
    if (!ptrs.has(e.pointerId)) return;
    const prev = ptrs.get(e.pointerId);
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.size === 2) {
      const m = mid();
      zoomAt(startScale * (dist() / startDist), m.x, m.y);
      return;
    }
    if (!down || pinched) return;
    const dx = e.clientX - down.x, dy = e.clientY - down.y;
    if (Math.abs(dx) + Math.abs(dy) > 6) down.moved = true;
    if (s > 1) {
      tx += e.clientX - prev.x;
      ty += e.clientY - prev.y;
      clamp();
      apply();
    }
  });

  const end = (e) => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.delete(e.pointerId);
    if (ptrs.size > 0 || !down) return;
    const d = down;
    down = null;
    if (pinched) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.moved) { // simple clic ou toucher
      const onImg = d.onImg;
      const now = Date.now();
      if (!onImg) { close(); return; } // clic sur le fond
      if (e.pointerType === "mouse") { zoomAt(s > 1 ? 1 : TAP_ZOOM, e.clientX, e.clientY); }
      else if (now - lastTap < 320) { zoomAt(s > 1 ? 1 : TAP_ZOOM, e.clientX, e.clientY); lastTap = 0; }
      else lastTap = now;
      return;
    }
    if (s === 1) { // glissement sans zoom : image suivante / précédente / fermer
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.3) show(idx + (dx < 0 ? 1 : -1));
      else if (dy > 90 && dy > Math.abs(dx) * 1.3) close();
    }
  };
  stage.addEventListener("pointerup", end);
  stage.addEventListener("pointercancel", (e) => { ptrs.delete(e.pointerId); down = null; });
})();
