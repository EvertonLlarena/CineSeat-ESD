# ADR-004: Transactional Outbox por polling

**Status:** aceito · **Data:** 05/11/2026 · **Atualizado em:** 02/12/2026, com a implementação e os resultados do Projeto 03

## Contexto

Reservas precisa alterar o banco e publicar um evento. Fazer as duas operações separadamente pode perder o evento ou anunciar uma mudança que não foi gravada.

## Decisão

O evento é gravado na tabela `outbox`, na mesma transação da mudança de estado, já validado contra o contrato compartilhado (`packages/contracts`).

**Publicação:** um publicador, em cada réplica de Reservas, faz polling a cada 200 ms (`OUTBOX_INTERVAL_MS`). Em cada ciclo, ele:

1. lê até 100 eventos com `FOR UPDATE SKIP LOCKED`, para que as réplicas não publiquem o mesmo evento;
2. publica com **publisher confirms**;
3. só depois marca os eventos como publicados.

Quando um lote vem cheio, o próximo começa na hora.

A entrega é **pelo menos uma vez**. Por isso, cada consumidor registra o `event_id` em uma tabela de eventos processados, na mesma transação do seu efeito ([ADR-006](ADR-006-retry-dlq-topology.md)).

**Rastreamento:** desde a Fase 5, o evento também guarda o contexto de trace da requisição que o criou (coluna `trace_context`, em W3C `traceparent`). O publicador publica dentro desse contexto, então a compra, a publicação e o e-mail aparecem como um único trace no Jaeger, embora a publicação aconteça depois, em outro processo.

**Métricas:** `outbox_pending` (eventos à espera) e `outbox_published_total`, ambas no painel do Grafana.

## Alternativas consideradas

| Alternativa | Por que não foi escolhida |
|---|---|
| CDC com Debezium | Menor latência e nenhuma carga de polling, mas exige Kafka Connect, infraestrutura desproporcional |
| Publicar direto depois do commit | Uma queda entre as duas operações perde o evento |
| `LISTEN/NOTIFY` do PostgreSQL para acordar o publicador | Reduziria o atraso, mas uma notificação perdida ainda exigiria o polling como reserva |

## Consequências

- **Positivas:** nenhum evento se perde se o broker cair, porque a compra continua e os eventos aguardam na tabela. A solução usa apenas o que já está na stack.
- **Negativas:**
  - **Atraso:** o polling adiciona latência e carga ao banco. No trace de uma compra, a publicação veio cerca de 250 ms depois da confirmação.
  - **Duplicatas e ordem:** os consumidores precisam descartar duplicatas, e a ordem global não é garantida.
  - **Crescimento da tabela:** os eventos publicados continuam na tabela, e não há limpeza periódica. Num sistema em produção, seria preciso apagar ou arquivar os eventos antigos.

## Validação

Resultados completos em [docs/results.md](../results.md).

- **Teste P1:** 240 compras a 2 por segundo, com o RabbitMQ parado por 50 s no meio da carga, em 2 réplicas.
  - **Durante a queda:** as compras continuaram, com 106 confirmadas com o broker fora, e o Outbox chegou a 218 eventos pendentes.
  - **Depois:** quando o broker voltou, os 480 eventos foram publicados, e os 240 e-mails de confirmação saíram, um por compra.
- **Teste de integração:** o publicador mantém os eventos na tabela enquanto o broker não confirma.
