import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { AppProvider } from './app-context.jsx';
import App from './App.jsx';
import './styles.css';
import { installDialogA11y } from './a11y.js';
import { startPwa } from './pwa.js';

installDialogA11y();
startPwa();

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <AppProvider>
        <App />
      </AppProvider>
    </BrowserRouter>
  </StrictMode>,
);
