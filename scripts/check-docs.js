// Checks that the guide, the README and the notes about them fit together: links, headings, pictures,
// and the Preferences window's links into the guide. Usage: npm run check:docs
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const guide = path.join(root, 'docs', 'guide');
const read = (...f) => fs.readFileSync(path.join(root, ...f), 'utf8').replace(/\r/g, '');
const problems = [];
const problem = (where, what) => problems.push(`${where}: ${what}`);

/** What a link to each heading ends in, as on GitHub (and in src/ui/guide/markdown.ts). */
const anchors = (text) => new Set([...withoutCode(text).matchAll(/^#{1,6}\s+(.+)$/gm)]
  .map((m) => m[1].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').toLowerCase().replace(/[^\w\- ]/g, '').replace(/ /g, '-')));
const withoutCode = (text) => text.replace(/^```[\s\S]*?^```/gm, '').replace(/`[^`\n]*`/g, '');

const pages = fs.readdirSync(guide).filter((f) => f.endsWith('.md') && f !== 'README.md');
const pictures = fs.readdirSync(path.join(guide, 'images')).filter((f) => !f.endsWith('.md'));

// ---------- links and pictures in every document ----------

const used = new Set();
const documents = ['README.md', ...fs.readdirSync(path.join(root, 'docs')).filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`),
  ...['README.md', ...pages].map((f) => `docs/guide/${f}`), 'docs/guide/images/CREDITS.md'];
for (const doc of documents) {
  const text = withoutCode(read(doc));
  const links = [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]);
  const images = [...text.matchAll(/<img\s[^>]*>/g)].map(([tag]) => {
    const get = (name) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];
    if (!get('alt')) problem(doc, `${get('src')} has no alt text`);
    return { file: get('src'), width: Number(get('width')) };
  });
  for (const link of [...links, ...images.map((i) => i.file)]) {
    if (/^[a-z]+:/.test(link)) continue;
    const [file, heading] = link.split('#');
    const to = file ? path.join(root, path.dirname(doc), file) : path.join(root, doc);
    if (!fs.existsSync(to)) problem(doc, `${link} does not exist`);
    else if (heading && !anchors(fs.readFileSync(to, 'utf8').replace(/\r/g, '')).has(heading)) problem(doc, `${link}: there is no such heading`);
    used.add(path.resolve(to));
  }
  for (const { file, width } of images) {
    const to = path.join(root, path.dirname(doc), file);
    if (!file.endsWith('.png') || !fs.existsSync(to)) continue;
    const natural = fs.readFileSync(to).readUInt32BE(16);
    if (!width || width > 640 || width > natural / 2) problem(doc, `${file} needs a width of at most ${Math.min(640, Math.floor(natural / 2))}`);
  }
}
for (const f of pictures) if (!used.has(path.join(guide, 'images', f))) problem('docs/guide/images', `${f} is not used`);

// ---------- the index, which makes the tree in the app ----------

const index = [...read('docs/guide/README.md').matchAll(/^- \[[^\]]+\]\(([\w-]+\.md)\): \S/gm)].map((m) => m[1]);
for (const f of pages) if (index.filter((x) => x === f).length !== 1) problem('docs/guide/README.md', `${f} has to be in the list once, as "- [Title](${f}): about it"`);

// ---------- the notes ----------

const NOTES = 'docs/maintaining-docs.md';
const notes = read(NOTES);
const section = (title) => notes.split(`\n## ${title}\n`)[1]?.split('\n## ')[0] ?? '';
const rows = (text) => text.split('\n').filter((l) => l.startsWith('| ')).slice(1).map((l) => l.slice(1, -1).split('|').map((c) => c.trim()));
const parts = rows(section('By part of the app'));
const about = parts.map((r) => r[2]).join(', ');
const names = (text) => new Set(text.split(/[^\w-]+/));
for (const f of pages) if (!names(about).has(f.slice(0, -3)) && f !== 'README.md') problem(NOTES, `the page ${f} is in no row of "By part of the app"`);
const listed = names(rows(section('By picture')).map((r) => r[0]).join(', '));
const script = read('scripts/guide-pictures.js');
for (const f of pictures) {
  const name = path.parse(f).name;
  if (!listed.has(name)) problem(NOTES, `the picture ${name} is not in "By picture"`);
  if (!script.includes(`'${name}'`)) problem('scripts/guide-pictures.js', `does not make ${name}`);
}
for (const r of parts) {
  let folder = '';
  for (const [, f] of r[1].matchAll(/`([^`]+)`/g)) {
    const full = f.startsWith('src/') ? f : `${folder}/${f}`; // "`src/ui/a.ts`, `b.ts`": the same folder
    if (!fs.existsSync(path.join(root, full))) problem(NOTES, `${full} does not exist`);
    folder = /\.\w+$/.test(full) ? path.dirname(full) : full;
  }
}

// ---------- the Preferences window ----------

const PAGES = 'src/ui/preferences/pages', LINKS = 'src/ui/preferences/guideLinks.ts';
const ids = new Set([...fs.readdirSync(path.join(root, PAGES)).map((f) => read(PAGES, f)).join('\n').matchAll(/\bid: ['`]([^'`]+)['`]/g)].flatMap((m) =>
  (m[1].startsWith('${id}') ? ['screenshare', 'camera'].map((v) => m[1].replace('${id}', v)) : [m[1]])));
for (const id of ['screenshare', 'camera']) ids.add(id);
for (const [, id, link] of read(LINKS).matchAll(/^\s+(\w+): '([^']+)',$/gm)) {
  const [file, heading] = link.split('#');
  if (!ids.has(id)) problem(LINKS, `there is no page ${id}`);
  if (!pages.includes(file)) problem(LINKS, `${link} does not exist`);
  else if (heading && !anchors(read('docs/guide', file)).has(heading)) problem(LINKS, `${link}: there is no such heading`);
}

// ---------- what the app can install ----------

const dependencies = read('docs/dependencies.md');
for (const [, command] of read('src/system/dependencies/dependencies.ts').matchAll(/'((?:winget|brew|sudo apt|sudo snap) (?:re)?install [^']+|xcode-select --install|npm run [\w:]+)'/g)) {
  if (!dependencies.includes(command)) problem('docs/dependencies.md', `"${command}", which the app uses, is missing`);
}

if (problems.length) {
  console.error(`${problems.join('\n')}\n\n${problems.length} to fix. What belongs together: ${NOTES}`);
  process.exit(1);
}
console.log(`The docs fit together: ${documents.length} documents, ${pages.length} tutorials, ${pictures.length} pictures.`);
