// Navigators de API direta que distinguem "portal do tribunal fora do ar" de "busca lenta" e de
// "pedido nosso errado": CARF (host que não completa a conexão), TCE-BA e TCE-PR (HTTP 5xx
// persistente).
// Tudo offline: servidor local para o CARF, `_getJson` trocado para o TCE-BA.
// O CARF fala com a API nova (`_req`, POST /api/busca) desde 28/11/2026 — o que estes testes
// cobrem é a camada de conexão, que não mudou: conectar é um prazo, responder é outro.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const CARFNavigator = require('../src/CARFNavigator');
const TCEBANavigator = require('../src/TCEBANavigator');
const TCEPRNavigator = require('../src/TCEPRNavigator');
const TCEPRChecker = require('../src/TCEPRChecker');
const TCEPRCrawler = require('../src/TCEPRCrawler');
const { resumoErro } = require('../src/TCEBANavigator');
const { classificar } = require('../servidor/kaizen/classificar');

function servidorMudo() {
  // aceita o TCP e nunca responde ao ClientHello: o handshake TLS não completa
  const sockets = new Set();
  const srv = net.createServer((s) => { sockets.add(s); s.on('error', () => {}); });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({
    porta: srv.address().port,
    fechar: () => { for (const s of sockets) s.destroy(); return new Promise((r) => srv.close(r)); },
  })));
}

test('CARF: host que nao completa a conexao vira "CARF fora do ar", sem esperar o timeout de resposta', async () => {
  const mudo = await servidorMudo();
  try {
    const nav = new CARFNavigator({ connectTimeout: 200, timeout: 30000, retries: 1, retryDelayMs: 1 });
    const t0 = Date.now();
    await assert.rejects(nav._req(`https://127.0.0.1:${mudo.porta}/api/busca`, { corpo: { texto: 'x' } }),
      /^Error: CARF fora do ar: 127\.0\.0\.1:\d+ não completou a conexão em 200ms$/);
    assert.ok(Date.now() - t0 < 5000, 'desistiu pelo connectTimeout, nao pelo timeout de 30 s');
  } finally { await mudo.fechar(); }
});

test('CARF: conexao recusada vira "CARF fora do ar" com o codigo', async () => {
  const mudo = await servidorMudo();
  const porta = mudo.porta;
  await mudo.fechar(); // porta livre: ninguem escuta
  const nav = new CARFNavigator({ connectTimeout: 2000, retries: 0 });
  await assert.rejects(nav._req(`https://127.0.0.1:${porta}/x`, {}), /CARF fora do ar: 127\.0\.0\.1:\d+ recusou a conexão \(ECONNREFUSED\)/);
});

const AMBIENTE = '{"type":"br.gov.ba.cedasc.api.exception.AmbienteException","message":"Problemas técnicos impediram a execução da ação solicitada. Por favor, entre em contato com o suporte técnico."}';
const respostas = (...lista) => {
  const chamadas = [];
  return {
    chamadas,
    fn: async (caminho) => {
      chamadas.push(caminho);
      const [status, texto] = lista[Math.min(chamadas.length - 1, lista.length - 1)];
      let json = null; try { json = JSON.parse(texto); } catch { /* html */ }
      return { status, json, texto };
    },
  };
};

test('TCE-BA: HTTP 500 passageiro e repetido e a busca segue', async () => {
  const nav = new TCEBANavigator({ log: () => {}, retryDelayMs: 1 });
  const r = respostas([500, AMBIENTE], [200, '[{"idDocumentoDecisao":1}]']);
  nav._getJson = r.fn;
  const out = await nav.buscar({ termo: 'nepotismo' });
  assert.equal(out.ok, true);
  assert.equal(out.documentos.length, 1);
  assert.equal(r.chamadas.length, 2);
  assert.equal(r.chamadas[0], r.chamadas[1], 'repete o MESMO pedido');
});

test('TCE-BA: HTTP 500 persistente vira "TCE-BA fora do ar" com a mensagem do servidor', async () => {
  const nav = new TCEBANavigator({ log: () => {}, retryDelayMs: 1, retries5xx: 2 });
  const r = respostas([500, AMBIENTE]);
  nav._getJson = r.fn;
  await assert.rejects(nav.buscar({ numeroProtocolo: '001614', anoProtocolo: '2019' }),
    /^Error: TCE-BA fora do ar: obterDecisoes respondeu HTTP 500 em 3 tentativas .*AmbienteException: Problemas técnicos/);
  assert.equal(r.chamadas.length, 3);
});

test('TCE-BA: 4xx nao e repetido nem chamado de fora do ar; limiar 400 continua excedeuTeto', async () => {
  const nav = new TCEBANavigator({ log: () => {}, retryDelayMs: 1 });
  const r404 = respostas([404, '<html><head><title>HTTP Status 404 – Not Found</title></head><body>x</body></html>']);
  nav._getJson = r404.fn;
  await assert.rejects(nav.buscar({ termo: 'x' }), (e) => {
    assert.match(e.message, /^obterDecisoes respondeu HTTP 404: HTTP Status 404 – Not Found$/);
    assert.doesNotMatch(e.message, /fora do ar/);
    return true;
  });
  assert.equal(r404.chamadas.length, 1);
  const r400 = respostas([400, '{"type":"x.NegocioException","message":"A sua pesquisa retornou mais de 200 ocorrências"}']);
  nav._getJson = r400.fn;
  const out = await nav.buscar({ termo: 'licitação', qtRegistros: 200 });
  assert.equal(out.excedeuTeto, true);
});

test('TCE-BA: resumoErro tira o HTML da pagina de erro do Tomcat', () => {
  const tomcat = '<!doctype html><html lang="en"><head><title>HTTP Status 500 – Internal Server Error</title><style type="text/css">body {font-family:Tahoma}</style></head><body><h1>HTTP Status 500</h1></body></html>';
  assert.equal(resumoErro(null, tomcat), 'HTTP Status 500 – Internal Server Error');
  assert.equal(resumoErro(JSON.parse(AMBIENTE), AMBIENTE).startsWith('AmbienteException: Problemas técnicos'), true);
});

// TCE-PR: a sentinela de 27/11/2026 recebeu "Consulta respondeu HTTP 503" numa consulta por
// numero que voltou a funcionar no dia seguinte (falha 212 do FFD). Sem retry e sem nome, isso
// entrava no Kaizen como `desconhecido`, como se fosse seletor quebrado.
const postsFalsos = (...status) => {
  const chamadas = [];
  return {
    chamadas,
    fn: async () => {
      chamadas.push(1);
      const s = status[Math.min(chamadas.length - 1, status.length - 1)];
      return { status: s, html: s === 200 ? '<div>var totalRegistros = 0;</div>0 registros encontrados' : 'erro' };
    },
  };
};

test('TCE-PR: HTTP 503 passageiro e repetido e a busca segue', async () => {
  const nav = new TCEPRNavigator({ log: () => {}, retryDelayMs: 1 });
  const p = postsFalsos(503, 200);
  nav._post = p.fn;
  const r = await nav.buscar({ NUMERO_PROCESSO: '784072' });
  assert.equal(r.status, 200);
  assert.equal(p.chamadas.length, 2, 'repetiu o 503 uma vez');
});

test('TCE-PR: HTTP 503 persistente vira "TCE-PR fora do ar", nao "Consulta respondeu HTTP 503"', async () => {
  const nav = new TCEPRNavigator({ log: () => {}, retryDelayMs: 1 });
  const p = postsFalsos(503);
  nav._post = p.fn;
  const checker = new TCEPRChecker({ log: () => {}, navigator: nav });
  await assert.rejects(checker.consultarProcesso('784072/2025'), (e) => {
    assert.match(e.message, /^TCE-PR fora do ar: Busca respondeu HTTP 503 em 3 tentativas/);
    assert.doesNotMatch(e.message, /^Consulta respondeu/);
    return true;
  });
  assert.equal(p.chamadas.length, 3);
  assert.equal(classificar({ erro: `TCE-PR fora do ar: Busca respondeu HTTP 503 em 3 tentativas (erro do servidor do tribunal)`, rota: null }), 'portal_fora');
});

