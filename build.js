#!/usr/bin/env node
/* ============================================================
   build.js — génère le site à partir des fiches de contenu.

   Entrée  : content/site.json
             content/projets/*.json   (une fiche = un projet)
             pages/*.html             (accueil + à propos, avec jetons {{…}})
             style.css, script.js, _img/
   Sortie  : dist/                    (le site prêt à publier)

   Aucune dépendance : seul Node.js (>= 18) est nécessaire.
   Commande : node build.js
   ============================================================ */

'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = __dirname;
const OUT = path.join(ROOT, 'dist');
const warnings = [];
const warn = (m) => warnings.push(m);

/* ---------- utilitaires ---------- */

const esc = (s) =>
  String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

// Retire l'éventuel "/" initial et encode les caractères spéciaux (espaces, accents…)
// Index des fichiers de _img (nom -> chemins), pour retrouver un fichier déplacé dans un autre dossier.
let _imgIndex = null;
const imgIndex = () => {
  if (_imgIndex) return _imgIndex;
  _imgIndex = new Map();
  const walk = (dir, rel) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else {
        const k = e.name.toLowerCase();
        if (!_imgIndex.has(k)) _imgIndex.set(k, []);
        _imgIndex.get(k).push(`_img/${r}`);
      }
    }
  };
  walk(path.join(ROOT, '_img'), '');
  return _imgIndex;
};

const _fixed = new Map();
// Si un fichier de _img n'existe plus à l'endroit indiqué (déplacé dans un sous-dossier, par ex.),
// on le retrouve par son nom, à condition qu'il n'y en ait qu'un seul.
function resolveMoved(clean) {
  if (!/^_img\//.test(clean) || fs.existsSync(path.join(ROOT, clean))) return clean;
  if (_fixed.has(clean)) return _fixed.get(clean);
  const hits = imgIndex().get(path.basename(clean).toLowerCase()) || [];
  const res = hits.length === 1 ? hits[0] : clean;
  _fixed.set(clean, res);
  if (res !== clean) warnings.push(`chemin corrigé automatiquement : ${clean} → ${res} (rouvre le fichier dans le CMS et enregistre pour le mettre à jour)`);
  return res;
}

const normPath = (p) => {
  const clean = String(p || '').trim().replace(/^\.?\/+/, '');
  let dec = clean;
  try { dec = decodeURI(clean); } catch (e) { /* garde tel quel */ }
  return encodeURI(resolveMoved(dec));
};
const diskPath = (p) => path.join(ROOT, decodeURI(normPath(p)));

const slugify = (s) =>
  String(s)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '-')
    .replace(/^-+|-+$/g, '');

// Texte multi-lignes -> paragraphes (une ligne vide = nouveau paragraphe)
const paragraphs = (text, indent = '') =>
  String(text || '')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `${indent}<p>${esc(p).replace(/\n/g, ' ')}</p>`)
    .join('\n');

const readJSON = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`Fichier illisible : ${path.relative(ROOT, file)} (${e.message})`);
  }
};

/* ---------- dimensions des images (détection portrait/paysage) ---------- */

const sizeCache = new Map();

