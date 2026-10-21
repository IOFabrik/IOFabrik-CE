import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import '../index.css';
import 'react-photo-view/dist/react-photo-view.css';

// Register built-in viewers before app renders
// This must be imported early so viewers are available when components mount
import '../viewers/registry/builtins';
import '../viewers/registry/diff-builtins';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element not found');
}

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);