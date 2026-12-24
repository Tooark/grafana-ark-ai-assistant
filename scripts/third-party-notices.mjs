#!/usr/bin/env node
/**
 * Escreve THIRD_PARTY_NOTICES.txt na pasta do plugin compilado: as licenças de
 * tudo que é de terceiros e vai dentro do pacote. As licenças pedem isso.
 *
 * Lê o que foi compilado, e não as listas de dependências: os source maps dizem
 * quais pacotes npm estão nos bundles, e cada binário diz quais módulos Go tem.
 * Falha quando um componente não tem licença, ou tem uma que não está na lista
 * abaixo, para que alguém decida antes de o pacote sair.
 *
 * Uso, depois das builds do frontend e do backend:
 *   node scripts/third-party-notices.mjs [pasta, por padrão dist]
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const DIST = process.argv[2] ?? 'dist';
const OUTPUT = 'THIRD_PARTY_NOTICES.txt';
const LEGAL_FILE = /^(un)?(licen[cs]e|copying|copyright|notice|patents)/i;

/** As licenças aceitas, reconhecidas pelo texto. */
const LICENSES = [
  ['MPL-2.0', /Mozilla Public License,? version 2\.0/i],
  ['Apache-2.0', /Apache License,? Version 2\.0/i],
  ['MIT', /Permission is hereby granted, free of charge, to any person obtaining a copy/i],
  ['BSD', /Redistribution and use in source and binary forms/i],
  ['0BSD or ISC', /Permission to use, copy, modify, and(\/or)? distribute this software for any purpose/i],
];
/** Licenças que obrigariam o plugin inteiro. Vale o título: outras licenças citam estas no meio do texto. */
const REFUSED =
  /^.{0,100}(GNU (LESSER |AFFERO |LIBRARY )?GENERAL PUBLIC LICENSE|Business Source License|Server Side Public License)/i;

/**
 * Arquivos que não são a licença do pacote. @grafana/i18n é Apache-2.0
 * (package.json e LICENSE_APACHE2) e traz também a licença AGPL do repositório
 * do Grafana, que vale para outras partes dele.
 */
const NOT_ITS_LICENSE = { '@grafana/i18n': ['LICENSE'] };

/** Escrito pela configuração do webpack do Grafana durante a build: não é de um pacote. */
const VIRTUAL_MODULE = 'node_modules/grafana-public-path.js';

const run = (command, args, env = {}) =>
  execFileSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } });
const squash = (text) => text.replace(/\s+/g, ' ').trim();

/** Os textos legais que estão numa pasta. */
function legalTexts(dir, except = []) {
  return readdirSync(dir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() && LEGAL_FILE.test(entry.name) && !entry.name.endsWith('.go') && !except.includes(entry.name)
    )
    .map((entry) => readFileSync(path.join(dir, entry.name), 'utf8').replace(/\r\n/g, '\n').trim())
    .filter(Boolean);
}

/** Os pacotes npm que estão nos bundles. */
function npmComponents() {
  const dirs = new Set();
  for (const file of readdirSync(DIST).filter((name) => name.endsWith('.js.map'))) {
    for (const source of JSON.parse(readFileSync(path.join(DIST, file), 'utf8')).sources) {
      const inside = /^webpack:\/\/[^/]+\/(?:\.\.\/)*(node_modules\/.+)$/.exec(source)?.[1];
      if (inside === VIRTUAL_MODULE) {
        continue;
      }
      if (inside) {
        dirs.add(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/.exec(inside)[0]);
      } else if (/^webpack:\/\/[^/]+\/webpack\//.test(source)) {
        dirs.add('node_modules/webpack');
      }
    }
  }
  return [...dirs].map((dir) => {
    const { name, version } = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const texts = legalTexts(dir, NOT_ITS_LICENSE[name]);
    return { name, version, url: `https://www.npmjs.com/package/${name}/v/${version}`, texts };
  });
}

/** As pastas dos pacotes que um módulo pôs no binário, da raiz dele para dentro. */
function foldersOf(root, packages) {
  const folders = new Set([root]);
  for (const start of packages) {
    for (let dir = start; dir.length > root.length; dir = path.dirname(dir)) {
      folders.add(dir);
    }
  }
  return [...folders].sort();
}