function readSize(file) {
  if (sizeCache.has(file)) return sizeCache.get(file);
  let size = null;
  try {
    const b = fs.readFileSync(file);
    if (b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP') {
      const kind = b.slice(12, 16).toString();
      if (kind === 'VP8 ') {
        size = { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
      } else if (kind === 'VP8L') {
        size = {
          w: 1 + (b[21] | ((b[22] & 0x3f) << 8)),
          h: 1 + ((b[22] >> 6) | (b[23] << 2) | ((b[24] & 0x0f) << 10)),
        };
      } else if (kind === 'VP8X') {
        size = { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
      }
    } else if (b[0] === 0x89 && b.slice(1, 4).toString() === 'PNG') {
      size = { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
    } else if (b[0] === 0xff && b[1] === 0xd8) {
      let i = 2;
      while (i < b.length - 9) {
        if (b[i] !== 0xff) { i++; continue; }
        const m = b[i + 1];
        if (m === 0xff) { i++; continue; }
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
          size = { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
          break;
        }
        if (m === 0x01 || (m >= 0xd0 && m <= 0xd9)) { i += 2; continue; }
        i += 2 + b.readUInt16BE(i + 2);
      }
    }
  } catch (_) { /* fichier absent : signalé ailleurs */ }
  sizeCache.set(file, size);
  return size;
}

const isPortrait = (src) => {
  const s = readSize(diskPath(src));
  return !!(s && s.h > s.w);
};

/* ---------- morceaux de page communs ---------- */

// Adresses propres : /projets au lieu de /projets.html (GitHub Pages sert les deux ; l'accueil devient « ./ »)
const url = (f) => (f === 'index.html' ? './' : f.replace(/\.html$/, ''));

const head = (title, description) => `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter+Tight:wght@400;500;600&display=swap" rel="stylesheet">
<link rel="stylesheet" href="style.css">
</head>
<body>
`;

let BRAND = { name: 'Tabatha', tagline: 'Portfolio' };

const header = (active) => {
  const cur = (k) => (active === k ? ' aria-current="page"' : '');
  return `<header class="site-header">
  <div class="wrap grid-12">
    <a class="logo" href="./">${esc(BRAND.name)}${BRAND.tagline ? ` <span>— ${esc(BRAND.tagline)}</span>` : ''}</a>
    <nav class="main-nav" id="main-nav">
      <a href="./"${cur('home')}>Accueil</a>
      <a href="projets"${cur('projects')}>Projets</a>
      <a href="apropos"${cur('about')}>À propos</a>
      <a href="apropos#contact">Contact</a>
    </nav>
    <button class="nav-toggle" aria-expanded="false" aria-controls="main-nav">Menu</button>
  </div>
</header>
`;
};

const footer = (site) => `<footer class="site-footer wrap">
  <div class="grid-12">
    <div class="footer-col">
      <h3>Contact</h3>
      <a href="mailto:${esc(site.email)}">${esc(site.email)}</a>
    </div>
    <div class="footer-col">
      <h3>Réseaux</h3>
      <a href="${esc(site.instagram)}" target="_blank" rel="noopener">Instagram</a>
      <a href="${esc(site.linkedin)}" target="_blank" rel="noopener">LinkedIn</a>
${site.tiktok ? `\n      <a href="${esc(site.tiktok)}" target="_blank" rel="noopener">TikTok</a>` : ''}
    </div>
    <div class="footer-col">
      <h3>Site</h3>
      <a href="./">Accueil</a>
      <a href="projets">Projets</a>
      <a href="apropos">À propos</a>
    </div>
    <p class="footer-legal">© ${new Date().getFullYear()} Tabatha Bonnet — Tous droits réservés. Les images, vidéos et textes de ce site ne peuvent être ni copiés ni réutilisés sans autorisation.</p>
  </div>
</footer>

<script src="script.js"></script>
</body>
</html>
`;

/* ---------- données ---------- */

function loadSite() {
  const s = readJSON(path.join(ROOT, 'content', 'site.json'));
  const link = (v) => (v && String(v).trim()) || '#';
  BRAND = {
    name: (s.header_name && String(s.header_name).trim()) || 'Tabatha',
    // Par défaut « Portfolio ». Dès que le titre est rempli dans le CMS, le sous-titre vide reste vide.
    tagline: (s.header_tagline === undefined && !s.header_name) ? 'Portfolio' : String(s.header_tagline || '').trim(),
  };
  return {
    email: (s.email || 'hello@tabatha.ch').trim(),
    instagram: link(s.instagram),
    linkedin: link(s.linkedin),
    tiktok: (s.tiktok && String(s.tiktok).trim()) || '',
    favicon: (s.favicon && String(s.favicon).trim()) || '',
    share_image: (s.share_image && String(s.share_image).trim()) || '',
    url: ((s.url && String(s.url).trim()) || 'https://tabathabonnet.ch').replace(/\/+$/, ''),
  };
}

function loadProjects() {
  const dir = path.join(ROOT, 'content', 'projets');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')) : [];
  const list = [];
  for (const f of files) {
    const d = readJSON(path.join(dir, f));
    if (d.published === false) continue; // brouillon : non publié
    const slug = slugify(path.basename(f, '.json'));
    if (!d.title) { warn(`${f} : pas de titre, projet ignoré.`); continue; }
    list.push({
      ...d,
      slug,
      file: `projet-${slug}.html`,
      layout: d.layout || 'photo',
      categories: Array.isArray(d.categories) ? d.categories : [],
      order: Number.isFinite(Number(d.order)) && d.order !== '' && d.order != null ? Number(d.order) : 999,
    });
  }
  list.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title, 'fr'));
  return list;
}

const checkImage = (src, where) => {
  if (!src) return;
  if (!fs.existsSync(diskPath(src))) warn(`${where} : image introuvable → ${src}`);
};

/* ---------- animation en boucle (MP4 / WebM, ou GIF en dernier recours) ---------- */

const MAX_LOOP_MB = 5;
const loopSizes = { full: 'span-12', wide: 'span-8', half: 'span-6' };

// Une animation -> <video> muette qui boucle (ou <img> pour un GIF).
function loopTag(src, alt, where, poster) {
  const file = diskPath(src);
  if (!fs.existsSync(file)) warn(`${where} : animation introuvable → ${src}`);
  else {
    const mb = fs.statSync(file).size / 1048576;
    if (mb > MAX_LOOP_MB) warn(`${where} : animation lourde (${mb.toFixed(1)} Mo) → ${src}. Vise moins de ${MAX_LOOP_MB} Mo (MP4 plutôt que GIF).`);
  }
  const a = esc(alt || 'Animation');
  if (/\.gif$/i.test(src)) return `<img src="${esc(normPath(src))}" alt="${a}" loading="lazy">`;
  const type = /\.webm$/i.test(src) ? 'video/webm' : 'video/mp4';
  const p = poster ? ` poster="${esc(normPath(poster))}"` : '';
  return `<video data-loop muted loop playsinline preload="none"${p} aria-label="${a}"><source src="${esc(normPath(src))}" type="${type}"></video>`;
}

// Fichiers d'un bloc « animation » : liste (nouveau) ou fichier unique (anciennes fiches).
const loopFiles = (b) => {
  const many = (Array.isArray(b.videos) ? b.videos : []).filter(Boolean);
  if (many.length) return many;
  const one = b.video || b.file || b.image;
  return one ? [one] : [];
};
const loopCols = (b) => {
  const n = Number(b.columns);
  return n === 2 || n === 3 ? n : 1;
};

const eyebrowOf = (p) => [p.discipline, p.year].filter(Boolean).join(' — ');
const imgAlt = (p, n) => `${p.title} — Tabatha Bonnet (${n})`;

/* ---------- accès réseau à la construction (vignettes, liens TikTok courts) ----------
   Tout est facultatif : si le réseau ne répond pas, le site se construit quand même
   (la vidéo s'affiche alors sur un fond noir, sans vignette). */

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

function curl(args, timeout = 15) {
  try {
    const r = spawnSync('curl', ['-sSLf', '-m', String(timeout), '-A', UA, ...args], { maxBuffer: 30 * 1024 * 1024 });
    return r.status === 0 && r.stdout ? r.stdout : null;
  } catch (e) {
    return null;
  }
}

const imageExt = (b) =>
  b && b.length > 2000
    ? b[0] === 0xff && b[1] === 0xd8 ? 'jpg'
    : b[0] === 0x89 && b[1] === 0x50 ? 'png'
    : b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP' ? 'webp'
    : null
    : null;

const thumbCache = new Map();
const refused = new Set(); // vidéos que la plateforme refuse d'intégrer

// Télécharge l'image d'aperçu d'une vidéo dans dist/_vignettes/ ; renvoie son chemin relatif, ou '' si indisponible.
function videoThumb(kind, id, tag) {
  const key = `${kind}-${tag}`;
  if (thumbCache.has(key)) return thumbCache.get(key);
  let img = null;
  if (kind === 'instagram') {
    const html = curl([`https://www.instagram.com/${id.type}/${id.code}/embed/`]);
    const text = html ? html.toString('utf8') : '';
    const m = text.match(/<img[^>]*EmbeddedMediaImage[^>]*?\ssrc="([^"]+)"/);
    if (m) img = curl([m[1].replace(/&amp;/g, '&')]);
    else if (/may be broken|may have been removed|peut être brisé|a peut-être été supprimée/.test(text)) refused.add(key);
  } else if (kind === 'youtube') {
    img = curl([`https://img.youtube.com/vi/${id}/maxresdefault.jpg`]) || curl([`https://img.youtube.com/vi/${id}/hqdefault.jpg`]);
  } else if (kind === 'vimeo') {
    const j = curl([`https://vimeo.com/api/oembed.json?url=${encodeURIComponent('https://vimeo.com/' + id)}`]);
    try {
      const u = JSON.parse(j.toString('utf8')).thumbnail_url;
      img = curl([u.replace(/_\d+x\d+(\.\w+)?$/, '_1280$1')]) || curl([u]);
    } catch (e) { /* pas de vignette */ }
  }
  let out = '';
  const ext = imageExt(img);
  if (ext) {
    const name = `${key.replace(/[^\w-]/g, '_')}.${ext}`;
    fs.mkdirSync(path.join(OUT, '_vignettes'), { recursive: true });
    fs.writeFileSync(path.join(OUT, '_vignettes', name), img);
    out = `_vignettes/${name}`;
  }
  thumbCache.set(key, out);
  return out;
}

