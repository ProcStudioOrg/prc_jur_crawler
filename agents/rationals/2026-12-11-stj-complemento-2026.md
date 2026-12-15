# STJ: completar os textos que o STJ publicou sem íntegra (2026)

## Pedido

Depois da carga do índice do STJ pelos dados abertos (PRC-1476, rational
`2026-12-07-stj-dados-abertos.md`), a contagem final mostrou 2026 com íntegra em só 37% dos
documentos. Bruno, em 11/12/2026: "BOM DIA PODE PROSSEGUIR. TEMOS COMO MELHORAR ESPECILAMENTE 2026 ?"

## O que foi medido

- **A lacuna é da fonte e continua.** Em 11/12/2026 o STJ não tinha republicado nenhum zip de
  2026: 12/02/2026 segue com 5 KB (um `.txt`, de 14/02/2026) para 4.960 decisões no metadado.
  Dias novos saem igual (09/12/2026: zip de 13 KB).
- **Revista Eletrônica (`REJ.exe/ITA`)**: PDF de 0 byte fora do browser, com e sem sessão. Descartada.
- **Julgamento eletrônico** (`processo.stj.jus.br/processo/julgamento/eletronico/documento/mediado/`):
  com `documento_sequencial` = SeqDocumento, `registro_numero` e `publicacao_data` do metadado,
  devolve a página com o PDF; o PDF exige o cookie dessa página (sem ele, `Chamada inválida.`).
  Íntegra completa (ementa, acórdão, relatório, voto). Sem desafio do Cloudflare; 0,3 s a página,
  0,5–7 s o PDF. Para DECISÃO monocrática o mesmo endereço responde 302.
- **DJEN do CNJ** (`comunicaapi.pje.jus.br`): pública, sem chave. Traz a decisão monocrática
  inteira (mediana ~4.200 caracteres). Acórdão no DJEN é só o dispositivo (~900 caracteres,
  sem ementa). A decisão com publicação em D sai disponibilizada no dia útil anterior: 2.843 de
  2.843 registros de 12/02/2026 casados com o DJEN de 11/02.
- O número CNJ não serve para casar: AREsp/REsp levam o número da origem, não derivável do registro.

## Decisões

- **Acórdão pelo PDF do STJ, decisão pelo DJEN.** Cada fonte onde ela é completa.
- **Casamento da decisão pelo registro do STJ** que o DJEN traz no cabeçalho ("(2024/0282721-0)"),
  só com itens cujo corpo começa por `DECISÃO` (o despacho sai no mesmo tipo do DJEN e não está no
  metadado). Registro com quantidade diferente de decisões no metadado e no DJEN fica sem texto
  (contado como ambíguo): não chutamos qual texto é de qual documento.
- **Recua até 4 dias corridos** no DJEN (fim de semana e feriado), só enquanto falta casar.
- **Proteção do host do STJ:** 2 sessões em paralelo, 0,5 s entre pedidos, e a rodada para depois
  de 5 recusas seguidas (403/429/503/`cf-mitigated`). O host não é o SCON, mas é do STJ: um bloqueio
  dele afetaria o `--temas`.
- **Órgão e data de julgamento** saem do trecho a partir de "acordam", com espaços normalizados:
  no PDF o dispositivo vem depois da ementa (além dos 3.000 caracteres que `extrairOrgao` lê) e
  quebra a frase no meio ("Sessão Virtual de\n03/02/2026").
- **Rodapé de assinatura** do PDF (repetido em toda página, no meio do parágrafo) é removido.
- **Proveniência visível:** `fonte_texto` no índice e `fonteTexto` no resultado; `urlFonte`
  aponta para o PDF do STJ ou para a publicação no DJ. A reingestão diária do dia (zip ainda vazio)
  preserva texto, fonte e link.
- **Daily + recuperação separada:** o `--sync` completa os últimos 45 dias; o passado é
  `--complementar --complementar-desde`, rodado uma vez em segundo plano no h2.

## Teste real (12/02/2026, índice temporário, zip vazio)

- Acórdãos: 6 de 6 com íntegra e ementa, 3,3 s (≈0,55 s por acórdão com 2 sessões).
- Decisões: 2.901 de 2.907 (4 ambíguas, 2 sem publicação no DJEN), 137 s pelo DJEN do dia.
- Estimativa para 2026 inteiro no h2: ~150 mil acórdãos sem texto ≈ 23 h; ~270 mil decisões
  ≈ 230 dias de DJEN ≈ 9 h.

