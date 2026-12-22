// Thème : « système », « clair » ou « sombre », appliqué par l'attribut data-theme (toujours clair ou sombre, jamais « système »).
// Le choix explicite est mémorisé dans localStorage et passe devant. Sans choix (« système »), le mode affiché est celui de Grist (`data-grist-appearance` sur <html>, que le script d'API de Grist pose
// et tient à jour), puis, sans lui, la préférence du système : « son thème, puis celui de Grist, puis le système » (guide des apps, règle 15 ; consigne 030). Même ordre que `Theme.isDark()` du kit.
// Chargé dans <head> pour éviter un éclair.
(function (root) {
  'use strict';
  const STORAGE_KEY = 'ab_theme';
  const MODES = ['system', 'light', 'dark'];
  const media = root.matchMedia('(prefers-color-scheme: dark)');
  let mode = 'system';

  function readSaved() {
    try { return localStorage.getItem(STORAGE_KEY); } catch (err) { return null; }
  }

  // Le mode que « système » désigne : celui de Grist quand il le dit ('light' ou 'dark', toute autre valeur ou son absence : seule, hors de Grist, ou avant que son script l'ait posé), sinon celui du système.
  function systemDark() {
    const grist = document.documentElement.dataset.gristAppearance;
    if (grist === 'dark') return true;
    if (grist === 'light') return false;
    return media.matches;
  }

  function apply() {
    const dark = mode === 'dark' || (mode === 'system' && systemDark());
    const next = dark ? 'dark' : 'light';
    if (document.documentElement.dataset.theme !== next) document.documentElement.dataset.theme = next;
  }

  const saved = readSaved();
  if (MODES.includes(saved)) mode = saved;
  apply();
  media.addEventListener('change', apply);
  // Grist change de mode (la personne règle son profil, ou Grist suit le système) : son script d'API met l'attribut à jour, l'app le suit sans rechargement. Rien à faire d'un choix explicite.
  new MutationObserver(apply).observe(document.documentElement, { attributes: true, attributeFilter: ['data-grist-appearance'] });

  // Hébergée par GFS (`gfs=<n>` dans l'adresse du cadre), la page attend l'ambiance avant de s'afficher : sinon elle paraîtrait dans ses couleurs, puis changerait. js/gfs.js lève l'attente ;
  // au plus 2 s, si le kit manque ou que GFS tarde. Seule, rien n'attend.
  if (/[?&]gfs=\d/.test(root.location.search)) {
    document.documentElement.dataset.gfsPending = '';
    setTimeout(() => { delete document.documentElement.dataset.gfsPending; }, 2000);
  }

  root.Theme = {
    MODES,
    get mode() { return mode; },
    set(next) {
      mode = next;
      try { localStorage.setItem(STORAGE_KEY, next); } catch (err) { /* stockage indisponible : le choix vaut pour la séance */ }
      apply();
    },
  };
})(window);
