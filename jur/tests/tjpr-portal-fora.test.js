// TJPR: HTTP 5xx do servidor do tribunal tem de dizer que é DELE, e tem de ser repetido.
//
// A sentinela pegou a falha 67 do FFD seis vezes entre 29/10 e 11/12/2026, sempre
// `TJPR respondeu HTTP 503`: busca com filtro de data, busca sem filtro e consulta por
// número. Em 12/12/2026, às 11h, os três pedidos voltaram em HTTP 200 — o 503 é passageiro.
//
// Eram duas coisas quebradas, e nenhuma era seletor:
//   1. um único 503 derrubava a busca inteira, sem nenhuma retentativa;
//   2. `TJPR respondeu HTTP 503` não casa padrão nenhum de `classificar.js` e caía em
//      `desconhecido` — a ÚNICA classe fora de `RETENTAR` na sentinela. Queda de minuto do
//      tribunal entrava no painel como defeito do crawler.
//
// Tudo offline: `_fetch` trocado por uma sequência de respostas, como o teste do TCE-BA faz
// com `_getJson`.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const TJPRNavigator = require('../src/TJPRNavigator');
const { classificar } = require('../servidor/kaizen/classificar');

// Página de manutenção do Struts do TJPR, como um balanceador devolve: HTML, não texto.
const HTML_503 = '<html><head><title>Erro</title><style>body{color:red}</style></head>'
  + '<body><h1>Servi&ccedil;o temporariamente indispon&iacute;vel</h1>'
  + '<p>O sistema est&aacute; em manuten&ccedil;&atilde;o. Tente novamente em alguns minutos.</p></body></html>';

const HTML_OK = '<html><body>1 registro(s) encontrado(s)</body></html>';

/** Sequência de respostas no formato que `_fetch` devolve (a última repete). */
const respostas = (...lista) => {
  const chamadas = [];
  return {
    chamadas,
    fn: async (url) => {
      chamadas.push(url);
      const [status, corpo] = lista[Math.min(chamadas.length - 1, lista.length - 1)];
      return {
        ok: status >= 200 && status < 300,
        status,
        text: async () => corpo,
        arrayBuffer: async () => Buffer.from(corpo, 'latin1'),
      };
    },
  };
};

const navegador = (extra = {}) => new TJPRNavigator({ log: () => {}, retryDelayMs: 1, ...extra });

test('TJPR: HTTP 503 passageiro e repetido e a busca segue', async () => {
  const nav = navegador();
  nav.cookie = 'JSESSIONID=x';                       // pula o `iniciar`
  const r = respostas([503, HTML_503], [200, HTML_OK]);
  nav._fetch = r.fn;
  const out = await nav.buscar({ query: 'dano moral' });
  assert.equal(out.totais.geral, 1);
  assert.equal(r.chamadas.length, 2);
  assert.equal(r.chamadas[0], r.chamadas[1], 'repete o MESMO pedido');
});

test('TJPR: HTTP 503 persistente vira "TJPR fora do ar", com a rota e o texto do servidor', async () => {
  const nav = navegador({ retries5xx: 2 });
  nav.cookie = 'JSESSIONID=x';
  const r = respostas([503, HTML_503]);
  nav._fetch = r.fn;
  await assert.rejects(
    nav.buscar({ query: 'dano moral' }),
    (err) => {
      assert.match(err.message, /^TJPR fora do ar: pesquisa\.do\?actionType=pesquisar respondeu HTTP 503 em 3 tentativas/);
      assert.match(err.message, /erro do servidor do tribunal, não do nosso pedido/);
      // o corpo entra como TEXTO legível, com as entidades resolvidas — não como HTML cru
      assert.match(err.message, /Serviço temporariamente indisponível/);
      assert.ok(!/<html|<style|body\{/.test(err.message), 'sem HTML nem CSS na mensagem');
      assert.equal(err.statusCode, 503);
      return true;
    },
  );
  assert.equal(r.chamadas.length, 3);
});

test('TJPR: 5xx persistente é classificado portal_fora, e o texto antigo caía em desconhecido', () => {
  const nav = navegador({ retries5xx: 0 });
  nav.cookie = 'JSESSIONID=x';
  nav._fetch = respostas([503, HTML_503]).fn;
  return nav.buscar({ query: 'x' }).then(
    () => assert.fail('devia rejeitar'),
    (err) => {
      assert.equal(classificar({ erro: err.message }), 'portal_fora');
      // a regressão que este conserto fecha: a mensagem de antes não era retentada
      assert.equal(classificar({ erro: 'TJPR respondeu HTTP 503' }), 'desconhecido');
    },
  );
});

test('TJPR: 4xx não é repetido nem chamado de fora do ar — é contrato nosso', async () => {
  const nav = navegador();
  nav.cookie = 'JSESSIONID=x';
  const r = respostas([400, 'campo inválido']);
  nav._fetch = r.fn;
  await assert.rejects(nav.buscar({ query: 'x' }),
    /^Error: TJPR respondeu HTTP 400 em pesquisa\.do\?actionType=pesquisar$/);
  assert.equal(r.chamadas.length, 1, 'uma tentativa só');
  assert.notEqual(classificar({ erro: 'TJPR respondeu HTTP 400 em pesquisa.do?actionType=pesquisar' }), 'portal_fora');
});

test('TJPR: o `iniciar` também confere o status — sem JSESSIONID a busca falharia por tabela', async () => {
  const nav = navegador({ retries5xx: 1 });
  const r = respostas([503, HTML_503]);
  nav._fetch = r.fn;
  await assert.rejects(nav.iniciar(),
    /^Error: TJPR fora do ar: pesquisa\.do\?actionType=iniciar respondeu HTTP 503 em 2 tentativas/);
  assert.equal(r.chamadas.length, 2);
});

test('TJPR: o inteiro teor (documento) também nomeia a queda em vez de sair como HTTP cru', async () => {
  const nav = navegador({ retries5xx: 0 });
  nav.cookie = 'JSESSIONID=x';
  nav._fetch = respostas([503, HTML_503]).fn;
  await assert.rejects(nav.documento('4100000039351911'),
    /^Error: TJPR fora do ar: documento 4100000039351911 respondeu HTTP 503 em 1 tentativa /);
});

test('TJPR: documento inexistente (404) continua erro nosso, não queda do tribunal', async () => {
  const nav = navegador();
  nav.cookie = 'JSESSIONID=x';
  const r = respostas([404, 'não encontrado']);
  nav._fetch = r.fn;
  await assert.rejects(nav.documento('999'), /^Error: TJPR respondeu HTTP 404 em documento 999$/);
  assert.equal(r.chamadas.length, 1);
});

test('TJPR: a espera entre retentativas cresce, e o 200 depois do 5xx não espera de novo', async () => {
  const nav = navegador({ retries5xx: 2, retryDelayMs: 30 });
  nav.cookie = 'JSESSIONID=x';
  nav._fetch = respostas([500, HTML_503], [503, HTML_503], [200, HTML_OK]).fn;
  const t0 = Date.now();
  const out = await nav.buscar({ query: 'x' });
  const gasto = Date.now() - t0;
  assert.equal(out.totais.geral, 1);
  assert.ok(gasto >= 90, `esperou 30ms + 60ms (gastou ${gasto}ms)`);
});
