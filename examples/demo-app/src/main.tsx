import React from 'react';
import ReactDOM from 'react-dom/client';
import flagsmith from 'flagsmith';
import { FlagsmithProvider } from 'flagsmith/react';
import App from './App';
import './styles.css';

const DEV_ENV_KEY = import.meta.env.VITE_FLAGSMITH_DEV_ENV_KEY || 'Q98fwUV98Q4QxZKtHoPkK3';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <FlagsmithProvider
      flagsmith={flagsmith}
      options={{
        environmentID: DEV_ENV_KEY,
        cacheFlags: false,
      }}
    >
      <App />
    </FlagsmithProvider>
  </React.StrictMode>
);

