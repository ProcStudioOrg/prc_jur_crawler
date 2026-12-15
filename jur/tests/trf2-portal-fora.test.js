// TRF2: conexão que o tribunal aceita e não atende tem de dizer que a queda é DELE.
//
// A sentinela pegou a falha 291 do FFD três vezes em 13/12/2026 (07:02, 07:04 e 07:06),
// sempre com o erro cru do Node `Client network socket disconnected before secure TLS
// connection was established` — na busca por período de publicação e na consulta por
// número. Medido às 15h do mesmo dia, desta máquina e do h2 (duas redes independentes):
// o TCP de `eproc.trf2.jus.br:443` abre, o ClientHello sai e o servidor fica mudo por
// 25–37 s até o EOF; `www.trf2.jus.br` e a porta 80 fazem o mesmo. É o front-end do
// tribunal fora, não o nosso IP barrado.
//
// O que estava quebrado era a reação: a mensagem crua não casa padrão nenhum de
// `classificar.js` e caía em `desconhecido` — a ÚNICA classe fora de `RETENTAR` na
// sentinela —, então queda do tribunal abria card de conserto com seletor nenhum a
// procurar.
//
// Tudo offline: `https.request` trocado por uma sequência de respostas/erros.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const TRF2Navigator = require('../src/TRF2Navigator');
const { classificar } = require('../servidor/kaizen/classificar');

/** A frase exata que o Node escreve quando o TLS morre no handshake. */
const ERRO_TLS = 'Client network socket disconnected before secure TLS connection was established';

// Um card no formato do módulo `eproc-jur` (o mesmo do TRF4/TJSC), só com o necessário.
const HTML_OK = '<input id="hdnTotalResultado" value="7" />'
  + '<div class="card mb-3 resultadoItem" id="resultado1">'
  + '<a class="numero-processo" href="/eproc/x">5012650-88.2026.4.02.0000/TRF2<span>APELAÇÃO CÍVEL</span></a>'
  + '<div class="resLabel">UF</div><div class="resValue">RJ</div>'
  + '</div>';

const HTML_503 = '<html><body><h1>Service Unavailable</h1></body></html>';

/**
 * Troca `https.request` por uma sequência de desfechos (o último repete).
 * Cada item é `['erro', <mensagem>, <code>]` ou `['http', <status>, <corpo>]`.
 * Devolve `{ chamadas, restaurar }`.
 */
function stub(...lista) {
  const chamadas = [];
  const original = https.request;
  https.request = (url, opts, cb) => {
    chamadas.push(String(url));
    const desfecho = lista[Math.min(chamadas.length - 1, lista.length - 1)];
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.write = () => true;
    req.destroy = () => {};
    req.end = () => {
      setImmediate(() => {
        if (desfecho[0] === 'erro') {
          const err = new Error(desfecho[1]);
          if (desfecho[2]) err.code = desfecho[2];
          req.emit('error', err);
          return;
        }
        const res = new EventEmitter();
        res.statusCode = desfecho[1];
        res.headers = {};
        cb(res);
        res.emit('data', Buffer.from(desfecho[2], 'latin1'));
        res.emit('end');
      });
    };
    return req;
  };
  return { chamadas, restaurar: () => { https.request = original; } };
}

const navegador = (extra = {}) => new TRF2Navigator({ log: () => {}, retryDelayMs: 1, ...extra });

test('TRF2: EOF no handshake TLS persistente vira "TRF2 fora do ar", com o host e a causa', async () => {
  const s = stub(['erro', ERRO_TLS, 'ECONNRESET']);
  try {
    await assert.rejects(
      navegador().pesquisar({ query: 'dano-moral' }),
      (err) => {
        assert.match(err.message, /^TRF2 fora do ar: eproc\.trf2\.jus\.br aceitou a conexão e não respondeu em 3 tentativas/);
        assert.match(err.message, /secure TLS connection was established/, 'a causa crua continua na mensagem');
        return true;
      },
    );
    assert.equal(s.chamadas.length, 3, 'três tentativas: a original e duas retentativas');
  } finally { s.restaurar(); }
});

test('TRF2: a queda é classificada portal_fora — e o texto antigo caía em desconhecido', async () => {
  const s = stub(['erro', ERRO_TLS, 'ECONNRESET']);
  try {
    await navegador({ retries: 0 }).pesquisar({ query: 'x' }).then(
      () => assert.fail('devia rejeitar'),
      (err) => {
        assert.equal(classificar({ erro: err.message }), 'portal_fora');
        // a regressão que este conserto fecha: a mensagem crua da sentinela de 13/12
        assert.equal(classificar({ erro: ERRO_TLS }), 'desconhecido');
      },
    );
  } finally { s.restaurar(); }
});

