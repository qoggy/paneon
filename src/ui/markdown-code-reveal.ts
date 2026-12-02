import { createContext } from 'react';
import type { CodeReveal } from './use-code-reveal';

export const MarkdownCodeRevealContext = createContext<Set<CodeReveal> | undefined>(undefined);
