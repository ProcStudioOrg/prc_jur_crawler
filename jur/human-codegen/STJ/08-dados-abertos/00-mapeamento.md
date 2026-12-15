# STJ — dados abertos (rota que substitui o SCON bloqueado)

Medido em 07/12/2026. Card: PRC-1476. Escopo decidido pelo Bruno: **só de 04/01/2021 em diante**.

Portal: `https://dadosabertos.web.stj.jus.br` (CKAN; API em `/api/3/action/package_show?id=<conjunto>`).
**Sem Cloudflare**: HTTP 200 por `curl` com User-Agent comum, sem cookie e sem desafio.

## Conjuntos usados

### 1. Íntegras — `integras-de-decisoes-terminativas-e-acordaos-do-diario-da-justica`
- Um par de recursos por dia de publicação no DJe: `metadadosAAAAMMDD.json` + `textosAAAAMMDD.zip`.
- 04/01/2021 → 03/12/2026, com 1.341 zips e 13,8 GB compactados (zip mediano de 8,4 MB; um dia cheio descompactado ≈ 26 MB).
- Há dias com **dois** recursos de metadados com o mesmo nome (republicação, ex.: 20260213, 20261202). Use o último (`position` maior).
- **Metadados** (todos os campos sempre presentes): `SeqDocumento` (id; nome do .txt no zip), `dataPublicacao`,
  `tipoDocumento` (`ACÓRDÃO` | `DECISÃO`), `numeroRegistro` (12 dígitos), `processo` ("HC 997282"),
  `dataRecebimento`, `dataDistribuição` (com acento na chave), `NM_MINISTRO`, `recurso` ("AgRg  ", com espaços),
  `teor` ("Negando", "Concedendo"…), `descricaoMonocratica`, `assuntos` (códigos, dois formatos diferentes).
- 🔴 **Não há órgão julgador nem ementa como campo.** O órgão está no texto ("acordam os Ministros da SEXTA TURMA")
  e a ementa vem dentro da íntegra, depois do marcador `EMENTA<br>` (que aparece **duas vezes** no acórdão).
- **Texto**: `<SeqDocumento>.txt`, HTML mínimo (`<br>`), com seções ACÓRDÃO / EMENTA / RELATÓRIO / VOTO.
  Amostra: `amostras/integra-acordao-317769441.txt`.

#### 🔴 Os textos de 2026 estão incompletos — metadados sim, íntegra não
Contagem real (um dia do meio de cada mês; textos no zip ÷ registros nos metadados):

| Dia | Acórdãos com texto | Decisões com texto |
|---|---|---|
| 16/12/2025 | 1337/1337 | 1925/1979 |
| 16/01/2026 | 1/1 | 1033/1033 |
| 13/02/2026 | **0/2900** | **3/1689** |
| 17/03/2026 | 593/1460 | 1448/2179 |
| 16/04/2026 | **0/1019** | 409/1382 |
| 18/05/2026 | 552/1257 | 1776/2076 |
| 17/06/2026 | **2/60** | **0/2403** |
| 16/07/2026 | 75/105 | 208/2679 |
| 18/08/2026 | **9/1696** | **65/2984** |
| 16/09/2026 | 13/357 | 163/1603 |
| 29/09/2026 | 814 textos / 3830 registros | |
| 16/10/2026 | 89/89 | 2486/2486 |
| 16/11/2026 | 654/654 | 1017/1017 |
| 02/12/2026 | 2/392 | 39/5328 |

Pela razão tamanho-do-zip ÷ tamanho-dos-metadados por mês (≈7 quando completo), 2021–jan/2026 estão completos e
**fev–set/2026** são lacunosos. O zip nunca traz texto de outro dia (0 .txt sem metadado), então o texto que falta **não**
aparece depois em outro arquivo — não verificado se o STJ republica o próprio dia mais tarde (o 02/12 pode ser só atraso).
A Pandex usa a mesma fonte: o documento 400853877 que ela devolveu está no zip de 29/09/2026.

**Complemento (11/12/2026, `src/STJComplemento.js`).** Medido de novo: o STJ não republicou nenhum desses zips
(12/02/2026 segue com 5 KB e um .txt para 4.960 decisões), e dias novos continuam saindo assim (09/12/2026: zip
de 13 KB). Duas fontes oficiais cobrem o que falta:

