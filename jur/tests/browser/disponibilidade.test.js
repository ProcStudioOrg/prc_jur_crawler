const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, it, before, after } = require('node:test');
const { chromium } = require('playwright');
const db = require('../../servidor/db');
const jobs = require('../../servidor/jobs');
const chaves = require('../../servidor/chaves');
const conversas = require('../../servidor/conversas');
const { criarApp } = require('../../servidor/index');
// Desde PRC-1476 nenhum tribunal tem tentativa assistida; o TJMA (bloqueado) faz o papel aqui.
require('../../servidor/navegadores/registro').ASSISTIDOS.add('tjma');
const { gerarChaveBrowser, injetarChave } = require('./chave-conexao');

/**
 * O painel de disponibilidade era uma grade de siglas minusculas e nada mais: dava para
 * ver o estado do tribunal (pela barra colorida a esquerda) e abrir a ressalva, so.
 *
 * Agora ele tambem e o lugar onde o usuario escolhe ONDE buscar. A bolinha a direita de
 * cada sigla e o liga/desliga, e a selecao vai no corpo do POST /api/v1/chat — o modelo
 * recebe o catalogo ja recortado e nao gasta uma rodada chamando listar_tribunais.
 *
 * As duas coisas nao se confundem, e e isso que a maioria destes testes guarda:
 *   barra a ESQUERDA  = estado REAL do tribunal (o servidor decide)
 *   bolinha a DIREITA = ligado/desligado (o usuario decide)
 */

let servidor; let base; let browser; let chaveBrowser;

before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jur-disp-'));
  const con = db.abrir(path.join(dir, 'jur.db'));
  const fila = jobs.criarFila({
    con, dirResultados: dir,
    executarFn: async () => ({ ok: true, total: 0, resultados: [], arquivo: null, erro: null }),
  });
  const gerenciador = chaves.criarGerenciador(con);
  chaveBrowser = gerarChaveBrowser(gerenciador);
  servidor = http.createServer(criarApp({
    fila, chaves: gerenciador, conversas: conversas.criarRepositorio(con), exigirChave: true,
  }).handler);
  await new Promise((r) => servidor.listen(0, r));
  base = `http://127.0.0.1:${servidor.address().port}`;
  browser = await chromium.launch();
});

after(async () => {
  await browser.close();
  await new Promise((r) => servidor.close(r));
});

const CHAVE = 'jur.tribunaisSelecionados.["fixture","fixture","test"]';

async function abrir(selecionados = null) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  await injetarChave(page, chaveBrowser);
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await page.evaluate(({ chave, s }) => {
    localStorage.removeItem(chave);
    if (s) localStorage.setItem(chave, JSON.stringify(s));
  }, { chave: CHAVE, s: selecionados });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.chip-tribunal');
  return page;
}
const guardado = (page) => page.evaluate((c) => localStorage.getItem(c), CHAVE);
const escopoNoPost = async (page, seletorCaixa = '#caixa-inicial') => {
  let corpo = null;
  await page.route('**/api/v1/chat', (rota) => { corpo = JSON.parse(rota.request().postData()); rota.abort(); });
  await page.fill(`${seletorCaixa} .entrada`, 'oi');
  await page.click(`${seletorCaixa} .enviar`);
  for (let i = 0; i < 100 && !corpo; i++) await page.waitForTimeout(50);
  return corpo;
};
const chip = (comando) => `.chip-tribunal[data-comando="${comando}"]`;

