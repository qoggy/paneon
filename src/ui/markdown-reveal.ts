import { createContext } from 'react';
import type { CodeReveal } from './use-code-reveal';

export const MarkdownRevealContext = createContext<Set<CodeReveal> | undefined>(undefined);