- **Acórdão — PDF da íntegra no julgamento eletrônico.** `processo.stj.jus.br/processo/julgamento/eletronico/documento/mediado/?documento_tipo=integra&documento_sequencial=<SeqDocumento>&registro_numero=<numeroRegistro>&peticao_numero=-1&publicacao_data=<AAAAMMDD>&formato=PDF`
  devolve uma página com o `<iframe>` do PDF; o PDF só sai com o cookie de sessão dessa página (sem ele:
  `Chamada inválida.`). Os três parâmetros estão no metadado. Host atrás do Cloudflare, mas **sem desafio**
  (medido: 0,3 s a página, 0,5–7 s o PDF). Para decisão monocrática o mesmo endereço responde 302.
  A Revista Eletrônica (`REJ.exe/ITA`) devolve PDF de 0 byte fora do browser.
  **Limite (medido no h2):** o 16º pedido em ~3 s responde 429 com `Retry-After: 60`; a penalidade acaba
  no tempo dito. **Uma sessão serve para qualquer documento:** o PDF de outro acórdão sai com o cookie e o
  Referer da página intermediária do primeiro (sem o Referer: `Chamada inválida.`), então é 1 pedido por
  acórdão. A 4,3 s por pedido, 20 de 20 sem 429.
- **Decisão — DJEN do CNJ.** `comunicaapi.pje.jus.br/api/v1/comunicacao?siglaTribunal=STJ&dataDisponibilizacaoInicio=D&dataDisponibilizacaoFim=D&itensPorPagina=100&pagina=N`,
  pública, sem chave. 12/02/2026: 14.427 comunicações em 145 páginas (pauta 5.792, acórdão 3.160, decisão
  2.729…). A decisão do metadado com publicação no dia D foi disponibilizada no DJEN no dia útil anterior:
  2.843 de 2.843 registros casados. Nem sempre é o dia anterior: a publicação de 09/12/2026 (quarta)
  veio do DJEN de 04/12 (sexta), porque 07/12 saiu vazio e 08/12 é o Dia da Justiça (1.388 de 1.388). No teste real, 2.901 de 2.907 decisões preenchidas (4 ambíguas,
  2 ausentes), 137 s por dia. O acórdão no DJEN traz só o dispositivo (~900 caracteres, sem ementa).

### 2. Espelhos — `espelhos-de-acordaos-<orgao>` (10 conjuntos)
- Corte Especial, 1ª a 3ª Seções e 1ª a 6ª Turmas. Um JSON por mês (`AAAAMMDD.json`, último dia do mês), de 05/2022 a **31/10/2026**.
- O arquivo do mês traz os espelhos **produzidos** naquele mês, não os julgados naquele mês: `20260831.json` da 1ª Turma
  tem 676 registros, com julgamento de 23/09/2024 a 24/08/2026.
- Campos: `id`, `numeroProcesso`, `numeroRegistro`, `siglaClasse`, `descricaoClasse`, `nomeOrgaoJulgador`, `ministroRelator`,
  `dataPublicacao` ("DJE        DATA:27/09/2024"), **`ementa`**, `tipoDeDecisao`, `dataDecisao` (AAAAMMDD), `decisao`,
  `jurisprudenciaCitada`, `notas`, `informacoesComplementares`, `termosAuxiliares`, `teseJuridica`, `tema`,
  `referenciasLegislativas`, `acordaosSimilares`. Amostra: `amostras/espelho-primeira-turma-20260831-1-registro.json`.
- É o que **cobre a lacuna de acórdãos** de 2026: o espelho tem ementa, órgão e relator mesmo quando a íntegra não veio.
  Decisão monocrática não tem espelho.

### 3. Precedentes qualificados — `precedentes-qualificados`
- `Temas.csv`, `Processos.csv` (e mais 4 recursos), atualizados diariamente. Substitui o `--temas` do SCON.

## Fora do escopo
- `integras-de-decisoes-terminativas-e-acordaos-2008-2020` (fecha em 20/11/2019): decisão do Bruno, sem utilidade prática.

## Onde mora
h2, volume `jur_jur-dados` (361 GB livres, 31 GB RAM, 8 vCPU em 07/12/2026).