/* ---------- identification du lien vidéo ---------- */

// TikTok : lien complet (…/@compte/video/123…), ou lien court (vm.tiktok.com/…, tiktok.com/t/…) résolu à la construction.
function tiktokId(v) {
  const s = String(v || '').trim();
  let m = s.match(/tiktok\.com\/(?:@[\w.\-]+\/video|embed(?:\/v2)?|player\/v1)\/(\d{8,})/);
  if (m) return m[1];
  if (/^https?:\/\/(?:(?:vm|vt)\.tiktok\.com\/|(?:www\.)?tiktok\.com\/t\/)/.test(s)) {
    const final = curl(['-o', '/dev/null', '-w', '%{url_effective}', s]);
    m = final && final.toString('utf8').match(/\/video\/(\d{8,})/);
    if (m) return m[1];
    warn(`Lien TikTok court non résolu. Ouvre la vidéo dans ton navigateur et colle le lien complet (tiktok.com/@compte/video/…) → ${s}`);
  }
  return null;
}

function videoInfo(v) {
  const s = String(v || '').trim();
  let m;
  if ((m = s.match(/instagram\.com\/(?:[\w.]+\/)?(reels?|p|tv)\/([\w-]+)/))) {
    const type = m[1] === 'reels' ? 'reel' : m[1];
    return { kind: 'instagram', id: { type, code: m[2] }, tag: `${type}-${m[2]}` };
  }
  if (/tiktok\.com/.test(s)) {
    const id = tiktokId(s);
    return id ? { kind: 'tiktok', id, tag: id } : null;
  }
  if ((m = s.match(/vimeo\.com\/(?:video\/)?(\d+)/)) || /^\d+$/.test(s)) {
    const id = m ? m[1] : s;
    return { kind: 'vimeo', id, tag: id };
  }
  if ((m = s.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/))([\w-]{6,})/)) || /^[\w-]{11}$/.test(s)) {
    const id = m ? m[1] : s;
    return { kind: 'youtube', id, tag: id };
  }
  return null;
}

const PROVIDERS = { instagram: 'Instagram', tiktok: 'TikTok', vimeo: 'Vimeo', youtube: 'YouTube' };

/* Cadre vidéo commun à toutes les mises en page (null si lien non reconnu).
   La vidéo n'est chargée qu'au clic (script.js) : une seule vidéo à la fois,
   page légère, et aucune donnée envoyée aux plateformes avant que la visiteuse ne lance la lecture.
   Sans JavaScript, le cadre est un simple lien vers la vidéo. */
function videoEmbed(b, p, pad) {
  const info = videoInfo(b.url);
  if (!info) return null;
  const { kind, id, tag } = info;
  let src, vertical = !!b.vertical, extra = '';
  if (kind === 'instagram') {
    src = `https://www.instagram.com/${id.type}/${id.code}/embed/`;
    vertical = true;
    extra = ' instagram';
  } else if (kind === 'tiktok') {
    src = `https://www.tiktok.com/player/v1/${id}?music_info=1&description=1&autoplay=1`;
    vertical = true;
  } else if (kind === 'vimeo') {
    src = `https://player.vimeo.com/video/${id}?title=0&byline=0&portrait=0&autoplay=1`;
  } else {
    src = `https://www.youtube.com/embed/${id}?autoplay=1`;
  }
  const href = /^https?:\/\//.test(String(b.url).trim()) ? String(b.url).trim() : src.replace(/[?&]autoplay=1/, '');
  let thumb = '';
  let external = false;
  if (b.cover) checkImage(b.cover, `${p.title} (aperçu vidéo)`);
  // On interroge toujours la plateforme : elle peut refuser l'intégration (compte privé, contenu soumis à une limite d'âge…).
  const auto = videoThumb(kind, id, tag);
  if (refused.has(`${kind}-${tag}`)) {
    external = true;
    warn(`${p.title} : ${PROVIDERS[kind]} refuse d'intégrer cette vidéo (compte privé, contenu soumis à une limite d'âge ou supprimé). Elle s'affiche comme un lien vers ${PROVIDERS[kind]} → ${b.url}`);
  }
  thumb = b.cover ? normPath(b.cover) : auto;
  if (!thumb && !external && kind !== 'tiktok') warn(`${p.title} : aperçu de la vidéo ${PROVIDERS[kind]} introuvable (réseau ou lien non public). Tu peux ajouter une « Image d'aperçu » dans le bloc.`);
  return `${pad}<div class="video-frame video-facade${vertical ? ' vertical' : ''}${extra}${external ? ' video-external' : ''}" data-src="${esc(src)}" data-title="${esc(`Vidéo — ${p.title}`)}">
${pad}  <a class="video-play" href="${esc(href)}" target="_blank" rel="noopener" aria-label="${external ? `Voir la vidéo sur ${PROVIDERS[kind]}` : `Lire la vidéo (${PROVIDERS[kind]})`}">${thumb ? `
${pad}    <img src="${esc(thumb)}" alt="" loading="lazy">` : ''}
${pad}    <span class="video-label">${external ? `Voir sur ${PROVIDERS[kind]} ↗` : PROVIDERS[kind]}</span>
${pad}    <span class="video-icon" aria-hidden="true"></span>
${pad}  </a>
${pad}</div>${external || b.hide_link ? '' : `
${pad}<a class="video-open" href="${esc(href)}" target="_blank" rel="noopener">Ouvrir sur ${PROVIDERS[kind]} ↗</a>`}`;
}

/* ---------- éléments d'en-tête de projet ---------- */

function metaRow(p) {
  const items = [
    ['Rôle', p.role],
    ['Client', p.client],
    ['Outils', p.tools],
    ['Année', p.year],
  ].filter(([, v]) => v && String(v).trim());
  return items
    .map(
      ([k, v]) => `        <div>
          <span class="eyebrow">${k}</span><br>
          ${esc(v)}
        </div>`
    )
    .join('\n');
}

function projectHead(p) {
  return `  <section class="project-head wrap">
    <div class="grid-12">
      <h1 class="project-title">${esc(p.title)}</h1>
      <div class="project-meta-row">
${metaRow(p)}
      </div>
    </div>
  </section>
`;
}

function projectNav(p, all) {
  const i = all.findIndex((x) => x.slug === p.slug);
  const next = all.length > 1 ? all[(i + 1) % all.length] : null;
  return `  <div class="wrap">
    <nav class="project-nav">
      <a href="projets">← Retour aux projets</a>${next ? `\n      <a href="${esc(url(next.file))}">Projet suivant →</a>` : ''}
    </nav>
  </div>
`;
}

/* ---------- mise en page 1 : PHOTO (hero + texte + galerie) ---------- */

