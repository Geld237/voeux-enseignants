import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import '@fontsource-variable/inter/index.css';
import './index.css';

// Logiciel de bureau : la barre de l'application sert aussi de barre de titre de la fenêtre (voir index.css).
if (window.desktop) document.documentElement.classList.add('desktop-app', `os-${window.desktop.platform || 'win32'}`);

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>
);
