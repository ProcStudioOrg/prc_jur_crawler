const { chromium } = require('playwright');
const BaseCrawler = require('./BaseCrawler');
const remotos = require('../servidor/navegadores/remotos');

/**
 * Reserva do TRF4 (05/12/2026, pedido do Bruno): "arruma o código para usar o steel como
 * backup se a primeira request não for". O TRF4 continua operacional no catálogo; quando o
 * acesso direto (IP do servidor) não carrega o portal, a busca segue por uma sessão Steel.
 * Sem proxy de propósito: o egresso da Steel abre o portal sem ele (medido em 05/12/2026) e
 * proxy é cobrado por tráfego. O resolvedor de captcha fica ligado porque o Cloudflare do
 * TRF4 pode pedir Turnstile, e a Steel o resolve sozinha.
 */
const RESERVA = { ordem: 'steel', captcha: true, proxy: false };

/**
 * Crawler for TRF4 (Tribunal Regional Federal da 4ª Região) jurisprudência
 * https://eproc-jur.trf4.jus.br
 */
class TRF4Crawler extends BaseCrawler {
  constructor(options = {}) {
    super(options);
    this.baseUrl = 'https://eproc-jur.trf4.jus.br/eproc2trf4/externo_controlador.php?acao=jurisprudencia@jurisprudencia/pesquisar';
    // Logs de progresso roteáveis (o Checker precisa de stdout limpo p/ JSON)
    this.log = options.log ?? console.log.bind(console);
    // Reserva pela Steel (ver RESERVA): injetáveis só para os testes sem rede.
    this.reservaConfigurada = options.reservaConfigurada ?? TRF4Crawler.reservaConfigurada;
    this.abrirReserva = options.abrirReserva ?? TRF4Crawler.abrirReservaSteel;
    this.conectarCdp = options.conectarCdp ?? ((cdp) => chromium.connectOverCDP(cdp));
    this.reserva = null;
  }

  /**
   * Há reserva quando a Steel tem chave e esta execução ainda não está num navegador remoto
   * (rota remota do servidor = JUR_BROWSER_CDP preenchido; aí não há para onde cair).
   */
  static reservaConfigurada() {
    return !process.env.JUR_BROWSER_CDP && remotos.configurados(RESERVA.ordem).length > 0;
  }

  /**
   * Abre uma sessão Steel pelo helper do servidor (`comNavegadorRemoto`, o mesmo do Falcão e
   * do STJ) e a segura até `fechar()`: o helper libera a sessão no `finally` dele quando o
   * callback termina, então o callback só termina quando o crawler fecha.
   * @returns {Promise<{cdp: string, fechar: () => Promise<void>}>}
   */
  static abrirReservaSteel() {
    return new Promise((pronto, falhou) => {
      let soltar;
      const segurando = new Promise((r) => { soltar = r; });
      const fim = remotos.comNavegadorRemoto((cdp) => {
        pronto({ cdp, fechar: async () => { soltar(); await fim.catch(() => {}); } });
        return segurando;
      }, RESERVA);
      fim.catch(falhou); // só vale antes de `pronto`; depois a promessa já resolveu
    });
  }

