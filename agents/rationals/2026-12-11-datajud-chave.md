# DataJud: chave pública rotacionada pelo CNJ e renovação automática

## Pedido

Bruno, 11/12/2026 (via agente): o CNJ rotacionou a chave pública da API do DataJud. A chave
fixa em 11 checkers (STJ, TRF2, TRF4, TRF6, TJAP, TJCE, TJDFT, TJMA, TJMG, TJRN, TJRR) passou a
responder 401 "api key has been invalidated". A chave atual está publicada em
<https://datajud-wiki.cnj.jus.br/api-publica/acesso/> (é pública, não é segredo). Pedido:
módulo único com a chave, renovação automática pela wiki num 401, retry único, testes sem
rede, docs da env `DATAJUD_API_KEY`.

## Decisões

- `jur/src/datajudKey.js`: `current()` = `DATAJUD_API_KEY` → chave renovada em memória →
  `CHAVE_PADRAO` (a nova). `refreshOn401()` busca a wiki (timeout 10 s), extrai por regex
  `APIKey <tags opcionais> <base64>`, uma busca por vez (promessa única) e no máximo uma a cada
  10 min. `comChave(executar, chaveExplicita)` repete uma única vez depois de renovar.
- Só memória, sem arquivo de cache: o padrão já é a chave atual e o repo não tem diretório de
  cache comum (o STF usa `os.tmpdir()` para um caso próprio).
- Sem renovação quando a chave é explícita (opção `apiKey`) ou vem de `DATAJUD_API_KEY`:
  a env é sobrescrita do operador e venceria a renovada de qualquer jeito, então repetir não
  adiantaria. Quem fixar a env com chave velha precisa trocá-la.
- Checkers com retry de espera (STJ, TJMA, TJRN) não repetem o 401: a renovação já aconteceu em
  `comChave`, e esperar 3–9 s com a mesma chave não muda nada.
- TJRR não checava status; passou a rejeitar 401 para entrar na renovação. TRF2/4/6 continuam
  "nunca lançam": o 401 que sobra vira `{disponivel:false, erro}` como antes.
- Versão 1.7.2 (patch).

## Evidência

- `npm test`: 934/934. `node sync-plugin.js --check`: sincronizado.
- Smoke ao vivo (1 POST): `STJChecker._post({size:1})` com a chave padrão → 200, 1 hit; a regex
  extrai da wiki a mesma chave do padrão.
