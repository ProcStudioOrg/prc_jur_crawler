// FALCÃO (TST + 24 TRTs + CSJT): o envelope de erro é o MESMO para falha nossa e falha dele
// — `{userMessage, developerMessage}`. O que muda é o conteúdo, e é essa leitura que diz se
// o conserto é no crawler ou se é esperar o tribunal.
//
// A sentinela de 05/12/2026 (falha 280 do FFD) recebeu, no TRT9:
//   HTTP 400 {"userMessage":"Erro ao tentar processar a sua solicitação! Entre em contato
//             com o suporte.","developerMessage":"Request execution cancelled"}
// nos mesmos filtros que em 06/12/2026 devolvem 2.265 acórdãos. Era o 500 dele vestido de
// 400, e chegava ao Kaizen como `desconhecido` — a classe que não é retentada.
//
// Medido em 06/12/2026 (TRT9, pedidos espaçados de 2,5 s), as recusas de contrato:
//   size=7        -> 403 "Seu usuário não tem autorização ... tamanho 7!"      developerMessage ""
//   page=99       -> 403 "... além da página 20! ..."                          developerMessage ""
//   sessionId "x" -> 403 "Tentativa inválida de acesso ao sistema"             developerMessage ""
//   rajada        -> 429 "Too Many Requests"                                   developerMessage ""
// Ou seja: quando a culpa é nossa ele diz o que está errado e deixa o campo de
// desenvolvedor vazio. ⚠️ E vem com 403 — o status que o Kaizen lê como `bloqueio_ip`.
//
// Tudo offline: `_requisitar` trocado.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const FalcaoNavigator = require('../src/FalcaoNavigator');
const { classificar } = require('../servidor/kaizen/classificar');

const ERRO_DELE = '{"userMessage":"Erro ao tentar processar a sua solicitação! Entre em contato com o suporte.",'
  + '"developerMessage":"Request execution cancelled"}';
const RECUSA_TAMANHO = '{"userMessage":"Seu usuário não tem autorização para realizar pesquisas com páginas de tamanho 7!","developerMessage":""}';
const RECUSA_SESSAO = '{"userMessage":"Tentativa inválida de acesso ao sistema","developerMessage":""}';
const RESULTADO = '{"documentos":[{"numeroProcesso":"0000860-84.2024.5.09.0195"}],"quantidadeTotal":1}';

/** Sequência de respostas do transporte cru. */
const respostas = (...lista) => {
  const chamadas = [];
  return {
    chamadas,
    fn: async () => {
      chamadas.push(1);
      const [status, text] = lista[Math.min(chamadas.length - 1, lista.length - 1)];
      return { status, retryAfter: null, text };
    },
  };
};

const navegador = (lista) => {
  const nav = new FalcaoNavigator({ tribunal: 'TRT9', log: () => {} });
  const r = respostas(...lista);
  nav._requisitar = r.fn;
  return { nav, r };
};

test('Falcao: erro generico dele com HTTP 400 passageiro e repetido e a busca segue', async () => {
  const { nav, r } = navegador([[400, ERRO_DELE], [200, RESULTADO]]);
  nav.backoffRateLimit = 1;
  const j = await nav._get('pesquisa', { termo: 'dano moral' });
  assert.equal(j.quantidadeTotal, 1);
  assert.equal(r.chamadas.length, 2, 'falha do servidor dele e retentada');
});

test('Falcao: erro generico dele persistente vira "Falcao fora do ar", nao "HTTP 400 em pesquisa"', async () => {
  const { nav, r } = navegador([[400, ERRO_DELE]]);
  await assert.rejects(nav._get('pesquisa', { termo: 'dano moral' }), (e) => {
    assert.match(e.message, /^Falcão fora do ar: pesquisa respondeu HTTP 400 com o erro genérico dele/);
    assert.match(e.message, /Request execution cancelled/);
    assert.match(e.message, /erro do servidor do tribunal/);
    assert.doesNotMatch(e.message, /^HTTP 400 em pesquisa/);
    return true;
  });
  assert.equal(r.chamadas.length, 3, 'as 2 retentativas padrao foram gastas');
  assert.equal(classificar({ erro: 'Falcão fora do ar: pesquisa respondeu HTTP 400 com o erro genérico dele', rota: 'remoto' }), 'portal_fora');
  assert.equal(classificar({ erro: 'Falcão fora do ar: pesquisa respondeu HTTP 400 com o erro genérico dele', rota: 'local' }), 'portal_fora');
});

test('Falcao: HTTP 5xx tambem e "fora do ar", com ou sem envelope', async () => {
  for (const corpo of ['<html>502 Bad Gateway</html>', ERRO_DELE]) {
    const { nav } = navegador([[502, corpo]]);
    await assert.rejects(nav._get('pesquisa', { termo: 'x' }), (e) => {
      assert.match(e.message, /^Falcão fora do ar: pesquisa respondeu HTTP 502/);
      return true;
    });
  }
});

test('Falcao: recusa de contrato com 403 e NOSSA — nao retenta, nao e "fora do ar" e nao e bloqueio_ip', async () => {
  for (const corpo of [RECUSA_TAMANHO, RECUSA_SESSAO]) {
    const { nav, r } = navegador([[403, corpo]]);
    await assert.rejects(nav._get('pesquisa', { termo: 'x', size: 7 }), (e) => {
      assert.match(e.message, /^Falcão recusou a consulta: /);
      assert.doesNotMatch(e.message, /403/, 'o status fica fora: "403" na mensagem vira bloqueio_ip');
      assert.doesNotMatch(e.message, /fora do ar/, 'pedido nosso errado nao e queda do portal');
      // A frase não leva "HTTP 403" solto justamente para o classificador não a ler como
      // bloqueio de IP: quem errou o pedido fomos nós.
      assert.equal(classificar({ erro: e.message, rota: 'local' }), 'desconhecido');
      return true;
    });
    assert.equal(r.chamadas.length, 1, 'erro de contrato nao melhora repetindo');
  }
});

test('Falcao: 403 SEM o envelope dele continua bloqueio de IP (CloudFront)', async () => {
  const { nav } = navegador([[403, '{"message":"Request blocked"}']]);
  await assert.rejects(nav._get('pesquisa', { termo: 'x' }), (e) => {
    assert.match(e.message, /^HTTP 403 em pesquisa/);
    assert.equal(classificar({ erro: e.message, rota: 'local' }), 'bloqueio_ip');
    return true;
  });
});

test('Falcao: 429 continua estrangulamento, com o orcamento proprio', async () => {
  const { nav, r } = navegador([[429, '{"userMessage":"Too Many Requests","developerMessage":""}'], [200, RESULTADO]]);
  nav.backoffRateLimit = 1;
  const j = await nav._get('pesquisa', { termo: 'x' });
  assert.equal(j.quantidadeTotal, 1);
  assert.equal(r.chamadas.length, 2);
});

test('Falcao: resposta boa passa intacta', async () => {
  const { nav, r } = navegador([[200, RESULTADO]]);
  const j = await nav._get('pesquisa', { termo: 'dano moral' });
  assert.equal(j.documentos[0].numeroProcesso, '0000860-84.2024.5.09.0195');
  assert.equal(r.chamadas.length, 1);
});