function renderPhoto(p, all) {
  checkImage(p.cover, p.title + ' (couverture)');
  const gallery = (p.gallery || []).filter(Boolean);
  const imgs = gallery
    .map((src, i) => {
      checkImage(src, p.title + ' (galerie)');
      return `        <img src="${esc(normPath(src))}" alt="${esc(imgAlt(p, i + 1))}" loading="lazy"${isPortrait(src) ? ' class="portrait"' : ''}>`;
    })
    .join('\n');
  const intro = paragraphs(p.intro, '        ');
  return `<main>

${projectHead(p)}
  <div class="wrap">
    <div class="project-hero-img${p.cover_vertical ? ' portrait' : ''}"><img src="${esc(normPath(p.cover))}" alt="${esc(p.title)} — Tabatha Bonnet" style="width:100%;height:100%;object-fit:cover;"></div>
  </div>

  <section class="project-body wrap">
    <div class="grid-12">${intro ? `
      <div class="project-text">
${intro}
      </div>
` : ''}
      <div class="project-gallery">
${imgs}
      </div>
    </div>
  </section>

${projectNav(p, all)}
</main>
`;
}

/* ---------- mise en page 2 : BLOCS (étude de cas) ---------- */

const RATIOS = ['16-9', '3-2', '4-3', '4-5', '3-4', '1-1', '9-16'];
const ratioOf = (r, fallback) => (RATIOS.includes(String(r)) ? String(r) : fallback);

