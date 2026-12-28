// The mode chosen on the phone page (its sun/moon button), put on `<html data-chosen-mode>` before
// the first paint: a plain script in the head, not a module. `phone.js` keeps it there and in
// storage; `phone.css` and `client.js` read it. None chosen: the phone's own setting.

try {
  const chosen = localStorage.getItem('devc-web-phone-mode');
  if (chosen === 'light' || chosen === 'dark') {
    document.documentElement.dataset.chosenMode = chosen;
  }
} catch { /* storage unavailable: the phone's own setting */ }
