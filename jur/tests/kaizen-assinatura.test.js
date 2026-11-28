const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sanitizar, normalizarErro, montarAssinatura } = require('../servidor/kaizen/assinatura');
const { classificar, rotaDoNavegador } = require('../servidor/kaizen/classificar');

test('timeout do Playwright em locator: classe seletor, numeros viram #', () => {
  const erro = "locator.click: Timeout 30000ms exceeded.\nCall log:\n  - waiting for locator('#resultado')";
  assert.equal(classificar({ erro, rota: 'local' }), 'seletor');
  assert.equal(normalizarErro(erro), "locator.click: timeout #ms exceeded. waiting for locator('#resultado')");
});
test('timeout do executor vence o seletor', () => {
  assert.equal(classificar({ erro: 'timeout apos 600000ms', rota: 'local' }), 'timeout');
});
test('timeout dos Navigators tambem e timeout, com acento e com URL', () => {
  // Sem isso a falha vira 'desconhecido' e a sentinela nao retenta nem abre o disjuntor.
  assert.equal(classificar({ erro: 'Timeout após 60000ms: https://acordaos.economia.gov.br/solr', rota: 'local' }), 'timeout');
  assert.equal(classificar({ erro: 'Timeout após 30000ms (STF)', rota: 'remoto' }), 'timeout');
  assert.equal(classificar({ erro: 'timeout apos 180000 ms', rota: 'local' }), 'timeout');
  assert.equal(classificar({ erro: 'timeout apos 60000ms. No MapJuris isso quase sempre e JANELA DE DATA', rota: 'local' }), 'timeout');
  assert.equal(classificar({ erro: 'falha ao buscar: Timeout após 60000ms', rota: 'local' }), 'timeout');
  // redacoes reais que estavam caindo em 'desconhecido' no painel do FFD
  assert.equal(classificar({ erro: 'timeout em /search/varios_parametros/', rota: 'local' }), 'timeout');
  assert.equal(classificar({ erro: 'timeout falando com o graphql do TJBA', rota: 'local' }), 'timeout');
  assert.equal(classificar({ erro: 'timeout de 30000ms em /jurisprudences/search', rota: 'local' }), 'timeout');
  assert.equal(classificar({ erro: 'http 500 em {"timestamp":"2026-11-10T03:00:00"}', rota: 'local' }), 'desconhecido');
  // o call log do Playwright continua vencendo: o seletor diz mais do que o estouro
  assert.equal(classificar({ erro: "locator.click: Timeout 30000ms exceeded.\nCall log:\n  - waiting for locator('#x')", rota: 'local' }), 'seletor');
});
test('403 na rota local e bloqueio_ip; na remota e fornecedor_remoto', () => {
  assert.equal(classificar({ erro: 'page.goto: net::ERR_HTTP2_PROTOCOL_ERROR at https://web.trf3.jus.br/x', rota: 'local' }), 'bloqueio_ip');
  assert.equal(classificar({ erro: 'HTTP 403', rota: 'remoto' }), 'fornecedor_remoto');
  assert.equal(classificar({ erro: 'Nenhum navegador remoto disponível (Kernel: HTTP 500).', rota: null }), 'fornecedor_remoto');
});
test('captcha da pausa assistida', () => {
  assert.equal(classificar({ erro: 'O prazo para resolver o CAPTCHA expirou. Inicie uma nova busca.', rota: 'remoto' }), 'captcha');
});
test('portal fora do ar (CARF sem conexao, TCE-BA com HTTP 500 persistente) e portal_fora, nao desconhecido', () => {
  assert.equal(classificar({ erro: 'CARF fora do ar: acordaos.economia.gov.br:443 não completou a conexão em 15000ms', rota: null }), 'portal_fora');
  assert.equal(classificar({ erro: 'CARF fora do ar: acordaos.economia.gov.br:443 recusou a conexão (ECONNREFUSED)', rota: null }), 'portal_fora');
  const tceba = 'TCE-BA fora do ar: obterDecisoes respondeu HTTP 500 em 3 tentativas (erro do servidor do tribunal; a tela do portal falha igual): AmbienteException: Problemas técnicos impediram a execução da ação solicitada.';
  assert.equal(classificar({ erro: tceba, rota: null }), 'portal_fora');
  // mesma assinatura em noites diferentes
  assert.equal(montarAssinatura({ tribunal: 'tceba', classe: 'portal_fora', passo: '', erro: tceba }),
    montarAssinatura({ tribunal: 'tceba', classe: 'portal_fora', passo: '', erro: tceba.replace('3 tentativas', '4 tentativas') }));
  // HTTP 403 em rota local continua bloqueio de IP, mesmo que alguem escreva "fora do ar"
  assert.equal(classificar({ erro: 'HTTP 403 — parece fora do ar', rota: 'local' }), 'bloqueio_ip');
});
test('erro qualquer e desconhecido', () => {
  assert.equal(classificar({ erro: 'Cannot read properties of undefined', rota: 'local' }), 'desconhecido');
});
test('sem acento, sem URL, mesma assinatura para numeros diferentes', () => {
  assert.equal(normalizarErro('Não foi possível conectar ao navegador remoto.'), 'nao foi possivel conectar ao navegador remoto.');
  const a = montarAssinatura({ tribunal: 'trf4', classe: 'seletor', passo: '', erro: 'Timeout 30000ms exceeded' });
  const b = montarAssinatura({ tribunal: 'trf4', classe: 'seletor', passo: '', erro: 'Timeout 45000ms exceeded' });
  assert.equal(a, b);
  assert.equal(a, 'trf4|seletor|desconhecido|timeout #ms exceeded');
  assert.ok(montarAssinatura({ tribunal: 't', classe: 'c', passo: 'p', erro: 'x'.repeat(500) }).length <= 200);
});
test('segredo nunca sobrevive (Review Focus 4)', () => {
  const erro = 'connect wss://connect.steel.dev?apiKey=SEGREDO1&sessionId=abc falhou; Authorization: Bearer SEGREDO2; https://x.br/a?token=SEGREDO3';
  for (const s of [sanitizar(erro), normalizarErro(erro)]) assert.doesNotMatch(s, /SEGREDO/);
  assert.match(sanitizar('https://x.br/a/b?q=1'), /https:\/\/x\.br\/a\/b(?!\?)/);
});
test('rota pelo rotulo do navegador', () => {
  assert.equal(rotaDoNavegador('Servidor ProcStudio'), 'local');
  assert.equal(rotaDoNavegador('Steel (reserva)'), 'remoto');
  assert.equal(rotaDoNavegador(null), null);
});
test('segredo em JSON, cabecalho e cookie tambem some', () => {
  const casos = [
    '{"apiKey":"SEGREDO1","x":1}', '{"token": "SEGREDO1"}', "{'secret':'SEGREDO1'}", '{"password": SEGREDO1}',
    'Authorization: Bearer SEGREDO1', 'authorization: Basic SEGREDO1', 'x-webhook-token: SEGREDO1',
    'Cookie: sid=SEGREDO1; outro=SEGREDO1', 'x-api-key: SEGREDO1',
  ];
  for (const c of casos) for (const s of [sanitizar(c), normalizarErro(`falhou ${c}`), montarAssinatura({ tribunal: 't', classe: 'c', passo: 'p', erro: c })]) {
    assert.doesNotMatch(s, /SEGREDO/i, c);
  }
});
test('montarAssinatura tolera tribunal/classe/passo indefinidos', () => {
  assert.equal(montarAssinatura({ erro: 'x' }), 'desconhecido|desconhecido|desconhecido|x');
});
test('segredo com chave generica (aspas ou nao, : ou =) some', () => {
  const casos = [
    '{"cookie":"sid=SEGREDO1"}', '{"authorization":"SEGREDO1"}', '{"Authorization":"Basic SEGREDO1"}',
    '{"x-api-key":"SEGREDO1"}', 'token: SEGREDO1', 'apiKey: SEGREDO1', '{apiKey: "SEGREDO1"}',
    'access_token=SEGREDO1', 'Proxy-Authorization: Basic SEGREDO1', 'Set-Cookie: sid=SEGREDO1',
  ];
  for (const c of casos) assert.doesNotMatch(sanitizar(c), /SEGREDO/, c);
});
test('cookie nao engole texto que vem depois dele', () => {
  const s = sanitizar('Cookie: sid=SEGREDO1; outro=SEGREDO2; erro: timeout');
  assert.doesNotMatch(s, /SEGREDO/);
  assert.match(s, /erro: timeout/);
});

test('chave crua solta no texto, sem nome de campo, some pelo prefixo do fornecedor', () => {
  const cruas = [
    'sk-ant-api03-AbCdEfGhIjKlMnOpQrSt_uv',
    'sk-proj0123456789abcdefXYZ',
    'lin_api_0123456789abcdefghijKLMN',
    'ghp_0123456789abcdefghijKLMNOP',
    'gho_0123456789abcdefghijKLMNOP',
    'ffd_wh_0123456789abcdefghij-_KL',
    'xoxb-1234567890-abcdefghij',
  ];
  for (const k of cruas) {
    const s = sanitizar(`falhou com ${k} no meio`);
    assert.equal(s, 'falhou com [redigido] no meio', k);
  }
  // prefixo sem corpo de chave não é segredo
  assert.equal(sanitizar('task-runner e sk-curto'), 'task-runner e sk-curto');
});