// TCE-PR, 13/12/2026: a sentinela de 12/12 devolveu `vazio_suspeito` nos DOIS casos do TCE-PR
// (busca por periodo as 09:03 e consulta por numero as 09:05), cada um ja com a retentativa dela,
// e em 13/12 os dois voltaram (25 julgados em 01-31/07/2026; o processo 784072/2025 com o acordao
// 2034/2026). Zero so e zero se a resposta for a pagina de resultados, e quem prova isso e
// `var totalRegistros`: as QUATRO respostas legitimas o trazem, inclusive as de zero (610 bytes).
// Sem essa conferencia, 200 com corpo vazio ou com a tela de login virava "0 resultado" calado.
/** Respostas 200 com o corpo que se quiser (a ultima repete). */
const postsComCorpo = (...corpos) => {
  const chamadas = [];
  return {
    chamadas,
    fn: async () => {
      chamadas.push(1);
      return { status: 200, html: corpos[Math.min(chamadas.length - 1, corpos.length - 1)] };
    },
  };
};

const PAGINA_ZERO = '<div>0 registros encontrados</div><script>var totalRegistros = 0;</script>';
const TELA_LOGIN = '<html><body><form action="https://cia.tce.pr.gov.br/sso?AppKey=viajuris">'
  + '<input name="usuario"><input name="senha" type="password"></form></body></html>';

test('TCE-PR: zero DECLARADO continua zero — a conferencia nao inventa erro', async () => {
  const nav = new TCEPRNavigator({ log: () => {}, retryDelayMs: 1 });
  const p = postsComCorpo(PAGINA_ZERO);
  nav._post = p.fn;
  const r = await nav.buscar({ TermoLivre: 'zzqqxyw9' });
  assert.equal(TCEPRNavigator.total(r.html), 0);
  assert.equal(p.chamadas.length, 1, 'nao retenta zero de verdade');
});

test('TCE-PR: 200 com corpo vazio e queda, nao "0 resultado" — era o zero calado', async () => {
  const nav = new TCEPRNavigator({ log: () => {}, retryDelayMs: 1 });
  const p = postsComCorpo('');
  nav._post = p.fn;
  await assert.rejects(nav.buscar({ TermoLivre: 'dano moral' }), (e) => {
    assert.match(e.message, /^TCE-PR fora do ar: Busca respondeu HTTP 200 com o corpo vazio em 3 tentativas/);
    assert.equal(classificar({ erro: e.message, rota: null }), 'portal_fora');
    return true;
  });
  assert.equal(p.chamadas.length, 3, 'retenta: app pool reciclando volta sozinho');
});

test('TCE-PR: a tela de login do SSO servida com 200 e nomeada pelo que e', async () => {
  const nav = new TCEPRNavigator({ log: () => {}, retryDelayMs: 1 });
  nav._post = postsComCorpo(TELA_LOGIN).fn;
  await assert.rejects(nav.buscar({ TermoLivre: 'licitacao' }),
    /^Error: TCE-PR fora do ar: Busca respondeu HTTP 200 com a tela de login do SSO \(\d+ bytes\) em 3 tentativas/);
});

test('TCE-PR: casca passageira e retentada e a busca segue', async () => {
  const nav = new TCEPRNavigator({ log: () => {}, retryDelayMs: 1 });
  const p = postsComCorpo('', PAGINA_ZERO);
  nav._post = p.fn;
  const r = await nav.buscar({ TermoLivre: 'licitacao' });
  assert.equal(r.status, 200);
  assert.equal(p.chamadas.length, 2);
});

test('TCE-PR: a consulta por numero tambem deixa de devolver "nao encontrado" na casca', async () => {
  // Era o caso 290 da sentinela: numero que EXISTE saindo como `encontrado: false`.
  const nav = new TCEPRNavigator({ log: () => {}, retryDelayMs: 1 });
  nav._post = postsComCorpo('<html><body>Erro inesperado</body></html>').fn;
  const checker = new TCEPRChecker({ log: () => {}, navigator: nav });
  await assert.rejects(checker.consultarProcesso('784072/2025'),
    /^Error: TCE-PR fora do ar: Busca respondeu HTTP 200 sem a pagina de resultados \(\d+ bytes, sem "var totalRegistros"\)/);
});

// TCE-PR, 16/12/2026: a sentinela de 14 e 15/12 devolveu `vazio_suspeito` nos DOIS casos do
// tribunal, ~04:10 BRT, DEPOIS do conserto da 1.7.3 (falha 289, regressao 1). Logo a resposta
// daquela janela era a pagina de resultados de verdade (tem `var totalRegistros`) declarando 0
// para `dano moral` em julho/2026 — que devolve 25 julgados horas depois — e "nao encontrado"
// para o processo 784072/2025, cujo acordao 2034/2026 existe. Truncamento esta descartado: o
// marcador fica a 97,2% do corpo, depois dos cards. A sonda do acervo (pagina 99999 de um termo
// generico, 618 bytes) e o que separa "a base nao tem" de "a base nao respondeu".
const PAGINA_ACERVO = (n) => `<div>pagina vazia</div><script>var totalRegistros = ${n};</script>`;

/** Respostas por ORDEM de chamada (a ultima repete), contando cada pedido. */
const postsEmSequencia = (...corpos) => {
  const chamadas = [];
  return {
    chamadas,
    fn: async (_caminho, body) => {
      chamadas.push(String(body || ''));
      return { status: 200, html: corpos[Math.min(chamadas.length - 1, corpos.length - 1)] };
    },
  };
};

const comCrawler = (nav) => new TCEPRCrawler({ log: () => {}, navigator: nav });

test('TCE-PR: zero com o acervo VIVO continua zero — a sonda nao inventa erro', async () => {
  TCEPRNavigator._esquecerAcervo();
  const nav = new TCEPRNavigator({ log: () => {}, retryDelayMs: 1 });
  const p = postsEmSequencia(PAGINA_ZERO, PAGINA_ACERVO(18199));
  nav._post = p.fn;
  const r = await comCrawler(nav).search('zzqqxyw9', {}, { maxPages: 1 });
  assert.equal(r.length, 0);
  assert.equal(r.totalResults, 0);
  assert.equal(p.chamadas.length, 2, 'uma busca + uma sonda');
  assert.match(decodeURIComponent(p.chamadas[1]), /PaginaAtual=99999/, 'a sonda e a pagina 99999');
});

