const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const da = require('../src/STJDadosAbertos');
const comp = require('../src/STJComplemento');

let semFts5 = null;
try {
  const { DatabaseSync } = require('node:sqlite');
  new DatabaseSync(':memory:').exec('CREATE VIRTUAL TABLE t USING fts5(x)');
} catch (e) {
  semFts5 = `node:sqlite sem FTS5 neste Node (${process.version}); use >= 22.23`;
}

// 12/02/2026: metadado com acórdão e decisões, zip sem nenhum texto (o padrão de 2026).
function meta(seq, tipo, processo, registro) {
  return { SeqDocumento: seq, dataPublicacao: '2026-02-12', tipoDocumento: tipo, numeroRegistro: registro, processo, NM_MINISTRO: 'MOURA RIBEIRO', recurso: '', teor: 'Negando' };
}
function indice() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jur-stj-comp-'));
  const db = da.abrirIndice(path.join(dir, 'i.sqlite'));
  da.ingerirDia(db, {
    dia: '20260212',
    metadados: [
      meta(357904996, 'ACÓRDÃO', 'AREsp 1826296', '202100189403'),
      meta(357480481, 'DECISÃO', 'REsp 2829272', '202402827210'),
      meta(357480482, 'DECISÃO', 'AREsp 3000001', '202500000011'), // duas no DJEN, uma no metadado: ambígua
      meta(357480483, 'DECISÃO', 'AREsp 3000002', '202500000022'), // não saiu no DJEN
    ],
    textos: [],
    urlMetadados: 'https://exemplo/metadados20260212.json',
    urlTextos: 'https://exemplo/textos20260212.zip',
  });
  return db;
}

// Texto como o pdftotext devolve: rodapé de assinatura no meio do parágrafo, a cada página.
const PDF_TEXTO = [
  'AgInt no AREsp Nº 1826296 - SP (2021/0018940-3)', 'RELATOR', ': MINISTRO MOURA RIBEIRO', '',
  'EMENTA', 'PROCESSUAL CIVIL. EMBARGOS DE DECLARAÇÃO NO AGRAVO. OMISSÃO INEXISTENTE.', '',
  'Documento eletrônico VDA54035403 assinado eletronicamente nos termos do Art.1º §2º inciso III da Lei 11.419/2006',
  'Signatário(a): MOURA RIBEIRO Assinado em: 10/02/2026 18:23:46',
  'Publicação no DJEN/CNJ de 12/02/2026. Código de Controle do Documento: 76076291-74d5',
  '\f1. Embargos rejeitados.',
  // Ementa longa: o dispositivo fica além dos 3.000 primeiros caracteres, e o PDF quebra a frase.
  ...Array.from({ length: 40 }, (_, k) => `${k + 2}. Fundamento da ementa com texto bastante longo para empurrar o dispositivo adiante no PDF.`),
  'ACÓRDÃO',
  'Vistos e relatados estes autos, acordam os', 'Ministros da TERCEIRA TURMA do Superior Tribunal de Justiça, em Sessão Virtual de',
  '03/02/2026 a 09/02/2026, por unanimidade, rejeitar os embargos.',
  'RELATÓRIO', 'Trata-se de embargos.',
].join('\n');

const resp = ({ status = 200, tipo = 'text/html', corpo = '', cookies = [], extra = {} }) => {
  const h = new Headers({ 'content-type': tipo, ...extra });
  return {
    status, ok: status >= 200 && status < 300, headers: { get: (k) => h.get(k), getSetCookie: () => cookies },
    text: async () => String(corpo), json: async () => (typeof corpo === 'string' ? JSON.parse(corpo) : corpo),
    arrayBuffer: async () => { const b = Buffer.isBuffer(corpo) ? corpo : Buffer.from(String(corpo)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); },
  };
};

