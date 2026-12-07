#!/usr/bin/env node
'use strict';
// Experimento: cliente mínimo da API Pandex (https://docs.pandex.io) para comparar
// com o nosso crawler. A chave vem de PANDEX_API_KEY (jur/.env, fora do git).
//
//   node experimentos/pandex/pandex.js usage
//   node experimentos/pandex/pandex.js sources
//   node experimentos/pandex/pandex.js search "auxílio-acidente lesão mínima" --source br.stj --limit 20
//   node experimentos/pandex/pandex.js compare "auxílio-acidente lesão mínima" --nosso resultados/results-stj.json --source br.stj

const fs = require('fs');
const path = require('path');

const BASE = 'https://api.pandex.io/v1';

function carregarChave() {
  if (process.env.PANDEX_API_KEY) return process.env.PANDEX_API_KEY;
  const env = path.join(__dirname, '..', '..', '.env');
  if (fs.existsSync(env)) {
    const linha = fs.readFileSync(env, 'utf8').split('\n').find((l) => l.startsWith('PANDEX_API_KEY='));
    if (linha) return linha.slice('PANDEX_API_KEY='.length).trim();
  }
  throw new Error('PANDEX_API_KEY ausente (defina no ambiente ou em jur/.env)');
}

async function chamar(metodo, rota, corpo) {
  const res = await fetch(BASE + rota, {
    method: metodo,
    headers: { Authorization: `Bearer ${carregarChave()}`, 'content-type': 'application/json' },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  const resto = res.headers.get('x-ratelimit-remaining-day');
  if (resto !== null) process.stderr.write(`[pandex] chamadas restantes hoje: ${resto}\n`);
  const texto = await res.text();
  if (!res.ok) throw new Error(`Pandex ${res.status}: ${texto.slice(0, 300)}`);
  return JSON.parse(texto);
}

function args(argv) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) opt[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') || argv[i + 1] === undefined ? true : argv[++i];
    else pos.push(argv[i]);
  }
  return { pos, opt };
}

async function buscar(query, opt) {
  const corpo = {
    query,
    jurisdiction: opt.jurisdiction || 'br',
    kind: opt.kind || 'decision',
    limit: Number(opt.limit || 20),
  };
  for (const k of ['source', 'court', 'doc_type', 'date_from', 'date_to', 'mode', 'sort', 'offset']) {
    if (opt[k] !== undefined) corpo[k] = k === 'offset' ? Number(opt[k]) : opt[k];
  }
  return chamar('POST', '/search', corpo);
}

// "AREsp 3330741, DECISÃO" | "REsp 1.332.999/SP" -> "ARESP 3330741"
function chaveProcesso(texto) {
  const m = String(texto || '').match(/([A-Za-z]{2,10})\s*n?º?\s*([\d.]{3,})/);
  return m ? `${m[1].toUpperCase()} ${m[2].replace(/\./g, '')}` : null;
}

function comparar(pandex, nosso) {
  const lista = Array.isArray(nosso) ? nosso : nosso.results || nosso.resultados || [];
  const dele = new Map();
  for (const h of pandex.hits) {
    const k = chaveProcesso(h.title);
    if (k && !dele.has(k)) dele.set(k, h);
  }
  const meu = new Map();
  for (const r of lista) {
    const k = chaveProcesso(r.processo || r.numero || r.titulo);
    if (k && !meu.has(k)) meu.set(k, r);
  }
  const ambos = [...dele.keys()].filter((k) => meu.has(k));
  return {
    pandex: { hits: pandex.hits.length, processos: dele.size, total: pandex.total, ms: pandex.ms },
    nosso: { resultados: lista.length, processos: meu.size },
    ambos,
    soPandex: [...dele.keys()].filter((k) => !meu.has(k)),
    soNosso: [...meu.keys()].filter((k) => !dele.has(k)),
  };
}

async function main() {
  const { pos, opt } = args(process.argv.slice(2));
  const [cmd, query] = pos;
  let saida;
  if (cmd === 'usage') saida = await chamar('GET', '/usage');
  else if (cmd === 'sources') saida = await chamar('GET', `/sources?jurisdiction=${opt.jurisdiction || 'br'}`);
  else if (cmd === 'search' && query) saida = await buscar(query, opt);
  else if (cmd === 'compare' && query && opt.nosso) {
    const nosso = JSON.parse(fs.readFileSync(opt.nosso, 'utf8'));
    saida = comparar(await buscar(query, opt), nosso);
  } else {
    console.error('uso: pandex.js usage | sources | search "<query>" [--source br.stj] [--limit N] | compare "<query>" --nosso <results.json>');
    process.exit(2);
  }
  if (opt.out) fs.writeFileSync(opt.out, JSON.stringify(saida, null, 2));
  console.log(JSON.stringify(saida, null, 2));
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
module.exports = { chaveProcesso, comparar };
