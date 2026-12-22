import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import '@fontsource-variable/playfair-display/wght.css';
import '@fontsource-variable/playfair-display/wght-italic.css';
import '@fontsource-variable/plus-jakarta-sans/wght.css';
import '@fontsource-variable/plus-jakarta-sans/wght-italic.css';
import './index.css';

import App from './App';
import { images } from './assets/images';

/**
 * Starts the largest image of the first page right away instead of after the
 * page's code has loaded (Phase 7, PER-1: on slow mobile networks the home hero
 * and the sign-in background were requested ~2 s late). Only these two pages,
 * whose largest element is an image; phones get the hero crop they display.
 */
const EARLY_IMAGES = {
  '/': [
    [images.home.heroSanctuarySuitePortrait, '(max-width: 639px)'],
    [images.home.heroSanctuarySuite, '(min-width: 640px)'],
  ],
  '/login': [[images.auth.luxuryInterior, 'all']],
};
(EARLY_IMAGES[window.location.pathname] ?? []).forEach(([href, media]) => {
  const link = Object.assign(document.createElement('link'), { rel: 'preload', as: 'image', href, media });
  link.setAttribute('fetchpriority', 'high');
  document.head.append(link);
});

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
