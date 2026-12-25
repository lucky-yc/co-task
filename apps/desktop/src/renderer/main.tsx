import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { APP_NAME } from '@cotast/core';
import './app.css';

function App() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-neutral-900 text-neutral-100">
      <div className="rounded-xl bg-neutral-800 px-6 py-4 text-lg">{APP_NAME} — 工程骨架就绪</div>
    </main>
  );
}

const container = document.getElementById('root');
if (!container) {
  throw new Error('Missing #root element');
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>
);
