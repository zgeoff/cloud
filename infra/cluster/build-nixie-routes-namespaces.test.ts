import { expect, test } from 'bun:test';
import { buildNixieRoutesNamespaces } from './build-nixie-routes-namespaces.ts';

test("it leaves pepys's and boxxy's namespaces out of nixie's Traefik while neither has a tailnet route", () => {
  expect(buildNixieRoutesNamespaces({ pepys: false, boxxy: false })).toStrictEqual(['nixie']);
});

test("it adds pepys's namespace to nixie's Traefik while pepys has a tailnet route", () => {
  expect(buildNixieRoutesNamespaces({ pepys: true, boxxy: false })).toStrictEqual([
    'nixie',
    'pepys',
  ]);
});

test("it adds boxxy's namespace to nixie's Traefik while the boxxy server deploys", () => {
  expect(buildNixieRoutesNamespaces({ pepys: true, boxxy: true })).toStrictEqual([
    'nixie',
    'pepys',
    'boxxy',
  ]);
});
