// The phone page's token, before `client.js` reads it from the URL: a link that has one is
// remembered, and a page opened without one (a bookmark of the bare address) gets it back. It stays
// in the URL, since an iPhone's home screen app starts from the URL it was added at, with none of
// Safari's storage.

const KEY = 'devc-web-phone-token';

const given = new URLSearchParams(location.hash.slice(1)).get('token');
try {
  if (given) localStorage.setItem(KEY, given);
  else {
    const kept = localStorage.getItem(KEY);
    if (kept) history.replaceState(null, '', `#token=${kept}`);
  }
} catch { /* storage unavailable: the link itself still works */ }
