# Lighthouse (desktop, build de produção, 2026-12-18)

Rodado contra `next start` com o simulador local. Dados fictícios.

| Página      | Performance | Acessibilidade | Boas práticas | SEO |
| ----------- | ----------- | -------------- | ------------- | --- |
| deposits    | 100         | 100            | 100           | 100 |
| withdrawals | 100         | 100            | 100           | 100 |
| divergences | 100         | 100            | 100           | 100 |
| med         | 100         | 100            | 100           | 100 |
| simulator   | 100         | 100            | 100           | 100 |
| detail      | 100         | 100            | 100           | 100 |

Único aviso restante: back/forward cache, porque as páginas são dinâmicas e respondem com `no-store` (dados de conciliação não devem vir de cache).
