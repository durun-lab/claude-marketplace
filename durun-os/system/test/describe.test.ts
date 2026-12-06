import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeWindows } from '../src/describe.ts';
import type { LayoutDoc } from '../src/types.ts';

const intent = (target?: string) => ({ action: 'view' as const, type: 'x', ...(target ? { target } : {}) });

test('デスクトップと外の窓ごとに、葉の id とアプリと開いているものを並べる', () => {
  const doc: LayoutDoc = {
    version: 2,
    windows: [{ bounds: { x: 0, y: 0, width: 800, height: 600 }, workspace: 'w2' }],
    workspaces: [
      { id: 'w1', name: 'デスクトップ 1', rootId: 'r1' },
      { id: 'w2', name: 'デスクトップ 2', rootId: 'r2' },
    ],
    nodes: {
      r1: { id: 'r1', kind: 'container', layout: 'free', props: { rects: {}, order: ['a'] }, children: ['a'] },
      a: { id: 'a', kind: 'leaf', app: 'notes', intent: intent() },
      r2: { id: 'r2', kind: 'container', layout: 'free', props: { rects: {}, order: [] }, children: [] },
      r3: { id: 'r3', kind: 'container', layout: 'free', props: { rects: {}, order: ['b'] }, children: ['b'] },
      b: { id: 'b', kind: 'leaf', app: 'browser', intent: intent('https://example.com/') },
    },
    outer: [{ id: 'o1', rootId: 'r3', bounds: { x: 0, y: 0, width: 300, height: 200 } }],
  };
  assert.deepEqual(describeWindows(doc), {
    desktops: [
      { id: 'w1', name: 'デスクトップ 1', active: false, leaves: [{ id: 'a', app: 'notes' }] },
      { id: 'w2', name: 'デスクトップ 2', active: true, leaves: [] },
    ],
    outer: [{ id: 'o1', leaves: [{ id: 'b', app: 'browser', target: 'https://example.com/' }] }],
  });
});
