import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/barlow/400.css';
import '@fontsource/barlow/500.css';
import '@fontsource/barlow/600.css';
import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/700.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import './styles.css';
import { Terminal } from './terminal/Terminal';
import { Ops } from './ops/Ops';

function useHash() {
  const [h, setH] = useState(location.hash);
  useEffect(() => { const f = () => setH(location.hash); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  return h;
}

function Home() {
  const [stores, setStores] = useState<{ id: string; name: string; country: string }[]>([]);
  useEffect(() => { fetch('/api/dev/stores').then((r) => r.json()).then(setStores).catch(() => {}); }, []);
  return (
    <div className="home">
      <h1>Fogón</h1>
      <p>Elegí qué pantalla abrir. En producción cada tablet entra con su propia cuenta; acá alcanza con elegir.</p>
      <a className="home-ops" href="#/ops">Consola de operaciones</a>
      <h2>Terminal de cocina</h2>
      <ul className="home-stores">
        {stores.map((s) => (
          <li key={s.id}><a href={`#/terminal/${s.id}`}><b>{s.name}</b><span>{s.id}</span></a></li>
        ))}
      </ul>
    </div>
  );
}

function App() {
  const hash = useHash();
  const m = hash.match(/^#\/terminal\/([\w-]+)/);
  if (m) return <Terminal key={m[1]} storeId={m[1]} />;
  if (hash.startsWith('#/ops')) return <Ops />;
  return <Home />;
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