test('TCE-PR: zero com o acervo TAMBEM zerado e queda da base, nao "nenhum julgado"', async () => {
  TCEPRNavigator._esquecerAcervo();
  const nav = new TCEPRNavigator({ log: () => {}, retryDelayMs: 1 });
  const p = postsEmSequencia(PAGINA_ZERO, PAGINA_ACERVO(0));
  nav._post = p.fn;
  await assert.rejects(comCrawler(nav).search('dano moral', { dataInicio: '01/07/2026', dataFim: '31/07/2026' }, { maxPages: 1 }), (e) => {
    assert.match(e.message, /^TCE-PR fora do ar: Busca declarou 0 registros e a sonda de acervo/);
    assert.match(e.message, /declarou 0 \(erro do servidor do tribunal/);
    assert.equal(classificar({ erro: e.message, rota: null }), 'portal_fora');
    return true;
  });
  assert.equal(classificar({ erro: null, rota: null }), 'desconhecido',
    'era assim que a falha 289 chegava: sem erro nenhum, so `vazio_suspeito` no painel');
});

test('TCE-PR: a consulta por numero nao diz "nao encontrado" com a base sem acervo', async () => {
  TCEPRNavigator._esquecerAcervo();
  const nav = new TCEPRNavigator({ log: () => {}, retryDelayMs: 1 });
  nav._post = postsEmSequencia(PAGINA_ZERO, PAGINA_ACERVO(0)).fn;
  const checker = new TCEPRChecker({ log: () => {}, navigator: nav });
  // era o caso 2 da sentinela (784072/2025, acordao 2034/2026, que EXISTE) saindo
  // como `encontrado: false` — negar julgado que a base nao mediu
  await assert.rejects(checker.consultarProcesso('784072/2025'),
    /^Error: TCE-PR fora do ar: Consulta declarou 0 registros e a sonda de acervo/);
});

test('TCE-PR: numero que de fato nao existe segue saindo como "nao encontrado"', async () => {
  TCEPRNavigator._esquecerAcervo();
  const nav = new TCEPRNavigator({ log: () => {}, retryDelayMs: 1 });
  nav._post = postsEmSequencia(PAGINA_ZERO, PAGINA_ACERVO(18199)).fn;
  const checker = new TCEPRChecker({ log: () => {}, navigator: nav });
  const r = await checker.consultarProcesso('9999991/2025');
  assert.equal(r.encontrado, false);
  assert.equal(r.total, 0);
});

test('TCE-PR: o acervo vivo e lembrado — zero em serie nao sonda duas vezes', async () => {
  TCEPRNavigator._esquecerAcervo();
  const nav = new TCEPRNavigator({ log: () => {}, retryDelayMs: 1 });
  const p = postsEmSequencia(PAGINA_ZERO, PAGINA_ACERVO(18199), PAGINA_ZERO);
  nav._post = p.fn;
  const crawler = comCrawler(nav);
  await crawler.search('zzqqxyw9', {}, { maxPages: 1 });
  await crawler.search('zzqqxyw8', {}, { maxPages: 1 });
  assert.equal(p.chamadas.length, 3, 'duas buscas e UMA sonda: a sonda custa ~20 s');
  TCEPRNavigator._esquecerAcervo();
});

test('TCE-PR: casca na SONDA tambem vira queda, nao zero', async () => {
  TCEPRNavigator._esquecerAcervo();
  const nav = new TCEPRNavigator({ log: () => {}, retryDelayMs: 1 });
  nav._post = postsEmSequencia(PAGINA_ZERO, '').fn;
  await assert.rejects(comCrawler(nav).search('dano moral', {}, { maxPages: 1 }),
    /^Error: TCE-PR fora do ar: Busca respondeu HTTP 200 com o corpo vazio em 3 tentativas/);
});

test('TCE-PR: detalhe e PDF nao exigem pagina de resultados — so status', async () => {
  const nav = new TCEPRNavigator({ log: () => {}, retryDelayMs: 1 });
  let chamadas = 0;
  nav._get = async () => { chamadas += 1; return { status: 200, html: '<html>pagina do documento</html>', buffer: Buffer.from('x') }; };
  const d = await nav.detalhe('202812');
  assert.equal(d.status, 200);
  assert.equal(chamadas, 1, 'nao retenta pagina de detalhe valida');
});

test('TCE-PR: 4xx nao e repetido nem chamado de fora do ar', async () => {
  const nav = new TCEPRNavigator({ log: () => {}, retryDelayMs: 1 });
  const p = postsFalsos(404);
  nav._post = p.fn;
  const checker = new TCEPRChecker({ log: () => {}, navigator: nav });
  await assert.rejects(checker.consultarProcesso('784072/2025'), (e) => {
    assert.equal(e.message, 'Consulta respondeu HTTP 404');
    assert.doesNotMatch(e.message, /fora do ar/);
    return true;
  });
  assert.equal(p.chamadas.length, 1);
});

// TJDFT: a sentinela de 29/11/2026 (domingo, 04:05) recebeu HTTP 503 do balanceador OpenShift do
// JurisDF — 15 KB de HTML cuja mensagem é "Aplicação indisponível / A aplicação está fora do ar ou
// está iniciando", e que declara as janelas de manutenção do próprio tribunal. Sem nome, isso saía
// como `HTTP 503 no JurisDF: <!DOCTYPE html>` e entrava no Kaizen como `desconhecido`.
const TJDFTNavigator = require('../src/TJDFTNavigator');

const PAGINA_503 = `<!DOCTYPE html><html lang="pt-br"><head><title> 503 Erro - Mensagem</title>
<style type="text/css">body { margin: 1em; }</style></head><body>
<h1>Aplicação indisponível</h1>
<button>Copiar as informações para atendimento</button><div>Copiado! As informações abaixo foram copiadas para a memória (clipboard).</div>
<p>A aplicação está fora do ar ou está iniciando. O endereço digitado está incorreto.</p>
<ul><li>Ambiente: Internet - Produção</li><li>Aplicação: vsi-ocp4hb1-internet-production-lb</li>
<li>Código: 503</li><li>Transação: 6rq-hJbU-4WlD</li></ul>
<p>Notícias de manutenções programadas - 0h de sábado às 22h de domingo - 0h às 6h dos demais dias da semana.</p>
</body></html>`;

const requisicoesFalsas = (...respostas) => {
  const chamadas = [];
  return {
    chamadas,
    fn: async () => {
      chamadas.push(1);
      const [status, texto] = respostas[Math.min(chamadas.length - 1, respostas.length - 1)];
      return { status, texto };
    },
  };
};

test('TJDFT: HTTP 503 passageiro e repetido e a busca segue', async () => {
  const nav = new TJDFTNavigator({ log: () => {}, retryDelayMs: 1 });
  const r = requisicoesFalsas([503, PAGINA_503], [200, '{"totalizacao":{"total":3},"resultado":[]}']);
  nav._requisitar = r.fn;
  const out = await nav.buscar({ query: 'dano moral' });
  assert.equal(out.totalizacao.total, 3);
  assert.equal(r.chamadas.length, 2, 'repetiu o 503 uma vez');
});

test('TJDFT: HTTP 503 persistente vira "TJDFT fora do ar" com a mensagem do balanceador, sem HTML', async () => {
  const nav = new TJDFTNavigator({ log: () => {}, retryDelayMs: 1 });
  const r = requisicoesFalsas([503, PAGINA_503]);
  nav._requisitar = r.fn;
  await assert.rejects(nav.buscarPorProcesso('0708965-46.2026.8.07.0000'), (e) => {
    assert.match(e.message, /^TJDFT fora do ar: o JurisDF respondeu HTTP 503 em 3 tentativas/);
    assert.match(e.message, /Aplicação indisponível/);
    assert.match(e.message, /vsi-ocp4hb1-internet-production-lb/);
    assert.match(e.message, /0h de sábado às 22h de domingo/);
    assert.doesNotMatch(e.message, /<|DOCTYPE|margin/, 'nada de HTML na mensagem');
    return true;
  });
  assert.equal(r.chamadas.length, 3);
  assert.equal(classificar({ erro: 'TJDFT fora do ar: o JurisDF respondeu HTTP 503 em 3 tentativas', rota: null }), 'portal_fora');
});

test('TJDFT: 4xx nao e repetido nem chamado de fora do ar', async () => {
  const nav = new TJDFTNavigator({ log: () => {}, retryDelayMs: 1 });
  const r = requisicoesFalsas([400, '{"erro":"tamanho acima de 30"}']);
  nav._requisitar = r.fn;
  await assert.rejects(nav.buscar({ query: 'x', tamanho: 30 }), (e) => {
    assert.match(e.message, /^HTTP 400 no JurisDF: \{"erro"/);
    assert.doesNotMatch(e.message, /fora do ar/);
    return true;
  });
  assert.equal(r.chamadas.length, 1, '4xx é contrato nosso: não repete');
});

test('TJDFT: resumoDaPaginaDeErro tira o HTML e o ruido do botao de copiar', () => {
  const resumo = TJDFTNavigator.resumoDaPaginaDeErro(PAGINA_503);
  assert.equal(resumo, 'Aplicação indisponível — a aplicação está fora do ar ou está iniciando'
    + ' — aplicação vsi-ocp4hb1-internet-production-lb — transação 6rq-hJbU-4WlD');
  assert.doesNotMatch(resumo, /clipboard|Copiar/, 'o texto do botão não diagnostica nada');
  assert.equal(TJDFTNavigator.resumoDaPaginaDeErro('{"erro":"x"}'), '{"erro":"x"}', 'corpo sem HTML passa inteiro');
});

// TCDF: desde 29/11/2026 a página grande demais responde HTTP 502 do nginx que está na frente do
// proxy PHP, e não mais HTTP 500 limpo nem 200 com fatal error. É a MESMA causa (memória), logo
// reduzir resolve; só depois de reduzir até o piso é que o 502 vira "fora do ar".
const TCDFNavigator = require('../src/TCDFNavigator');

const PAGINA_502 = '<html>\r\n<head><title>502 Bad Gateway</title></head>\r\n<body>\r\n'
  + '<center><h1>502 Bad Gateway</h1></center>\r\n<hr><center>nginx/1.31.8</center>\r\n</body>\r\n</html>';
const jsonTCDF = (hits) => JSON.stringify({
  data: { took: 1, hits: { total: { value: 6684, relation: 'eq' }, hits: Array.from({ length: hits }, (_, i) => ({ _id: `d${i}` })) } },
});

test('TCDF: HTTP 502 na pagina grande e RECUPERADO por reducao, nao e fim de acervo', async () => {
  const nav = new TCDFNavigator({ log: () => {} });
  const pedidos = [];
  nav._get = async (url) => {
    const mpp = Number(url.searchParams.get('maxPerPage'));
    pedidos.push(mpp);
    return mpp > 500
      ? { status: 502, headers: {}, body: PAGINA_502, ms: 1 }
      : { status: 200, headers: {}, body: jsonTCDF(mpp), ms: 1 };
  };
  const r = await nav.buscarPagina({ q: 'licitação', from: 0, maxPerPage: 2000 });
  assert.deepEqual(pedidos, [2000, 1000, 500], 'reduz pela metade até a página caber');
  assert.equal(r.maxPerPageUsado, 500);
  assert.equal(r.documentos.length, 500);
  assert.equal(r.total, 6684, 'o total não se perde na redução');
});

test('TCDF: HTTP 502 que persiste com pagina pequena vira "TCDF fora do ar"', async () => {
  const nav = new TCDFNavigator({ log: () => {} });
  let chamadas = 0;
  nav._get = async () => { chamadas++; return { status: 502, headers: {}, body: PAGINA_502, ms: 1 }; };
  await assert.rejects(nav.buscarPagina({ q: 'licitação', from: 0, maxPerPage: 100 }), (e) => {
    assert.match(e.message, /^TCDF fora do ar: api-busca-publica\.tc\.df\.gov\.br respondeu HTTP 502/);
    assert.match(e.message, /Gateway error com pagina pequena/);
    return true;
  });
  assert.ok(chamadas > 1, 'tentou reduzir antes de chamar de queda');
  assert.equal(classificar({ erro: 'TCDF fora do ar: api-busca-publica.tc.df.gov.br respondeu HTTP 502 com maxPerPage=10', rota: null }), 'portal_fora');
});

test('TCDF: HTTP 500 continua com o diagnostico das tres causas, sem virar "fora do ar"', async () => {
  const nav = new TCDFNavigator({ log: () => {} });
  nav._get = async () => ({ status: 500, headers: {}, body: '{"code":500}', ms: 1 });
  // from+maxPerPage acima da janela de 10.000: não há redução a tentar
  await assert.rejects(nav.buscarPagina({ q: 'licitação', from: 9999, maxPerPage: 100 }), (e) => {
    assert.match(e.message, /^HTTP 500 de api-busca-publica\.tc\.df\.gov\.br\. As causas medidas/);
    assert.doesNotMatch(e.message, /fora do ar/, '500 é ambíguo (profundidade/memória/sintaxe), não queda');
    return true;
  });
});

// TJRO: a sentinela de 29/11/2026 recebeu "Timeout em /search/varios_parametros/" (falha 238 do
// FFD) numa busca que em 30/11/2026 responde em 1–3 s — inclusive no caso exato da sentinela
// ("dano moral" + janela 30/08/2025–30/08/2026 + Turmas Recursais: 28.307 hits). Sem retry e sem
// nome, um estouro de prazo do servidor do tribunal entrava no Kaizen como `timeout`, como se
// fosse busca lenta nossa. ⚠️ Repete SÓ o timeout: o rate limit por IP do WAF piora com
// insistência, então `BloqueioTJROError` sobe na primeira vez.
const { TJRONavigator, BloqueioTJROError } = require('../src/TJRONavigator');

const ESPERADO = { hits: { total: { value: 12597, relation: 'eq' }, hits: [{ _id: 'x', _source: {} }] } };
const postsTJRO = (...respostas) => {
  const chamadas = [];
  return {
    chamadas,
    fn: async (path) => {
      chamadas.push(path);
      const r = respostas[Math.min(chamadas.length - 1, respostas.length - 1)];
      if (r === 'timeout') {
        const e = new Error('Timeout em /search/varios_parametros/');
        e.timeoutDeRede = true;
        throw e;
      }
      if (r instanceof Error) throw r;
      return r;
    },
  };
};

test('TJRO: timeout passageiro e repetido e a busca segue', async () => {
  const nav = new TJRONavigator({ log: () => {}, retryDelayMs: 1 });
  const p = postsTJRO('timeout', ESPERADO);
  nav._postUmaVez = p.fn;
  const j = await nav.buscar({ query: 'dano moral' });
  assert.equal(j.hits.total.value, 12597);
  assert.equal(p.chamadas.length, 2, 'repetiu o timeout uma vez');
  assert.equal(p.chamadas[0], p.chamadas[1], 'repete o MESMO pedido');
});

test('TJRO: timeout persistente vira "TJRO fora do ar", nao "Timeout em /search/..."', async () => {
  const nav = new TJRONavigator({ log: () => {}, retryDelayMs: 1, timeout: 90000 });
  const p = postsTJRO('timeout');
  nav._postUmaVez = p.fn;
  await assert.rejects(nav.buscar({ query: 'dano moral' }), (e) => {
    assert.match(e.message, /^TJRO fora do ar: \/search\/varios_parametros\/ não respondeu em 90000ms em 2 tentativas/);
    assert.match(e.message, /erro do servidor do tribunal/);
    assert.doesNotMatch(e.message, /^Timeout em/);
    return true;
  });
  assert.equal(p.chamadas.length, 2);
  assert.equal(classificar({ erro: 'TJRO fora do ar: /search/varios_parametros/ não respondeu em 90000ms em 2 tentativas', rota: null }), 'portal_fora');
});

test('TJRO: bloqueio do WAF NAO e repetido nem chamado de fora do ar', async () => {
  const nav = new TJRONavigator({ log: () => {}, retryDelayMs: 1 });
  const p = postsTJRO(new BloqueioTJROError('O WAF do TJRO bloqueou o acesso por "suspeita de robotização"'));
  nav._postUmaVez = p.fn;
  await assert.rejects(nav.buscar({ query: 'x' }), (e) => {
    assert.equal(e.name, 'BloqueioTJROError');
    assert.doesNotMatch(e.message, /fora do ar/, 'bloqueio por IP nao e queda do portal');
    return true;
  });
  assert.equal(p.chamadas.length, 1, 'rate limit por IP piora com insistencia: nao repete');
});

test('TJRO: HTTP de erro e resposta nao-JSON sobem direto, sem retry e sem "fora do ar"', async () => {
  for (const erro of [
    new Error('HTTP 500 em /search/varios_parametros/: Server Error (500)'),
    new Error('Resposta não-JSON em /search/varios_parametros/: <html>'),
  ]) {
    const nav = new TJRONavigator({ log: () => {}, retryDelayMs: 1 });
    const p = postsTJRO(erro);
    nav._postUmaVez = p.fn;
    await assert.rejects(nav.buscar({ query: 'x' }), (e) => {
      assert.equal(e.message, erro.message);
      assert.doesNotMatch(e.message, /fora do ar/, 'nao e prazo, e contrato');
      return true;
    });
    assert.equal(p.chamadas.length, 1);
  }
});

// ---------------------------------------------------------------- TJAL (cjsg)
// A sentinela de 01/12/2026 pegou TRÊS dos quatro casos do TJAL caídos na MESMA janela de cinco
// minutos (falhas 251 e 252 do FFD): dois `vazio_suspeito` e um erro cru "This operation was
// aborted". Medido horas depois: as quatro buscas respondem em 1,3-4,0 s, nos dois nós do
// balanceador (.cjsg1 e .cjsg2), com totais identicos — era o portal, nao o crawler.
// O que estava errado do nosso lado era o nome e o tratamento:
//   - o abort do AbortController chega como "This operation was aborted", sem tribunal, sem rota
//     e sem a palavra "timeout": o classificador o jogava em `desconhecido`, a UNICA classe que a
//     sentinela nao retenta;
//   - a tela de consulta devolvida no lugar do resultado virava `success:true` com zero julgado,
//     isto e, `vazio_suspeito` — "filtro quebrado" — em vez de "o portal nao respondeu".
const TJALNavigator = require('../src/TJALNavigator');

const respostaHtml = (html, status = 200) => ({
  status,
  text: async () => html,
  arrayBuffer: async () => Buffer.from(html),
  headers: { getSetCookie: () => [], get: () => 'text/html' },
});
const TELA_RESULTADO = '<input id="totalResultadoAba-A" type="hidden" value="7" />'
  + '<div id="divDadosResultado-A"></div>';
const TELA_CONSULTA = '<form id="formularioConsulta"><input name="dados.buscaEmenta" /></form>';
const TELA_ZERO = '<input id="totalResultadoAba-A" type="hidden" value="0" />'
  + '<div id="divDadosResultado-A"></div>';

/** Sequencia de respostas do `_fetch`; 'timeout' finge o prazo estourado como o `_fetchUmaVez` faz. */
const fetchesTJAL = (...lista) => {
  const chamadas = [];
  return {
    chamadas,
    fn: async (url, options) => {
      chamadas.push({ url, body: options?.body });
      const r = lista[Math.min(chamadas.length - 1, lista.length - 1)];
      if (r === 'timeout') {
        const e = new Error('o cjsg do TJAL não respondeu em 90000ms (This operation was aborted)');
        e.timeoutDeRede = true;
        throw e;
      }
      if (r instanceof Error) throw r;
      return r;
    },
  };
};

test('TJAL: prazo estourado passageiro e repetido e a busca segue', async () => {
  const nav = new TJALNavigator({ log: () => {}, esperaRetentativaMs: 1 });
  const f = fetchesTJAL('timeout', respostaHtml(TELA_RESULTADO));
  nav._fetchUmaVez = f.fn;
  const r = await nav.buscar({ query: 'dano moral' });
  assert.equal(r.total, 7);
  assert.equal(f.chamadas.length, 2, 'repetiu o prazo estourado uma vez');
  assert.equal(f.chamadas[0].body, f.chamadas[1].body, 'repete o MESMO pedido');
});

test('TJAL: prazo estourado persistente vira "TJAL fora do ar", nao "This operation was aborted"', async () => {
  const nav = new TJALNavigator({ log: () => {}, esperaRetentativaMs: 1, timeout: 90000 });
  const f = fetchesTJAL('timeout');
  nav._fetchUmaVez = f.fn;
  await assert.rejects(nav.buscar({ query: 'dano moral' }), (e) => {
    assert.match(e.message, /^TJAL fora do ar: \/resultadoCompleta\.do não respondeu em 90000ms em 2 tentativas/);
    assert.match(e.message, /responde a busca em 1–4 s/);
    return true;
  });
  assert.equal(f.chamadas.length, 2);
  assert.equal(classificar({ erro: 'TJAL fora do ar: /resultadoCompleta.do não respondeu em 90000ms em 2 tentativas', rota: null }), 'portal_fora');
  assert.equal(classificar({ erro: 'This operation was aborted', rota: null }), 'desconhecido',
    'o erro cru nao tinha classe util: e por isso que ele foi renomeado');
});

test('TJAL: HTTP de erro sobe direto, sem retry e sem "fora do ar"', async () => {
  const nav = new TJALNavigator({ log: () => {}, esperaRetentativaMs: 1 });
  const f = fetchesTJAL(respostaHtml('<html>erro</html>', 503));
  nav._fetchUmaVez = f.fn;
  await assert.rejects(nav.buscar({ query: 'dano moral' }), (e) => {
    assert.equal(e.message, 'cjsg respondeu HTTP 503');
    assert.doesNotMatch(e.message, /fora do ar/, 'status e contrato, nao prazo');
    return true;
  });
  assert.equal(f.chamadas.length, 1);
});

test('TJAL: tela de consulta no lugar do resultado e repetida e, se persistir, vira "fora do ar"', async () => {
  const nav = new TJALNavigator({ log: () => {}, esperaRetentativaMs: 1 });
  const bom = fetchesTJAL(respostaHtml(TELA_CONSULTA), respostaHtml(TELA_RESULTADO));
  nav._fetchUmaVez = bom.fn;
  assert.equal((await nav.buscar({ query: 'dano moral' })).total, 7, 'a segunda tentativa respondeu');
  assert.equal(bom.chamadas.length, 2);

  const nav2 = new TJALNavigator({ log: () => {}, esperaRetentativaMs: 1 });
  const ruim = fetchesTJAL(respostaHtml(TELA_CONSULTA));
  nav2._fetchUmaVez = ruim.fn;
  await assert.rejects(nav2.buscar({ processo: '0701003-66.2026.8.02.0046' }), (e) => {
    assert.match(e.message, /^TJAL fora do ar: o cjsg devolveu a tela de consulta no lugar do resultado em 2 tentativas/);
    assert.match(e.message, /campo obrigatório novo/, 'o proximo fixer precisa da outra hipotese');
    return true;
  });
  assert.equal(ruim.chamadas.length, 2);
});

test('TJAL: zero genuino continua zero — nao e "fora do ar" nem retentativa', async () => {
  const nav = new TJALNavigator({ log: () => {}, esperaRetentativaMs: 1 });
  const f = fetchesTJAL(respostaHtml(TELA_ZERO));
  nav._fetchUmaVez = f.fn;
  const r = await nav.buscar({ query: '"zzqq termo que nao existe"' });
  // medido em 01/12/2026: processo inexistente, numero mal formado e termo sem resultado
  // devolvem todos `totais={"A":0}` com a tela de RESULTADO; so a busca sem critério nenhum
  // devolve a tela de consulta.
  assert.deepEqual(r.totais, { A: 0 });
  assert.equal(r.formularioDeVolta, false);
  assert.equal(f.chamadas.length, 1, 'zero do tribunal nao se repete: a resposta veio');
});

test('TJAL: busca sem criterio nenhum segue sendo recusa conhecida, nao "fora do ar"', async () => {
  const nav = new TJALNavigator({ log: () => {}, esperaRetentativaMs: 1 });
  const f = fetchesTJAL(respostaHtml(TELA_CONSULTA));
  nav._fetchUmaVez = f.fn;
  const r = await nav.buscar({});
  assert.equal(r.formularioDeVolta, true, 'nao existe "listar tudo" no cjsg: a recusa e legitima');
  assert.equal(f.chamadas.length, 1, 'sem critério nao ha o que repetir');
});

test('TJAL: intervalo acima de 1 ano continua recusa com aviso, nao "fora do ar"', async () => {
  const nav = new TJALNavigator({ log: () => {}, esperaRetentativaMs: 1 });
  const aviso = TELA_CONSULTA + '<div>A faixa entre data de inicio e data de fim deve ser de no máximo 1 ano</div>';
  const f = fetchesTJAL(respostaHtml(aviso));
  nav._fetchUmaVez = f.fn;
  const r = await nav.buscar({ query: 'dano moral', dataJulgamentoInicio: '01/01/2025', dataJulgamentoFim: '01/01/2026' });
  assert.equal(r.avisoIntervalo, true);
  assert.equal(f.chamadas.length, 1, 'o crawler fatia em janelas: repetir nao resolveria');
});

// TJPA: a sentinela de 03/12/2026 derrubou os tres casos do tribunal na mesma janela de 30 s
// (falha 260 do FFD) com `HTTP 400 for .../buscar: {"message":"Falha ao buscar decisões. Erro:
// ... Index ${elasticsearch.index.jurisprudencia:jurisprudencia-atual} not found."}`. O indice do
// Elasticsearch ficou com o placeholder do Spring sem resolver no deploy DELES: nenhuma busca
// existe, com qualquer filtro, e a propria tela do portal (Chromium, "dano moral" + Pesquisar)
// recebe o mesmo 400 e fica vazia sem avisar o usuario. Como 400 nao casa com nenhuma regra do
// classificador, a falha entrava como `desconhecido` — a UNICA classe que a sentinela nao retenta.
const TJPANavigator = require('../src/TJPANavigator');

const INDICE_SUMIDO = 'Falha ao buscar decisões. Erro: Falha ao buscar decisões: '
  + 'Index ${elasticsearch.index.jurisprudencia:jurisprudencia-atual} not found.';

/** Sequencia de respostas do `_requestUmaVez` (a camada que so entrega `{status, text, json}`). */
const respostasTJPA = (...lista) => {
  const chamadas = [];
  return {
    chamadas,
    fn: async (method, url, body) => {
      chamadas.push({ url, body });
      const r = lista[Math.min(chamadas.length - 1, lista.length - 1)];
      if (r instanceof Error) throw r;
      return { status: r.status, text: JSON.stringify(r.corpo), json: r.corpo };
    },
  };
};

const respostaOk = { status: 200, corpo: { message: 'Sucesso', data: { content: [{ id: 1 }], totalElements: 1 } } };
const respostaIndiceSumido = { status: 400, corpo: { message: INDICE_SUMIDO, data: null } };

test('TJPA: indice ausente vira "TJPA fora do ar", nao "HTTP 400 for ..."', async () => {
  const nav = new TJPANavigator({ log: () => {}, retryDelayMs: 1 });
  const r = respostasTJPA(respostaIndiceSumido);
  nav._requestUmaVez = r.fn;
  await assert.rejects(nav.buscar({ query: 'dano moral' }), (e) => {
    assert.match(e.message, /^TJPA fora do ar: \/bff\/api\/decisoes\/buscar respondeu HTTP 400 em 3 tentativas/);
    assert.match(e.message, /a tela do portal falha igual/);
    assert.match(e.message, /Index \$\{elasticsearch/);
    return true;
  });
  assert.equal(r.chamadas.length, 3, 'o deploy deles pode voltar: repete antes de desistir');
  assert.equal(classificar({
    erro: `TJPA fora do ar: /bff/api/decisoes/buscar respondeu HTTP 400 em 3 tentativas `
      + `(erro do servidor do tribunal; a tela do portal falha igual): ${INDICE_SUMIDO}`,
    rota: null,
  }), 'portal_fora');
  assert.equal(classificar({
    erro: `HTTP 400 for https://jurisprudencia.tjpa.jus.br/bff/api/decisoes/buscar: {"message":"${INDICE_SUMIDO}"}`,
    rota: null,
  }), 'desconhecido', 'o erro cru nao tinha classe util: e por isso que ele foi renomeado');
});

test('TJPA: HTTP 500 passageiro e repetido e a busca segue', async () => {
  const nav = new TJPANavigator({ log: () => {}, retryDelayMs: 1 });
  const r = respostasTJPA({ status: 500, corpo: { message: 'erro interno', data: null } }, respostaOk);
  nav._requestUmaVez = r.fn;
  const data = await nav.buscar({ query: 'dano moral' });
  assert.equal(data.totalElements, 1);
  assert.equal(r.chamadas.length, 2, 'repetiu o 500 uma vez');
  assert.deepEqual(r.chamadas[0].body, r.chamadas[1].body, 'repete o MESMO pedido');
});

test('TJPA: 400 de contrato sobe cru, sem retry e sem "fora do ar"', async () => {
  const nav = new TJPANavigator({ log: () => {}, retryDelayMs: 1 });
  const r = respostasTJPA({ status: 400, corpo: { message: 'sortBy inválido: recentes', data: null } });
  nav._requestUmaVez = r.fn;
  await assert.rejects(nav.buscar({ query: 'dano moral' }), (e) => {
    assert.match(e.message, /^HTTP 400 for /);
    assert.doesNotMatch(e.message, /fora do ar/);
    return true;
  });
  assert.equal(r.chamadas.length, 1, 'pedido nosso errado e contrato: repetir nao muda a resposta');
});

test('TJPA: portal fora do ar nao vira "nao encontrado" na consulta por documento', async () => {
  const nav = new TJPANavigator({ log: () => {}, retryDelayMs: 1 });
  const r = respostasTJPA(respostaIndiceSumido);
  nav._requestUmaVez = r.fn;
  // o laco das duas formas do id (83002 e 999983002) engole a recusa de UMA delas;
  // base fora do ar tem de subir, senao o Checker afirma ausencia de julgado que nao mediu
  await assert.rejects(nav.buscarPorDocumento(83002), (e) => {
    assert.match(e.message, /^TJPA fora do ar: \/bff\/api\/decisoes\/buscar-por-numero-documento/);
    return true;
  });
});

// TJPA, segunda queda: a sentinela de 15 e 16/12/2026 (falha 298 do FFD, 1.7.4) recebeu o mesmo
// HTTP 400 em `/buscar` e em `/buscar-por-numero-processo`, agora com `"... Erro: Falha ao buscar
// decisoes: Request execution cancelled"` — a busca e cancelada no backend DELES em ~0,42 s.
// Medido em 16/12/2026 antes de editar: `{"query":"dano moral"}`, `{}` e o payload EXATO que a
// tela manda recebem os tres o mesmo 400; a propria tela, em Chromium, recebe o mesmo 400 e fica
// vazia; `/filtros` responde 200 com 97 kB na mesma hora. Mensagem nova = nenhuma regra casava,
// e a queda voltava a entrar como `desconhecido`, a unica classe que a sentinela nao retenta.
const BUSCA_CANCELADA = 'Falha ao buscar decisões. Erro: Falha ao buscar decisões: '
  + 'Request execution cancelled';

test('TJPA: busca cancelada no backend deles vira "TJPA fora do ar", nao "HTTP 400 for ..."', async () => {
  const nav = new TJPANavigator({ log: () => {}, retryDelayMs: 1 });
  const r = respostasTJPA({ status: 400, corpo: { message: BUSCA_CANCELADA, data: null } });
  nav._requestUmaVez = r.fn;
  await assert.rejects(nav.buscar({ query: 'dano moral' }), (e) => {
    assert.match(e.message, /^TJPA fora do ar: \/bff\/api\/decisoes\/buscar respondeu HTTP 400 em 3 tentativas/);
    assert.match(e.message, /Request execution cancelled/);
    return true;
  });
  assert.equal(r.chamadas.length, 3, 'cancelamento pode ser passageiro: repete antes de desistir');
  assert.equal(classificar({
    erro: `TJPA fora do ar: /bff/api/decisoes/buscar respondeu HTTP 400 em 3 tentativas `
      + `(erro do servidor do tribunal; a tela do portal falha igual): ${BUSCA_CANCELADA}`,
    rota: null,
  }), 'portal_fora');
  assert.equal(classificar({
    erro: `HTTP 400 for https://jurisprudencia.tjpa.jus.br/bff/api/decisoes/buscar: `
      + `{"message":"${BUSCA_CANCELADA}","data":null}`,
    rota: null,
  }), 'desconhecido', 'era assim que a falha 298 chegava ao painel: sem classe util');
});

test('TJPA: consulta por numero cancelada nao vira "nao encontrado"', async () => {
  const nav = new TJPANavigator({ log: () => {}, retryDelayMs: 1 });
  const r = respostasTJPA({ status: 400, corpo: { message: BUSCA_CANCELADA, data: null } });
  nav._requestUmaVez = r.fn;
  // o Checker afirma ausencia de julgado a partir de uma lista vazia: base que nao respondeu
  // TEM de subir como erro, senao a `jur-verificador` nega um acordao que existe
  await assert.rejects(nav.buscarPorProcesso('0800462-53.2022.8.14.0044'), (e) => {
    assert.match(e.message, /^TJPA fora do ar: \/bff\/api\/decisoes\/buscar-por-numero-processo/);
    return true;
  });
});

test('TJPA: validacao da propria API (numero fora do padrao CNJ) segue sendo contrato, nao queda', async () => {
  const nav = new TJPANavigator({ log: () => {}, retryDelayMs: 1 });
  // mensagem real, medida em 16/12/2026 com `{"numeroprocesso":""}`: mesma moldura da queda,
  // mas e validacao DELES sobre o pedido NOSSO — a fronteira que FALHA_INTERNA guarda
  const r = respostasTJPA({
    status: 400,
    corpo: {
      message: 'Falha ao buscar decisões. Erro: Falha ao buscar decisões: '
        + 'O número de processo deve seguir o padrão CNJ',
      data: null,
    },
  });
  nav._requestUmaVez = r.fn;
  await assert.rejects(nav.buscarPorProcesso(''), (e) => {
    assert.match(e.message, /^HTTP 400 for /);
    assert.doesNotMatch(e.message, /fora do ar/);
    return true;
  });
  assert.equal(r.chamadas.length, 1, 'pedido nosso errado: repetir nao muda a resposta');
});

test('TJPA: envelope com data:null e mensagem de negocio segue sendo erro de API, nao "fora do ar"', async () => {
  const nav = new TJPANavigator({ log: () => {}, retryDelayMs: 1 });
  const r = respostasTJPA({ status: 200, corpo: { message: 'Nenhum critério informado', data: null } });
  nav._requestUmaVez = r.fn;
  await assert.rejects(nav.buscar({ query: '' }), (e) => {
    assert.match(e.message, /^API error: Nenhum critério informado/);
    assert.doesNotMatch(e.message, /fora do ar/);
    return true;
  });
});

// TJPE: a sentinela de 10/12/2026 (04:04 BRT, 1.6.0) recebeu HTTP 503 do roteador OpenShift do
// portal de jurisprudencia — TODA rota do host responde a pagina "Application is not available",
// inclusive `/`, a propria SPA. Sem nome, isso saia como
// `HTTP 503 da API do TJPE (<html>\r\n  <head>...` — 120 caracteres de CSS da pagina de erro —
// e entrava no Kaizen como `desconhecido`, a UNICA classe que a sentinela nao retenta.
// 🔴 O 500 do TJPE ficou DE FORA de proposito: ali e a aplicacao respondendo ao nosso pedido
// (`size=200`, busca sem `tipoSentenca.in`, e o documento ilegivel da ressalva 8 do
// CLAUDE-TJPE.md), e o Crawler depende de receber esse 500 cru para bisectar a pagina.
const TJPENavigator = require('../src/TJPENavigator');
const TJPECrawler = require('../src/TJPECrawler');

const PAGINA_503_OPENSHIFT = `<html>
  <head>
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <style type="text/css">
      body { font-family: "Helvetica Neue", Helvetica, Arial, sans-serif; margin: 2em 1em; }
      h1 { font-size: 28px; font-weight: 400; }
    </style>
  </head>
  <body>
    <div>
      <h1>Application is not available</h1>
      <p>The application is currently not serving requests at this endpoint. It may not have been started or is still starting.</p>
      <div class="alert alert-info">
        <p class="info">Possible reasons you are seeing this page:</p>
        <ul>
          <li><strong>The host doesn't exist.</strong> Make sure the hostname was typed correctly and that a route matching this hostname exists.</li>
          <li><strong>The host exists, but doesn't have a matching path.</strong> Check if the URL path was typed correctly and that the route was created using the desired path.</li>
          <li><strong>Route and path matches, but all pods are down.</strong> Make sure that the resources exposed by this route (pods, services, deployment configs, etc) have at least one pod running.</li>
        </ul>
      </div>
    </div>
  </body>
</html>`;

/** Sequencia de respostas do `_get` (a camada que so entrega `{status, headers, body}`). */
const respostasTJPE = (...lista) => {
  const chamadas = [];
  return {
    chamadas,
    fn: async (path) => {
      chamadas.push(path);
      const [status, body, headers] = lista[Math.min(chamadas.length - 1, lista.length - 1)];
      return { status, headers: headers ?? { 'x-total-count': '1' }, body };
    },
  };
};

const PAGINA_OK = JSON.stringify([{ chave: 'abc', npu: '00569075520238172001' }]);

test('TJPE: HTTP 503 passageiro e repetido e a busca segue', async () => {
  const nav = new TJPENavigator({ log: () => {}, retryDelayMs: 1 });
  const r = respostasTJPE([503, PAGINA_503_OPENSHIFT], [200, PAGINA_OK]);
  nav._get = r.fn;
  const out = await nav.buscar({ 'pesquisaLivre.contains': 'dano moral', 'tipoSentenca.in': 'A,D' }, 0, 100);
  assert.equal(out.itens.length, 1);
  assert.equal(out.total, 1);
  assert.equal(r.chamadas.length, 2, 'repetiu o 503 uma vez');
  assert.equal(r.chamadas[0], r.chamadas[1], 'repete o MESMO pedido');
});

test('TJPE: HTTP 503 persistente vira "TJPE fora do ar" com a mensagem do roteador, sem HTML', async () => {
  const nav = new TJPENavigator({ log: () => {}, retryDelayMs: 1 });
  const r = respostasTJPE([503, PAGINA_503_OPENSHIFT]);
  nav._get = r.fn;
  await assert.rejects(nav.buscar({ 'pesquisaLivre.contains': 'dano moral', 'tipoSentenca.in': 'A,D' }, 0, 100), (e) => {
    assert.match(e.message, /^TJPE fora do ar: \/api\/v1\/jurisprudencias respondeu HTTP 503 em 3 tentativas/);
    assert.match(e.message, /o roteador do portal, não a API/);
    assert.match(e.message, /Application is not available/);
    assert.match(e.message, /not serving requests at this endpoint/);
    assert.doesNotMatch(e.message, /<|DOCTYPE|Helvetica|font-size/, 'nada de HTML nem de CSS na mensagem');
    // a pagina lista TRES causas possiveis e nao escolhe nenhuma: a mensagem nao finge que escolheu
    assert.doesNotMatch(e.message, /all pods are down|host doesn't exist/);
    assert.equal(e.status, 503);
    return true;
  });
  assert.equal(r.chamadas.length, 3);
  // a querystring fica FORA da mensagem: a assinatura do Kaizen nao muda com o termo buscado
  assert.doesNotMatch(
    `TJPE fora do ar: /api/v1/jurisprudencias respondeu HTTP 503 em 3 tentativas`,
    /pesquisaLivre/,
  );
  assert.equal(classificar({
    erro: 'TJPE fora do ar: /api/v1/jurisprudencias respondeu HTTP 503 em 3 tentativas '
      + '(erro do servidor do tribunal; quem responde é o roteador do portal, não a API): '
      + 'Application is not available',
    rota: null,
  }), 'portal_fora');
  assert.equal(classificar({
    erro: 'HTTP 503 da API do TJPE (<html>\r\n  <head>\r\n    <meta name="viewport")',
    rota: null,
  }), 'desconhecido', 'o erro cru nao tinha classe util: e por isso que ele foi renomeado');
});

test('TJPE: 4xx nao e repetido nem chamado de fora do ar', async () => {
  const nav = new TJPENavigator({ log: () => {}, retryDelayMs: 1 });
  const r = respostasTJPE([404, '{"status":404,"title":"Not Found"}']);
  nav._get = r.fn;
  await assert.rejects(nav.processo('123', 'ELETRONICO'), (e) => {
    assert.match(e.message, /^HTTP 404 da API do TJPE/);
    assert.doesNotMatch(e.message, /fora do ar/);
    return true;
  });
  assert.equal(r.chamadas.length, 1, 'pedido nosso errado e contrato: repetir nao muda a resposta');
});

test('TJPE: HTTP 500 da aplicacao sobe cru e na PRIMEIRA tentativa (a bissecao depende disso)', async () => {
  const nav = new TJPENavigator({ log: () => {}, retryDelayMs: 1 });
  const r = respostasTJPE([500, '{"status":500,"title":"Erro ao processar a consulta"}']);
  nav._get = r.fn;
  await assert.rejects(nav.buscar({ 'pesquisaLivre.contains': 'usucapiao', 'tipoSentenca.in': 'A,D' }, 1, 100), (e) => {
    assert.match(e.message, /^HTTP 500 da API do TJPE/);
    assert.doesNotMatch(e.message, /fora do ar/);
    assert.equal(e.status, 500, 'o Crawler bisecta por e.status === 500');
    return true;
  });
  assert.equal(r.chamadas.length, 1, 'repetir o 500 do documento ilegivel so multiplicaria a espera');
});

test('TJPE: 5xx com a pagina do roteador no corpo e queda, mesmo com status 500', () => {
  const { quedaDoTribunal } = TJPENavigator;
  assert.equal(quedaDoTribunal(503, PAGINA_503_OPENSHIFT), true);
  assert.equal(quedaDoTribunal(502, 'Bad Gateway'), true, '502/504 e borda: a API nem foi alcancada');
  assert.equal(quedaDoTribunal(504, 'Gateway Timeout'), true);
  assert.equal(quedaDoTribunal(500, PAGINA_503_OPENSHIFT), true, 'o corpo manda mais que o status');
  assert.equal(quedaDoTribunal(500, '{"title":"Erro ao processar a consulta"}'), false, 'o 500 da aplicacao e nosso pedido');
  assert.equal(quedaDoTribunal(404, PAGINA_503_OPENSHIFT), false, '4xx nunca e queda');
});

test('TJPE: o documento ilegivel continua sendo bisectado, e a queda do portal sobe inteira', async () => {
  // offset 186 em HTTP 500: a pagina de 3 e recuperada em 2 documentos, com aviso
  const navFalso = {
    buscar: async (filtros, page, size) => {
      if (size > 1) throw Object.assign(new Error('HTTP 500 da API do TJPE (ilegivel)'), { status: 500 });
      if (page === 1) throw Object.assign(new Error('HTTP 500 da API do TJPE (ilegivel)'), { status: 500 });
      if (page > 2) return { itens: [], total: 3, saturado: false };
      return { itens: [{ chave: `k${page}`, npu: '00569075520238172001' }], total: 3, saturado: false };
    },
  };
  const c = new TJPECrawler({ navigator: navFalso, log: () => {}, pageSize: 3 });
  const r = await c._buscarPaginaTolerante({}, 0, 3);
  assert.equal(r.itens.length, 2, 'pulou SO o offset ruim');
  assert.equal(c._perdidos, 1);

  // ja a queda do portal nao e documento ilegivel: nao bisecta, sobe inteira
  const navFora = {
    buscar: async () => {
      throw Object.assign(new Error(`${TJPENavigator.FORA_DO_AR}: /api/v1/jurisprudencias respondeu HTTP 503`), { status: 503, portalFora: true });
    },
  };
  const c2 = new TJPECrawler({ navigator: navFora, log: () => {}, pageSize: 3 });
  await assert.rejects(c2._buscarPaginaTolerante({}, 0, 3), /^Error: TJPE fora do ar/);
});

// TJPE, falha 286 do FFD: o 503 do roteador saiu do ar e deu lugar a um 500 da propria
// aplicacao em TODA consulta de busca (`Erro ao processar a consulta.`, text/plain, 3/3,
// inclusive sem filtro), enquanto /api/v1/relatores e /api/v1/classes seguem em 200. A
// bissecao lia os 100 documentos da pagina como "100 ilegiveis" e a busca saia
// success:true/count:0 — zero silencioso. Pagina inteira ilegivel, um por um, e o indice
// de busca que caiu, e isso tem nome: portal_fora.
test('TJPE: pagina inteira em HTTP 500, lida um por um, e queda da busca — nao 100 ilegiveis', async () => {
  const navTudo500 = {
    buscar: async () => {
      throw Object.assign(new Error('HTTP 500 da API do TJPE (Erro ao processar a consulta.)'), { status: 500 });
    },
  };
  const c = new TJPECrawler({ navigator: navTudo500, log: () => {}, pageSize: 3 });
  await assert.rejects(
    c._buscarPaginaTolerante({}, 0, 3),
    (e) => {
      assert.match(e.message, /^TJPE fora do ar: a busca \/api\/v1\/jurisprudencias respondeu HTTP 500 nos 3 documentos da pagina 1/);
      assert.equal(e.portalFora, true, 'tem de chegar ao Kaizen como queda, nao como 500 cru');
      assert.equal(e.status, 500);
      return true;
    },
  );
  assert.ok(!c._perdidos, 'queda da busca nao conta documento perdido: nao se perdeu nada, nao se leu nada');

  // a classe tem de sair portal_fora, senao a sentinela vai procurar seletor quebrado
  const { classificar } = require('../servidor/kaizen/classificar.js');
  const erro = await c._buscarPaginaTolerante({}, 0, 3).then(() => null, (e) => e.message);
  assert.equal(classificar({ erro }), 'portal_fora');
});

test('TJPE: fim do acervo com o ultimo registro ilegivel NAO e queda da busca', async () => {
  // o que separa um caso do outro e ter lido algum documento: aqui o offset 0 responde
  // 200 com acervo vazio (fim), e so o offset 1 esta ilegivel.
  const navFim = {
    buscar: async (filtros, page, size) => {
      if (size > 1) throw Object.assign(new Error('HTTP 500 da API do TJPE (ilegivel)'), { status: 500 });
      if (page === 1) throw Object.assign(new Error('HTTP 500 da API do TJPE (ilegivel)'), { status: 500 });
      return { itens: [], total: 0, saturado: false };
    },
  };
  const c = new TJPECrawler({ navigator: navFim, log: () => {}, pageSize: 3 });
  const r = await c._buscarPaginaTolerante({}, 0, 3);
  assert.deepEqual(r.itens, [], 'acervo vazio continua acervo vazio');
  assert.equal(r.total, 0);
});

test('TJPE: resumoDaPaginaDeErro tira o CSS e a lista de causas possiveis', () => {
  const { resumoDaPaginaDeErro } = TJPENavigator;
  assert.equal(
    resumoDaPaginaDeErro(PAGINA_503_OPENSHIFT),
    'Application is not available — The application is currently not serving requests at this endpoint.',
  );
  assert.equal(resumoDaPaginaDeErro('Service Unavailable'), 'Service Unavailable', 'corpo sem HTML passa direto');
  assert.match(resumoDaPaginaDeErro('<html><body><h1>503</h1><p>outro erro</p></body></html>'), /^503 outro erro$/,
    'pagina desconhecida vira texto, nao HTML');
});
