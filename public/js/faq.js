(function () {
  'use strict';

  var input = document.getElementById('faq-busca');
  var filterButtons = document.querySelectorAll('[data-faq-filter]');
  var items = Array.prototype.slice.call(document.querySelectorAll('.faq-item'));
  var groups = document.querySelectorAll('[data-faq-group]');
  var counter = document.getElementById('faq-contagem');
  var empty = document.getElementById('faq-vazio');
  if (!input || !items.length) return;

  var activeFilter = 'todas';

  function normalize(text) {
    return String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  }

  var searchable = items.map(function (item) { return normalize(item.textContent); });

  function setOpen(item, open) {
    item.setAttribute('data-open', open ? 'true' : 'false');
    var trigger = item.querySelector('.acc-trigger');
    if (trigger) trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  function apply() {
    var terms = normalize(input.value).split(/\s+/).filter(Boolean);
    var visible = 0;
    items.forEach(function (item, index) {
      var matchesFilter = activeFilter === 'todas' || item.getAttribute('data-category') === activeFilter;
      var matchesSearch = terms.every(function (term) { return searchable[index].indexOf(term) !== -1; });
      var show = matchesFilter && matchesSearch;
      item.hidden = !show;
      if (!show) setOpen(item, false);
      if (show) visible++;
    });
    groups.forEach(function (group) {
      group.hidden = !group.querySelector('.faq-item:not([hidden])');
    });
    empty.classList.toggle('hidden', visible !== 0);
    if (terms.length || activeFilter !== 'todas') {
      counter.textContent = visible === 1 ? '1 pergunta encontrada' : visible + ' perguntas encontradas';
    } else {
      counter.textContent = items.length + ' perguntas em ' + groups.length + ' temas';
    }
  }

  input.addEventListener('input', apply);
  input.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') { input.value = ''; apply(); }
  });

  filterButtons.forEach(function (button) {
    button.addEventListener('click', function () {
      activeFilter = button.getAttribute('data-faq-filter');
      filterButtons.forEach(function (other) {
        var active = other === button;
        other.classList.toggle('active', active);
        other.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      apply();
    });
  });

  /* Abre a pergunta indicada no endereço, por exemplo faq.html#visto */
  function openFromHash() {
    var id = decodeURIComponent(window.location.hash.slice(1));
    var target = id && document.getElementById(id);
    if (!target || !target.classList.contains('faq-item')) return;
    items.forEach(function (item) { setOpen(item, item === target); });
    target.scrollIntoView({ block: 'center' });
  }

  apply();
  window.addEventListener('hashchange', openFromHash);
  window.addEventListener('load', openFromHash);
})();
