/**
 * The playground's entry: the fonts and the theme (DESIGN.md), the mode from the system, then the page.
 */
import '@fontsource/geist-sans/400.css';
import '@fontsource/geist-sans/500.css';
import '@fontsource/geist-sans/600.css';
import '@fontsource/geist-mono/400.css';
import './theme.css';
import './style.css';
import { mountPlayground } from './playground.js';

// theme.css keys dark mode on `.dark` (the shadcn convention): follow the system, and its changes
const dark = window.matchMedia('(prefers-color-scheme: dark)');
const follow = (): void => { document.documentElement.classList.toggle('dark', dark.matches); };
follow();
dark.addEventListener('change', follow);

mountPlayground(document.getElementById('app')!);
