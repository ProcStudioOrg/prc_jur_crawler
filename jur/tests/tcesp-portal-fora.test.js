// TCE-SP: o prazo do crawler tem de CABER no orçamento de quem o chama.
//
// A sentinela de 05/12/2026 (falha 281 do FFD) recebeu `timeout apos 180000ms` — o prazo do
// EXECUTOR, sem tribunal, sem caminho e sem dono. A conta era essa: 3 tentativas x 60.000 ms
// = 180 s, exatamente o orçamento da sentinela. Com o portal travado, o executor matava o
// processo ANTES de o Navigator ter chance de dizer o que viu, e o Kaizen classificava
// `timeout` — "busca lenta nossa" — em vez de `portal_fora`, "o portal não respondeu".
//
// Medido em 06/12/2026: a busca completa com trechos responde em 2,7 s e a consulta por
// número (busca + detalhe) em 4,5 s. Daí 30 s por pedido: 10x de folga, pior caso em ~94 s.
//
// Tudo offline: servidor mudo para o prazo de verdade, `_comRetentativa` trocado para o resto.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const TCESPNavigator = require('../src/TCESPNavigator');
const { requisitar, TIMEOUT_MS, TIMEOUT_PDF_MS } = require('../src/TCESPNavigator');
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

/** Sequência de respostas; 'timeout' finge o prazo estourado como `requisitar` o marca. */
const respostas = (...lista) => {
  const chamadas = [];
  return {
    chamadas,
    fn: async () => {
      chamadas.push(1);
      const r = lista[Math.min(chamadas.length - 1, lista.length - 1)];
      if (r === 'timeout') {
        const e = new Error(`o TCE-SP não respondeu em ${TIMEOUT_MS}ms: /jurisprudencia/pesquisar`);
        e.timeoutDeRede = true;
        e.caminho = '/jurisprudencia/pesquisar';
        e.prazoMs = TIMEOUT_MS;
        throw e;
      }
      return r;
    },
  };
};

test('TCE-SP: o prazo estourado chega marcado e com o caminho, nao como "timeout" pelado', async () => {
  const mudo = await servidorMudo();
  try {
    const t0 = Date.now();
    await assert.rejects(
      requisitar('127.0.0.1', '/jurisprudencia/pesquisar', 'q=1', { timeout: 300, porta: mudo.porta }),
      (e) => {
        assert.match(e.message, /o TCE-SP não respondeu em 300ms: \/jurisprudencia\/pesquisar/);
        assert.equal(e.timeoutDeRede, true, 'sem a marca, `_comRetentativa` nao sabe nomear');
        assert.equal(e.prazoMs, 300);
        return true;
      },
    );
    assert.ok(Date.now() - t0 < 5000);
  } finally { await mudo.fechar(); }
});

test('TCE-SP: prazo estourado passageiro e repetido e a busca segue', async () => {
  const nav = new TCESPNavigator({ esperaMs: 1 });
  const r = respostas('timeout', { status: 200, html: '<html>ok</html>' });
  const out = await nav._comRetentativa(r.fn, '/jurisprudencia/pesquisar');
  assert.equal(out.status, 200);
  assert.equal(r.chamadas.length, 2, 'repetiu o prazo estourado uma vez');
});

test('TCE-SP: prazo estourado em todas as tentativas vira "TCE-SP fora do ar" com o caminho', async () => {
  const nav = new TCESPNavigator({ esperaMs: 1 });
  const r = respostas('timeout');
  await assert.rejects(nav._comRetentativa(r.fn, '/jurisprudencia/pesquisar'), (e) => {
    assert.match(e.message, /^TCE-SP fora do ar: \/jurisprudencia\/pesquisar não respondeu em 30000ms em 3 tentativas/);
    assert.match(e.message, /erro do servidor do tribunal/);
    assert.doesNotMatch(e.message, /^timeout$/);
    return true;
  });
  assert.equal(r.chamadas.length, 3);
  assert.equal(classificar({ erro: `TCE-SP fora do ar: /jurisprudencia/pesquisar não respondeu em ${TIMEOUT_MS}ms em 3 tentativas (erro do servidor do tribunal).`, rota: 'local' }), 'portal_fora');
});

test('TCE-SP: 5xx persistente na busca tambem e "fora do ar", nao "HTTP 503 na busca"', async () => {
  const nav = new TCESPNavigator({ esperaMs: 1 });
  nav._comRetentativa = async () => ({ status: 503, html: '<html>Service Unavailable</html>' });
  await assert.rejects(nav.pesquisar({ termo: 'licitacao' }), (e) => {
    assert.match(e.message, /^TCE-SP fora do ar: \/jurisprudencia\/pesquisar respondeu HTTP 503 em 3 tentativas/);
    assert.equal(e.status, 503);
    return true;
  });
});

test('TCE-SP: 4xx continua erro de contrato nosso, nunca "fora do ar"', async () => {
  const nav = new TCESPNavigator({ esperaMs: 1 });
  nav._comRetentativa = async () => ({ status: 400, html: '<html>Bad Request</html>' });
  await assert.rejects(nav.pesquisar({ termo: 'x' }), (e) => {
    assert.match(e.message, /^HTTP 400 na busca do TCE-SP \(data em formato invalido/);
    assert.doesNotMatch(e.message, /fora do ar/);
    return true;
  });
});

// A regressão que causou a falha 281 foi aritmética, não lógica: o orçamento do crawler
// (tentativas x prazo + esperas) não cabia nos 180 s da sentinela. Este teste trava a conta.
test('TCE-SP: o pior caso do crawler cabe no orcamento de 180 s do chamador', () => {
  const nav = new TCESPNavigator();
  const pior = nav.tentativas * TIMEOUT_MS + nav.esperaMs * (1 + 2 + 3);
  assert.ok(pior < 180000, `pior caso ${pior}ms precisa caber em 180000ms`);
  // O PDF tem prazo próprio e maior, mas a mesma conta precisa fechar.
  const piorPdf = nav.tentativas * TIMEOUT_PDF_MS + nav.esperaMs * (1 + 2 + 3);
  assert.ok(piorPdf < 180000, `pior caso do PDF ${piorPdf}ms precisa caber em 180000ms`);
});
