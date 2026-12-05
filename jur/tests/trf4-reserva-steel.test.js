// Reserva do TRF4 pela Steel (05/12/2026, pedido do Bruno): "usar o steel como backup se a
// primeira request não for". O TRF4 segue operacional; quando o `goto` direto falha, a busca
// troca o Chromium local por uma sessão Steel. SEM REDE: página, CDP e API da Steel são falsos.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const TRF4Crawler = require('../src/TRF4Crawler');
const { classificar } = require('../servidor/kaizen/classificar');

function paginaFalsa(gotoImpl) {
  const p = {
    gotos: 0,
    async goto() { p.gotos++; return gotoImpl(p.gotos); },
    async waitForTimeout() {},
    async waitForSelector() {},
    async evaluate() { return null; },
    locator() { return { count: async () => 1, first() { return this; }, click: async () => {} }; },
    setDefaultTimeout() {},
  };
  return p;
}
const ok = () => ({ status: () => 200 });
const timeout = () => { throw new Error('page.goto: Timeout 18000ms exceeded.'); };
const reset = () => { throw new Error('page.goto: net::ERR_CONNECTION_RESET at https://eproc-jur.trf4.jus.br/'); };

function montar({ direto, steel = ok, configurada = true, abrir } = {}) {
  const estado = { aberturas: 0, liberadas: 0, localFechado: false, conexoes: 0 };
  const paginaSteel = paginaFalsa(steel);
  const crawler = new TRF4Crawler({
    log: () => {},
    reservaConfigurada: () => configurada,
    abrirReserva: abrir ?? (async () => {
      estado.aberturas++;
      return { cdp: 'wss://connect.steel.dev/falso', fechar: async () => { estado.liberadas++; } };
    }),
    conectarCdp: async () => {
      estado.conexoes++;
      return { contexts: () => [{ pages: () => [paginaSteel] }], close: async () => {} };
    },
  });
  const paginaDireta = paginaFalsa(direto);
  crawler.page = paginaDireta;
  crawler.browser = { close: async () => { estado.localFechado = true; } };
  return { crawler, estado, paginaDireta, paginaSteel };
}

test('acesso direto falhou: a busca segue pela Steel e a sessão é liberada no close', async () => {
  const { crawler, estado, paginaDireta, paginaSteel } = montar({ direto: timeout });
  await crawler.navigateToSearch();
  assert.equal(paginaDireta.gotos, 2, 'com reserva, só 2 tentativas diretas (cabe nos 90s do smoke)');
  assert.equal(estado.aberturas, 1);
  assert.equal(estado.localFechado, true, 'o Chromium local é fechado antes de conectar na Steel');
  assert.equal(paginaSteel.gotos, 1);
  assert.equal(crawler.page, paginaSteel, 'o resto da busca roda na página da Steel');
  assert.equal(estado.liberadas, 0, 'a sessão fica aberta enquanto a busca corre');
  await crawler.close();
  assert.equal(estado.liberadas, 1);
  await crawler.close();
  assert.equal(estado.liberadas, 1, 'liberar duas vezes não é necessário nem acontece');
});

test('acesso direto funcionou: a Steel não é tocada', async () => {
  const { crawler, estado, paginaDireta } = montar({ direto: ok });
  await crawler.navigateToSearch();
  await crawler.close();
  assert.equal(paginaDireta.gotos, 1);
  assert.equal(estado.aberturas, 0);
  assert.equal(estado.liberadas, 0);
});

test('sem navegador remoto configurado: comportamento de antes (3 tentativas, mesma mensagem)', async () => {
  const { crawler, estado, paginaDireta } = montar({ direto: timeout, configurada: false });
  await assert.rejects(crawler.navigateToSearch(), (e) => {
    assert.match(e.message, /^TRF4 fora do ar após 3 tentativas: page\.goto: Timeout 18000ms exceeded/);
    assert.doesNotMatch(e.message, /Steel/);
    return true;
  });
  assert.equal(paginaDireta.gotos, 3);
  assert.equal(estado.aberturas, 0);
});