function stjFalso({ bloqueia = false, limite429 = 0 } = {}) {
  const chamadas = [];
  let recusar = limite429;
  const fn = async (url, init = {}) => {
    chamadas.push({ url, init });
    if (bloqueia) return resp({ status: 403, extra: { 'cf-mitigated': 'challenge' } });
    if (recusar > 0) { recusar--; return resp({ status: 429, extra: { 'retry-after': '7' } }); }
    if (url.includes('/documento/mediado/')) {
      const q = new URL(url).searchParams;
      return resp({ corpo: `<iframe src='https://processo.stj.jus.br/processo/julgamento/eletronico/documento/?documento_tipo=integra&amp;documento_sequencial=${q.get('documento_sequencial')}&amp;registro_numero=${q.get('registro_numero')}&amp;publicacao_data=${q.get('publicacao_data')}'></iframe>`, cookies: ['JSESSIONID=abc; Path=/', 'TS01=x; Path=/'] });
    }
    if (url.includes('/documento/?')) {
      // A sessão de UM documento (cookie + Referer da página dele) serve para o PDF de qualquer outro.
      if (init.headers?.cookie !== 'JSESSIONID=abc; TS01=x' || !/\/documento\/mediado\//.test(init.headers?.referer || '')) return resp({ corpo: '<pre>Chamada inválida.</pre>' });
      return resp({ tipo: 'application/pdf', corpo: Buffer.alloc(5000, 1) });
    }
    throw new Error(`url inesperada ${url}`);
  };
  fn.chamadas = chamadas;
  return fn;
}

test('limparTextoPdf tira o rodapé de assinatura que corta o parágrafo', () => {
  const t = comp.limparTextoPdf(PDF_TEXTO);
  assert.doesNotMatch(t, /Signatário|Código de Controle|assinado eletronicamente/);
  assert.match(da.extrairEmenta(t), /^PROCESSUAL CIVIL\. EMBARGOS DE DECLARAÇÃO NO AGRAVO\. OMISSÃO INEXISTENTE\.\n\n1\. Embargos rejeitados\.\n2\. Fundamento/);
  assert.equal(comp.registroDoTexto('AREsp 2590415/PI (2024/0078434-8) RELATOR'), '202400784348');
});

test('limparTextoPdf junta a palavra composta quebrada no fim da linha, mantendo o hífen', () => {
  // AgInt no AREsp 3220545 (27/11/2026), como o pdftotext -raw devolve.
  const t = comp.limparTextoPdf([
    'EMENTA', 'PROCESSUAL CIVIL E PREVIDENCIÁRIO. AGRAVO INTERNO. AUXÍLIO-', 'ACIDENTE. ALEGAÇÃO DE OFENSA AOS ARTS. 489.',
    'REEXAME DO CONJUNTO FÁTICO-', '',
    'Documento eletrônico VDA1 assinado eletronicamente nos termos do Art.1º §2º inciso III da Lei 11.419/2006',
    'Signatário(a): HERMAN BENJAMIN Assinado em: 24/11/2026', '\fPROBATÓRIO. Súmula 7/STJ (e-', 'STJ, fls. 245-', '247).',
    '-', 'Embargos rejeitados.',
  ].join('\n'));
  assert.match(t, /AGRAVO INTERNO\. AUXÍLIO-ACIDENTE\. ALEGAÇÃO/);
  assert.match(t, /FÁTICO-PROBATÓRIO\. Súmula 7\/STJ \(e-STJ, fls\. 245-247\)\./);
  assert.match(t, /\n-\nEmbargos rejeitados\./, 'travessão sozinho na linha fica como está');
  const { DatabaseSync } = require('node:sqlite');
  if (!semFts5) {
    const db = new DatabaseSync(':memory:');
    db.exec("CREATE VIRTUAL TABLE f USING fts5(t, tokenize = 'unicode61 remove_diacritics 2')");
    db.prepare('INSERT INTO f VALUES (?)').run(t);
    assert.equal(db.prepare(`SELECT count(*) n FROM f WHERE f MATCH '"auxilio acidente"'`).get().n, 1, 'a busca por auxílio-acidente acha');
  }
});

test('acórdão sem texto: PDF do julgamento eletrônico com a sessão da página intermediária', { skip: semFts5 || false }, async () => {
  const db = indice();
  const fetchFn = stjFalso();
  const rel = await comp.complementarAcordaos(db, { fetchFn, extrairTexto: async () => PDF_TEXTO, intervaloMs: 0 });
  assert.equal(rel.candidatos, 1);
  assert.equal(rel.preenchidos, 1);
  assert.match(fetchFn.chamadas[0].url, /documento_sequencial=357904996&registro_numero=202100189403&peticao_numero=-1&publicacao_data=20260212/);
  const r = db.prepare('SELECT * FROM documentos WHERE seq = 357904996').get();
  assert.equal(r.tem_texto, 1);
  assert.equal(r.fonte_texto, 'julgamento-eletronico');
  assert.equal(r.orgao, 'TERCEIRA TURMA');
  assert.equal(r.data_julgamento, '2026-02-09');
  assert.match(r.url_textos, /processo\.stj\.jus\.br\/processo\/julgamento\/eletronico\/documento\/mediado\//);
  const achado = da.buscar(db, 'omissão inexistente', {});
  const doc = achado.find((j) => j.seqDocumento === 357904996);
  assert.ok(doc, 'texto complementado entra na busca');
  assert.equal(doc.fonteTexto, 'julgamento-eletronico');
  assert.equal(doc.temInteiroTeor, true);
  assert.deepEqual(da.estatisticas(db).textoComplementado, { 'julgamento-eletronico': 1 });

  // O dia é refeito na sincronização diária (zip ainda vazio): o texto, a fonte e o link ficam.
  da.ingerirDia(db, { dia: '20260212', metadados: [meta(357904996, 'ACÓRDÃO', 'AREsp 1826296', '202100189403')], textos: [], urlTextos: 'https://exemplo/z.zip' });
  const depois = db.prepare('SELECT tem_texto, fonte_texto, url_textos, orgao FROM documentos WHERE seq = 357904996').get();
  assert.equal(depois.tem_texto, 1);
  assert.equal(depois.fonte_texto, 'julgamento-eletronico');
  assert.equal(depois.url_textos, r.url_textos);
  assert.equal(depois.orgao, 'TERCEIRA TURMA');
});

test('acórdão: uma sessão para todos (1 pedido por acórdão), ritmo do limite e 429 respeita o Retry-After', { skip: semFts5 || false }, async () => {
  const db = indice();
  for (let s = 1; s <= 3; s++) da.ingerirDia(db, { dia: '20260213', metadados: [{ ...meta(500 + s, 'ACÓRDÃO', `REsp ${s}`, `20250000${s}`), dataPublicacao: '2026-02-13' }], textos: [] });
  const fetchFn = stjFalso({ limite429: 1 });
  const esperas = [];
  const rel = await comp.complementarAcordaos(db, { fetchFn, dormirFn: async (ms) => { esperas.push(ms); }, extrairTexto: async () => PDF_TEXTO, intervaloMs: 4300 });
  assert.equal(rel.preenchidos, 4);
  // 429 na primeira página + página + 4 PDFs: a sessão do primeiro serve para os outros três.
  assert.equal(fetchFn.chamadas.length, 1 + 1 + 4);
  assert.equal(fetchFn.chamadas.filter((c) => c.url.includes('/mediado/')).length, 2, 'só a página do primeiro acórdão (repetida depois do 429)');
  assert.ok(esperas.includes(8000), 'Retry-After 7 s + 1 s de folga');
  assert.ok(esperas.filter((ms) => ms > 4000 && ms <= 4300).length >= 3, 'um pedido a cada ~4,3 s');
});

test('reabrirAcordaosPdf devolve à fila só os acórdãos do PDF, e tira o texto da busca', { skip: semFts5 || false }, async () => {
  const db = indice();
  await comp.complementarAcordaos(db, { fetchFn: stjFalso(), extrairTexto: async () => PDF_TEXTO, intervaloMs: 0 });
  comp.gravarTexto(db, 357480481, { texto: 'REsp 2829272/SP (2024/0282721-0)\nDECISÃO\nTexto do DJEN.', fonte: 'djen', url: null });
  assert.deepEqual(comp.reabrirAcordaosPdf(db), { reabertos: 1, jaFeito: false });
  const r = db.prepare('SELECT tem_texto, texto, fonte_texto, orgao FROM documentos WHERE seq = 357904996').get();
  assert.deepEqual({ ...r }, { tem_texto: 0, texto: null, fonte_texto: null, orgao: 'TERCEIRA TURMA' });
  assert.equal(da.buscar(db, 'omissão inexistente', {}).filter((x) => x.seqDocumento === 357904996 && x.temInteiroTeor).length, 0);
  assert.equal(db.prepare('SELECT fonte_texto FROM documentos WHERE seq = 357480481').get().fonte_texto, 'djen', 'decisão do DJEN fica');
});

test('reabrirAcordaosPdf é de uma vez por índice: repetir o comando não apaga o que já foi refeito', { skip: semFts5 || false }, async () => {
  const db = indice();
  await comp.complementarAcordaos(db, { fetchFn: stjFalso(), extrairTexto: async () => PDF_TEXTO, intervaloMs: 0 });
  assert.equal(comp.reabrirAcordaosPdf(db).reabertos, 1);
  // A rodada retomada baixa de novo (agora com -raw)...
  await comp.complementarAcordaos(db, { fetchFn: stjFalso(), extrairTexto: async () => PDF_TEXTO, intervaloMs: 0 });
  assert.equal(db.prepare('SELECT tem_texto FROM documentos WHERE seq = 357904996').get().tem_texto, 1);
  // ...e o operador repete o comando com a flag: nada volta para a fila.
  assert.deepEqual(comp.reabrirAcordaosPdf(db), { reabertos: 0, jaFeito: true });
  const r = db.prepare('SELECT tem_texto, fonte_texto FROM documentos WHERE seq = 357904996').get();
  assert.deepEqual({ ...r }, { tem_texto: 1, fonte_texto: 'julgamento-eletronico' });
});

test('--complementar-refazer-pdf com outra rodada em andamento não apaga nada e sai com erro', { skip: semFts5 || false }, async () => {
  const cli = require('../src/STJDadosAbertosCLI');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jur-stj-refazer-'));
  const arq = path.join(dir, 'i.sqlite');
  let db = da.abrirIndice(arq);
  da.ingerirDia(db, { dia: '20260212', metadados: [meta(357904996, 'ACÓRDÃO', 'AREsp 1826296', '202100189403')], textos: [] });
  await comp.complementarAcordaos(db, { fetchFn: stjFalso(), extrairTexto: async () => PDF_TEXTO, intervaloMs: 0 });
  db.close();
  fs.writeFileSync(`${arq}.complemento.lock`, String(process.ppid)); // outra rodada viva
  const saidas = [];
  const escrever = process.stdout.write;
  process.stdout.write = (t) => { saidas.push(String(t)); return true; };
  let cod;
  try {
    cod = await cli.executar({ complementar: true, complementarRefazerPdf: true, indice: arq }, { log: () => {}, jsonMode: true });
  } finally { process.stdout.write = escrever; }
  assert.equal(cod, 1);
  assert.equal(JSON.parse(saidas.join('')).success, false);
  db = da.abrirIndice(arq);
  assert.equal(db.prepare('SELECT tem_texto FROM documentos WHERE seq = 357904996').get().tem_texto, 1, 'o texto ficou');
  db.close();
});

test('acórdão: STJ recusando (403/desafio) interrompe a rodada em vez de insistir', { skip: semFts5 || false }, async () => {
  const db = indice();
  for (let s = 1; s <= 8; s++) da.ingerirDia(db, { dia: '20260213', metadados: [{ ...meta(400 + s, 'ACÓRDÃO', `REsp ${s}`, `20250000${s}`), dataPublicacao: '2026-02-13' }], textos: [] });
  const fetchFn = stjFalso({ bloqueia: true });
  const rel = await comp.complementarAcordaos(db, { fetchFn, extrairTexto: async () => PDF_TEXTO, intervaloMs: 0, maxBloqueios: 3 });
  assert.equal(rel.tentados, 3);
  assert.equal(rel.preenchidos, 0);
  assert.match(rel.interrompido, /recusou 3 pedidos seguidos/);
});

test('acórdão: sem pdftotext a rodada para com o motivo', { skip: semFts5 || false }, async () => {
  const db = indice();
  const semBinario = async () => { const e = new Error('pdftotext não está instalado (pacote poppler-utils)'); e.code = 'SEM_PDFTOTEXT'; throw e; };
  const rel = await comp.complementarAcordaos(db, { fetchFn: stjFalso(), extrairTexto: semBinario, intervaloMs: 0 });
  assert.match(rel.interrompido, /poppler-utils/);
});

// DJEN: comunicação em HTML, como a API do CNJ devolve.
const djenItem = (id, tipo, cabecalho, corpo) => ({
  id, tipoDocumento: tipo, link: `https://processo.stj.jus.br/processo/dj/documento/?seq_documento=${id}`,
  texto: `<html><body><table style='width: 100%'><tr><td colspan="3"><b>${cabecalho}</b></td></tr><tr><td><b>RELATOR</b></td><td><b>:</b></td><td><b>MINISTRO MOURA RIBEIRO</b></td></tr></table><p>\n ${corpo} \n</p></body></html>`,
});

test('decisão sem texto: DJEN do dia útil anterior, casado pelo registro; ambígua e ausente ficam sem texto', { skip: semFts5 || false }, async () => {
  const db = indice();
  const pedidos = [];
  const fetchFn = async (url) => {
    const q = new URL(url).searchParams;
    pedidos.push(`${q.get('dataDisponibilizacaoInicio')}#${q.get('pagina')}`);
    // 12/02 é quinta: a publicação do dia 12 foi disponibilizada no dia 11.
    if (q.get('dataDisponibilizacaoInicio') !== '2026-02-11' || q.get('pagina') !== '1') return resp({ tipo: 'application/json', corpo: { items: [] } });
    return resp({ tipo: 'application/json', corpo: { items: [
      djenItem(1, 'DESPACHO / DECISÃO', 'REsp 2829272/SP (2024/0282721-0)', 'DECISÃO \n Trata-se de recurso especial sobre auxílio-acidente. \n Publique-se.'),
      djenItem(2, 'DESPACHO / DECISÃO', 'REsp 2829272/SP (2024/0282721-0)', 'DESPACHO \n Vista ao Ministério Público.'),
      djenItem(3, 'DESPACHO / DECISÃO', 'AREsp 3000001/SP (2025/0000001-1)', 'DECISÃO \n Primeira.'),
      djenItem(4, 'DESPACHO / DECISÃO', 'AREsp 3000001/SP (2025/0000001-1)', 'DECISÃO \n Segunda.'),
      djenItem(5, 'EMENTA / ACORDÃO', 'AREsp 1826296/SP (2021/0018940-3)', 'ACÓRDÃO \n Vistos.'),
    ] } });
  };
  const rel = await comp.complementarDecisoes(db, { fetchFn, pausaMs: 0 });
  assert.equal(rel.candidatos, 3);
  assert.equal(rel.preenchidos, 1);
  assert.equal(rel.ambiguos, 1);
  assert.equal(rel.semPublicacao, 1);
  const r = db.prepare('SELECT tem_texto, fonte_texto, url_textos, texto FROM documentos WHERE seq = 357480481').get();
  assert.equal(r.fonte_texto, 'djen');
  assert.match(r.texto, /^REsp 2829272\/SP \(2024\/0282721-0\)/);
  assert.match(r.texto, /\nDECISÃO\nTrata-se de recurso especial sobre auxílio-acidente\./);
  assert.equal(r.url_textos, 'https://processo.stj.jus.br/processo/dj/documento/?seq_documento=1');
  assert.equal(db.prepare('SELECT tem_texto FROM documentos WHERE seq = 357904996').get().tem_texto, 0, 'acórdão não vem do DJEN (lá só tem o dispositivo)');
  // Para no primeiro dia do DJEN que casa: a ambígua e a ausente não fazem recuar mais.
  assert.deepEqual(pedidos, ['2026-02-11#1']);
});

test('decisão: recua o DJEN até o dia que casa (09/12/2026 veio de 04/12: 07/12 vazio, 08/12 feriado)', { skip: semFts5 || false }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jur-stj-comp-'));
  const db = da.abrirIndice(path.join(dir, 'i.sqlite'));
  da.ingerirDia(db, { dia: '20261209', metadados: [{ ...meta(9001, 'DECISÃO', 'REsp 2829272', '202402827210'), dataPublicacao: '2026-12-09' }], textos: [] });
  const pedidos = [];
  const fetchFn = async (url) => {
    const dia = new URL(url).searchParams.get('dataDisponibilizacaoInicio');
    pedidos.push(dia);
    const items = dia === '2026-12-04' ? [djenItem(7, 'DESPACHO / DECISÃO', 'REsp 2829272/SP (2024/0282721-0)', 'DECISÃO \n Nego provimento.')] : [];
    return resp({ tipo: 'application/json', corpo: { items } });
  };
  const rel = await comp.complementarDecisoes(db, { fetchFn, pausaMs: 0 });
  assert.equal(rel.preenchidos, 1);
  assert.deepEqual(pedidos, ['2026-12-08', '2026-12-07', '2026-12-06', '2026-12-05', '2026-12-04']);
});

test('trava: uma rodada de complemento por índice; pid morto não trava', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jur-stj-trava-'));
  const arq = path.join(dir, 'i.sqlite');
  const a = comp.adquirirTrava(arq);
  assert.equal(a.ok, true);
  fs.writeFileSync(`${arq}.complemento.lock`, String(process.ppid)); // outro processo vivo
  const b = comp.adquirirTrava(arq);
  assert.deepEqual({ ok: b.ok, pid: b.pid }, { ok: false, pid: process.ppid });
  fs.writeFileSync(`${arq}.complemento.lock`, '999999999'); // pid que não existe
  const c = comp.adquirirTrava(arq);
  assert.equal(c.ok, true);
  c.soltar();
  assert.equal(fs.existsSync(`${arq}.complemento.lock`), false);
});

test('candidatos usam o índice parcial dos documentos sem texto (sem varrer a tabela)', { skip: semFts5 || false }, () => {
  const db = indice();
  const plano = db.prepare(`EXPLAIN QUERY PLAN SELECT seq FROM documentos INDEXED BY ix_doc_sem_texto
    WHERE tem_texto = 0 AND tipo = 'ACÓRDÃO' AND data_publicacao >= '2026-01-01' AND data_publicacao <= '9999-12-31'`).all().map((r) => r.detail).join(' | ');
  assert.match(plano, /ix_doc_sem_texto/);
});
