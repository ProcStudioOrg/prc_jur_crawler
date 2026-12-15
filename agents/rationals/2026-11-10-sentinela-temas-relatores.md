# Insumos de tema e relator para a sentinela

Origem: colheita feita com o Bruno em 10/11/2026 (PR #9). Os três arquivos ficaram fora do
versionamento até 15/11 e entram como insumo, sem código que os leia.

- `jur/tests/temas-busca.json`: gama de temas para gerar casos de teste do scraper, em rodízio,
  combinados com período, magistrado e órgão. Definida com o Bruno em 10/11/2026.
- `jur/tests/temas-volume.json`: volume mensal no Google Brasil (SEMrush, base br) para
  priorizar os temas. Decisão registrada no `_comentario`: volume serve para priorizar, não para
  excluir; frase composta de jurisprudência costuma ter volume zero e é consulta válida.
- `jur/tests/juizes-por-tribunal.json`: relatores colhidos rodando a CLI em 6 temas na janela
  de um ano, com a rebusca por `-r` para conferir o filtro de relator. Só nome e órgão públicos.

Nada na sentinela lê esses arquivos ainda; ligá-los é trabalho futuro. Sem versão nova: não muda
crawler, API nem MCP.
