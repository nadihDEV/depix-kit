# @depix-kit/panel

> **Projeto não oficial.** Sem vínculo com a empresa que opera a API. Todos os dados são fictícios e vêm do simulador local.

Painel web de conciliação e operação (Next.js). Em `pnpm dev` ele sobe junto com o simulador, sem configuração:

- registra os próprios webhooks no simulador (`/_sim/webhooks`);
- roda o conciliador de `@depix-kit/reconcile` em laço, respeitando 80% dos limites documentados;
- guarda as observações em SQLite (`.data/panel.db`).

## Telas

| Rota                        | O que mostra                                                                         |
| --------------------------- | ------------------------------------------------------------------------------------ |
| `/deposits`, `/withdrawals` | Listas com filtros, status confirmado vs. provisório, exportação CSV                 |
| `/tx/:kind/:id`             | Linha do tempo (webhooks, consultas, notas), divergências e ações                    |
| `/divergences`              | Tudo o que webhooks, GETs e a lista de depósitos não concordam                       |
| `/med`                      | MEDs abertos e acompanhamento (desfecho não documentado: suposição)                  |
| `/simulator`                | Só com simulador local: cenários, pagar Pix, abrir MED, relógio, reenvio de webhooks |

## Regras do painel

- O status confirmado vem sempre de uma consulta (GET). Webhook é provisório até ser confirmado.
- A API não lista saques: entram os criados pelo painel ou pela CLI, os que chegam por webhook e os importados pelo id.
- A API não informa a data de criação na listagem; a coluna "Primeiro registro" é quando o painel viu a operação.
- Hosts de produção são recusados. Hosts que não são loopback exigem `DEPIX_ALLOWED_HOSTS`.
- O painel recusa cabeçalho Host que não seja local (proteção contra DNS rebinding).
- O CSV escapa células que uma planilha executaria como fórmula.

## Variáveis

| Variável                                              | Padrão                                                                       |
| ----------------------------------------------------- | ---------------------------------------------------------------------------- |
| `DEPIX_BASE_URL`                                      | `http://127.0.0.1:4010/api` (simulador)                                      |
| `DEPIX_CLIENT_ID`, `DEPIX_CLIENT_SECRET`              | credenciais fictícias do simulador (só em loopback)                          |
| `DEPIX_WEBHOOK_SECRETS`                               | segredo fictício do simulador (só em loopback); vários separados por vírgula |
| `DEPIX_PANEL_URL`                                     | `http://127.0.0.1:3000`                                                      |
| `DEPIX_PANEL_STORE`                                   | `.data/panel.db` (ou `memory`)                                               |
| `DEPIX_PANEL_POLL_MS`                                 | `5000`                                                                       |
| `DEPIX_PANEL_ALLOWED_HOSTS`                           | vazio; nomes extras aceitos no cabeçalho Host além de loopback               |
| `DEPIX_PANEL_POLLER`, `DEPIX_PANEL_REGISTER_WEBHOOKS` | `off` desliga                                                                |

Referência: documentação pública da API Pix2DePix (docs.eulen.app).

## Testes

```sh
pnpm --filter @depix-kit/panel test        # unitários (filtros, CSV, guardas de config)
pnpm --filter @depix-kit/panel test:e2e    # Playwright: sobe simulador e painel em portas próprias
CHROME_PATH=/usr/bin/google-chrome pnpm --filter @depix-kit/panel test:e2e   # usa um Chrome já instalado
```

As capturas ficam em `apps/panel/test-results/screens/`.
