'use strict';
// HYG : règles de la charte et du guide Grist.Gouv vérifiées par lecture statique du code livré.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..');
const list = (dir, ext) => fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith(ext)).map((f) => path.join(dir, f));
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const jsFiles = list('js', '.js');
const cssFiles = list('css', '.css');
const everything = [...jsFiles, ...cssFiles, 'index.html'];
const offenders = (files, pattern) => files.filter((f) => pattern.test(read(f)));
// Le code sans ses commentaires de fin de ligne (une adresse « https:// » dans une chaîne reste) : pour chercher ce que le code fait, pas ce qu'il en dit.
const code = (file) => read(file).replace(/(^|\s)\/\/.*$/gm, '$1');

test('HYG-01 aucun appel réseau, eval ni Function dans le code du widget', () => {
  assert.deepStrictEqual(offenders(jsFiles, /\beval\s*\(|new\s+Function|\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon/), []);
});

test('HYG-02 aucune police, feuille de style ni image d\'un autre site', () => {
  assert.deepStrictEqual(offenders(cssFiles, /@import|url\(\s*["']?https?:/), []);
  const external = [...read('index.html').matchAll(/<(link|img|script)[^>]+(?:href|src)="(https?:[^"]+)"/g)].map((m) => m[2]);
  assert.deepStrictEqual(external, ['https://docs.getgrist.com/grist-plugin-api.js']);
});

test('HYG-03 la police de l\'interface commence par system-ui', () => {
  assert.match(read('css/tokens.css'), /--font-ui:\s*system-ui/);
});

test('HYG-04 pas de prompt() ni confirm() natifs, pas d\'innerHTML ni d\'attribut style', () => {
  assert.deepStrictEqual(offenders(jsFiles, /window\.(prompt|confirm)|(?<![\w.])(?<!function )(prompt|confirm)\s*\(|innerHTML|outerHTML|insertAdjacentHTML|document\.write/), []);
  assert.doesNotMatch(read('index.html'), /\sstyle="/);
  assert.deepStrictEqual(offenders(jsFiles, /setAttribute\(\s*['"]style['"]|cssText/), []);
});

test('HYG-05 pas d\'emoji ni de police d\'icônes dans l\'interface', () => {
  assert.deepStrictEqual(offenders(everything, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u), []);
  assert.deepStrictEqual(offenders(everything, /font-?awesome|material-icons/i), []);
});

test('HYG-06 la politique de sécurité n\'autorise que le widget et l\'API Grist (règles S1 à S4 du guide des apps, 1.4)', () => {
  const csp = read('index.html').match(/Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /default-src 'none'/);
  // S2 : rien n'est ouvert que la page n'utilise, `object-src`, `base-uri` et `form-action` sont dits ; S3 : aucune directive d'appel n'ouvre autre chose que 'self' ; S4 : un script nommé par son adresse entière.
  const directives = Object.fromEntries(csp.split(/;\s*/).filter(Boolean).map((part) => { const [name, ...sources] = part.split(/\s+/); return [name, sources]; }));
  for (const name of ['default-src', 'object-src', 'base-uri', 'form-action']) assert.deepStrictEqual(directives[name], ["'none'"], `S2 : ${name} 'none'`);
  assert.deepStrictEqual(directives['style-src'], ["'self'"], 'S2 : aucune feuille en ligne');
  for (const name of ['connect-src', 'font-src', 'media-src', 'frame-src', 'worker-src', 'child-src']) {
    assert.ok(!directives[name] || directives[name].every((source) => ["'none'", "'self'"].includes(source)), `S3 : ${name} n'ouvre que 'self'`);
  }
  assert.deepStrictEqual(directives['script-src'], ["'self'", "'unsafe-eval'", 'https://docs.getgrist.com/grist-plugin-api.js'], 'S4 : le script de Grist par son adresse entière, rien d\'autre');
  // 'unsafe-eval' est imposé par le bundle de l'API Grist (voir index.html) ; rien d'autre n'est assoupli.
  assert.match(csp, /'unsafe-eval'/, 'sans lui, l\'API Grist ne démarre pas');
  assert.doesNotMatch(csp.replace(/'unsafe-eval'/, ''), /unsafe-|connect-src/);
  assert.deepStrictEqual([...csp.matchAll(/https:\/\/[^\s;]+/g)].map((m) => m[0]), ['https://docs.getgrist.com/grist-plugin-api.js']);
  // Les images : celles du site du widget (les captures de la prise en main, img/tuto/) et celles de la page elle-même (les icônes en data:).
  assert.match(csp, /(?:^|; )img-src 'self' data:(?:;|$)/);
});

test('HYG-07 aucune couleur en dur hors des jetons : css/tokens.css les porte toutes, le blanc du texte d\'un bouton plein comprise (--on-accent)', () => {
  const hardCoded = cssFiles
    .filter((f) => !f.endsWith('tokens.css'))
    .filter((f) => /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(|(?<![\w-])(?:white|black|red|blue|gray|grey|orange|yellow|purple|pink|brown)(?![\w-])/i.test(read(f).replace(/url\("data:[^"]*"\)/g, '')));
  assert.deepStrictEqual(hardCoded, []);
});

test('HYG-08 le compte personnel n\'apparaît nulle part dans l\'interface', () => {
  assert.deepStrictEqual(offenders(everything, /lombre33/i), []);
});

test('HYG-09 le widget ne garde dans le navigateur que la langue, le thème et la prise en main vue, et le temps d\'un rechargement l\'identifiant de l\'onglet qui exécute', () => {
  const keys = new Set();
  for (const f of jsFiles) for (const m of read(f).matchAll(/(?:getItem|setItem)\(\s*(?:STORAGE_KEY|'([^']+)')/g)) keys.add(m[1] || 'STORAGE_KEY');
  assert.deepStrictEqual([...keys].sort(), ['STORAGE_KEY']);
  assert.deepStrictEqual(offenders(jsFiles, /indexedDB|document\.cookie/), []);
  // localStorage : ab_lang (js/i18n.js) et ab_theme (js/theme.js), des préférences d'affichage ; ab_tuto (js/tutorial.js), la version de la prise en main vue.
  assert.deepStrictEqual(offenders(jsFiles, /localStorage/), ['js/i18n.js', 'js/theme.js', 'js/tutorial.js']);
  assert.match(read('js/i18n.js'), /STORAGE_KEY = 'ab_lang'/);
  assert.match(read('js/theme.js'), /STORAGE_KEY = 'ab_theme'/);
  assert.match(read('js/tutorial.js'), /STORAGE_KEY = 'ab_tuto'/);
  // sessionStorage : l'identifiant de l'onglet pour le verrou d'exécution (Executor.tabIdentity), sous ab_executor_<table> ; rien du document.
  assert.deepStrictEqual(jsFiles.filter((f) => /sessionStorage/.test(code(f))), ['js/main.js']);
  assert.deepStrictEqual([...code('js/main.js').matchAll(/sessionStorage/g)].length, 1);
  assert.match(read('js/main.js'), /Executor\.tabIdentity\(\(\) => sessionStorage, 'ab_executor_' \+ table, randomId\)/);
  assert.match(read('README.md'), /localStorage/, 'le README dit ce que le widget garde dans le navigateur');
  assert.match(read('README.md'), /sessionStorage/);
  assert.match(read('README.md'), /ab_tuto/);
});

test('HYG-10 aucun z-index en dur : les couches passent par les jetons --z-* de la charte (règle 12 de GFS)', () => {
  assert.deepStrictEqual(offenders(cssFiles, /z-index:\s*(?!\s|var\(--z-[\w-]+\))/), []);
  assert.deepStrictEqual(offenders(jsFiles, /zIndex|z-index/), []);
  const tokens = read('css/tokens.css');
  const used = new Set(cssFiles.flatMap((f) => [...read(f).matchAll(/z-index:\s*var\((--z-[\w-]+)\)/g)].map((m) => m[1])));
  assert.ok(used.size >= 5, 'les couches existantes passent bien par des jetons');
  assert.deepStrictEqual([...used].filter((name) => !new RegExp(`${name}:\\s*\\d+`).test(tokens)), [], 'chaque jeton utilisé est défini');
});

test('HYG-11 un seul bleu d\'accent : pas de vert de succès dans les jetons, le rouge et l\'ambre gardent leur sens (règle 12 de GFS)', () => {
  assert.deepStrictEqual(offenders(everything, /--good|--success|--green/), []);
  assert.deepStrictEqual(offenders(cssFiles, /\bgreen\b|\blime\b/i), []);
});

test('HYG-12 le site en ligne est publié tel quel : .nojekyll et index.html à la racine (consigne 005 de GFS)', () => {
  // Sans .nojekyll, GitHub Pages passe les fichiers .md dans Jekyll, qui refuse un « {{ » non fermé : la publication échoue
  // et le site reste sur l'ancienne version sans qu'aucun test ne le voie (c'était le cas du 21/10 au 02/11, version 0.9.0 servie).
  assert.ok(fs.existsSync(path.join(root, '.nojekyll')), '.nojekyll à la racine');
  assert.ok(fs.existsSync(path.join(root, 'index.html')), 'l\'entrée de l\'app dans le manifeste de GFS est index.html, à la racine');
});

test('HYG-13 les feuilles ne lisent que des jetons que css/tokens.css définit (ou que GFS pose, avec un repli), jamais ceux que le guide interdit (règle 15 de GFS)', () => {
  const defined = new Set(cssFiles.flatMap((f) => [...read(f).matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1])));
  // Posés par js/keep-clear.js sur <html> quand GFS donne sa barre : la règle qui les lit ne s'applique que dans ce cas.
  const posed = ['--gfs-zone-x', '--gfs-zone-w'];
  // Lus avec une valeur de repli, parce que GFS les pose ou non : la marge d'un voile (js/keep-clear.js), l'aplat d'ambiance, le remplissage des boutons pleins (kit/test/ambiance-exemple.json).
  const optional = ['--gfs-pad-top', '--gfs-pad-right', '--gfs-pad-bottom', '--gfs-pad-left', '--wash', '--wash-size', '--fill', '--fill-hover', '--fill-line'];
  const unknown = [];
  for (const file of cssFiles) {
    for (const m of read(file).matchAll(/var\(\s*(--[\w-]+)(\s*,)?/g)) {
      const [, name, fallback] = m;
      if (defined.has(name) || posed.includes(name)) continue;
      if (fallback && optional.includes(name)) continue;
      unknown.push(`${file} : ${name}${fallback ? ' (avec repli)' : ''}`);
    }
  }
  assert.deepStrictEqual(unknown, []);
  // Les jetons de mise en page de GFS ne sont pas ceux d'une app : fond de la page, gouttière, séparateurs, débordement.
  assert.deepStrictEqual(offenders([...cssFiles, ...jsFiles], /--(?:ex-bg|main-bg|main-overflow|gap|divider|divider-w)\b/), []);
  // Le fond de la page est --bg, sur un élément qui couvre toute la page : l'aplat d'ambiance (--wash) s'y pose sans trou.
  assert.match(read('css/style.css'), /body\s*\{[^}]*min-height:\s*100vh[^}]*background-color:\s*var\(--bg\)[^}]*background-image:\s*var\(--wash, none\)/);
});

test('HYG-14 le kit commun est un sous-module du dépôt de GFS, et js/gfs.js en cite le commit exact (consignes 003 et 006)', () => {
  const modules = read('.gitmodules');
  assert.match(modules, /path = kit\b/);
  assert.match(modules, /url = https:\/\/github\.com\/lombre33\/grist-factory-kit\.git/);
  const cited = read('js/gfs.js').match(/commit ([0-9a-f]{7,40})\b/);
  assert.ok(cited, 'js/gfs.js dit à quel commit du kit il se réfère');
  let staged;
  try { staged = execFileSync('git', ['ls-files', '--stage', 'kit'], { cwd: root, encoding: 'utf8' }).split(/\s+/); } catch (err) { return; }   // une archive sans .git : rien à comparer
  assert.strictEqual(staged[0], '160000', 'kit est un sous-module (un lien vers un commit), pas un dossier copié');
  assert.ok(staged[1].startsWith(cited[1]), `le commit cité (${cited[1]}) est celui que le dépôt référence (${staged[1].slice(0, 7)})`);
});

test('HYG-15 js/gfs.js n\'importe que six modules du kit, par chemin relatif, le relais des appels bloqués d\'abord (règle S8, consigne 024) : aucune adresse, aucun import dynamique', () => {
  // Le relais est la première ligne d'import du module d'entrée : il démarre avant que les autres modules de la chaîne s'évaluent (une violation d'avant n'est pas vue).
  assert.deepStrictEqual([...read('js/gfs.js').matchAll(/^import\s+(?:[^'\n]*?\bfrom\s+)?'([^']+)'/gm)].map((m) => m[1]),
    ['../kit/js/violations-start.js', '../kit/js/gfs-link.js', '../kit/js/ambiance-pose.js', '../kit/js/marque.js', '../kit/js/noms.js', '../kit/js/grey.js']);
  assert.deepStrictEqual(offenders(jsFiles, /\bimport\s*\(/), []);
  assert.deepStrictEqual([...read('index.html').matchAll(/<script[^>]*type="module"[^>]*src="([^"?]+)(?:\?v=[\d.]+)?"/g)].map((m) => m[1]), ['js/gfs.js'], 'le seul module chargé par la page');
});

test('HYG-18 chaque script et feuille de l\'app est demandé avec la version de l\'app (?v=) : une page à jour ne charge pas d\'anciens fichiers gardés en cache', () => {
  const version = read('js/version.js').match(/APP_VERSION = '([^']+)'/)[1];
  assert.strictEqual(JSON.parse(read('package.json')).version, version, 'package.json et js/version.js disent la même version');
  const html = read('index.html');
  const local = [...html.matchAll(/<(?:script|link)[^>]+(?:src|href)="((?!https:)[^"]+)"/g)].map((m) => m[1]);
  assert.ok(local.length >= 20, `fichiers de l'app demandés par la page : ${local.length}`);
  assert.deepStrictEqual(local.filter((file) => !file.endsWith('?v=' + version)), []);
  const files = local.map((file) => file.replace(/\?.*$/, ''));
  // Un clone sans le sous-module n'a pas les fichiers du kit (HYG-14 et HYG-16 sautent de même) : leur absence n'est pas une faute de la page.
  const kitHere = fs.existsSync(path.join(root, 'kit/js/gfs-link.js'));
  assert.deepStrictEqual(files.filter((file) => (kitHere || !file.startsWith('kit/')) && !fs.existsSync(path.join(root, file))), [], 'chaque fichier demandé existe');
  assert.deepStrictEqual(jsFiles.filter((file) => !files.includes(file)), [], 'chaque script de js/ est chargé par la page');
});

// Les modules du kit que la page charge vraiment : ceux que js/gfs.js importe, et ceux qu'ils importent à leur tour.
function kitModulesReached(entry = 'js/gfs.js', seen = new Set()) {
  if (seen.has(entry)) return seen;
  seen.add(entry);
  const source = read(entry);
  for (const m of [...source.matchAll(/\bfrom\s+'(\.[^']+)'/g), ...source.matchAll(/^import\s+'(\.[^']+)'/gm)]) kitModulesReached(path.join(path.dirname(entry), m[1]), seen);   // `import './x.js'` seul : le relais
  return seen;
}

test('HYG-16 les modules du kit que la page charge ne font aucun appel réseau, aucun eval, aucun HTML ni attribut style : ce que SECURITY.md affirme du widget vaut aussi pour eux', {
  skip: !fs.existsSync(path.join(root, 'kit/js/gfs-link.js')) && 'le kit n\'est pas récupéré (git submodule update --init)',
}, () => {
  const reached = [...kitModulesReached()].filter((f) => f.startsWith('kit'));
  assert.ok(reached.length >= 2, `les modules du kit atteints (${reached.join(', ')})`);
  assert.deepStrictEqual(offenders(reached, /\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|\beval\s*\(|new\s+Function|\bimport\s*\(|innerHTML|outerHTML|insertAdjacentHTML|document\.write|cssText|setAttribute\(\s*['"]style['"]/), [], 'un module du kit fait ce que la politique de sécurité de la page ne laisse pas faire : relire avant de passer à ce commit du kit');
  assert.deepStrictEqual(offenders(reached, /https?:\/\//), [], 'aucune adresse écrite dans les modules chargés');
});

test('HYG-20 règle S7 : Dependabot suit chaque sorte de dépendance du dépôt, et seulement elles (.github/dependabot.yml : le kit en sous-module ; npm ou github-actions le jour où l\'un apparaît)', () => {
  const config = read('.github/dependabot.yml');
  assert.match(config, /^version: 2$/m);
  const ecosystems = [...config.matchAll(/package-ecosystem:\s*(\S+)/g)].map((m) => m[1]);
  assert.match(config, /package-ecosystem: gitsubmodule\s+directory: \/\s/, 'le kit, sous-module à la racine, est suivi');
  const manifest = JSON.parse(read('package.json'));
  const hasPackages = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].some((key) => Object.keys(manifest[key] || {}).length > 0);
  assert.strictEqual(ecosystems.includes('npm'), hasPackages, 'npm est suivi si, et seulement si, package.json liste des dépendances');
  const workflows = fs.existsSync(path.join(root, '.github/workflows')) ? fs.readdirSync(path.join(root, '.github/workflows')).filter((f) => /\.ya?ml$/.test(f)) : [];
  assert.strictEqual(ecosystems.includes('github-actions'), workflows.length > 0, 'github-actions est suivi si, et seulement si, le dépôt a un workflow');
});

test('HYG-21 règle S9 : SECURITY.md, à la racine, dit où signaler une faille, en privé', () => {
  const section = read('SECURITY.md').split(/^## Signaler une vulnérabilité$/m)[1];
  assert.ok(section, 'une section « Signaler une vulnérabilité »');
  assert.match(section, /signalement privé de GitHub/);
  assert.match(section, /pas ouvrir de ticket public/);
});

test('HYG-22 GFS-ETAT.md : les sections « Adresses que l\'app appelle » et « Sécurité » se lisent comme le contrôle de GFS les lit, et disent vrai de la politique de la page (consigne 023)', () => {
  // La lecture de GFS (prototype/js/apps/security-page.js, `parseState`), reprise sans importer son code : titres de niveau 2 sans accents ni casse, une puce par ligne, cellules séparées par « · ».
  const normalize = (text) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[’']/g, "'").trim();
  const sections = new Map();
  let current = null;
  for (const line of read('GFS-ETAT.md').split('\n')) {
    const title = /^##\s+(.+?)\s*$/.exec(line);
    if (title) { current = normalize(title[1]); sections.set(current, []); } else if (current) sections.get(current).push(line);
  }
  const bullets = (lines) => lines.map((line) => /^\s*[-*]\s+(.*\S)\s*$/.exec(line)).filter(Boolean).map((m) => m[1].split(/\s+·\s+/).map((cell) => cell.trim()));
  assert.ok(sections.has("adresses que l'app appelle") && sections.has('securite'), 'les deux sections sont là');
  // Les adresses dites sont celles que la politique ouvre aux appels (connect, img, font, media, frame, worker), ni plus ni moins ; « aucune » seule quand elle n'en ouvre aucune.
  const csp = read('index.html').match(/Content-Security-Policy" content="([^"]+)"/)[1];
  const directives = Object.fromEntries(csp.split(/;\s*/).filter(Boolean).map((part) => { const [name, ...sources] = part.split(/\s+/); return [name, sources]; }));
  const opened = new Set();
  for (const name of ['connect-src', 'img-src', 'font-src', 'media-src', 'frame-src', 'worker-src']) {
    for (const source of directives[name] || directives['default-src']) {
      const host = /^(?:[a-z]+:\/\/)?([^/:?#]+\.[^/:?#]+)/i.exec(source);
      if (host) opened.add(host[1].toLowerCase());
    }
  }
  const calls = bullets(sections.get("adresses que l'app appelle"));
  const said = calls.map((cells) => /^(?:https?:\/\/)?([^/\s:]+\.[^/\s:]+)/i.exec(cells[0])).filter(Boolean).map((m) => m[1].toLowerCase());
  assert.deepStrictEqual([...new Set(said)].sort(), [...opened].sort(), 'chaque adresse que la politique ouvre est dite, et seulement elles');
  if (!opened.size) assert.deepStrictEqual(calls.map((cells) => cells[0]), ['aucune'], '« aucune » seule quand la politique n\'ouvre aucun appel');
  // Sécurité : une ligne par règle, de S1 à S9, d'un état que GFS sait lire ; « en cours » dit sa date, « non tenue » dit pourquoi ; GFS n'en montre que les 200 premiers caractères.
  const rules = bullets(sections.get('securite'));
  assert.deepStrictEqual(rules.map((cells) => cells[0]), ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9'], 'une ligne par règle, dans l\'ordre');
  for (const [id, status = '', ...rest] of rules) {
    const known = /^(tenue|en cours, prévue le \d{2}\/\d{2}|non tenue, .+)$/.test(status);
    assert.ok(known, `${id} : « tenue », « en cours, prévue le JJ/MM » ou « non tenue, pourquoi » (lu : « ${status} »)`);
    assert.ok([status, ...rest].join(' · ').length <= 200, `${id} : GFS ne lit que les 200 premiers caractères de la ligne`);
  }
  // S6 est déclarée par l'app, GFS ne peut pas la vérifier ; les autres règles ont leur essai (HYG-06, 20 et 21, E2E-101 à 104) : une ligne « tenue » les cite.
  assert.match(rules[0].join(' '), /HYG-06/);
  assert.match(rules[6].join(' '), /dependabot\.yml/);
  assert.match(rules[7].join(' '), /violations-start\.js|premier import de `js\/gfs\.js`/);
  assert.match(rules[8].join(' '), /SECURITY\.md/);
});

test('HYG-23 consigne 037 : l\'app n\'ouvre une fenêtre ou un onglet qu\'à un endroit, le lien « Site » des Crédits (adresse écrite par l\'app, noopener noreferrer), et GFS-ETAT.md le dit dans « Fenêtres et liens »', () => {
  // Ce qui ouvre, ou peut ouvrir, une fenêtre : un script, un lien, un courriel ou un téléphone, un cadre ou un formulaire, une impression ; et ce qui parle à la fenêtre ouverte (`opener`, `postMessage`).
  const opening = /\bwindow\.open\b|\.opener\b|\bmailto:|\btel:|createElement\(\s*['"](?:a|iframe|form|embed|object)['"]\s*\)|\.target\s*=|\blocation\s*\.\s*(?:href|assign|replace)\b|\bpostMessage\s*\(|\.print\s*\(/g;
  assert.deepStrictEqual(offenders(['index.html'], /<a[\s>]|<iframe|<form\b|<embed|<object|\btarget=|mailto:|\btel:/), [], 'la page d\'entrée n\'a ni lien, ni cadre, ni formulaire');
  assert.deepStrictEqual(jsFiles.filter((file) => [...code(file).matchAll(opening)].length > 0), ['js/main.js'], 'un seul fichier de l\'app ouvre quelque chose');
  assert.deepStrictEqual([...code('js/main.js').matchAll(opening)].map((m) => m[0].replace(/\s+/g, '')), ['createElement(\'a\')', '.target='], 'un seul lien, de nouvel onglet : celui des Crédits');
  const link = code('js/main.js');
  assert.match(link, /site\.href = 'https:\/\/grist-factory\.fr';/, 'l\'adresse est écrite par l\'app, sans rien des données du document');
  assert.match(link, /site\.target = '_blank';/);
  assert.match(link, /site\.rel = 'noopener noreferrer';/, 'noopener coupe la fenêtre ouverte de l\'app : elle ne peut pas lui parler');
  assert.match(link, /dataset\.marque !== 'blanche'\)[^]*?createElement\('a'\)/, 'le lien n\'est pas écrit en marque blanche');
  // La page dit la même chose à GFS.
  const part = read('GFS-ETAT.md').split(/^## /m).find((text) => /^Fenêtres et liens/.test(text));
  assert.ok(part, 'GFS-ETAT.md a la section « Fenêtres et liens »');
  for (const word of ['https://grist-factory.fr', '_blank', 'noopener', 'window.open', 'mailto:', 'tel:', 'postMessage']) assert.ok(part.includes(word), `la section dit « ${word} »`);
});

test('HYG-24 consigne 035 (règle 18) : plus de style de bouton, d\'écran vide, d\'onglet ni de titre de section à l\'app ; elle ne touche aux classes du kit que pour placer ses composants et pour un seul rendu (le bouton enfoncé) ; ce qu\'elle garde est dit dans GFS-ETAT.md', () => {
  // Chaque sélecteur de chaque règle des feuilles de l'app (sans les commentaires ni les règles-@ ; la virgule d'un `:not(a, b)` ne coupe pas).
  const split = (list) => { const out = []; let depth = 0; let from = 0; for (let i = 0; i < list.length; i += 1) { if ('([' .includes(list[i])) depth += 1; else if (')]'.includes(list[i])) depth -= 1; else if (list[i] === ',' && !depth) { out.push(list.slice(from, i)); from = i + 1; } } out.push(list.slice(from)); return out.map((x) => x.trim()).filter(Boolean); };
  const selectors = cssFiles.flatMap((file) => [...read(file).replace(/\/\*[^]*?\*\//g, '').matchAll(/([^{}]+)\{/g)].map((m) => m[1].trim()).filter((rule) => rule && !rule.startsWith('@')).flatMap(split));
  assert.ok(selectors.length > 100, `sélecteurs lus : ${selectors.length}`);
  // Aucun style de bouton, de titre, d'écran vide ni d'onglet à l'app : ni l'élément `button`, `h2` ou `h3` seul, ni les classes d'avant (`.primary`, `.icon-only`, `.locked`, `.canvas-hint`).
  assert.deepStrictEqual(selectors.filter((rule) => /(^|[\s>+~(,])(?:button|h2|h3)\b|\.(?:primary|icon-only|locked|canvas-hint|empty-state|tabs?|tablist)\b/.test(rule)), [], 'l\'app n\'a plus de style de bouton, de titre, d\'écran vide ni d\'onglet à elle');
  // Les seules règles qui nomment une classe du kit : trois mises en place (marges, alignement, souris), le centrage de l'écran vide, et l'état « enfoncé » d'un bouton à bascule, le seul rendu que le kit n'a pas.
  assert.deepStrictEqual(selectors.filter((rule) => /\.gf-/.test(rule)).sort(), [
    '.canvas-empty .gf-btn', '.gf-btn[aria-pressed="true"]:not(.gf-btn-primary, .gf-greyed)', '.logs .gf-btn', '.logs .gf-section-title', '.modal-body > .gf-section-title', '.stage-cover > .gf-empty',
  ].sort(), 'les classes du kit que l\'app touche : une de plus demande une ligne dans GFS-ETAT.md');
  // La feuille du kit passe après les jetons et avant celles de l'app : ses règles sont les plus faibles, celles de l'app les plus proches.
  const html = read('index.html');
  const order = ['css/tokens.css', 'kit/css/composants.css', 'css/style.css'].map((file) => html.indexOf(file + '?v='));
  assert.ok(order[0] >= 0 && order[0] < order[1] && order[1] < order[2], 'jetons, puis composants du kit, puis feuilles de l\'app');
  // Chaque bouton que la page ou le code écrit est un bouton du kit, sauf ceux que l'app garde (broches du graphe, points de la prise en main, déclencheur des listes) ; la classe se lit dans le code, les essais E2E-126 à 130 mesurent le résultat.
  assert.deepStrictEqual([...html.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]).filter((tag) => !/class="[^"]*\bgf-btn\b/.test(tag)), [], 'index.html : chaque bouton est un `.gf-btn`');
  const made = jsFiles.flatMap((file) => [...code(file).matchAll(/make\(\s*'button'\s*,\s*([^,)]+)/g)].map((m) => m[1].trim()));
  assert.ok(made.length >= 8, `boutons écrits par make() : ${made.length}`);
  assert.deepStrictEqual(made.filter((cls) => !/^\(?'(?:gf-btn\b|pin\b|tuto-dot\b)/.test(cls)), [], 'chaque bouton écrit par make() est un `.gf-btn`, une broche ou un point de la prise en main');
  // Ce que l'app garde, dit à GFS avec sa raison dans « Composants communs : ce que l'app garde » ; une entrée qui n'est plus dans les feuilles fait échouer l'essai aussi.
  const kept = ['.icon-btn', 'aria-pressed', '.ss-button', '.pin', '.node-grip', '.tuto-dot', '.modal-title', '.app-header h1', '.canvas-connect-hint', '.stage-cover', '.canvas-empty'];
  for (const name of kept) assert.ok(selectors.some((rule) => rule.includes(name)), `${name} est encore dans les feuilles`);
  const part = read('GFS-ETAT.md').split(/^## /m).find((text) => /^Composants communs/.test(text));
  assert.ok(part, 'GFS-ETAT.md a la section « Composants communs »');
  for (const name of [...kept, '.gf-greyed', 'disabled', '--accent-soft', '.node-action .node-head', '.trace-action .node-state']) assert.ok(part.includes(name), `la section dit « ${name} »`);
});

test('HYG-17 les couleurs propres à l\'app, que l\'ambiance de GFS ne change pas, forment une liste écrite et justifiée (consigne 006)', {
  skip: !fs.existsSync(path.join(root, 'kit/js/ambiance-message.js')) && 'le kit n\'est pas récupéré (git submodule update --init)',
}, async () => {
  const { COLOR_TOKENS, SHAPE_TOKENS } = await import(pathToFileURL(path.join(root, 'kit/js/ambiance-message.js')).href);
  // Les couleurs de css/tokens.css que le kit ne pose pas : l'ambiance ne les change pas. Chacune est ici avec sa raison ; une de plus demande une ligne de plus, et de dire pourquoi.
  // Tout le reste de css/tokens.css porte le nom d'un jeton de la charte : sa valeur est celle d'origine de l'app, que l'ambiance redit. Aucune couleur n'est écrite ailleurs (HYG-07).
  // Les couleurs des types de nœuds (déclencheur, action) et des états du test à blanc (passé, action prévue) sont des jetons de la charte : elles suivent l'accent de l'ambiance, et
  // GFS tient le contraste de ces paires. Seuls le rouge de l'échec et l'ambre de l'avertissement, qui disent quelque chose quelle que soit l'ambiance, sont à l'app.
  const own = {
    '--danger': 'le rouge de l\'échec : il garde son sens dans toutes les ambiances (règle 12 : le rouge et l\'ambre sont les deux couleurs sémantiques)',
    '--danger-soft': 'le fond doux du rouge, paire de --danger-ink (contraste mesuré par CTR-*)',
    '--danger-ink': 'le texte rouge sur --bg, --surface, --surface-sunken et --danger-soft (contraste mesuré par CTR-*)',
    '--warn-ink': 'l\'ambre de l\'avertissement et de la branche « sinon » du test à blanc : un état, pas une couleur d\'ambiance (contraste mesuré par CTR-*)',
    '--warn-soft': 'le fond doux de l\'ambre, paire de --warn-ink : paire inventée par l\'app, qui en garde le contraste',
    '--scrim': 'le voile noir translucide derrière une fenêtre : il assombrit ce qui est dessous, quelle que soit l\'ambiance',
  };
  const colors = new Set([...read('css/tokens.css').matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)]
    .filter(([, name, value]) => /#[0-9a-f]{3,8}\b|rgba?\(/i.test(value) && !SHAPE_TOKENS.includes(name))
    .map(([, name]) => name));
  assert.deepStrictEqual([...colors].filter((name) => !COLOR_TOKENS.includes(name)).sort(), Object.keys(own).sort());
  for (const [name, why] of Object.entries(own)) assert.ok(why.length > 30, `${name} : la raison est écrite`);
});
