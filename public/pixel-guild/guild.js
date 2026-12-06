(() => {
  const story = document.querySelector('.story');
  const stage = story.querySelector('.stage');
  const viewport = stage.querySelector('.window');
  const track = stage.querySelector('.track');
  const street = document.getElementById('street');
  const plaza = document.getElementById('plaza');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let travel = 0;
  let streetOverflow = 0;
  let plazaOverflow = 0;
  let activeScene = '';
  let frame = 0;

  function updateActive(scene) {
    if (scene === activeScene) return;
    activeScene = scene;
    document.querySelectorAll('nav a[href^="#"]').forEach(link => {
      if (link.hash === '#' + scene) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });
  }

  function paint() {
    frame = 0;
    if (reduced.matches) {
      updateActive(plaza.getBoundingClientRect().top <= window.innerHeight / 2 ? 'plaza' : 'street');
      return;
    }
    const position = Math.max(0, -story.getBoundingClientRect().top);
    const progress = Math.min(1, Math.max(0, (position - streetOverflow) / travel));
    track.style.transform = 'translateX(' + (-100 * progress) + '%)';
    street.style.transform = 'translateY(' + (-Math.min(streetOverflow, position)) + 'px)';
    const communityTop = Math.max(0, Math.min(plazaOverflow, position - streetOverflow - travel));
    plaza.style.transform = 'translateY(' + (-communityTop) + 'px)';
    // Keep an offscreen form or gallery out of the keyboard focus order.
    street.inert = progress >= .5;
    plaza.inert = progress < .5;
    updateActive(progress >= .5 ? 'plaza' : 'street');
  }

  function measure() {
    story.classList.toggle('motion', !reduced.matches);
    if (reduced.matches) {
      story.style.height = '';
      for (const panel of [track, street, plaza]) panel.style.transform = '';
      street.inert = false;
      plaza.inert = false;
    } else {
      travel = Math.round(viewport.clientWidth * (viewport.clientWidth <= 760 ? .95 : .72));
      streetOverflow = Math.max(0, street.offsetHeight - viewport.clientHeight);
      plazaOverflow = Math.max(0, plaza.offsetHeight - viewport.clientHeight);
      story.style.height = stage.offsetHeight + streetOverflow + Math.max(1, travel) + plazaOverflow + 'px';
    }
    paint();
  }
  function navigate(hash, smooth) {
    if (hash !== '#street' && hash !== '#plaza' && hash !== '#order') return;
    if (reduced.matches) {
      document.querySelector(hash).scrollIntoView();
      return;
    }
    const destination = hash === '#plaza' ? streetOverflow + travel : hash === '#order' ? streetOverflow : 0;
    window.scrollTo({ top: destination, behavior: smooth ? 'smooth' : 'instant' });
  }

  measure();
  const observer = new ResizeObserver(measure);
  for (const element of [stage, street, plaza]) observer.observe(element);
  reduced.addEventListener('change', measure);
  window.addEventListener('scroll', () => {
    if (!frame) frame = requestAnimationFrame(paint);
  }, { passive: true });
  stage.querySelectorAll('a[href^="#"]').forEach(link => link.addEventListener('click', event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (location.hash !== link.hash) history.pushState(null, '', link.hash);
    navigate(link.hash, true);
  }));
  window.addEventListener('hashchange', () => navigate(location.hash || '#street', false));
  if (location.hash) requestAnimationFrame(() => navigate(location.hash, false));

  const periods = document.querySelectorAll('[data-period]');
  let request;
  async function showPeriod(period) {
    if (request) request.abort();
    const controller = new AbortController();
    request = controller;
    periods.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.period === period)));
    const boards = document.querySelectorAll('[data-board]');
    // Clear the previous period while the next two boards load together.
    function render(names, pending) {
      boards.forEach(board => {
        const entries = names?.[board.dataset.board] || [];
        board.setAttribute('aria-busy', String(pending));
        board.querySelectorAll('[data-name]').forEach((plate, index) => {
          plate.textContent = entries[index] || '—';
          plate.title = entries[index] || '';
          plate.disabled = !entries[index];
        });
        board.querySelector('.availability').hidden = pending || entries.length > 0;
      });
    }
    render(null, true);
    try {
      const response = await fetch('/newhome/rankings?period=' + period, { signal: controller.signal });
      if (!response.ok) throw new Error(String(response.status));
      const names = await response.json();
      if (!controller.signal.aborted) render(names, false);
    } catch {
      if (!controller.signal.aborted) render(null, false);
    }
  }
  periods.forEach(button => button.addEventListener('click', () => showPeriod(button.dataset.period)));
  void showPeriod('day');

  const form = document.getElementById('order');
  form.addEventListener('submit', event => {
    const note = form.elements.requirement;
    note.value = note.value.trim();
    if (!note.reportValidity()) event.preventDefault();
  });

  const dialog = document.getElementById('art-view');
  const picture = dialog.querySelector('img');
  const caption = dialog.querySelector('strong');
  function viewPicture(src, alt, name) {
    picture.src = src;
    picture.alt = alt;
    caption.hidden = !name;
    caption.textContent = name;
    dialog.showModal();
  }
  document.querySelectorAll('[data-name]').forEach(plate => plate.addEventListener('click', () => {
    const portrait = plate.closest('li').querySelector('.portrait img');
    viewPicture(portrait.src, '', plate.textContent);
  }));
  document.querySelectorAll('[data-art]').forEach(link => link.addEventListener('click', event => {
    if (!dialog.showModal || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    viewPicture(link.href, link.querySelector('img').alt, '');
  }));
  dialog.querySelector('button').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
})();