test('TRF2: queda passageira é retentada e a busca segue — sem ruído no painel', async () => {
  const s = stub(['erro', ERRO_TLS, 'ECONNRESET'], ['http', 200, HTML_OK]);
  try {
    const out = await navegador().pesquisar({ query: 'dano-moral' });
    assert.equal(out.total, 7);
    assert.equal(out.estado, 'itens');
    assert.equal(s.chamadas.length, 2);
    assert.equal(s.chamadas[0], s.chamadas[1], 'repete o MESMO pedido');
  } finally { s.restaurar(); }
});

test('TRF2: HTTP 5xx persistente também é queda dele, e a mensagem diz a rota', async () => {
  const s = stub(['http', 503, HTML_503]);
  try {
    await assert.rejects(
      navegador().pesquisar({ query: 'x' }),
      /^Error: TRF2 fora do ar: listar_resultados respondeu HTTP 503 em 3 tentativas \(erro do servidor do tribunal\)$/,
    );
    assert.equal(s.chamadas.length, 3);
  } finally { s.restaurar(); }
});

test('TRF2: o prazo nosso estourado conta como não-resposta do servidor', async () => {
  const s = stub(['erro', `Timeout de 60000ms em ${TRF2Navigator.LIST_URL}`]);
  try {
    await navegador({ retries: 0 }).pesquisar({ query: 'x' }).then(
      () => assert.fail('devia rejeitar'),
      (err) => {
        assert.match(err.message, /^TRF2 fora do ar: eproc\.trf2\.jus\.br aceitou a conexão e não respondeu em 1 tentativa/);
        assert.equal(classificar({ erro: err.message }), 'portal_fora');
      },
    );
  } finally { s.restaurar(); }
});

test('TRF2: 4xx não é repetido nem chamado de fora do ar — é contrato nosso', async () => {
  const s = stub(['http', 400, 'campo inválido']);
  try {
    await assert.rejects(navegador().pesquisar({ query: 'x' }), /^Error: HTTP 400 em https:\/\/eproc\.trf2\.jus\.br\//);
    assert.equal(s.chamadas.length, 1, 'uma tentativa só');
    assert.notEqual(classificar({ erro: `HTTP 400 em ${TRF2Navigator.LIST_URL}` }), 'portal_fora');
  } finally { s.restaurar(); }
});

test('TRF2: recusa imediata e DNS NÃO viram "fora do ar" — são os dois casos ambíguos', async () => {
  // ECONNREFUSED tem a cara de bloqueio do nosso egresso; ENOTFOUND tem a cara de host
  // APOSENTADO (foi assim que `juris.trf2.jus.br` saiu do ar). Chamar os dois de queda do
  // tribunal esconderia um bloqueio e a próxima migração.
  assert.equal(TRF2Navigator.naoAtendeu({ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 177.47.101.170:443' }), false);
  assert.equal(TRF2Navigator.naoAtendeu({ code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND juris.trf2.jus.br' }), false);
  assert.equal(TRF2Navigator.naoAtendeu({ code: 'ECONNRESET', message: ERRO_TLS }), true);

  const s = stub(['erro', 'getaddrinfo ENOTFOUND juris.trf2.jus.br', 'ENOTFOUND']);
  try {
    await assert.rejects(navegador({ retries: 0 }).pesquisar({ query: 'x' }),
      /^Error: getaddrinfo ENOTFOUND juris\.trf2\.jus\.br$/);
  } finally { s.restaurar(); }
});

test('TRF2: a consulta por número do Checker nomeia a mesma queda (é por ali que a sentinela entrou)', async () => {
  const TRF2Checker = require('../src/TRF2Checker');
  const s = stub(['erro', ERRO_TLS, 'ECONNRESET']);
  try {
    const checker = new TRF2Checker({ log: () => {}, navigator: navegador({ retries: 0 }) });
    await assert.rejects(checker.consultarProcesso('5012650-88.2026.4.02.0000'), /^Error: TRF2 fora do ar: /);
  } finally { s.restaurar(); }
});

test('TRF2: a espera entre retentativas cresce', async () => {
  const s = stub(['erro', ERRO_TLS, 'ECONNRESET'], ['erro', ERRO_TLS, 'ECONNRESET'], ['http', 200, HTML_OK]);
  try {
    const t0 = Date.now();
    const out = await navegador({ retries: 2, retryDelayMs: 30 }).pesquisar({ query: 'x' });
    const gasto = Date.now() - t0;
    assert.equal(out.total, 7);
    assert.ok(gasto >= 90, `esperou 30ms + 60ms (gastou ${gasto}ms)`);
  } finally { s.restaurar(); }
});
