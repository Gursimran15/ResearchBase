import { createRoot } from 'react-dom/client';
import { desktopBridge } from './remote/bridge';
import './ui/styles.css';

const root = createRoot(document.getElementById('root')!);
const rb = desktopBridge();

if (rb) {
  // Desktop application: the real core behind the preload bridge (D-49, D-51).
  void import('./remote/boot').then((m) => m.bootDesktop(root, rb));
} else if (__RB_DEMO__) {
  // Demo, development and test builds in a browser only. Compiled out of production builds.
  void import('./demo/boot').then((m) => m.boot(root));
} else {
  void import('./ui/NoCore').then(({ NoCore }) => root.render(<NoCore />));
}
