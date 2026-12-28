import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { plugins } from './plugins';
import './styles.css';

void plugins.start();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Offline support for the installable web app (needs https or localhost).
if (import.meta.env.PROD && 'serviceWorker' in navigator && window.isSecureContext && /^https?:$/.test(location.protocol)) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
