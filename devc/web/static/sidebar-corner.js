// The corner toggle of a `/sidebar` or `/main` page devc-desktop lays out (`#…&sidebar=shown` or
// `hidden`), in the window's top-left corner as devc web's own page has it (`index.html`): over
// `/sidebar`'s header, it hides the app's left column; over `/main`'s top-left tile while the
// column is hidden, it shows it again, and with the pointer on it shows an auto-hide column. The
// app shows and hides the column. The button only asks, with a console line
// (`devc-desktop:sidebar hide` / `show` / `peek` / `peek-end`), as the page tells it of its dialogs
// (`client.js`), and the app says what it did by changing the hash, which reloads nothing.

import { h, svgIcon } from './ui.js';
import { desktopSidebarFromHash } from './lib/view.js';

/** @param {HTMLElement} $app  the page's `.app` */
export function mountSidebarCorner($app) {
  if (desktopSidebarFromHash(location.hash) === null) return;
  const hide = svgIcon('sidebarHide');
  hide.classList.add('icon-hide');
  const show = svgIcon('sidebarShow');
  show.classList.add('icon-show');
  const button = h(
    'button',
    {
      class: 'sidebar-toggle sidebar-corner',
      type: 'button',
      onclick: () => {
        const hidden = $app.dataset.sidebar === 'hidden';
        console.debug(`devc-desktop:sidebar ${hidden ? 'show' : 'hide'}`);
      },
      // The pointer on `/main`'s toggle: an auto-hide column shows over `/main`, as at the
      // window's left edge (the app ignores it otherwise).
      onpointerenter: () => {
        if ($app.dataset.sidebar === 'hidden') {
          console.debug('devc-desktop:sidebar peek');
        }
      },
      // Off it again: a column just hidden from under the pointer may show for it once more.
      onpointerleave: () => {
        if ($app.dataset.sidebar === 'hidden') {
          console.debug('devc-desktop:sidebar peek-end');
        }
      },
    },
    hide,
    show,
  );
  const apply = () => {
    const state = desktopSidebarFromHash(location.hash) ?? 'shown';
    $app.dataset.sidebar = state;
    const label = state === 'hidden' ? 'Show sidebar' : 'Hide sidebar';
    button.setAttribute('aria-label', label);
    button.title = label;
  };
  apply();
  window.addEventListener('hashchange', apply);
  $app.append(button);
}
