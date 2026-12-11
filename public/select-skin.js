// Native <select> option lists are drawn by the browser and go white on some machines.
// This replaces the open list with our own floating card while keeping the real
// select in the form, so the value, validation and submit path stay untouched.
(() => {
  const SKIN = 'select-skin';
  const HIDDEN = 'select-skin-native';
  const MATCH = 'select.field-select, select[data-skin]';

  const ICONS = {
    'walk-in': '<path d="M4 20v-1.6c0-2.4 2.2-4 5-4s5 1.6 5 4V20"/><circle cx="9" cy="7.6" r="3.2"/><path d="M16.5 20v-1.4c0-1.6-1-2.8-2.6-3.3M16.8 5.2a3.1 3.1 0 0 1 0 5.6"/>',
    district: '<path d="M12 21s6.5-6.1 6.5-10.5A6.5 6.5 0 0 0 5.5 10.5C5.5 14.9 12 21 12 21Z"/><circle cx="12" cy="10.4" r="2.4"/>',
    eazydiner: '<rect x="4" y="4.5" width="16" height="15" rx="3"/><path d="M8.2 9.5h7.6M8.2 14.5h4.6"/>',
    dineout: '<path d="M7 3.5v7a2.4 2.4 0 0 0 4.8 0v-7M9.4 12.9V20.5"/><path d="M16.6 3.5c1.6.6 2.4 2 2.4 4.1 0 1.7-.9 2.8-2.4 3.2v9.7"/>',
    custom: '<path d="M12 5.5v13M5.5 12h13"/>',
    default: '<circle cx="12" cy="12" r="7.2"/>',
  };

  const iconFor = (option) => {
    const key = `${option.dataset.icon || option.value || option.textContent}`.trim().toLowerCase();
    return ICONS[key] || ICONS.default;
  };

  const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function upgrade(select) {
    if (select.dataset.skinned) return;
    select.dataset.skinned = 'true';

    const wrapper = document.createElement('div');
    wrapper.className = SKIN;
    select.parentNode.insertBefore(wrapper, select);
    wrapper.append(select);
    select.classList.add(HIDDEN);

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'select-skin-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.id = `${select.id || 'select'}-trigger`;
    select.setAttribute('aria-hidden', 'true');
    select.tabIndex = -1;

    const list = document.createElement('div');
    list.className = 'select-skin-list';
    list.setAttribute('role', 'listbox');
    list.hidden = true;
    if (select.id) list.setAttribute('aria-labelledby', trigger.id);

    const options = () => Array.from(select.options);
    const current = () => options()[select.selectedIndex] || options()[0];

    function paintTrigger() {
      const option = current();
      trigger.replaceChildren();
      if (!option) return;
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      icon.setAttribute('viewBox', '0 0 24 24');
      icon.setAttribute('aria-hidden', 'true');
      icon.setAttribute('class', 'select-skin-trigger-icon');
      icon.innerHTML = iconFor(option);
      const label = document.createElement('span');
      label.className = 'select-skin-trigger-label';
      label.textContent = option.textContent;
      trigger.append(icon, label);
    }

    function buildList() {
      list.replaceChildren();
      options().forEach((option, index) => {
        const wantsDivider = option.dataset.divider === 'true' || option.dataset.divider === '';
        if (index > 0 && wantsDivider) {
          const rule = document.createElement('div');
          rule.className = 'select-skin-divider';
          rule.setAttribute('role', 'presentation');
          list.append(rule);
        }
        const item = document.createElement('div');
        item.setAttribute('role', 'option');
        item.tabIndex = -1;
        item.className = 'select-skin-option';
        item.dataset.value = option.value;
        item.id = `${list.id || trigger.id}-opt-${index}`;
        item.setAttribute('aria-selected', String(option.value === select.value));
        if (option.value === select.value) item.classList.add('is-selected');
        item.style.setProperty('--row-index', String(index));

        const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        icon.setAttribute('viewBox', '0 0 24 24');
        icon.setAttribute('aria-hidden', 'true');
        icon.setAttribute('class', 'select-skin-option-icon');
        icon.innerHTML = iconFor(option);

        const label = document.createElement('span');
        label.textContent = option.textContent;

        item.append(icon, label);
        item.addEventListener('click', () => choose(option.value));
        list.append(item);
      });
    }

    function choose(value) {
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      paintTrigger();
      close({ returnFocus: true });
    }

    function open() {
      if (!list.hidden) return;
      buildList();
      list.hidden = false;
      list.classList.remove('is-closing');
      trigger.setAttribute('aria-expanded', 'true');
      placeList();
      if (reduceMotion()) {
        list.classList.add('is-open');
      } else {
        // Force a frame so the entry transition runs from the collapsed state.
        void list.offsetHeight;
        list.classList.add('is-open');
      }
      document.addEventListener('pointerdown', onOutside, true);
      const selected = list.querySelector('.is-selected') || list.firstElementChild;
      selected?.scrollIntoView({ block: 'nearest' });
    }

    function placeList() {
      const triggerBox = trigger.getBoundingClientRect();
      const wanted = Math.min(list.scrollHeight || 0, 340);
      const below = window.innerHeight - triggerBox.bottom;
      const above = triggerBox.top;
      const flip = below < wanted + 24 && above > below;
      list.classList.toggle('is-flipped', flip);
      list.style.maxHeight = `${Math.max(180, Math.min(340, (flip ? above : below) - 28))}px`;
    }

    function close({ returnFocus = false } = {}) {
      if (list.hidden) return;
      document.removeEventListener('pointerdown', onOutside, true);
      trigger.setAttribute('aria-expanded', 'false');
      const finish = () => {
        list.hidden = true;
        list.classList.remove('is-open', 'is-closing', 'is-flipped');
        list.style.maxHeight = '';
      };
      if (reduceMotion()) {
        finish();
      } else {
        list.classList.remove('is-open');
        list.classList.add('is-closing');
        window.setTimeout(finish, 150);
      }
      if (returnFocus) trigger.focus();
    }

    function onOutside(event) {
      if (!wrapper.contains(event.target)) close();
    }

    function focusItem(step) {
      const items = Array.from(list.querySelectorAll('.select-skin-option'));
      if (!items.length) return;
      const at = items.indexOf(document.activeElement);
      const next = Math.min(items.length - 1, Math.max(0, (at === -1 ? items.findIndex((i) => i.classList.contains('is-selected')) : at) + step));
      items[next]?.focus();
    }

    trigger.addEventListener('click', () => (list.hidden ? open() : close()));
    trigger.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (list.hidden) open();
        focusItem(event.key === 'ArrowDown' ? 1 : -1);
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (list.hidden) open(); else close();
      } else if (event.key === 'Escape') {
        close();
      }
    });
    list.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        focusItem(event.key === 'ArrowDown' ? 1 : -1);
      } else if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        const items = Array.from(list.querySelectorAll('.select-skin-option'));
        items[event.key === 'Home' ? 0 : items.length - 1]?.focus();
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        const item = document.activeElement.closest?.('.select-skin-option');
        if (item) choose(item.dataset.value);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        close({ returnFocus: true });
      } else if (event.key === 'Tab') {
        close();
      }
    });

    // The real select stays in the form; if anything focuses it (validation does),
    // hand focus to the visible trigger instead.
    select.addEventListener('focus', () => trigger.focus());

    wrapper.append(trigger, list);
    paintTrigger();
    select.addEventListener('change', paintTrigger);
    window.addEventListener('resize', () => { if (!list.hidden) placeList(); });
  }

  const ready = () => document.querySelectorAll(MATCH).forEach(upgrade);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready);
  else ready();

  // Any select rendered later (panels, dialogs, re-rendered forms) is upgraded too,
  // so the native list can never come back.
  new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.matches?.(MATCH)) upgrade(node);
        node.querySelectorAll?.(MATCH).forEach(upgrade);
      }
    }
  }).observe(document.documentElement, { childList: true, subtree: true });
})();
