// O pool de backends do TRF4 é defeituoso do lado deles desde 26/07/2026 (ver o bloco em
// `src/TRF4Crawler.js`): mesmo IP, backends diferentes, uns respondendo 503 ou pendurando.
// Nada disso é conserto de crawler — mas até 04/12/2026 a mensagem não dizia "fora do ar",
// então a sentinela classificava como `timeout`/`desconhecido` e abria card de conserto.
//
// Estes testes travam as duas pontas, SEM REDE: a redação da mensagem e a classe que ela
// produz em `servidor/kaizen/classificar.js`. São as mensagens REAIS das ocorrências 264/265.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const TRF4Crawler = require('../src/TRF4Crawler');
const { classificar } = require('../servidor/kaizen/classificar');

const prefixo = (m) => TRF4Crawler.prefixoIndisponivel(m);

test('os modos provados como do servidor deles viram "fora do ar"', () => {
  const doServidorDeles = [
    // As duas que a sentinela de 03/12/2026 reportou:
    'page.goto: Timeout 18000ms exceeded.',
    'page.goto: net::ERR_TIMED_OUT at https://eproc-jur.trf4.jus.br/eproc2trf4/externo_controlador.php',
    // E as medidas em 26/07/2026:
    'HTTP 503 do host do TRF4',
    'HTTP 500 do host do TRF4',
    'page.goto: net::ERR_CERT_DATE_INVALID',
  ];
  for (const m of doServidorDeles) {
    assert.equal(prefixo(m), 'TRF4 fora do ar', `"${m}" é não-resposta/5xx deles`);
  }
});

test('o que NÃO está provado como deles continua alto e visível', () => {
  // DNS que sai do ar pode ser host APOSENTADO — "o site mudou", não "o site caiu".
  // Chamar isso de "fora do ar" esconderia uma migração como a do TRF2.
  for (const m of ['page.goto: net::ERR_NAME_NOT_RESOLVED', 'motivo desconhecido', 'HTTP 404 do host do TRF4']) {
    assert.equal(prefixo(m), 'TRF4 indisponível', `"${m}" não pode ser dado como fora do ar`);
  }
  // Bloqueio de IP tem classe própria e `classificar` a checa ANTES de portal_fora:
  // o prefixo não pode competir com ela.
  for (const m of ['page.goto: net::ERR_CONNECTION_RESET', 'page.goto: net::ERR_CONNECTION_REFUSED']) {
    assert.equal(prefixo(m), 'TRF4 indisponível', `"${m}" é assinatura de bloqueio, não de queda`);
  }
});

test('as falhas 264 e 265 da sentinela passam a classificar como portal_fora', () => {
  // Mensagem montada como o Crawler monta, com o texto real das duas ocorrências.
  const comoOCrawlerMonta = (msg) =>
    `${prefixo(msg)} após 3 tentativas: ${msg}. ` +
    'O pool de backends do TRF4 responde 503 de forma intermitente — tente de novo em alguns minutos.';

  const falha265 = comoOCrawlerMonta('page.goto: Timeout 18000ms exceeded.');
  const falha264 = comoOCrawlerMonta(
    'page.goto: net::ERR_TIMED_OUT at https://eproc-jur.trf4.jus.br/eproc2trf4/externo_controlador.php');

  assert.equal(classificar({ erro: falha265, rota: 'local' }), 'portal_fora');
  // 🔴 A pior das duas: `ERR_TIMED_OUT` não contém a palavra "timeout", então caía em
  // `desconhecido` — a única classe que a sentinela não retenta.
  assert.equal(classificar({ erro: falha264, rota: 'local' }), 'portal_fora');
});

test('a sentinela retenta e o disjuntor cobre a classe nova', () => {
  // Se `portal_fora` saísse de RETENTAR, este conserto viraria uma REGRESSÃO: uma queda de
  // um minuto passaria a falhar de primeira. O teste amarra as duas pontas.
  const fonte = require('node:fs').readFileSync(
    require.resolve('../servidor/kaizen/sentinela.js'), 'utf8');
  const linha = /const RETENTAR = new Set\(\[([^\]]+)\]\)/.exec(fonte);
  assert.ok(linha, 'RETENTAR tem de existir em servidor/kaizen/sentinela.js');
  assert.match(linha[1], /'portal_fora'/, 'portal_fora tem de continuar sendo retentado');
});

test('a mensagem continua dizendo DE QUEM é o defeito e o que não fazer', () => {
  // A ressalva é o entregável: quem lê o card tem de saber que não há conserto nosso.
  const msgCert = `${prefixo('net::ERR_CERT_DATE_INVALID')} após 3 tentativas`;
  assert.match(msgCert, /fora do ar/);
  // E o texto do certificado expirado não pode perder o aviso de não desligar a verificação
  // — é a tentação óbvia e abriria MITM numa ferramenta que confirma autenticidade.
  const fonte = require('node:fs').readFileSync(require.resolve('../src/TRF4Crawler.js'), 'utf8');
  assert.match(fonte, /não vamos desligar a verificação/);
  assert.ok(!/ignoreHTTPSErrors\s*:\s*true/.test(fonte),
    'o TRF4 não pode aceitar certificado inválido para contornar o pool defeituoso');
});
