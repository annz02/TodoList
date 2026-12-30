(function () {
  try {
    var mode = localStorage.getItem('themeMode') || 'dark';
    var color = localStorage.getItem('primaryColor') || '#10b981';
    var isDark = true;
    if (mode === 'dark') {
      isDark = true;
    } else if (mode === 'light') {
      isDark = false;
    } else {
      isDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    if (isDark) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    document.documentElement.style.setProperty('--primary-color', color);
  } catch (e) {}
})();
