const assert = require('node:assert');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const { describe, it, mock, afterEach } = require('node:test');
const datajudKey = require('../src/datajudKey');

const NOVA = 'TXpyMllLSUJIOW84aDU4bldtY2M6ZnQxaTN0WkxRcENaanQzWU9aRGw2dw==';
const OUTRA = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo6MDEyMzQ1Njc4OQ==';

// Trecho real da wiki do CNJ (datajud-wiki.cnj.jus.br/api-publica/acesso/), dez/2026.
const HTML_WIKI = '<p>Para incorporar a API Key em suas requisições, utilize o formato '
  + '&quot;Authorization: APIKey <!-- -->[Chave Pública]<!-- -->&quot; no cabeçalho da requisição.</p>'
  + '<ul><li><strong>APIKey atual</strong>:<ul><li>Authorization: APIKey <strong>'
  + `${NOVA}</strong></li></ul></li></ul></div></article>`;

function respostaWiki(html, status = 200) {
  return { ok: status === 200, status, text: async () => html };
}

function gerenciador({ env = {}, html = HTML_WIKI, relogio } = {}) {
  const chamadas = [];
  let t = 0;
  const g = datajudKey.criar({
    env,
    agora: relogio ?? (() => t),
    fetch: async (url) => { chamadas.push(url); return respostaWiki(html); },
  });
  return { g, chamadas, avancar: (ms) => { t += ms; } };
}

describe('datajudKey: extração da chave', () => {
  it('extrai a chave do HTML da wiki, ignorando tags e o exemplo [Chave Pública]', () => {
    assert.strictEqual(datajudKey.extrairChave(HTML_WIKI), NOVA);
  });

  it('devolve null quando a página não tem chave', () => {
    assert.strictEqual(datajudKey.extrairChave('<p>Authorization: APIKey [Chave Pública]</p>'), null);
    assert.strictEqual(datajudKey.extrairChave(''), null);
  });

  it('a chave padrão é a publicada atualmente', () => {
    assert.strictEqual(datajudKey.CHAVE_PADRAO, NOVA);
  });
});

describe('datajudKey: precedência', () => {
  it('DATAJUD_API_KEY vence a chave renovada e a padrão', async () => {
    const { g } = gerenciador({ env: { DATAJUD_API_KEY: 'env-key' }, html: `APIKey ${OUTRA}` });
    assert.strictEqual(g.current(), 'env-key');
    await g.refreshOn401('env-key');
    assert.strictEqual(g.current(), 'env-key');
  });

  it('sem env usa a padrão; depois de renovar usa a renovada', async () => {
    const { g } = gerenciador({ html: `APIKey <strong>${OUTRA}</strong>` });
    assert.strictEqual(g.current(), datajudKey.CHAVE_PADRAO);
    assert.strictEqual(await g.refreshOn401(), true);
    assert.strictEqual(g.current(), OUTRA);
  });
});

describe('datajudKey: renovação', () => {
  it('devolve false quando a wiki traz a mesma chave', async () => {
    const { g, chamadas } = gerenciador();
    assert.strictEqual(await g.refreshOn401(NOVA), false);
    assert.strictEqual(chamadas.length, 1);
  });

  it('renovações simultâneas dividem uma única busca', async () => {
    const { g, chamadas } = gerenciador({ html: `APIKey ${OUTRA}` });
    const r = await Promise.all([g.refreshOn401(), g.refreshOn401(), g.refreshOn401()]);
    assert.deepStrictEqual(r, [true, true, true]);
    assert.strictEqual(chamadas.length, 1);
  });

  it('no máximo uma busca a cada 10 min', async () => {
    const { g, chamadas, avancar } = gerenciador();
    await g.refreshOn401(NOVA);
    avancar(60 * 1000);
    assert.strictEqual(await g.refreshOn401(NOVA), false);
    assert.strictEqual(chamadas.length, 1);
    avancar(datajudKey.INTERVALO_MINIMO_MS);
    await g.refreshOn401(NOVA);
    assert.strictEqual(chamadas.length, 2);
  });

  it('falha da wiki não lança: devolve false', async () => {
    const g = datajudKey.criar({ env: {}, fetch: async () => { throw new Error('rede'); } });
    assert.strictEqual(await g.refreshOn401(), false);
    const g2 = datajudKey.criar({ env: {}, fetch: async () => respostaWiki('', 503) });
    assert.strictEqual(await g2.refreshOn401(), false);
  });
});

