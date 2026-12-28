import { expect, test } from 'bun:test';
import { buildNixieRoutesNamespaces } from './build-nixie-routes-namespaces.ts';

test("it serves nixie's namespace alone while no other workload has a tailnet route", () => {
  expect(
    buildNixieRoutesNamespaces({ pepys: false, boxxy: false, stickybeak: false }),
  ).toStrictEqual(['nixie']);
});

test("it adds pepys's namespace to nixie's Traefik while pepys has a tailnet route", () => {
  expect(
    buildNixieRoutesNamespaces({ pepys: true, boxxy: false, stickybeak: false }),
  ).toStrictEqual(['nixie', 'pepys']);
});

test("it adds boxxy's namespace to nixie's Traefik while the boxxy server deploys", () => {
  expect(buildNixieRoutesNamespaces({ pepys: true, boxxy: true, stickybeak: false })).toStrictEqual(
    ['nixie', 'pepys', 'boxxy'],
  );
});

test("it adds stickybeak's namespace to nixie's Traefik while stickybeak deploys", () => {
  expect(buildNixieRoutesNamespaces({ pepys: true, boxxy: true, stickybeak: true })).toStrictEqual([
    'nixie',
    'pepys',
    'boxxy',
    'stickybeak',
  ]);
});
