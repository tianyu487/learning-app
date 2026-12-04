// Where the sync API lives.
//   null  → no API: the app runs offline and keeps progress in this browser only (the GitHub Pages demo).
//   ""    → the API is on the same site (the Node server replaces this file with that value).
//   "https://…" → an API on another site; that site must list this page's origin in CORS_ORIGINS.
window.XKX_API_BASE = null;
