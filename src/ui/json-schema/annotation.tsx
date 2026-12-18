import { useEffect, type RefObject } from 'react';
import type { SchemaNode } from '@stoplight/json-schema-tree';
import { useAnnotationContext } from '../annotation-context';
import type { AnnotationTextRegistration } from '../annotation-types';
import { childLocation, isSchemaObject, type SchemaModel } from './model';
import type { JsonSchemaLocation } from './types';

type TextPart = { element: Element; location: JsonSchemaLocation };

function partsForRow(
  row: HTMLElement,
  node: SchemaNode | undefined,
  model: SchemaModel,
  location: JsonSchemaLocation,
): TextPart[] {
  const parts: TextPart[] = [];
  const effective = model.effectiveLocation(location);
  const source = model.valueAt(location);
  const value = model.valueAt(effective);
  const atKeyword = (keyword: string) => {
    if (isSchemaObject(value) && keyword in value) return childLocation(effective, keyword);
    if (keyword === 'enum' || keyword === 'pattern') {
      const items = model.effectiveLocation(childLocation(effective, 'items'));
      const itemValue = model.valueAt(items);
      if (isSchemaObject(itemValue) && keyword in itemValue) return childLocation(items, keyword);
    }
    return effective;
  };
  const elementsFor = (selector: string) =>
    Array.from(row.querySelectorAll(selector)).filter((element) => {
      const owner = element.closest('[data-test="schema-row"]');
      return node ? owner === row : !owner;
    });
  const add = (selector: string, target: JsonSchemaLocation) => {
    for (const element of elementsFor(selector)) parts.push({ element, location: target });
  };

  add('[data-test^="property-name-"]', location);
  const typeLocation =
    isSchemaObject(source) && typeof source.$ref === 'string'
      ? childLocation(location, '$ref')
      : atKeyword('type');
  add('[data-test="property-type"]', typeLocation);
  add(
    '[data-test="property-type-ref"]',
    isSchemaObject(source) && '$ref' in source ? childLocation(location, '$ref') : location,
  );
  add(
    '[data-test="property-description"]',
    isSchemaObject(source) && typeof source.description === 'string'
      ? childLocation(location, 'description')
      : atKeyword('description'),
  );
  add('[data-test="property-deprecated"]', atKeyword('deprecated'));
  add('[data-test="property-read-only"]', atKeyword('readOnly'));
  add('[data-test="property-write-only"]', atKeyword('writeOnly'));
  if (node?.subpath[0] === 'properties') {
    const parentLocation = {
      ...location,
      pointer: location.pointer.slice(0, location.pointer.lastIndexOf('/properties/')),
    };
    const parentValue = model.valueAt(parentLocation);
    const required =
      isSchemaObject(parentValue) && Array.isArray(parentValue.required)
        ? parentValue.required
        : [];
    const requiredIndex = required.indexOf(node.subpath.at(-1) ?? '');
    add(
      '[data-test="property-required"]',
      requiredIndex >= 0 ? childLocation(parentLocation, 'required', requiredIndex) : location,
    );
  }

  const namedValidations: Record<string, string> = {
    'Allowed value:': 'enum',
    'Allowed values:': 'enum',
    'Example:': 'examples',
    'Examples:': 'examples',
    'Multiple of:': 'multipleOf',
    'Match pattern:': 'pattern',
    'Default:': 'default',
    'Style:': 'style',
  };
  const numericValidations: Record<string, (value: unknown) => string> = {
    minimum: (value) => `>= ${String(value)}`,
    maximum: (value) => `<= ${String(value)}`,
    exclusiveMinimum: (value) => `> ${String(value)}`,
    exclusiveMaximum: (value) => `< ${String(value)}`,
    minLength: (value) => `>= ${String(value)} characters`,
    maxLength: (value) => `<= ${String(value)} characters`,
    minItems: (value) => `>= ${String(value)} items`,
    maxItems: (value) => `<= ${String(value)} items`,
  };
  for (const group of elementsFor('[data-test="property-validation"]')) {
    const name = group.firstElementChild?.textContent?.trim() ?? '';
    const keyword = namedValidations[name];
    if (keyword) {
      parts.push({ element: group, location: atKeyword(keyword) });
      continue;
    }
    for (const element of group.children) {
      const key = Object.entries(numericValidations).find(
        ([key, format]) =>
          isSchemaObject(value) &&
          key in value &&
          format(value[key]) === element.textContent?.trim(),
      )?.[0];
      parts.push({ element, location: key ? atKeyword(key) : effective });
    }
  }
  return parts;
}

function registration<TRef>(ref: TRef, elements: Element[]): AnnotationTextRegistration<TRef> {
  let source = '';
  const segments: AnnotationTextRegistration<TRef>['segments'] = [];
  for (const element of elements) {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (
      let node = walker.nextNode() as Text | null;
      node;
      node = walker.nextNode() as Text | null
    ) {
      const start = source.length;
      source += node.data;
      segments.push({
        node,
        sourceOffsets: Array.from({ length: node.data.length + 1 }, (_, index) => start + index),
      });
    }
  }
  return { ref, source, segments };
}

/** The upstream row addon gives us the actual rendered row without replacing its tree or controls. */
export function RegisterSchemaText<TRef>({
  element,
  node,
  model,
  location,
  annotationTarget,
}: {
  element: RefObject<HTMLElement | null>;
  node?: SchemaNode;
  model: SchemaModel;
  location: JsonSchemaLocation;
  annotationTarget: (location: JsonSchemaLocation) => TRef;
}) {
  const { store } = useAnnotationContext<TRef>();
  useEffect(() => {
    const container = node
      ? element.current?.closest<HTMLElement>('[data-test="schema-row"]')
      : element.current;
    if (!container) return;
    let cleanup: (() => void)[] = [];
    const update = () => {
      cleanup.forEach((dispose) => dispose());
      cleanup = [];
      const parts = partsForRow(container, node, model, location);
      const groups = new Map<string, { location: JsonSchemaLocation; elements: Element[] }>();
      for (const part of parts) {
        const key = JSON.stringify(part.location);
        const group = groups.get(key) ?? { location: part.location, elements: [] };
        group.elements.push(part.element);
        groups.set(key, group);
        part.element.setAttribute('data-json-schema-pointer', part.location.pointer);
        if (part.location.documentUri)
          part.element.setAttribute('data-json-schema-document', part.location.documentUri);
      }
      for (const { location, elements } of groups.values()) {
        const entry = registration(annotationTarget(location), elements);
        if (entry.source) cleanup.push(store.registerText(entry));
      }
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(container, { subtree: true, childList: true, characterData: true });
    return () => {
      observer.disconnect();
      cleanup.forEach((dispose) => dispose());
    };
  }, [element, node, model, location, annotationTarget, store]);
  return null;
}