test('a reserva também falhou: a classe continua a da rota direta e a sessão é liberada', async () => {
  for (const [direto, classe] of [[timeout, 'portal_fora'], [reset, 'bloqueio_ip']]) {
    const { crawler, estado } = montar({ direto, steel: timeout });
    await assert.rejects(crawler.navigateToSearch(), (e) => {
      assert.match(e.message, /A reserva pela Steel também não carregou o portal\.$/);
      assert.equal(classificar({ erro: e.message, rota: 'local' }), classe);
      return true;
    });
    await crawler.close();
    assert.equal(estado.liberadas, 1, 'a sessão Steel é liberada mesmo com falha');
  }
});

test('a Steel não abriu sessão: o texto do fornecedor não contamina a classe', async () => {
  const { crawler } = montar({
    direto: timeout,
    abrir: async () => { throw new Error('Nenhum navegador remoto disponível (Steel: HTTP 403).'); },
  });
  await assert.rejects(crawler.navigateToSearch(), (e) => {
    assert.doesNotMatch(e.message, /403|Nenhum navegador remoto/);
    assert.equal(classificar({ erro: e.message, rota: 'local' }), 'portal_fora');
    return true;
  });
  await crawler.close();
});

test('reserva só existe com chave da Steel e fora da rota remota', () => {
  const salvo = { ...process.env };
  try {
    delete process.env.STEEL_API_KEY;
    delete process.env.JUR_BROWSER_CDP;
    assert.equal(TRF4Crawler.reservaConfigurada(), false, 'sem chave, sem reserva');
    process.env.STEEL_API_KEY = 'chave-falsa';
    process.env.JUR_NAVEGADOR_REMOTO = 'kernel'; // a reserva do TRF4 é a Steel, independente da ordem
    assert.equal(TRF4Crawler.reservaConfigurada(), true);
    process.env.JUR_BROWSER_CDP = 'wss://ja-remoto';
    assert.equal(TRF4Crawler.reservaConfigurada(), false, 'já no navegador remoto, não há para onde cair');
  } finally {
    for (const k of ['STEEL_API_KEY', 'JUR_BROWSER_CDP', 'JUR_NAVEGADOR_REMOTO']) {
      if (k in salvo) process.env[k] = salvo[k]; else delete process.env[k];
    }
  }
});

test('abrirReservaSteel usa o helper do servidor: sem proxy, com resolvedor, release no fechar', async () => {
  const salvoFetch = globalThis.fetch;
  const salvoChave = process.env.STEEL_API_KEY;
  const chamadas = [];
  globalThis.fetch = async (url, init) => {
    chamadas.push({ url, body: init.body ? JSON.parse(init.body) : null });
    const corpo = url.endsWith('/v1/sessions') ? { id: 'sessao-teste' } : {};
    return { ok: true, status: 200, text: async () => JSON.stringify(corpo) };
  };
  process.env.STEEL_API_KEY = 'chave-falsa';
  try {
    const sessao = await TRF4Crawler.abrirReservaSteel();
    assert.match(sessao.cdp, /^wss:\/\/connect\.steel\.dev\?.*sessionId=sessao-teste$/);
    assert.equal(chamadas.length, 1);
    assert.deepEqual(
      { useProxy: chamadas[0].body.useProxy, solveCaptcha: chamadas[0].body.solveCaptcha },
      { useProxy: false, solveCaptcha: true });
    await sessao.fechar();
    assert.equal(chamadas.length, 2);
    assert.equal(chamadas[1].url, 'https://api.steel.dev/v1/sessions/sessao-teste/release');
  } finally {
    globalThis.fetch = salvoFetch;
    if (salvoChave === undefined) delete process.env.STEEL_API_KEY; else process.env.STEEL_API_KEY = salvoChave;
  }
});