  /**
   * ⚠️ O pool de backends do TRF4 está defeituoso — diagnosticado em 26/07/2026.
   *
   * O host `eproc-jur.trf4.jus.br` resolve para UM único IP (170.81.138.194), mas responde de
   * forma diferente a cada conexão, porque atrás dele há mais de um backend e nem todos estão
   * sãos. Medido na mesma sessão, minutos de diferença:
   *
   *   - conexões boas:      HTTP 200 em 0,4s, certificado válido até 26/12/2026
   *   - backend degradado:  HTTP 503, chegando a pendurar 76s
   *   - backend defeituoso: certificado EXPIRADO em 28/06/2026 → net::ERR_CERT_DATE_INVALID
   *
   * NÃO é mudança de layout (os 6 seletores do crawler foram verificados e existem) nem
   * bloqueio anti-bot. É problema de infraestrutura do tribunal, e só eles podem corrigir.
   *
   * O retry existe para reconectar e cair num backend são. **Não desligue a verificação de
   * certificado para contornar isso** — aceitar certificado expirado abriria a porta para
   * man-in-the-middle numa ferramenta cuja função é confirmar autenticidade de julgado.
   */
  async gotoComRetry(tentativas = this.reservaConfigurada() ? 2 : 3) {
    let ultimoErro;
    for (let i = 1; i <= tentativas; i++) {
      try {
        // Orçamento apertado de propósito: 3 × 18s + backoff (1,5s + 3s) ≈ 58s, e a espera do
        // seletor logo abaixo custa até mais 20s. Precisa caber nos 90s do tests/smoke.js —
        // com 5 tentativas de 45s a falha levava ~900s, o que é pior que falhar: trava a suíte.
        // Com a reserva pela Steel são 2 diretas (≈38s) + 2 pela Steel (≈40s com a abertura).
        const resp = await this.page.goto(this.baseUrl, {
          waitUntil: 'domcontentloaded',
          timeout: 18000,
        });
        if (resp && resp.status() >= 500) {
          ultimoErro = new Error(`HTTP ${resp.status()} do host do TRF4`);
        } else {
          return resp;
        }
      } catch (e) {
        ultimoErro = e;
      }
      if (i < tentativas) {
        this.log(`TRF4 indisponível (tentativa ${i}/${tentativas}): ${ultimoErro.message.split('\n')[0]} — repetindo`);
        await this.page.waitForTimeout(1500 * i); // backoff: 1,5s, 3s
      }
    }
    const msg = (ultimoErro && ultimoErro.message.split('\n')[0]) || 'motivo desconhecido';
    const certExpirado = /ERR_CERT_DATE_INVALID/.test(msg);
    throw new Error(
      `${TRF4Crawler.prefixoIndisponivel(msg)} após ${tentativas} tentativas: ${msg}. ` +
        (certExpirado
          ? 'Um dos backends do TRF4 serve certificado EXPIRADO (28/06/2026). É defeito de ' +
            'infraestrutura do tribunal, não do crawler — e não vamos desligar a verificação ' +
            'de certificado para contornar. Tente de novo em alguns minutos.'
          : 'O pool de backends do TRF4 responde 503 de forma intermitente — tente de novo em alguns minutos.')
    );
  }

  /**
   * 🔴 QUANDO O POOL DEFEITUOSO DELES VIRA "FORA DO AR", E NÃO BUG NOSSO — 04/12/2026.
   *
   * O defeito de infraestrutura acima está medido desde 26/07/2026, mas a MENSAGEM não dizia
   * "fora do ar" — e é só essa expressão que `servidor/kaizen/classificar.js` usa para marcar
   * `portal_fora`. Resultado: a sentinela de 03/12/2026 abriu DOIS cards de conserto para o
   * mesmo pool 503, e minutos depois a mesma busca passava:
   *   `page.goto: Timeout 18000ms exceeded`      -> classe `timeout`
   *   `page.goto: net::ERR_TIMED_OUT`            -> classe `desconhecido`  <- pior caso
   * O segundo é a armadilha que o classificador já documenta para o TJAL: `ERR_TIMED_OUT` não
   * contém a palavra "timeout", então caía em `desconhecido`, a ÚNICA classe que a sentinela
   * NÃO retenta (`RETENTAR` em servidor/kaizen/sentinela.js). A falha mais transitória que
   * temos era justamente a que passava direto, sem retentativa e sem alimentar o disjuntor.
   *
   * Com `portal_fora` as três coisas certas acontecem: a sentinela retenta, o disjuntor evita
   * repetir o card em todos os casos do TRF4, e a falha vira `anotar` em vez de `consertar`.
   *
   * ⚠️ NÃO é um catch-all. Só entram aqui os modos PROVADOS como do servidor deles — 5xx e
   * não-resposta (o TRF4 são responde em 0,4s, logo três estouros seguidos são não-resposta).
   * Ficam DE FORA de propósito:
   *   - `ERR_CONNECTION_*` e 403: são a assinatura de IP bloqueado, e `classificar` checa
   *     `bloqueio_ip` ANTES de `portal_fora` — chamar isso de "fora do ar" esconderia bloqueio.
   *   - `ERR_NAME_NOT_RESOLVED` e qualquer modo novo: DNS que sai do ar pode ser host
   *     APOSENTADO, ou seja "o site mudou". Continua `desconhecido`, alto e visível, para
   *     alguém olhar — foi assim que se descobriu a migração da jurisprudência do TRF2.
   */
  static prefixoIndisponivel(msg) {
    const servidorDeles = /HTTP 5\d\d|\bTimeout \d+ms exceeded|net::ERR_TIMED_OUT|ERR_CERT_DATE_INVALID/i;
    return servidorDeles.test(msg) ? 'TRF4 fora do ar' : 'TRF4 indisponível';
  }

