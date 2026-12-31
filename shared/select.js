// Replaces native <select> dropdowns with a styled menu.
// The real <select> stays in the page (hidden) so existing code keeps
// reading .value and listening for 'change'.
(() => {
  const valueDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  let openMenu = null;

  function closeOpen() {
    if (!openMenu) return;
    openMenu.wrap.classList.remove('open');
    openMenu.button.setAttribute('aria-expanded', 'false');
    openMenu = null;
  }

  function enhance(select) {
    if (select.dataset.tt) return;
    select.dataset.tt = '1';

    const wrap = document.createElement('div');
    wrap.className = 'tt-select';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tt-select-btn';
    button.setAttribute('aria-haspopup', 'listbox');
    button.setAttribute('aria-expanded', 'false');
    const label = select.getAttribute('aria-label') || select.closest('label')?.textContent.trim();
    if (label) button.setAttribute('aria-label', label);
    const text = document.createElement('span');
    button.appendChild(text);
    const menu = document.createElement('ul');
    menu.className = 'tt-select-menu';
    menu.setAttribute('role', 'listbox');
    wrap.append(button, menu);

    select.hidden = true;
    select.tabIndex = -1;
    select.after(wrap);

    function sync() {
      const opt = select.options[select.selectedIndex];
      text.textContent = opt ? opt.textContent : '';
      [...menu.children].forEach((li) => {
        li.setAttribute('aria-selected', String(li.dataset.value === valueDesc.get.call(select)));
      });
    }

    function build() {
      menu.replaceChildren(...[...select.options].map((opt) => {
        const li = document.createElement('li');
        li.setAttribute('role', 'option');
        li.tabIndex = -1;
        li.dataset.value = opt.value;
        li.textContent = opt.textContent;
        li.addEventListener('click', () => choose(opt.value));
        li.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(opt.value); }
        });
        return li;
      }));
      sync();
    }

    function choose(value) {
      const changed = valueDesc.get.call(select) !== value;
      valueDesc.set.call(select, value);
      sync();
      closeOpen();
      button.focus();
      if (changed) select.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function open() {
      closeOpen();
      wrap.classList.add('open');
      button.setAttribute('aria-expanded', 'true');
      openMenu = { wrap, button };
      (menu.querySelector('[aria-selected="true"]') || menu.firstElementChild)?.focus();
    }

    button.addEventListener('click', (e) => {
      e.stopPropagation();
      if (wrap.classList.contains('open')) closeOpen(); else open();
    });
    menu.addEventListener('click', (e) => e.stopPropagation());
    menu.addEventListener('keydown', (e) => {
      const items = [...menu.children];
      const i = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); items[Math.min(i + 1, items.length - 1)]?.focus(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); items[Math.max(i - 1, 0)]?.focus(); }
      if (e.key === 'Escape') { closeOpen(); button.focus(); }
    });

    // Keep the label in step when code sets select.value directly.
    Object.defineProperty(select, 'value', {
      get: () => valueDesc.get.call(select),
      set: (v) => { valueDesc.set.call(select, v); sync(); },
    });

    build();
  }

  document.addEventListener('click', closeOpen);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeOpen(); });

  const scan = (root) => root.querySelectorAll?.('select').forEach(enhance);
  scan(document);
  new MutationObserver((records) => {
    records.forEach((r) => r.addedNodes.forEach((n) => {
      if (n instanceof HTMLSelectElement) enhance(n); else scan(n);
    }));
  }).observe(document.body, { childList: true, subtree: true });
})();
