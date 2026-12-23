/**
 * Reading the sanitised fixtures in test/fixtures, and turning a DOM skeleton back into elements so
 * that a selector can be run against the structure YouTube really served.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DomNode } from '../../tools/sanitizer/dom.ts';
import type { FixtureFile } from '../../tools/sanitizer/fixture.ts';

const DIRECTORY = join(import.meta.dirname, '..', 'fixtures');

/** Names of the fixtures in the repository, without `.json`. */
export const fixtureNames = (): string[] =>
  readdirSync(DIRECTORY)
    .filter((file) => file.endsWith('.json'))
    .map((file) => file.slice(0, -'.json'.length))
    .sort();

export function loadFixture(name: string): FixtureFile {
  return JSON.parse(readFileSync(join(DIRECTORY, `${name}.json`), 'utf8')) as FixtureFile;
}

/** The `data` of a page-data, player or navigation fixture. */
export const fixtureData = (name: string): unknown => loadFixture(name).data;

/** Builds the elements of a skeleton fixture in `doc` and returns the root, attached to nothing. */
export function buildSkeleton(node: DomNode, doc: Document): Element {
  const element = doc.createElement(node.tag);
  for (const [name, value] of Object.entries(node.attrs ?? {})) element.setAttribute(name, value);
  for (const child of node.children ?? []) element.append(buildSkeleton(child, doc));
  return element;
}

/** Replaces the document's body with the skeleton of a `dom` fixture and returns its root. */
export function mountSkeleton(name: string, doc: Document): Element {
  const fixture = loadFixture(name);
  if (fixture._fixture.kind !== 'dom') throw new Error(`${name} is not a DOM skeleton`);
  const root = buildSkeleton(fixture.data as DomNode, doc);
  doc.body.replaceChildren(root);
  return root;
}