  /**
   * O acesso direto não carregou o portal: troca o Chromium local por uma sessão Steel e
   * tenta de novo por lá. Só para falha do `goto` (a primeira request) — seletor sumido,
   * filtro ou zero resultados não trocam de rota, porque isso é página mudada, não acesso.
   *
   * Se a reserva também falhar, o erro LANÇADO é o da rota direta, com uma frase fixa ao
   * final: a classe do kaizen continua a mesma que o 04/12 definiu (`portal_fora` para
   * 5xx/não-resposta, `bloqueio_ip` para conexão recusada, `desconhecido` para DNS). O texto
   * cru da Steel vai só para o log: ele poderia trazer "HTTP 403" da API do fornecedor (que
   * viraria `bloqueio_ip` do tribunal) ou a URL CDP com a chave.
   */
  async irPelaReserva(direto) {
    this.log(`${direto.message.split('. ')[0]} — tentando pela Steel (navegador remoto de reserva)`);
    try {
      this.reserva = await this.abrirReserva();
    } catch (e) {
      this.log(`Reserva pela Steel não abriu sessão: ${e.message}`);
      throw new Error(`${direto.message} A reserva pela Steel não abriu sessão.`);
    }
    await BaseCrawler.prototype.close.call(this).catch(() => {});
    try {
      this.browser = await this.conectarCdp(this.reserva.cdp);
      this.context = this.browser.contexts()[0] ?? (await this.browser.newContext());
      this.page = this.context.pages()[0] ?? (await this.context.newPage());
      this.page.setDefaultTimeout(this.timeout);
    } catch {
      // Erro de CDP pode conter a URL de conexão (com a chave): nunca repassar o texto.
      this.log('Reserva pela Steel: a sessão abriu, mas o CDP não conectou.');
      throw new Error(`${direto.message} A reserva pela Steel não conectou.`);
    }
    try {
      await this.gotoComRetry(2);
    } catch (e) {
      this.log(`Reserva pela Steel também falhou: ${e.message.split('. ')[0]}`);
      throw new Error(`${direto.message} A reserva pela Steel também não carregou o portal.`);
    }
    this.log('TRF4: portal carregou pela Steel; a busca segue por ela.');
  }

  /** Fecha o navegador e, se a busca caiu na reserva, libera a sessão Steel (sempre). */
  async close() {
    try {
      await super.close();
    } finally {
      const reserva = this.reserva;
      this.reserva = null;
      if (reserva) await reserva.fechar().catch(() => {});
    }
  }