## Pendências

- Rodar `jur stj --complementar --complementar-desde 2026-01-01` no h2 depois do deploy.
- 2021–2025 têm lacunas menores (5–7% sem texto); a mesma recuperação vale para eles, se o DJEN
  cobrir esses anos (não medido).
- Espelho S2 de 29/02/2024 continua JSON inválido na fonte (erro em toda sincronização).

## Primeira rodada no h2 e correções (1.7.1)

- **Limite do STJ.** No h2 a rodada parou depois de 8 acórdãos: 5 respostas 429 seguidas. O
  julgamento eletrônico limita ~15 pedidos por minuto por IP (o 16º, em 3 s, leva 429 com
  `Retry-After: 60`) e a penalidade termina no tempo informado. Não é o desafio do Cloudflare.
  O teste local anterior (6 acórdãos) ficou abaixo do limite e não mostrou isso.
- **Uma sessão serve para todos.** O cookie e o Referer da página intermediária de um acórdão
  liberam o PDF de qualquer outro. Sem o Referer: `Chamada inválida.`. Com isso fica 1 pedido
  por acórdão. Decisão: série, um pedido a cada 4,3 s (~14 por minuto), 429 espera o
  `Retry-After`; ~20 mil acórdãos por dia, ~1 semana para 2026. Teste real: 20 de 20, 86 s, sem 429.
- **Recuo do DJEN.** 09/12/2026 ficou 0 de 1.402 porque a disponibilização foi 04/12: 07/12
  saiu vazio no DJEN e 08/12 é o Dia da Justiça. O recuo passou de 4 para até 10 dias, parando
  no primeiro dia que casa (uma publicação vem de uma disponibilização). Também o DJEN de
  11/08/2026 vem vazio.
- **Trava.** A recuperação leva dias e cruza as sincronizações das 06:00. As duas disputariam
  o limite do STJ e a escrita no SQLite. Por isso há uma rodada de complemento por índice (arquivo
  com pid), e o diário pula enquanto ela roda. Há também `busy_timeout` de 5 min.

## Hífen de palavra composta (1.7.5, 12/12/2026; era 1.7.3 no PR, renumerada no merge)

- **Como apareceu.** Na primeira busca real em produção ("auxílio-acidente e termo inicial",
  acórdãos de fev–nov/2026), a ementa do AgInt no AREsp 3220545 veio como "AUXÍLIOACIDENTE".
  O `pdftotext` no modo padrão desfaz a hifenização no fim da linha e cola as duas partes. Com
  `-raw` o hífen fica ("AUXÍLIO-" + "ACIDENTE").
- **Medição.** Em 16 PDFs de 2026 (4 + 12 sorteados), todo hífen de fim de linha é de palavra
  composta ou é travessão; nenhuma palavra foi quebrada por sílaba. **Decisão:** usar `-raw` e
  juntar "letra-⏎letra" como "letra-letra", mesmo com rodapé de página no meio.
- **O que já tinha entrado.** Os ~10 mil acórdãos completados pela 1.7.1 voltam à fila com
  `--complementar-refazer-pdf`: saem texto, ementa e FTS; órgão e data de julgamento ficam.
  As decisões do DJEN não são afetadas, porque vêm em HTML.
- **Ritmo real no h2:** 10 mil acórdãos de 20:44 a ~08:30 UTC (~850/h, o previsto), quando o
  deploy da 1.7.2 (agente-fixer, TJPR) recriou o container e matou a rodada. Deploy no h2
  durante a recuperação a interrompe; ela é retomada rodando o comando de novo.
- **Reabertura segura (revisão do PR #20, aplicada no merge em 15/12/2026).** A reabertura roda
  dentro da trava do complemento: com outra rodada em andamento, a flag sai com erro sem apagar
  nada. E é de uma vez por índice (marca `acordaos-pdf-raw` na tabela `manutencao`, gravada na
  mesma transação): repetir o comando depois de um deploy só retoma a fila, em vez de apagar os
  acórdãos já baixados com `-raw` e recomeçar as ~12 h.
