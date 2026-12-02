# ADR-002: SAGA orquestrada com estado persistido

**Status:** aceito · **Data:** 05/11/2026 · **Atualizado em:** 02/12/2026, com a implementação e os resultados do Projeto 03

## Contexto

A compra atravessa serviços com bancos separados, então não há transação única. É preciso coordenar reserva, cobrança e confirmação e compensar falhas, inclusive em três casos difíceis: pagamento que termina depois do prazo, timeout com resultado desconhecido e queda do próprio orquestrador.

## Decisão

Usar uma **SAGA orquestrada pelo serviço de Reservas**, com o estado persistido na mesma transação das mudanças de assento. Toda mudança de estado é uma atualização condicional (`WHERE status = ...`), então duas réplicas, ou uma réplica e a varredura, nunca aplicam a mesma transição duas vezes.

```mermaid
stateDiagram-v2
    [*] --> HELD: assentos obtidos
    HELD --> PAYMENT_PENDING: cobrança iniciada, prazo prorrogado
    PAYMENT_PENDING --> HELD: circuito abriu antes da cobrança
    HELD --> RELEASED: prazo de 5 minutos vencido
    PAYMENT_PENDING --> CONFIRMED: aprovado
    PAYMENT_PENDING --> RELEASED: recusado, ou anulado na recuperação
    CONFIRMED --> [*]
    RELEASED --> [*]
```

Regras:

- **Prazo durante a cobrança:** ao entrar em `PAYMENT_PENDING`, o prazo da reserva é prorrogado (`PAYMENT_GRACE_SECONDS`, 60 s), e o prazo dos assentos passa a `NULL`. Assim, ninguém pega o assento enquanto a cobrança corre, nem pela atualização condicional.
- **Idempotência:** o `reservation_id` é a chave de idempotência da cobrança. Pagamento responde com a decisão já tomada a uma cobrança repetida.
- **Respostas de `POST /reservations/:id/pay`:**
  - **200:** confirmada;
  - **402:** recusada, reserva liberada;
  - **202:** cobrança sem resposta, a varredura resolve;
  - **503 com `Retry-After`:** circuito aberto;
  - **409:** reserva vencida ou já encerrada.
- **Timeout:** não significa falha. A reserva continua em `PAYMENT_PENDING` e responde 202.
- **Circuito aberto no meio da operação:** se o Circuit Breaker recusa a chamada depois de a reserva entrar em `PAYMENT_PENDING`, nenhuma cobrança foi tentada. A reserva volta a `HELD` com o prazo original, e o cliente pode tentar de novo.
- **Compensação:** para desistir de uma cobrança, a recuperação chama `POST /payments/{reservation_id}/void`. A operação é idempotente: estorna uma cobrança aprovada, ou deixa um registro que faz uma cobrança atrasada ser recusada. Só então o assento é liberado.
- **Recuperação (varredura a cada 1 s, em todas as réplicas):**
  - **Reservas `HELD` vencidas:** são liberadas por atualização condicional. Duas réplicas podem escolher a mesma, mas só uma aplica a mudança.
  - **Reservas `PAYMENT_PENDING` vencidas:** a varredura reserva o caso por um tempo (lease de 10 s) com `FOR UPDATE SKIP LOCKED` e consulta Pagamento. Se a cobrança foi aprovada, confirma; se foi recusada, libera; se não existe, anula e libera. Se Pagamento não responde, tenta de novo depois do lease.

## Alternativas consideradas

| Alternativa | Por que não foi escolhida |
|---|---|
| SAGA coreografada | O fluxo fica espalhado entre consumidores, e fica mais difícil raciocinar sobre o prazo e a recuperação |
| Transação distribuída (2PC) | Bloqueia recursos durante a chamada externa, e provedores de pagamento não participam dela |
| Orquestrador dedicado (Temporal, Camunda) | Infraestrutura desproporcional para um único fluxo |

## Consequências

- **Positivas:** o fluxo inteiro está em um só lugar, e uma queda não perde a compra em andamento.
- **Negativas:**
  - O serviço de Reservas concentra mais responsabilidade e acopla-se ao contrato de Pagamento.
  - A SAGA tem apenas um participante remoto, e por isso a recuperação e a anulação são a parte mais importante dela.
  - Um pagamento sem resposta só é resolvido depois do prazo de 60 s, e até lá o cliente vê "em processamento".

## Mudanças em relação ao Projeto 02

- **Varredura:** a versão anterior previa `SKIP LOCKED` para toda a varredura. Na implementação, `SKIP LOCKED` com lease ficou só para os pagamentos sem resposta, porque são os casos que chamam Pagamento e não podem ser tratados por duas réplicas ao mesmo tempo. As reservas vencidas são liberadas por atualização condicional, que já é segura entre réplicas e mais simples.
- **Casos acrescentados:** a volta a `HELD` quando o circuito abre no meio da operação e o prazo `NULL` dos assentos durante a cobrança.

## Validação

Resultados completos em [docs/results.md](../results.md).

- **Critério 3:** 1.000 compras em 4 rodadas, com 30% de recusas, em 3 réplicas. As rodadas acrescentaram, uma de cada vez:
  - erros do provedor;
  - um `docker kill` da réplica mais ocupada no meio das cobranças;
  - lentidão acima do timeout, que abriu o circuito.

  Ao fim de cada rodada, a invariante entre os dois bancos passou: nenhuma reserva confirmada sem cobrança aprovada, nenhuma cobrança aprovada sem reserva confirmada, nenhuma reserva presa e assentos coerentes. Foram 561 compras confirmadas e 439 desfeitas. As 4 cobranças interrompidas pelo kill foram resolvidas pela varredura das outras réplicas. Na rodada de timeouts, 26 cobranças aprovadas depois do timeout foram confirmadas pela varredura.
- **Critério 4:** 300 reservas abandonadas foram liberadas em até 1,41 s depois do prazo (p95 de 1,08 s), contra o limite de 5 s.
- **Critério 6:** 50 pagamentos simultâneos da mesma reserva geraram uma única cobrança.