  /**
   * Navigate to the jurisprudência search page
   */
  async navigateToSearch() {
    try {
      await this.gotoComRetry();
    } catch (direto) {
      if (this.reserva || !this.reservaConfigurada()) throw direto;
      await this.irPelaReserva(direto);
    }
    // NÃO usar waitForLoad() aqui: ele espera 'networkidle', e a página do TRF4 deixa
    // infra-impressao-global.css pendurado indefinidamente — o networkidle nunca chega e a
    // busca morre por timeout mesmo com a página já utilizável. Espere o campo de busca,
    // que é o que de fato precisamos (verificado em 26/07/2026: os 6 seletores existem
    // assim que o DOM carrega).
    await this.page.waitForSelector('#txtPesquisa', { timeout: 20000 });

    // Wait for page scripts to fully initialize
    await this.page.waitForTimeout(2000);

    // Expand "Pesquisa avançada" - try multiple approaches
    const expanded = await this.page.evaluate(() => {
      // Approach 1: jQuery Bootstrap collapse
      // Sem `jQuery.fn.collapse` (bootstrap ainda não carregou — medido pela Steel em
      // 05/12/2026, onde a página chega mais devagar) os fallbacks abaixo expandem.
      if (typeof jQuery !== 'undefined' && typeof jQuery.fn.collapse === 'function') {
        jQuery('#divPesquisaAvancada').collapse('show');
        return 'jquery';
      }
      return null;
    });

    if (expanded) {
      await this.page.waitForTimeout(1000);
    }

    // Verify and fallback: force click the toggle link
    const isExpanded = await this.page.locator('#divPesquisaAvancada.show').count() > 0;
    if (!isExpanded) {
      // Try clicking the toggle with force
      const toggle = this.page.locator('[data-target="#divPesquisaAvancada"], a:has-text("Pesquisa avançada")').first();
      if (await toggle.count() > 0) {
        await toggle.click({ force: true });
        await this.page.waitForTimeout(1500);
      }
    }

    // Final fallback: direct DOM manipulation
    const stillCollapsed = await this.page.evaluate(() => {
      const div = document.getElementById('divPesquisaAvancada');
      if (!div) return true;
      if (!div.classList.contains('show')) {
        div.classList.add('show');
        div.style.height = '';
        return false;
      }
      return false;
    });

    await this.page.waitForTimeout(500);
  }

  /**
   * Configure search filters
   * @param {Object} filters
   * @param {string} filters.dataDecisaoInicio - Start date for decision (DD/MM/YYYY)
   * @param {string} filters.dataDecisaoFim - End date for decision (DD/MM/YYYY)
   * @param {string} filters.dataDisponibilizacaoInicio - Start date for publication (DD/MM/YYYY)
   * @param {string} filters.dataDisponibilizacaoFim - End date for publication (DD/MM/YYYY)
   * @param {Array<string>} filters.orgaos - Organs to search (e.g., ['TRF4', 'TURMA REGIONAL'])
   */
  async configureFilters(filters = {}) {
    // Configure origin selection
    if (filters.origem === 'todas') {
      // Checker: o julgado pode estar no acervo principal ou nas Turmas
      // Recursais — a verificação não presume onde.
      await this.page.evaluate(() => {
        const sel = document.getElementById('selOrigem');
        if (!sel) return;
        for (const opt of sel.options) opt.selected = true;
        if (typeof jQuery !== 'undefined' && jQuery.fn.selectpicker) {
          jQuery('#selOrigem').selectpicker('refresh');
        }
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      });
      this.log('Set origin: todas');
    } else if (filters.origem === 'turmas-recursais') {
      // Use jQuery selectpicker if available, otherwise direct DOM
      await this.page.evaluate(() => {
        const sel = document.getElementById('selOrigem');
        if (!sel) return;
        // Deselect all, then select "Turmas Recursais" (value="3")
        for (const opt of sel.options) {
          opt.selected = opt.value === '3';
        }
        // Use jQuery selectpicker refresh if available
        if (typeof jQuery !== 'undefined' && jQuery.fn.selectpicker) {
          jQuery('#selOrigem').selectpicker('refresh');
        }
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      });
      this.log('Set origin: Turmas Recursais');
    } else if (filters.orgaos && filters.orgaos.length > 0) {
      await this.page.evaluate((orgaos) => {
        const sel = document.getElementById('selOrigem');
        if (!sel) return;
        for (const opt of sel.options) {
          opt.selected = orgaos.some(o => opt.textContent.includes(o));
        }
        if (typeof jQuery !== 'undefined' && jQuery.fn.selectpicker) {
          jQuery('#selOrigem').selectpicker('refresh');
        }
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }, filters.orgaos);
    }

    // Filtros nativos da pesquisa avançada que o portal já oferece (medido em
    // 09/09/2026): Relator (#selRelator), Órgão julgador (#selOrgao) e Tipo de
    // documento (#selTipoDocumento). Todos são <select multiple> com selectpicker;
    // o value de cada option é o próprio rótulo. O casamento é por substring,
    // sem acento e sem caixa — "penteado" acha "LUIZ FERNANDO WOWK PENTEADO".
    // Valor que não casa com NENHUMA option é erro, nunca silêncio: um nome
    // errado devolveria 0 resultados e pareceria "o relator nunca julgou isso".
    if (filters.relatores && filters.relatores.length > 0) {
      await this.selectMultiple('#selRelator', filters.relatores, 'Relator');
    }
    if (filters.orgaosJulgadores && filters.orgaosJulgadores.length > 0) {
      await this.selectMultiple('#selOrgao', filters.orgaosJulgadores, 'Órgão julgador');
    }
    if (filters.tiposDocumento && filters.tiposDocumento.length > 0) {
      await this.selectMultiple('#selTipoDocumento', filters.tiposDocumento, 'Tipo de documento');
    }

    // Campo pesquisado: inteiro teor (default do portal) ou só a ementa.
    if (filters.campo === 'ementa') {
      await this.page.evaluate(() => {
        const r = document.getElementById('optEmenta');
        if (r) { r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); }
      });
      this.log('Set campo: ementa');
    }