describe('disponibilidade — leitura', () => {
  it('as siglas aparecem em MAIUSCULAS sem que o dado mude', async () => {
    const page = await abrir();
    try {
      const transformacao = await page.$eval(`${chip('tjpr')} .sel`, (el) => getComputedStyle(el).textTransform);
      assert.strictEqual(transformacao, 'uppercase');
      assert.strictEqual((await page.textContent(`${chip('tjpr')} .sel`)).trim(), 'tjpr');
      assert.strictEqual(await page.getAttribute(chip('tjpr'), 'data-comando'), 'tjpr');
    } finally { await page.close(); }
  });

  it('o chip carrega o estado REAL do tribunal, e indisponivel e vermelho', async () => {
    const page = await abrir();
    try {
      assert.strictEqual(await page.getAttribute(chip('tjpr'), 'data-e'), 'ok');
      assert.strictEqual(await page.getAttribute(chip('tjsp'), 'data-e'), 'instavel');
      assert.strictEqual(await page.getAttribute(chip('tjma'), 'data-e'), 'sem-acesso');
      const corErro = await page.$eval(':root', (el) => getComputedStyle(el).getPropertyValue('--erro').trim());
      const corSigla = await page.$eval(`${chip('tjma')} .sel`, (el) => getComputedStyle(el).color);
      const hex = (h) => { const n = parseInt(h.slice(1), 16); return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`; };
      assert.strictEqual(corSigla, hex(corErro), 'a sigla do indisponivel usa a cor de erro');
    } finally { await page.close(); }
  });

  it('o placar conta funcionando, com ressalva, indisponiveis e selecionados', async () => {
    const page = await abrir(['tjpr']);
    try {
      const t = await page.textContent('#disponibilidade .placar');
      assert.match(t, /funcionando/);
      assert.match(t, /com ressalva/);
      assert.match(t, /indispon/);
      assert.match(t, /1 selecionado/);
    } finally { await page.close(); }
  });

  it('tribunal indisponivel nao seleciona: o clique abre a ficha', async () => {
    const page = await abrir();
    try {
      assert.strictEqual(await page.getAttribute(`${chip('tjma')} .sel`, 'aria-disabled'), 'true');
      // O Playwright trata aria-disabled como "nao habilitado" e recusa o clique; o usuario
      // real consegue clicar (e deve cair na ficha), por isso force.
      await page.click(`${chip('tjma')} .sel`, { force: true });
      await page.waitForSelector('#painel-ficha:not([hidden])');
      assert.deepStrictEqual(JSON.parse(await guardado(page) || '[]'), []);
    } finally { await page.close(); }
  });

  it('o botao de informacao abre a ficha sem mexer na selecao', async () => {
    const page = await abrir(['tjpr']);
    try {
      await page.click(`${chip('tjpr')} .info`);
      await page.waitForSelector('#painel-ficha:not([hidden])');
      assert.match(await page.textContent('#painel-ficha'), /Paran/);
      assert.deepStrictEqual(JSON.parse(await guardado(page)), ['tjpr']);
    } finally { await page.close(); }
  });
});

describe('disponibilidade — filtros', () => {
  const visiveis = (page) => page.$$eval('.chip-tribunal:not([hidden])', (els) => els.map((e) => e.dataset.comando));

  it('filtrar por area mostra so os tribunais daquele segmento', async () => {
    const page = await abrir();
    try {
      await page.click('.filtro-area[data-valor="trabalhista"]');
      const lista = await visiveis(page);
      // O TST NAO entra aqui: o catalogo o classifica como `superior`, junto com STF e
      // STJ. Quem filtra por "Justica do Trabalho" ve os TRTs.
      assert.ok(lista.includes('trt9'), `esperava trt9 em ${JSON.stringify(lista)}`);
      assert.ok(!lista.includes('tjpr'), 'tjpr e estadual, nao pode aparecer no filtro trabalhista');
      assert.ok(!lista.includes('tst'), 'tst e superior no catalogo, nao trabalhista');
    } finally { await page.close(); }
  });

  it('filtrar por UF mostra so os tribunais daquele estado', async () => {
    const page = await abrir();
    try {
      await page.click('.filtro-uf[data-valor="PR"]');
      const lista = await visiveis(page);
      assert.ok(lista.includes('tjpr'));
      assert.ok(!lista.includes('tjsc'), 'tjsc e de SC');
    } finally { await page.close(); }
  });

  it('area e UF se combinam por E; dois valores da mesma dimensao por OU', async () => {
    const page = await abrir();
    try {
      await page.click('.filtro-uf[data-valor="PR"]');
      await page.click('.filtro-area[data-valor="estadual"]');
      const lista = await visiveis(page);
      assert.ok(lista.includes('tjpr'));
      assert.ok(!lista.includes('trt9'), 'trt9 e do PR mas e trabalhista — o E precisa cortar');

      await page.click('.filtro-uf[data-valor="SC"]');
      const comSC = await visiveis(page);
      assert.ok(comSC.includes('tjpr') && comSC.includes('tjsc'), 'duas UFs somam, nao intersectam');
    } finally { await page.close(); }
  });

  // O botao que expande as UFs estava DENTRO do contentor colapsado, entao ele sumia
  // junto com o que deveria revelar: a unica saida do estado colapsado ficava invisivel.
  it('a lista de UFs comeca colapsada e o botao que expande fica VISIVEL', async () => {
    const page = await abrir();
    try {
      assert.strictEqual(await page.isVisible('.chip-filtro.mais'), true,
        'sem este botao visivel, as UFs escondidas sao inalcancaveis');

      // `checkVisibility()` nao serve aqui: elemento recortado por `overflow: hidden`
      // continua "visivel" para ele. O que denuncia o recorte e scrollHeight > clientHeight.
      const recortado = (p) => p.$eval('.chips-uf', (el) => el.scrollHeight > el.clientHeight + 1);
      assert.strictEqual(await recortado(page), true, 'a lista de UFs deveria comecar colapsada');

      await page.click('.chip-filtro.mais');
      assert.strictEqual(await recortado(page), false, 'expandir precisa revelar as UFs escondidas');
      assert.strictEqual(await page.getAttribute('.chip-filtro.mais', 'aria-expanded'), 'true');

      // E o caminho de volta existe.
      await page.click('.chip-filtro.mais');
      assert.strictEqual(await recortado(page), true);
    } finally { await page.close(); }
  });

  it('da para limpar os filtros e voltar a lista inteira', async () => {
    const page = await abrir();
    try {
      const todos = (await visiveis(page)).length;
      await page.click('.filtro-area[data-valor="trabalhista"]');
      assert.ok((await visiveis(page)).length < todos);
      await page.click('#limpar-filtros');
      assert.strictEqual((await visiveis(page)).length, todos);
    } finally { await page.close(); }
  });

  it('filtrar nao mexe na selecao, e "Selecionar os visiveis" seleciona so o que passa no filtro', async () => {
    const page = await abrir(['stf']);
    try {
      await page.click('.filtro-uf[data-valor="PR"]');
      assert.deepStrictEqual(JSON.parse(await guardado(page)), ['stf'], 'filtrar nao pode mudar o escopo');
      await page.click('#selecionar-visiveis');
      const sel = JSON.parse(await guardado(page));
      assert.ok(sel.includes('stf') && sel.includes('tjpr') && sel.includes('trt9'));
      assert.ok(!sel.includes('tjsc'));
      await page.click('#limpar-selecao');
      assert.deepStrictEqual(JSON.parse(await guardado(page)), []);
    } finally { await page.close(); }
  });
});

describe('escopo — selecao', () => {
  it('comeca em "todos os disponiveis" e o POST leva todos os disponiveis, nunca undefined', async () => {
    const page = await abrir();
    try {
      assert.match(await page.textContent('#caixa-inicial .barra-escopo'), /Todos os dispon/);
      const corpo = await escopoNoPost(page);
      assert.ok(Array.isArray(corpo.tribunais) && corpo.tribunais.length > 50);
      assert.ok(corpo.tribunais.includes('stf') && corpo.tribunais.includes('tjsp'));
      assert.ok(!corpo.tribunais.includes('tjma'), 'indisponivel nao entra');
    } finally { await page.close(); }
  });

  // Antes, a selecao so com um indisponivel virava "todos os disponiveis": o usuario
  // pedia o STJ e o modelo buscava nos outros 70 sem dizer. Agora a selecao vai como
  // esta, e o servidor recusa o STJ com o motivo certo.
  it('selecao so com um indisponivel manda ELE, nunca alarga para todos', async () => {
    const page = await abrir(['tjma']);
    try {
      const corpo = await escopoNoPost(page);
      assert.deepStrictEqual(corpo.tribunais, ['tjma']);
    } finally { await page.close(); }
  });

  it('catalogo que nao carregou: nao envia, avisa e tenta carregar de novo', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    try {
      await injetarChave(page, chaveBrowser);
      let pedidosCatalogo = 0;
      let chat = 0;
      // Registrada depois de injetarChave: no Playwright a rota mais recente vence.
      await page.route('**/api/v1/tribunais', (rota) => { pedidosCatalogo++; rota.fulfill({ status: 500, contentType: 'application/json', body: '{"erro":"falhou"}' }); });
      await page.route('**/api/v1/chat', (rota) => { chat++; rota.abort(); });
      await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#caixa-inicial .entrada');
      for (let i = 0; i < 100 && !pedidosCatalogo; i++) await page.waitForTimeout(50);
      const antes = pedidosCatalogo;
      await page.fill('#caixa-inicial .entrada', 'oi');
      await page.click('#caixa-inicial .enviar');
      await page.getByText('A lista de tribunais ainda não carregou; tente de novo em instantes.').waitFor();
      for (let i = 0; i < 40 && pedidosCatalogo === antes; i++) await page.waitForTimeout(50);
      assert.strictEqual(chat, 0, 'nenhum POST /api/v1/chat');
      assert.ok(pedidosCatalogo > antes, 'o catalogo e pedido de novo');
      assert.strictEqual(await page.inputValue('#caixa-inicial .entrada'), 'oi', 'o texto digitado nao se perde');
    } finally { await page.close(); }
  });

  it('selecionar um tribunal manda SO ele, e a selecao sobrevive ao F5', async () => {
    const page = await abrir();
    try {
      await page.click(`${chip('tjpr')} .sel`);
      assert.strictEqual(await page.getAttribute(`${chip('tjpr')} .sel`, 'aria-pressed'), 'true');
      assert.deepStrictEqual(JSON.parse(await guardado(page)), ['tjpr']);
      assert.match(await page.textContent('#caixa-inicial .barra-escopo'), /tjpr/i);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.chip-tribunal');
      const corpo = await escopoNoPost(page);
      assert.deepStrictEqual(corpo.tribunais, ['tjpr']);
    } finally { await page.close(); }
  });

  it('mais cliques somam; clicar de novo tira; o x da barra tambem tira', async () => {
    const page = await abrir();
    try {
      await page.click(`${chip('tjpr')} .sel`);
      await page.click(`${chip('stf')} .sel`);
      assert.deepStrictEqual(JSON.parse(await guardado(page)), ['tjpr', 'stf']);
      await page.click(`${chip('stf')} .sel`);
      assert.deepStrictEqual(JSON.parse(await guardado(page)), ['tjpr']);
      await page.click('#caixa-inicial .barra-escopo .pill[data-comando="tjpr"] .tirar');
      assert.deepStrictEqual(JSON.parse(await guardado(page)), []);
      assert.match(await page.textContent('#caixa-inicial .barra-escopo'), /Todos os dispon/);
    } finally { await page.close(); }
  });

  it('"Todos os disponiveis" limpa a selecao', async () => {
    const page = await abrir(['tjpr', 'stf']);
    try {
      await page.click('#caixa-inicial .barra-escopo .escopo-todos');
      assert.deepStrictEqual(JSON.parse(await guardado(page)), []);
    } finally { await page.close(); }
  });

  it('a chave legada de desligados e apagada no carregamento', async () => {
    const page = await abrir();
    try {
      await page.evaluate(() => localStorage.setItem('jur.tribunaisDesligados.["fixture","fixture","test"]', '["tjpr"]'));
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.chip-tribunal');
      assert.strictEqual(await page.evaluate(() => localStorage.getItem('jur.tribunaisDesligados.["fixture","fixture","test"]')), null);
    } finally { await page.close(); }
  });

  it('o popover "+ adicionar" da barra seleciona por busca de sigla', async () => {
    const page = await abrir(['tjpr']);
    try {
      await page.click('#caixa-inicial .barra-escopo .escopo-adicionar');
      await page.fill('#caixa-inicial .barra-escopo .escopo-busca', 'trf4');
      await page.click('#caixa-inicial .barra-escopo .escopo-opcao[data-comando="trf4"]');
      assert.deepStrictEqual(JSON.parse(await guardado(page)), ['tjpr', 'trf4']);
    } finally { await page.close(); }
  });

  it('remontar a barra nao acumula ouvintes: so a barra viva redesenha', async () => {
    const page = await abrir();
    try {
      // Conta os redesenhos de chips causados por UM jur:escopo depois de 1 montagem e depois de 5
      // no mesmo contentor: com vazamento a segunda contagem seria ~5x a primeira.
      const { uma, cinco } = await page.evaluate(() => {
        const c = document.querySelector('#caixa-inicial .barra-escopo');
        // Barras antigas desenham nos proprios chips (ja soltos do DOM), entao um
        // MutationObserver no chip vivo nao as veria: conta as chamadas de redesenho.
        const medir = () => {
          let n = 0;
          const orig = Element.prototype.replaceChildren;
          Element.prototype.replaceChildren = function (...a) {
            if (this.classList.contains('escopo-chips')) n++;
            return orig.apply(this, a);
          };
          document.dispatchEvent(new Event('jur:escopo'));
          Element.prototype.replaceChildren = orig;
          return n;
        };
        window.jurEscopo.montarBarra(c);
        const uma = medir();
        for (let i = 0; i < 5; i++) window.jurEscopo.montarBarra(c);
        return { uma, cinco: medir() };
      });
      assert.ok(uma > 0, 'a barra viva redesenha');
      assert.strictEqual(cinco, uma);
    } finally { await page.close(); }
  });
});

// WCAG 2.x: texto pede 4,5:1; borda de controle (componente de interface) pede 3:1.
// A pill azul sobre azul-suave dava ~4:1 e a borda da caixinha de selecao ~1,5:1.
describe('contraste no tema claro', () => {
  it('texto da pill >= 4,5:1 e borda da caixinha de selecao >= 3:1', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 }, colorScheme: 'light' });
    try {
      await injetarChave(page, chaveBrowser);
      await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
      await page.evaluate((chave) => localStorage.setItem(chave, JSON.stringify(['tjpr'])), CHAVE);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#caixa-inicial .pill[data-comando="tjpr"]');
      const { pill, cx } = await page.evaluate(() => {
        const rgb = (s) => s.match(/[\d.]+/g).map(Number);
        const lum = ([r, g, b]) => {
          const c = [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
          return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
        };
        const razao = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
        // Fundo efetivo: o primeiro ancestral com fundo opaco.
        const fundo = (el) => {
          for (let e = el; e; e = e.parentElement) {
            const c = rgb(getComputedStyle(e).backgroundColor);
            if (c.length < 4 || c[3] > 0) return c.slice(0, 3);
          }
          return [255, 255, 255];
        };
        const p = document.querySelector('#caixa-inicial .pill[data-comando="tjpr"]');
        const chip = document.querySelector('.chip-tribunal[data-comando="trf4"]');
        const caixa = chip.querySelector('.cx');
        return {
          pill: razao(rgb(getComputedStyle(p).color).slice(0, 3), fundo(p)),
          cx: razao(rgb(getComputedStyle(caixa).borderTopColor).slice(0, 3), fundo(chip)),
        };
      });
      assert.ok(pill >= 4.5, `pill: ${pill.toFixed(2)}:1`);
      assert.ok(cx >= 3, `borda da caixinha: ${cx.toFixed(2)}:1`);
    } finally { await page.close(); }
  });
});

describe('ficha do tribunal', () => {
  const CHAVES = ['termo', 'periodoJulgamento', 'periodoPublicacao', 'magistrado', 'juizados', 'inteiroTeor', 'numero'];

  it('mostra badge de estado, resumo em portugues e as sete linhas, sem texto tecnico', async () => {
    const page = await abrir();
    try {
      await page.click(`${chip('stf')} .info`);
      await page.waitForSelector('#painel-ficha:not([hidden])');
      assert.match(await page.textContent('#painel-ficha .badge-estado'), /Funcionando/);
      assert.ok((await page.textContent('#painel-ficha .ficha-resumo')).length > 10);
      const chaves = await page.$$eval('#painel-ficha .tab-cap tr[data-chave]', (els) => els.map((e) => e.dataset.chave));
      assert.deepStrictEqual(chaves, CHAVES);
      assert.strictEqual(await page.getAttribute('#painel-ficha tr[data-chave="juizados"] .badge', 'data-estado'), 'nao-existe');
      assert.strictEqual(await page.getAttribute('#painel-ficha tr[data-chave="magistrado"] .badge', 'data-estado'), 'ressalva');
      const texto = await page.textContent('#painel-ficha');
      assert.doesNotMatch(texto, /NXDOMAIN|WAF|Elasticsearch|--[a-z]/, 'a nota tecnica nao pode aparecer na ficha');
    } finally { await page.close(); }
  });

  it('tribunal indisponivel: badge vermelho, tudo que existe nao funciona, incluir desabilitado', async () => {
    const page = await abrir();
    try {
      await page.click(`${chip('tjma')} .sel`, { force: true }); // aria-disabled: so sinaliza indisponivel, o clique abre a ficha
      await page.waitForSelector('#painel-ficha:not([hidden])');
      assert.match(await page.textContent('#painel-ficha .badge-estado'), /Indispon/);
      assert.strictEqual(await page.getAttribute('#painel-ficha tr[data-chave="termo"] .badge', 'data-estado'), 'nao-funciona');
      assert.strictEqual(await page.isDisabled('#painel-ficha .ficha-incluir'), true);
      assert.strictEqual(await page.isVisible('#painel-ficha .ficha-captcha'), true, 'tribunal assistivel oferece tentativa com captcha manual');
    } finally { await page.close(); }
  });

  it('"Incluir na busca" seleciona e fecha', async () => {
    const page = await abrir();
    try {
      await page.click(`${chip('trf4')} .info`);
      await page.waitForSelector('#painel-ficha:not([hidden])');
      await page.click('#painel-ficha .ficha-incluir');
      await page.waitForSelector('#painel-ficha[hidden]', { state: 'attached' }); // oculto nunca e 'visible'
      assert.deepStrictEqual(JSON.parse(await guardado(page)), ['trf4']);
    } finally { await page.close(); }
  });

  it('a linha com nota mostra a nota embaixo do nome', async () => {
    const page = await abrir();
    try {
      await page.click(`${chip('stf')} .info`);
      await page.waitForSelector('#painel-ficha:not([hidden])');
      assert.match(await page.textContent('#painel-ficha tr[data-chave="magistrado"] small'), /exato/i);
    } finally { await page.close(); }
  });
});