// ----- Logos : adaptation au mode sombre -----
// Un logo SVG « noir » (sans couleur imposée, ou noir pur) est intégré à la page et prend la couleur du texte :
// noir sur fond clair, blanc sur fond sombre. Les autres couleurs du logo restent intactes.
let _logoN = 0;
const MAX_INLINE_SVG = 150 * 1024;
function logoInner(b, alt, style) {
  const src = b.image;
  const isSvg = /\.svg$/i.test(src);
  const mode = ['recolor', 'panel', 'none'].includes(b.dark_mode) ? b.dark_mode : 'auto';
  const f = diskPath(src);
  const size = isSvg && fs.existsSync(f) ? fs.statSync(f).size : 0;
  const recolor = isSvg && size > 0 && style !== 'dark' && (mode === 'recolor' || (mode === 'auto' && size <= MAX_INLINE_SVG));
  const panel = mode === 'panel' || (mode === 'auto' && !recolor && style !== 'dark');
  const img = `<img src="${esc(normPath(src))}" alt="${esc(alt)}">`;
  if (!recolor) return { html: img, cls: mode === 'none' ? '' : panel ? ' logo-panel' : '' };
  try {
    const n = ++_logoN;
    let svg = fs.readFileSync(f, 'utf8')
      .replace(/<\?xml[\s\S]*?\?>/g, '')
      .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*')/gi, '');
    // ids uniques (plusieurs logos sur la même page)
    svg = svg
      .replace(/\bid="([^"]+)"/g, `id="lg${n}-$1"`)
      .replace(/url\(#([^)]+)\)/g, `url(#lg${n}-$1)`)
      .replace(/(xlink:href|href)="#([^"]+)"/g, `$1="#lg${n}-$2"`);
    // noir explicite -> couleur du texte
    const BLACK = '(?:#000000|#000|#010101|#111111|#111|black|rgb\\(\\s*0\\s*,\\s*0\\s*,\\s*0\\s*\\))';
    svg = svg
      .replace(new RegExp(`(fill|stroke)\\s*:\\s*${BLACK}(?![0-9a-f])`, 'gi'), '$1:currentColor')
      .replace(new RegExp(`(fill|stroke)="${BLACK}"`, 'gi'), '$1="currentColor"');
    // éléments sans couleur imposée = noir par défaut -> hérite de currentColor
    svg = svg.replace(/<svg\b([^>]*)>/i, (m, attrs) => {
      attrs = attrs.replace(/\s(width|height)="[^"]*"/g, '');
      attrs = /style="/.test(attrs)
        ? attrs.replace(/style="/, 'style="fill:currentColor;')
        : `${attrs} style="fill:currentColor;"`;
      return `<svg${attrs} role="img" aria-label="${esc(alt)}" focusable="false">`;
    });
    return { html: svg.trim(), cls: ' logo-inline' };
  } catch (e) {
    warn(`Logo ${src} : intégration impossible (${e.message}), image utilisée à la place.`);
    return { html: img, cls: ' logo-panel' };
  }
}

const section = (inner) => `  <section class="block wrap">
    <div class="grid-12">
${inner}
    </div>
  </section>
`;

const figure = (src, alt, ratio, spanClass, caption, lazy = true) => `      <figure class="media-fig ${spanClass}">
        <div class="media ratio-${ratio}">
          <img src="${esc(normPath(src))}" alt="${esc(alt)}"${lazy ? ' loading="lazy"' : ''}>
        </div>${caption ? `
        <figcaption class="caption">${esc(caption)}</figcaption>` : ''}
      </figure>`;

const swatches = (colors) => {
  // Le « # » est facultatif : « a9d598 » et « #a9d598 » sont acceptés.
  const ok = (colors || [])
    .map((c) => String(c).trim())
    .filter((c) => /^#?[0-9a-fA-F]{3,8}$/.test(c))
    .map((c) => (c.startsWith('#') ? c : '#' + c));
  if (!ok.length) return '';
  return `      <div class="swatches">
${ok
  .map(
    (c) => `        <div class="swatch"><div class="chip-color" style="background:${c};"></div><span>${c.toUpperCase()}</span></div>`
  )
  .join('\n')}
      </div>`;
};

// Un bloc peut arriver à plat ({type, label, body…}) ou rangé sous son nom ({type, text:{…}})
const flat = (b) => {
  const inner = b && b[b.type];
  return inner && typeof inner === 'object' && !Array.isArray(inner) ? { ...b, ...inner } : b;
};

function renderBlock(raw, p, n) {
  const b = flat(raw);
  const t = b.type;
  const w = `${p.title} (bloc ${n})`;

  if (t === 'text') {
    if (!String(b.body || '').trim()) return '';
    return section(`      <span class="eyebrow block-label">${esc(b.label || '')}</span>
      <div class="block-copy">
${paragraphs(b.body, '        ')}
      </div>`);
  }
  if (t === 'image') {
    checkImage(b.image, w);
    if (!b.image) return '';
    return section(figure(b.image, b.alt || `${p.title} — visuel`, ratioOf(b.ratio, '16-9'), 'span-12', b.caption));
  }
  if (t === 'loop') {
    const files = loopFiles(b);
    if (!files.length) return '';
    const cols = loopCols(b);
    const ratio = ratioOf(b.ratio, '16-9');
    // 1 colonne : largeur au choix ; 2 ou 3 colonnes : la grille se remplit ligne par ligne.
    const span = cols === 3 ? 'span-4' : cols === 2 ? 'span-6' : loopSizes[b.size] || 'span-12';
    const start = cols === 1 ? (span === 'span-8' ? ' start-3' : span === 'span-6' ? ' start-4' : '') : '';
    const figs = files.map((src, i) => `      <figure class="media-fig ${span}${start}">
        <div class="media ratio-${ratio}">
          ${loopTag(src, `${p.title} — animation ${i + 1}`, w)}
        </div>${files.length === 1 && b.caption ? `
        <figcaption class="caption">${esc(b.caption)}</figcaption>` : ''}
      </figure>`);
    if (files.length > 1 && b.caption) figs.push(`      <p class="caption" style="grid-column: 1 / -1; margin: 0;">${esc(b.caption)}</p>`);
    return section(figs.join('\n'));
  }
  if (t === 'logo') {
    checkImage(b.image, w);
    if (!b.image) return '';
    const variant = ['tinted', 'dark', 'ruled'].includes(b.style) ? ` ${b.style}` : '';
    const lg = logoInner(b, b.alt || `Logo ${p.title}`, b.style);
    return section(`      <figure class="media-fig span-12">
        <div class="block-logo${variant}${lg.cls}">
          ${lg.html}
        </div>
      </figure>`);
  }
  if (t === 'duo' || t === 'trio') {
    const n_ = t === 'duo' ? 2 : 3;
    const span = t === 'duo' ? 'span-6' : 'span-4';
    const ratio = ratioOf(b.ratio, t === 'duo' ? '4-5' : '3-4');
    const figs = [];
    for (let i = 1; i <= n_; i++) {
      const src = b[`image${i}`];
      if (!src) continue;
      checkImage(src, w);
      figs.push(figure(src, b[`alt${i}`] || `${p.title} — visuel ${i}`, ratio, span, b[`caption${i}`]));
    }
    return figs.length ? section(figs.join('\n')) : '';
  }
  if (t === 'offset') {
    checkImage(b.image, w);
    if (!b.image) return '';
    return section(figure(b.image, b.alt || `${p.title} — visuel`, ratioOf(b.ratio, '3-2'), 'span-8 start-5', b.caption));
  }
  if (t === 'gallery') {
    const list = (b.images || []).filter(Boolean);
    if (!list.length) return '';
    const imgs = list
      .map((src, i) => {
        checkImage(src, w);
        return `      <img src="${esc(normPath(src))}" alt="${esc(imgAlt(p, i + 1))}" loading="lazy"${isPortrait(src) ? ' class="portrait"' : ''}>`;
      })
      .join('\n');
    return `  <section class="block wrap">
    <div class="project-gallery">
${imgs}
    </div>
  </section>
`;
  }
  if (t === 'video') {
    const frame = videoEmbed(b, p, '        ');
    if (!frame) { if (b.url) warn(`${w} : lien vidéo non reconnu → ${b.url}`); return ''; }
    return section(`      <figure class="media-fig ${b.half ? 'span-6 video-half' : 'span-12'}">
${frame}${b.caption ? `
        <figcaption class="caption">${esc(b.caption)}</figcaption>` : ''}
      </figure>`);
  }
  if (t === 'palette') {
    const s = swatches(b.colors);
    return s ? section(s) : '';
  }
  warn(`${w} : type de bloc inconnu « ${t} »`);
  return '';
}

function renderBlocks(p, all) {
  checkImage(p.cover, p.title + ' (couverture)');
  const lead = p.lead && String(p.lead).trim()
    ? section(`      <p class="block-lead">${esc(p.lead)}</p>`)
    : '';
  const cover = p.cover
    ? section(figure(p.cover, `${p.title} — visuel principal`, '16-9', 'span-12', '', false))
    : '';
  const list = p.blocks || [];
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const b = list[i], nx = list[i + 1];
    const isHalf = (x) => x && x.type === 'video' && x.half;
    if (isHalf(b) && isHalf(nx)) {
      const fig = (v) => {
        const frame = videoEmbed(v, p, '        ');
        if (!frame) { if (v.url) warn(`${p.title} : lien vidéo non reconnu → ${v.url}`); return ''; }
        return `      <figure class="media-fig span-6 video-half">
${frame}${v.caption ? `
        <figcaption class="caption">${esc(v.caption)}</figcaption>` : ''}
      </figure>`;
      };
      out.push(section([fig(b), fig(nx)].filter(Boolean).join('\n')));
      i++;
    } else out.push(renderBlock(b, p, i + 1));
  }
  const blocks = out.join('\n');
  return `<main>

${projectHead(p)}
${lead}${cover}
${blocks}
${projectNav(p, all)}
</main>
`;
}

/* ---------- mise en page 3 : COLONNE FIXE (infos à gauche, visuels à droite) ---------- */

function renderSplit(p, all) {
  checkImage(p.cover, p.title + ' (couverture)');
  const figs = [];
  const sideTexts = [];
  const half = (src, alt, ratio, caption) => {
    checkImage(src, p.title);
    return `        <figure>
          <div class="media ratio-${ratio}">
            <img src="${esc(normPath(src))}" alt="${esc(alt)}" loading="lazy">
          </div>${caption ? `
          <figcaption class="caption">${esc(caption)}</figcaption>` : ''}
        </figure>`;
  };
  const full = (src, alt, ratio, caption, lazy = true) => {
    checkImage(src, p.title);
    return `        <figure class="full">
          <div class="media ratio-${ratio}">
            <img src="${esc(normPath(src))}" alt="${esc(alt)}"${lazy ? ' loading="lazy"' : ''}>
          </div>${caption ? `
          <figcaption class="caption">${esc(caption)}</figcaption>` : ''}
        </figure>`;
  };

  if (p.cover) figs.push(full(p.cover, `${p.title} — visuel principal`, '16-9', '', false));

  (p.blocks || []).forEach((raw, i) => {
    const b = flat(raw);
    switch (b.type) {
      case 'text': {
        const paras = String(b.body || '').split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean);
        paras.forEach((para, k) =>
          sideTexts.push(`          <p>${esc(k === 0 && b.label ? `${b.label} : ${para}` : para)}</p>`)
        );
        break;
      }
      case 'image':
      case 'offset':
        if (b.image) figs.push(full(b.image, b.alt || `${p.title} — visuel`, ratioOf(b.ratio, b.type === 'offset' ? '3-2' : '16-9'), b.caption));
        break;
      case 'duo':
      case 'trio':
        for (let k = 1; k <= (b.type === 'duo' ? 2 : 3); k++) {
          if (b[`image${k}`])
            figs.push(half(b[`image${k}`], b[`alt${k}`] || `${p.title} — visuel ${k}`, ratioOf(b.ratio, b.type === 'duo' ? '4-5' : '3-4'), b[`caption${k}`]));
        }
        break;
      case 'gallery':
        (b.images || []).filter(Boolean).forEach((src, k) =>
          figs.push(half(src, imgAlt(p, k + 1), isPortrait(src) ? '3-4' : '3-2', ''))
        );
        break;
      case 'loop': {
        const files = loopFiles(b);
        const solo = loopCols(b) === 1;
        const ratio = ratioOf(b.ratio, '16-9');
        files.forEach((src, k) =>
          figs.push(`        <figure${solo ? ' class="full"' : ''}>
          <div class="media ratio-${ratio}">
            ${loopTag(src, `${p.title} — animation ${k + 1}`, `${p.title} (bloc ${i + 1})`)}
          </div>${files.length === 1 && b.caption ? `
          <figcaption class="caption">${esc(b.caption)}</figcaption>` : ''}
        </figure>`)
        );
        if (files.length > 1 && b.caption) figs.push(`        <p class="caption full" style="grid-column: 1 / -1; margin: 0;">${esc(b.caption)}</p>`);
        break;
      }
      case 'logo':
        if (b.image) {
          checkImage(b.image, p.title);
          const variant = ['tinted', 'dark', 'ruled'].includes(b.style) ? ` ${b.style}` : '';
          const lg = logoInner(b, b.alt || `Logo ${p.title}`, b.style);
          figs.push(`        <figure class="full">
          <div class="block-logo${variant}${lg.cls}">
            ${lg.html}
          </div>
        </figure>`);
        }
        break;
      case 'video': {
        const frame = videoEmbed(b, p, '          ');
        if (frame)
          figs.push(`        <figure${b.half ? ' class="video-half"' : ' class="full"'}>
${frame}${b.caption ? `
          <figcaption class="caption">${esc(b.caption)}</figcaption>` : ''}
        </figure>`);
        else if (b.url) warn(`${p.title} : lien vidéo non reconnu → ${b.url}`);
        break;
      }
      case 'palette': {
        const s = swatches(b.colors);
        if (s) figs.push(s.replace(/^ {6}/gm, '        '));
        break;
      }
      default:
        warn(`${p.title} (bloc ${i + 1}) : type « ${b.type} » ignoré dans cette mise en page.`);
    }
  });

  const metaItems = [['Rôle', p.role], ['Client', p.client], ['Outils', p.tools], ['Année', p.year]].filter(
    ([, v]) => v && String(v).trim()
  );
  return `<main>

  <section class="split wrap">
    <div class="grid-12">

      <aside class="split-side">
        <h1 class="side-title">${esc(p.title)}</h1>${p.lead && String(p.lead).trim() ? `
        <p class="side-lead">${esc(p.lead)}</p>` : ''}

        <dl class="side-meta">
${metaItems.map(([k, v]) => `          <div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('\n')}
        </dl>
