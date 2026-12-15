# 2026-12-07 — STJ pelos dados abertos (PRC-1476)

## Pedido (prompts diretos do usuário, mesma sessão)

1. Testar o Pandex (PR #13) e comparar com o nosso sistema. O Pandex devolvia o STJ, e o
   nosso não, porque o SCON está atrás do desafio interativo do Cloudflare desde 27/07/2026.
2. "vale a pena ou nao?" Recomendação: não pagar o Pandex e montar nós mesmos a rota do STJ
   pelo portal de dados abertos, que não tem Cloudflare.
3. "até quando os dados abertos estão atualizados?" Medido: íntegras D-1, espelhos até 31/10/2026.
   O STJ **não publicou o texto de fev–set/2026** (13/02/2026: 0 de 2.900 acórdãos com texto).
4. **Decisão do usuário:** "podemos pegar só de 04/01/2021 para cá, nao precisamos de todo o
   período, isso não traz grande utilidade pratica até porque tudo mudou de lá para cá".
5. **Decisão do usuário:** "o H2 é onde mora o JurCrawler? se for ali sim, pode deixar lá".
   O índice mora no volume `jur_jur-dados` do h2.
6. "blz, segue." Implementar o desenho combinado.

## Desenho combinado

- Índice SQLite FTS5 (`node:sqlite`, sem dependência nova) juntando:
  - íntegras do DJe (`integras-de-decisoes-terminativas-e-acordaos-do-diario-da-justica`)
    de 04/01/2021 em diante;
  - espelhos de acórdãos dos 10 órgãos (ementa oficial).
- `jur stj` passa a consultar o índice. O SCON fica em `--scon`.
- `-n` passa a ser a verificação: consulta o índice e **reabre o arquivo oficial do dia** para
  conferir `SeqDocumento` + classe + número.
- Atualização diária no próprio container, às 06:00 de SP. Ela refaz os últimos 30 dias,
  porque o STJ republica dias e completa textos depois.

## Regras de negócio que o review deve checar

- **Recorte 04/01/2021+** (decisão do usuário). Espelho com julgamento anterior fica fora.
- **Lacuna fev–set/2026 nunca é silenciosa.** Documento sem texto aparece como ficha
  (`temInteiroTeor: false`). Acórdão do período é achado pela ementa do espelho
  (`fonte: dados-abertos/espelho`). Os dois casos geram `avisos[]`.
- **Republicação sem texto não apaga texto já indexado.**
- **Órgão deduzido é marcado.** Parte dos acórdãos diz só "acordam os Ministros da Turma".
  - O órgão vem do espelho; sem espelho, é deduzido do órgão dominante (≥ 90%, mínimo de 5)
    do mesmo ministro no mesmo ano.
  - Fica `orgaoInferido: true`, com aviso. Sem dominância, fica null: não chutamos.
- **Data de julgamento.** Monocrática não traz data no texto. `-di/-df` caem na data de
  publicação para esses documentos, e a saída diz quantos foram.
- **Ausência no índice não prova inexistência** (pode ser anterior a 2021). CNJ é recusado com
  motivo: os dados abertos não têm CNJ.
- **Flags só do SCON** (`--uf`, `--nota`, `--repetitivos`, bases súmula, informativo e tese) dão
  erro explícito, em vez de serem ignoradas. `--temas` segue no `processo.stj.jus.br`.
- **O servidor não abre mais navegador remoto (Steel) para o STJ.** A sessão paga com
  resolvedor só servia ao SCON.
  - O mecanismo de tentativa assistida continua no código, mas sem tribunal (`ASSISTIDOS`
    vazio). Os testes o exercitam com o TJMA.

## Decisões técnicas

- **FTS5 sem conteúdo (`content=''`, `contentless_delete=1`).** A primeira carga no h2 media
  ~48 MB por dia de DJe, com o texto guardado duas vezes. A busca só usa `rowid` + `MATCH`.
- **Leitor de zip próprio** (EOCD + deflate via `zlib`): a imagem não tem `unzip`, e não vale
  uma dependência para isso.
- **Tipo canônico.** O portal grafa "DECISAO" em 2021 e "DECISÃO" em 2025.
- **Classe do espelho.** `siglaClasse` vem com o recurso ("AgInt nos EDcl no REsp"); a classe é
  a última sigla.
- **Sincronização em processo filho** (`jur stj --sync`), no padrão da sentinela: sem cron no
  host. Sem índice no boot, a primeira carga começa 5 minutos depois.
- **Node ≥ 22.23 para o FTS5.** O 22.14 local não tem; os testes do índice pulam com motivo.

## Carga inicial

Começou no h2 em 07/12/2026 às 20:30 Z, em `/dados/stj/stj-dados-abertos.sqlite`, rodando
com o script da branch copiado para o container. Ritmo: ~5–10 s por dia de DJe, ~1.340 dias.

## Correções após a carga real no h2 (09/12/2026)

- **Índice por número do processo.** A busca que separa os acórdãos só com espelho (`NOT EXISTS`) e a consulta por classe+número usavam `upper(classe)` e varriam a tabela de 34 GB inteira. Novo índice `ix_doc_num` e teste de plano de consulta.
- **Dois formatos de metadados (e de zip e de texto).** O zip de 2022–2023 guarda os textos numa pasta do dia (`20220503/<seq>.txt`) e a quebra de linha do texto é só `\r`, o que escondia a ementa. Em 2022–2023 o STJ publicou `seqDocumento`, `ministro`, datas em milissegundos e recurso por extenso; 2021 e 2024+ usam `SeqDocumento`, `NM_MINISTRO`, datas `AAAA-MM-DD` e sigla. A carga pulava o formato 2022–2023 sem avisar (2023 inteiro ficou de fora). `normalizarMetadado` aceita os dois, e registro sem número de documento agora entra em `erros` da sincronização em vez de sumir.
- **Arquivos mensais e zip sem extensão.** Fev, mar, abr e jul/2022 foram publicados num arquivo por mês (`metadados202202.json` + `202202.zip`, ~61 mil decisões em fevereiro), e alguns zips estão cadastrados com URL `.../download/___`. A unidade de carga passa a aceitar `AAAAMM`, e o zip é reconhecido também pelo nome do recurso. Dias que seguem sem zip na fonte (04/02/2024 e cinco dias de 2026) entram só com a ficha.

## Estado final da carga (09/12/2026, release 1.6.0 no h2)

Contagem no índice de produção depois da etapa 2 da carga de reparo:

| Ano | Documentos | Com íntegra | Acórdãos | Acórdãos com ementa |
|---|---:|---:|---:|---:|
| 2021 | 533.230 | 525.242 (98%) | 101.142 | 101.065 |
| 2022 | 553.579 | 512.301 (93%) | 111.418 | 111.412 |
| 2023 | 549.641 | 509.871 (93%) | 130.946 | 129.742 |
| 2024 | 640.883 | 630.511 (98%) | 143.690 | 139.522 |
| 2025 | 705.075 | 661.085 (94%) | 198.426 | 187.546 |
| 2026 | 669.553 | 250.867 (37%) | 211.793 | 62.619 |

**2026 está incompleto na fonte, não na carga.** Em vários dias de 2026 o STJ publicou o
metadado completo e um zip de textos quase vazio. Exemplo: em 12/02/2026 o metadado tem 4.960
decisões e o zip (`textos20260212.zip`, 5 KB, de 14/02/2026) tem **um** `.txt`. Somando os
tamanhos na fonte, fevereiro/2026 tem 4,3 MB de zips para 32,7 MB de metadados, quando 2025
fica entre 110 e 290 MB por mês. Outubro/2026 veio completo. Os documentos sem texto ficam
pesquisáveis pela ficha e pelo espelho e aparecem como "só espelho". Se o STJ republicar um
zip, o `last_modified` muda e a sincronização diária baixa de novo (ela refaz os últimos 30
dias e reprocessa qualquer arquivo alterado).

**Erro conhecido e externo:** o espelho da Segunda Seção de 29/02/2024 é JSON inválido na
fonte. Ele falha em toda sincronização, com
`espelhos:S2:20240229: Expected ',' or ']' after array element`, e por isso o relatório volta
`success: false` mesmo quando todo o resto entrou. Esse erro já aparecia na carga inicial.
