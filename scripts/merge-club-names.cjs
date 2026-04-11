#!/usr/bin/env node
/**
 * Merges club-names.extra.txt into assets/club-badge-library/clubs.json
 * (dedupes by slug; regenerates from display names).
 */
const fs = require('fs');
const path = require('path');

const libDir = path.join(__dirname, '../assets/club-badge-library');
const jsonPath = path.join(libDir, 'clubs.json');
const extraPath = path.join(libDir, 'club-names.extra.txt');

function slugify(s) {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ß/g, 'ss')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

function parseNameBlocks(raw) {
  return raw
    .split(/\n|;|,/g)
    .map((x) => x.trim())
    .filter(Boolean);
}

const existing = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
const extraRaw = fs.existsSync(extraPath)
  ? fs.readFileSync(extraPath, 'utf8')
  : '';
const names = [
  ...existing.clubs.map((c) => c.name),
  ...parseNameBlocks(extraRaw),
];

const seenSlugs = new Map();
const clubs = [];
for (const name of names) {
  let slug = slugify(name);
  if (!slug) continue;
  if (seenSlugs.has(slug)) {
    let i = 2;
    while (seenSlugs.has(`${slug}_${i}`)) i += 1;
    slug = `${slug}_${i}`;
  }
  seenSlugs.set(slug, name);
  clubs.push({ slug, name });
}

clubs.sort((a, b) => a.slug.localeCompare(b.slug));

const out = {
  version: existing.version + 1,
  generatedAt: new Date().toISOString(),
  note: 'Slugs are filesystem-safe keys; add matching PNG/WebP/JPEG as {slug}.{ext} for crest matching.',
  count: clubs.length,
  clubs,
};

fs.writeFileSync(jsonPath, JSON.stringify(out, null, 2));
console.error('Wrote', clubs.length, 'clubs to', jsonPath);
