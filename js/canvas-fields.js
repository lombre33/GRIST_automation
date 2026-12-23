// Les champs d'un nœud du canevas (js/canvas.js) : une ligne par champ que son type déclare (js/nodes.js), et la liste des vérifications d'une condition.
// Les listes qui dépendent du document (colonnes de la table de la vue, tables, colonnes de la table cible) se remplissent après coup, une fois le schéma lu :
// leur choix enregistré reste dans le graphe même si la colonne n'existe plus, la liste le montre alors vide.
// cv : l'état du canevas (Canvas.create) ; entry : ce que le canevas garde d'un nœud { node, element, body, pickers, selects, inputs, checksBox, checkViews }.
// Chaque saisie modifie la configuration du nœud puis appelle cv.changed() : le canevas efface le test à blanc affiché et prévient js/main.js, qui enregistre.
(function (root) {
  'use strict';
  const { NodeTypes, SearchSelect, I18n } = root;
  const t = (key, params) => I18n.t(key, params);

  function make(tag, className, parent) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (parent) parent.append(node);
    return node;
  }

  // Bouton à icône seule (supprimer un nœud, retirer une vérification) : le bouton calme du kit (.gf-btn-quiet, 24 px dans un nœud), carré ; son nom, pour un lecteur d'écran et en bulle,
  // suit la langue (data-i18n-label).
  function iconButton(className, labelKey, icon, parent) {
    const button = make('button', 'gf-btn gf-btn-sm gf-btn-quiet icon-btn ' + className, parent);
    button.type = 'button';
    button.dataset.i18nLabel = labelKey;
    button.setAttribute('aria-label', t(labelKey));
    button.title = t(labelKey);
    make('span', 'icon ' + icon, button).setAttribute('aria-hidden', 'true');
    return button;
  }

  // Remplit une liste : entries [valeur, libellé, clé de traduction du libellé ?] ; emptyKey : un premier choix vide, avec son texte.
  // Le choix d'avant est gardé s'il existe encore dans la nouvelle liste.
  function fillSelect(select, entries, emptyKey) {
    const previous = select.value;
    select.replaceChildren();
    if (emptyKey) {
      const empty = make('option', '', select);
      empty.value = '';
      empty.dataset.i18n = emptyKey;
      empty.textContent = t(emptyKey);
    }
    for (const [value, label, labelKey] of entries) {
      const option = make('option', '', select);
      option.value = value;
      option.textContent = label;
      if (labelKey) option.dataset.i18n = labelKey;
    }
    select.value = entries.some(([value]) => value === previous) ? previous : '';
  }

  // Une ligne « étiquette + contrôle » ; l'identifiant du contrôle relie l'étiquette (et sert aux tests : `${id du nœud}-${clé}`).
  function labelledRow(parent, id, labelKey) {
    const line = make('div', 'node-row', parent);
    const label = make('label', '', line);
    label.htmlFor = id;
    label.dataset.i18n = labelKey;
    label.textContent = t(labelKey);
    return line;
  }

  function control(tag, line, id) {
    const element = make(tag, '', line);
    element.id = id;
    if (tag === 'input') element.type = 'text';
    return element;
  }

  // Une vérification d'une condition : colonne, opérateur, valeur (sans objet pour « est vide » et « n'est pas vide »), et de quoi la retirer s'il y en a plusieurs.
  // Les identifiants de la première n'ont pas de suffixe, ceux des suivantes finissent par -2, -3…
  function checkRow(cv, entry, index) {
    const check = entry.node.config.checks[index];
    const suffix = index === 0 ? '' : `-${index + 1}`;
    const group = make('div', 'check', entry.checksBox);
    const id = (key) => `${entry.node.id}-${key}${suffix}`;
    const view = {
      column: control('select', labelledRow(group, id('column'), 'cond.column'), id('column')),
      operator: control('select', labelledRow(group, id('operator'), 'cond.operator'), id('operator')),
      value: control('input', labelledRow(group, id('value'), 'cond.value'), id('value')),
    };
    fillSelect(view.operator, NodeTypes.OPERATORS.map(([value, key]) => [value, t(key), key]));
    view.operator.value = check.operator;
    view.value.value = check.value || '';
    greyField(view.value, NodeTypes.needsValue(check) ? null : 'grey.notApplicable');
    view.pickers = { column: SearchSelect.attach(view.column), operator: SearchSelect.attach(view.operator) };
    view.column.addEventListener('change', () => { check.column = view.column.value; cv.changed(); });
    view.operator.addEventListener('change', () => { check.operator = view.operator.value; greyField(view.value, NodeTypes.needsValue(check) ? null : 'grey.notApplicable'); cv.changed(); });
    view.value.addEventListener('input', () => { check.value = view.value.value; cv.changed(); });
    if (entry.node.config.checks.length > 1) {
      const remove = iconButton('check-remove', 'check.remove', 'icon-trash', group);
      remove.addEventListener('click', () => { entry.node.config.checks.splice(index, 1); renderChecks(cv, entry); cv.changed(); });
    }
    return view;
  }

  // Reconstruit toute la liste des vérifications (après un ajout ou un retrait, les suffixes des identifiants se décalent).
  function renderChecks(cv, entry) {
    entry.checksBox.replaceChildren();
    entry.checkViews = entry.node.config.checks.map((check, index) => checkRow(cv, entry, index));
    const add = make('button', 'gf-btn gf-btn-sm check-add', entry.checksBox);
    add.type = 'button';
    add.dataset.i18n = 'check.add';
    add.textContent = t('check.add');
    add.addEventListener('click', () => {
      entry.node.config.checks.push({ column: '', operator: 'eq', value: '' });
      renderChecks(cv, entry);
      cv.changed();
    });
    syncDisabled(cv, entry);
    fillCheckColumns(cv, entry);
  }

  async function fillCheckColumns(cv, entry) {
    const names = cv.schema.currentTable() ? await cv.schema.columns(cv.schema.currentTable()) : [];
    entry.node.config.checks.forEach((check, index) => {
      const view = entry.checkViews[index];
      if (!view) return;
      fillSelect(view.column, names.map((name) => [name, name]), 'list.choose');
      view.column.value = check.column;
      view.pickers.column.refresh();
    });
  }

  // Un champ déclaré par le type du nœud : 'checks' (les vérifications), 'text' (saisie libre), ou une liste : 'choice' (fixe), 'column', 'table', 'targetColumn'
  // (remplies par refreshSchema et refreshTargetColumns).
  function fieldRow(cv, entry, spec) {
    if (spec.kind === 'checks') {
      entry.checksBox = make('div', 'checks', entry.body);
      renderChecks(cv, entry);
      return;
    }
    const config = entry.node.config;
    const inputId = `${entry.node.id}-${spec.key}`;
    const line = labelledRow(entry.body, inputId, spec.labelKey);
    if (spec.kind === 'text') {
      const input = control('input', line, inputId);
      input.value = config[spec.key] || '';
      input.addEventListener('input', () => { config[spec.key] = input.value; cv.changed(); });
      entry.inputs[spec.key] = input;
      return;
    }
    const select = control('select', line, inputId);
    entry.selects[spec.key] = select;
    if (spec.kind === 'choice') {
      fillSelect(select, spec.choices.map(([value, key]) => [value, t(key), key]));
      select.value = config[spec.key];
    }
    entry.pickers[spec.key] = SearchSelect.attach(select);
    select.addEventListener('change', () => {
      config[spec.key] = select.value;
      if (spec.key === 'table') refreshTargetColumns(cv, entry);
      syncDisabled(cv, entry);
      cv.changed();
    });
  }

  // Un champ grisé (sans objet, ou lecture seule) : le rendu du kit (.gf-greyed, un seul pour toute l'app) et la raison en infobulle. Le kit ne grise par `aria-disabled` que les boutons et les liens
  // (Grey) : un champ de saisie ou une liste garde `disabled`, pour qu'on ne puisse rien y écrire (GFS-ETAT.md, ce que l'app garde). `reasonKey` vide : le champ reprend sa place.
  function greyField(field, reasonKey) {
    field.disabled = Boolean(reasonKey);
    field.classList.toggle('gf-greyed', Boolean(reasonKey));
    if (reasonKey) {
      field.dataset.greyKey = reasonKey;
      field.title = t(reasonKey);
    } else {
      delete field.dataset.greyKey;
      field.removeAttribute('title');
    }
  }

  // La langue a changé : la raison de chaque champ grisé se redit (les listes, elles, suivent par SearchSelect.refresh).
  document.addEventListener('langchange', () => {
    for (const field of document.querySelectorAll('[data-grey-key]')) {
      field.title = t(field.dataset.greyKey);
      const picker = field.closest('.ss-host');
      const trigger = picker && picker.querySelector('.ss-button');
      if (trigger && field.tagName === 'SELECT') trigger.title = field.title;
    }
  });

  // Grise les champs sans objet (disabledWhen du type : une ligne précise pour une création, la valeur B d'une opération à une valeur…).
  // En lecture seule, tous les contrôles du nœud sont grisés : on voit la configuration, on ne la change pas. Les champs et les listes gardent `disabled` (greyField) ;
  // les boutons (supprimer, ajouter ou retirer une vérification) prennent le grisé du kit (js/greyed.js : un clic redit la raison) ; les broches du graphe ne sont pas des boutons d'action.
  function syncDisabled(cv, entry) {
    for (const spec of NodeTypes.TYPES[entry.node.type].fields) {
      if (!spec.disabledWhen) continue;
      const field = entry.inputs[spec.key] || entry.selects[spec.key];
      if (!field) continue;   // champ pas encore construit (la liste des vérifications précède « Combiner »)
      greyField(field, spec.disabledWhen(entry.node.config) ? 'grey.notApplicable' : null);
      if (entry.pickers[spec.key]) entry.pickers[spec.key].refresh();
    }
    if (!cv.readOnly || !entry.element) return;
    for (const field of entry.element.querySelectorAll('input, select')) greyField(field, 'grey.readOnly');
    for (const button of entry.element.querySelectorAll('button')) {
      if (button.classList.contains('pin')) button.disabled = true;
      else if (!button.classList.contains('ss-button')) root.Greyed.set(button, 'grey.readOnly');
    }
    for (const picker of Object.values(entry.pickers)) picker.refresh();
    for (const view of entry.checkViews || []) Object.values(view.pickers).forEach((picker) => picker.refresh());
  }

  // Colonnes de la table cible d'une action ou d'une lecture, pour les listes « Ligne repérée par » et « Colonne ».
  async function refreshTargetColumns(cv, entry) {
    if (entry.node.type !== 'action' && entry.node.type !== 'lookup') return;
    const table = entry.node.config.table || cv.schema.currentTable();
    const names = table ? await cv.schema.columns(table) : [];
    for (const spec of NodeTypes.TYPES[entry.node.type].fields) {
      const select = spec.kind === 'targetColumn' && entry.selects[spec.key];
      if (!select) continue;
      fillSelect(select, names.map((name) => [name, name]), spec.emptyKey);
      select.value = entry.node.config[spec.key];
      entry.pickers[spec.key].refresh();
    }
  }

  // Reconstruit les listes qui dépendent du document (colonnes de la table courante, tables, colonnes de la cible), pour tous les nœuds.
  async function refreshSchema(cv) {
    const currentColumns = cv.schema.currentTable() ? await cv.schema.columns(cv.schema.currentTable()) : [];
    for (const entry of cv.views.values()) {
      if (entry.checkViews) await fillCheckColumns(cv, entry);
      for (const spec of NodeTypes.TYPES[entry.node.type].fields) {
        const select = entry.selects[spec.key];
        if (!select) continue;
        if (spec.kind === 'column') fillSelect(select, currentColumns.map((name) => [name, name]), spec.emptyKey);
        else if (spec.kind === 'table') fillSelect(select, cv.schema.tables().map((name) => [name, name]), spec.emptyKey);
        else continue;
        select.value = entry.node.config[spec.key];
        entry.pickers[spec.key].refresh();
      }
      await refreshTargetColumns(cv, entry);
    }
  }

  root.CanvasFields = { make, iconButton, fillSelect, fieldRow, syncDisabled, refreshSchema };
})(window);
