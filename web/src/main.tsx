import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { Preview } from './Preview';
import { bootstrap } from './bootstrap';
import './styles.css';

// Register built-in panels + expose window.RemoteClaude before first render
// so plugin authors (and Preview.tsx) can rely on it being ready.
bootstrap();

// Dev-only visual fixture screen — permanent, gated behind ?preview=1.
const isPreview = new URLSearchParams(window.location.search).get('preview') === '1';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isPreview ? <Preview /> : <App />}
  </StrictMode>,
);