/** Os módulos Go que estão nos binários de todas as plataformas, e a biblioteca padrão. */
function goComponents() {
  const modules = new Map();
  let go = '';
  const binaries = readdirSync(DIST).filter((name) => name.startsWith('gpx_'));
  if (!binaries.length) {
    throw new Error(`${DIST} has no backend binary: build the backend first`);
  }
  for (const binary of binaries) {
    const [first, ...lines] = run('go', ['version', '-m', path.join(DIST, binary)]).split('\n');
    go = first.trim().split(' ').at(-1);
    const info = lines.map((line) => line.trim().split('\t'));
    if (info.some(([kind]) => kind === '=>')) {
      throw new Error(`${binary} has a replaced module: add support for it here`);
    }
    // Os pacotes de cada módulo, com a plataforma e as tags com que este binário foi compilado.
    const built = Object.fromEntries(info.filter(([kind]) => kind === 'build').map(([, text]) => text.split('=')));
    const format = '{{with .Module}}{{.Path}}\t{{.Version}}\t{{.Dir}}\t{{$.Dir}}{{end}}';
    const listed = run('go', ['list', '-deps', '-tags', built['-tags'] ?? '', '-f', format, './pkg'], {
      GOOS: built.GOOS,
      GOARCH: built.GOARCH,
      CGO_ENABLED: built.CGO_ENABLED,
    });
    const packages = listed.split('\n').map((line) => line.trim().split('\t'));
    for (const [, name, version] of info.filter(([kind]) => kind === 'dep')) {
      const own = packages.filter(([module, its]) => module === name && its === version);
      if (!own.length) {
        throw new Error(`${binary} has ${name} ${version}, and this source has not: build it again`);
      }
      const entry = modules.get(name) ?? { version, root: own[0][2], packages: new Set() };
      own.forEach(([, , , dir]) => entry.packages.add(dir));
      modules.set(name, entry);
    }
  }
  const components = [...modules].map(([name, { version, root, packages }]) => ({
    name,
    version,
    url: `https://pkg.go.dev/${name}@${version}`,
    texts: foldersOf(root, packages).flatMap((dir) => legalTexts(dir)),
  }));
  const goroot = run('go', ['env', 'GOROOT']).trim();
  return [
    ...components,
    { name: 'Go standard library and runtime', version: go, url: 'https://go.dev', texts: legalTexts(goroot) },
  ];
}

function licenseOf({ name, texts }) {
  const all = squash(texts.join('\n'));
  const found = LICENSES.filter(([, pattern]) => pattern.test(all)).map(([id]) => id);
  if (!found.length || texts.some((text) => REFUSED.test(squash(text)))) {
    throw new Error(`${name}: no license here is on the list of accepted ones. Read it, and then decide`);
  }
  return found.join(', ');
}

const byName = (a, b) => (a.name < b.name ? -1 : 1);
const groups = [
  ['Frontend', npmComponents().sort(byName)],
  ['Backend', goComponents().sort(byName)],
];

const sections = groups.map(([title, components]) => {
  const rows = components.map((c) => `  ${c.name} ${c.version}\n    ${licenseOf(c)} - ${c.url}`);
  return `${title}\n${'-'.repeat(title.length)}\n\n${rows.join('\n')}`;
});

// Muitos componentes têm o mesmo texto. Cada um aparece uma vez, com o nome de quem o usa.
const texts = new Map();
const all = groups.flatMap(([, components]) => components);
for (const { name, texts: own } of all) {
  for (const text of own) {
    const entry = texts.get(squash(text)) ?? { text, names: new Set() };
    entry.names.add(name);
    texts.set(squash(text), entry);
  }
}

const mpl = all.filter((c) => licenseOf(c).includes('MPL-2.0')).map((c) => `  ${c.name} ${c.version}\n    ${c.url}`);
const rule = '='.repeat(80);
const parts = [
  `Third-party software in Ark AI Assistant

This package contains the components listed here. Each keeps its own license.
The license, copyright and notice texts of all of them follow the lists.`,
  ...sections,
];
if (mpl.length) {
  parts.push(`Source code under the Mozilla Public License 2.0
------------------------------------------------

The backend contains these components, unchanged. Their source code is available
at no charge at these addresses:

${mpl.join('\n')}`);
}
for (const { text, names } of texts.values()) {
  parts.push(`${rule}\nThis text belongs to:\n${[...names].map((name) => `  ${name}`).join('\n')}\n${rule}\n\n${text}`);
}
writeFileSync(path.join(DIST, OUTPUT), parts.join('\n\n') + '\n');
console.log(
  `${OUTPUT}: ${groups.map(([title, c]) => `${title} ${c.length}`).join(', ')} components, ${texts.size} texts`
);
