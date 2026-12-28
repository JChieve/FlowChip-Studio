try {
  var t = localStorage.getItem('flowchip_desktop_theme') || localStorage.getItem('fc-desktop-theme');
  if (t === 'dark' || t === 'light') {
    document.documentElement.setAttribute('data-theme', t);
  }
} catch (e) {}
