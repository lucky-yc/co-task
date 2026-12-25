import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import { ThemeProvider } from '@cotast/ui';
import './app.css';
import { App } from './App';

const container = document.getElementById('root');

if (!container) {
  throw new Error('找不到渲染根节点 #root');
}

createRoot(container).render(
  <StrictMode>
    <ThemeProvider>
      <HashRouter>
        <App />
      </HashRouter>
    </ThemeProvider>
  </StrictMode>
);
