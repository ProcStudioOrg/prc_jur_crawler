# 2026-12-05 — TRF4: Steel como reserva quando a primeira request não vai

## O pedido

Bruno, depois do conserto de 04/12 (o pool 503 do TRF4 passou a classificar `portal_fora`):

> "Boa então trf considera disponível e arruma o código para usar o steel como backup se a
> primeira request não for"

Duas decisões dele, as duas regra de negócio para a revisão:

1. **O TRF4 continua disponível** no catálogo (`cobertura/tribunais.json`, `status: ok`). Não
   marcar como instável nem indisponível: o defeito é intermitente e do lado deles.
2. **Quando a primeira request não carrega o portal, a busca vai pela Steel.** Não só retentar
   pelo mesmo IP.

## O que mudou

- `src/TRF4Crawler.js`
  - `navigateToSearch()`: se `gotoComRetry()` falhar e houver reserva, `irPelaReserva()` fecha
    o Chromium local, abre uma sessão Steel, conecta por CDP e tenta o `goto` de novo (2
    tentativas). O resto da busca (filtros, páginas, inteiro teor) segue pela Steel.
  - `TRF4Crawler.abrirReservaSteel()`: reutiliza `comNavegadorRemoto` de
    `servidor/navegadores/remotos.js` (o mesmo helper do Falcão e do STJ; nenhum cliente Steel
    novo). O callback do helper fica "segurando" a sessão até o `close()` do crawler; o `finally`
    do helper faz o release, com a mesma segunda tentativa de sempre.
  - `close()` sempre libera a sessão da reserva, mesmo quando a busca falha.
  - `reservaConfigurada()`: só com `STEEL_API_KEY` e fora da rota remota (`JUR_BROWSER_CDP`
    vazio). Sem chave, comportamento idêntico ao de antes (3 tentativas, mesma mensagem).
  - Com reserva, a rota direta faz 2 tentativas em vez de 3, para o total (≈38s + ≈40s) caber
    nos 90s do smoke. É também a leitura literal do pedido: falhou a primeira, vai pela Steel.
  - Expansão da "Pesquisa avançada": confere `jQuery.fn.collapse` antes de chamá-lo. Pela Steel
    a página chega mais devagar e o bootstrap ainda não existia (`jQuery(...).collapse is not a
    function`, medido no primeiro teste ao vivo); os fallbacks que já existiam expandem.
- `tests/trf4-reserva-steel.test.js` (novo, sem rede).
- `CLAUDE-TRF4.md`: seção da reserva.

## Decisões

- **Steel sem proxy, com resolvedor de captcha.** O egresso da Steel abre o portal do TRF4 sem
  proxy (medido em 05/12/2026), e proxy é cobrado por tráfego. O resolvedor fica ligado porque
  o Cloudflare do TRF4 pode pedir Turnstile e a Steel o resolve sozinha.
- **Ordem fixa `steel`**, independente de `JUR_NAVEGADOR_REMOTO`: o pedido foi a Steel. A Kernel
  (pausada, plano esgotado) continua intocada no helper, com chave e ordem padrão
  `kernel,steel`.
- **Não é perfil em `PERFIS`.** Perfil ali faz `exigeRemoto()` mandar TODA busca do TRF4 para o
  remoto; o pedido é reserva, não rota padrão.
- **Gatilho: qualquer falha do `goto`.** Inclui `ERR_CONNECTION_*` (assinatura de IP bloqueado),
  que é justamente o caso em que outro egresso resolve. Falha depois da página carregada
  (seletor, filtro, zero resultados) não troca de rota: é página mudada, e esconder isso atrás
  de outra rota atrasaria o conserto.
- **Classificação honesta (rationale de 04/12).** Se a reserva também falhar, o erro lançado é o
  da rota direta mais uma frase fixa, então `classificar()` dá a mesma classe de antes
  (`portal_fora`, `bloqueio_ip` ou `desconhecido`). O texto cru da Steel só vai ao log: "HTTP
  403" da API do fornecedor viraria `bloqueio_ip` do tribunal, e erro de CDP pode trazer a URL
  com a chave. Nada de `ignoreHTTPSErrors`.
- A sessão aberta pelo crawler não passa pela vaga remota do servidor (`JUR_CONCORRENCIA_REMOTA`).
  Aceito: ela só existe durante falha do acesso direto, e o plano Steel encerra sessão em 15 min.

## Evidência

- `./bin/jur trf4 -q "dano moral" -m 1 --json` (direto, sem chave da Steel no ambiente):
  `success: true`, 87.826 resultados.
- Ao vivo com a primeira request falhando de propósito (script descartável): portal carregou
  pela Steel, busca completa, 87.826 resultados, 52s; 2 sessões no total (a primeira expôs o
  `collapse`), ambas liberadas — `GET /v1/sessions?status=live` devolveu 0 depois.
- Testes sem rede: reserva chamada após falha direta; não chamada com sucesso direto; ausente sem
  chave (3 tentativas, mensagem sem "Steel"); com a reserva também falhando, classe igual à da
  rota direta e sessão liberada; texto "HTTP 403" do fornecedor não contamina a classe; o helper
  abre sem proxy e com resolvedor e faz o release no `fechar()`.
