// STF: o portal de processos em manutenção não é "processo inexistente" nem erro nosso.
//
// A sentinela de 07/12/2026 (falha 282 do FFD) recebeu `Protocol "http:" not supported.
// Expected "https:"` na consulta `-n "Rcl 88673"`. O erro é do Node, não do STF:
// `portal.stf.jus.br` entrou em manutenção e passou a responder 302 para
// `http://portal.stf.jus.br.s3-website-sa-east-1.amazonaws.com` (bucket de fallback, HTTP
// puro), e `_get` só falava HTTPS. O Kaizen classificava `desconhecido` — a classe que manda
// procurar seletor quebrado — numa queda de portal.
//
// Dois invariantes travados aqui:
//   1. `_get` segue o salto para `http:` (e não vaza o cookie do WAF nele);
//   2. o silêncio do portal NUNCA vira "processo não existe" — a consulta processual tem
//      três estados, e o terceiro é `indisponivel`.
//
// Tudo offline: servidor HTTP local e navigator de mentira.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const STFNavigator = require('../src/STFNavigator');
const STFChecker = require('../src/STFChecker');
const { classificar } = require('../servidor/kaizen/classificar');

const PAGINA_MANUTENCAO = '<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8">'
  + '<title>Portal do STF em manutenção</title></head><body><h1>Manutenção em andamento</h1>'
  + '<h2>Comunicado Indisponibilidade Temporária do Portal do STF</h2>'
  + '<p>O Portal do Supremo Tribunal Federal (STF) passa por manutenção técnica.</p></body></html>';

/** Servidor local que responde o que a rota pedir; guarda os headers que recebeu. */
function servidor(rotas) {
  const recebidos = [];
  const srv = http.createServer((req, res) => {
    recebidos.push({ url: req.url, headers: req.headers });
    const r = rotas[req.url] || { status: 404, corpo: 'nao encontrado' };
    const cabecalhos = r.location ? { location: r.location } : {};
    res.writeHead(r.status, { 'content-type': 'text/html; charset=utf-8', ...cabecalhos });
    res.end(r.corpo || '');
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({
    base: `http://127.0.0.1:${srv.address().port}`,
    recebidos,
    fechar: () => new Promise((r) => srv.close(r)),
  })));
}

test('STF: _get fala HTTP, nao so HTTPS (o 302 do portal em manutencao aponta para http:)', async () => {
  const s = await servidor({
    '/processos/listarProcessos.asp?classe=RCL&numeroProcesso=88673': { status: 302, location: '/manutencao' },
    '/manutencao': { status: 200, corpo: PAGINA_MANUTENCAO },
  });
  try {
    const nav = new STFNavigator({ log: () => {} });
    const r = await nav._get(`${s.base}/processos/listarProcessos.asp?classe=RCL&numeroProcesso=88673`);
    assert.equal(r.status, 200);
    assert.equal(r.url, `${s.base}/manutencao`, 'a URL final tem de ser a do 200, nao a do primeiro salto');
    assert.match(r.body, /Indisponibilidade Tempor/);
  } finally { await s.fechar(); }
});

test('STF: redirecionamento nao leva o cookie do WAF para fora do host da jurisprudencia', async () => {
  const s = await servidor({ '/pdf': { status: 200, corpo: 'ok' } });
  try {
    const nav = new STFNavigator({ log: () => {} });
    nav._cookie = 'aws-waf-token=segredo';
    await nav._get(`${s.base}/pdf`);
    assert.equal(s.recebidos.length, 1);
    assert.equal(s.recebidos[0].headers.cookie, undefined, 'cookie do WAF vazou para outro host em texto claro');
  } finally { await s.fechar(); }
});

test('STF: cadeia infinita de redirecionamento para com erro, nao com pilha estourada', async () => {
  const s = await servidor({ '/laco': { status: 302, location: '/laco' } });
  try {
    const nav = new STFNavigator({ log: () => {} });
    await assert.rejects(nav._get(`${s.base}/laco`), /mais de 5 redirecionamentos/);
  } finally { await s.fechar(); }
});