${sideTexts.length ? `
        <div class="side-text">
${sideTexts.join('\n')}
        </div>
` : ''}
        <a class="side-back" href="projets">← Retour aux projets</a>
      </aside>

      <div class="split-media">

${figs.join('\n\n')}

      </div>
    </div>
  </section>

${projectNav(p, all)}
</main>
`;
}

/* ---------- pages ---------- */

function buildProjectPage(p, all, site) {
  const body =
    p.layout === 'blocks' ? renderBlocks(p, all) : p.layout === 'split' ? renderSplit(p, all) : renderPhoto(p, all);
  const desc =
    (p.description && p.description.trim()) ||
    `${p.title} — ${[p.discipline, p.year].filter(Boolean).join(', ')}. Portfolio de Tabatha Bonnet, interactive media designer à Lausanne.`;
  return (p.theme === 'sombre' ? head(`${p.title} — Tabatha Bonnet`, desc).replace('<html lang="fr">', '<html lang="fr" data-theme="dark">') : head(`${p.title} — Tabatha Bonnet`, desc)) + '\n' + header('') + '\n' + body + '\n' + footer(site);
}

function buildProjectsIndex(all, site) {
  const cards = all
    .map(
      (p) => `      <a class="work-card" href="${esc(url(p.file))}" data-category="${esc(p.categories.join(' '))}">
        <div class="thumb"><img src="${esc(normPath(p.cover))}" alt="${esc(p.title)}"></div>
        <h3>${esc(p.title)}</h3>
        <span class="meta">${esc(eyebrowOf(p))}</span>
      </a>`
    )
    .join('\n\n');
  return (
    head('Projets — Tabatha Bonnet', 'Tous les projets de Tabatha Bonnet, interactive media designer — photographie, illustration, graphisme, motion et vidéo.') +
    '\n' +
    header('projects') +
    `
<main>

  <section class="page-head wrap">
    <div class="grid-12">
      <h1 class="page-title">Projets</h1>
      <div class="filters" role="group" aria-label="Filtrer par catégorie">
        <button class="filter-btn active" data-filter="all">Tout</button>
        <button class="filter-btn" data-filter="photo">Photographie</button>
        <button class="filter-btn" data-filter="graphisme">Graphisme</button>
        <button class="filter-btn" data-filter="illustration">Illustration</button>
        <button class="filter-btn" data-filter="video">Vidéo</button>
      </div>
    </div>
  </section>

  <section class="work-grid wrap">
    <div class="grid-12">

${cards}

    </div>
  </section>

</main>

