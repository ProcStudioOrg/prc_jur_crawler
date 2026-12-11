/**
 * Chave pública da API do DataJud (CNJ), num lugar só.
 *
 * O CNJ publica a chave em https://datajud-wiki.cnj.jus.br/api-publica/acesso/
 * e pode rotacioná-la a qualquer momento: a chave antiga passa a responder
 * 401 "api key has been invalidated". Ordem de precedência de `current()`:
 *
 *   1. variável de ambiente `DATAJUD_API_KEY` (sobrescrita do operador);
 *   2. chave renovada em memória por `refreshOn401()`;
 *   3. `CHAVE_PADRAO` abaixo (a publicada na data do commit).
 *
 * `comChave()` executa uma requisição e, se ela falhar com 401, busca a chave
 * atual na wiki uma vez e repete a requisição uma vez. Não renova quando a
 * chave veio explícita (opção `apiKey` do checker) nem quando há
 * `DATAJUD_API_KEY`: nesses casos a chave é escolha de quem chamou.
 *
 * A chave renovada fica só em memória (vale para o processo).
 */

const WIKI_URL = 'https://datajud-wiki.cnj.jus.br/api-publica/acesso/';
const CHAVE_PADRAO = 'TXpyMllLSUJIOW84aDU4bldtY2M6ZnQxaTN0WkxRcENaanQzWU9aRGw2dw==';
const TIMEOUT_WIKI_MS = 10000;
const INTERVALO_MINIMO_MS = 10 * 60 * 1000;

/**
 * Extrai a chave do HTML da wiki. A página traz
 * `Authorization: APIKey <strong>CHAVE</strong>`; tags e comentários entre o
 * rótulo e a chave são ignorados. O exemplo `APIKey [Chave Pública]` não casa.
 * @returns {string|null}
 */
function extrairChave(html) {
  const m = /APIKey\s*(?:<[^>]*>\s*)*([A-Za-z0-9+/]{20,}={0,2})/.exec(String(html ?? ''));
  return m ? m[1] : null;
}

/** Erro HTTP com `statusCode`, para `comChave` reconhecer o 401. */
function erroHttp(statusCode, texto, limite = 200) {
  const e = new Error(`DataJud HTTP ${statusCode}: ${String(texto ?? '').slice(0, limite)}`);
  e.statusCode = statusCode;
  return e;
}

/**
 * Cria um gerenciador de chave. O módulo exporta uma instância padrão;
 * a fábrica existe para os testes injetarem fetch, env e relógio.
 */
function criar({
  fetch: fetchFn = (...a) => globalThis.fetch(...a),
  env = process.env,
  agora = () => Date.now(),
  log = () => {},
} = {}) {
  let renovada = null;
  let emAndamento = null;
  let ultimaTentativa = -Infinity;

  function current() {
    return env.DATAJUD_API_KEY || renovada || CHAVE_PADRAO;
  }

  async function buscarNaWiki() {
    const res = await fetchFn(WIKI_URL, { signal: AbortSignal.timeout(TIMEOUT_WIKI_MS) });
    if (!res.ok) throw new Error(`wiki do DataJud HTTP ${res.status}`);
    const chave = extrairChave(await res.text());
    if (!chave) throw new Error('chave não encontrada na wiki do DataJud');
    return chave;
  }

  /**
   * Busca a chave atual na wiki. Uma busca por vez (chamadas simultâneas
   * dividem a mesma promessa) e no máximo uma a cada 10 min.
   * @param {string} [chaveUsada] chave que levou o 401; se a atual já é outra
   *   (outra requisição renovou antes), devolve true sem buscar.
   * @returns {Promise<boolean>} true se agora há uma chave diferente.
   */
  function refreshOn401(chaveUsada) {
    const antes = chaveUsada ?? current();
    if (current() !== antes) return Promise.resolve(true);
    if (emAndamento) return emAndamento.then(() => current() !== antes);
    if (agora() - ultimaTentativa < INTERVALO_MINIMO_MS) return Promise.resolve(false);
    ultimaTentativa = agora();
    emAndamento = buscarNaWiki()
      .then((chave) => {
        renovada = chave;
        if (chave !== antes) log('DataJud: chave pública renovada pela wiki do CNJ');
      })
      .catch((e) => log(`DataJud: falha ao renovar a chave: ${e.message}`))
      .finally(() => { emAndamento = null; });
    return emAndamento.then(() => current() !== antes);
  }

  /**
   * Executa `executar(chave)`; num erro com `statusCode === 401`, renova a
   * chave e repete uma única vez. Com `chaveExplicita` ou `DATAJUD_API_KEY`,
   * não renova.
   */
  async function comChave(executar, chaveExplicita) {
    if (chaveExplicita) return executar(chaveExplicita);
    const chave = current();
    try {
      return await executar(chave);
    } catch (err) {
      if (err?.statusCode !== 401 || env.DATAJUD_API_KEY) throw err;
      if (!(await refreshOn401(chave))) throw err;
      return executar(current());
    }
  }

  return { current, refreshOn401, comChave };
}

const padrao = criar();

module.exports = {
  current: padrao.current,
  refreshOn401: padrao.refreshOn401,
  comChave: padrao.comChave,
  criar,
  extrairChave,
  erroHttp,
  CHAVE_PADRAO,
  WIKI_URL,
  INTERVALO_MINIMO_MS,
};