test('STF: manutencaoDoPortal separa "fora do ar" de "processo inexistente"', () => {
  const fora = STFNavigator.manutencaoDoPortal({
    url: 'http://portal.stf.jus.br.s3-website-sa-east-1.amazonaws.com/',
    body: PAGINA_MANUTENCAO,
  });
  assert.match(fora, /^STF fora do ar: a consulta processual saiu de portal\.stf\.jus\.br/);
  assert.match(fora, /Portal do STF em manutenção/);
  assert.equal(classificar({ erro: fora, rota: 'local' }), 'portal_fora');

  // Processo que não existe: o portal PERMANECE em listarProcessos.asp com a tela de busca
  // vazia (human-codegen/STF/04-consulta-processual/03-processo-inexistente.txt). Isso é uma
  // resposta do tribunal, não uma queda — e não pode virar `portal_fora`.
  assert.equal(STFNavigator.manutencaoDoPortal({
    url: 'https://portal.stf.jus.br/processos/listarProcessos.asp?classe=RE&numeroProcesso=9999999',
    body: '<html><head><title>Consulta Processual</title></head><body><form></form></body></html>',
  }), null);

  // "manutenção" solto numa notícia do portal também não é queda.
  assert.equal(STFNavigator.manutencaoDoPortal({
    url: 'https://portal.stf.jus.br/processos/listarProcessos.asp?classe=RE&numeroProcesso=9999999',
    body: '<html><body>STF decide sobre manutenção de contrato administrativo</body></html>',
  }), null);
});

/** Navigator de mentira: jurisprudência com N documentos e portal em manutenção. */
function navegadorFalso({ hits = [] } = {}) {
  return {
    buscar: async () => ({ total: hits.length, hits }),
    documentoUrl: (id) => `https://jurisprudencia.stf.jus.br/pages/search/${id}/false`,
    _get: async () => ({
      status: 200,
      url: 'http://portal.stf.jus.br.s3-website-sa-east-1.amazonaws.com/',
      body: PAGINA_MANUTENCAO,
    }),
  };
}

test('STF: portal em manutencao com julgado publicado confirma pela jurisprudencia, com ressalva', async () => {
  const checker = new STFChecker({
    navigator: navegadorFalso({ hits: [{ _id: 'sjur559208', processo_codigo_completo: 'Rcl 88673 AgR', ementa_texto: 'x' }] }),
  });
  const r = await checker.consultar('Rcl 88673');
  assert.equal(r.encontrado, true, 'a base de jurisprudência respondeu: o julgado existe');
  assert.equal(r.portalIndisponivel, true);
  assert.equal(r.processoNoPortal.indisponivel, true);
  assert.match(r.ressalva, /autuação no portal não pôde ser conferida/);
  assert.match(r.avisos[0], /^STF fora do ar/);
});

test('STF: portal em manutencao e base sem julgado NAO afirma que o processo nao existe', async () => {
  const checker = new STFChecker({ navigator: navegadorFalso({ hits: [] }) });
  const r = await checker.consultar('RE 9999999');
  assert.equal(r.encontrado, false, 'nada a citar continua sendo nada a citar');
  assert.equal(r.portalIndisponivel, true);
  assert.match(r.ressalva, /não houve como conferir — o portal de processos está em manutenção/);
});

test('STF: numero unico CNJ com portal em manutencao ERRA, nao devolve "nao encontrado"', async () => {
  // A base de jurisprudência não indexa CNJ (ressalva 5 do CLAUDE-STF.md): sem o portal não
  // existe caminho nenhum. "Não deu para verificar" não pode sair como "não existe".
  const checker = new STFChecker({ navigator: navegadorFalso() });
  await assert.rejects(checker.consultarNumeroUnico('0164903-80.2018.8.06.0001'), (e) => {
    assert.match(e.message, /^STF fora do ar/);
    assert.match(e.message, /consulte pelo formato nativo/);
    assert.equal(e.portalIndisponivel, true);
    assert.equal(classificar({ erro: e.message, rota: 'local' }), 'portal_fora');
    return true;
  });
});
