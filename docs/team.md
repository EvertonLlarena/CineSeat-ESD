# Divisão de responsabilidades

Cada frente tem um responsável, que responde pelas decisões daquela parte e a defende na apresentação. O trabalho pode ter apoio dos demais.

| Integrante | GitHub | Frente | Projeto 02 | Projeto 03 |
|---|---|---|---|---|
| Everton Emanuel Llarena da Silva | `EvertonLlarena` | Reservas e SAGA | ADR-001, ADR-002, esta divisão | Estado dos assentos, SAGA, Outbox, varredura de prazos; critérios 3 e 4 com a invariante entre os bancos; experimento E1 e a correção do prazo do assento; ADR-001 e ADR-002 atualizados |
| Deivily Breno Silva Carneiro | `dbreno` | Gateway, autenticação e segurança no CI | Pipeline de CI, README | Contratos, cadastro e login, JWT e JWKS, rate limiting, proxy e rotas de admin; job de integração no CI; teste P3; imagens assinadas com SBOM no GHCR; ADR-005; README final |
| Lucas Gabriel Fontes da Silva | `LucasGabrielFontes` | Pagamento e resiliência | ADR-003, documento de padrões | Pagamento simulado com injeção de falhas; cliente com timeout e Circuit Breaker; critério 5; canary com rollback automático; ADR-003 calibrado; trade-offs |
| Kaique Bezerra Santos | `KaiqueSantos2004` | Catálogo, cache e frontend | C4, stack, roteiro da apresentação | Seed compartilhado, Catálogo, mapa com Cache-Aside e SSE, aplicação web e painel de demonstração; ADR-007; C4, stack e padrões atualizados; roteiro e slides finais |
| Antonio Augusto Dantas Neto | `AntonioaDn` | Notificações, observabilidade e carga | Base do monorepo, Compose, ADR-004, plano de testes | Base do `service-kit`; notificações com retry e DLQ; smoke test; cenários k6, testes P1 e P2 e `docs/results.md`; painel do Grafana; tracing com OpenTelemetry e Jaeger; ADR-004 atualizado e ADR-006 |

## Marcos do Projeto 03

O plano de 10 dias foi dividido em seis fases, cada uma terminando com revisão da equipe, CI verde e avanço da `main`.

| Fase | Conteúdo | Planejado | Na `main` | Principais responsáveis |
|---|---|---|---|---|
| 1 | Fundações e autenticação | 01 a 02/12 | 01/12 | Antonio, Deivily, Kaique |
| 2 | Reservas, SAGA e pagamento | 02 a 04/12 | 01/12 | Everton, Lucas |
| 3 | Eventos, cache e frontend | 03 a 05/12 | 01/12 | Antonio, Kaique, Deivily |
| 4 | Testes de carga, resiliência e resultados | 05 a 07/12 | 02/12 | Antonio, com todos |
| 5 | Diferenciais: E1, tracing, supply chain e canary | 07 a 08/12 | 02/12 | Everton, Antonio, Deivily, Lucas |
| 6 | Documentação final e apresentação | 08 a 09/12 | Em andamento | Todos |
| — | Ensaio cronometrado | 10/12 | — | Todos |
| — | Entrega e apresentação | 11/12 | — | Todos |

## Combinados

- O autor de cada commit é o responsável pela tarefa, e precisa ter revisado o conteúdo.
- Cada commit tem um único autor; em arquivos compartilhados, cada um leva só a sua parte.
- Toda mudança passa pelo CI antes de entrar na `main`, que avança só por fast-forward.
- O uso de IA fica registrado na seção própria do README.
