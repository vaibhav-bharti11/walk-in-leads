// Native <select> option lists are drawn by the browser and go white on some machines.
// This upgrades a select into a styled listbox while keeping the real select for the form.
(() => {
  const DARK = 'select-skin';

  function upgrade(select) {
    if (select.dataset.skinned) return;
    select.dataset.skinned = 'true';
    const wrapper = document.createElement('div');
    wrapper.className = DARK;
    select.parentNode.insertBefore(wrapper, select);
    wrapper.append(select);
    select.classList.add('select-skin-native');

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'select-skin-trigger';
    button.setAttribute('aria-haspopup', 'listbox');
    button.setAttribute('aria-expanded', 'false');
    button.id = `${select.id || 'select'}-trigger`;
    select.setAttribute('aria-hidden', 'true');
    select.tabIndex = -1;

    const list = document.createElement('ul');
    list.className = 'select-skin-list';
    list.setAttribute('role', 'listbox');
    list.hidden = true;
    if (select.id) list.setAttribute('aria-labelledby', button.id);

    const options = () => Array.from(select.options);
    const current = () => options()[select.selectedIndex] || options()[0];

    function paintTrigger() {
      button.textContent = current() ? current().textContent : '';
    }

    function buildList() {
      list.replaceChildren();
      for (const option of options()) {
        const item = document.createElement('li');
        item.setAttribute('role', 'option');
        item.className = 'select-skin-option';
        item.textContent = option.textContent;
        item.dataset.value = option.value;
        item.setAttribute('aria-selected', String(option.value === select.value));
        if (option.value === select.value) item.classList.add('is-selected');
        item.addEventListener('click', () => choose(option.value));
        list.append(item);
      }
    }

    function choose(value) {
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      paintTrigger();
      close();
      button.focus();
    }

    function open() {
      buildList();
      list.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      document.addEventListener('pointerdown', onOutside, true);
      const selected = list.querySelector('.is-selected') || list.firstElementChild;
      selected?.scrollIntoView({ block: 'nearest' });
    }

    function close() {
      list.hidden = true;
      button.setAttribute('aria-expanded', 'false');
      document.removeEventListener('pointerdown', onOutside, true);
    }

    function onOutside(event) {
      if (!wrapper.contains(event.target)) close();
    }

    button.addEventListener('click', () => (list.hidden ? open() : close()));
    button.addEventListener('keydown', (event) => {
      const items = Array.from(list.querySelectorAll('.select-skin-option'));
      const index = items.findIndex((item) => item.classList.contains('is-selected'));
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (list.hidden) open();
        const next = Math.min(items.length - 1, Math.max(0, index + (event.key === 'ArrowDown' ? 1 : -1)));
        items[next]?.focus();
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (list.hidden) open(); else close();
      } else if (event.key === 'Escape') {
        close();
      }
    });
    list.addEventListener('keydown', (event) => {
      const items = Array.from(list.querySelectorAll('.select-skin-option'));
      const at = items.indexOf(document.activeElement);
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const next = Math.min(items.length - 1, Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1)));
        items[next]?.focus();
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (at >= 0) choose(items[at].dataset.value);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        close();
        button.focus();
      }
    });

    wrapper.append(button, list);
    paintTrigger();
    select.addEventListener('change', paintTrigger);
  }

  const ready = () => document.querySelectorAll('select.field-select, select[data-skin]').forEach(upgrade);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready);
  else ready();
})();