    // Configure date filters using Playwright fill with force
    const fillDate = async (selector, value) => {
      const field = this.page.locator(selector);
      if (await field.count() > 0) {
        await field.fill(value, { force: true });
      }
    };

    if (filters.dataDecisaoInicio) {
      await fillDate('#dtDecisaoInicio', filters.dataDecisaoInicio);
      this.log(`Set decision start date: ${filters.dataDecisaoInicio}`);
    }
    if (filters.dataDecisaoFim) {
      await fillDate('#dtDecisaoFim', filters.dataDecisaoFim);
      this.log(`Set decision end date: ${filters.dataDecisaoFim}`);
    }
    if (filters.dataDisponibilizacaoInicio) {
      await fillDate('#dtPublicacaoInicio', filters.dataDisponibilizacaoInicio);
      this.log(`Set publication start date: ${filters.dataDisponibilizacaoInicio}`);
    }
    if (filters.dataDisponibilizacaoFim) {
      await fillDate('#dtPublicacaoFim', filters.dataDisponibilizacaoFim);
      this.log(`Set publication end date: ${filters.dataDisponibilizacaoFim}`);
    }
  }

  /**
   * Lista os combos da pesquisa avançada (para `--listar-combos`): origens, tipos de
   * documento, órgãos julgadores, relatores e classes. É o rol que `--relator`,
   * `--orgao-julgador` e `--tipo-documento` casam por substring.
   */
  async listarCombos() {
    const combos = {
      origens: '#selOrigem',
      tiposDocumento: '#selTipoDocumento',
      orgaosJulgadores: '#selOrgao',
      relatores: '#selRelator',
      classes: '#selClasse',
    };
    try {
      await this.init();
      await this.navigateToSearch();
      const saida = {};
      for (const [chave, selector] of Object.entries(combos)) {
        await this.page.waitForFunction(
          (sel) => { const el = document.querySelector(sel); return el && el.options.length > 1; },
          selector,
          { timeout: 15000 }
        ).catch(() => {});
        saida[chave] = await this.page.evaluate((sel) => {
          const el = document.querySelector(sel);
          if (!el) return [];
          return [...el.options].map(o => o.textContent.trim()).filter(Boolean);
        }, selector);
      }
      return saida;
    } finally {
      await this.close();
    }
  }

  /**
   * Marca, num <select multiple> da pesquisa avançada, as options cujo rótulo
   * contém algum dos valores pedidos (sem acento, sem caixa). Lança erro se
   * algum valor não casar com nenhuma option, listando as opções parecidas.
   */
  async selectMultiple(selector, valores, rotulo) {
    // As listas são carregadas por XHR (hdnUrlCarregarListasCombobox): espere
    // ter option antes de casar, senão tudo "não existe".
    await this.page.waitForFunction(
      (sel) => { const el = document.querySelector(sel); return el && el.options.length > 1; },
      selector,
      { timeout: 15000 }
    ).catch(() => {});

    const norm = (t) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
    const resultado = await this.page.evaluate(({ selector, valores }) => {
      const norm = (t) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
      const sel = document.querySelector(selector);
      if (!sel) return { erro: `seletor ${selector} não encontrado` };
      const opts = [...sel.options];
      const marcados = [];
      const semMatch = [];
      for (const opt of opts) opt.selected = false;
      for (const v of valores) {
        const alvo = norm(v);
        // Igualdade primeiro, substring só se nada for igual: "1ª Turma" tem de marcar
        // a 1ª Turma, não também a 11ª e a 1ª Turma Suplementar (substring pegaria as três).
        const exatos = opts.filter(o => norm(o.textContent) === alvo || norm(o.value) === alvo);
        const hits = exatos.length > 0
          ? exatos
          : opts.filter(o => norm(o.textContent).includes(alvo) || norm(o.value).includes(alvo));
        if (hits.length === 0) semMatch.push(v);
        for (const h of hits) { h.selected = true; marcados.push(h.textContent.trim()); }
      }
      if (typeof jQuery !== 'undefined' && jQuery.fn.selectpicker) {
        jQuery(selector).selectpicker('refresh');
      }
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      const todas = opts.map(o => o.textContent.trim());
      return { marcados: [...new Set(marcados)], semMatch, todas };
    }, { selector, valores });

    if (resultado.erro) throw new Error(resultado.erro);
    if (resultado.semMatch.length > 0) {
      const sugestoes = [];
      for (const v of resultado.semMatch) {
        const partes = norm(v).split(/\s+/).filter(p => p.length >= 4);
        const parecidas = resultado.todas.filter(t => partes.some(p => norm(t).includes(p))).slice(0, 8);
        sugestoes.push(`"${v}" (parecidos: ${parecidas.length ? parecidas.join(' | ') : 'nenhum'})`);
      }
      throw new Error(`${rotulo}: nenhuma opção do portal casa com ${sugestoes.join('; ')}`);
    }
    this.log(`Set ${rotulo}: ${resultado.marcados.join(', ')}`);
    return resultado.marcados;
  }

  /**
   * Execute the search with the given query
   * @param {string} query - Search text
   */
  async executeSearch(query) {
    const searchBox = this.page.locator('#txtPesquisa');
    await searchBox.click();
    await searchBox.fill(query);
    this.log(`Set search query: ${query}`);

    // Click the search button
    await this.page.locator('button:has-text("Pesquisar"), #btnConsultar').first().click();
    await this.waitForLoad();

    // Wait for results to load
    await this.page.waitForTimeout(2000);
  }

  /**
   * Extract results from the current page
   * @returns {Array<Object>} Array of result objects
   */
  async extractResults() {
    const results = [];

    // Wait for results to load
    await this.page.waitForSelector('.resultadoItem', { timeout: 10000 }).catch(() => {});

    // Extract each result item using the correct selector
    const items = await this.page.locator('.resultadoItem').all();
    this.log(`Found ${items.length} result items on page`);

    for (const item of items) {
      try {
        // Extract data from each result card using the exact structure
        const result = await item.evaluate(el => {
          // Helper to get text by label
          const getValueByLabel = (labelText) => {
            const labels = el.querySelectorAll('.resLabel');
            for (const label of labels) {
              if (label.textContent.trim().toUpperCase().includes(labelText.toUpperCase())) {
                const valueEl = label.nextElementSibling;
                if (valueEl && valueEl.classList.contains('resValue')) {
                  return valueEl.textContent.trim();
                }
              }
            }
            return '';
          };

          // Get tipo documento
          const tipoDocumento = el.querySelector('.resValueTipoJurisprudencia')?.textContent?.trim() || '';

          // Get processo number
          const processoLink = el.querySelector('.numero-processo');
          const numeroProcesso = processoLink?.textContent?.trim() || '';
          const processoUrl = processoLink?.href || '';

          // Get other fields by label
          const orgaoJulgador = getValueByLabel('ÓRGÃO JULGADOR');
          const dataJulgamento = getValueByLabel('DATA DO JULGAMENTO');
          const dataPublicacao = getValueByLabel('DATA DA PUBLICAÇÃO');
          const relator = getValueByLabel('RELATOR');
          const uf = getValueByLabel('UF');

          // Get inteiro teor link from data attribute (may be relative URL)
          const inteiroTeorEl = el.querySelector('a.inteiroTeor');
          let inteiroTeorLink = inteiroTeorEl?.getAttribute('data-link') || '';
          if (inteiroTeorLink && !inteiroTeorLink.startsWith('http')) {
            inteiroTeorLink = new URL(inteiroTeorLink, window.location.origin + window.location.pathname).href;
          }

          // Get citation/ementa from data attribute (contains full decision text)
          const citacaoEl = el.querySelector('a.copiarCitacao');
          const ementa = citacaoEl?.getAttribute('data-citacao') || '';

          return {
            id: el.id || '',
            tipoDocumento,
            numeroProcesso,
            processoUrl,
            orgaoJulgador,
            dataJulgamento,
            dataPublicacao,
            relator,
            uf,
            ementa: ementa.substring(0, 10000),
            inteiroTeorLink,
          };
        });

        if (result.numeroProcesso || result.tipoDocumento) {
          results.push(result);
        }
      } catch (e) {
        this.log(`Error extracting result: ${e.message}`);
      }
    }

    return results;
  }

  /**
   * Check if there's a next page of results
   * @returns {boolean}
   */
  async hasNextPage() {
    try {
      // Check if the next page icon is not disabled
      const nextButton = this.page.locator('.paginaProxima:not(.iconeDesativado)');
      return await nextButton.isVisible();
    } catch {
      return false;
    }
  }

  /**
   * Navigate to the next page of results
   */
  async goToNextPage() {
    const nextButton = this.page.locator('.paginaProxima:not(.iconeDesativado)').first();
    await nextButton.click();
    await this.waitForLoad();
    await this.page.waitForTimeout(1500); // Wait for results to load
  }

  /**
   * Get the total number of results (if displayed)
   * @returns {number|null}
   */
  async getTotalResults() {
    try {
      // Pattern: "Documento 1 de 16756" — found in parent div of .chkDocumento
      const firstResult = this.page.locator('div:has(> div > input.chkDocumento)').first();
      const text = await firstResult.textContent({ timeout: 5000 });
      const match = text.match(/Documento\s+\d+\s+de\s+([\d.]+)/i);
      if (match) {
        return parseInt(match[1].replace(/\./g, ''), 10);
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Vazio × indefinido — medido em 05/08/2026: a página de resultados traz
   * <input name="hdnTotalResultado"> SEMPRE; com resultados value="N", sem
   * resultados value ausente/vazio. Input não presente = a listagem não
   * carregou — para um verificador isso é ERRO, nunca "não existe".
   */
  async estadoResultados() {
    const el = this.page.locator('input[name="hdnTotalResultado"]');
    if (await el.count() === 0) return { estado: 'indefinido', total: null };
    const v = (await el.first().getAttribute('value')) ?? '';
    if (v.trim() === '') return { estado: 'vazio', total: 0 };
    const n = parseInt(v.replace(/\./g, ''), 10);
    return { estado: 'itens', total: Number.isNaN(n) ? null : n };
  }
}

module.exports = TRF4Crawler;
