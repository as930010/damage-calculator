(function mountThemePicker() {
  const preferences = document.siteThemePreferences;
  const pending = document.querySelector('link[data-theme-style][media="not all"]');
  if (pending && !preferences?.styleFailed) {
    const finish = () => {
      pending.removeEventListener('load', finish);
      pending.removeEventListener('error', finish);
      mountThemePicker();
    };
    pending.addEventListener('load', finish);
    pending.addEventListener('error', finish);
    return;
  }
  delete document.siteThemePreferences;
  if (!preferences || preferences.styleFailed) return;
  const { themes } = preferences;
  const header = document.querySelector('.site-header');
  if (!header) return;

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'theme-trigger';
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', 'theme-popover');
  trigger.innerHTML = '<span>主題</span><i class="theme-trigger-swatch" aria-hidden="true"></i>';
  header.classList.add('theme-header-ready');
  header.append(trigger);

  const popover = document.createElement('div');
  popover.id = 'theme-popover';
  popover.className = 'theme-popover';
  popover.setAttribute('popover', 'auto');
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', '選擇主題');
  document.body.append(popover);

  const markCard = (card, name, active) => {
    card.classList.toggle('is-selected', active);
    card.setAttribute('aria-pressed', String(active));
    card.setAttribute('aria-label', active ? name + '，目前使用中' : name);
  };
  preferences.onChange = () => {
    const { current: { id: value, name }, persistence } = preferences;
    if (trigger.dataset.theme !== value) {
      trigger.dataset.theme = value;
      trigger.setAttribute('aria-label', `主題：${name}，開啟主題選擇`);
      // 選單展開時只切換原本與新選取的兩張卡片。
      if (popover.firstElementChild) {
        const previous = popover.querySelector('.theme-card.is-selected');
        markCard(previous, previous.querySelector('.theme-card-name').textContent, false);
        markCard(popover.querySelector(`.theme-card[data-theme="${value}"]`), name, true);
        popover.querySelector('.theme-applied-label').textContent = `目前使用：${name}`;
      }
    }
    if (trigger.dataset.preferenceStorage === persistence) return;
    trigger.dataset.preferenceStorage = persistence;
    trigger.title = persistence === 'local' ? '' : persistence === 'session' ? '主題僅於此工作階段保存' : '主題僅於此頁面使用';
  };
  preferences.onChange();

  const position = () => {
    if (!popover.matches(':popover-open')) return;
    const anchor = trigger.getBoundingClientRect();
    const gap = 8;
    const edge = 12;
    const width = popover.offsetWidth;
    const left = Math.max(edge, Math.min(anchor.right - width, innerWidth - width - edge));
    const below = innerHeight - anchor.bottom - gap - edge;
    const above = anchor.top - gap - edge;
    const useAbove = below < 300 && above > below;
    const available = useAbove ? above : below;
    popover.style.left = `${left}px`;
    popover.style.top = `${useAbove ? Math.max(edge, anchor.top - gap - Math.min(popover.scrollHeight, available)) : anchor.bottom + gap}px`;
    popover.style.maxHeight = `${Math.max(0, available)}px`;
  };
  const close = (returnFocus = false) => {
    if (popover.matches(':popover-open')) popover.hidePopover();
    if (returnFocus) trigger.focus();
  };
  let pointerWasOpen = false;
  trigger.addEventListener('pointerdown', () => {
    pointerWasOpen = popover.matches(':popover-open');
  });
  trigger.addEventListener('pointercancel', () => { pointerWasOpen = false; });
  trigger.addEventListener('keydown', () => { pointerWasOpen = false; });
  trigger.addEventListener('click', () => {
    if (pointerWasOpen || popover.matches(':popover-open')) { pointerWasOpen = false; close(true); return; }
    popover.showPopover();
    position();
    popover.querySelector('.theme-popover-close').focus();
  });
  popover.addEventListener('beforetoggle', event => {
    if (event.newState !== 'open') return;
    popover.innerHTML = `
      <div class="theme-popover-top"><div><h2 id="theme-popover-title">選擇主題</h2><p class="theme-applied-label"></p></div><button class="theme-popover-close" type="button" aria-label="關閉主題選擇"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>
      <div class="theme-popover-scroll">
        <section class="theme-group" aria-labelledby="theme-basic-heading"><h3 id="theme-basic-heading">基本</h3><div class="theme-card-grid theme-card-grid-basic"></div></section>
        <section class="theme-group" aria-labelledby="theme-palette-heading"><h3 id="theme-palette-heading">配色</h3><div class="theme-card-grid theme-card-grid-palette"></div></section>
      </div>`;
    const grids = {
      basic: popover.querySelector('.theme-card-grid-basic'),
      palette: popover.querySelector('.theme-card-grid-palette'),
    };
    // 同一輪展開只解析一次卡片結構，收合後不保留節點。
    const template = document.createElement('button');
    template.type = 'button';
    template.innerHTML = '<span class="theme-card-art" aria-hidden="true"></span><span class="theme-card-name"></span><span class="theme-card-check" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m5 12 5 5 9-10"/></svg></span>';
    for (const theme of themes) {
      const card = template.cloneNode(true);
      card.className = `theme-card theme-card-${theme.id}`;
      card.dataset.theme = theme.id;
      card.querySelector('.theme-card-name').textContent = theme.name;
      const active = theme === preferences.current;
      markCard(card, theme.name, active);
      if (active) popover.querySelector('.theme-applied-label').textContent = `目前使用：${theme.name}`;
      grids[theme.group].append(card);
    }
    for (const grid of Object.values(grids)) if (!grid.firstElementChild) grid.parentElement.remove();
  });
  popover.addEventListener('click', event => {
    if (event.target.closest('.theme-popover-close')) return close(true);
    const card = event.target.closest('.theme-card');
    if (card) preferences.select(card.dataset.theme);
  });
  const escape = event => {
    if (event.key === 'Escape' && popover.matches(':popover-open')) {
      event.preventDefault();
      close(true);
    }
  };
  popover.addEventListener('toggle', event => {
    const open = event.newState === 'open';
    trigger.setAttribute('aria-expanded', String(open));
    if (open) {
      document.addEventListener('keydown', escape);
      addEventListener('resize', position);
      addEventListener('scroll', position, true);
    } else {
      document.removeEventListener('keydown', escape);
      removeEventListener('resize', position);
      removeEventListener('scroll', position, true);
      popover.replaceChildren();
    }
  });
})();