` +
    footer(site)
  );
}

function workIndexRows(all) {
  return all
    .filter((p) => p.featured !== false && p.featured !== 'false' && p.featured)
    .map((p) => {
      const thumb = p.home_thumb || p.cover;
      checkImage(thumb, p.title + ' (aperçu accueil)');
      return `    <a class="index-row" href="${esc(url(p.file))}" data-thumb="${esc(normPath(thumb))}">
      <span class="index-name">${esc(p.title)}</span>
      <span class="index-cat">${esc(p.discipline || '')}</span>
      <span class="index-year">${esc(p.year || '')}</span>
    </a>`;
    })
    .join('\n');
}

/* ---------- contenu des pages Accueil et À propos ---------- */

// Fiche facultative : si elle manque, on garde un contenu vide plutôt que de planter.
// Titre d'accueil : chaque lettre est enveloppée pour la vague douce en boucle (désactivable dans le CMS).
function animatedTitle(text, animate) {
  const ls = lines(text);
  if (!animate) return ls.map(esc).join('<br>');
  let i = 0;
  const html = ls
    .map((line) =>
      line
        .split(/\s+/)
        .filter(Boolean)
        .map((word) => {
          const d = i; // retard du mot = retard de sa première lettre
          const letters = Array.from(word).map((c) => `<span class="ch" style="--i:${i++}">${esc(c)}</span>`).join('');
          i++; // petite pause entre les mots
          return `<span class="wd" style="--i:${d}">${letters}</span>`;
        })
        .join(' ')
    )
    .join('<br>');
  return `<span class="sr-only">${ls.map(esc).join(' ')}</span><span aria-hidden="true">${html}</span>`;
}

function loadPageData(name) {
  const f = path.join(ROOT, 'content', `${name}.json`);
  if (!fs.existsSync(f)) { warn(`content/${name}.json introuvable : page construite avec un contenu vide.`); return {}; }
  return readJSON(f);
}

const lines = (text) => String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
const list = (v) => (Array.isArray(v) ? v : []).map((x) => String(x || '').trim()).filter(Boolean);

// Lignes de la zone contact (page À propos) : une ligne par coordonnée renseignée.
function contactLinks(site) {
  const rows = [
    ['Email', site.email, 'mailto:' + site.email],
    ['Instagram', site.instagram, site.instagram],
    ['LinkedIn', site.linkedin, site.linkedin],
    ['TikTok', site.tiktok, site.tiktok],
  ].filter(([, , href]) => href && href !== '#' && href !== 'mailto:');
  const shown = (label, v) => (label === 'Email' ? v : String(v).replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '').replace(/\/$/, ''));
  return rows
    .map(([label, v, href]) => `        <a href="${esc(href)}"${href.startsWith('mailto:') ? '' : ' target="_blank" rel="noopener"'}><span class="contact-label">${label}</span><span class="contact-value">${esc(shown(label, v))}</span></a>`)
    .join('\n');
}

function pageTokens() {
  const home = loadPageData('accueil');
  const about = loadPageData('apropos');
  const photo = about.photo || '';
  checkImage(photo, 'Page À propos (photo)');
  return {
    '{{home_title}}': animatedTitle(home.title, home.title_animation !== false),
    '{{home_intro}}': esc(home.intro),
    '{{about_title}}': lines(about.title).map(esc).join('<br>'),
    '{{about_photo}}': esc(normPath(photo)),
    '{{about_text}}': paragraphs(about.text, '        '),
    '{{about_columns}}': (Array.isArray(about.columns) ? about.columns : [])
      .filter((c) => c && (c.title || list(c.items).length))
      .map(
        (c) => `      <div class="skills-col">
        <h3>${esc(c.title)}</h3>
        <ul>
