# 2026-12-07: experimento de comparação com a Pandex

## Pedido (prompt direto do Bruno)
> px_*** (chave) — https://www.pandex.io/key
> "adiciona isso numa wt nova para nós testarmos ... vamos comparar o potencial do sistema deles"

## Decisões
- Worktree própria (`../prc_jur_crawler-pandex`, branch `brpl/pandex-comparacao`); nada em produção.
- A chave fica só em `jur/.env` (gitignored) como `PANDEX_API_KEY`; não vai para o repo nem para a imagem.
- Código isolado em `jur/experimentos/pandex/` (sem dependência nova, usa `fetch` do Node 22),
  sem plugar na API/MCP do produto: primeiro medir, depois decidir integração.
- `compare` lê um results.json nosso já salvo, para não gastar acesso ao tribunal a cada rodada
  e economizar a cota free (50/dia).

## Achado inicial
A Pandex no Brasil cobre STJ, STF, legislação federal e só a jurisprudência consolidada do TST.
Não cobre TJ, TRF, TRT nem TCs. Para o nosso caso principal (previdenciário no TRF4) ela não substitui o crawler. Pode complementar
em STJ/STF (busca semântica, rápida, com monocráticas) e em legislação com versões.
