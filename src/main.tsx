import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { Assistant } from './assistant.ts';
import './styles.css';
import type { InterfaceConfig } from './types.ts';

const root = createRoot(document.getElementById('root')!);
try {
  const res = await fetch('/api/interface-config');
  if (!res.ok) throw new Error('The JARVIS server is not responding. Start it with "npm run dev", then reload.');
  const config = (await res.json()) as InterfaceConfig;
  const image = new Image();
  image.src = config.image.src;
  await image.decode().catch(() => {
    throw new Error(`The interface image is missing. Put it back at public${config.image.src}, then reload.`);
  });
  document.body.style.background = config.colors.background;
  root.render(<App assistant={new Assistant()} config={config} image={image} />);
} catch (e) {
  root.render(<p className="fatal">{(e as Error).message}</p>);
}