${list(c.items).map((i) => `          <li>${esc(i)}</li>`).join('\n')}
        </ul>
      </div>`
      )
      .join('\n'),
    '{{contact_title}}': esc(about.contact_title),
    '{{contact_intro}}': esc(about.contact_intro),
  };
}

function buildStaticPage(file, all, site) {
  let html = fs.readFileSync(file, 'utf8');
  const tokens = {
    ...pageTokens(),
    '{{header:home}}': header('home'),
    '{{header:about}}': header('about'),
    '{{footer}}': footer(site),
    '{{contact_links}}': contactLinks(site),
    '{{work_index}}': workIndexRows(all),
    '{{projects_button}}': esc((loadPageData('accueil').projects_button || '').trim() || 'Voir tous les projets'),
  };
  for (const [k, v] of Object.entries(tokens)) html = html.split(k).join(v);
  const left = html.match(/\{\{[^}]+\}\}/g);
  if (left) warn(`${path.basename(file)} : jetons non remplacés ${[...new Set(left)].join(', ')}`);
  return html;
}

/* ---------- copie des fichiers statiques ---------- */

function copyStatic(src, dst) {
  const skip = (name) => name.startsWith('.') || name.startsWith('._') || name.endsWith('.af~lock~') || name === 'Thumbs.db';
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const name of fs.readdirSync(src)) if (!skip(name)) copyStatic(path.join(src, name), path.join(dst, name));
  } else {
    fs.copyFileSync(src, dst);
  }
}

/* ---------- main ---------- */

function main() {
  const t0 = Date.now();
  const site = loadSite();
  const projects = loadProjects();

  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });

  // Favicon : l'image choisie dans le CMS, sinon un « T » noir par défaut.
  let faviconTag;
  if (site.favicon && fs.existsSync(diskPath(site.favicon))) {
    const ext = path.extname(site.favicon).slice(1).toLowerCase();
    const mime = { svg: 'image/svg+xml', png: 'image/png', ico: 'image/x-icon', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }[ext] || 'image/png';
    faviconTag = `<link rel="icon" type="${mime}" href="${esc(normPath(site.favicon))}">` +
      (ext === 'png' ? `\n<link rel="apple-touch-icon" href="${esc(normPath(site.favicon))}">` : '');
  } else {
    if (site.favicon) warn(`Favicon introuvable → ${site.favicon} (favicon par défaut utilisé)`);
    fs.writeFileSync(
      path.join(OUT, 'favicon.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="12" fill="#111"/><rect x="14" y="16" width="36" height="8" fill="#fff"/><rect x="28" y="16" width="8" height="34" fill="#fff"/></svg>\n'
    );
    faviconTag = '<link rel="icon" type="image/svg+xml" href="favicon.svg">';
  }
  // Aperçu quand on partage un lien (WhatsApp, iMessage, LinkedIn, Instagram…) : image choisie dans le CMS,
  // sinon l'aperçu de l'accueil fourni (_img/_Autre/apercu-partage.jpg).
  const DEFAULT_SHARE = '_img/_Autre/apercu-partage.jpg';
  let shareImg = site.share_image && fs.existsSync(diskPath(site.share_image)) ? site.share_image : '';
  if (site.share_image && !shareImg) warn(`Image d'aperçu introuvable → ${site.share_image} (aperçu par défaut utilisé)`);
  if (!shareImg && fs.existsSync(path.join(ROOT, DEFAULT_SHARE))) shareImg = DEFAULT_SHARE;
  const shareUrl = shareImg ? `${site.url}/${normPath(shareImg)}` : '';
  const withIcon = (html, file = '') => {
    const grab = (re) => { const m = html.match(re); return m ? m[1] : ''; };
    const title = grab(/<title>([^<]*)<\/title>/);
    const desc = grab(/<meta name="description" content="([^"]*)"/);
    const pageUrl = `${site.url}/${file === 'index.html' ? '' : url(file)}`;
    const og = [
      '<meta property="og:type" content="website">',
      `<meta property="og:site_name" content="${esc(site.header_name || 'Tabatha Bonnet')}">`,
      `<meta property="og:title" content="${title}">`,
      desc ? `<meta property="og:description" content="${desc}">` : '',
      `<meta property="og:url" content="${esc(pageUrl)}">`,
      shareImg ? `<meta property="og:image" content="${esc(shareUrl)}">` : '',
      shareImg ? '<meta property="og:image:width" content="1200">\n<meta property="og:image:height" content="630">' : '',
      `<meta name="twitter:card" content="${shareImg ? 'summary_large_image' : 'summary'}">`,
      shareImg ? `<meta name="twitter:image" content="${esc(shareUrl)}">` : '',
    ].filter(Boolean).join('\n');
    let ld = '';
    if (file === 'index.html') {
      const about = loadPageData('apropos');
      const photo = about.photo && fs.existsSync(diskPath(about.photo)) ? `${site.url}/${normPath(about.photo)}` : shareUrl;
      const graph = {
        '@context': 'https://schema.org',
        '@graph': [
          { '@type': 'WebSite', name: 'Tabatha Bonnet', alternateName: 'Tabatha Bonnet — Portfolio', url: `${site.url}/`, inLanguage: 'fr' },
          {
            '@type': 'Person',
            name: 'Tabatha Bonnet',
            jobTitle: 'Interactive Media Designer',
            url: `${site.url}/`,
            ...(photo ? { image: photo } : {}),
            sameAs: [site.instagram, site.linkedin, site.tiktok].filter(Boolean),
            address: { '@type': 'PostalAddress', addressLocality: 'Lausanne', addressCountry: 'CH' },
          },
        ],
      };
      ld = `\n<script type="application/ld+json">${JSON.stringify(graph).replace(/</g, '\\u003c')}</script>`;
    }
    return html.replace('</head>', `${faviconTag}\n<link rel="canonical" href="${esc(pageUrl)}">\n${og}${ld}\n</head>`);
  };

  for (const p of projects) fs.writeFileSync(path.join(OUT, p.file), withIcon(buildProjectPage(p, projects, site), p.file));
  fs.writeFileSync(path.join(OUT, 'projets.html'), withIcon(buildProjectsIndex(projects, site), 'projets.html'));

  const pagesDir = path.join(ROOT, 'pages');
  for (const f of fs.readdirSync(pagesDir).filter((x) => x.endsWith('.html'))) {
    fs.writeFileSync(path.join(OUT, f), withIcon(buildStaticPage(path.join(pagesDir, f), projects, site), f));
  }

  // ----- Référencement : plan du site, robots, page 404, anciennes adresses -----
  const xml = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const today = new Date().toISOString().slice(0, 10);
  const IMG_RE = /\.(webp|jpe?g|png|gif|avif)$/i;
  const collectImages = (v, out) => {
    if (typeof v === 'string') { if (IMG_RE.test(v.trim()) && fs.existsSync(diskPath(v))) out.add(normPath(v)); }
    else if (Array.isArray(v)) v.forEach((x) => collectImages(x, out));
    else if (v && typeof v === 'object') Object.values(v).forEach((x) => collectImages(x, out));
  };
  const urlEntry = (loc, imgs = []) =>
    `  <url>\n    <loc>${xml(loc)}</loc>\n    <lastmod>${today}</lastmod>\n` +
    imgs.map((i) => `    <image:image><image:loc>${xml(`${site.url}/${i}`)}</image:loc></image:image>\n`).join('') +
    '  </url>';
  const entries = [urlEntry(`${site.url}/`, shareImg ? [normPath(shareImg)] : []), urlEntry(`${site.url}/projets`), urlEntry(`${site.url}/apropos`)];
  const seen = new Set();
  for (const p of projects) {
    const set = new Set();
    collectImages(p, set);
    const imgs = Array.from(set).slice(0, 200);
    imgs.forEach((i) => seen.add(i));
    entries.push(urlEntry(`${site.url}/${url(p.file)}`, imgs));
  }
  fs.writeFileSync(
    path.join(OUT, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${entries.join('\n')}\n</urlset>\n`
  );
  fs.writeFileSync(path.join(OUT, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${site.url}/sitemap.xml\n`);

  // Page 404 (GitHub Pages l'affiche automatiquement pour toute adresse inconnue)
  const page404 = head('Page introuvable — Tabatha Bonnet', 'Cette page n’existe pas ou plus.')
    .replace('<head>', `<head>\n<base href="/">\n<meta name="robots" content="noindex">`)
    .replace('</head>', `${faviconTag}\n</head>`) +
    '\n' + header('') + `
<main>
  <section class="hero wrap">
    <div class="grid-12">
      <h1 class="hero-title">Page introuvable.</h1>
      <p class="hero-meta">Cette page n’existe plus ou a changé d’adresse. Tu retrouveras mes projets sur la page <a href="projets" class="u">Projets</a>, ou tu peux revenir à l’<a href="./" class="u">accueil</a>.</p>
    </div>
  </section>
</main>
` + footer(site);
  fs.writeFileSync(path.join(OUT, '404.html'), page404);

  // Anciennes adresses (ancien site WordPress, etc.) : redirections douces vers la bonne page
  const redirFile = path.join(ROOT, 'content', 'redirections.json');
  if (fs.existsSync(redirFile)) {
    let list = [];
    try { list = JSON.parse(fs.readFileSync(redirFile, 'utf8')).anciennes_pages || []; } catch (e) { warn(`redirections.json illisible (${e.message})`); }
    let n = 0;
    for (const r of list) {
      const from = String(r.depuis || '').trim().replace(/^https?:\/\/[^/]+/i, '').replace(/^\/+|\/+$/g, '').replace(/\.html$/i, '');
      if (!from || /[^A-Za-z0-9_\-\/%.]/.test(from) || from.includes('..')) { if (from) warn(`Redirection ignorée (adresse invalide) : ${r.depuis}`); continue; }
      if (fs.existsSync(path.join(OUT, `${from}.html`)) || from.startsWith('_img')) { warn(`Redirection ignorée (la page existe déjà) : ${from}`); continue; }
      let to = String(r.vers || '').trim().replace(/^https?:\/\/[^/]+/i, '').replace(/\.html$/i, '');
      to = to.replace(/^\.?\/+/, '');
      const target = `${site.url}/${to === 'index' ? '' : to}`;
      const dir = path.join(OUT, from);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'index.html'),
        `<!DOCTYPE html>\n<html lang="fr"><head><meta charset="utf-8"><title>Redirection…</title>\n<link rel="canonical" href="${esc(target)}">\n<meta http-equiv="refresh" content="0; url=${esc(target)}">\n<meta name="robots" content="noindex, follow">\n</head><body><p>Cette page a changé d’adresse : <a href="${esc(target)}">${esc(target)}</a></p>\n<script>location.replace(${JSON.stringify(target)});</script></body></html>\n`
      );
      n++;
    }
    if (n) console.log(`✔ ${n} ancienne(s) adresse(s) redirigée(s)`);
  }

  for (const f of ['style.css', 'script.js']) fs.copyFileSync(path.join(ROOT, f), path.join(OUT, f));
  if (fs.existsSync(path.join(ROOT, '_img'))) copyStatic(path.join(ROOT, '_img'), path.join(OUT, '_img'));

  console.log(`✔ ${projects.length} projet(s) généré(s) en ${Date.now() - t0} ms → dist/`);
  projects.forEach((p) => console.log(`   · ${p.file}  [${p.layout}]  ${p.title}`));
  if (warnings.length) {
    console.log(`\n⚠ ${warnings.length} avertissement(s) :`);
    warnings.forEach((w) => console.log('   - ' + w));
  }
}

main();
