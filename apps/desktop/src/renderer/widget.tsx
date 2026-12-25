import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './app.css';

function Widget() {
  return (
    <main className="flex min-h-screen items-center justify-center text-sm text-neutral-100">
      CoTast 待办（占位）
    </main>
  );
}

const container = document.getElementById('root');
if (!container) {
  throw new Error('Missing #root element');
}

createRoot(container).render(
  <StrictMode>
    <Widget />
  </StrictMode>
);
