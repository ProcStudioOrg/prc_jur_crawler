# Falcão pela Steel com proxy; Kernel em pausa

Origem: relatório do agente-fixer de 02/12/2026 (Kernel em 401 e Steel em 403 no Falcão) e pedido de Bruno pelo Telegram.

Falas de Bruno:
- "eu nao vou assinar o Kernel por enquanto, sao 30 dolares por mes, no momento nao faz sentido, apenas vamos continuar monitorando"
- Depois da proposta (Steel com proxy só no Falcão): "Beleza. Pode fazer. Não remova 100% o Kernel, vou reativar no futuro".

Medições (02/12/2026, dentro do container do h2):
- Kernel: `POST /browsers` responde 401 "Invalid or disabled API key".
- Steel sem proxy → `jurisprudencia.jt.jus.br`: 403 em 3 de 3 sessões, IPs 128.14.93.x.
- Steel com `useProxy: true` → Falcão: 200.
- Steel sem proxy → TRF3: 200.

Decisões:
- Perfil por comando do Falcão com `proxy: true`; só a Steel usa a opção. Kernel segue sem proxy e na ordem padrão.
- Kernel não sai do código nem da ordem padrão; em produção, `JUR_NAVEGADOR_REMOTO=steel` no `infra/.env` do h2 até a reativação.
- Release patch 1.5.6.
