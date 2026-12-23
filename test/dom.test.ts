import { describe, expect, it } from 'vitest';
import { sanitizeDom, UNKNOWN_TAG, type DomNode } from '../tools/sanitizer/dom.ts';
import { createContext } from '../tools/sanitizer/sanitize.ts';
import { CANARY, PLANTED, rawId } from './helpers/raw-samples.ts';

const rawTile = (n: number): unknown => ({
  tag: 'ytd-rich-item-renderer',
  attrs: {
    class: `style-scope ytd-rich-shelf-renderer ${CANARY}-class`,
    'items-per-row': '5',
    'is-slim-media': '',
  },
  children: [
    {
      tag: 'ytm-shorts-lockup-view-model-v2',
      children: [
        {
          tag: 'ytm-shorts-lockup-view-model',
          children: [
            {
              tag: 'a',
              attrs: {
                class: 'shortsLockupViewModelHostEndpoint reel-item-endpoint',
                href: `/shorts/${rawId(n)}`,
                title: `${CANARY} title ${n}`,
                'aria-label': `${CANARY} title ${n}, 2.6 million views - play Short`,
                style: `background-image: url(${PLANTED.avatarUrl})`,
              },
              children: [
                {
                  tag: 'img',
                  attrs: { src: `https://i.ytimg.com/vi/${rawId(n)}/oar2.jpg`, alt: `${CANARY} alt` },
                },
              ],
            },
          ],
        },
      ],
    },
  ],
});

const rawShelf = {
  tag: 'ytd-rich-section-renderer',
  attrs: { class: 'style-scope ytd-rich-grid-renderer' },
  children: [
    {
      tag: 'div',
      attrs: { id: 'content', class: 'style-scope ytd-rich-section-renderer' },
      children: [
        {
          tag: 'ytd-rich-shelf-renderer',
          attrs: { 'is-shorts': '', 'elements-per-row': '5', id: `${CANARY}-id` },
          children: [
            { tag: 'yt-some-future-wrapper', attrs: { id: 'contents' }, children: [rawTile(1), rawTile(2)] },
          ],
        },
      ],
    },
  ],
};

describe('sanitizeDom', () => {
  const out = sanitizeDom(rawShelf, createContext()) as DomNode;
  const text = JSON.stringify(out);

  it('keeps element names, listed ids, classes and flags, and nothing readable', () => {
    expect(text).not.toContain(CANARY);
    expect(text).not.toContain('RAW-vid_');
    expect(text).not.toMatch(/title|aria-label|style|src|alt|items-per-row/);
    expect(out.tag).toBe('ytd-rich-section-renderer');
    expect(out.attrs).toBeUndefined(); // "style-scope ..." is not on the class list
    expect(out.children?.[0]).toMatchObject({ tag: 'div', attrs: { id: 'content' } });
    expect(out.children?.[0]?.children?.[0]).toMatchObject({
      tag: 'ytd-rich-shelf-renderer',
      attrs: { 'is-shorts': '' },
    });
  });

  it('keeps the depth of an element it does not know, under a neutral name', () => {
    const wrapper = out.children?.[0]?.children?.[0]?.children?.[0];
    expect(wrapper).toMatchObject({ tag: UNKNOWN_TAG, attrs: { id: 'contents' } });
    expect(wrapper?.children).toHaveLength(2);
  });

  it('rewrites Shorts links with synthetic ids and drops unknown children such as images', () => {
    const anchors = [...text.matchAll(/"href":"([^"]+)"/g)].map((match) => match[1]);
    expect(anchors).toEqual(['/shorts/CW-syn_001x', '/shorts/CW-syn_002x']);
    expect(text).toContain('"class":"shortsLockupViewModelHostEndpoint reel-item-endpoint"');
    expect(text).toContain(`"tag":"${UNKNOWN_TAG}"`); // the <img>, kept as a nameless leaf
  });

  it('is a fixed point', () => {
    expect(sanitizeDom(out, createContext())).toEqual(out);
  });

  it('rejects anything that is not a node', () => {
    expect(sanitizeDom('text', createContext())).toBeUndefined();
    expect(sanitizeDom({ attrs: {} }, createContext())).toBeUndefined();
    expect(sanitizeDom({ tag: 'div', children: ['text', 5, null] }, createContext())).toEqual({ tag: 'div' });
  });
});