describe('datajudKey: comChave', () => {
  const executor = (aceita) => {
    const usadas = [];
    const fn = async (chave) => {
      usadas.push(chave);
      if (chave !== aceita) throw datajudKey.erroHttp(401, 'api key has been invalidated');
      return 'ok';
    };
    return { fn, usadas };
  };

  it('no 401 renova e repete uma única vez', async () => {
    const { g, chamadas } = gerenciador({ html: `APIKey ${OUTRA}` });
    const { fn, usadas } = executor(OUTRA);
    assert.strictEqual(await g.comChave(fn), 'ok');
    assert.deepStrictEqual(usadas, [datajudKey.CHAVE_PADRAO, OUTRA]);
    assert.strictEqual(chamadas.length, 1);
  });

  it('repete só uma vez mesmo se a chave nova também der 401', async () => {
    const { g } = gerenciador({ html: `APIKey ${OUTRA}` });
    const { fn, usadas } = executor('nenhuma');
    await assert.rejects(g.comChave(fn), { statusCode: 401 });
    assert.strictEqual(usadas.length, 2);
  });

  it('não renova quando a wiki traz a mesma chave', async () => {
    const { g } = gerenciador();
    const { fn, usadas } = executor('nenhuma');
    await assert.rejects(g.comChave(fn), { statusCode: 401 });
    assert.strictEqual(usadas.length, 1);
  });

  it('chave explícita ou DATAJUD_API_KEY: sem renovação', async () => {
    const { g, chamadas } = gerenciador({ html: `APIKey ${OUTRA}` });
    const a = executor(OUTRA);
    await assert.rejects(g.comChave(a.fn, 'explicita'), { statusCode: 401 });
    assert.deepStrictEqual(a.usadas, ['explicita']);

    const comEnv = gerenciador({ env: { DATAJUD_API_KEY: 'env-key' }, html: `APIKey ${OUTRA}` });
    const b = executor(OUTRA);
    await assert.rejects(comEnv.g.comChave(b.fn), { statusCode: 401 });
    assert.deepStrictEqual(b.usadas, ['env-key']);
    assert.strictEqual(chamadas.length + comEnv.chamadas.length, 0);
  });

  it('erro que não é 401 passa direto', async () => {
    const { g, chamadas } = gerenciador();
    await assert.rejects(g.comChave(async () => { throw datajudKey.erroHttp(429, 'x'); }), { statusCode: 429 });
    assert.strictEqual(chamadas.length, 0);
  });
});

// Checkers reais com https.request e fetch simulados: nada sai para a rede.
describe('datajudKey nos checkers', () => {
  afterEach(() => mock.restoreAll());

  function simularDataJud(responder) {
    const chaves = [];
    mock.method(https, 'request', (url, opts, cb) => {
      const chave = opts.headers.Authorization.replace(/^APIKey /, '');
      chaves.push(chave);
      const req = new EventEmitter();
      req.setTimeout = () => req;
      req.write = () => {};
      req.end = () => setImmediate(() => {
        const { status, corpo } = responder(chave);
        const res = new EventEmitter();
        res.statusCode = status;
        cb(res);
        res.emit('data', Buffer.from(corpo));
        res.emit('end');
      });
      return req;
    });
    return chaves;
  }

  const ANTIGA = datajudKey.CHAVE_PADRAO;
  const RENOVADA = OUTRA;
  const hits = JSON.stringify({ hits: { total: { value: 1 }, hits: [{ _source: { grau: 'G2', classe: { nome: 'Apelação' } } }] } });

  it('TJDFT: 401 com a chave padrão → busca a wiki e repete com a nova', async () => {
    delete process.env.DATAJUD_API_KEY;
    const wiki = mock.method(globalThis, 'fetch', async () => respostaWiki(`APIKey <strong>${RENOVADA}</strong>`));
    const chaves = simularDataJud((chave) => (chave === RENOVADA
      ? { status: 200, corpo: hits }
      : { status: 401, corpo: '{"error":"api key has been invalidated"}' }));
    const TJDFTChecker = require('../src/TJDFTChecker');
    const r = await new TJDFTChecker({ timeout: 1000 }).consultarDataJud('0700000-00.2024.8.07.0001');
    assert.strictEqual(r.encontrado, true);
    assert.deepStrictEqual(chaves, [ANTIGA, RENOVADA]);
    assert.strictEqual(wiki.mock.callCount(), 1);
  });

  it('TRF2: usa a chave renovada; 401 persistente vira disponivel:false sem nova busca', async () => {
    const wiki = mock.method(globalThis, 'fetch', async () => respostaWiki(`APIKey ${RENOVADA}`));
    const chaves = simularDataJud(() => ({ status: 401, corpo: 'api key has been invalidated' }));
    const TRF2Checker = require('../src/TRF2Checker');
    const r = await new TRF2Checker().consultarDataJud('5000000-00.2024.4.02.5101');
    assert.strictEqual(r.disponivel, false);
    assert.match(r.erro, /DataJud HTTP 401/);
    assert.deepStrictEqual(chaves, [RENOVADA]);
    assert.strictEqual(wiki.mock.callCount(), 0); // dentro da janela de 10 min
  });

  it('STJ: chave explícita é usada como veio, sem renovação', async () => {
    const wiki = mock.method(globalThis, 'fetch', async () => respostaWiki(`APIKey ${RENOVADA}`));
    const chaves = simularDataJud(() => ({ status: 401, corpo: 'invalid' }));
    const STJChecker = require('../src/STJChecker');
    const c = new STJChecker({ apiKey: 'minha-chave', timeout: 1000 });
    await assert.rejects(c._post({ size: 1 }), { statusCode: 401 });
    assert.deepStrictEqual(chaves, ['minha-chave']); // 401 não entra no ciclo de retry com espera
    assert.strictEqual(wiki.mock.callCount(), 0);
  });
});
