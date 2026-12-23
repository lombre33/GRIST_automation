// Le grisé de l'app (consigne 035, règle 18 du guide des apps de GFS) : un seul rendu pour tout ce que l'état de la page ou du document ne permet pas encore d'employer.
// Le rendu (`.gf-greyed` : bord en pointillé, texte discret, aucune transparence) et le geste (`aria-disabled`, jamais `disabled` ; la raison en infobulle, et un clic l'explique au lieu de
// faire le geste) sont ceux du kit : `Grey` de kit/js/grey.js, que js/gfs.js donne ici par `Greyed.use(Grey)` dès que son module est évalué. Ce fichier n'est que le pont entre les scripts
// de l'app, qui sont classiques et se lancent avant lui, et le module du kit.
//   Greyed.set(élément, clé de texte, { params?, explain? })   grise un bouton ou un lien ; la raison est un texte de js/i18n-texts.js, redit dans la langue qui vaut (langchange) ;
//                                                              `explain(raison, élément)` remplace la fenêtre « Pas disponible » (quand la raison est déjà écrite dans la fenêtre même)
//   Greyed.set(élément, null)                                  l'élément reprend sa place
//   Greyed.is(élément)                                         vrai tant qu'il est grisé
// En attendant le kit (son module est évalué en dernier, après la page), ou sans lui (une copie du dépôt sans ses sous-modules), l'élément est grisé du côté sûr : `disabled`, que rien ne
// peut cliquer, avec la même classe et la même infobulle. `use` le reprend alors, sans que la personne voie autre chose que le clic qui explique.
(function (root) {
  'use strict';

  // deps : { text(clé, params) : le texte dans la langue qui vaut ; explain(raison) : ce que fait un clic quand l'appelant ne dit rien }.
  function create(deps) {
    const entries = new Map();   // élément -> { key, params, explain, waiting : { disabled, title } | null }
    let grey = null;             // `Grey` du kit, une fois reçu

    const reasonOf = (entry) => deps.text(entry.key, entry.params);

    // Sans le kit : `disabled`, la classe du grisé et la raison en infobulle ; ce que l'élément avait avant est gardé pour le lui rendre.
    function wait(element, entry) {
      if (!entry.waiting) entry.waiting = { disabled: element.disabled === true, title: element.getAttribute('title') };
      element.disabled = true;
      element.classList.add('gf-greyed');
      element.setAttribute('title', reasonOf(entry));
    }

    // Défait le grisé du côté sûr : l'élément a de nouveau son état et son infobulle d'avant (le kit prend ensuite le relais, ou rien).
    function release(element, entry) {
      const before = entry.waiting;
      if (!before) return;
      entry.waiting = null;
      element.disabled = before.disabled;
      element.classList.remove('gf-greyed');
      if (before.title === null) element.removeAttribute('title');
      else element.setAttribute('title', before.title);
    }

    function show(element, entry) {
      if (!grey) { wait(element, entry); return; }
      release(element, entry);
      grey.set(element, reasonOf(entry), { explain: entry.explain || deps.explain });
    }

    function set(element, key, options) {
      const known = entries.get(element);
      if (!key) {
        if (known) {
          entries.delete(element);
          release(element, known);
          if (grey) grey.set(element, '');
        }
        return element;
      }
      const entry = known || { waiting: null };
      entry.key = key;
      entry.params = (options && options.params) || undefined;
      entry.explain = (options && options.explain) || null;
      entries.set(element, entry);
      show(element, entry);
      return element;
    }

    // Le kit est là : chaque élément grisé du côté sûr passe au grisé du kit.
    function use(kitGrey) {
      grey = kitGrey;
      for (const [element, entry] of entries) show(element, entry);
    }

    // La langue a changé, ou la page a refait ses textes (I18n.apply remet l'infobulle d'un bouton à son nom) : chaque raison est redite, et un élément parti de la page est oublié.
    function refresh() {
      for (const [element, entry] of entries) {
        if (element.isConnected) show(element, entry);
        else entries.delete(element);
      }
    }

    return { set, use, refresh, is: (element) => entries.has(element) };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { create };
    return;
  }

  // La raison dite dans une fenêtre quand l'appelant n'a pas mieux : le même texte que l'infobulle, et un seul bouton, « Fermer ».
  const greyed = create({
    text: (key, params) => root.I18n.t(key, params),
    explain: (reason) => {
      const body = document.createElement('p');
      body.textContent = reason;
      root.Modal.create({ title: root.I18n.t('grey.title'), body });
    },
  });
  document.addEventListener('langchange', greyed.refresh);
  root.Greyed = { set: greyed.set, use: greyed.use, is: greyed.is };
})(typeof window !== 'undefined' ? window : globalThis);
