// Navbar "Home" dropdown, shared by the app and the home page. No dependencies.
(() => {
  const menu = document.querySelector('.navmenu');
  if (!menu) return;
  const btn = menu.querySelector('.navbtn');
  const panel = menu.querySelector('.navpanel');
  const open = (on) => {
    menu.classList.toggle('open', on);
    btn.setAttribute('aria-expanded', on ? 'true' : 'false');
  };
  btn.addEventListener('click', (e) => { e.stopPropagation(); open(!menu.classList.contains('open')); });
  document.addEventListener('click', (e) => { if (!menu.contains(e.target)) open(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { open(false); btn.focus(); } });
  panel.addEventListener('click', (e) => {
    const a = e.target.closest('a');
    if (!a) return;
    // Inside the app, switch the tab in place instead of reloading.
    const v = a.dataset.view;
    const tab = v && document.querySelector(`#tabs button[data-view="${v}"]`);
    if (tab) { e.preventDefault(); tab.click(); window.scrollTo({ top: 0, behavior: 'smooth' }); }
    open(false);
  });
})();
