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

## Desfecho (mesma sessão, 07/12/2026)
- Teste de legislação (1 chamada, "auxílio-acidente"): o art. 86 da Lei 8.213 aparece, mas com metadado errado ("Lei de Cotas"), redação de 1997 marcada como vigente, §§ 2º a 4º só via decretos revogados, e os arts. 19-21, 26 e 104 ausentes.
- Achado decisivo: a fonte da Pandex para o STJ são os **dados abertos do STJ** (`dadosabertos.web.stj.jus.br`), que respondem **sem Cloudflare**. Dá para reconstruir o STJ nós mesmos, verificável na fonte oficial.
- Recomendação aceita pela direção da conversa: **não assinar** (nem a oferta de fundador até 14/12). Ficar no plano free para uso interno, e o PR fica como experimento.
- **Decisão do Bruno:** a nova rota do STJ ingere **só de 04/01/2021 em diante**. O acervo 2008–2019 não tem utilidade prática ("tudo mudou de lá para cá"). Card: PRC-1476.
