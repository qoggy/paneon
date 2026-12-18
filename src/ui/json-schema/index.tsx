import { lazy, Suspense } from 'react';
import type { JsonValue } from '../../sdk/annotation.js';
import { Spinner } from '../spinner';
import { cn } from '../utils';
import type { JsonSchemaProps } from './types';

// Stoplight initializes browser storage at import time. Load it only when used.
const Renderer = /* @__PURE__ */ lazy(
  () => import('./renderer'),
) as typeof import('./renderer').default;

export function JsonSchema<TRef = JsonValue>(props: JsonSchemaProps<TRef>) {
  return (
    <Suspense
      fallback={
        <div data-slot="json-schema" className={cn('min-w-0 p-4 pl-12', props.className)}>
          <Spinner aria-label="Loading JSON Schema" />
        </div>
      }
    >
      <Renderer {...props} />
    </Suspense>
  );
}
