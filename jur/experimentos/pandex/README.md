# Experimento: Pandex x jur_crawler

Pandex (https://www.pandex.io, docs em https://docs.pandex.io) é uma API + MCP de dados
jurídicos de ~52 países. Objetivo aqui: comparar o potencial deles com o nosso crawler.

## Chave
`PANDEX_API_KEY` em `jur/.env` (gitignored; nunca commitar). Plano **free**: 50 chamadas/dia,
10/min, zera à meia-noite UTC. `usage` não conta no limite.

## Cobertura Brasil (consultada em 07/12/2026, `sources?jurisdiction=br`)
- STJ (`br.stj_2008` + `br.stj`), via dados abertos do STJ: ~4,4 mi documentos, inclusive monocráticas
- STF (acórdãos, monocráticas, súmulas): ~1,1 mi
- TST: só súmulas/OJs/precedentes normativos (sem acórdãos)
- Legislação federal (normas.leg.br) com versões
- **Sem TJ, TRF, TRT, TCs, CARF, CRPS.** Essa é a maior parte do que o nosso crawler cobre.

## Uso
    cd jur
    node experimentos/pandex/pandex.js usage
    node experimentos/pandex/pandex.js sources
    node experimentos/pandex/pandex.js search '"auxílio-acidente" lesão mínima' --source br.stj --limit 20
    # comparar com um resultado nosso já salvo (sem chamar o tribunal de novo):
    ./bin/jur stj -q 'auxilio-acidente e lesao e minima' -o resultados/stj-aa.json
    node experimentos/pandex/pandex.js compare '"auxílio-acidente" lesão mínima' --source br.stj --nosso resultados/stj-aa.json

`compare` cruza processos por "CLASSE NÚMERO" e lista os que estão nos dois lados, só na Pandex e só no nosso.

## Diferenças já vistas
- Busca híbrida (texto + semântica) em nível de parágrafo, com resposta em cerca de 70 ms. Nós
  dirigimos o portal oficial: é mais lento, mas sempre atual e verificável na fonte.
- `url` do hit aponta para o JSON de metadados diário dos dados abertos do STJ, não para o
  acórdão. Para citar, ainda passa pelo `jur-verificador`.
