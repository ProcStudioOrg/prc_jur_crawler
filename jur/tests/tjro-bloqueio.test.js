// TJRO: o WAF do tribunal bloqueia com **HTTP 200 e corpo HTML**, e são duas páginas
// diferentes — a "Página Bloqueada" do STIC e o desafio JS do F5/BIG-IP (TSPD).
//
// A sentinela de 05/12/2026 (falha 277 do FFD) recebeu três vezes a SEGUNDA, que o
// Navigator não conhecia: o mapeamento media o TSPD só na TELA (`juris.tjro.jus.br`) e
// dava o backend (`juris-back.tjro.jus.br`) como livre dele. O crawler reportava
// "Resposta não-JSON em /search/varios_parametros/: <!DOCTYPE html>", que o Kaizen
// classifica como `desconhecido` — a classe que não é retentada e que no painel pede
// conserto de crawler, quando o que faltava era cooldown (ou outro egresso).
//
// Tudo offline: o que se testa é a leitura do corpo e a frase que o classificador lê.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { TJRONavigator, CABECALHOS_SPA } = require('../src/TJRONavigator');
const { classificar } = require('../servidor/kaizen/classificar');

// Corpo real do STIC, medido em 06/12/2026 (3.065 bytes; aqui o começo).
const PAGINA_STIC = '<!DOCTYPE html>\n<html lang="pt-br">\n<head>\n    <title>STIC - Página Bloqueada</title>\n'
  + '    <meta charset="UTF-8">\n    <meta http-equiv="PRAGMA" content="NO-CACHE">\n';
// Desafio JS do F5/BIG-IP, como chegou na falha 277 (os \r\n e as metas são a assinatura).
const DESAFIO_F5 = '<!DOCTYPE html>\r\n<html><head>\r\n<meta http-equiv="Pragma" content="no-cache"/>\r\n'
  + '<meta http-equiv="Expires" content="-1"/>\r\n<meta http-equiv="CacheControl" content="no-cache"/>\r\n'
  + '<meta http-equiv="Content-Type" content="text/html; charset=utf-8"/>\r\n<script>...</script>';

test('TJRO: a "Pagina Bloqueada" do STIC e nomeada e classificada como bloqueio_ip', () => {
  const msg = TJRONavigator._bloqueioNoCorpo(PAGINA_STIC, 200);
  assert.match(msg, /Página Bloqueada/);
  assert.match(msg, /bloqueio por IP/);
  assert.doesNotMatch(msg, /fora do ar/, 'bloqueio do nosso egresso nao e queda do portal');
  assert.equal(classificar({ erro: msg, rota: 'local' }), 'bloqueio_ip');
});

test('TJRO: o desafio JS do F5 (TSPD) na API e nomeado, nao mais "Resposta nao-JSON"', () => {
  const msg = TJRONavigator._bloqueioNoCorpo(DESAFIO_F5, 200);
  assert.match(msg, /F5\/BIG-IP/);
  assert.match(msg, /desafio JS/);
  assert.match(msg, /bloqueio por IP/);
  assert.doesNotMatch(msg, /não-JSON/);
  assert.equal(classificar({ erro: msg, rota: 'local' }), 'bloqueio_ip');
});

test('TJRO: HTML desconhecido com 200 numa API que so responde JSON tambem e bloqueio', () => {
  const msg = TJRONavigator._bloqueioNoCorpo('<html><body>qualquer intersticio</body></html>', 200);
  assert.match(msg, /bloqueio por IP/);
  assert.equal(classificar({ erro: msg, rota: 'local' }), 'bloqueio_ip');
});

test('TJRO: HTML com status de erro NAO e bloqueio — e o servidor dele falhando', () => {
  assert.equal(TJRONavigator._bloqueioNoCorpo('<html><body>502 Bad Gateway</body></html>', 502), null);
  assert.equal(TJRONavigator._bloqueioNoCorpo('<html>Service Unavailable</html>', 503), null);
});

test('TJRO: JSON legitimo nunca e lido como bloqueio', () => {
  assert.equal(TJRONavigator._bloqueioNoCorpo('{"hits":{"total":{"value":12597}}}', 200), null);
  assert.equal(TJRONavigator._bloqueioNoCorpo('', 200), null);
});

// O gate do STIC deixou de ser só o User-Agent: medido em 06/12/2026, do mesmo IP e no mesmo
// minuto, seis pedidos alternados — UA de Chrome sozinho tomou a página de bloqueio 3/3, e
// com Accept-Language + Sec-Fetch-* + sec-ch-ua* respondeu JSON 3/3. Estes cabeçalhos são
// o pedido que a própria SPA do portal faz; sem eles o crawler volta a ser barrado.
test('TJRO: o pedido leva o cabecalho inteiro da SPA, nao so o User-Agent', () => {
  for (const campo of ['User-Agent', 'Accept-Language', 'Sec-Fetch-Dest', 'Sec-Fetch-Mode',
    'Sec-Fetch-Site', 'sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform', 'Origin', 'Referer']) {
    assert.ok(CABECALHOS_SPA[campo], `cabeçalho ${campo} faltando`);
  }
  assert.match(CABECALHOS_SPA['User-Agent'], /Chrome\/\d+/);
  // O Node não descomprime sozinho: pedir br/gzip devolveria lixo binário no lugar do JSON.
  assert.equal(CABECALHOS_SPA['Accept-Encoding'], undefined);
});
