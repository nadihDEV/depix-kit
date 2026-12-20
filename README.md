# depix-kit

> **Projeto não oficial.** O depix-kit não tem vínculo com a [removido], não é endossado nem mantido por ela. Ele nunca chama a API de produção, não traz credenciais e todos os dados nele são fictícios. Cada comportamento da API vem da documentação pública da [removido] em [docs.eulen.app](https://docs.eulen.app/) e está citado no código. O que a documentação não diz está marcado como suposição.

[English](README.md) · [Arquitetura](docs/architecture.md) · [Comportamentos e fontes](docs/behaviors.md)

Um kit para equipes que integram a API Pix2DePix: um SDK tipado em TypeScript, um simulador local, um painel de conciliação e uma CLI.

![O painel de conciliação rodando contra o simulador](docs/media/panel.gif)

## O problema

Integrar uma API de pagamentos é a parte fácil. O trabalho está em manter a contabilidade certa depois. Pela documentação pública:

- **Não há chave de idempotência nem referência do cliente.** Quando um `POST /deposit` estoura o tempo, não dá para saber se o QR code existe, e tentar de novo pode criar um segundo.
- **Webhooks são sinais, não fatos.** Usam um segredo compartilhado, não uma assinatura. A documentação diz que reenvio e ordem são de melhor esforço, e se contradiz nos detalhes. Um webhook atrasado pode descrever um estado mais antigo.
- **O status não é monotônico.** Um depósito que parecia final pode virar `refunded` depois de um MED (pedido de devolução do Pix). Um saque marcado como `sent` pode voltar como `returned`.
- **As listas têm limite.** `GET /deposits` devolve no máximo 200 linhas, sem paginação, e não existe endpoint para listar saques.
- **Não há sandbox.** Testar esses casos contra a API real não é uma opção.

O depix-kit trata cada webhook, consulta de status e linha de lista como uma observação, calcula o estado confirmado a partir delas e mostra cada ponto em que elas discordam.

## Começo rápido

Precisa de Node 22.13+ e pnpm 10.

```sh
pnpm install
pnpm dev
# abra http://127.0.0.1:3000
```

O `pnpm dev` sobe o simulador na porta `:4010` com sete dias de histórico fictício e depois sobe o painel na `:3000`. O painel registra os próprios webhooks no simulador e começa a conciliar. Não há nada para configurar.

## O que tem dentro

| Pacote                                       | O que é                                                                                                                                                                                               |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@depix-kit/sdk`](packages/sdk)             | Cliente tipado: renovação do JWT, tabela de retry com fonte citada em cada linha, tentativas gravadas antes do envio, recuperação de depósito, validação de endereço por rede, verificação de webhook |
| [`@depix-kit/simulator`](packages/simulator) | Substituto local da API, com cenários (timeouts, duplicatas, webhooks fora de ordem, MEDs, limites de taxa) e uma API de controle em `/_sim`                                                          |
| [`@depix-kit/reconcile`](packages/reconcile) | Motor de conciliação puro: observações só de acréscimo, projeção, 17 tipos de divergência, um planejador de consultas que fica em 80% dos limites de taxa                                             |
| [`@depix-kit/cli`](packages/cli)             | Comando `depix-kit` para scripts e suporte: criar, consultar, recuperar, verificar webhooks, conciliar                                                                                                |
| [`apps/panel`](apps/panel)                   | Painel em Next.js: listas de depósitos e saques, linha do tempo por transação, divergências, MEDs, exportação CSV, modo escuro                                                                        |

## Arquitetura

```mermaid
flowchart LR
  SDK["@depix-kit/sdk"]
  REC["@depix-kit/reconcile<br/>(puro, sem I/O)"]
  SIM["@depix-kit/simulator"]
  CLI["@depix-kit/cli"]
  PANEL["apps/panel"]
  CLI -->|SDK| SIM
  PANEL -->|SDK, só no servidor| SIM
  SIM -->|webhooks| PANEL
  PANEL --> REC
  CLI --> REC
  REC -. tipos .-> SDK
  PROD[("API de produção")]
  SDK -.-x|bloqueada por padrão| PROD
  CLI -.-x|sempre bloqueada| PROD
  PANEL -.-x|sempre bloqueada| PROD
```

O host de produção está bloqueado em três camadas. O SDK não tem URL padrão e recusa o host de produção a menos que você passe `allowProduction: true`, o que este repositório nunca faz. A CLI e o painel recusam sem exceção. Os testes rodam com a rede externa bloqueada, e a CI procura o host no repositório. Mais em [docs/architecture.md](docs/architecture.md).

## Exemplos do SDK

Criar um depósito e recuperá-lo se a resposta se perder:

```ts
import { createDepixClient, DepixIndeterminateOperationError } from '@depix-kit/sdk';

const client = createDepixClient({
  baseUrl: 'http://127.0.0.1:4010/api', // o simulador
  credentials: {
    clientId: process.env.DEPIX_CLIENT_ID!,
    clientSecret: process.env.DEPIX_CLIENT_SECRET!,
  },
  onAttempt: (attempt) => db.saveAttempt(attempt), // registro de cada POST antes do envio
});

try {
  const { data } = await client.deposit({ amountInCents: 1500, timeout: 3600 });
  console.log(data.id, data.qrCopyPaste);
} catch (err) {
  if (!(err instanceof DepixIndeterminateOperationError)) throw err;
  // O QR code pode existir. Não reenvie: procure.
  const found = await client.recoverDeposit(err.attempt, { knownIds: await db.knownQrIds() });
  if (found.kind === 'found') console.log('foi criado:', found.deposit.qrId);
}
```

Receber webhooks (qualquer framework que use `Request` e `Response`):

```ts
import { createWebhookHandler } from '@depix-kit/sdk';

export const POST = createWebhookHandler({
  type: 'deposit',
  secrets: [process.env.DEPIX_WEBHOOK_SECRET!], // mais de um permite fazer rotação
  async onEvent(event, { webhookId }) {
    await queue.push({ qrId: event.qrId, webhookId }); // depois confirme com GET /deposit-status
  },
});
```

Conferir um endereço antes de usá-lo:

```ts
import { validateAddress } from '@depix-kit/sdk';

const v = validateAddress(address, { purpose: 'deposit' });
if (!v.valid) throw new Error(v.message); // rede errada, checksum inválido, prefixo não suportado
```

## Estratégia de retry

A API não tem chave de idempotência, então o SDK nunca repete uma escrita, a não ser quando a API garante que nada foi criado. A política é uma tabela de dados (`RETRY_RULES`), e cada linha cita a documentação.

| Situação                                         | Leituras                      | Escritas                                    |
| ------------------------------------------------ | ----------------------------- | ------------------------------------------- |
| 401                                              | renova o token, tenta uma vez | renova o token, tenta uma vez*              |
| 429 com `Retry-After`                            | espera, tenta de novo         | espera, tenta de novo                       |
| 503 com `Retry-After` (manutenção, nada criado)  | espera, tenta de novo         | espera, tenta de novo                       |
| 500, 502, 503 sem `Retry-After`                  | backoff com jitter            | **para: indeterminado**, roda a recuperação |
| falha de rede ou timeout do cliente              | backoff com jitter            | **para: indeterminado***                    |
| 4xx, 422 de compliance, 520 de recusa de negócio | falha                         | falha                                       |

\* Suposição, listada em [docs/behaviors.md](docs/behaviors.md).

Um depósito indeterminado pode ser encontrado com `recoverDeposit`, que lista os depósitos em volta da tentativa e compara valor e expiração. Um saque não pode ser recuperado assim, porque nenhum endpoint lista saques. Sempre envie `timeout`, para que um saque desconhecido expire sem fundos antes de você tentar de novo.

## Como a conciliação funciona

1. Toda entrada é guardada como observação e nunca é alterada: a resposta de criação, cada webhook, cada consulta de status, cada linha de lista, cada anotação manual.
2. Uma projeção junta as observações de um item no seu estado. A consulta de status é a autoridade; um webhook fica provisório até uma consulta confirmar.
3. Quando as entradas discordam, surge uma divergência com severidade, ação e fontes. Exemplos: um webhook que a consulta de status contradiz, uma mudança de status sem webhook, um depósito que sumiu da lista, um MED de um depósito desconhecido.
4. Um planejador decide o que consultar em seguida e fica em 80% de cada limite de taxa documentado. Itens novos são consultados a cada minuto, os resolvidos com menos frequência, e depósitos resolvidos ficam em observação por 90 dias, porque MEDs chegam tarde. Os 90 dias são uma suposição que você pode configurar.

## Desenvolvimento

```sh
pnpm test        # testes unitários e de integração (Vitest), cobertura ≥ 90% no SDK e no reconcile
pnpm test:e2e    # Playwright: sobe um simulador e um painel novos
pnpm lint        # Biome
pnpm typecheck
pnpm docs:gen    # regenera docs/sources.md e docs/behaviors.md a partir do código
```

Veja o [CONTRIBUTING.md](CONTRIBUTING.md).

## Roadmap

- [ ] Publicar os pacotes no npm (ainda não feito; depende de aprovação dos mantenedores)
- [ ] Documento OpenAPI gerado a partir dos schemas Zod
- [ ] Armazenamento de observações em Postgres ao lado do SQLite
- [ ] Painel: login, e o conciliador rodando como worker separado
- [ ] Revisar os comportamentos marcados como suposição conforme a documentação pública mudar
- [ ] Tradução do painel para inglês

## Créditos

Todo o conhecimento da API vem da documentação pública do Pix2DePix da [removido] em [docs.eulen.app](https://docs.eulen.app/). Cada página usada está listada em [docs/sources.md](docs/sources.md). O depix-kit é um projeto da comunidade e não tem relação com a [removido].

## Licença

[MIT](LICENSE)
